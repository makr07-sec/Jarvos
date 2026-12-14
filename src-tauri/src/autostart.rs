//! Settings → Activation → "Start JarvOS when I sign in to Windows".
//!
//! One string value in the signed-in user's Run key:
//! `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `JarvOS`, data
//! `"C:\…\JarvOS.exe"`. Only the current user's hive, never the machine-wide
//! key, so it needs no admin rights and leaves other accounts alone. The path
//! is quoted, so a folder with a space in its name can't be read as a shorter
//! program path. The registry is the only record (nothing in config.json), so
//! switching it off in Task Manager → Startup apps shows as off here too.
//! JarvOS then starts in the tray: the overlay window stays hidden
//! (`visible: false`) until summoned, so nothing opens at sign-in.
//!
//! The Microsoft Store copy can't use the Run key (a packaged app's registry
//! writes stay inside its package), so it switches the startup task its
//! manifest declares (`src-tauri/msix/`, TaskId `JarvosStartup`); Windows lists
//! that one under Task Manager → Startup apps too.
//!
//! The macOS and Linux previews don't offer it (`autostart_status` → `None`).

use crate::lang::tr;

/// The Run-key data for `exe`: the path in quotes, no arguments.
#[cfg_attr(not(windows), allow(dead_code))]
fn command_for(exe: &str) -> String {
    format!("\"{exe}\"")
}

/// Whether a Run-key value starts the program at `exe`. Windows paths ignore
/// case; quotes and surrounding spaces don't matter.
#[cfg_attr(not(windows), allow(dead_code))]
fn starts_this(value: &str, exe: &str) -> bool {
    value.trim().trim_matches('"').eq_ignore_ascii_case(exe)
}

/// Task Manager → Startup apps keeps its own on/off mark for each Run value
/// under `…\Explorer\StartupApproved\Run`: a binary value whose first byte is
/// odd (0x03, 0x07) once the user switched the app off there. No mark is on.
#[cfg_attr(not(windows), allow(dead_code))]
fn marked_off(mark: Option<&[u8]>) -> bool {
    mark.and_then(|b| b.first()).is_some_and(|b| b & 1 == 1)
}

#[cfg(windows)]
mod registry {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE};
    use winreg::RegKey;

    use crate::lang::tr;

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const NAME: &str = "JarvOS";
    fn write_failed() -> &'static str {
        tr("Couldn't change the Windows start-up setting.", "Die Windows-Autostart-Einstellung liess sich nicht ändern.")
    }

    fn exe() -> Result<String, String> {
        std::env::current_exe()
            .map(|p| p.display().to_string())
            .map_err(|_| tr("Couldn't find the JarvOS program file.", "Die JarvOS-Programmdatei liess sich nicht finden.").to_string())
    }

    /// On when the Run value starts this very program (not an older copy
    /// somewhere else) and Task Manager hasn't switched it off.
    pub fn is_enabled() -> Result<bool, String> {
        let exe = exe()?;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let value: Option<String> = hkcu
            .open_subkey_with_flags(RUN, KEY_QUERY_VALUE)
            .ok()
            .and_then(|k| k.get_value(NAME).ok());
        if !value.is_some_and(|v| super::starts_this(&v, &exe)) {
            return Ok(false);
        }
        let mark = hkcu
            .open_subkey_with_flags(APPROVED, KEY_QUERY_VALUE)
            .ok()
            .and_then(|k| k.get_raw_value(NAME).ok());
        Ok(!super::marked_off(mark.as_ref().map(|v| v.bytes.as_ref())))
    }

    pub fn set(enabled: bool) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if enabled {
            let (run, _) = hkcu
                .create_subkey(RUN)
                .map_err(|_| write_failed().to_string())?;
            run.set_value(NAME, &super::command_for(&exe()?))
                .map_err(|_| write_failed().to_string())?;
            // A Task Manager "off" mark would keep it from starting; with no
            // mark Windows starts it. No key or no mark: nothing to clear.
            return match hkcu.open_subkey_with_flags(APPROVED, KEY_SET_VALUE) {
                Ok(k) => match k.delete_value(NAME) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                        Err(write_failed().to_string())
                    }
                    _ => Ok(()),
                },
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(write_failed().to_string()),
                Err(_) => Ok(()),
            };
        }
        let Ok(run) = hkcu.open_subkey_with_flags(RUN, KEY_SET_VALUE) else {
            return Ok(()); // no Run key: nothing starts
        };
        match run.delete_value(NAME) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(write_failed().to_string()),
        }
    }
}

