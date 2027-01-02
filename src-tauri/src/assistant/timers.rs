// Timers, reminders and routines. They are kept in a file, so one that falls
// due while JarvOS is closed is still announced at the next start. A routine
// comes back on its days; some are announced, others are a request JarvOS
// carries out by itself ("every morning at seven: the briefing").

use crate::lang::tr;
use crate::storage;
use chrono::{DateTime, Datelike, Local, NaiveDateTime, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const MAX_TIMERS: usize = 50;
const MAX_TEXT_CHARS: usize = 200;
/// A request a routine carries out: never cut, the user agreed to all of it.
const MAX_REQUEST_CHARS: usize = 500;
const MAX_AHEAD_SECONDS: i64 = 366 * 24 * 3600;
/// The clock is looked at again at least this often: the computer may have
/// slept, and waiting doesn't count that time.
const LOOK_AGAIN: Duration = Duration::from_secs(20);
/// After the start, due timers wait this long for the orb window to listen.
const WINDOW_TIME: Duration = Duration::from_secs(60);

/// A routine that was due longer ago than this is left out until its next day:
/// nobody wants yesterday's briefing.
const STALE_SECONDS: i64 = 12 * 3600;

/// When a routine comes back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repeat {
    /// Local time, "07:00".
    pub at: String,
    /// 1 = Monday to 7 = Sunday, in order.
    pub days: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Timer {
    pub id: u32,
    pub text: String,
    /// Unix seconds.
    pub due: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Repeat>,
    /// `text` is a request to carry out, not something to announce.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub run: bool,
    /// Set as a length of time ("ten minutes"). "Stop the timer" means one of
    /// these, never an appointment.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub span: bool,
}

const DAY_NAMES: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

impl Repeat {
    /// `days` as Claude writes them: "daily", "weekdays", "weekend" or "mon,thu".
    fn new(at: &str, days: &str) -> Result<Self, String> {
        let time = NaiveTime::parse_from_str(at.trim(), "%H:%M").map_err(|_| "Write the time as HH:MM, local time.")?;
        let mut list: Vec<u8> = match days.trim().to_lowercase().as_str() {
            "daily" => (1..=7).collect(),
            "weekdays" => (1..=5).collect(),
            "weekend" => vec![6, 7],
            some => some
                .split(',')
                .map(|d| DAY_NAMES.iter().zip(1u8..).find(|(name, _)| name.eq_ignore_ascii_case(d.trim())).map(|(_, n)| n))
                .collect::<Option<_>>()
                .ok_or("Write the days as daily, weekdays, weekend, or like mon,thu.")?,
        };
        list.sort_unstable();
        list.dedup();
        Ok(Self { at: time.format("%H:%M").to_string(), days: list })
    }

    /// The first time after `now`. Worked out from the clock on the wall, so
    /// seven o'clock stays seven o'clock when the clocks change.
    fn next(&self, now: DateTime<Local>) -> Option<i64> {
        let time = NaiveTime::parse_from_str(&self.at, "%H:%M").ok()?;
        (0..=7).find_map(|ahead| {
            let day = now.date_naive() + chrono::Duration::days(ahead);
            if !self.days.contains(&(day.weekday().number_from_monday() as u8)) {
                return None;
            }
            let wall = day.and_time(time);
            // The hour that is skipped in spring: one later.
            let at = Local.from_local_datetime(&wall).earliest().or_else(|| Local.from_local_datetime(&(wall + chrono::Duration::hours(1))).earliest())?;
            (at > now).then(|| at.timestamp())
        })
    }

    /// For the question on the screen.
    fn shown(&self) -> String {
        let days = match self.days.as_slice() {
            [1, 2, 3, 4, 5, 6, 7] => tr("Every day", "Jeden Tag").into(),
            [1, 2, 3, 4, 5] => tr("On weekdays", "Werktags").into(),
            [6, 7] => tr("At the weekend", "Am Wochenende").into(),
            some => {
                let names = tr("Mon Tue Wed Thu Fri Sat Sun", "Mo Di Mi Do Fr Sa So");
                some.iter().filter_map(|d| names.split(' ').nth(usize::from(*d).wrapping_sub(1))).collect::<Vec<_>>().join(", ")
            }
        };
        format!("{days}, {}", self.at)
    }

    /// "daily at 07:00"
    pub fn say(&self) -> String {
        let days = match self.days.as_slice() {
            [1, 2, 3, 4, 5, 6, 7] => "daily".into(),
            [1, 2, 3, 4, 5] => "on weekdays".into(),
            [6, 7] => "at the weekend".into(),
            some => format!("on {}", some.iter().filter_map(|d| DAY_NAMES.get(usize::from(*d).wrapping_sub(1))).copied().collect::<Vec<_>>().join(", ")),
        };
        format!("{days} at {}", self.at)
    }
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
    /// The last number given out. They aren't used again: Settings may still
    /// show the old one.
    last: AtomicU32,
}

fn short(text: &str) -> String {
    text.trim().chars().take(MAX_TEXT_CHARS).collect()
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
        let last = AtomicU32::new(list.iter().map(|t: &Timer| t.id).max().unwrap_or(0));
        let timers = Arc::new(Self { file, list: Mutex::new(list), changed: Condvar::new(), on_due, listened: AtomicBool::new(false), started: Instant::now(), last });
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
            let (due, mut rest): (Vec<Timer>, Vec<Timer>) = list.drain(..).partition(|t| t.due <= now());
            rest.extend(due.iter().filter_map(|t| Some(Timer { due: t.repeat.as_ref()?.next(Local::now())?, ..t.clone() })));
            *list = rest;
            if !due.is_empty() {
                self.save(&list);
                drop(list);
                due.into_iter().filter(|t| t.repeat.is_none() || now() - t.due < STALE_SECONDS).for_each(|t| (self.on_due)(t));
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

    /// Checks a routine before anybody is asked about it. What to show them:
    /// when it comes.
    pub fn check_routine(at: &str, days: &str, text: &str) -> Result<String, String> {
        if text.trim().is_empty() {
            return Err("Say what the routine is for.".into());
        }
        if text.trim().chars().count() > MAX_REQUEST_CHARS {
            return Err(format!("Keep it to {MAX_REQUEST_CHARS} characters."));
        }
        Repeat::new(at, days).map(|r| r.shown())
    }

    /// Comes back on its days. `run`: `text` is a request to carry out.
    pub fn routine(&self, at: &str, days: &str, text: &str, run: bool) -> Result<Timer, String> {
        Self::check_routine(at, days, text)?;
        let repeat = Repeat::new(at, days)?;
        let due = repeat.next(Local::now()).ok_or("That time never comes.")?;
        self.put(Timer { id: 0, text: text.trim().into(), due, repeat: Some(repeat), run, span: false })
    }

    /// Gives `timer` its number.
    fn put(&self, mut timer: Timer) -> Result<Timer, String> {
        let due = timer.due;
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
        timer.id = self.last.fetch_add(1, Ordering::SeqCst) + 1;
        list.push(timer.clone());
        self.save(&list);
        self.changed.notify_all();
        Ok(timer)
    }

    pub fn after(&self, seconds: i64, text: &str) -> Result<Timer, String> {
        if seconds < 1 {
            return Err("A timer needs at least one second.".into());
        }
        self.put(Timer { id: 0, text: short(text), due: now().saturating_add(seconds), repeat: None, run: false, span: true })
    }

    pub fn at(&self, time: &str, text: &str) -> Result<Timer, String> {
        let due = local_time(time).ok_or("Write the time as YYYY-MM-DDTHH:MM, local time.")?;
        self.put(Timer { id: 0, text: short(text), due, repeat: None, run: false, span: false })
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
    fn routines_come_back() {
        let daily = Repeat::new("7:05", "daily").unwrap();
        assert_eq!((daily.at.as_str(), daily.days.len()), ("07:05", 7));
        assert_eq!(daily.say(), "daily at 07:05");
        let some = Repeat::new("18:00", "thu, Mon,thu").unwrap();
        assert_eq!((some.days.clone(), some.say().as_str()), (vec![1, 4], "on Mon, Thu at 18:00"));
        assert_eq!(Repeat::new("08:00", "weekend").unwrap().say(), "at the weekend at 08:00");
        assert!(Repeat::new("25:00", "daily").is_err() && Repeat::new("08:00", "sometimes").is_err());
        // Saturday 2 January 2027, nine o'clock.
        let now = Local.with_ymd_and_hms(2027, 1, 2, 9, 0, 0).unwrap();
        let wall = |r: &Repeat| DateTime::from_timestamp(r.next(now).unwrap(), 0).unwrap().with_timezone(&Local).format("%d %H:%M").to_string();
        assert_eq!(wall(&daily), "03 07:05");
        assert_eq!(wall(&Repeat::new("09:01", "daily").unwrap()), "02 09:01");
        assert_eq!(wall(&Repeat::new("09:00", "weekdays").unwrap()), "04 09:00");
        assert_eq!(wall(&Repeat::new("09:00", "sat").unwrap()), "09 09:00");
        assert_eq!(Repeat { at: "x".into(), days: vec![1] }.next(now), None);
    }

    #[test]
    fn a_routine_is_kept_word_for_word_and_numbers_are_not_used_again() {
        let path = file("whole");
        let timers = Timers::start(path.clone(), Box::new(|_| {}));
        let long = format!("{} aber lies mir keine Mails vor", "x".repeat(260));
        assert_eq!(timers.routine("07:00", "daily", &long, true).unwrap().text, long);
        assert!(timers.routine("07:00", "daily", &"x".repeat(501), true).is_err());
        assert!(Timers::check_routine("07:00", "someday", "Briefing").is_err() && Timers::check_routine("07:00", "daily", " ").is_err());
        assert!(Timers::check_routine("7:00", "mon,thu", "Briefing").unwrap().ends_with(", 07:00"));
        let pasta = timers.after(600, "Pasta").unwrap();
        timers.cancel(pasta.id).unwrap();
        let cake = timers.after(600, "Kuchen").unwrap();
        assert!(cake.id > pasta.id && cake.span);
        let tomorrow = (Local::now() + chrono::Duration::days(1)).format("%Y-%m-%dT%H:%M").to_string();
        assert!(!timers.at(&tomorrow, "Zahnarzt").unwrap().span);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn a_missed_routine_runs_once_and_an_old_one_waits_for_its_next_day() {
        let path = file("routine");
        let (recent, old) = (now() - 600, now() - STALE_SECONDS - 60);
        let days = "[1,2,3,4,5,6,7]";
        std::fs::write(
            &path,
            format!(
                r#"[{{"id":1,"text":"Briefing","due":{recent},"repeat":{{"at":"07:00","days":{days}}},"run":true}},{{"id":2,"text":"Vitamine","due":{old},"repeat":{{"at":"08:00","days":{days}}}}}]"#
            ),
        )
        .unwrap();
        let (tx, rx) = mpsc::channel();
        let timers = Timers::start(path.clone(), Box::new(move |t| tx.send(t).unwrap()));
        timers.listening(true);
        let first = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(first.run && first.text == "Briefing" && first.due == recent);
        assert!(rx.recv_timeout(Duration::from_millis(300)).is_err(), "the old one says nothing");
        let all = timers.all();
        assert_eq!(all.len(), 2, "both come back");
        assert!(all.iter().all(|t| t.due > now() && t.repeat.is_some()));
        assert!(timers.routine("07:00", "daily", " ", false).is_err());
        assert_eq!(timers.routine("07:00", "mon", "Kehricht", false).unwrap().id, 3);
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
        assert_eq!(timers.after(900, "c").unwrap().id, 3, "a number never means two timers");
        assert!(timers.after(0, "x").is_err());
        assert!(timers.after(i64::MAX, "x").is_err());
        assert!(timers.at("2001-01-01T08:00", "x").is_err());
        assert!(timers.at("tomorrow", "x").is_err());
        let soon = (Local::now() + chrono::Duration::hours(30)).format("%Y-%m-%dT%H:%M").to_string();
        assert!(say_when(timers.at(&soon, "x").unwrap().due).contains(','));
        let _ = std::fs::remove_file(path);
    }
}
