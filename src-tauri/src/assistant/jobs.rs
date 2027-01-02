// Claude jobs: a second Claude Code process working in one project folder in
// the background, started after a yes. The yes covers changing files and
// running commands in that folder; deleting, sending, paying and secrets stay
// off (guard.rs), checked before every single tool call.

use super::guard::{canonical, check_command, check_read, secret_path, Places, Runner, HOOK_FOLDERS};
use super::process::{claude_program, Gate, Options, Output, Session, ToolAnswer};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

const MAX_RUNNING: usize = 2;
const MAX_KEPT: usize = 20;
const TIME_LIMIT: Duration = Duration::from_secs(45 * 60);
const TOOLS: &str = "Read,Write,Edit,Glob,Grep,Bash,WebSearch,TodoWrite";

const RULES: &str = "You were started by voice through JarvOS and work alone in the background: nobody can answer questions. \
If the folder holds a CLAUDE.md, read it first and follow it as far as these rules allow. \
Work only inside this folder. You cannot delete, push, publish, send, pay or read secrets; such calls are refused. When something is \
refused, do not look for another way: leave it and say so at the end. Do not commit unless the task asks for it. Your last message is \
read aloud: at most three short plain sentences in the language of the task, result first, without Markdown, paths or code.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Running,
    Done,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub id: u32,
    pub title: String,
    pub folder: String,
    pub state: State,
    /// What Claude said at the end, or why it failed.
    pub result: String,
}

struct Entry {
    job: Job,
    session: Option<Session>,
    started: Instant,
}

type OnEnd = Box<dyn Fn(Job) + Send + Sync>;

pub struct Jobs {
    places: Places,
    list: Mutex<Vec<Entry>>,
    on_end: OnEnd,
}

/// What a job may do. Used for the hook (every call) and for permissions.
pub fn job_blocks(places: &Places, folder: &Path, tool: &str, input: &Value) -> Option<String> {
    let text = |key: &str| input[key].as_str().unwrap_or("");
    let absolute = |path: &str| if Path::new(path).is_absolute() { PathBuf::from(path) } else { folder.join(path) };
    let refuse = |why: &str| Some(why.to_string());
    match tool {
        "Read" => check_read(places, &absolute(text("file_path")).to_string_lossy()).err(),
        "Glob" | "Grep" => {
            let pattern = format!("{} {}", text("glob"), if tool == "Glob" { text("pattern") } else { "" });
            if check_command(&format!("look {pattern}"), Runner::Job).is_err() {
                return refuse("That pattern looks for secrets.");
            }
            let path = text("path");
            if path.is_empty() { None } else { check_read(places, &absolute(path).to_string_lossy()).err() }
        }
        "Write" | "Edit" | "NotebookEdit" => {
            let path = absolute(if tool == "NotebookEdit" { text("notebook_path") } else { text("file_path") });
            // The file may be new, so its nearest existing folder is what counts.
            let real = path.ancestors().skip(1).find_map(canonical);
            let inside = real.as_ref().is_some_and(|r| r.starts_with(folder));
            let climbs = path.components().any(|c| c == std::path::Component::ParentDir);
            let link = path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink());
            if !inside || climbs || link || starts_later(&path) || real.is_some_and(|r| starts_later(&r)) || secret_path(places, &path) {
                return refuse("A job only changes files in its own folder, and never secrets.");
            }
            None
        }
        "Bash" => {
            if input["run_in_background"].as_bool() == Some(true) {
                return refuse("Run commands in the foreground.");
            }
            check_command(text("command"), Runner::Job).err()
        }
        "WebSearch" | "TodoWrite" => None,
        _ => refuse("This tool isn't available in a JarvOS job."),
    }
}

/// In a folder whose files run by themselves later (`guard::HOOK_FOLDERS`),
/// however Windows lets one write its name.
fn starts_later(path: &Path) -> bool {
    path.components().any(|c| {
        let name = c.as_os_str().to_string_lossy().to_lowercase();
        HOOK_FOLDERS.contains(&name.trim_end_matches(['.', ' ']))
    })
}

