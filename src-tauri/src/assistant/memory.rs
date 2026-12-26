// What the user asked JarvOS to remember: short facts in a file of their own,
// part of every conversation's instructions. JarvOS only adds to it (after a
// yes); taking something out is a click in Settings.

use crate::storage;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const MAX_FACTS: usize = 100;
const MAX_FACT_CHARS: usize = 300;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fact {
    pub text: String,
    /// The day it was added, YYYY-MM-DD.
    pub since: String,
}

pub struct Memory(PathBuf);

impl Memory {
    pub fn new(file: PathBuf) -> Self {
        Self(file)
    }

    pub fn all(&self) -> Vec<Fact> {
        self.load().unwrap_or_default()
    }

    /// An unreadable file is an error, not an empty memory: the next fact
    /// would otherwise replace everything in it.
    fn load(&self) -> Result<Vec<Fact>, String> {
        let bytes = match std::fs::read(&self.0) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(e.to_string()),
        };
        serde_json::from_slice(&bytes).map_err(|e| format!("The memory file {} is damaged: {e}", self.0.display()))
    }

    fn save(&self, facts: &[Fact]) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(facts).map_err(|e| e.to_string())?;
        storage::write_whole(&self.0, &json)
    }

    /// One line, whitespace collapsed; `None` when there is nothing to keep.
    pub fn tidy(text: &str) -> Option<String> {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        (!text.is_empty() && text.chars().count() <= MAX_FACT_CHARS).then_some(text)
    }

    pub fn add(&self, text: &str) -> Result<(), String> {
        let text = Self::tidy(text).ok_or(format!("Keep it to one sentence, at most {MAX_FACT_CHARS} characters."))?;
        let mut facts = self.load()?;
        if facts.iter().any(|f| f.text.eq_ignore_ascii_case(&text)) {
            return Ok(());
        }
        if facts.len() >= MAX_FACTS {
            return Err(format!("The memory is full ({MAX_FACTS} entries). Entries can be removed in Settings."));
        }
        facts.push(Fact { text, since: chrono::Local::now().format("%Y-%m-%d").to_string() });
        self.save(&facts)
    }

    /// Removed by the user in Settings.
    pub fn remove(&self, text: &str) -> Result<(), String> {
        let mut facts = self.load()?;
        facts.retain(|f| f.text != text);
        self.save(&facts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_short_facts_once() {
        let file = std::env::temp_dir().join(format!("jarvos-memory-{}.json", std::process::id()));
        let memory = Memory::new(file.clone());
        assert!(memory.all().is_empty());
        memory.add("  Ich trinke\n Kaffee schwarz. ").unwrap();
        memory.add("ich trinke Kaffee schwarz.").unwrap();
        assert_eq!(memory.all().len(), 1);
        assert_eq!(memory.all()[0].text, "Ich trinke Kaffee schwarz.");
        assert!(memory.add("  ").is_err());
        assert!(memory.add(&"x".repeat(301)).is_err());
        memory.remove("Ich trinke Kaffee schwarz.").unwrap();
        assert!(memory.all().is_empty());
        std::fs::write(&file, "[{\"text\": \"halb").unwrap();
        assert!(memory.add("Neu.").is_err(), "a damaged file is kept, not replaced");
        assert!(std::fs::read_to_string(&file).unwrap().contains("halb"));
        let _ = std::fs::remove_file(file);
    }
}
