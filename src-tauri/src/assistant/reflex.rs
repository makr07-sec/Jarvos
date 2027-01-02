// Small, clear requests JarvOS answers by itself, without Claude: the time,
// timers, volume, music, opening a program. That takes a moment instead of
// seconds. It only steps in when the whole sentence fits one of the patterns
// here; everything else, and everything unclear, goes to Claude.

use super::timers::Timer;
use chrono::{DateTime, Datelike, Local, Timelike};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Sound {
    To(u8),
    Louder,
    Quieter,
    Mute,
    Unmute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Music {
    Play,
    Pause,
    Next,
    Previous,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reflex {
    Time,
    Date,
    Timer { seconds: i64, text: String },
    TimeLeft,
    CancelTimer,
    Sound(Sound),
    Music(Music),
    Open(String),
}

/// What happened: `text` is spoken, or only shown when one hears or sees the
/// result anyway.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Reply {
    pub text: String,
    pub speak: bool,
}

/// What a reflex needs from the computer. An `Err` or `None` hands the
/// sentence on to Claude.
pub trait Hands {
    fn start_timer(&self, seconds: i64, text: &str) -> Result<(), String>;
    fn timers(&self) -> Vec<Timer>;
    fn cancel_timer(&self, id: u32) -> Result<(), String>;
    /// The user said yes to volume and music once.
    fn may_sound(&self) -> bool;
    /// The new volume in percent; `None` when the sound is off.
    fn sound(&self, change: &Sound) -> Result<Option<u8>, String>;
    fn music(&self, what: Music) -> Result<(), String>;
    /// Opens the program or skill with exactly this name; its name.
    fn open(&self, name: &str) -> Option<String>;
}

// ---------- understanding ----------

struct Word {
    plain: String,
    said: String,
}

fn words(text: &str) -> Vec<Word> {
    text.replace(['-', '\u{2013}'], " ")
        .split_whitespace()
        .filter_map(|w| {
            let said = w.trim_matches(|c: char| !c.is_alphanumeric() && c != '%').to_string();
            let plain = said.to_lowercase().replace('ß', "ss");
            (!plain.is_empty()).then_some(Word { plain, said })
        })
        .collect()
}

/// Words that change nothing about what is wanted.
const POLITE: &[&str] = &["bitte", "mal", "jetzt", "gerade", "kurz", "schnell", "doch", "please", "now", "just", "quickly", "also", "ok", "okay", "hey"];
const ARTICLES: &[&str] = &["die", "den", "das", "der", "es", "the", "it", "mir", "me", "etwas", "wieder", "again", "my", "meine", "meinen"];

fn plain<'a>(words: &'a [Word], leave_out: &[&[&str]]) -> Vec<&'a str> {
    words.iter().map(|w| w.plain.as_str()).filter(|w| !leave_out.iter().any(|l| l.contains(w))).collect()
}

fn small_number(word: &str) -> Option<i64> {
    const ONES: &[(&str, &str, i64)] = &[
        ("eins", "one", 1), ("zwei", "two", 2), ("drei", "three", 3), ("vier", "four", 4), ("fünf", "five", 5), ("sechs", "six", 6), ("sieben", "seven", 7),
        ("acht", "eight", 8), ("neun", "nine", 9), ("zehn", "ten", 10), ("elf", "eleven", 11), ("zwölf", "twelve", 12), ("dreizehn", "thirteen", 13),
        ("vierzehn", "fourteen", 14), ("fünfzehn", "fifteen", 15), ("sechzehn", "sixteen", 16), ("siebzehn", "seventeen", 17), ("achtzehn", "eighteen", 18),
        ("neunzehn", "nineteen", 19),
    ];
    if let Ok(n) = word.parse::<i64>() {
        return Some(n);
    }
    match word {
        "ein" | "eine" | "einen" | "einer" | "a" | "an" => return Some(1),
        "zwo" => return Some(2),
        "hundert" | "einhundert" | "hundred" => return Some(100),
        _ => {}
    }
    ONES.iter().find(|(de, en, _)| *de == word || *en == word).map(|(.., n)| *n).or_else(|| tens(word))
}

