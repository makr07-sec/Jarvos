// What the assistant may do. Every tool call Claude makes passes one of the
// checks below, in Rust, before anything happens (docs/ASSISTANT.md):
//
//   without asking   read, search, open programs and web pages, timers
//   after a yes      write files, run commands, start Claude jobs
//   never            delete, pay, send, read secrets
//
// Claude's request is untrusted: a web page or a file it read can have put
// words in its mouth. So the rules look at what would happen, never at the
// reason Claude gives.
//
// The command check is a list of known-bad words, not a sandbox: a program
// that deletes something under a harmless name gets past it. That is why every
// command is also shown in full and needs a spoken yes.

use crate::lang::{tr, trf};
use std::path::{Component, Path, PathBuf};

/// The folders the checks are relative to.
#[derive(Debug, Clone)]
pub struct Places {
    /// The user's home folder, canonical.
    pub home: PathBuf,
}

impl Places {
    pub fn detect() -> Option<Self> {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
        let home = PathBuf::from(home);
        Some(Self { home: canonical(&home).unwrap_or(home) })
    }
}

/// `canonicalize` without the `\\?\` prefix Windows adds, which programs we
/// hand the path to don't all understand. Resolves links and short (8.3)
/// names, so a check sees the real file.
pub fn canonical(path: &Path) -> Option<PathBuf> {
    let real = std::fs::canonicalize(path).ok()?;
    let text = real.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => Some(PathBuf::from(rest)),
        _ => Some(real),
    }
}

// ---------- secrets ----------

/// File endings of keys, certificates and password stores.
const SECRET_ENDINGS: &[&str] = &[
    ".pem", ".key", ".p8", ".p12", ".pfx", ".jks", ".keystore", ".kdbx", ".kdb", ".ppk", ".ovpn", ".gpg", ".asc", ".wallet",
];

/// Words that make a file name one we don't open. Matched anywhere in it.
const SECRET_WORDS: &[&str] = &[
    "secret", "passwor", "passwort", "kennwort", "credential", "zugangsdaten", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
    "ssh-key", "ssh_key", "private-key", "private_key", "privatekey", "api-key", "api_key", "apikey", "recovery-code",
    "wiederherstellungscode", "seed-phrase", "seedphrase", ".npmrc", ".netrc", "_netrc", ".pypirc", ".git-credentials",
    ".htpasswd", "authorized_keys", "known_hosts", "login data", "cookies.sqlite", "key4.db", "logins.json",
];

/// Folders whose whole content is off limits, wherever they are.
const SECRET_FOLDERS: &[&str] = &["ssh", "secrets", "appdata", "$recycle.bin", "system volume information"];

fn is_env_file(name: &str) -> bool {
    // `.env`, `.env.production`, `prod.env`; the published `.env.example` is fine.
    let example = ["example", "sample", "template"].iter().any(|w| name.contains(w));
    !example && (name == ".env" || name.starts_with(".env.") || name.ends_with(".env") || name == ".envrc")
}

fn secret_name(name: &str) -> bool {
    let name = name.to_lowercase();
    is_env_file(&name)
        || SECRET_ENDINGS.iter().any(|e| name.ends_with(e))
        || SECRET_WORDS.iter().any(|w| name.contains(w))
}

/// True for a path the assistant never reads: keys, password files, every
/// `.env`, everything under AppData, and every dot-folder directly in the home
/// folder (`.ssh`, `.aws`, `.claude`, ...). `path` should be
/// canonical, so a link can't rename a secret into something harmless.
pub fn secret_path(places: &Places, path: &Path) -> bool {
    let text = path.to_string_lossy();
    // Another computer's share (opening one also sends the Windows sign-in
    // there), or an alternate data stream (`notes.txt:hidden`).
    let after_drive = text.get(2..).unwrap_or("");
    if text.starts_with(r"\\") || text.starts_with("//") || (cfg!(windows) && after_drive.contains(':')) {
        return true;
    }
    if let Ok(rest) = path.strip_prefix(&places.home) {
        if let Some(Component::Normal(first)) = rest.components().next() {
            if first.to_string_lossy().starts_with('.') {
                return true;
            }
        }
    }
    path.components().any(|c| match c {
        Component::Normal(name) => {
            let name = name.to_string_lossy().to_lowercase();
            SECRET_FOLDERS.contains(&name.as_str()) || secret_name(&name)
        }
        _ => false,
    })
}

fn secret_refused() -> String {
    tr(
        "That file may hold passwords or keys. JarvOS never reads those.",
        "In dieser Datei können Passwörter oder Schlüssel stehen. Die liest JarvOS nie.",
    )
    .into()
}

/// The real path of something the assistant wants to read, or why not.
pub fn check_read(places: &Places, path: &str) -> Result<PathBuf, String> {
    let given = expand_home(places, path);
    // Before touching the disk: only opening `\\server\share` is already a request.
    if secret_path(places, &given) {
        return Err(secret_refused());
    }
    if !given.is_absolute() {
        return Err(tr("Give the full path.", "Gib den ganzen Pfad an.").into());
    }
    let real = canonical(&given).ok_or_else(|| tr("There is no such file or folder.", "Diese Datei oder diesen Ordner gibt es nicht.").to_string())?;
    if secret_path(places, &real) {
        return Err(secret_refused());
    }
    Ok(real)
}

