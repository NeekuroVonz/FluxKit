pub mod batch;
pub mod image;
pub mod launch;
pub mod media;
pub mod pdf;
pub mod presets;

use crate::models::{AppError, AppResult, ProgressPayload};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::ipc::Channel;

/// Thread-safe progress counter that can be shared across rayon workers.
pub struct Progress {
    channel: Channel<ProgressPayload>,
    done: AtomicUsize,
    total: usize,
}

impl Progress {
    pub fn new(channel: Channel<ProgressPayload>, total: usize) -> Self {
        let p = Self {
            channel,
            done: AtomicUsize::new(0),
            total,
        };
        p.send(0, None, None);
        p
    }

    /// Marks one item finished.
    pub fn tick(&self, current: &Path) {
        let done = self.done.fetch_add(1, Ordering::Relaxed) + 1;
        self.send(done, Some(current), None);
    }

    /// Fractional progress inside the current item (long ffmpeg jobs).
    pub fn fraction(&self, current: &Path, fraction: f64) {
        self.send(
            self.done.load(Ordering::Relaxed),
            Some(current),
            Some(fraction.clamp(0.0, 1.0)),
        );
    }

    fn send(&self, done: usize, current: Option<&Path>, fraction: Option<f64>) {
        // A closed channel (window reloaded) must not fail the job.
        let _ = self.channel.send(ProgressPayload {
            done,
            total: self.total,
            current: current.map(|p| p.display().to_string()),
            fraction,
        });
    }
}

/// Paths come from the dialog / drag-drop, which always yields absolute paths.
/// Rejecting anything else blocks relative-path tricks and argv injection (`-foo`).
pub fn require_absolute(paths: &[PathBuf]) -> AppResult<()> {
    if paths.is_empty() {
        return Err(AppError::invalid("No files selected"));
    }
    match paths.iter().find(|p| !p.is_absolute()) {
        Some(p) => Err(AppError::invalid(format!(
            "Not an absolute path: {}",
            p.display()
        ))),
        None => Ok(()),
    }
}

/// `<dir>/<stem><suffix>.<ext>`, made unique with ` (2)`, ` (3)`… so we never overwrite.
/// `dir` defaults to the input's folder.
pub fn output_path(input: &Path, dir: Option<&Path>, suffix: &str, ext: &str) -> PathBuf {
    let dir = dir
        .map(Path::to_path_buf)
        .unwrap_or_else(|| input.parent().unwrap_or(Path::new(".")).to_path_buf());
    let stem = input
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output");
    unique_path(&dir, &format!("{stem}{suffix}"), ext)
}

pub fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let make = |n: u32| {
        let name = if n == 1 {
            stem.to_string()
        } else {
            format!("{stem} ({n})")
        };
        dir.join(if ext.is_empty() {
            name
        } else {
            format!("{name}.{ext}")
        })
    };
    (1..)
        .map(make)
        .find(|p| !p.exists())
        .expect("unbounded range")
}

pub fn file_size(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// Saves user-provided text (OCR export) to a path chosen in the save dialog.
#[tauri::command]
pub async fn save_text_file(path: PathBuf, contents: String) -> AppResult<()> {
    require_absolute(std::slice::from_ref(&path))?;
    crate::models::blocking(move || Ok(std::fs::write(path, contents)?)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unique_path_skips_existing() {
        let dir = std::env::temp_dir().join(format!("fluxkit-uniq-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.png"), b"x").unwrap();
        std::fs::write(dir.join("a (2).png"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "a", "png"), dir.join("a (3).png"));
        assert_eq!(unique_path(&dir, "b", "png"), dir.join("b.png"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
