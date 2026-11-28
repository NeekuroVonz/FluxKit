//! Smart Drop classification, batch renamer, blake3 duplicate finder.

use super::{Progress, require_absolute};
use crate::models::{
    AppError, AppResult, CaseMode, ClassifiedFile, FileKind, NumberPosition, ProgressPayload,
    RenameRules, blocking,
};
use rayon::prelude::*;
use regex::RegexBuilder;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
use tauri::State;
use tauri::ipc::Channel;
use walkdir::WalkDir;

// ---------- Smart Drop ----------

/// Expands dropped files/folders (recursively) and tags each file with its kind.
#[tauri::command]
pub async fn classify_paths(paths: Vec<PathBuf>) -> AppResult<Vec<ClassifiedFile>> {
    require_absolute(&paths)?;
    blocking(move || {
        Ok(walk_files(&paths)
            .into_iter()
            .map(|(path, size)| ClassifiedFile {
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                kind: FileKind::of(&path),
                path,
                size,
            })
            .collect())
    })
    .await
}

/// Regular files under `roots` with their sizes. Symlinks are not followed.
fn walk_files(roots: &[PathBuf]) -> Vec<(PathBuf, u64)> {
    let mut seen = HashSet::new();
    roots
        .iter()
        .flat_map(|root| WalkDir::new(root).into_iter().filter_map(Result::ok))
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| Some((e.path().to_path_buf(), e.metadata().ok()?.len())))
        .filter(|(p, _)| seen.insert(p.clone())) // overlapping roots
        .collect()
}

// ---------- Batch renamer ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePreview {
    pub path: PathBuf,
    pub original: String,
    pub renamed: String,
    pub changed: bool,
    /// Set when the new name is empty/invalid or collides with another file.
    pub conflict: Option<String>,
}

#[tauri::command]
pub async fn preview_rename(
    paths: Vec<PathBuf>,
    rules: RenameRules,
) -> AppResult<Vec<RenamePreview>> {
    require_absolute(&paths)?;
    blocking(move || plan_rename(&paths, &rules)).await
}

/// Recomputes the plan (never trusts a stale preview), refuses on any conflict,
/// then renames in two phases so swaps like a->b, b->a work. Rolls back on failure.
#[tauri::command]
pub async fn apply_rename(
    paths: Vec<PathBuf>,
    rules: RenameRules,
) -> AppResult<Vec<RenamePreview>> {
    require_absolute(&paths)?;
    blocking(move || {
        let plan = plan_rename(&paths, &rules)?;
        if let Some(c) = plan.iter().find(|p| p.conflict.is_some()) {
            return Err(AppError::invalid(format!(
                "{}: {}",
                c.original,
                c.conflict.as_deref().unwrap_or_default()
            )));
        }
        let moves: Vec<(PathBuf, PathBuf)> = plan
            .iter()
            .filter(|p| p.changed)
            .map(|p| (p.path.clone(), p.path.with_file_name(&p.renamed)))
            .collect();
        execute_moves(&moves)?;
        Ok(plan)
    })
    .await
}

fn execute_moves(moves: &[(PathBuf, PathBuf)]) -> AppResult<()> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tag = format!(".fluxkit-{}-{nanos}", std::process::id());
    let temps: Vec<PathBuf> = moves
        .iter()
        .enumerate()
        .map(|(i, (from, _))| from.with_file_name(format!("{tag}-{i}.tmp")))
        .collect();

    // Phase 1: originals -> temps.
    for (i, (from, _)) in moves.iter().enumerate() {
        if let Err(e) = std::fs::rename(from, &temps[i]) {
            for j in (0..i).rev() {
                let _ = std::fs::rename(&temps[j], &moves[j].0);
            }
            return Err(e.into());
        }
    }
    // Phase 2: temps -> finals.
    for (i, (_, to)) in moves.iter().enumerate() {
        let r = if to.exists() {
            Err(std::io::Error::new(
                std::io::ErrorKind::AlreadyExists,
                format!("{} already exists", to.display()),
            ))
        } else {
            std::fs::rename(&temps[i], to)
        };
        if let Err(e) = r {
            for j in (0..i).rev() {
                let _ = std::fs::rename(&moves[j].1, &temps[j]);
            }
            for j in 0..moves.len() {
                let _ = std::fs::rename(&temps[j], &moves[j].0);
            }
            return Err(e.into());
        }
    }
    Ok(())
}

