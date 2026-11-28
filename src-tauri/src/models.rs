//! Types shared between commands and the frontend (serialized as camelCase JSON).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

// ---------- Errors ----------

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Image error: {0}")]
    Image(#[from] image::ImageError),
    #[error("PDF error: {0}")]
    Pdf(#[from] lopdf::Error),
    #[error("Invalid regex: {0}")]
    Regex(#[from] regex::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Unsupported(String),
    #[error(
        "ffmpeg was not found. Place ffmpeg-x86_64-pc-windows-msvc.exe in src-tauri/binaries/ (see README there) or install ffmpeg on PATH."
    )]
    FfmpegMissing,
    #[error("Background task failed: {0}")]
    Task(String),
    #[cfg(windows)]
    #[error("Windows API error: {0}")]
    Windows(#[from] windows::core::Error),
}

impl AppError {
    pub fn invalid(msg: impl Into<String>) -> Self {
        Self::Invalid(msg.into())
    }
}

// The frontend only needs a readable message.
impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// Runs blocking work (rayon, file I/O, encoders) off the async runtime.
pub async fn blocking<T, F>(f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Task(e.to_string()))?
}

// ---------- Progress & results ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressPayload {
    pub done: usize,
    pub total: usize,
    /// File currently finished / being processed.
    pub current: Option<String>,
    /// 0.0..=1.0 for long single-file jobs (ffmpeg); None otherwise.
    pub fraction: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOutcome {
    pub input: PathBuf,
    pub output: Option<PathBuf>,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub error: Option<String>,
}

impl FileOutcome {
    pub fn ok(input: &Path, output: PathBuf, bytes_in: u64, bytes_out: u64) -> Self {
        Self {
            input: input.to_path_buf(),
            output: Some(output),
            bytes_in,
            bytes_out,
            error: None,
        }
    }
    pub fn failed(input: &Path, err: impl ToString) -> Self {
        Self {
            input: input.to_path_buf(),
            output: None,
            bytes_in: 0,
            bytes_out: 0,
            error: Some(err.to_string()),
        }
    }
}

/// Feeds the Smart Drop banner: "Processed 24 files in 1.2s — Saved 84.5 MB (61%)".
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSummary {
    pub processed: usize,
    pub failed: usize,
    pub elapsed_ms: u128,
    pub bytes_in: u64,
    pub bytes_out: u64,
    /// Negative when outputs are larger than inputs.
    pub bytes_saved: i64,
    pub files: Vec<FileOutcome>,
}

impl BatchSummary {
    pub fn from_outcomes(files: Vec<FileOutcome>, started: std::time::Instant) -> Self {
        let ok = files.iter().filter(|f| f.error.is_none());
        let (bytes_in, bytes_out) =
            ok.fold((0u64, 0u64), |(i, o), f| (i + f.bytes_in, o + f.bytes_out));
        let failed = files.iter().filter(|f| f.error.is_some()).count();
        Self {
            processed: files.len() - failed,
            failed,
            elapsed_ms: started.elapsed().as_millis(),
            bytes_in,
            bytes_out,
            bytes_saved: bytes_in as i64 - bytes_out as i64,
            files,
        }
    }
}

// ---------- Smart Drop classification ----------

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FileKind {
    Image,
    Pdf,
    Media,
    Other,
}

impl FileKind {
    pub fn of(path: &Path) -> Self {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match ext.as_str() {
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tif" | "tiff" => Self::Image,
            "pdf" => Self::Pdf,
            "mp4" | "mkv" | "mov" | "avi" | "webm" | "m4v" | "mp3" | "wav" | "flac" | "aac"
            | "m4a" | "ogg" => Self::Media,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifiedFile {
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub kind: FileKind,
}

// ---------- Tool options (also the payload of presets) ----------

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ImageFormatOpt {
    /// Keep each file's own format (unsupported encoders fall back to PNG).
    Keep,
    Png,
    Jpeg,
    Webp,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum ResizeMode {
    None,
    Percent {
        percent: f32,
    },
    /// 0 means "no limit" on that axis. Never upscales.
    Fit {
        #[serde(rename = "maxWidth")]
        max_width: u32,
        #[serde(rename = "maxHeight")]
        max_height: u32,
    },
}

/// Re-encoding always drops EXIF/XMP/ICC metadata (orientation is baked into pixels first).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageOptions {
    pub format: ImageFormatOpt,
    /// 1..=100, used by JPEG and lossy WebP.
    pub quality: u8,
    /// Lossless WebP; PNG is always lossless (optimized with oxipng).
    pub lossless: bool,
    pub resize: ResizeMode,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CaseMode {
    Keep,
    Lower,
    Upper,
    Title,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NumberPosition {
    Prefix,
    Suffix,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Numbering {
    pub start: u32,
    pub step: u32,
    /// Zero-padding width: 3 -> 001, 002...
    pub padding: usize,
    pub separator: String,
    pub position: NumberPosition,
}

/// Applied to the file stem in this order: find/replace -> case -> prefix/suffix -> numbering.
/// Prefix and suffix expand `{date}` (YYYY-MM-DD, local time).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenameRules {
    pub find: String,
    pub replace: String,
    pub use_regex: bool,
    pub case_sensitive: bool,
    pub case: CaseMode,
    pub prefix: String,
    pub suffix: String,
    pub numbering: Option<Numbering>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AudioFormat {
    Mp3,
    Wav,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum VideoQuality {
    /// CRF 20
    High,
    /// CRF 23 (x264 default)
    Balanced,
    /// CRF 28
    Small,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum MediaOp {
    ExtractAudio {
        format: AudioFormat,
    },
    CompressVideo {
        quality: VideoQuality,
    },
    /// Timestamps as `SS`, `MM:SS` or `HH:MM:SS(.ms)`.
    Trim {
        start: String,
        end: String,
    },
}

// ---------- Presets ----------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "tool", content = "options", rename_all = "camelCase")]
pub enum PresetConfig {
    Image(ImageOptions),
    Rename(RenameRules),
    Media(MediaOp),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub config: PresetConfig,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub builtin: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preset_json_shape_is_stable() {
        let p = Preset {
            id: "x".into(),
            name: "n".into(),
            description: String::new(),
            config: PresetConfig::Image(ImageOptions {
                format: ImageFormatOpt::Webp,
                quality: 80,
                lossless: false,
                resize: ResizeMode::Fit {
                    max_width: 1920,
                    max_height: 0,
                },
            }),
            pinned: true,
            builtin: false,
        };
        let json = serde_json::to_value(&p).unwrap();
        assert_eq!(json["config"]["tool"], "image");
        assert_eq!(json["config"]["options"]["resize"]["mode"], "fit");
        assert_eq!(json["config"]["options"]["resize"]["maxWidth"], 1920);
        let back: Preset = serde_json::from_value(json).unwrap();
        assert_eq!(back, p);
    }

    #[test]
    fn summary_counts_only_successes_in_bytes() {
        let files = vec![
            FileOutcome::ok(Path::new("a"), "a2".into(), 100, 40),
            FileOutcome::failed(Path::new("b"), "boom"),
        ];
        let s = BatchSummary::from_outcomes(files, std::time::Instant::now());
        assert_eq!((s.processed, s.failed, s.bytes_saved), (1, 1, 60));
    }
}
