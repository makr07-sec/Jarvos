// Finding files by name and by content for the assistant. Everything here
// skips what guard.rs calls a secret, so a search can't list one either, and
// stops after a few seconds: a voice answer can't wait for a whole disk.

use super::guard::{redact, secret_path, Places};
use chrono::{DateTime, Local};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

const TIME_LIMIT: Duration = Duration::from_secs(5);
const MAX_FOUND: usize = 20;
const MAX_LISTED: usize = 80;
const MAX_TEXT_BYTES: u64 = 2_000_000;
const MAX_LINE_CHARS: usize = 200;

/// Folders full of generated files nobody asks about.
const NOISE: &[&str] = &["node_modules", "target", "__pycache__", "venv", "site-packages", "dist", "build", "vendor"];

/// Where files usually are, when no folder was named.
const USUAL: &[&str] = &["Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", "OneDrive"];

pub fn usual_folders(places: &Places) -> Vec<PathBuf> {
    USUAL.iter().map(|n| places.home.join(n)).filter(|p| p.is_dir()).collect()
}

/// Lower case, with umlauts spelled out both ways the same.
fn fold(text: &str) -> String {
    text.to_lowercase()
        .replace('ä', "ae")
        .replace('ö', "oe")
        .replace('ü', "ue")
        .replace('ß', "ss")
        .replace(['_', '-', '.'], " ")
}

/// Every file and folder below `roots`, nearest first, until `visit` returns
/// false or the time is up. True when it saw everything.
fn walk(places: &Places, roots: &[PathBuf], mut visit: impl FnMut(&Path, &fs::Metadata) -> bool) -> bool {
    let started = Instant::now();
    let mut level: Vec<PathBuf> = roots.to_vec();
    while !level.is_empty() {
        let mut next = Vec::new();
        for folder in level {
            if started.elapsed() > TIME_LIMIT {
                return false;
            }
            let Ok(entries) = fs::read_dir(&folder) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_lowercase();
                // Links aren't followed: they could lead out, or in circles.
                let Ok(meta) = entry.metadata() else { continue };
                if meta.file_type().is_symlink() || name.starts_with('.') || secret_path(places, &path) {
                    continue;
                }
                if meta.is_dir() {
                    if NOISE.contains(&name.as_str()) {
                        continue;
                    }
                    next.push(path.clone());
                }
                if !visit(&path, &meta) {
                    return false;
                }
            }
        }
        level = next;
    }
    true
}

fn when(meta: &fs::Metadata) -> String {
    let time: DateTime<Local> = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH).into();
    time.format("%Y-%m-%d %H:%M").to_string()
}

fn describe(path: &Path, meta: &fs::Metadata) -> String {
    if meta.is_dir() {
        format!("{} (folder, changed {})", path.display(), when(meta))
    } else {
        format!("{} ({} KB, changed {})", path.display(), meta.len().div_ceil(1024), when(meta))
    }
}

/// Files and folders whose name holds every word of `name`, newest first.
pub fn find(places: &Places, roots: &[PathBuf], name: &str) -> String {
    let wanted = fold(name);
    let wanted: Vec<&str> = wanted.split_whitespace().collect();
    if wanted.is_empty() {
        return "Say at least one word of the name.".into();
    }
    let mut hits: Vec<(SystemTime, String)> = Vec::new();
    let complete = walk(places, roots, |path, meta| {
        let file = fold(&path.file_name().unwrap_or_default().to_string_lossy());
        if wanted.iter().all(|w| file.contains(w)) {
            hits.push((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), describe(path, meta)));
        }
        hits.len() < 500
    });
    hits.sort_by_key(|h| std::cmp::Reverse(h.0));
    let total = hits.len();
    let mut lines: Vec<String> = hits.into_iter().take(MAX_FOUND).map(|h| h.1).collect();
    if total == 0 {
        lines.push("Nothing found with that name.".into());
    } else if total > MAX_FOUND {
        lines.push(format!("... and {} more", total - MAX_FOUND));
    }
    if !complete {
        lines.push("The search stopped early; name a folder to look closer.".into());
    }
    lines.join("\n")
}