fn tens(word: &str) -> Option<i64> {
    const TENS: &[(&str, &str, i64)] = &[
        ("zwanzig", "twenty", 20), ("dreissig", "thirty", 30), ("vierzig", "forty", 40), ("fünfzig", "fifty", 50),
        ("sechzig", "sixty", 60), ("siebzig", "seventy", 70), ("achtzig", "eighty", 80), ("neunzig", "ninety", 90),
    ];
    if let Some((.., n)) = TENS.iter().find(|(de, en, _)| *de == word || *en == word) {
        return Some(*n);
    }
    // "fünfundvierzig"
    let (one, ten) = word.split_once("und")?;
    let one = if one == "ein" { 1 } else { small_number(one).filter(|n| (1..=9).contains(n))? };
    TENS.iter().find(|(de, ..)| *de == ten).map(|(.., n)| n + one)
}

/// The number at the start of `words` and how many words it took.
fn number(words: &[&str]) -> Option<(i64, usize)> {
    let first = small_number(words.first()?)?;
    // "forty five"
    if first >= 20 && first % 10 == 0 && first < 100 && words[0].parse::<i64>().is_err() {
        if let Some(one) = words.get(1).filter(|w| w.parse::<i64>().is_err()).and_then(|w| small_number(w)).filter(|n| (1..=9).contains(n)) {
            return Some((first + one, 2));
        }
    }
    Some((first, 1))
}

fn unit(word: &str) -> Option<i64> {
    match word {
        "sekunde" | "sekunden" | "sek" | "second" | "seconds" => Some(1),
        "minute" | "minuten" | "min" | "minutes" => Some(60),
        "stunde" | "stunden" | "h" | "hour" | "hours" => Some(3_600),
        _ => None,
    }
}

/// "anderthalb", "zweieinhalb", "1,5": in tenths.
fn with_half(word: &str) -> Option<i64> {
    if let Some((whole, part)) = word.split_once([',', '.']) {
        return Some(whole.parse::<i64>().ok()? * 10 + part.parse::<i64>().ok().filter(|_| part.len() == 1)?);
    }
    match word {
        "anderthalb" | "eineinhalb" | "einenhalb" => Some(15),
        _ => small_number(word.strip_suffix("einhalb")?).map(|n| n * 10 + 5),
    }
}

/// The length of time at the start of `words`, in seconds, and how many words
/// it took.
fn duration(words: &[&str]) -> Option<(i64, usize)> {
    let (mut seconds, mut at) = (0i64, 0usize);
    loop {
        let rest = &words[at..];
        let part = match rest {
            ["eine" | "einer" | "ne", "halbe" | "halben", "stunde", ..] => Some((1_800, 3)),
            ["halbe" | "halben", "stunde", ..] | ["half", "hour", ..] => Some((1_800, 2)),
            ["half", "an", "hour", ..] => Some((1_800, 3)),
            ["eine" | "einer", "viertelstunde", ..] => Some((900, 2)),
            ["viertelstunde", ..] => Some((900, 1)),
            ["a", "quarter", "of", "an", "hour", ..] => Some((900, 5)),
            ["eine" | "einer", "dreiviertelstunde", ..] => Some((2_700, 2)),
            ["dreiviertelstunde", ..] => Some((2_700, 1)),
            [n, u, ..] if with_half(n).is_some() => unit(u).and_then(|u| Some((with_half(n)? * u / 10, 2))),
            _ => number(rest).and_then(|(n, used)| unit(rest.get(used)?).map(|u| (n.checked_mul(u).unwrap_or(0), used + 1))),
        };
        let Some((add, used)) = part else {
            // "an hour and a half"
            if at > 1 && words[at - 1] == "and" && words[at - 2].starts_with("hour") && rest.starts_with(&["a", "half"]) {
                return Some((seconds + 1_800, at + 2));
            }
            // A trailing "und" belongs to what comes next.
            let used = if at > 0 && matches!(words[at - 1], "und" | "and") { at - 1 } else { at };
            return (seconds > 0).then_some((seconds, used));
        };
        seconds = seconds.saturating_add(add);
        at += used;
        if matches!(words.get(at), Some(&"und" | &"and")) {
            at += 1;
        }
    }
}

const SET: &[&str] = &["stell", "stelle", "setz", "setze", "starte", "start", "mach", "mache", "set", "create"];

