//! Paths passed on the command line by Explorer's "Open with FluxKit" (shell-ext crate).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

/// Paths from the first launch, held until the UI is ready to ask for them.
#[derive(Default)]
pub struct LaunchPaths(pub Mutex<Vec<PathBuf>>);

/// `args` excludes argv[0]. Accepts absolute paths and `--paths-from <list file>`
/// (used by the shell extension when the selection is too long for one command line).
pub fn paths_from_args(args: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        if arg == "--paths-from" {
            if let Some(list) = it.next() {
                if let Ok(text) = std::fs::read_to_string(list) {
                    out.extend(
                        text.lines()
                            .map(str::trim)
                            .filter(|l| !l.is_empty())
                            .map(PathBuf::from),
                    );
                }
                // Only the shell extension's own temp lists are consumed; never delete a user's file.
                let ours = Path::new(list)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("fluxkit-open-"));
                if ours {
                    let _ = std::fs::remove_file(list);
                }
            }
        } else {
            out.push(PathBuf::from(arg));
        }
    }
    // Same rule as every command: absolute paths only (blocks flags and relative tricks).
    out.retain(|p| p.is_absolute());
    out
}

/// A second `fluxkit.exe` was started (e.g. from Explorer): hand its paths to the running window.
pub fn forward(app: &AppHandle, argv: Vec<String>) {
    let paths = paths_from_args(argv.get(1..).unwrap_or_default());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    if !paths.is_empty() {
        let _ = app.emit("open-paths", paths);
    }
}

#[tauri::command]
pub fn take_launch_paths(state: State<'_, LaunchPaths>) -> Vec<PathBuf> {
    std::mem::take(&mut *state.0.lock().unwrap_or_else(|e| e.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_absolute_paths_and_reads_list_files() {
        let dir = std::env::temp_dir().join(format!("fluxkit-launch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b c.pdf");
        let list = dir.join("fluxkit-open-test.txt");
        let user_list = dir.join("my-list.txt");
        std::fs::write(&user_list, a.display().to_string()).unwrap();
        std::fs::write(
            &list,
            format!("{}\n\n{}\nrelative.txt\n", a.display(), b.display()),
        )
        .unwrap();

        let args = vec![
            "--flag".to_string(),
            a.display().to_string(),
            "relative.png".to_string(),
            "--paths-from".to_string(),
            list.display().to_string(),
        ];
        assert_eq!(paths_from_args(&args), vec![a.clone(), a.clone(), b]);
        assert!(!list.exists(), "list file is consumed");
        let from_user = vec!["--paths-from".to_string(), user_list.display().to_string()];
        assert_eq!(paths_from_args(&from_user), vec![a]);
        assert!(user_list.exists(), "other files are never deleted");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