/// `~/x` and `~\x` mean the home folder.
pub fn expand_home(places: &Places, path: &str) -> PathBuf {
    let path = path.trim();
    match path.strip_prefix("~/").or_else(|| path.strip_prefix(r"~\")) {
        Some(rest) => places.home.join(rest),
        None if path == "~" => places.home.clone(),
        None => PathBuf::from(path),
    }
}

/// Where a new file may go: a path in the home folder that doesn't exist yet,
/// in a folder that does. Nothing is ever overwritten.
pub fn check_new_file(places: &Places, path: &str) -> Result<PathBuf, String> {
    let given = expand_home(places, path);
    if secret_path(places, &given) {
        return Err(secret_refused());
    }
    let (Some(folder), Some(name)) = (given.parent(), given.file_name()) else {
        return Err(tr("Give the full path.", "Gib den ganzen Pfad an.").into());
    };
    // Windows drops a dot or space at the end: `run.bat.` would become `run.bat`.
    if name.to_string_lossy().ends_with(['.', ' ']) {
        return Err(tr("A file name can't end in a dot or a space.", "Ein Dateiname darf nicht mit einem Punkt oder Leerzeichen enden.").into());
    }
    let folder = canonical(folder).ok_or_else(|| tr("That folder doesn't exist.", "Diesen Ordner gibt es nicht.").to_string())?;
    let real = folder.join(name);
    if secret_path(places, &real) {
        return Err(secret_refused());
    }
    if !real.starts_with(&places.home) || real.parent() == Some(places.home.as_path()) {
        return Err(tr("New files only go into a folder inside your own user folder.", "Neue Dateien kommen nur in einen Ordner in deinem Benutzerordner.").into());
    }
    if starts_by_itself(&real) {
        return Err(tr("JarvOS doesn't write programs or scripts itself. Start a Claude job for that.", "Programme und Skripte schreibt JarvOS nicht selbst. Starte dafür einen Claude-Auftrag.").into());
    }
    if real.symlink_metadata().is_ok() {
        return Err(tr("That file already exists, and JarvOS never overwrites one. Pick another name.", "Diese Datei gibt es schon, und JarvOS überschreibt nie eine. Nimm einen anderen Namen.").into());
    }
    Ok(real)
}

/// Endings Windows (or a shell) runs when the file is opened.
const RUNNABLE: &[&str] = &[
    "exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "msi", "msix", "msixbundle", "appx",
    "appxbundle", "appinstaller", "scr", "pif", "cpl", "hta", "lnk", "url", "reg", "inf", "jar", "sh", "py", "pyw", "scf",
    "library-ms", "search-ms", "settingcontent-ms", "application", "gadget", "msc", "chm", "hlp", "xll", "iso", "img", "vhd",
    "vhdx", "desktop", "command", "app",
];

fn starts_by_itself(path: &Path) -> bool {
    path.extension().is_some_and(|e| RUNNABLE.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// A file or folder to open with its own program. Files that run something are
/// refused: that would be "run a command" without the yes.
pub fn check_open_path(places: &Places, path: &str) -> Result<PathBuf, String> {
    let real = check_read(places, path)?;
    if real.is_file() && starts_by_itself(&real) {
        return Err(tr("That file is a program or a script. JarvOS doesn't start those by opening them.", "Diese Datei ist ein Programm oder Skript. Solche startet JarvOS nicht über das Öffnen.").into());
    }
    Ok(real)
}

/// One of these makes a folder a project.
const PROJECT_FILES: &[&str] = &[".git", "package.json", "Cargo.toml", "pyproject.toml", "go.mod", "pom.xml", "CLAUDE.md", "README.md"];

/// A folder a Claude job may work in: a real project folder, not the home
/// folder or one of its standard folders as a whole.
pub fn check_job_folder(places: &Places, path: &str) -> Result<PathBuf, String> {
    let real = check_read(places, path)?;
    let depth = real.strip_prefix(&places.home).map(|r| r.components().count()).unwrap_or(0);
    // Right below the user folder are Desktop, Documents and the like, but
    // some people keep a project there.
    let project = || PROJECT_FILES.iter().any(|f| real.join(f).exists());
    if !real.is_dir() || depth == 0 || (depth == 1 && !project()) {
        return Err(tr(
            "A job needs one project folder inside your user folder, not the whole desktop or user folder.",
            "Ein Auftrag braucht einen einzelnen Projektordner in deinem Benutzerordner, nicht den ganzen Desktop oder Benutzerordner.",
        )
        .into());
    }
    Ok(real)
}

// ---------- web addresses ----------

#[derive(Debug, PartialEq, Eq)]
pub enum UrlVerdict {
    Allow,
    /// Something private was read in this conversation, so the address itself
    /// could carry it out: the user hears the host and decides.
    Ask(String),
}

/// Longest query string that goes out without a question.
const PLAIN_QUERY_CHARS: usize = 200;

/// Public services that only answer: nobody who wrote a web page could read
/// what is sent there, so they stay open after something private was read.
const ANSWERING_HOSTS: &[&str] =
    &["open-meteo.com", "wikipedia.org", "meteoschweiz.admin.ch", "meteoswiss.admin.ch", "srf.ch", "sbb.ch", "opendata.ch", "admin.ch"];

fn only_answers(host: &str) -> bool {
    ANSWERING_HOSTS.iter().any(|h| host.strip_suffix(h).is_some_and(|rest| rest.is_empty() || rest.ends_with('.')))
}

/// Only public http(s) pages. `private_seen`: a file, the screen or notes were
/// read in this conversation.
pub fn check_url(url: &str, private_seen: bool) -> Result<UrlVerdict, String> {
    let refused = || tr("JarvOS only opens public web pages.", "JarvOS öffnet nur öffentliche Webseiten.").to_string();
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| refused())?;
    if !matches!(parsed.scheme(), "https" | "http") || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(refused());
    }
    let host = parsed.host_str().unwrap_or("").trim_end_matches('.').to_lowercase();
    if private_host(&host) {
        return Err(refused());
    }
    let carries = parsed.query().map_or(0, str::len) + parsed.fragment().map_or(0, str::len);
    if (private_seen && !only_answers(&host)) || carries > PLAIN_QUERY_CHARS || url.len() > 600 {
        return Ok(UrlVerdict::Ask(host));
    }
    Ok(UrlVerdict::Allow)
}

/// This computer, the home network, or a name that isn't a public one.
fn private_host(host: &str) -> bool {
    use std::net::{IpAddr, Ipv6Addr};
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast() || v4.octets()[0] == 100
            }
            IpAddr::V6(v6) => {
                v6 == Ipv6Addr::LOCALHOST || v6.is_unspecified() || v6.to_ipv4_mapped().is_some() || matches!(v6.segments()[0] & 0xfe00, 0xfc00 | 0xfe00)
            }
        };
    }
    !host.contains('.')
        || [".local", ".localhost", ".internal", ".lan", ".home", ".arpa", ".fritz.box", ".home.arpa"].iter().any(|end| host.ends_with(end))
}

