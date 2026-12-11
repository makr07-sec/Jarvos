//! "Download Llama 3.2" in the first-run guide and Settings → Model: pulls a
//! model into the local Ollama and reports progress while it runs.
//!
//! Same rules as the other Ollama calls: loopback only (`ensure_local`), no
//! proxy (`local_client`). Only a model name goes into the request, checked
//! against the characters `ollama pull` names use. No time limit, since a model
//! is a few gigabytes; progress goes out as `jarvos://ollama-pull` events, at
//! most four a second.

use crate::lang::{tr, trf};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PullProgress {
    pub status: String,
    pub completed: u64,
    pub total: u64,
}

#[derive(Debug, PartialEq)]
enum PullLine {
    Progress(PullProgress),
    Done,
    Error(String),
    Skip,
}

/// Model names as `ollama pull` takes them: `llama3.2`, `qwen2.5:3b`,
/// `library/llama3.2:latest`.
fn valid_model_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._:/-".contains(c))
}

/// One line of Ollama's streamed /api/pull answer.
fn pull_line(line: &[u8]) -> PullLine {
    let Ok(v) = serde_json::from_slice::<Value>(line) else {
        return PullLine::Skip;
    };
    if let Some(e) = v.get("error").and_then(Value::as_str) {
        let e: String = e.chars().take(200).collect();
        return PullLine::Error(trf!("Ollama couldn't download the model: {e}", "Ollama konnte das Modell nicht laden: {e}"));
    }
    let status = v.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "success" {
        return PullLine::Done;
    }
    if status.is_empty() {
        return PullLine::Skip;
    }
    PullLine::Progress(PullProgress {
        status: status.chars().take(80).collect(),
        completed: v.get("completed").and_then(Value::as_u64).unwrap_or(0),
        total: v.get("total").and_then(Value::as_u64).unwrap_or(0),
    })
}

#[tauri::command]
pub async fn ollama_pull(app: AppHandle, base_url: String, model: String) -> Result<(), String> {
    super::ensure_local(&base_url)?;
    if !valid_model_name(&model) {
        return Err(tr("That isn't a model name Ollama knows.", "Diesen Modellnamen kennt Ollama nicht.").into());
    }
    let url = format!("{}/api/pull", base_url.trim_end_matches('/'));
    let mut res = super::local_client()?
        .post(&url)
        .json(&serde_json::json!({ "model": model, "stream": true }))
        .send()
        .await
        .map_err(|e| trf!("Ollama unreachable: {e}", "Ollama ist nicht erreichbar: {e}"))?;
    if !res.status().is_success() {
        return Err(trf!("Ollama responded {}", "Ollama hat mit {} geantwortet", res.status()));
    }
    let mut pending: Vec<u8> = Vec::new();
    let mut last_emit: Option<Instant> = None;
    loop {
        let chunk = res
            .chunk()
            .await
            .map_err(|e| trf!("The download stopped: {e}", "Der Download ist abgebrochen: {e}"))?;
        let ended = chunk.is_none();
        match chunk {
            Some(bytes) => pending.extend_from_slice(&bytes),
            // The last line may come without a newline.
            None => pending.push(b'\n'),
        }
        while let Some(pos) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=pos).collect();
            match pull_line(&line) {
                PullLine::Done => return Ok(()),
                PullLine::Error(msg) => return Err(msg),
                PullLine::Progress(p) => {
                    if last_emit.is_none_or(|t| t.elapsed() >= Duration::from_millis(250)) {
                        last_emit = Some(Instant::now());
                        let _ = app.emit("jarvos://ollama-pull", p);
                    }
                }
                PullLine::Skip => {}
            }
        }
        if ended {
            return Err(tr("The download ended before it finished. Try again.", "Der Download hat vor dem Ende aufgehört. Versuch es nochmals.").into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_ollama_model_names_go_out() {
        for ok in [
            "llama3.2",
            "qwen2.5:3b",
            "library/llama3.2:latest",
            "phi-3_mini",
        ] {
            assert!(valid_model_name(ok), "{ok}");
        }
        for bad in ["", "llama 3", "a\"b", "x?y=1", "../x\n", &"a".repeat(101)] {
            assert!(!valid_model_name(bad), "{bad}");
        }
    }

    #[test]
    fn reads_progress_success_and_errors() {
        assert_eq!(
            pull_line(br#"{"status":"pulling 6a0746a1ec1a","digest":"sha256:6a07","total":2019377376,"completed":241970}"#),
            PullLine::Progress(PullProgress {
                status: "pulling 6a0746a1ec1a".into(),
                completed: 241970,
                total: 2019377376,
            })
        );
        assert_eq!(
            pull_line(br#"{"status":"verifying sha256 digest"}"#),
            PullLine::Progress(PullProgress {
                status: "verifying sha256 digest".into(),
                completed: 0,
                total: 0,
            })
        );
        assert_eq!(pull_line(br#"{"status":"success"}"#), PullLine::Done);
        assert_eq!(
            pull_line(br#"{"error":"pull model manifest: file does not exist"}"#),
            PullLine::Error(
                "Ollama couldn't download the model: pull model manifest: file does not exist"
                    .into()
            )
        );
        assert_eq!(pull_line(b"\n"), PullLine::Skip);
        assert_eq!(pull_line(b"not json"), PullLine::Skip);
        assert_eq!(pull_line(br#"{"digest":"x"}"#), PullLine::Skip);
    }
}
