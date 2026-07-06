// OS-abstraction dispatch layer (spec §4): each capability has per-OS
// adapters behind one interface. Windows is the MVP implementation; macOS and
// Linux are stubs behind the same trait so they slot in without refactoring.

pub trait OsAdapter: Send + Sync {
    fn launch_app(&self, target: &str) -> Result<(), String>;
    fn open_url(&self, url: &str) -> Result<(), String>;
    fn run_script(&self, script: &str) -> Result<(), String>;
}

fn validate_url(url: &str) -> Result<(), String> {
    if url.starts_with("http://") || url.starts_with("https://") {
        Ok(())
    } else {
        Err("Only http(s) URLs can be opened.".into())
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use super::validate_url;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub struct WindowsAdapter;

    /// `cmd /C start "" "<target>"` resolves PATH entries, absolute paths,
    /// app-execution aliases and registered protocols alike.
    fn shell_start(target: &str) -> Result<(), String> {
        Command::new("cmd")
            .args(["/C", "start", "", target])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Couldn't start \"{target}\": {e}"))?;
        Ok(())
    }

    impl super::OsAdapter for WindowsAdapter {
        fn launch_app(&self, target: &str) -> Result<(), String> {
            if target.trim().is_empty() {
                return Err("Empty launch target.".into());
            }
            shell_start(target.trim())
        }

        fn open_url(&self, url: &str) -> Result<(), String> {
            validate_url(url)?;
            shell_start(url)
        }

        fn run_script(&self, script: &str) -> Result<(), String> {
            let script = script.trim();
            if script.is_empty() {
                return Err("Empty script.".into());
            }
            let mut cmd = Command::new("powershell");
            cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass"]);
            if script.to_lowercase().ends_with(".ps1") {
                cmd.args(["-File", script]);
            } else {
                cmd.args(["-Command", script]);
            }
            cmd.creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Script failed to start: {e}"))?;
            Ok(())
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod stub {
    /// macOS/Linux adapters are first-class goals, not afterthoughts — they
    /// implement this same trait when built (spec §4). Until then, honest
    /// errors instead of silent no-ops (spec §11 reliability).
    pub struct StubAdapter;

    impl super::OsAdapter for StubAdapter {
        fn launch_app(&self, _target: &str) -> Result<(), String> {
            Err("Launching apps isn't implemented on this OS yet.".into())
        }
        fn open_url(&self, url: &str) -> Result<(), String> {
            super::validate_url(url)?;
            Err("Opening URLs isn't implemented on this OS yet.".into())
        }
        fn run_script(&self, _script: &str) -> Result<(), String> {
            Err("Running scripts isn't implemented on this OS yet.".into())
        }
    }
}

pub fn adapter() -> &'static dyn OsAdapter {
    #[cfg(target_os = "windows")]
    {
        static ADAPTER: windows::WindowsAdapter = windows::WindowsAdapter;
        &ADAPTER
    }
    #[cfg(not(target_os = "windows"))]
    {
        static ADAPTER: stub::StubAdapter = stub::StubAdapter;
        &ADAPTER
    }
}