fn timer(all: &[Word]) -> Option<Reflex> {
    let kept: Vec<&Word> = all.iter().filter(|w| !POLITE.contains(&w.plain.as_str()) && !["mir", "me"].contains(&w.plain.as_str())).collect();
    let words: Vec<&str> = kept.iter().map(|w| w.plain.as_str()).collect();
    let mut at = usize::from(words.first().is_some_and(|w| SET.contains(w)));
    let asked = at > 0;
    // "a second timer" is another one, not one of a second.
    if words.windows(3).any(|w| w == ["a", "second", "timer"]) {
        return None;
    }
    while matches!(words.get(at), Some(&"einen" | &"nen" | &"ein" | &"neuen" | &"den" | &"a" | &"new" | &"the")) && duration(&words[at..]).is_none() {
        at += 1;
    }
    let (seconds, mut next) = if words.get(at) == Some(&"timer") {
        at += 1;
        while matches!(words.get(at), Some(&"auf" | &"für" | &"von" | &"mit" | &"for" | &"of" | &"to" | &"über")) {
            at += 1;
        }
        let (seconds, used) = duration(&words[at..])?;
        (seconds, at + used)
    } else {
        // "set a ten minute timer": also without a verb, "zehn Minuten Timer".
        if !asked && duration(&words[at..]).is_none() {
            return None;
        }
        let (seconds, used) = duration(&words[at..])?;
        if words.get(at + used) != Some(&"timer") {
            return None;
        }
        (seconds, at + used + 1)
    };
    // "stell einen Timer auf zehn Minuten ein"
    if words.get(next) == Some(&"ein") && next + 1 == words.len() {
        next += 1;
    }
    let text = match words.get(next) {
        None => String::new(),
        // "for ten minutes" is no name.
        Some(&"für" | &"for") if duration(&words[next + 1..]).is_some() => return None,
        Some(&"für" | &"for") if (1..=4).contains(&(words.len() - next - 1)) && !words[next + 1..].iter().any(|w| matches!(*w, "und" | "and")) => {
            let skip = usize::from(ARTICLES.contains(&words[next + 1]) && words.len() > next + 2);
            kept[next + 1 + skip..].iter().map(|w| w.said.as_str()).collect::<Vec<_>>().join(" ")
        }
        Some(_) => return None,
    };
    Some(Reflex::Timer { seconds, text })
}

fn volume(words: &[&str]) -> Option<Sound> {
    // "Turn it up" is about the volume, "set it up" isn't.
    match words {
        ["turn", "up"] => return Some(Sound::Louder),
        ["turn", "down"] => return Some(Sound::Quieter),
        _ => {}
    }
    let words = match words {
        [verb, rest @ ..] if SET.contains(verb) || matches!(*verb, "dreh" | "drehe" | "turn" | "schalt" | "schalte" | "put") => rest,
        w => w,
    };
    let level = match words {
        ["lautstärke" | "ton" | "volume" | "sound", "auf" | "to" | "at", rest @ ..] | ["lautstärke" | "volume", rest @ ..] => Some(rest),
        _ => None,
    };
    if let Some(rest) = level {
        let joined: Vec<&str> = rest.iter().map(|w| w.trim_end_matches('%')).filter(|w| !w.is_empty() && !matches!(*w, "prozent" | "percent")).collect();
        // "Lautstärke ein" means on, not one percent.
        let article = joined.first().is_some_and(|w| matches!(*w, "ein" | "eine" | "a" | "an"));
        if let Some((n, used)) = number(&joined).filter(|_| !article) {
            return (used == joined.len()).then(|| u8::try_from(n).ok().filter(|n| *n <= 100)).flatten().map(Sound::To);
        }
    }
    match words.join(" ").as_str() {
        "lauter" | "musik lauter" | "ton lauter" | "louder" | "make louder" | "volume up" | "up volume" | "up music" | "lautstärke rauf" | "lautstärke hoch" => Some(Sound::Louder),
        "leiser" | "musik leiser" | "ton leiser" | "quieter" | "make quieter" | "volume down" | "down volume" | "down music" | "lautstärke runter" => Some(Sound::Quieter),
        "stumm" | "ton stumm" | "ton aus" | "ton ab" | "mute" | "mute sound" | "sound off" => Some(Sound::Mute),
        "ton an" | "ton ein" | "lautstärke an" | "lautstärke ein" | "unmute" | "unmute sound" | "sound on" | "volume on" => Some(Sound::Unmute),
        _ => None,
    }
}