#[cfg(windows)]
mod startup_task {
    use crate::lang::tr;
    use windows::core::HSTRING;
    use windows::ApplicationModel::{StartupTask, StartupTaskState};

    /// Must match `uap5:StartupTask TaskId` in the MSIX manifest.
    const TASK_ID: &str = "JarvosStartup";
    fn failed() -> &'static str {
        tr("Couldn't change the Windows start-up setting.", "Die Windows-Autostart-Einstellung liess sich nicht ändern.")
    }

    fn task() -> Result<StartupTask, String> {
        StartupTask::GetAsync(&HSTRING::from(TASK_ID))
            .and_then(|op| op.get())
            .map_err(|_| failed().to_string())
    }

    pub fn is_enabled() -> Result<bool, String> {
        let state = task()?.State().map_err(|_| failed().to_string())?;
        Ok(matches!(state, StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy))
    }

    pub fn set(enabled: bool) -> Result<(), String> {
        let task = task()?;
        if !enabled {
            return task.Disable().map_err(|_| failed().to_string());
        }
        let state = task
            .RequestEnableAsync()
            .and_then(|op| op.get())
            .map_err(|_| failed().to_string())?;
        match state {
            StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy => Ok(()),
            // Only the user may undo their own "off" in Task Manager.
            StartupTaskState::DisabledByUser => Err(
                tr("Switched off in Task Manager → Startup apps. Switch JarvOS on there.", "Im Task-Manager unter Autostart-Apps ausgeschaltet. Schalte JarvOS dort ein.").to_string(),
            ),
            StartupTaskState::DisabledByPolicy => Err(
                tr("Your organisation or a Windows policy manages startup apps on this PC.", "Deine Organisation oder eine Windows-Richtlinie verwaltet die Autostart-Apps auf diesem PC.").to_string(),
            ),
            _ => Err(failed().to_string()),
        }
    }
}

/// Runs a startup-task call off the async runtime's workers: the WinRT calls
/// block until Windows answers. (The commands are async, so none of this ever
/// runs on the UI thread, where sync Tauri commands would.)
#[cfg(windows)]
async fn off_thread<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| tr("Couldn't change the Windows start-up setting.", "Die Windows-Autostart-Einstellung liess sich nicht ändern.").to_string())?
}

/// Whether JarvOS starts at sign-in; `None` where it isn't offered.
#[tauri::command]
pub async fn autostart_status() -> Result<Option<bool>, String> {
    #[cfg(windows)]
    {
        if crate::store::is_store_package() {
            return off_thread(startup_task::is_enabled).await.map(Some);
        }
        registry::is_enabled().map(Some)
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

/// Switches it on or off and returns the state Windows now reports.
#[tauri::command]
pub async fn autostart_set(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        if crate::store::is_store_package() {
            return off_thread(move || {
                startup_task::set(enabled)?;
                startup_task::is_enabled()
            })
            .await;
        }
        registry::set(enabled)?;
        registry::is_enabled()
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err(tr("Starting at sign-in is only available on Windows.", "Den Start beim Anmelden gibt es nur unter Windows.").to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_path_is_quoted_so_a_space_cant_split_it() {
        let exe = r"C:\Program Files\JarvOS\JarvOS.exe";
        assert_eq!(command_for(exe), r#""C:\Program Files\JarvOS\JarvOS.exe""#);
        assert!(starts_this(&command_for(exe), exe));
    }

    #[test]
    fn only_this_program_counts_as_set_up() {
        let exe = r"C:\Users\Ana\AppData\Local\JarvOS\JarvOS.exe";
        assert!(starts_this(
            r#" "c:\users\ana\appdata\local\jarvos\jarvos.exe" "#,
            exe
        ));
        assert!(starts_this(
            r"C:\Users\Ana\AppData\Local\JarvOS\JarvOS.exe",
            exe
        ));
        assert!(!starts_this(r#""D:\old\JarvOS.exe""#, exe));
        assert!(!starts_this("", exe));
    }

    #[test]
    fn task_manager_off_mark_is_read() {
        assert!(!marked_off(None));
        assert!(!marked_off(Some(&[])));
        assert!(!marked_off(Some(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
        assert!(!marked_off(Some(&[0x06, 0, 0, 0])));
        assert!(marked_off(Some(&[0x03, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8])));
        assert!(marked_off(Some(&[0x07])));
    }

    #[cfg(not(windows))]
    #[test]
    fn other_systems_dont_offer_it() {
        assert_eq!(tauri::async_runtime::block_on(autostart_status()), Ok(None));
        assert!(tauri::async_runtime::block_on(autostart_set(true)).is_err());
    }
}