struct JobGate {
    places: Places,
    folder: PathBuf,
    id: u32,
    jobs: Weak<Jobs>,
}

impl Gate for JobGate {
    fn blocks(&self, tool: &str, input: &Value) -> Option<String> {
        job_blocks(&self.places, &self.folder, tool, input)
    }
    fn permit(&self, tool: &str, input: &Value) -> Result<Value, String> {
        self.blocks(tool, input).map_or_else(|| Ok(input.clone()), Err)
    }
    fn tools(&self) -> Vec<Value> {
        vec![]
    }
    fn call(&self, _: &str, _: &Value) -> ToolAnswer {
        ToolAnswer::no("not available")
    }
    fn output(&self, out: Output) {
        let Some(jobs) = self.jobs.upgrade() else { return };
        match out {
            Output::Done(Ok(text)) => jobs.end(self.id, State::Done, text),
            Output::Done(Err(text)) => jobs.end(self.id, State::Failed, text),
            Output::Closed => jobs.end(self.id, State::Failed, "Claude Code stopped before it was done.".into()),
            Output::Text(_) | Output::Tool(_) | Output::Servers(_) => {}
        }
    }
}

fn args(settings: &str) -> Vec<String> {
    [
        "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config",
        // Not the project's settings: their hooks would run outside the guard.
        // Its CLAUDE.md is read as a file (RULES).
        "--setting-sources", "", "--settings", settings, "--no-session-persistence", "--permission-prompt-tool", "stdio",
        "--tools", TOOLS, "--append-system-prompt", RULES,
    ]
    .map(String::from)
    .to_vec()
}

impl Jobs {
    pub fn new(places: Places, on_end: OnEnd) -> Arc<Self> {
        let jobs = Arc::new(Self { places, list: Mutex::new(vec![]), on_end });
        let watched = Arc::downgrade(&jobs);
        std::thread::spawn(move || {
            while let Some(jobs) = watched.upgrade() {
                jobs.stop_overdue();
                drop(jobs);
                std::thread::sleep(Duration::from_secs(30));
            }
        });
        jobs
    }

    fn stop_overdue(&self) {
        let overdue: Vec<u32> = self
            .list
            .lock()
            .map(|l| l.iter().filter(|e| e.job.state == State::Running && e.started.elapsed() > TIME_LIMIT).map(|e| e.job.id).collect())
            .unwrap_or_default();
        for id in overdue {
            self.end(id, State::Failed, format!("Stopped after {} minutes.", TIME_LIMIT.as_secs() / 60));
        }
    }

    /// `folder` has passed `guard::check_job_folder`, and the user said yes.
    pub fn begin(self: &Arc<Self>, folder: PathBuf, title: &str, task: &str) -> Result<Job, String> {
        let mut list = self.list.lock().map_err(|_| "Jobs aren't available.")?;
        if list.iter().filter(|e| e.job.state == State::Running).count() >= MAX_RUNNING {
            return Err(format!("{MAX_RUNNING} jobs are already running. Wait for one to end, or stop one."));
        }
        let id = list.iter().map(|e| e.job.id).max().unwrap_or(0) + 1;
        let gate = Arc::new(JobGate { places: self.places.clone(), folder: folder.clone(), id, jobs: Arc::downgrade(self) });
        let options = Options { program: claude_program(&self.places.home), args: args(super::DENY_SETTINGS), folder: folder.clone() };
        let session = Session::start(options, gate)?;
        session.say(task)?;
        let job = Job { id, title: title.to_string(), folder: folder.to_string_lossy().into_owned(), state: State::Running, result: String::new() };
        list.push(Entry { job: job.clone(), session: Some(session), started: Instant::now() });
        if list.len() > MAX_KEPT {
            if let Some(at) = list.iter().position(|e| e.job.state != State::Running) {
                list.remove(at);
            }
        }
        Ok(job)
    }

