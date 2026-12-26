// The German voice: Piper with the "Thorsten" voice (docs/TTS.md). Unlike the
// fallback in tts.rs, the program stays open, so the voice is loaded once and
// a sentence is ready in a fraction of a second.

use super::err;
use serde_json::json;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

const MAX_CHARS: usize = 1_000;

pub struct Voice {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    folder: PathBuf,
}

/// What a voice stumbles over: Markdown marks, emojis and line breaks go, and
/// a link is read by its words.
pub fn speakable(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' | '#' | '`' | '_' | '|' | '~' | '>' | '<' | '[' => {}
            // "[SBB](https://...)": the address isn't read.
            ']' if chars.peek() == Some(&'(') => {
                for skipped in chars.by_ref() {
                    if skipped == ')' {
                        break;
                    }
                }
            }
            ']' => {}
            '\n' | '\r' | '\t' => out.push(' '),
            c if ('\u{2190}'..='\u{2bff}').contains(&c) || c as u32 >= 0x1f000 || c == '\u{fe0f}' || c == '\u{200d}' => {}
            c => out.push(c),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_CHARS).collect()
}

impl Voice {
    pub fn start(program: &Path, model: &Path, folder: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&folder).map_err(err)?;
        let mut cmd = Command::new(program);
        cmd.arg("--model").arg(model).args(["--json-input", "--quiet"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd.spawn().map_err(err)?;
        let stdin = child.stdin.take().ok_or("no input")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("no output")?);
        Ok(Self { child, stdin, stdout, folder })
    }

    /// A WAV file with `text`, as bytes. The file Piper writes is deleted
    /// right after, so nothing spoken stays on the disk.
    pub fn say(&mut self, text: &str) -> Result<Vec<u8>, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let file = self.folder.join(format!("say-{}-{}.wav", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let line = json!({ "text": text, "output_file": file.to_string_lossy().replace('\\', "/") });
        writeln!(self.stdin, "{line}").and_then(|()| self.stdin.flush()).map_err(err)?;
        // It prints the file's name once the file is complete.
        let mut done = String::new();
        let read = self.stdout.read_line(&mut done).map_err(err)?;
        let wav = fs::read(&file).map_err(err);
        let _ = fs::remove_file(&file);
        if read == 0 {
            return Err("the voice stopped".into());
        }
        wav
    }
}

impl Drop for Voice {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_links_and_emojis_are_not_read() {
        assert_eq!(speakable("**Morgen** regnet es. 🌧️\n- Siehe [SBB](https://www.sbb.ch/x?y=1)."), "Morgen regnet es. - Siehe SBB.");
        assert_eq!(speakable("Zürich, 12 Grad – schön!"), "Zürich, 12 Grad – schön!");
        assert_eq!(speakable(" \n "), "");
        assert_eq!(speakable(&"a".repeat(5_000)).len(), 1_000);
    }
}
