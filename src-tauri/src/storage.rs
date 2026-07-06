// Local JSON persistence for Config and the Skill registry (spec §7: Config is
// a single local document; nothing else is ever persisted — Interactions stay
// in memory in the frontend).

use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No app data dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create data dir: {e}"))?;
    Ok(dir)
}

pub fn read_json(app: &AppHandle, name: &str) -> Result<Option<Value>, String> {
    let path = data_dir(app)?.join(name);
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("Couldn't read {name}: {e}"))?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("{name} is corrupt: {e}"))
}

pub fn write_json(app: &AppHandle, name: &str, value: &Value) -> Result<(), String> {
    let dir = data_dir(app)?;
    let path = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| format!("Couldn't write {name}: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Couldn't save {name}: {e}"))?;
    Ok(())
}