    fn end(&self, id: u32, state: State, result: String) {
        let ended = {
            let Ok(mut list) = self.list.lock() else { return };
            let Some(entry) = list.iter_mut().find(|e| e.job.id == id && e.job.state == State::Running) else { return };
            entry.job.state = state;
            entry.job.result = result;
            (entry.job.clone(), entry.session.take())
        };
        // Closing waits for the process, which may be the one calling us.
        if let Some(session) = ended.1 {
            std::thread::spawn(move || drop(session));
        }
        (self.on_end)(ended.0);
    }

    pub fn stop(&self, id: u32) -> Result<(), String> {
        let running = self.all().into_iter().any(|j| j.id == id && j.state == State::Running);
        if !running {
            return Err("No running job has that number.".into());
        }
        self.end(id, State::Stopped, "Stopped by the user.".into());
        Ok(())
    }

    pub fn all(&self) -> Vec<Job> {
        self.list.lock().map(|l| l.iter().map(|e| e.job.clone()).collect()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn project(name: &str) -> (Places, PathBuf) {
        let dir = std::env::temp_dir().join(format!("jarvos-jobs-{}-{name}", std::process::id()));
        std::fs::create_dir_all(dir.join("code/app/src")).unwrap();
        std::fs::write(dir.join("code/app/.env"), "K=1").unwrap();
        std::fs::write(dir.join("code/app/a.txt"), "a").unwrap();
        let home = super::super::guard::canonical(&dir).unwrap();
        let folder = home.join("code/app");
        (Places { home }, folder)
    }

    #[test]
    fn a_job_stays_in_its_folder_and_away_from_secrets() {
        let (p, f) = project("stay");
        let ok = |tool: &str, input: Value| job_blocks(&p, &f, tool, &input).is_none();
        let abs = |rest: &str| f.join(rest).to_string_lossy().into_owned();
        assert!(ok("Read", json!({ "file_path": abs("a.txt") })));
        assert!(!ok("Read", json!({ "file_path": abs(".env") })));
        assert!(ok("Write", json!({ "file_path": abs("src/new.rs") })));
        assert!(ok("Write", json!({ "file_path": abs("src/deep/er/new.rs") })));
        assert!(ok("Edit", json!({ "file_path": "a.txt" })));
        for bad in [abs("../other.txt"), abs(".env"), abs(".git/config"), abs(".GIT/hooks/pre-commit"), abs(".claude/settings.json"), abs(".git./config"), abs(".husky/pre-push"), p.home.join("x.txt").to_string_lossy().into_owned()] {
            assert!(!ok("Write", json!({ "file_path": bad })), "{bad}");
        }
        assert!(ok("Bash", json!({ "command": "npm test" })));
        assert!(!ok("Bash", json!({ "command": "git push" })));
        assert!(!ok("Bash", json!({ "command": "cat .env" })));
        assert!(!ok("Bash", json!({ "command": "npm run dev", "run_in_background": true })));
        assert!(ok("Grep", json!({ "pattern": "password", "glob": "*.ts" })));
        assert!(!ok("Grep", json!({ "pattern": "KEY", "glob": ".env*" })));
        assert!(!ok("Glob", json!({ "pattern": "**/*.pem" })));
        assert!(ok("Glob", json!({ "pattern": "**/*.rs" })));
        assert!(!ok("WebFetch", json!({ "url": "https://example.com" })));
        assert!(!ok("Task", json!({})));
        std::fs::remove_dir_all(&p.home).ok();
    }

    #[test]
    fn nothing_runs_under_an_unknown_number() {
        let (p, _) = project("none");
        let home = p.home.clone();
        let jobs = Jobs::new(p, Box::new(|_| {}));
        assert!(jobs.all().is_empty());
        assert!(jobs.stop(1).is_err());
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn a_job_gets_no_connectors_and_the_guard_tools_only() {
        let args = args("{}");
        let after = |flag: &str| args[args.iter().position(|a| a == flag).unwrap() + 1].clone();
        assert_eq!(after("--tools"), TOOLS);
        assert_eq!(after("--setting-sources"), "", "no hooks from the project");
        assert!(args.contains(&"--strict-mcp-config".to_string()));
    }
}