fn music(words: &[&str]) -> Option<Music> {
    let all = words.join(" ");
    Some(match all.as_str() {
        "musik pause" | "pausier musik" | "pausiere musik" | "musik pausieren" | "stopp musik" | "stoppe musik" | "stop musik" | "musik stopp" | "musik stoppen"
        | "musik aus" | "mach musik aus" | "halt musik an" | "schalt musik aus" | "pause music" | "stop music" | "music off" | "pause song" => Music::Pause,
        "musik weiter" | "spiel weiter" | "spiel musik weiter" | "weiterspielen" | "musik weiterspielen" | "resume music" | "continue music" | "keep playing" => Music::Play,
        "nächstes lied" | "nächster song" | "nächsten song" | "nächster titel" | "nächstes stück" | "spiel nächstes lied" | "spiel nächsten song" | "überspring lied"
        | "überspringe lied" | "überspring song" | "lied überspringen" | "next song" | "next track" | "play next song" | "skip song" | "skip track" | "skip this song" => Music::Next,
        "vorheriges lied" | "voriges lied" | "vorheriger song" | "vorherigen song" | "ein lied zurück" | "spiel vorheriges lied" | "previous song" | "previous track"
        | "play previous song" => Music::Previous,
        _ => return None,
    })
}

fn open(all: &[Word]) -> Option<String> {
    let kept: Vec<&Word> = all.iter().filter(|w| !POLITE.contains(&w.plain.as_str()) && !["mir", "me"].contains(&w.plain.as_str())).collect();
    let (first, rest) = kept.split_first()?;
    let name = match first.plain.as_str() {
        "öffne" | "öffn" | "starte" | "start" | "open" | "launch" => rest,
        "mach" | "mache" if rest.last().is_some_and(|w| w.plain == "auf") => &rest[..rest.len() - 1],
        _ => return None,
    };
    let skip = usize::from(name.len() > 1 && name.first().is_some_and(|w| ["die", "den", "das", "der", "the"].contains(&w.plain.as_str())));
    let name = &name[skip..];
    ((1..=4).contains(&name.len())).then(|| name.iter().map(|w| w.said.as_str()).collect::<Vec<_>>().join(" "))
}

fn one(words: &[Word]) -> Option<Reflex> {
    let short = plain(words, &[POLITE, ARTICLES]);
    match plain(words, &[POLITE]).join(" ").as_str() {
        "wie spät ist es" | "wie viel uhr ist es" | "wieviel uhr ist es" | "was ist die uhrzeit" | "sag mir die uhrzeit" | "sag mir wie spät es ist" | "uhrzeit"
        | "what time is it" | "what's the time" | "what is the time" | "tell me the time" => return Some(Reflex::Time),
        "welcher tag ist heute" | "was ist heute für ein tag" | "was für ein tag ist heute" | "welches datum ist heute" | "welches datum haben wir heute"
        | "welches datum haben wir" | "der wievielte ist heute" | "den wievielten haben wir heute" | "what day is it" | "what day is it today" | "what's the date"
        | "what is the date" | "what's the date today" | "what is today's date" | "what's today's date" => return Some(Reflex::Date),
        "wie lange noch" | "wie lange läuft der timer noch" | "wie lange geht der timer noch" | "wie viel zeit ist noch auf dem timer" | "wie viel zeit bleibt noch"
        | "wie lange dauert der timer noch" | "how long is left on the timer" | "how much time is left" | "how much time is left on the timer" | "how long left" => {
            return Some(Reflex::TimeLeft)
        }
        "stopp den timer" | "stoppe den timer" | "stop den timer" | "timer stoppen" | "timer stopp" | "timer aus" | "brich den timer ab" | "timer abbrechen" | "lösch den timer"
        | "lösche den timer" | "timer löschen" | "cancel the timer" | "stop the timer" | "cancel timer" | "stop timer" => return Some(Reflex::CancelTimer),
        _ => {}
    }
    timer(words)
        .or_else(|| volume(&short).map(Reflex::Sound))
        .or_else(|| music(&short).map(Reflex::Music))
        .or_else(|| open(words).map(Reflex::Open))
}

/// What `text` asks for, if JarvOS can do all of it alone.
pub fn understand(text: &str) -> Option<Vec<Reflex>> {
    let all = words(text);
    if all.is_empty() || all.len() > 16 {
        return None;
    }
    if !all.iter().any(|w| matches!(w.plain.as_str(), "und" | "and")) {
        return one(&all).map(|r| vec![r]);
    }
    // "Eine Stunde und zehn Minuten" is one request ...
    if let Some(t) = timer(&all) {
        return Some(vec![t]);
    }
    // ... "öffne Spotify und mach lauter" are two.
    let at = all.iter().position(|w| matches!(w.plain.as_str(), "und" | "and"))?;
    Some(vec![one(&all[..at])?, one(&all[at + 1..])?])
}