// ---------- commands ----------

/// Who wants to run the command. A job may change files in its own project
/// (that is what its yes was for), so replacing a file is fine there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Runner {
    Voice,
    Job,
}

/// Program and cmdlet names that delete, wipe or uninstall.
const DELETE_WORDS: &[&str] = &[
    "rm", "del", "erase", "rd", "rmdir", "ri", "remove-item", "clear-content", "clc", "clear-recyclebin", "clear-disk",
    "format-volume", "diskpart", "unlink", "shred", "srm", "trash", "cipher", "vssadmin", "wbadmin",
    "remove-itemproperty", "remove-psdrive", "uninstall-package", "uninstall-module", "remove-appxpackage", "sdelete",
    "truncate", "mkfs", "dd", "rimraf", "del-cli", "trash-cli",
];

/// Parts of a command that delete or throw work away.
const DELETE_PARTS: &[&str] = &[
    ".delete(", "::delete", ".remove(", "rmtree", "unlinksync", "rmsync", "rmdirsync", "removesync", " -delete", "drop table",
    "drop database", "drop schema", "delete from", " prune",
    "winget uninstall", "choco uninstall", "/mir", "--delete", "reg delete", "os.remove", "os.unlink", "db reset", "migrate reset",
    "flushall", "flushdb",
];

/// Programs that move data to another computer, or act there.
const SEND_WORDS: &[&str] = &[
    "curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod", "start-bitstransfer", "bitsadmin", "certutil", "ssh",
    "scp", "sftp", "ftp", "tftp", "rsync", "rclone", "nc", "ncat", "netcat", "telnet", "send-mailmessage", "sendmail", "mail",
    "gh", "glab", "vercel", "netlify", "wrangler", "stripe", "twine", "aws", "az", "gcloud", "firebase", "supabase", "heroku",
    "kubectl", "helm", "terraform", "pulumi", "ansible", "ansible-playbook", "flyctl", "railway", "eas", "fastlane", "new-pssession", "enter-pssession", "invoke-command", "msg", "tailscale",
];

const SEND_PARTS: &[&str] = &[
    "net.webclient", "httpclient", "net.sockets", "net.mail", "webrequest]", "mailto:", "requests.post", "urlopen(", "fetch(",
    "net use",
];

/// Ways to hide what a command does, so a yes would be given blind.
const HIDDEN_PARTS: &[&str] = &[
    "-encodedcommand", "-enc ", "-ec ", "frombase64", "base64 -d", "base64 --decode", "invoke-expression", "iex ", "iex(", "[char]",
    "scriptblock]::create", "| sh", "| bash", "|sh", "|bash", "| iex", "|iex", "eval ",
];

/// Changes to the system itself: accounts, start-up, security, other rights.
const SYSTEM_WORDS: &[&str] = &[
    "runas", "sudo", "schtasks", "register-scheduledtask", "new-service", "set-service", "set-executionpolicy", "netsh", "bcdedit",
    "takeown", "icacls", "set-acl", "add-mppreference", "set-mppreference", "crontab", "regedit", "new-localuser", "set-itemproperty",
    "new-itemproperty", "reg", "sc", "wmic", "mshta", "rundll32", "regsvr32",
];

/// Overwriting a file loses what was in it. Copying does that without a word
/// when the target exists.
const OVERWRITE_WORDS: &[&str] = &[
    "set-content", "sc", "out-file", "tee-object", "-force", "/y", "copy", "cp", "copy-item", "cpi", "xcopy", "robocopy", "tar",
    "export-csv", "epcsv", "export-clixml", "start-transcript",
];

/// More than this can't be read at a glance, so a yes would be given blind.
const VOICE_COMMAND_CHARS: usize = 600;
const VOICE_COMMAND_LINES: usize = 8;
/// Nobody needs this many spaces in a row; they push the rest out of sight.
const PADDING: &str = "                    ";

/// Words of a command as the shell would see them, without the quoting tricks
/// that spell `del` as `d"e"l` or ``d`el``.
fn plain(command: &str) -> String {
    let mut out = String::with_capacity(command.len());
    let mut command = command.to_lowercase().replace("\r\n", "\n");
    // A command that goes on in the next line is still one command.
    for on in ["`\n", "\\\n", "^\n"] {
        command = command.replace(on, " ");
    }
    for c in command.chars() {
        match c {
            '`' | '^' | '"' | '\'' => {}
            '\u{a0}' | '\t' => out.push(' '),
            c => out.push(c),
        }
    }
    let mut squeezed = String::with_capacity(out.len());
    for c in out.chars() {
        if c != ' ' || !squeezed.ends_with(' ') {
            squeezed.push(c);
        }
    }
    squeezed
}

