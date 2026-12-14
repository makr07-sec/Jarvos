//! The language of the texts the shell hands to people: errors the windows
//! show, notifications, window titles. It follows the language of JarvOS's
//! windows (`set_tray_language`; `frontend/src/i18n/ui.ts`).
//!
//! Texts sit where they are used, both at once: `tr("English", "Deutsch")`,
//! or `trf!("English {x}", "Deutsch {x}")` for a formatted one. German is
//! Swiss Standard German (ss, no ß) and says "du". Log lines stay English.

use std::sync::atomic::{AtomicBool, Ordering};

static GERMAN: AtomicBool = AtomicBool::new(false);

pub fn set_german(german: bool) {
    GERMAN.store(german, Ordering::Relaxed);
}

pub fn german() -> bool {
    GERMAN.load(Ordering::Relaxed)
}

/// The English or the German text.
pub fn tr(en: &'static str, de: &'static str) -> &'static str {
    pick(german(), en, de)
}

fn pick(german: bool, en: &'static str, de: &'static str) -> &'static str {
    if german {
        de
    } else {
        en
    }
}

/// `format!` with both languages: `trf!("HTTP {status}", "HTTP-Status {status}")`.
macro_rules! trf {
    ($en:literal, $de:literal $(, $arg:expr)* $(,)?) => {
        if $crate::lang::german() {
            format!($de $(, $arg)*)
        } else {
            format!($en $(, $arg)*)
        }
    };
}
pub(crate) use trf;

#[cfg(test)]
mod tests {
    use super::*;

    // Tests leave the global language alone: the others read English errors.
    #[test]
    fn picks_by_language() {
        assert_eq!(pick(false, "Quit", "Beenden"), "Quit");
        assert_eq!(pick(true, "Quit", "Beenden"), "Beenden");
    }

    #[test]
    fn formats_english_by_default() {
        let status = 500;
        assert_eq!(trf!("HTTP {status}", "Status {status}"), "HTTP 500");
        assert_eq!(trf!("{} left", "{} übrig", 3), "3 left");
    }
}
