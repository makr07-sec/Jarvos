// Local JSON persistence for Config and the Skill registry (spec §7: Config is
// a single local document; nothing else is ever persisted — Interactions stay
// in memory in the frontend). The optional SignalForge API key lives in its
// own owner-only file next to them (inbox.rs), so it never travels with a
// settings backup and never reaches the webview.

use crate::lang::trf;
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| trf!("No app data dir: {e}", "Kein App-Datenordner: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| trf!("Couldn't create data dir: {e}", "Der Datenordner liess sich nicht anlegen: {e}"))?;
    Ok(dir)
}

pub fn read_json(app: &AppHandle, name: &str) -> Result<Option<Value>, String> {
    read_json_at(&data_dir(app)?, name)
}

pub fn write_json(app: &AppHandle, name: &str, value: &Value) -> Result<(), String> {
    write_json_at(&data_dir(app)?, name, value)
}

/// Like `write_json`, for a file that holds a credential: on Unix the file is
/// created readable by the owner only (0600). On Windows the per-user app data
/// folder's ACL already keeps other accounts out.
pub fn write_private_json(app: &AppHandle, name: &str, value: &Value) -> Result<(), String> {
    write_private_json_at(&data_dir(app)?, name, value)
}

/// Deletes `name` from the data dir; a file that is already gone is fine.
pub fn remove_file(app: &AppHandle, name: &str) -> Result<(), String> {
    remove_file_at(&data_dir(app)?, name)
}

// Split out from read_json/write_json so the round-trip logic is testable
// against a plain temp directory instead of a live Tauri AppHandle.
pub fn read_json_at(dir: &Path, name: &str) -> Result<Option<Value>, String> {
    let path = dir.join(name);
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|e| trf!("Couldn't read {name}: {e}", "{name} liess sich nicht lesen: {e}"))?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| trf!("{name} is corrupt: {e}", "{name} ist beschädigt: {e}"))
}

fn write_json_at(dir: &Path, name: &str, value: &Value) -> Result<(), String> {
    let path = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| trf!("Couldn't write {name}: {e}", "{name} liess sich nicht schreiben: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| trf!("Couldn't save {name}: {e}", "{name} liess sich nicht speichern: {e}"))?;
    Ok(())
}

/// Writes a whole file so that a crash leaves the old one or the new one,
/// never half of it.
pub fn write_whole(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let failed = |e: std::io::Error| trf!("Couldn't write {}: {e}", "{} liess sich nicht schreiben: {e}", path.display());
    fs::write(&tmp, bytes).map_err(failed)?;
    fs::rename(&tmp, path).map_err(failed)
}

pub fn write_private_json_at(dir: &Path, name: &str, value: &Value) -> Result<(), String> {
    let path = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    // A leftover temp file could carry wider permissions from an earlier
    // run; start from scratch so the mode below applies.
    let _ = fs::remove_file(&tmp);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&tmp)
        .map_err(|e| trf!("Couldn't write {name}: {e}", "{name} liess sich nicht schreiben: {e}"))?;
    file.write_all(text.as_bytes())
        .map_err(|e| trf!("Couldn't write {name}: {e}", "{name} liess sich nicht schreiben: {e}"))?;
    drop(file);
    fs::rename(&tmp, &path).map_err(|e| trf!("Couldn't save {name}: {e}", "{name} liess sich nicht speichern: {e}"))?;
    Ok(())
}

pub fn remove_file_at(dir: &Path, name: &str) -> Result<(), String> {
    match fs::remove_file(dir.join(name)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(trf!("Couldn't delete {name}: {e}", "{name} liess sich nicht löschen: {e}")),
    }
}

// ---------- audit log (opt-in, off by default — no-history promise, spec §11) ----------
//
// JSON-lines file so appending never requires re-reading/re-writing prior
// records. Rotates by size rather than growing unbounded, since this is the
// one thing in JarvOS that's allowed to accumulate over time.

const AUDIT_LOG_FILE: &str = "audit.log";
const AUDIT_LOG_MAX_BYTES: u64 = 1_000_000;
const AUDIT_LOG_MAX_BACKUPS: u32 = 3;