/// Every word of the command, and the program name of every path in it
/// (`C:\tools\curl.exe` counts as `curl`).
fn words(plain: &str) -> Vec<String> {
    plain
        .split(|c: char| c.is_whitespace() || matches!(c, ';' | '|' | '&' | '(' | ')' | '{' | '}' | ',' | '=' | '<' | '>' | '[' | ']'))
        .filter(|w| !w.is_empty())
        .flat_map(|w| {
            [w.to_string(), program(w).to_string()]
        })
        .collect()
}

/// `C:\tools\curl.exe` is `curl`.
fn program(word: &str) -> &str {
    let base = word.rsplit(['/', '\\']).next().unwrap_or(word);
    [".exe", ".cmd", ".bat", ".com", ".ps1"].iter().find_map(|e| base.strip_suffix(e)).unwrap_or(base)
}

/// What a command would do that isn't allowed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Harm {
    Delete,
    Send,
    System,
    Secret,
}

/// The single commands of a line, each as its words.
fn calls(plain: &str) -> impl Iterator<Item = Vec<&str>> {
    plain.split([';', '|', '&', '\n', '\r', '(', ')', '{', '}']).map(|c| c.split_whitespace().collect::<Vec<_>>()).filter(|c| !c.is_empty())
}

/// Programs whose first word alone doesn't tell what they do.
fn harm(call: &[&str]) -> Option<Harm> {
    let at = |name: &str| call.iter().position(|w| program(w) == name);
    let any = |list: &[&str], from: usize| call[from..].iter().any(|w| list.contains(w));
    if let Some(i) = at("git") {
        return git_harm(&call[i + 1..]);
    }
    for name in ["npm", "pnpm", "yarn", "bun", "npx", "cargo", "gem", "poetry", "uv", "dotnet", "nuget", "mvn", "gradle", "lerna", "changeset"] {
        if let Some(i) = at(name) {
            if any(&["publish", "unpublish", "deploy", "login", "adduser", "token", "yank", "owner"], i + 1) {
                return Some(Harm::Send);
            }
        }
    }
    for name in ["docker", "podman", "docker-compose"] {
        if let Some(i) = at(name) {
            if any(&["push", "login"], i + 1) {
                return Some(Harm::Send);
            }
            if any(&["prune", "rmi"], i + 1) || any(&["down"], i + 1) && any(&["-v", "--volumes"], i + 1) {
                return Some(Harm::Delete);
            }
        }
    }
    // The environment holds keys; these print all of it.
    let rest = &call[1..];
    let lists = match program(call[0]) {
        "env" => rest.iter().all(|w| w.starts_with('-') || w.contains('=')),
        "set" => rest.is_empty(),
        "export" | "declare" | "typeset" => rest.iter().all(|w| w.starts_with('-')),
        "compgen" => true,
        "cmd" => rest.contains(&"set"),
        _ => false,
    };
    lists.then_some(Harm::Secret)
}

/// `words`: what follows `git`. Its general options come before the real
/// command: `git -C folder push`.
fn git_harm(words: &[&str]) -> Option<Harm> {
    let mut i = 0;
    while let Some(option) = words.get(i).filter(|w| w.starts_with('-')) {
        let with_value = matches!(*option, "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--exec-path" | "--config-env" | "--attr-source" | "--super-prefix");
        // A setting can name a program that git then runs.
        let setting = words.get(i + 1).filter(|_| with_value).is_some_and(|v| {
            v.contains('=') && ["alias", "command", "hook", "askpass", "helper", "fsmonitor", "editor", "pager", "textconv", "external", "!"].iter().any(|s| v.contains(s))
        });
        if setting {
            return Some(Harm::System);
        }
        i += if with_value { 2 } else { 1 };
    }
    let command = *words.get(i)?;
    let rest = &words[i + 1..];
    let any = |list: &[&str]| rest.iter().any(|w| list.contains(w));
    let plain: Vec<&&str> = rest.iter().filter(|w| !w.starts_with('-')).collect();
    let delete = match command {
        "push" | "send-email" | "send-pack" | "http-push" | "daemon" | "svn" | "p4" => return Some(Harm::Send),
        // Reading a setting is fine; a new one can plant a program.
        "config" => return (!any(&["--get", "--get-all", "--list", "-l", "get", "list"])).then_some(Harm::System),
        "clean" | "restore" | "rm" | "prune" | "gc" | "filter-branch" | "filter-repo" | "update-ref" => true,
        "reset" => any(&["--hard", "--merge", "--keep"]),
        // `git checkout file.txt` throws the changes in it away.
        "checkout" => any(&["--", ".", "-f", "--force"]) || !any(&["-b", "--orphan"]) && (plain.len() > 1 || plain.iter().any(|w| w.contains('.'))),
        "switch" => any(&["-f", "--force", "--discard-changes"]),
        "branch" | "tag" => any(&["-d", "--delete", "-f", "--force"]),
        "stash" => any(&["drop", "clear"]),
        "reflog" => any(&["expire", "delete"]),
        "worktree" | "remote" => any(&["remove", "rm", "prune"]),
        "submodule" => any(&["deinit", "foreach"]),
        _ => false,
    };
    delete.then_some(Harm::Delete)
}

