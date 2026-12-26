// Timers and reminders. They are kept in a file, so one that falls due while
// JarvOS is closed is still announced at the next start.

use crate::storage;
use chrono::{DateTime, Local, NaiveDateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const MAX_TIMERS: usize = 50;
const MAX_TEXT_CHARS: usize = 200;
const MAX_AHEAD_SECONDS: i64 = 366 * 24 * 3600;
/// The clock is looked at again at least this often: the computer may have
/// slept, and waiting doesn't count that time.
const LOOK_AGAIN: Duration = Duration::from_secs(20);
/// After the start, due timers wait this long for the orb window to listen.
const WINDOW_TIME: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Timer {
    pub id: u32,
    pub text: String,
    /// Unix seconds.
    pub due: i64,
}

type OnDue = Box<dyn Fn(Timer) + Send + Sync>;

pub struct Timers {
    file: PathBuf,
    list: Mutex<Vec<Timer>>,
    changed: Condvar,
    on_due: OnDue,
    /// The orb window can announce something.
    listened: AtomicBool,
    started: Instant,
}

fn now() -> i64 {
    Utc::now().timestamp()
}

/// "14:30" today, "Mon 28 Dec, 08:00" otherwise.
pub fn say_when(due: i64) -> String {
    let Some(at) = DateTime::from_timestamp(due, 0).map(|t| t.with_timezone(&Local)) else {
        return String::new();
    };
    if at.date_naive() == Local::now().date_naive() {
        at.format("%H:%M:%S today").to_string()
    } else {
        at.format("%a %d %b %Y, %H:%M").to_string()
    }
}

/// Local time as Claude writes it: "2026-12-28T08:00" (seconds optional).
fn local_time(text: &str) -> Option<i64> {
    let text = text.trim();
    let naive = NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M")
        .or_else(|_| NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S"))
        .ok()?;
    Local.from_local_datetime(&naive).earliest().map(|t| t.timestamp())
}

impl Timers {
    pub fn start(file: PathBuf, on_due: OnDue) -> Arc<Self> {
        let list = std::fs::read(&file).ok().map_or_else(Vec::new, |bytes| {
            serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                // Damaged: kept next to the new one.
                let _ = std::fs::rename(&file, file.with_extension("damaged.json"));
                vec![]
            })
        });
        let timers = Arc::new(Self { file, list: Mutex::new(list), changed: Condvar::new(), on_due, listened: AtomicBool::new(false), started: Instant::now() });
        let running = timers.clone();
        std::thread::spawn(move || running.run());
        timers
    }

    /// The orb window started or stopped listening for timers.
    pub fn listening(&self, on: bool) {
        self.listened.store(on, Ordering::SeqCst);
        self.changed.notify_all();
    }

    pub fn is_listened(&self) -> bool {
        self.listened.load(Ordering::SeqCst)
    }

    fn run(&self) {
        let Ok(mut list) = self.list.lock() else { return };
        loop {
            // One that fell due while JarvOS was closed would otherwise be
            // announced before anybody can hear it.
            let patience = WINDOW_TIME.saturating_sub(self.started.elapsed());
            if !self.is_listened() && !patience.is_zero() {
                match self.changed.wait_timeout(list, patience) {
                    Ok((l, _)) => list = l,
                    Err(_) => return,
                }
                continue;
            }
            let (due, rest): (Vec<Timer>, Vec<Timer>) = list.drain(..).partition(|t| t.due <= now());
            *list = rest;
            if !due.is_empty() {
                self.save(&list);
                drop(list);
                due.into_iter().for_each(|t| (self.on_due)(t));
                match self.list.lock() {
                    Ok(l) => list = l,
                    Err(_) => return,
                }
                continue;
            }
            let wait = list.iter().map(|t| t.due - now()).min().map_or(3_600, |s| s.max(0));
            let wait = Duration::from_secs(wait.unsigned_abs()).min(if list.is_empty() { Duration::from_secs(3_600) } else { LOOK_AGAIN });
            match self.changed.wait_timeout(list, wait) {
                Ok((l, _)) => list = l,
                Err(_) => return,
            }
        }
    }

    fn save(&self, list: &[Timer]) {
        if let Ok(json) = serde_json::to_vec(list) {
            let _ = storage::write_whole(&self.file, &json);
        }
    }

    fn add(&self, due: i64, text: &str) -> Result<Timer, String> {
        if due <= now() {
            return Err("That time is already over.".into());
        }
        if due > now() + MAX_AHEAD_SECONDS {
            return Err("That is more than a year away.".into());
        }
        let mut list = self.list.lock().map_err(|_| "Timers aren't available.")?;
        if list.len() >= MAX_TIMERS {
            return Err(format!("There are already {MAX_TIMERS} timers."));
        }
        let id = (1..).find(|id| list.iter().all(|t| t.id != *id)).unwrap_or(1);
        let timer = Timer { id, text: text.trim().chars().take(MAX_TEXT_CHARS).collect(), due };
        list.push(timer.clone());
        self.save(&list);
        self.changed.notify_all();
        Ok(timer)
    }

    pub fn after(&self, seconds: i64, text: &str) -> Result<Timer, String> {
        if seconds < 1 {
            return Err("A timer needs at least one second.".into());
        }
        self.add(now().saturating_add(seconds), text)
    }

    pub fn at(&self, time: &str, text: &str) -> Result<Timer, String> {
        let due = local_time(time).ok_or("Write the time as YYYY-MM-DDTHH:MM, local time.")?;
        self.add(due, text)
    }

    pub fn all(&self) -> Vec<Timer> {
        let mut all = self.list.lock().map(|l| l.clone()).unwrap_or_default();
        all.sort_by_key(|t| t.due);
        all
    }

    pub fn cancel(&self, id: u32) -> Result<Timer, String> {
        let mut list = self.list.lock().map_err(|_| "Timers aren't available.")?;
        let at = list.iter().position(|t| t.id == id).ok_or("There is no timer with that number.")?;
        let gone = list.remove(at);
        self.save(&list);
        self.changed.notify_all();
        Ok(gone)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn file(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("jarvos-timers-{}-{name}.json", std::process::id()))
    }

    #[test]
    fn fires_once_and_forgets() {
        let (tx, rx) = mpsc::channel();
        let path = file("fire");
        let timers = Timers::start(path.clone(), Box::new(move |t| tx.send(t.text).unwrap()));
        timers.listening(true);
        timers.after(1, " Pasta ").unwrap();
        assert_eq!(timers.all().len(), 1);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), "Pasta");
        assert!(timers.all().is_empty());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[]");
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_missed_one_is_announced_at_the_next_start() {
        let path = file("missed");
        std::fs::write(&path, r#"[{"id":3,"text":"Zahnarzt","due":1000}]"#).unwrap();
        let (tx, rx) = mpsc::channel();
        let timers = Timers::start(path.clone(), Box::new(move |t| tx.send(t).unwrap()));
        assert!(rx.recv_timeout(Duration::from_millis(300)).is_err(), "nobody listens yet");
        timers.listening(true);
        let missed = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!((missed.id, missed.due), (3, 1000));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_damaged_file_is_kept_aside() {
        let path = file("damaged");
        std::fs::write(&path, "[{").unwrap();
        assert!(Timers::start(path.clone(), Box::new(|_| {})).all().is_empty());
        let aside = path.with_extension("damaged.json");
        assert_eq!(std::fs::read_to_string(&aside).unwrap(), "[{");
        let _ = std::fs::remove_file(aside);
    }

    #[test]
    fn numbers_limits_and_cancelling() {
        let path = file("limits");
        let timers = Timers::start(path.clone(), Box::new(|_| {}));
        assert_eq!(timers.after(600, "a").unwrap().id, 1);
        assert_eq!(timers.after(300, "b").unwrap().id, 2);
        assert_eq!(timers.all()[0].text, "b", "soonest first");
        assert_eq!(timers.cancel(1).unwrap().text, "a");
        assert!(timers.cancel(1).is_err());
        assert_eq!(timers.after(900, "c").unwrap().id, 1, "free numbers are used again");
        assert!(timers.after(0, "x").is_err());
        assert!(timers.after(i64::MAX, "x").is_err());
        assert!(timers.at("2001-01-01T08:00", "x").is_err());
        assert!(timers.at("tomorrow", "x").is_err());
        let soon = (Local::now() + chrono::Duration::hours(30)).format("%Y-%m-%dT%H:%M").to_string();
        assert!(say_when(timers.at(&soon, "x").unwrap().due).contains(','));
        let _ = std::fs::remove_file(path);
    }
}