/// Bounds that keep a rule set from building huge names (e.g. an imported preset with padding 10^9).
pub fn check_rules(rules: &RenameRules) -> AppResult<()> {
    let too_long = |s: &str| s.chars().count() > 255;
    if [&rules.find, &rules.replace, &rules.prefix, &rules.suffix]
        .iter()
        .any(|s| too_long(s))
    {
        return Err(AppError::invalid(
            "Rename text fields must be 255 characters or fewer",
        ));
    }
    if let Some(n) = &rules.numbering
        && (!(1..=10).contains(&n.padding)
            || !(1..=1000).contains(&n.step)
            || n.start > 999_999
            || too_long(&n.separator))
    {
        return Err(AppError::invalid(
            "Numbering needs padding 1-10, step 1-1000 and a start of 999999 or less",
        ));
    }
    Ok(())
}

pub fn plan_rename(paths: &[PathBuf], rules: &RenameRules) -> AppResult<Vec<RenamePreview>> {
    check_rules(rules)?;
    let finder = if rules.find.is_empty() {
        None
    } else {
        let pattern = if rules.use_regex {
            rules.find.clone()
        } else {
            regex::escape(&rules.find)
        };
        Some(
            RegexBuilder::new(&pattern)
                .case_insensitive(!rules.case_sensitive)
                .build()?,
        )
    };
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let expand = |s: &str| s.replace("{date}", &date);
    let (prefix, suffix) = (expand(&rules.prefix), expand(&rules.suffix));

    let mut previews: Vec<RenamePreview> = paths
        .iter()
        .enumerate()
        .map(|(i, path)| {
            let original = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let (stem, ext) = split_name(&original);
            let mut stem = match &finder {
                // `replace` uses `$1` / `${name}` for capture groups only in regex mode.
                Some(re) if rules.use_regex => {
                    re.replace_all(stem, rules.replace.as_str()).into_owned()
                }
                Some(re) => re
                    .replace_all(stem, regex::NoExpand(&rules.replace))
                    .into_owned(),
                None => stem.to_string(),
            };
            stem = apply_case(&stem, rules.case);
            stem = format!("{prefix}{stem}{suffix}");
            if let Some(n) = &rules.numbering {
                let num = n.start as u64 + i as u64 * n.step as u64;
                let num = format!("{num:0width$}", width = n.padding);
                stem = match n.position {
                    NumberPosition::Prefix => format!("{num}{}{stem}", n.separator),
                    NumberPosition::Suffix => format!("{stem}{}{num}", n.separator),
                };
            }
            let renamed = format!("{stem}{ext}");
            RenamePreview {
                path: path.clone(),
                changed: renamed != original,
                original,
                renamed,
                conflict: None,
            }
        })
        .collect();

    // Conflicts: invalid names, duplicate targets, or targets that exist and aren't being renamed away.
    let sources: HashSet<PathBuf> = paths.iter().map(|p| normalize(p)).collect();
    let mut targets: HashMap<PathBuf, usize> = HashMap::new();
    for p in &previews {
        *targets
            .entry(normalize(&p.path.with_file_name(&p.renamed)))
            .or_default() += 1;
    }
    for p in &mut previews {
        let target = p.path.with_file_name(&p.renamed);
        p.conflict = if let Some(err) = invalid_name(&p.renamed) {
            Some(err)
        } else if targets[&normalize(&target)] > 1 {
            Some("Another file would get the same name".into())
        } else if p.changed && target.exists() && !sources.contains(&normalize(&target)) {
            Some("A file with this name already exists".into())
        } else {
            None
        };
    }
    Ok(previews)
}

/// Windows paths are case-insensitive: compare lowercase.
fn normalize(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().to_lowercase())
}