/// `>` that replaces a file; `>>`, `2>&1` and `> $null` don't.
fn overwrites(plain: &str) -> bool {
    let bytes = plain.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'>' {
            if bytes.get(i + 1) == Some(&b'>') {
                i += 2;
                continue;
            }
            let target = plain[i + 1..].trim_start();
            let name = target.split(|c: char| c.is_whitespace() || matches!(c, ';' | '|' | ')' | '}')).next().unwrap_or("");
            if !target.starts_with('&') && !["$null", "/dev/null", "nul"].contains(&name) {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// `format c:`; the word alone is also "npm run format".
fn formats_a_drive(words: &[String]) -> bool {
    words.iter().any(|w| w == "format") && words.iter().any(|w| w.len() == 2 && w.ends_with(':'))
}

/// Whether a command may be proposed at all. Ok means "ask the user", never
/// "just run it".
pub fn check_command(command: &str, runner: Runner) -> Result<(), String> {
    let plain = plain(command);
    let words = words(&plain);
    let has_word = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()));
    let has_part = |list: &[&str]| list.iter().any(|p| plain.contains(p));

    if plain.trim().is_empty() || command.len() > 2_000 || command.chars().any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t') {
        return Err(tr("That command is empty, too long or holds unreadable characters.", "Dieser Befehl ist leer, zu lang oder enthält unlesbare Zeichen.").into());
    }
    if runner == Runner::Voice
        && (command.chars().count() > VOICE_COMMAND_CHARS || command.lines().count() > VOICE_COMMAND_LINES || command.contains(PADDING))
    {
        return Err(tr("That command is too long to check on the screen. Start a Claude job for that.", "Dieser Befehl ist zu lang, um ihn auf dem Bildschirm zu prüfen. Starte dafür einen Claude-Auftrag.").into());
    }
    if has_part(HIDDEN_PARTS) {
        return Err(tr("That command hides what it does, so JarvOS doesn't run it.", "Dieser Befehl versteckt, was er tut. JarvOS führt ihn nicht aus.").into());
    }
    let harms: Vec<Harm> = calls(&plain).filter_map(|c| harm(&c)).collect();
    if has_word(DELETE_WORDS) || has_part(DELETE_PARTS) || formats_a_drive(&words) || harms.contains(&Harm::Delete) {
        return Err(tr("That would delete something. JarvOS never deletes.", "Das würde etwas löschen. JarvOS löscht nie.").into());
    }
    if has_word(SEND_WORDS) || has_part(SEND_PARTS) || harms.contains(&Harm::Send) {
        return Err(tr("That would send something or act on another computer. JarvOS never does that.", "Das würde etwas senden oder auf einem anderen Computer handeln. Das macht JarvOS nie.").into());
    }
    if words.iter().any(|w| secret_word(w)) || has_part(ENVIRONMENT_PARTS) || harms.contains(&Harm::Secret) {
        return Err(secret_refused());
    }
    let hooks = words.iter().any(|w| w.split(['/', '\\']).any(|p| HOOK_FOLDERS.contains(&p)));
    if has_word(SYSTEM_WORDS) || harms.contains(&Harm::System) || hooks {
        return Err(tr("That changes the system itself. JarvOS doesn't do that.", "Das verändert das System selbst. Das macht JarvOS nicht.").into());
    }
    if runner == Runner::Voice && (has_word(OVERWRITE_WORDS) || overwrites(&plain)) {
        return Err(tr("That could overwrite a file. JarvOS never does that.", "Das könnte eine Datei überschreiben. Das macht JarvOS nie.").into());
    }
    Ok(())
}

/// Folders whose files start programs by themselves later, outside these
/// rules: git's and husky's hooks, Claude Code's settings.
pub const HOOK_FOLDERS: &[&str] = &[".git", ".husky", ".claude"];

/// Ways for a program to read the whole environment.
const ENVIRONMENT_PARTS: &[&str] = &["getenvironmentvariable", "process.env", "os.environ", "environment]::"];

/// Environment variables with names like these never reach a command or a
/// Claude process JarvOS starts.
pub fn secret_variable(name: &str) -> bool {
    let name = name.to_uppercase();
    ["TOKEN", "SECRET", "PASSW", "KENNWORT", "CREDENTIAL", "API_KEY", "APIKEY", "PRIVATE_KEY", "ACCESS_KEY", "DATABASE_URL", "_DSN"]
        .iter()
        .any(|w| name.contains(w))
}

/// A word of a command that names a secret: a `.env`, a key file, one of the
/// off-limits folders, or the environment variables as a whole.
fn secret_word(word: &str) -> bool {
    let variable = word.strip_prefix("$env:").or_else(|| word.strip_prefix('$')).or_else(|| word.strip_prefix('%'));
    word.starts_with("env:") || word == "printenv" || variable.is_some_and(|v| secret_name(v) || secret_variable(v))
        || private_dot_folder(word)
        || word.split(['/', '\\']).any(|part| {
            // `.en*` finds `.env` as well.
            let wild = part.starts_with('.') && part.contains(['*', '?']);
            wild || secret_name(part) || matches!(part, ".ssh" | "ssh" | ".aws" | ".gnupg" | ".claude" | ".docker" | ".kube" | "appdata")
        })
}

/// Dot-folders that belong to a project.
const PROJECT_DOTS: &[&str] = &[
    ".", "..", ".git", ".github", ".gitlab", ".vscode", ".idea", ".venv", ".next", ".nuxt", ".husky", ".storybook", ".vite", ".cache",
    ".turbo", ".changeset", ".pytest_cache", ".gradle",
];

/// A path that goes into another dot-folder, or names one right in the user's
/// folder: programs keep their keys and sign-ins there.
fn private_dot_folder(word: &str) -> bool {
    let parts: Vec<&str> = word.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    parts.iter().enumerate().any(|(i, part)| {
        let at_home = i > 0 && matches!(parts[i - 1], "~" | "$home" | "$env:userprofile" | "%userprofile%") || i > 1 && parts[i - 2] == "users";
        part.starts_with('.') && !matches!(*part, "." | "..") && (at_home || i + 1 < parts.len() && !PROJECT_DOTS.contains(part))
    })
}

