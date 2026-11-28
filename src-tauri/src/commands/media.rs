//! Media Lite: ffmpeg wrapper (sidecar next to the exe, else PATH) with live progress.

use super::{Progress, file_size, output_path, require_absolute};
use crate::models::{
    AppError, AppResult, AudioFormat, BatchSummary, FileOutcome, MediaOp, ProgressPayload,
    VideoQuality, blocking,
};
use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::ipc::Channel;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub path: Option<PathBuf>,
}

#[tauri::command]
pub fn ffmpeg_status() -> FfmpegStatus {
    let path = ffmpeg_path();
    FfmpegStatus {
        available: path.is_some(),
        path,
    }
}

/// Tauri bundles sidecars next to the main exe with the target triple stripped
/// (`binaries/ffmpeg-x86_64-pc-windows-msvc.exe` -> `ffmpeg.exe`), also in `tauri dev`.
fn ffmpeg_path() -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let beside_exe = std::env::current_exe()
        .ok()
        .map(|exe| exe.with_file_name(name))
        .filter(|p| p.is_file());
    beside_exe.or_else(|| {
        std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths)
                .map(|d| d.join(name))
                .find(|p| p.is_file())
        })
    })
}

/// Runs `op` on each input sequentially (ffmpeg already uses all cores per file).
#[tauri::command]
pub async fn run_media(
    inputs: Vec<PathBuf>,
    op: MediaOp,
    output_dir: Option<PathBuf>,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<BatchSummary> {
    require_absolute(&inputs)?;
    let ffmpeg = ffmpeg_path().ok_or(AppError::FfmpegMissing)?;
    let trim = match &op {
        MediaOp::Trim { start, end } => {
            let (s, e) = (parse_timestamp(start)?, parse_timestamp(end)?);
            if e <= s {
                return Err(AppError::invalid("Trim end must be after start"));
            }
            Some((s, e))
        }
        _ => None,
    };
    blocking(move || {
        let started = Instant::now();
        if let Some(dir) = &output_dir {
            std::fs::create_dir_all(dir)?;
        }
        let progress = Progress::new(on_progress, inputs.len());
        let outcomes = inputs
            .iter()
            .map(|input| {
                let r = run_one(&ffmpeg, input, &op, trim, output_dir.as_deref(), &progress);
                progress.tick(input);
                r.unwrap_or_else(|e| FileOutcome::failed(input, e))
            })
            .collect();
        Ok(BatchSummary::from_outcomes(outcomes, started))
    })
    .await
}

fn run_one(
    ffmpeg: &Path,
    input: &Path,
    op: &MediaOp,
    trim: Option<(f64, f64)>,
    output_dir: Option<&Path>,
    progress: &Progress,
) -> AppResult<FileOutcome> {
    let in_ext = input
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4")
        .to_ascii_lowercase();
    let (suffix, ext): (&str, &str) = match op {
        MediaOp::ExtractAudio {
            format: AudioFormat::Mp3,
        } => ("", "mp3"),
        MediaOp::ExtractAudio {
            format: AudioFormat::Wav,
        } => ("", "wav"),
        MediaOp::CompressVideo { .. } => ("-compressed", "mp4"),
        MediaOp::Trim { .. } => ("-trim", in_ext.as_str()),
    };
    let output = output_path(input, output_dir, suffix, ext);

    let mut args: Vec<String> = vec!["-hide_banner".into(), "-nostdin".into(), "-n".into()];
    if let Some((start, _)) = trim {
        args.extend(["-ss".into(), format!("{start:.3}")]); // input seek: fast
    }
    args.extend(["-i".into(), input.to_string_lossy().into_owned()]);
    match op {
        MediaOp::ExtractAudio {
            format: AudioFormat::Mp3,
        } => args.extend(s(&["-vn", "-c:a", "libmp3lame", "-q:a", "2"])),
        MediaOp::ExtractAudio {
            format: AudioFormat::Wav,
        } => args.extend(s(&["-vn", "-c:a", "pcm_s16le"])),
        MediaOp::CompressVideo { quality } => {
            let crf = match quality {
                VideoQuality::High => "20",
                VideoQuality::Balanced => "23",
                VideoQuality::Small => "28",
            };
            args.extend(s(&[
                "-c:v", "libx264", "-preset", "medium", "-crf", crf, "-pix_fmt", "yuv420p",
            ]));
            args.extend(s(&[
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
            ]));
        }
        MediaOp::Trim { .. } => {
            let (start, end) = trim.expect("validated in run_media");
            // Stream copy: lossless and instant; cuts snap to the nearest keyframe.
            args.extend(["-t".into(), format!("{:.3}", end - start)]);
            args.extend(s(&["-c", "copy", "-avoid_negative_ts", "make_zero"]));
        }
    }
    args.extend(s(&["-progress", "pipe:1", "-nostats"]));
    args.push(output.to_string_lossy().into_owned());

    let mut cmd = Command::new(ffmpeg);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn()?;

    // stderr: learn the duration, keep the tail for error messages.
    let duration = Arc::new(Mutex::new(trim.map(|(s, e)| e - s)));
    let stderr = child.stderr.take().expect("piped");
    let dur = Arc::clone(&duration);
    let stderr_thread = std::thread::spawn(move || {
        let mut tail: Vec<String> = Vec::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut d = dur.lock().unwrap_or_else(|e| e.into_inner());
            if d.is_none() {
                *d = parse_duration_line(&line);
            }
            tail.push(line);
            if tail.len() > 12 {
                tail.remove(0);
            }
        }
        tail.join("\n")
    });

    // stdout: `-progress` key=value lines.
    let stdout = child.stdout.take().expect("piped");
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(us) = line
            .strip_prefix("out_time_us=")
            .and_then(|v| v.trim().parse::<f64>().ok())
            && let Some(total) = *duration.lock().unwrap_or_else(|e| e.into_inner())
            && total > 0.0
        {
            progress.fraction(input, us / 1_000_000.0 / total);
        }
    }

    let status = child.wait()?;
    let tail = stderr_thread.join().unwrap_or_default();
    if !status.success() {
        let _ = std::fs::remove_file(&output); // partial output
        return Err(AppError::invalid(format!(
            "ffmpeg failed ({status}):\n{tail}"
        )));
    }
    Ok(FileOutcome::ok(
        input,
        output.clone(),
        file_size(input),
        file_size(&output),
    ))
}