/// ("photo.final", ".jpg"); dotfiles keep their whole name as the stem.
fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    }
}

fn apply_case(s: &str, case: CaseMode) -> String {
    match case {
        CaseMode::Keep => s.to_string(),
        CaseMode::Lower => s.to_lowercase(),
        CaseMode::Upper => s.to_uppercase(),
        CaseMode::Title => {
            let mut out = String::with_capacity(s.len());
            let mut start = true;
            for c in s.chars() {
                if c.is_alphanumeric() {
                    if start {
                        out.extend(c.to_uppercase())
                    } else {
                        out.extend(c.to_lowercase())
                    }
                    start = false;
                } else {
                    out.push(c);
                    start = true;
                }
            }
            out
        }
    }
}

fn invalid_name(name: &str) -> Option<String> {
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let base = split_name(name).0.to_uppercase();
    if name.trim().is_empty() {
        Some("Name is empty".into())
    } else if name
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c < ' ')
    {
        Some("Name contains a character Windows does not allow".into())
    } else if name.ends_with('.') || name.ends_with(' ') {
        Some("Name cannot end with a dot or space".into())
    } else if RESERVED.contains(&base.as_str()) {
        Some("Name is reserved by Windows".into())
    } else if name.len() > 255 {
        Some("Name is too long".into())
    } else {
        None
    }
}

// ---------- Duplicate finder ----------