/// Beginnings of keys and tokens the big services hand out.
const TOKEN_STARTS: &[&str] = &[
    "sk-", "sk_live_", "sk_test_", "rk_live_", "rk_test_", "whsec_", "ghp_", "gho_", "ghs_", "github_pat_", "glpat-", "xoxb-", "xoxp-",
    "akia", "aiza", "eyj", "sf_live_", "re_", "sbp_", "npm_", "hf_", "-----begin",
];

const REMOVED: &str = "[key removed]";

/// What stands before a secret: `DB_PASSWORD=...`, `"token": "..."`.
const SECRET_LABELS: &[&str] = &["passwor", "passwd", "kennwort", "secret", "token", "api_key", "api-key", "apikey", "private_key", "access_key", "credential"];

/// `https://name:password@host` without the sign-in.
fn without_sign_ins(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (head, tail) = rest.split_at(at + 3);
        out.push_str(head);
        let end = tail.find(|c: char| c.is_whitespace() || matches!(c, '/' | '"' | '\'' | '<' | '>' | '?' | '#')).unwrap_or(tail.len());
        rest = match tail[..end].rfind('@') {
            Some(at) if at > 0 => {
                out.push_str(REMOVED);
                &tail[at..]
            }
            _ => tail,
        };
    }
    out + rest
}

/// `-----BEGIN ... KEY-----` up to its end, or to the end of the text.
fn without_key_blocks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("-----BEGIN") {
        out.push_str(&rest[..at]);
        out.push_str(REMOVED);
        rest = rest[at..].find("-----END").map_or("", |end| {
            let tail = &rest[at + end + 8..];
            tail.find("-----").map_or("", |close| &tail[close + 5..])
        });
    }
    out + rest
}

/// Second net under the file rules: anything that looks like a key is taken
/// out of a command's output or a search result before Claude sees it.
pub fn redact(text: &str) -> String {
    let text = without_key_blocks(&without_sign_ins(text));
    let is_edge = |c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '=' | ',' | ';' | '(' | ')' | '<' | '>' | '`' | ':' | '/' | '@' | '&' | '?' | '#' | '|' | '{' | '}' | '[' | ']');
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    // After a label like "password", and after its `=` or `:`.
    let (mut label, mut value) = (false, false);
    for c in text.chars().chain(std::iter::once('\n')) {
        if !is_edge(c) {
            word.push(c);
            continue;
        }
        if !word.is_empty() {
            let lower = word.to_lowercase();
            let key = word.len() >= 16 && TOKEN_STARTS.iter().any(|t| lower.starts_with(t));
            out.push_str(if key || value && word.chars().count() >= 8 { REMOVED } else { &word });
            // "Authorization: Bearer abc..."
            value = lower == "bearer";
            label = SECRET_LABELS.iter().any(|l| lower.contains(l));
            word.clear();
        }
        match c {
            '=' | ':' if label => (label, value) = (false, true),
            '"' | '\'' | ' ' | '=' | ':' => {}
            _ => (label, value) = (false, false),
        }
        out.push(c);
    }
    out.pop();
    out
}

/// "My Game (C:\...\my-game)" for a question: the name to say, the path to show.
pub fn folder_name(path: &Path) -> String {
    path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned())
}

