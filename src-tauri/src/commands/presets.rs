//! Workflow presets persisted as `<app_data_dir>/presets.json`.

use crate::models::{
    AppError, AppResult, AudioFormat, CaseMode, ImageFormatOpt, ImageOptions, MediaOp, Preset,
    PresetConfig, RenameRules, ResizeMode,
};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

pub struct PresetStore {
    path: PathBuf,
    presets: Mutex<Vec<Preset>>,
}

impl PresetStore {
    /// Loads (or seeds) the store. A corrupt file is kept as `presets.json.bak`, never silently dropped.
    pub fn load(dir: &Path) -> AppResult<Self> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join("presets.json");
        let mut presets: Vec<Preset> = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                let _ = std::fs::rename(&path, path.with_extension("json.bak"));
                Vec::new()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        // Built-ins always exist (and pick up fixes from new app versions); keep the user's pin choice.
        for b in builtins() {
            match presets.iter_mut().find(|p| p.id == b.id) {
                Some(existing) => {
                    *existing = Preset {
                        pinned: existing.pinned,
                        ..b
                    }
                }
                None => presets.push(b),
            }
        }
        let store = Self {
            path,
            presets: Mutex::new(presets),
        };
        store.persist(&store.lock())?;
        Ok(store)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<Preset>> {
        self.presets.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Write-to-temp then rename, so a crash never leaves a half-written file.
    fn persist(&self, presets: &[Preset]) -> AppResult<()> {
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(presets)?)?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }
}

fn builtins() -> Vec<Preset> {
    let builtin = |id: &str, name: &str, description: &str, config| Preset {
        id: id.into(),
        name: name.into(),
        description: description.into(),
        config,
        pinned: true,
        builtin: true,
    };
    vec![
        builtin(
            "builtin-web-images",
            "WebP 80% + Resize 1920px + Strip EXIF",
            "Web-ready images: max 1920 px wide, WebP quality 80, metadata removed.",
            PresetConfig::Image(ImageOptions {
                format: ImageFormatOpt::Webp,
                quality: 80,
                lossless: false,
                resize: ResizeMode::Fit {
                    max_width: 1920,
                    max_height: 0,
                },
            }),
        ),
        builtin(
            "builtin-invoice-rename",
            "Invoice Prefix + Date Rename",
            "Invoice_<date>_001.pdf, Invoice_<date>_002.pdf ...",
            PresetConfig::Rename(RenameRules {
                find: String::new(),
                replace: String::new(),
                use_regex: false,
                case_sensitive: false,
                case: CaseMode::Keep,
                prefix: "Invoice_{date}_".into(),
                suffix: String::new(),
                numbering: Some(crate::models::Numbering {
                    start: 1,
                    step: 1,
                    padding: 3,
                    separator: String::new(),
                    position: crate::models::NumberPosition::Suffix,
                }),
            }),
        ),
        builtin(
            "builtin-extract-mp3",
            "Extract MP3 Audio",
            "Pull the audio track out of videos as high-quality MP3 (VBR ~190 kbps).",
            PresetConfig::Media(MediaOp::ExtractAudio {
                format: AudioFormat::Mp3,
            }),
        ),
    ]
}

fn validate(p: &Preset) -> AppResult<()> {
    let name = p.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::invalid("Preset name must be 1-80 characters"));
    }
    match &p.config {
        PresetConfig::Image(o) => {
            if !(1..=100).contains(&o.quality) {
                return Err(AppError::invalid("Quality must be between 1 and 100"));
            }
        }
        PresetConfig::Rename(r) => {
            if r.use_regex && !r.find.is_empty() {
                regex::Regex::new(&r.find)?;
            }
        }
        PresetConfig::Media(MediaOp::Trim { start, end }) => {
            super::media::parse_timestamp(start)?;
            super::media::parse_timestamp(end)?;
        }
        PresetConfig::Media(_) => {}
    }
    Ok(())
}

fn new_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("p-{nanos:x}-{:x}", SEQ.fetch_add(1, Ordering::Relaxed))
}

