// Runs one command the user said yes to (guard::check_command passed first)
// and returns what it printed. It never outlives its time limit.

use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const MAX_BYTES: u64 = 1_000_000;

fn shell(command: &str) -> Command {
    if cfg!(windows) {
        let mut cmd = Command::new("powershell");
        let utf8 = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';";
        cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &format!("{utf8}{command}")]);
        cmd
    } else {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", command]);
        cmd
    }
}

/// The shell and everything it started.
fn stop(child: &mut Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).creation_flags(0x0800_0000).output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn collect(pipe: Option<impl Read + Send + 'static>) -> std::sync::mpsc::Receiver<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(pipe) = pipe {
            let _ = pipe.take(MAX_BYTES).read_to_end(&mut bytes);
        }
        let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    rx
}

pub fn run(command: &str, folder: &Path, limit: Duration) -> Result<String, String> {
    let mut cmd = shell(command);
    cmd.current_dir(folder).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (name, _) in std::env::vars_os() {
        if super::guard::secret_variable(&name.to_string_lossy()) {
            cmd.env_remove(name);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("The command couldn't be started: {e}"))?;
    let (out, err) = (collect(child.stdout.take()), collect(child.stderr.take()));
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                stop(&mut child);
                return Err(format!("The command took longer than {} seconds and was stopped.", limit.as_secs()));
            }
        }
    };
    // A program it left running keeps the pipe open; don't wait for that.
    let text = |rx: std::sync::mpsc::Receiver<String>| rx.recv_timeout(Duration::from_secs(2)).unwrap_or_default();
    let (out, err) = (text(out), text(err));
    let all = [out.trim(), err.trim()].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n");
    if status.success() {
        Ok(all)
    } else {
        Ok(format!("{all}\n(The command ended with code {}.)", status.code().unwrap_or(-1)))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn returns_output_errors_and_the_code() {
        let tmp = std::env::temp_dir();
        assert_eq!(run("echo hi", &tmp, Duration::from_secs(5)).unwrap(), "hi");
        let failed = run("echo a; echo b >&2; exit 3", &tmp, Duration::from_secs(5)).unwrap();
        assert!(failed.contains("a\nb") && failed.contains("code 3"), "{failed}");
    }

    #[test]
    fn stops_at_the_limit() {
        let started = Instant::now();
        assert!(run("sleep 20", &std::env::temp_dir(), Duration::from_millis(300)).unwrap_err().contains("stopped"));
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