pub fn append_audit_log(app: &AppHandle, record: &Value) -> Result<(), String> {
    append_audit_log_at(&data_dir(app)?, record)
}

pub fn clear_audit_log(app: &AppHandle) -> Result<(), String> {
    clear_audit_log_at(&data_dir(app)?)
}

fn append_audit_log_at(dir: &Path, record: &Value) -> Result<(), String> {
    let path = dir.join(AUDIT_LOG_FILE);
    rotate_audit_log_at(dir, &path)?;
    let mut line = serde_json::to_string(record).map_err(|e| e.to_string())?;
    line.push('\n');
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| trf!("Couldn't open audit log: {e}", "Das Aktionsprotokoll liess sich nicht öffnen: {e}"))?;
    file.write_all(line.as_bytes())
        .map_err(|e| trf!("Couldn't write audit log: {e}", "Das Aktionsprotokoll liess sich nicht schreiben: {e}"))
}

/// Shifts `audit.log.(n-1)` -> `audit.log.n` (oldest dropped) then
/// `audit.log` -> `audit.log.1`, once the live file crosses the size cap.
fn rotate_audit_log_at(dir: &Path, path: &Path) -> Result<(), String> {
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if size < AUDIT_LOG_MAX_BYTES {
        return Ok(());
    }
    let oldest = dir.join(format!("{AUDIT_LOG_FILE}.{AUDIT_LOG_MAX_BACKUPS}"));
    let _ = fs::remove_file(&oldest);
    for n in (1..AUDIT_LOG_MAX_BACKUPS).rev() {
        let from = dir.join(format!("{AUDIT_LOG_FILE}.{n}"));
        if from.exists() {
            let to = dir.join(format!("{AUDIT_LOG_FILE}.{}", n + 1));
            fs::rename(&from, &to).map_err(|e| trf!("Couldn't rotate audit log: {e}", "Das Aktionsprotokoll liess sich nicht wechseln: {e}"))?;
        }
    }
    fs::rename(path, dir.join(format!("{AUDIT_LOG_FILE}.1")))
        .map_err(|e| trf!("Couldn't rotate audit log: {e}", "Das Aktionsprotokoll liess sich nicht wechseln: {e}"))
}