// ---------- doing ----------

const DAYS: [(&str, &str); 7] =
    [("Montag", "Monday"), ("Dienstag", "Tuesday"), ("Mittwoch", "Wednesday"), ("Donnerstag", "Thursday"), ("Freitag", "Friday"), ("Samstag", "Saturday"), ("Sonntag", "Sunday")];
const MONTHS: [(&str, &str); 12] = [
    ("Januar", "January"), ("Februar", "February"), ("März", "March"), ("April", "April"), ("Mai", "May"), ("Juni", "June"), ("Juli", "July"), ("August", "August"),
    ("September", "September"), ("Oktober", "October"), ("November", "November"), ("Dezember", "December"),
];

fn say_time(now: DateTime<Local>, german: bool) -> String {
    let (h, m) = (now.hour(), now.minute());
    match (german, m) {
        (true, 0) => format!("Es ist {h} Uhr."),
        (true, _) => format!("Es ist {h} Uhr {m}."),
        // "a.m." brings the full stop along.
        (false, _) => format!("It's {}:{m:02} {}", if h % 12 == 0 { 12 } else { h % 12 }, if h < 12 { "a.m." } else { "p.m." }),
    }
}

fn say_date(now: DateTime<Local>, german: bool) -> String {
    let (day_de, day_en) = DAYS[now.weekday().num_days_from_monday() as usize];
    let (month_de, month_en) = MONTHS[now.month0() as usize];
    if german {
        format!("Heute ist {day_de}, der {}. {month_de}.", now.day())
    } else {
        format!("Today is {day_en}, {month_en} {}.", now.day())
    }
}

/// "1 Stunde und 20 Minuten"; seconds only below ten minutes.
pub fn say_duration(seconds: i64, german: bool) -> String {
    let seconds = if seconds >= 600 { (seconds + 30) / 60 * 60 } else { seconds.max(0) };
    let parts: Vec<String> = [
        (seconds / 3_600, ("Stunde", "Stunden"), ("hour", "hours")),
        (seconds % 3_600 / 60, ("Minute", "Minuten"), ("minute", "minutes")),
        (seconds % 60, ("Sekunde", "Sekunden"), ("second", "seconds")),
    ]
    .iter()
    .filter(|(n, ..)| *n > 0)
    .map(|(n, de, en)| {
        let (one, many) = if german { de } else { en };
        format!("{n} {}", if *n == 1 { one } else { many })
    })
    .collect();
    if parts.is_empty() {
        return if german { "0 Sekunden".into() } else { "0 seconds".into() };
    }
    parts.join(if german { " und " } else { " and " })
}

/// The one timer that is meant. With several, Claude asks which. Reminders and
/// routines aren't timers.
fn only_timer(hands: &dyn Hands) -> Option<Timer> {
    let mut short: Vec<Timer> = hands.timers().into_iter().filter(|t| t.span).collect();
    if short.len() == 1 { short.pop() } else { None }
}

