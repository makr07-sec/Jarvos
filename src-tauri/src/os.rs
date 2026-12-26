// OS-abstraction dispatch layer (spec §4): each capability has per-OS
// adapters behind one interface: Windows, macOS and Linux implement it, and
// any other target gets an adapter that reports the capability as unsupported.

use crate::lang::{tr, trf};

pub trait OsAdapter: Send + Sync {
    fn launch_app(&self, target: &str) -> Result<(), String>;
    fn open_url(&self, url: &str) -> Result<(), String>;
    fn run_script(&self, script: &str) -> Result<(), String>;
    /// Opens the OS file manager at `path` (Settings → Logging "Reveal log
    /// folder"). Not voice-dispatched, so it doesn't go through
    /// script_policy / allowlist checks like the other three methods.
    fn reveal_path(&self, path: &std::path::Path) -> Result<(), String>;
    /// Starts a program of the Windows start menu by its AppID, desktop and
    /// Store apps alike (src/assistant).
    fn launch_installed(&self, _id: &str) -> Result<(), String> {
        Err(tr("Launching apps isn't implemented on this OS yet.", "Apps starten geht auf diesem Betriebssystem noch nicht.").into())
    }
}

fn validate_url(url: &str) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(tr("Only http(s) URLs can be opened.", "Es lassen sich nur http(s)-Adressen öffnen.").into());
    }
    // A real URL never holds these raw (the frontend percent-encodes spoken
    // words); passed on to a helper program they could split the argument.
    if url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"') {
        return Err(tr("That web address contains spaces, quotes or control characters.", "Diese Webadresse enthält Leerzeichen, Anführungszeichen oder Steuerzeichen.").into());
    }
    Ok(())
}

// ---------- launch_app targets that go through a shell ----------
//
// Windows starts apps with `cmd /C start` and Linux with `sh -c`, so a launch
// target is shell text there. A skill target can carry spoken {parameters},
// and an unregistered app name comes from the model: neither may turn into a
// second command. macOS uses `open -a` with no shell and needs no check.

/// cmd.exe treats these as command separators, redirection or escapes, even
/// inside quotes once a quote is unbalanced. Quotes themselves stay allowed:
/// without these characters they can't start a second command.
#[cfg(any(target_os = "windows", test))]
const CMD_METACHARS: &[char] = &['&', '|', '<', '>', '^', '\n', '\r'];

/// sh treats these as separators, pipes, redirection or substitution.
/// Quotes stay allowed so a path with spaces can be quoted.
#[cfg(any(target_os = "linux", test))]
const SH_METACHARS: &[char] = &[';', '&', '|', '<', '>', '$', '`', '\n', '\r'];

#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn check_launch_target(target: &str, metachars: &[char]) -> Result<(), String> {
    match target.chars().find(|c| metachars.contains(c)) {
        Some(c) => Err(format!(
            "Rejected: the app target contains {c:?}, which the shell would read as a \
             command. Put the command in a script and register that instead."
        )),
        None => Ok(()),
    }
}

// ---------- script_policy enforcement (spec §10) ----------
//
// Flow mapped to spec §10 "Authentication & Authorization": there is one
// Owner and no login — Authorization instead governs *what JarvOS may do*.
// `run_script` is called out there as "the highest-risk surface" (MVP
// default: registered named scripts only, no free-form shell from voice).
// The frontend (`frontend/src/llm/intent.ts`) already gates on
// `Config.script_policy` before it ever proposes a run_script intent — but
// that check runs in the webview. `dispatch_action` (main.rs) is a Tauri
// command any script in that webview (compromised renderer, injected
// content, a bug) can invoke directly with an arbitrary target, bypassing
// the TS-side gate entirely. `run_script_guarded` re-checks policy here, in
// the Rust process, so the enforcement boundary does not depend on the
// frontend behaving correctly.

/// Substrings that let one shell command chain into, pipe into, or spawn
/// another (`;`, `&`, `|`, backtick / `$(...)` substitution, embedded
/// newlines). A registered script's `target` is a single script name or
/// path (spec §7 `ScriptEntry`); it never legitimately contains these.
const SHELL_CHAIN_MARKERS: &[&str] = &[";", "&", "|", "`", "$(", "\n", "\r"];

fn has_shell_chaining(script: &str) -> bool {
    SHELL_CHAIN_MARKERS.iter().any(|m| script.contains(m))
}