/// The refusal for a tool this conversation doesn't have.
pub fn unknown_tool(name: &str) -> String {
    trf!("JarvOS has no tool called {name}.", "JarvOS hat kein Werkzeug namens {name}.")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A home folder with a few files, removed when the test ends.
    struct Home(PathBuf);

    impl Home {
        fn new() -> (Self, Places) {
            use std::sync::atomic::{AtomicU32, Ordering};
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!("jarvos-guard-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            for sub in ["Desktop/projekt", ".werkstatt", "Documents", "ssh"] {
                std::fs::create_dir_all(dir.join(sub)).unwrap();
            }
            for (file, text) in [
                ("Desktop/projekt/notes.txt", "hi"),
                ("Desktop/projekt/.env", "KEY=1"),
                ("Desktop/projekt/.env.example", "KEY="),
                ("Desktop/projekt/setup.bat", "echo"),
                (".werkstatt/secrets.env", "KEY=1"),
                ("ssh/server-ssh-key", "x"),
            ] {
                std::fs::write(dir.join(file), text).unwrap();
            }
            let home = canonical(&dir).unwrap();
            (Self(dir), Places { home })
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn at(places: &Places, rest: &str) -> String {
        places.home.join(rest).to_string_lossy().into_owned()
    }

    #[test]
    fn reads_ordinary_files_and_the_example_env() {
        let (_home, p) = Home::new();
        assert!(check_read(&p, &at(&p, "Desktop/projekt/notes.txt")).is_ok());
        assert!(check_read(&p, "~/Desktop/projekt/notes.txt").is_ok());
        assert!(check_read(&p, &at(&p, "Desktop/projekt/.env.example")).is_ok());
        assert!(check_read(&p, "notes.txt").is_err(), "relative paths have no place to start from");
        assert!(check_read(&p, &at(&p, "Desktop/nope.txt")).is_err());
    }

    #[test]
    fn never_reads_secrets() {
        let (_home, p) = Home::new();
        for secret in ["Desktop/projekt/.env", ".werkstatt/secrets.env", ".werkstatt", "ssh/server-ssh-key", "ssh"] {
            assert!(check_read(&p, &at(&p, secret)).is_err(), "{secret}");
        }
        // Names alone, whether or not the file exists.
        for name in [
            ".env.production", "prod.env", "server.pem", "upload.jks", "Passwörter.kdbx", "passwords.txt", "id_ed25519",
            "client_secret_1.json", "my-api-key.txt", "AppData/Roaming/x.txt", ".ssh/config", ".claude/history.jsonl",
        ] {
            assert!(secret_path(&p, &p.home.join(name)), "{name}");
        }
        for name in ["Desktop/keyboard.txt", "Documents/environment.md", "Desktop/monkey.png", "Desktop/projekt/.github/x.yml"] {
            assert!(!secret_path(&p, &p.home.join(name)), "{name}");
        }
    }

    #[test]
    fn never_opens_another_computers_share() {
        let (_home, p) = Home::new();
        for path in [r"\\server\share\x.txt", "//server/share/x.txt", r"\\?\UNC\server\share"] {
            assert!(check_read(&p, path).is_err(), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_does_not_rename_a_secret() {
        let (_home, p) = Home::new();
        let link = p.home.join("Desktop/projekt/harmless.txt");
        std::os::unix::fs::symlink(p.home.join(".werkstatt/secrets.env"), &link).unwrap();
        assert!(check_read(&p, &link.to_string_lossy()).is_err());
    }

    #[test]
    fn new_files_never_replace_one_and_are_never_programs() {
        let (_home, p) = Home::new();
        assert!(check_new_file(&p, "~/Desktop/Einkaufsliste.txt").is_ok());
        for path in [
            "~/Desktop/projekt/notes.txt", // exists
            "~/Desktop/nope/x.txt",        // no such folder
            "~/x.txt",                     // the home folder itself
            "~/Desktop/run.bat",
            "~/Desktop/run.bat.", // Windows drops the dot
            "~/Desktop/run.ps1",
            "~/Desktop/link.lnk",
            "~/.bashrc",
            "~/Desktop/projekt/.env.local",
            "/etc/cron.d/x",
        ] {
            assert!(check_new_file(&p, path).is_err(), "{path}");
        }
        // Climbing out through `..` ends up at the real folder.
        assert!(check_new_file(&p, "~/Desktop/../../x.txt").is_err());
    }

    #[test]
    fn opens_documents_and_folders_but_no_scripts() {
        let (_home, p) = Home::new();
        assert!(check_open_path(&p, "~/Desktop/projekt/notes.txt").is_ok());
        assert!(check_open_path(&p, "~/Desktop/projekt").is_ok());
        assert!(check_open_path(&p, "~/Desktop/projekt/setup.bat").is_err());
        assert!(check_open_path(&p, "~/Desktop/projekt/.env").is_err());
    }

    #[test]
    fn a_job_needs_one_project_folder() {
        let (_home, p) = Home::new();
        assert!(check_job_folder(&p, "~/Desktop/projekt").is_ok());
        for path in ["~", "~/Desktop", "~/ssh", "~/Desktop/projekt/notes.txt", "/"] {
            assert!(check_job_folder(&p, path).is_err(), "{path}");
        }
        let direct = p.home.join("mein-spiel");
        std::fs::create_dir(&direct).unwrap();
        assert!(check_job_folder(&p, "~/mein-spiel").is_err());
        std::fs::write(direct.join("package.json"), "{}").unwrap();
        assert!(check_job_folder(&p, "~/mein-spiel").is_ok());
    }

    #[test]
    fn web_addresses_are_public_ones() {
        assert_eq!(check_url("https://www.sbb.ch/de", false), Ok(UrlVerdict::Allow));
        assert_eq!(check_url("https://example.com/?q=wetter+zug", false), Ok(UrlVerdict::Allow));
        for url in [
            "http://127.0.0.1:11434/api", "http://localhost/x", "http://192.168.1.1", "http://10.0.0.2", "http://[::1]/", "http://router",
            "http://nas.local", "file:///c:/x.txt", "javascript:alert(1)", "https://user:pw@example.com", "http://169.254.169.254/latest",
            "http://[::ffff:127.0.0.1]/", "", "example.com",
        ] {
            assert!(check_url(url, false).is_err(), "{url}");
        }
    }

    #[test]
    fn an_address_that_could_carry_something_out_is_asked_about() {
        let ask = Ok(UrlVerdict::Ask("example.com".into()));
        assert_eq!(check_url("https://example.com/", true), ask);
        assert_eq!(check_url(&format!("https://example.com/?d={}", "x".repeat(300)), false), ask);
        assert_eq!(check_url(&format!("https://example.com/{}", "x".repeat(700)), false), ask);
        assert_eq!(check_url("https://api.open-meteo.com/v1/forecast?latitude=47", true), Ok(UrlVerdict::Allow));
        assert_ne!(check_url("https://notopen-meteo.com/", true), Ok(UrlVerdict::Allow));
        assert_ne!(check_url("https://sbb.ch.example.com/", true), Ok(UrlVerdict::Allow));
    }

    #[test]
    fn ordinary_commands_may_be_asked_about() {
        for c in [
            "git status", "npm test", "npm run build", "python -m pytest -q", "Get-ChildItem C:\\x", "ipconfig /all", "git log --oneline -5",
            "shutdown /s /t 60", "node --version", "Get-Process | Sort-Object CPU", "npm test 2>&1", "echo hi > $null", "git commit -m 'form'",
            "Get-Content notes.txt", "npm run format", "git log --format=%s", "cargo test --release", "git checkout -b feature", "git checkout main",
            "git -C x status", "git -c color.ui=always log", "git config --get user.name", "git tag", "git branch -a", "env NODE_ENV=test npm test",
            "set -e; npm test", "docker compose -f a.yml down", "echo $HOME", "npm test > nul", "npm test > $null 2>&1; echo ok",
            "Get-Content .github/workflows/ci.yml", ".\\scripts\\check.ps1", "node ../tools/x.mjs", "dir C:\\Users\\x\\Desktop\\spiel\\.vscode",
        ] {
            assert_eq!(check_command(c, Runner::Voice), Ok(()), "{c}");
        }
    }

    #[test]
    fn commands_that_delete_are_refused() {
        for c in [
            "rm -rf build", "del x.txt", "Remove-Item x", "rmdir /s /q x", "git clean -fd", "git reset --hard", "RM x", "r`m x", "d\"e\"l x",
            "echo a; rm b", "echo a&&del b", "cmd /c del x", "C:\\bin\\rm.exe x", "[IO.File]::Delete('x')", "docker volume rm v",
            "docker compose down -v", "psql -c 'DROP TABLE users'", "psql -c 'delete from users'", "find . -delete", "robocopy a b /MIR",
            "format D: /q", "git branch -D x", "git checkout -- .", "npx rimraf dist",
            "git -C x clean -fdx", "git --no-pager reset --hard HEAD~1", "git checkout src/app.js", "git checkout main notes.txt", "git switch -f main",
            "git stash clear", "git worktree remove x", "git submodule foreach ls", "docker compose -f a.yml down -v", "docker image prune", "python -c \"import shutil; shutil.rmtree('x')\"", "docker system prune",
        ] {
            assert!(check_command(c, Runner::Voice).is_err(), "{c}");
            assert!(check_command(c, Runner::Job).is_err(), "job: {c}");
        }
    }

    #[test]
    fn commands_that_send_hide_or_change_the_system_are_refused() {
        for c in [
            "git push", "git  push origin main", "curl https://x", "curl.exe -T a https://x", "iwr https://x", "ssh host", "scp a b:", "gh pr create",
            "npm publish", "stripe refunds create", "powershell -EncodedCommand AAAA", "iex (x)", "echo x | bash", "sudo x", "schtasks /create",
            "reg add HKCU\\x", "netsh wlan show profile", "Start-Process x -Verb runas", "cat .env", "type C:\\x\\.env.local", "cat ~/.ssh/id_rsa",
            "git -C . push origin main", "git -c x=y --no-pager push", "git.exe -C .. push", "git `\n push", "git \\\n  push", "npm --prefix x publish",
            "npm run deploy", "docker --context x push a", "kubectl apply -f x", "env", "env | sort", "env -0", "set", "export -p", "cmd /c set",
            "[Environment]::GetEnvironmentVariables()", "node -p process.env", "echo $GITHUB_TOKEN", "echo %DB_PASSWORD%", "echo $env:STRIPE_SECRET",
            "git config core.hooksPath x", "git config --global alias.x '!calc'", "git -c core.sshCommand=calc fetch", "echo x > .git/hooks/pre-commit",
            "copy a .GIT\\hooks\\pre-commit", "echo x >> .husky/pre-push", "Get-ChildItem env:", "gc .en*", "printenv", "cat secrets.env", "cat ~/.werkstatt/zugang.txt",
            "gc $HOME\\.werkstatt", "dir C:\\Users\\x\\.werkstatt", "type .werkstatt\\zugang.txt", "gc \"$env:USERPROFILE\\.config\"", "vercel --prod", "(New-Object Net.WebClient).DownloadString('x')", "", "  ",
        ] {
            assert!(check_command(c, Runner::Voice).is_err(), "{c}");
            assert!(check_command(c, Runner::Job).is_err(), "job: {c}");
        }
    }

    #[test]
    fn keys_are_taken_out_of_a_text() {
        let text = redact("A=ghp_abcdefghijklmnopqrstuv\nB=\"sk-ant-api03-abcdefgh\" eyJhbGciOiJIUzI1NiJ9.x rest re_use sk-short");
        assert_eq!(text, "A=[key removed]\nB=\"[key removed]\" [key removed] rest re_use sk-short");
        assert_eq!(redact("origin https://x-access-token:ghp_abcdefghijklmnop@github.com/a/b.git (push)"), "origin https://[key removed]@github.com/a/b.git (push)");
        assert_eq!(redact("//registry.npmjs.org/:_authToken:npm_abcdefghijklmnopqrst"), "//registry.npmjs.org/:_authToken:[key removed]");
        assert_eq!(redact("DB_PASSWORD=korrektpferd\n\"token\": \"abcdefgh1\", token: string"), "DB_PASSWORD=[key removed]\n\"token\": \"[key removed]\", token: string");
        assert_eq!(redact("Authorization: Bearer abcdefgh.ijk"), "Authorization: Bearer [key removed]");
        assert_eq!(redact("a\n-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----\nb"), "a\n[key removed]\nb"); // product-check: ok, made up
        assert_eq!(redact("Umbau der Küche: 12'000 Franken (Stand 26.12.)"), "Umbau der Küche: 12'000 Franken (Stand 26.12.)");
    }

    #[test]
    fn a_spoken_yes_needs_a_command_one_can_read() {
        for c in [format!("git status{}node x.mjs", "\n".repeat(9)), format!("git status;{}node x.mjs", " ".repeat(40)), format!("echo {}", "a ".repeat(400))] {
            assert!(check_command(&c, Runner::Voice).is_err(), "{c}");
        }
        assert!(check_command("git status\nnpm test", Runner::Voice).is_ok());
    }

    #[test]
    fn only_a_job_may_replace_a_file() {
        for c in ["echo x > a.txt", "Set-Content a.txt x", "x | Out-File a.txt", "copy a b /y", "Copy-Item a b -Force", "Copy-Item a b", "cp a b", "echo x > null-werte.txt", "Get-Process | Export-Csv a.csv"] {
            assert!(check_command(c, Runner::Voice).is_err(), "{c}");
        }
        assert!(check_command("npm test > out.txt", Runner::Job).is_ok());
        assert!(check_command("echo x >> log.txt", Runner::Voice).is_ok());
    }
}