fn act(reflex: &Reflex, german: bool, hands: &dyn Hands) -> Option<Reply> {
    let say = |text: String| Some(Reply { text, speak: true });
    let show = |text: &str| Some(Reply { text: text.to_string(), speak: false });
    match reflex {
        Reflex::Time => say(say_time(Local::now(), german)),
        Reflex::Date => say(say_date(Local::now(), german)),
        Reflex::Timer { seconds, text } => {
            hands.start_timer(*seconds, text).ok()?;
            let long = say_duration(*seconds, german);
            say(match (german, text.is_empty()) {
                (true, true) => format!("{long}, läuft."),
                (true, false) => format!("{long} für {text}, läuft."),
                (false, true) => format!("{long}, starting now."),
                (false, false) => format!("{long} for {text}, starting now."),
            })
        }
        Reflex::TimeLeft => {
            let timer = only_timer(hands)?;
            let left = say_duration(timer.due - Local::now().timestamp(), german);
            say(if german { format!("Noch {left}.") } else { format!("{left} left.") })
        }
        Reflex::CancelTimer => {
            let timer = only_timer(hands)?;
            hands.cancel_timer(timer.id).ok()?;
            let name = if timer.text.is_empty() { String::new() } else { format!(": {}", timer.text) };
            say(if german { format!("Timer gestoppt{name}.") } else { format!("Timer stopped{name}.") })
        }
        Reflex::Sound(change) => match (hands.sound(change).ok()?, german) {
            (Some(n), true) => show(&format!("Lautstärke {n} %")),
            (Some(n), false) => show(&format!("Volume {n}%")),
            (None, true) => show("Ton aus"),
            (None, false) => show("Sound off"),
        },
        Reflex::Music(what) => {
            hands.music(*what).ok()?;
            show(match (what, german) {
                (Music::Play, true) => "Musik läuft",
                (Music::Play, false) => "Playing",
                (Music::Pause, true) => "Musik pausiert",
                (Music::Pause, false) => "Paused",
                (Music::Next, true) => "Nächstes Lied",
                (Music::Next, false) => "Next song",
                (Music::Previous, true) => "Vorheriges Lied",
                (Music::Previous, false) => "Previous song",
            })
        }
        Reflex::Open(name) => {
            let name = hands.open(name)?;
            show(&if german { format!("{name} geht auf") } else { format!("Opening {name}") })
        }
    }
}