#[tauri::command]
pub fn list_presets(store: State<'_, PresetStore>) -> Vec<Preset> {
    store.lock().clone()
}

/// Creates (empty `id`) or updates a user preset. Built-ins are read-only except their pin.
#[tauri::command]
pub fn save_preset(mut preset: Preset, store: State<'_, PresetStore>) -> AppResult<Preset> {
    validate(&preset)?;
    preset.name = preset.name.trim().to_string();
    preset.builtin = false;
    let mut presets = store.lock();
    if preset.id.is_empty() {
        preset.id = new_id();
        presets.push(preset.clone());
    } else {
        let slot = presets
            .iter_mut()
            .find(|p| p.id == preset.id)
            .ok_or_else(|| AppError::invalid("Preset not found"))?;
        if slot.builtin {
            return Err(AppError::invalid(
                "Built-in presets can't be edited; save a copy instead",
            ));
        }
        *slot = preset.clone();
    }
    store.persist(&presets)?;
    Ok(preset)
}

#[tauri::command]
pub fn delete_preset(id: String, store: State<'_, PresetStore>) -> AppResult<()> {
    let mut presets = store.lock();
    match presets.iter().position(|p| p.id == id) {
        Some(i) if presets[i].builtin => {
            Err(AppError::invalid("Built-in presets can't be deleted"))
        }
        Some(i) => {
            presets.remove(i);
            store.persist(&presets)
        }
        None => Err(AppError::invalid("Preset not found")),
    }
}

#[tauri::command]
pub fn set_preset_pinned(
    id: String,
    pinned: bool,
    store: State<'_, PresetStore>,
) -> AppResult<Preset> {
    let mut presets = store.lock();
    let p = presets
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| AppError::invalid("Preset not found"))?;
    p.pinned = pinned;
    let updated = p.clone();
    store.persist(&presets)?;
    Ok(updated)
}

/// Writes the user's own presets (not built-ins) to a file picked in the save dialog.
#[tauri::command]
pub fn export_presets(path: PathBuf, store: State<'_, PresetStore>) -> AppResult<usize> {
    super::require_absolute(std::slice::from_ref(&path))?;
    let mine: Vec<Preset> = store
        .lock()
        .iter()
        .filter(|p| !p.builtin)
        .cloned()
        .collect();
    std::fs::write(&path, serde_json::to_vec_pretty(&mine)?)?;
    Ok(mine.len())
}

/// Adds every valid preset from the file as a new user preset. Returns how many were added.
#[tauri::command]
pub fn import_presets(path: PathBuf, store: State<'_, PresetStore>) -> AppResult<usize> {
    super::require_absolute(std::slice::from_ref(&path))?;
    let incoming: Vec<Preset> = serde_json::from_slice(&std::fs::read(&path)?)
        .map_err(|e| AppError::invalid(format!("Not a FluxKit presets file: {e}")))?;
    let valid: Vec<Preset> = incoming
        .into_iter()
        .filter(|p| validate(p).is_ok())
        .map(|p| Preset {
            id: new_id(),
            builtin: false,
            name: p.name.trim().to_string(),
            ..p
        })
        .collect();
    let added = valid.len();
    let mut presets = store.lock();
    presets.extend(valid);
    store.persist(&presets)?;
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_builtins_keeps_pins_and_recovers_from_corruption() {
        let dir = std::env::temp_dir().join(format!("fluxkit-presets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        let store = PresetStore::load(&dir).unwrap();
        assert_eq!(store.lock().len(), 3);
        {
            let mut p = store.lock();
            p[0].pinned = false;
            store.persist(&p).unwrap();
        }
        let again = PresetStore::load(&dir).unwrap();
        assert!(!again.lock()[0].pinned, "pin choice survives reload");

        std::fs::write(dir.join("presets.json"), b"{not json").unwrap();
        let recovered = PresetStore::load(&dir).unwrap();
        assert_eq!(recovered.lock().len(), 3);
        assert!(dir.join("presets.json.bak").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn builtins_are_valid() {
        builtins().iter().for_each(|p| validate(p).unwrap());
    }
}