fn clear_audit_log_at(dir: &Path) -> Result<(), String> {
    let _ = fs::remove_file(dir.join(AUDIT_LOG_FILE));
    for n in 1..=AUDIT_LOG_MAX_BACKUPS {
        let _ = fs::remove_file(dir.join(format!("{AUDIT_LOG_FILE}.{n}")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU32, Ordering};

    // Real temp dir, unique per test so parallel `cargo test` runs don't
    // collide; never touches the real app-data directory (unlike a live
    // AppHandle, which would resolve into the user's actual profile).
    fn temp_dir() -> PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "jarvos-storage-test-{}-{n}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn round_trips_written_value() {
        let dir = temp_dir();
        let value = json!({"hotkey": "Ctrl+Shift+J", "script_policy": "registered_only"});
        write_json_at(&dir, "config.json", &value).unwrap();
        assert_eq!(read_json_at(&dir, "config.json").unwrap(), Some(value));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_file_reads_as_none() {
        let dir = temp_dir();
        assert_eq!(read_json_at(&dir, "does-not-exist.json").unwrap(), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corrupt_file_is_reported_not_panicked() {
        let dir = temp_dir();
        fs::write(dir.join("config.json"), "not valid json").unwrap();
        let err = read_json_at(&dir, "config.json").unwrap_err();
        assert!(err.contains("corrupt"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_overwrites_previous_value_and_leaves_no_tmp_file() {
        let dir = temp_dir();
        write_json_at(&dir, "config.json", &json!({"a": 1})).unwrap();
        write_json_at(&dir, "config.json", &json!({"a": 2})).unwrap();
        assert_eq!(
            read_json_at(&dir, "config.json").unwrap(),
            Some(json!({"a": 2}))
        );
        assert!(!dir.join("config.json.tmp").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn private_write_round_trips_and_replaces_the_old_value() {
        let dir = temp_dir();
        write_private_json_at(&dir, "secret.json", &json!({"k": "one"})).unwrap();
        write_private_json_at(&dir, "secret.json", &json!({"k": "two"})).unwrap();
        assert_eq!(
            read_json_at(&dir, "secret.json").unwrap(),
            Some(json!({"k": "two"}))
        );
        assert!(!dir.join("secret.json.tmp").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn private_write_is_owner_only_on_unix() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        // A stale temp file with wide permissions must not leak its mode.
        fs::write(dir.join("secret.json.tmp"), "old").unwrap();
        fs::set_permissions(
            dir.join("secret.json.tmp"),
            fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        write_private_json_at(&dir, "secret.json", &json!({"k": "v"})).unwrap();
        let mode = fs::metadata(dir.join("secret.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remove_file_deletes_and_tolerates_a_missing_file() {
        let dir = temp_dir();
        fs::write(dir.join("gone.json"), "{}").unwrap();
        remove_file_at(&dir, "gone.json").unwrap();
        assert!(!dir.join("gone.json").exists());
        remove_file_at(&dir, "gone.json").unwrap();
        fs::remove_dir_all(&dir).ok();
    }

    fn read_lines(path: &Path) -> Vec<String> {
        fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(String::from)
            .collect()
    }

    #[test]
    fn appends_one_json_line_per_record() {
        let dir = temp_dir();
        append_audit_log_at(&dir, &json!({"n": 1})).unwrap();
        append_audit_log_at(&dir, &json!({"n": 2})).unwrap();
        let lines = read_lines(&dir.join(AUDIT_LOG_FILE));
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], json!({"n": 1}).to_string());
        assert_eq!(lines[1], json!({"n": 2}).to_string());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rotates_once_the_live_file_crosses_the_size_cap() {
        let dir = temp_dir();
        let path = dir.join(AUDIT_LOG_FILE);
        // Pre-seed a file already past the cap so the next append rotates
        // instead of appending to it.
        fs::write(&path, "x".repeat(AUDIT_LOG_MAX_BYTES as usize + 1)).unwrap();
        append_audit_log_at(&dir, &json!({"n": 1})).unwrap();
        assert!(dir.join(format!("{AUDIT_LOG_FILE}.1")).exists());
        assert_eq!(read_lines(&path), vec![json!({"n": 1}).to_string()]);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rotation_drops_the_oldest_backup_beyond_the_cap() {
        let dir = temp_dir();
        let path = dir.join(AUDIT_LOG_FILE);
        for n in 1..=AUDIT_LOG_MAX_BACKUPS {
            fs::write(dir.join(format!("{AUDIT_LOG_FILE}.{n}")), format!("gen-{n}")).unwrap();
        }
        fs::write(&path, "x".repeat(AUDIT_LOG_MAX_BYTES as usize + 1)).unwrap();
        append_audit_log_at(&dir, &json!({"n": "new"})).unwrap();
        // The old .1 shifted to .2, .2 to .3, .3 (oldest) dropped, and the
        // rotated live file became the new .1.
        assert_eq!(fs::read_to_string(dir.join(format!("{AUDIT_LOG_FILE}.2"))).unwrap(), "gen-1");
        assert_eq!(fs::read_to_string(dir.join(format!("{AUDIT_LOG_FILE}.3"))).unwrap(), "gen-2");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clear_removes_the_live_file_and_all_backups() {
        let dir = temp_dir();
        fs::write(dir.join(AUDIT_LOG_FILE), "line\n").unwrap();
        for n in 1..=AUDIT_LOG_MAX_BACKUPS {
            fs::write(dir.join(format!("{AUDIT_LOG_FILE}.{n}")), "old").unwrap();
        }
        clear_audit_log_at(&dir).unwrap();
        assert!(!dir.join(AUDIT_LOG_FILE).exists());
        for n in 1..=AUDIT_LOG_MAX_BACKUPS {
            assert!(!dir.join(format!("{AUDIT_LOG_FILE}.{n}")).exists());
        }
        fs::remove_dir_all(&dir).ok();
    }
}