/// Does what was asked; `None` leaves it to Claude, also when it needs a yes
/// first: Claude's tools ask. Of two requests the second
/// may still fail after the first was done: then the answer says what was done
/// and Claude gets the rest.
pub fn run(reflexes: &[Reflex], german: bool, hands: &dyn Hands) -> Option<Reply> {
    if reflexes.iter().any(|r| matches!(r, Reflex::Sound(_) | Reflex::Music(_))) && !hands.may_sound() {
        return None;
    }
    let mut done: Vec<Reply> = vec![];
    for r in reflexes {
        match act(r, german, hands) {
            Some(reply) => done.push(reply),
            None if done.is_empty() => return None,
            None => {
                let sorry = if german { "Das Zweite hat nicht geklappt." } else { "The second part didn't work." };
                done.push(Reply { text: sorry.into(), speak: true });
            }
        }
    }
    let speak = done.iter().any(|r| r.speak);
    let text = done.iter().map(|r| r.text.trim_end_matches('.')).collect::<Vec<_>>().join(". ");
    Some(Reply { text: if speak { format!("{text}.") } else { text }, speak })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn timer_of(text: &str) -> Option<(i64, String)> {
        match understand(text)?.as_slice() {
            [Reflex::Timer { seconds, text }] => Some((*seconds, text.clone())),
            other => panic!("{text}: {other:?}"),
        }
    }

    #[test]
    fn timers_in_every_wording() {
        for (said, seconds, text) in [
            ("Stell einen Timer auf 10 Minuten.", 600, ""),
            ("Stell mir bitte einen Timer auf zehn Minuten", 600, ""),
            ("Stelle einen Timer auf zehn Minuten ein.", 600, ""),
            ("Timer fünf Minuten", 300, ""),
            ("10-Minuten-Timer", 600, ""),
            ("Mach mal einen Timer für 3 Minuten für den Tee.", 180, "Tee"),
            ("Starte einen Timer auf eine Stunde und 20 Minuten.", 4_800, ""),
            ("Stell einen Timer auf eine halbe Stunde", 1_800, ""),
            ("Timer auf anderthalb Stunden", 5_400, ""),
            ("Timer auf zweieinhalb Minuten", 150, ""),
            ("Timer auf 1,5 Stunden", 5_400, ""),
            ("Timer auf eine Viertelstunde", 900, ""),
            ("Stell einen Timer auf fünfundvierzig Sekunden.", 45, ""),
            ("Stell einen Timer auf dreißig Minuten.", 1_800, ""),
            ("Set a timer for 5 minutes", 300, ""),
            ("Set a ten minute timer for the pasta, please.", 600, "pasta"),
            ("Set a timer for forty five seconds.", 45, ""),
            ("Set a timer for an hour and a half", 5_400, ""),
            ("Set a timer for one hour and ten minutes", 4_200, ""),
            ("Set a thirty second timer", 30, ""),
        ] {
            assert_eq!(timer_of(said), Some((seconds, text.to_string())), "{said}");
        }
    }

    #[test]
    fn whatever_is_more_than_that_goes_to_claude() {
        for said in [
            "Stell einen Timer.",
            "Stell einen Timer auf morgen um acht",
            "Stell einen Timer auf 10 Minuten und sag mir, wie das Wetter wird.",
            "Stell einen Timer auf 10 Minuten, dann ruf Anna an",
            "Warum läuft der Timer nicht auf 10 Minuten?",
            "Wie spät ist es in Tokio?",
            "Welcher Tag ist heute in zwei Wochen?",
            "Kannst du lauter reden?",
            "Öffne die Datei mit der Rechnung vom letzten Monat",
            "Öffne",
            "Öffne Spotify und such nach Jazz",
            "Was heisst lauter auf Französisch?",
            "Stell die Lautstärke auf 130 Prozent",
            "Spiel Musik von Queen",
            "Erinnere mich in 10 Minuten",
            "Set a second timer for 10 minutes",
            "Stell einen zweiten Timer auf 10 Minuten",
            "Set it up.",
            "Skip.",
            "Stell die Lautstärke auf ein Prozent",
            "",
        ] {
            assert_eq!(understand(said), None, "{said}");
        }
    }

    #[test]
    fn clock_sound_music_and_programs() {
        let one = |said: &str| understand(said).map(|r| r[0].clone());
        assert_eq!(one("Wie spät ist es?"), Some(Reflex::Time));
        assert_eq!(one("What time is it now?"), Some(Reflex::Time));
        assert_eq!(one("Den wievielten haben wir heute?"), Some(Reflex::Date));
        assert_eq!(one("Wie lange läuft der Timer noch?"), Some(Reflex::TimeLeft));
        assert_eq!(one("Brich den Timer ab."), Some(Reflex::CancelTimer));
        assert_eq!(one("Mach mal etwas lauter"), Some(Reflex::Sound(Sound::Louder)));
        assert_eq!(one("Turn it down."), Some(Reflex::Sound(Sound::Quieter)));
        assert_eq!(one("Stell die Lautstärke auf 30 %."), Some(Reflex::Sound(Sound::To(30))));
        assert_eq!(one("Lautstärke auf dreissig Prozent"), Some(Reflex::Sound(Sound::To(30))));
        assert_eq!(one("Set the volume to 45%"), Some(Reflex::Sound(Sound::To(45))));
        assert_eq!(one("Schalt den Ton aus"), Some(Reflex::Sound(Sound::Mute)));
        assert_eq!(one("Schalte den Ton wieder ein"), Some(Reflex::Sound(Sound::Unmute)));
        assert_eq!(one("Schalte die Lautstärke wieder ein"), Some(Reflex::Sound(Sound::Unmute)));
        assert_eq!(one("Turn it up, please"), Some(Reflex::Sound(Sound::Louder)));
        assert_eq!(one("Turn down the music"), Some(Reflex::Sound(Sound::Quieter)));
        assert_eq!(one("Nächstes Lied bitte"), Some(Reflex::Music(Music::Next)));
        assert_eq!(one("Pausiere die Musik."), Some(Reflex::Music(Music::Pause)));
        assert_eq!(one("Öffne bitte Visual Studio Code."), Some(Reflex::Open("Visual Studio Code".into())));
        assert_eq!(one("Mach den Rechner auf"), Some(Reflex::Open("Rechner".into())));
        assert_eq!(
            understand("Öffne bitte Spotify und stell die Lautstärke auf 30 %."),
            Some(vec![Reflex::Open("Spotify".into()), Reflex::Sound(Sound::To(30))])
        );
    }

    #[derive(Default)]
    struct Fake {
        timers: Mutex<Vec<Timer>>,
        did: Mutex<Vec<String>>,
        broken: bool,
        /// Volume and music still need their yes.
        ask_first: bool,
    }

    impl Hands for Fake {
        fn start_timer(&self, seconds: i64, text: &str) -> Result<(), String> {
            let mut timers = self.timers.lock().unwrap();
            let id = timers.len() as u32 + 1;
            timers.push(Timer { id, text: text.into(), due: Local::now().timestamp() + seconds, repeat: None, run: false, span: true });
            Ok(())
        }
        fn timers(&self) -> Vec<Timer> {
            self.timers.lock().unwrap().clone()
        }
        fn cancel_timer(&self, id: u32) -> Result<(), String> {
            self.timers.lock().unwrap().retain(|t| t.id != id);
            Ok(())
        }
        fn may_sound(&self) -> bool {
            !self.ask_first
        }
        fn sound(&self, change: &Sound) -> Result<Option<u8>, String> {
            if self.broken {
                return Err("no sound".into());
            }
            Ok(if *change == Sound::Mute { None } else { Some(30) })
        }
        fn music(&self, what: Music) -> Result<(), String> {
            self.did.lock().unwrap().push(format!("{what:?}"));
            Ok(())
        }
        fn open(&self, name: &str) -> Option<String> {
            let found = name.eq_ignore_ascii_case("spotify").then(|| "Spotify".to_string());
            self.did.lock().unwrap().extend(found.clone());
            found
        }
    }

    fn said(text: &str, german: bool, hands: &Fake) -> Option<Reply> {
        run(&understand(text)?, german, hands)
    }

    #[test]
    fn answers_without_claude() {
        let hands = Fake::default();
        let spoken = |t: &str| Some(Reply { text: t.into(), speak: true });
        let shown = |t: &str| Some(Reply { text: t.into(), speak: false });
        assert_eq!(said("Wie lange noch?", true, &hands), None, "no timer: Claude answers");
        assert_eq!(said("Timer auf 10 Minuten für Pasta", true, &hands), spoken("10 Minuten für Pasta, läuft."));
        assert_eq!(said("Wie lange noch?", true, &hands), spoken("Noch 10 Minuten."));
        assert_eq!(said("set a timer for 1 minute", false, &hands), spoken("1 minute, starting now."));
        assert_eq!(said("stopp den timer", true, &hands), None, "two timers: Claude asks which");
        hands.timers.lock().unwrap().pop();
        assert_eq!(said("stopp den timer", true, &hands), spoken("Timer gestoppt: Pasta."));
        let dentist = Timer { id: 9, text: "Zahnarzt".into(), due: Local::now().timestamp() + 3_600, repeat: None, run: false, span: false };
        hands.timers.lock().unwrap().push(dentist);
        assert_eq!(said("timer aus", true, &hands), None, "a reminder is no timer");
        assert_eq!(said("wie lange noch?", true, &hands), None);
        assert_eq!(hands.timers.lock().unwrap().len(), 1);
        assert_eq!(said("mach lauter", true, &hands), shown("Lautstärke 30 %"));
        assert_eq!(said("mute", false, &hands), shown("Sound off"));
        assert_eq!(said("öffne spotify und mach lauter", true, &hands), shown("Spotify geht auf. Lautstärke 30 %"));
        assert_eq!(said("öffne word", true, &hands), None, "not exactly one program: Claude looks");
        assert_eq!(said("next song", false, &hands), shown("Next song"));
        let new = Fake { ask_first: true, ..Fake::default() };
        for asks in ["mach lauter", "nächstes lied", "öffne spotify und mach lauter"] {
            assert_eq!(said(asks, true, &new), None, "{asks}: nothing of it happens before the yes");
        }
        assert!(new.did.lock().unwrap().is_empty() && said("öffne spotify", true, &new).is_some());
        let broken = Fake { broken: true, ..Fake::default() };
        assert_eq!(said("mach lauter", true, &broken), None);
        assert_eq!(said("öffne spotify und mach lauter", true, &broken), spoken("Spotify geht auf. Das Zweite hat nicht geklappt."));
    }

    #[test]
    fn says_times_and_lengths_like_a_person() {
        use chrono::TimeZone;
        let at = |h, m| Local.with_ymd_and_hms(2027, 1, 2, h, m, 0).unwrap();
        assert_eq!(say_time(at(9, 51), true), "Es ist 9 Uhr 51.");
        assert_eq!(say_time(at(0, 0), true), "Es ist 0 Uhr.");
        assert_eq!(say_time(at(0, 5), false), "It's 12:05 a.m.");
        assert_eq!(say_date(at(9, 0), true), "Heute ist Samstag, der 2. Januar.");
        assert_eq!(say_date(at(9, 0), false), "Today is Saturday, January 2.");
        assert_eq!(say_duration(4_800, true), "1 Stunde und 20 Minuten");
        assert_eq!(say_duration(598, true), "9 Minuten und 58 Sekunden");
        assert_eq!(say_duration(3_599, true), "1 Stunde");
        assert_eq!(say_duration(0, false), "0 seconds");
    }
}