/// Single re-entry point for `run_script`: re-derives the policy decision
/// spec §8.3 assigns to `script_policy` instead of trusting that the caller
/// (the webview) already applied it.
///
/// - `off` → hard block, no exceptions. Not a UI hint — the process itself
///   refuses to spawn anything, even if a Tauri command is invoked directly.
/// - `registered_only` → the default. Free-form shell from voice is
///   explicitly out of scope per §10, so any target containing a
///   shell-chaining marker is rejected here regardless of what matched on
///   the frontend allowlist.
/// - `prompt` → frontend confirms unknown scripts first; Rust still refuses
///   to run anything once `off` is set, but does not duplicate the
///   confirmation UX here.
pub fn run_script_guarded(script_policy: &str, script: &str) -> Result<(), String> {
    match script_policy {
        "off" => Err(tr("Scripts are disabled (script_policy = off).", "Skripte sind ausgeschaltet (script_policy = off).").into()),
        "registered_only" => {
            if has_shell_chaining(script) {
                Err(tr("Rejected: script target contains shell-chaining \
                     characters (;, &, |, `, $(...)). Only a single \
                     registered script name/path is allowed under \
                     script_policy = registered_only.", "Abgelehnt: Das Skript enthält Zeichen, die Befehle verketten (;, &, |, `, $(...)). Bei script_policy = registered_only ist nur ein einzelner registrierter Skriptname oder Pfad erlaubt.")
                    .into())
            } else {
                adapter().run_script(script)
            }
        }
        "prompt" => adapter().run_script(script),
        other => Err(trf!("Unknown script_policy \"{other}\".", "Unbekannte script_policy „{other}“.")),
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use super::validate_url;
    use crate::lang::{tr, trf};
    use std::os::windows::process::CommandExt;
    use std::path::Path;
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
            .map_err(|e| trf!("Couldn't start \"{target}\": {e}", "„{target}“ liess sich nicht starten: {e}"))?;
        Ok(())
    }

    impl super::OsAdapter for WindowsAdapter {
        fn launch_app(&self, target: &str) -> Result<(), String> {
            let target = target.trim();
            if target.is_empty() {
                return Err(tr("Empty launch target.", "Das Startziel ist leer.").into());
            }
            super::check_launch_target(target, super::CMD_METACHARS)?;
            shell_start(target)
        }

        /// Not through `cmd`: a URL's `&` would end the command there and run
        /// the rest as a second one. `url.dll,FileProtocolHandler` hands the
        /// URL to the default browser without a shell.
        fn open_url(&self, url: &str) -> Result<(), String> {
            validate_url(url)?;
            Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", url])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| trf!("Couldn't open \"{url}\": {e}", "„{url}“ liess sich nicht öffnen: {e}"))?;
            Ok(())
        }

        fn run_script(&self, script: &str) -> Result<(), String> {
            let script = script.trim();
            if script.is_empty() {
                return Err(tr("Empty script.", "Das Skript ist leer.").into());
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
                .map_err(|e| trf!("Script failed to start: {e}", "Das Skript liess sich nicht starten: {e}"))?;
            Ok(())
        }

        fn reveal_path(&self, path: &Path) -> Result<(), String> {
            Command::new("explorer")
                .arg(path)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| trf!("Couldn't open {}: {e}", "{} liess sich nicht öffnen: {e}", path.display()))?;
            Ok(())
        }

        /// No shell: Explorer opens the entry of its own list of programs.
        fn launch_installed(&self, id: &str) -> Result<(), String> {
            Command::new("explorer")
                .arg(format!("shell:AppsFolder\\{id}"))
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| trf!("Couldn't start \"{id}\": {e}", "„{id}“ liess sich nicht starten: {e}"))?;
            Ok(())
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::validate_url;
    use crate::lang::{tr, trf};
    use std::path::Path;
    use std::process::Command;

    pub struct MacAdapter;

    /// `open` hands off to Launch Services the same way Windows' `start`
    /// hands off to the shell: it resolves app names, bundle paths and
    /// registered URL handlers alike, and returns as soon as the target
    /// process is spawned.
    fn spawn_open(args: &[&str], context: &str) -> Result<(), String> {
        Command::new("open")
            .args(args)
            .spawn()
            .map_err(|e| trf!("Couldn't start \"{context}\": {e}", "„{context}“ liess sich nicht starten: {e}"))?;
        Ok(())
    }

    impl super::OsAdapter for MacAdapter {
        fn launch_app(&self, target: &str) -> Result<(), String> {
            let target = target.trim();
            if target.is_empty() {
                return Err(tr("Empty launch target.", "Das Startziel ist leer.").into());
            }
            spawn_open(&["-a", target], target)
        }

        fn open_url(&self, url: &str) -> Result<(), String> {
            validate_url(url)?;
            spawn_open(&[url], url)
        }

        fn run_script(&self, script: &str) -> Result<(), String> {
            let script = script.trim();
            if script.is_empty() {
                return Err(tr("Empty script.", "Das Skript ist leer.").into());
            }
            let mut cmd = Command::new("sh");
            if script.to_lowercase().ends_with(".sh") {
                cmd.arg(script);
            } else {
                cmd.args(["-c", script]);
            }
            cmd.spawn()
                .map_err(|e| trf!("Script failed to start: {e}", "Das Skript liess sich nicht starten: {e}"))?;
            Ok(())
        }

        fn reveal_path(&self, path: &Path) -> Result<(), String> {
            Command::new("open")
                .arg(path)
                .spawn()
                .map_err(|e| trf!("Couldn't open {}: {e}", "{} liess sich nicht öffnen: {e}", path.display()))?;
            Ok(())
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::validate_url;
    use crate::lang::{tr, trf};
    use std::path::Path;
    use std::process::Command;

    pub struct LinuxAdapter;

    impl super::OsAdapter for LinuxAdapter {
        fn launch_app(&self, target: &str) -> Result<(), String> {
            let target = target.trim();
            if target.is_empty() {
                return Err(tr("Empty launch target.", "Das Startziel ist leer.").into());
            }
            // Routed through a shell (mirrors `cmd /C start`) so PATH lookup
            // and any args embedded in `target` resolve the same way a
            // desktop launcher's exec line would.
            super::check_launch_target(target, super::SH_METACHARS)?;
            Command::new("sh")
                .args(["-c", target])
                .spawn()
                .map_err(|e| trf!("Couldn't start \"{target}\": {e}", "„{target}“ liess sich nicht starten: {e}"))?;
            Ok(())
        }

        fn open_url(&self, url: &str) -> Result<(), String> {
            validate_url(url)?;
            Command::new("xdg-open")
                .arg(url)
                .spawn()
                .map_err(|e| trf!("Couldn't start \"{url}\": {e}", "„{url}“ liess sich nicht starten: {e}"))?;
            Ok(())
        }

        fn run_script(&self, script: &str) -> Result<(), String> {
            let script = script.trim();
            if script.is_empty() {
                return Err(tr("Empty script.", "Das Skript ist leer.").into());
            }
            let mut cmd = Command::new("sh");
            if script.to_lowercase().ends_with(".sh") {
                cmd.arg(script);
            } else {
                cmd.args(["-c", script]);
            }
            cmd.spawn()
                .map_err(|e| trf!("Script failed to start: {e}", "Das Skript liess sich nicht starten: {e}"))?;
            Ok(())
        }

        fn reveal_path(&self, path: &Path) -> Result<(), String> {
            Command::new("xdg-open")
                .arg(path)
                .spawn()
                .map_err(|e| trf!("Couldn't open {}: {e}", "{} liess sich nicht öffnen: {e}", path.display()))?;
            Ok(())
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod stub {
    use crate::lang::tr;

    /// Desktop targets are windows/macos/linux; anything else (e.g. other
    /// Unix variants) gets honest errors instead of silent no-ops (spec §11
    /// reliability) rather than a half-guessed adapter.
    pub struct StubAdapter;

    impl super::OsAdapter for StubAdapter {
        fn launch_app(&self, _target: &str) -> Result<(), String> {
            Err(tr("Launching apps isn't implemented on this OS yet.", "Apps starten geht auf diesem Betriebssystem noch nicht.").into())
        }
        fn open_url(&self, url: &str) -> Result<(), String> {
            super::validate_url(url)?;
            Err(tr("Opening URLs isn't implemented on this OS yet.", "Adressen öffnen geht auf diesem Betriebssystem noch nicht.").into())
        }
        fn run_script(&self, _script: &str) -> Result<(), String> {
            Err(tr("Running scripts isn't implemented on this OS yet.", "Skripte ausführen geht auf diesem Betriebssystem noch nicht.").into())
        }
        fn reveal_path(&self, _path: &std::path::Path) -> Result<(), String> {
            Err(tr("Revealing folders isn't implemented on this OS yet.", "Ordner anzeigen geht auf diesem Betriebssystem noch nicht.").into())
        }
    }
}

pub fn adapter() -> &'static dyn OsAdapter {
    #[cfg(target_os = "windows")]
    {
        static ADAPTER: windows::WindowsAdapter = windows::WindowsAdapter;
        &ADAPTER
    }
    #[cfg(target_os = "macos")]
    {
        static ADAPTER: macos::MacAdapter = macos::MacAdapter;
        &ADAPTER
    }
    #[cfg(target_os = "linux")]
    {
        static ADAPTER: linux::LinuxAdapter = linux::LinuxAdapter;
        &ADAPTER
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        static ADAPTER: stub::StubAdapter = stub::StubAdapter;
        &ADAPTER
    }
}

#[cfg(test)]
mod tests {
    use super::{
        check_launch_target, has_shell_chaining, run_script_guarded, validate_url, CMD_METACHARS,
        SH_METACHARS,
    };

    #[test]
    fn detects_each_shell_chain_marker() {
        for bad in ["a; b", "a & b", "a | b", "a`b`", "a$(b)", "a\nb", "a\rb"] {
            assert!(has_shell_chaining(bad), "expected {bad:?} to be flagged");
        }
    }

    #[test]
    fn allows_plain_script_names_and_paths() {
        for ok in ["backup.ps1", "C:\\scripts\\deploy.sh", "my-script"] {
            assert!(!has_shell_chaining(ok), "expected {ok:?} to be allowed");
        }
    }

    #[test]
    fn off_hard_blocks_even_a_clean_target() {
        let err = run_script_guarded("off", "backup.ps1").unwrap_err();
        assert!(err.contains("disabled"));
    }

    #[test]
    fn registered_only_rejects_chaining_before_touching_the_adapter() {
        let err = run_script_guarded("registered_only", "backup.ps1 & calc.exe").unwrap_err();
        assert!(err.contains("shell-chaining"));
    }

    #[test]
    fn unknown_policy_is_rejected_not_silently_allowed() {
        let err = run_script_guarded("wide_open", "backup.ps1").unwrap_err();
        assert!(err.contains("Unknown script_policy"));
    }

    #[test]
    fn registered_only_falls_through_to_the_adapter_for_clean_targets() {
        // Empty target is rejected by every adapter before anything spawns,
        // so this exercises the pass-through path without launching a
        // process: reaching "Empty script." (not the chaining error) proves
        // registered_only let a clean target through to run_script.
        let err = run_script_guarded("registered_only", "").unwrap_err();
        assert!(err.contains("Empty script"));
    }

    #[test]
    fn prompt_defers_to_the_adapter_without_a_rust_side_confirmation() {
        let err = run_script_guarded("prompt", "").unwrap_err();
        assert!(err.contains("Empty script"));
    }

    #[test]
    fn accepts_http_and_https() {
        assert!(validate_url("http://example.com").is_ok());
        assert!(validate_url("https://example.com/path?q=1").is_ok());
    }

    #[test]
    fn rejects_other_schemes() {
        // file:// and javascript: are the two that matter most — either
        // would let a voice command reach outside the browser sandbox this
        // check exists to enforce.
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("ftp://example.com").is_err());
    }

    #[test]
    fn rejects_empty_and_schemeless_input() {
        assert!(validate_url("").is_err());
        assert!(validate_url("example.com").is_err());
    }

    #[test]
    fn accepts_urls_with_query_separators_and_encoded_words() {
        // `&` is legal in a URL; Windows no longer passes URLs through cmd.
        assert!(validate_url("https://www.google.com/maps/search/?api=1&query=New%20York").is_ok());
    }

    #[test]
    fn rejects_urls_that_could_split_into_more_arguments() {
        for bad in [
            "https://x.dev/a b",
            "https://x.dev/\"calc",
            "https://x.dev/\tq",
            "https://x.dev/\nq",
        ] {
            assert!(validate_url(bad).is_err(), "expected {bad:?} to be rejected");
        }
    }

    #[test]
    fn launch_targets_cannot_chain_a_second_command() {
        for bad in ["notepad & calc", "spotify | x", "a > b", "a^b", "\"a\" & b", "a\nb"] {
            assert!(check_launch_target(bad, CMD_METACHARS).is_err(), "cmd: {bad:?}");
        }
        for bad in ["firefox; rm -rf ~", "a && b", "a | b", "$(id)", "`id`", "a\nb"] {
            assert!(check_launch_target(bad, SH_METACHARS).is_err(), "sh: {bad:?}");
        }
    }

    #[test]
    fn plain_launch_targets_pass() {
        for ok in [
            "notepad",
            "C:\\Program Files\\App\\app.exe",
            "\"C:\\Tools\\My App\\app.exe\" --profile work",
            "%LOCALAPPDATA%\\x.exe",
            "spotify:",
        ] {
            assert!(check_launch_target(ok, CMD_METACHARS).is_ok(), "cmd: {ok:?}");
        }
        for ok in ["firefox", "\"/opt/my app/run\" --new-window", "code ~/notes"] {
            assert!(check_launch_target(ok, SH_METACHARS).is_ok(), "sh: {ok:?}");
        }
    }

    #[test]
    fn rejects_case_variant_and_leading_whitespace_schemes() {
        // starts_with is case- and whitespace-sensitive by design: this
        // documents that "HTTP://" or " http://" are rejected, not silently
        // normalized.
        assert!(validate_url("HTTP://example.com").is_err());
        assert!(validate_url(" http://example.com").is_err());
    }
}