/// Groups from the last scan. Deletion is only allowed for paths in these groups,
/// and never for every copy in a group.
#[derive(Default)]
pub struct DuplicateState(pub Mutex<Vec<Vec<PathBuf>>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub hash: String,
    pub size: u64,
    pub files: Vec<PathBuf>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateReport {
    pub groups: Vec<DuplicateGroup>,
    pub files_scanned: usize,
    /// Bytes freed if all but one copy of each group were removed.
    pub reclaimable_bytes: u64,
    pub elapsed_ms: u128,
}

const PARTIAL_BYTES: usize = 16 * 1024;

#[tauri::command]
pub async fn scan_duplicates(
    roots: Vec<PathBuf>,
    min_size: Option<u64>,
    state: State<'_, DuplicateState>,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<DuplicateReport> {
    require_absolute(&roots)?;
    let report =
        blocking(move || find_duplicates(&roots, min_size.unwrap_or(1), Some(on_progress))).await?;
    *state.0.lock().unwrap_or_else(|e| e.into_inner()) =
        report.groups.iter().map(|g| g.files.clone()).collect();
    Ok(report)
}

pub fn find_duplicates(
    roots: &[PathBuf],
    min_size: u64,
    on_progress: Option<Channel<ProgressPayload>>,
) -> AppResult<DuplicateReport> {
    let started = Instant::now();
    let files = walk_files(roots);
    let files_scanned = files.len();

    // 1) Same size.
    let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    for (p, size) in files.into_iter().filter(|(_, s)| *s >= min_size.max(1)) {
        by_size.entry(size).or_default().push(p);
    }
    let candidates: Vec<(u64, PathBuf)> = by_size
        .into_iter()
        .filter(|(_, v)| v.len() > 1)
        .flat_map(|(s, v)| v.into_iter().map(move |p| (s, p)))
        .collect();

    // 2) Same first 16 KiB (cheap). For files <= 16 KiB this already is the full-content hash.
    let stage1 = on_progress
        .clone()
        .map(|c| Progress::new(c, candidates.len()));
    let partial = group_by(candidates, |(size, path)| {
        let h = hash_file(path, Some(PARTIAL_BYTES))
            .ok()
            .map(|h| (*size, h));
        if let Some(p) = &stage1 {
            p.tick(path);
        }
        h
    });

    // 3) Full blake3, only for large files still ambiguous after stage 2.
    let (done, ambiguous): (Vec<_>, Vec<_>) = partial
        .into_iter()
        .filter(|(_, g)| g.len() > 1)
        .partition(|((size, _), _)| *size as usize <= PARTIAL_BYTES);
    let ambiguous: Vec<(u64, PathBuf)> = ambiguous.into_iter().flat_map(|(_, g)| g).collect();
    let stage2 = on_progress.map(|c| Progress::new(c, ambiguous.len()));
    let full = group_by(ambiguous, |(size, path)| {
        let h = hash_file(path, None).ok().map(|h| (*size, h));
        if let Some(p) = &stage2 {
            p.tick(path);
        }
        h
    });

    let mut groups: Vec<DuplicateGroup> = done
        .into_iter()
        .chain(full)
        .filter(|(_, g)| g.len() > 1)
        .map(|((size, hash), g)| {
            let mut files: Vec<PathBuf> = g.into_iter().map(|(_, p)| p).collect();
            files.sort();
            DuplicateGroup {
                hash: hash.to_hex().to_string(),
                size,
                files,
            }
        })
        .collect();
    groups.sort_by_key(|g| std::cmp::Reverse(g.size * g.files.len() as u64));
    let reclaimable_bytes = groups
        .iter()
        .map(|g| g.size * (g.files.len() as u64 - 1))
        .sum();
    Ok(DuplicateReport {
        groups,
        files_scanned,
        reclaimable_bytes,
        elapsed_ms: started.elapsed().as_millis(),
    })
}

/// Parallel keying; items whose key fails (unreadable file) are dropped.
fn group_by<K, F>(items: Vec<(u64, PathBuf)>, key: F) -> Vec<(K, Vec<(u64, PathBuf)>)>
where
    K: std::hash::Hash + Eq + Send,
    F: Fn(&(u64, PathBuf)) -> Option<K> + Sync,
{
    let keyed: Vec<(K, (u64, PathBuf))> = items
        .into_par_iter()
        .filter_map(|it| Some((key(&it)?, it)))
        .collect();
    let mut map: HashMap<K, Vec<(u64, PathBuf)>> = HashMap::new();
    for (k, it) in keyed {
        map.entry(k).or_default().push(it);
    }
    map.into_iter().collect()
}

fn hash_file(path: &Path, limit: Option<usize>) -> std::io::Result<blake3::Hash> {
    let file = std::fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    match limit {
        Some(n) => {
            let mut buf = Vec::with_capacity(n);
            file.take(n as u64).read_to_end(&mut buf)?;
            hasher.update(&buf);
        }
        None => {
            hasher.update_reader(file)?;
        }
    }
    Ok(hasher.finalize())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub deleted: usize,
    pub bytes_freed: u64,
}

/// Moves the chosen duplicates to the Recycle Bin (recoverable).
#[tauri::command]
pub async fn delete_duplicates(
    paths: Vec<PathBuf>,
    state: State<'_, DuplicateState>,
) -> AppResult<DeleteResult> {
    require_absolute(&paths)?;
    let chosen: HashSet<PathBuf> = paths.iter().cloned().collect();
    {
        let groups = state.0.lock().unwrap_or_else(|e| e.into_inner());
        let known: HashSet<&PathBuf> = groups.iter().flatten().collect();
        if let Some(p) = chosen.iter().find(|p| !known.contains(p)) {
            return Err(AppError::invalid(format!(
                "{} is not part of the last duplicate scan",
                p.display()
            )));
        }
        if groups.iter().any(|g| g.iter().all(|p| chosen.contains(p))) {
            return Err(AppError::invalid(
                "Keep at least one copy of every duplicate group",
            ));
        }
    }
    let result = blocking(move || {
        let bytes_freed = paths.iter().map(|p| super::file_size(p)).sum();
        trash::delete_all(&paths)
            .map_err(|e| AppError::invalid(format!("Could not move to Recycle Bin: {e}")))?;
        Ok(DeleteResult {
            deleted: paths.len(),
            bytes_freed,
        })
    })
    .await?;
    // Deleted paths can't be "deleted" again; drop them from the allow-list.
    for g in state.0.lock().unwrap_or_else(|e| e.into_inner()).iter_mut() {
        g.retain(|p| !chosen.contains(p));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Numbering;

    fn rules() -> RenameRules {
        RenameRules {
            find: String::new(),
            replace: String::new(),
            use_regex: false,
            case_sensitive: false,
            case: CaseMode::Keep,
            prefix: String::new(),
            suffix: String::new(),
            numbering: None,
        }
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("fluxkit-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rename_rules_compose() {
        let mut r = rules();
        r.find = r"IMG_(\d+)".into();
        r.replace = "photo-$1".into();
        r.use_regex = true;
        r.case = CaseMode::Upper;
        r.numbering = Some(Numbering {
            start: 1,
            step: 1,
            padding: 3,
            separator: "_".into(),
            position: NumberPosition::Prefix,
        });
        let paths = vec![
            PathBuf::from("/x/IMG_42.jpg"),
            PathBuf::from("/x/IMG_7.jpg"),
        ];
        let plan = plan_rename(&paths, &r).unwrap();
        assert_eq!(plan[0].renamed, "001_PHOTO-42.jpg");
        assert_eq!(plan[1].renamed, "002_PHOTO-7.jpg");
    }

    #[test]
    fn rejects_oversized_numbering() {
        let mut r = rules();
        r.numbering = Some(Numbering {
            start: 1,
            step: 1,
            padding: 1_000_000_000,
            separator: "_".into(),
            position: NumberPosition::Prefix,
        });
        assert!(plan_rename(&[PathBuf::from("/tmp/a.jpg")], &r).is_err());
    }

    #[test]
    fn literal_replace_does_not_expand_dollars() {
        let mut r = rules();
        r.find = "a".into();
        r.replace = "$1".into();
        let plan = plan_rename(&[PathBuf::from("/x/a.txt")], &r).unwrap();
        assert_eq!(plan[0].renamed, "$1.txt");
    }

    #[test]
    fn detects_duplicate_targets_and_bad_names() {
        let mut r = rules();
        r.find = r"\d".into();
        r.use_regex = true;
        let plan = plan_rename(
            &[PathBuf::from("/x/a1.txt"), PathBuf::from("/x/a2.txt")],
            &r,
        )
        .unwrap();
        assert!(plan.iter().all(|p| p.conflict.is_some()));
        assert!(invalid_name("con.txt").is_some());
        assert!(invalid_name("a?b").is_some());
        assert!(invalid_name("ok.txt").is_none());
    }

    #[test]
    fn swap_rename_works_on_disk() {
        let d = tmp("swap");
        std::fs::write(d.join("a.txt"), "A").unwrap();
        std::fs::write(d.join("b.txt"), "B").unwrap();
        execute_moves(&[
            (d.join("a.txt"), d.join("b.txt")),
            (d.join("b.txt"), d.join("a.txt")),
        ])
        .unwrap();
        assert_eq!(std::fs::read_to_string(d.join("a.txt")).unwrap(), "B");
        assert_eq!(std::fs::read_to_string(d.join("b.txt")).unwrap(), "A");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn finds_duplicates_including_large_files_with_same_prefix() {
        let d = tmp("dups");
        let big = vec![7u8; PARTIAL_BYTES * 3];
        let mut big_diff = big.clone();
        *big_diff.last_mut().unwrap() = 8; // same size + same first 16 KiB, different content
        std::fs::write(d.join("1.bin"), &big).unwrap();
        std::fs::write(d.join("2.bin"), &big).unwrap();
        std::fs::write(d.join("3.bin"), &big_diff).unwrap();
        std::fs::write(d.join("s1.txt"), "same").unwrap();
        std::fs::write(d.join("s2.txt"), "same").unwrap();
        std::fs::write(d.join("u.txt"), "uniq").unwrap();
        let rep = find_duplicates(std::slice::from_ref(&d), 1, None).unwrap();
        let mut sets: Vec<Vec<String>> = rep
            .groups
            .iter()
            .map(|g| {
                g.files
                    .iter()
                    .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
                    .collect()
            })
            .collect();
        sets.sort();
        assert_eq!(sets, vec![vec!["1.bin", "2.bin"], vec!["s1.txt", "s2.txt"]]);
        assert_eq!(rep.reclaimable_bytes, (PARTIAL_BYTES * 3 + 4) as u64);
        std::fs::remove_dir_all(d).unwrap();
    }
}