pub fn list(places: &Places, folder: &Path) -> String {
    let Ok(entries) = fs::read_dir(folder) else {
        return "That folder can't be opened.".into();
    };
    let mut rows: Vec<(bool, String, String)> = entries
        .flatten()
        .filter(|e| !secret_path(places, &e.path()))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let name = e.file_name().to_string_lossy().into_owned();
            let row = if meta.is_dir() { format!("{name}/") } else { format!("{name} ({} KB, {})", meta.len().div_ceil(1024), when(&meta)) };
            Some((!meta.is_dir(), name.to_lowercase(), row))
        })
        .collect();
    rows.sort();
    let total = rows.len();
    let mut lines: Vec<String> = rows.into_iter().take(MAX_LISTED).map(|r| r.2).collect();
    if total == 0 {
        lines.push("The folder is empty.".into());
    } else if total > MAX_LISTED {
        lines.push(format!("... and {} more", total - MAX_LISTED));
    }
    lines.join("\n")
}

fn read_text(path: &Path, meta: &fs::Metadata) -> Option<String> {
    if meta.len() > MAX_TEXT_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(MAX_TEXT_BYTES).read_to_end(&mut bytes).ok()?;
    if bytes.iter().take(1_024).any(|b| *b == 0) {
        return None; // not a text file
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Lines holding `text` in the text files below `folder`.
pub fn search(places: &Places, folder: &Path, text: &str) -> String {
    let wanted = text.trim().to_lowercase();
    if wanted.chars().count() < 3 {
        return "Search for at least three characters.".into();
    }
    let mut lines = Vec::new();
    let complete = walk(places, &[folder.to_path_buf()], |path, meta| {
        if meta.is_file() {
            if let Some(content) = read_text(path, meta) {
                for (n, line) in content.lines().enumerate() {
                    if line.to_lowercase().contains(&wanted) {
                        let short: String = line.trim().chars().take(MAX_LINE_CHARS).collect();
                        lines.push(format!("{}:{}: {}", path.display(), n + 1, redact(&short)));
                        if lines.len() >= MAX_FOUND {
                            return false;
                        }
                    }
                }
            }
        }
        true
    });
    if lines.is_empty() {
        lines.push("That text isn't in any file there.".into());
    }
    if !complete {
        lines.push("There may be more; name a smaller folder to look closer.".into());
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn home() -> Places {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("jarvos-files-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        for sub in ["Desktop/reise", "Desktop/node_modules/x", ".ssh"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        for (file, text) in [
            ("Desktop/reise/Zürich_Hotel-2026.txt", "Zimmer 12\nToken ghp_abcdefghijklmnopqrstuvwx\n"),
            ("Desktop/reise/zuerich.env", "Zimmer 13"),
            ("Desktop/node_modules/x/hotel.txt", "Zimmer 14"),
            (".ssh/hotel.txt", "Zimmer 15"),
        ] {
            fs::write(dir.join(file), text).unwrap();
        }
        Places { home: super::super::guard::canonical(&dir).unwrap() }
    }

    #[test]
    fn finds_by_words_in_any_spelling_but_never_secrets() {
        let p = home();
        let found = find(&p, &usual_folders(&p), "hotel zuerich");
        assert!(found.contains("Zürich_Hotel-2026.txt"), "{found}");
        assert_eq!(found.lines().count(), 1, "{found}");
        assert!(!find(&p, &usual_folders(&p), "zuerich").contains(".env"));
        assert!(find(&p, std::slice::from_ref(&p.home), "hotel").lines().count() == 1);
        assert!(find(&p, &usual_folders(&p), "nope").contains("Nothing"));
        assert!(find(&p, &usual_folders(&p), " - ").contains("at least one"));
        fs::remove_dir_all(&p.home).ok();
    }

    #[test]
    fn searches_text_without_secrets_and_without_keys() {
        let p = home();
        let hits = search(&p, &p.home, "zimmer");
        assert!(hits.contains("Zimmer 12"), "{hits}");
        assert_eq!(hits.lines().count(), 1, "{hits}");
        assert!(search(&p, &p.home, "token").contains("[key removed]"));
        assert!(search(&p, &p.home, "zi").contains("three"));
        fs::remove_dir_all(&p.home).ok();
    }

    #[test]
    fn lists_a_folder_without_secrets() {
        let p = home();
        let list = list(&p, &p.home.join("Desktop/reise"));
        assert!(list.contains("Zürich_Hotel-2026.txt"));
        assert!(!list.contains(".env"));
        fs::remove_dir_all(&p.home).ok();
    }
}