fn s(items: &[&str]) -> Vec<String> {
    items.iter().map(|x| x.to_string()).collect()
}

/// `SS(.ms)`, `MM:SS(.ms)` or `HH:MM:SS(.ms)` -> seconds.
pub fn parse_timestamp(ts: &str) -> AppResult<f64> {
    let bad = || {
        AppError::invalid(format!(
            "Invalid timestamp \"{ts}\" (use HH:MM:SS, MM:SS or seconds)"
        ))
    };
    let parts: Vec<&str> = ts.trim().split(':').collect();
    if parts.is_empty() || parts.len() > 3 {
        return Err(bad());
    }
    let mut secs = 0.0;
    for (i, p) in parts.iter().enumerate() {
        let last = i == parts.len() - 1;
        let ok = !p.is_empty() && p.chars().all(|c| c.is_ascii_digit() || (last && c == '.'));
        let v: f64 = if ok {
            p.parse().map_err(|_| bad())?
        } else {
            return Err(bad());
        };
        if i > 0 && v >= 60.0 {
            return Err(bad());
        }
        secs = secs * 60.0 + v;
    }
    Ok(secs)
}

/// "  Duration: 00:01:02.34, start: ..." -> 62.34
fn parse_duration_line(line: &str) -> Option<f64> {
    let rest = line.trim_start().strip_prefix("Duration:")?;
    parse_timestamp(rest.split(',').next()?.trim()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps() {
        assert_eq!(parse_timestamp("90").unwrap(), 90.0);
        assert_eq!(parse_timestamp("01:30").unwrap(), 90.0);
        assert_eq!(parse_timestamp("1:00:00.5").unwrap(), 3600.5);
        assert!(parse_timestamp("1:75").is_err());
        assert!(parse_timestamp("-5").is_err());
        assert!(parse_timestamp("1.5:00").is_err());
        assert_eq!(
            parse_duration_line("  Duration: 00:01:02.34, start: 0.000000"),
            Some(62.34)
        );
        assert_eq!(parse_duration_line("  Duration: N/A, start"), None);
    }
}
