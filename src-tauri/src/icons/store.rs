//! The memory memo answers repeat asks; the disk store survives restarts and holds only real
//! extractions. A failure is never written to disk.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use super::key::IconKey;
use super::{IconPng, IconStatus};

/// The cap bounds distinct executables in memory, not bytes.
const CACHE_CAP: usize = 256;
/// Maximum number of cached PNG files kept on disk under `<data_dir>/app-icons`.
const DISK_CACHE_CAP: usize = 512;
/// How often `write()` triggers a periodic disk prune.
const PRUNE_EVERY_WRITES: u64 = 64;
const BY_NAME_FILE: &str = "app-icons-index.json";

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

pub(super) fn exe_leaf_name(path: &str) -> Option<String> {
    let trimmed = path.trim();
    let leaf = trimmed.rsplit(['\\', '/']).next()?.to_lowercase();
    (leaf.len() > 4 && leaf.ends_with(".exe")).then_some(leaf)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ByNameEntry {
    file: String,
    edge: u16,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StoredByName {
    WithEdge(ByNameEntry),
    Legacy(String),
}

/// The PNG cache under `<data_dir>/app-icons`. A root that cannot be created disables disk
/// reuse only.
pub(super) struct PngStore {
    root: Option<PathBuf>,
    index_path: Option<PathBuf>,
    writes: AtomicU64,
    by_name: Mutex<HashMap<String, ByNameEntry>>,
    save_lock: Mutex<()>,
}

impl PngStore {
    pub(super) fn open(data_dir: &Path) -> Self {
        let root = data_dir.join("app-icons");
        let index_path = data_dir.join(BY_NAME_FILE);
        let usable = std::fs::create_dir_all(&root).is_ok();
        let (by_name, dirty) = if usable {
            let _ = prune_disk_cache(&root, DISK_CACHE_CAP);
            load_by_name(&root, &index_path)
        } else {
            (HashMap::new(), false)
        };
        if usable && dirty {
            save_by_name(&index_path, &by_name);
        }
        Self {
            root: usable.then_some(root),
            index_path: usable.then_some(index_path),
            writes: AtomicU64::new(0),
            by_name: Mutex::new(by_name),
            save_lock: Mutex::new(()),
        }
    }

    fn path(&self, key: &IconKey) -> Option<PathBuf> {
        self.root.as_ref().map(|root| root.join(key.file_name()))
    }

    fn persist_by_name(&self) {
        let Some(index_path) = self.index_path.as_ref() else {
            return;
        };
        let _save_guard = self.save_lock.lock().unwrap_or_else(|p| p.into_inner());
        let snapshot = self.by_name.lock().unwrap_or_else(|p| p.into_inner()).clone();
        save_by_name(index_path, &snapshot);
    }

    fn remove_stale_by_name(&self, lower: &str, expected_file: &str) {
        let removed = {
            let mut map = self.by_name.lock().unwrap_or_else(|p| p.into_inner());
            if map.get(lower).is_some_and(|entry| entry.file == expected_file) {
                map.remove(lower);
                true
            } else {
                false
            }
        };
        if removed {
            self.persist_by_name();
        }
    }

    /// Returns the cached pixel edge for `exe_name` in the persisted index, if any.
    pub(super) fn by_name_edge(&self, exe_name: &str) -> Option<u16> {
        let lower = exe_name.trim().to_lowercase();
        let map = self.by_name.lock().unwrap_or_else(|p| p.into_inner());
        map.get(&lower).map(|entry| entry.edge)
    }

    /// A file without the PNG signature is removed and treated as a miss.
    pub(super) fn read(&self, key: &IconKey) -> Option<IconPng> {
        let path = self.path(key)?;
        let bytes = std::fs::read(&path).ok()?;
        if !bytes.starts_with(&PNG_SIGNATURE) {
            let _ = std::fs::remove_file(&path);
            return None;
        }
        Some(IconPng::from_vec(bytes))
    }

    /// Reads a previously cached PNG by lowercase executable leaf name (e.g. `chrome.exe`).
    pub(super) fn read_by_name(&self, exe_name: &str) -> Option<IconPng> {
        let root = self.root.as_ref()?;
        let lower = exe_name.trim().to_lowercase();
        let file_name = {
            let map = self.by_name.lock().unwrap_or_else(|p| p.into_inner());
            map.get(&lower).map(|entry| entry.file.clone())?
        };
        let path = root.join(&file_name);
        let bytes = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                self.remove_stale_by_name(&lower, &file_name);
                return None;
            }
            Err(_) => return None,
        };
        if !bytes.starts_with(&PNG_SIGNATURE) {
            let _ = std::fs::remove_file(&path);
            self.remove_stale_by_name(&lower, &file_name);
            return None;
        }
        Some(IconPng::from_vec(bytes))
    }

    /// Temp file plus rename, so a reader never sees half a PNG. A failed write never changes
    /// an `Ok`.
    pub(super) fn write(&self, key: &IconKey, png: &IconPng) {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let Some(root) = self.root.as_ref() else {
            return;
        };
        let file_name = key.file_name();
        let path = root.join(&file_name);
        let temp = path.with_file_name(format!(
            ".{}-{}.png.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        if std::fs::write(&temp, png.bytes()).is_err() {
            let _ = std::fs::remove_file(&temp);
            return;
        }
        if std::fs::rename(&temp, &path).is_err() {
            let _ = std::fs::remove_file(&temp);
            return;
        }
        if let Some(leaf) = exe_leaf_name(&key.exe) {
            let new_edge = key.edge.get();
            let changed = {
                let mut map = self.by_name.lock().unwrap_or_else(|p| p.into_inner());
                let should_update = match map.get(&leaf) {
                    None => true,
                    Some(existing) => {
                        new_edge > existing.edge
                            || (new_edge == existing.edge && existing.file != file_name)
                            || !root.join(&existing.file).is_file()
                    }
                };
                if should_update {
                    map.insert(
                        leaf,
                        ByNameEntry {
                            file: file_name,
                            edge: new_edge,
                        },
                    );
                    if map.len() > DISK_CACHE_CAP {
                        map.retain(|_, entry| root.join(&entry.file).is_file());
                    }
                    true
                } else {
                    false
                }
            };
            if changed {
                self.persist_by_name();
            }
        }
        let count = self.writes.fetch_add(1, Ordering::Relaxed) + 1;
        if count % PRUNE_EVERY_WRITES == 0 {
            self.prune_disk_cache_with_cap(DISK_CACHE_CAP);
        }
    }

    fn prune_disk_cache_with_cap(&self, cap: usize) {
        let Some(root) = self.root.as_ref() else {
            return;
        };
        let evicted = prune_disk_cache(root, cap);
        if !evicted.is_empty() {
            let evicted_set: HashSet<String> = evicted.into_iter().collect();
            let pruned = {
                let mut map = self.by_name.lock().unwrap_or_else(|p| p.into_inner());
                let before = map.len();
                map.retain(|_, entry| {
                    !evicted_set.contains(&entry.file) && root.join(&entry.file).is_file()
                });
                map.len() != before
            };
            if pruned {
                self.persist_by_name();
            }
        }
    }
}

fn png_edge_on_disk(path: &Path) -> u16 {
    use std::io::Read;
    let Ok(mut file) = std::fs::File::open(path) else {
        return 0;
    };
    let mut header = [0u8; 24];
    if file.read_exact(&mut header).is_err() {
        return 0;
    }
    if !header.starts_with(&PNG_SIGNATURE) || &header[12..16] != b"IHDR" {
        return 0;
    }
    let w = u32::from_be_bytes([header[16], header[17], header[18], header[19]]);
    let h = u32::from_be_bytes([header[20], header[21], header[22], header[23]]);
    w.max(h).min(u16::MAX as u32) as u16
}

fn load_by_name(root: &Path, index_path: &Path) -> (HashMap<String, ByNameEntry>, bool) {
    let Ok(text) = std::fs::read_to_string(index_path) else {
        return (HashMap::new(), false);
    };
    let parsed = serde_json::from_str::<HashMap<String, StoredByName>>(&text).unwrap_or_default();
    let raw_len = parsed.len();
    let mut out = HashMap::new();
    let mut dirty = false;
    for (k, stored) in parsed {
        let entry = match stored {
            StoredByName::WithEdge(entry) => entry,
            StoredByName::Legacy(file) => {
                let edge = if !file.contains(['/', '\\']) && file.ends_with(".png") {
                    png_edge_on_disk(&root.join(&file))
                } else {
                    0
                };
                dirty = true;
                ByNameEntry { file, edge }
            }
        };
        if k.ends_with(".exe")
            && !entry.file.contains(['/', '\\'])
            && entry.file.ends_with(".png")
            && root.join(&entry.file).is_file()
        {
            out.insert(k, entry);
        } else {
            dirty = true;
        }
    }
    if out.len() != raw_len {
        dirty = true;
    }
    (out, dirty)
}

fn save_by_name(target: &Path, map: &HashMap<String, ByNameEntry>) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let Ok(bytes) = serde_json::to_vec(map) else {
        return;
    };
    let temp = target.with_file_name(format!(
        ".{}-{}-{BY_NAME_FILE}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    if std::fs::write(&temp, bytes).is_ok() {
        if std::fs::rename(&temp, target).is_err() {
            let _ = std::fs::remove_file(&temp);
        }
    } else {
        let _ = std::fs::remove_file(&temp);
    }
}

/// Removes the oldest `.png` files by modification time whenever the cache exceeds `cap`.
/// Returns the filenames (not full paths) that were deleted.
fn prune_disk_cache(root: &Path, cap: usize) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("png") {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            Some((modified, path))
        })
        .collect();
    if files.len() <= cap {
        return Vec::new();
    }
    files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let excess = files.len() - cap;
    let mut evicted = Vec::with_capacity(excess);
    for (_, path) in files.into_iter().take(excess) {
        if std::fs::remove_file(&path).is_ok() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                evicted.push(name.to_string());
            }
        }
    }
    evicted
}

struct MemoEntry {
    last_used: u64,
    status: IconStatus,
    window_offered: bool,
}

/// Failures remember whether a window was offered: a no-window failure is not proof for an ask
/// that offers one.
pub(super) struct Memo {
    entries: HashMap<IconKey, MemoEntry>,
    clock: u64,
}

impl Memo {
    pub(super) fn new() -> Self {
        Self {
            entries: HashMap::new(),
            clock: 0,
        }
    }

    pub(super) fn get(&mut self, key: &IconKey, window_offered: bool) -> Option<IconStatus> {
        self.clock += 1;
        let clock = self.clock;
        let entry = self.entries.get_mut(key)?;
        let reusable = matches!(entry.status, IconStatus::Ok(_))
            || !window_offered
            || entry.window_offered;
        if !reusable {
            return None;
        }
        entry.last_used = clock;
        Some(entry.status.clone())
    }

    #[cfg(test)]
    pub(super) fn get_by_name(&self, exe_name: &str) -> Option<IconPng> {
        self.get_by_name_with_edge(exe_name).map(|(_, png)| png)
    }

    pub(super) fn get_by_name_with_edge(&self, exe_name: &str) -> Option<(u16, IconPng)> {
        let lower = exe_name.trim().to_lowercase();
        let mut best: Option<(u16, IconPng)> = None;
        for (key, entry) in &self.entries {
            if let IconStatus::Ok(png) = &entry.status {
                if exe_leaf_name(&key.exe).as_deref() == Some(lower.as_str()) {
                    let edge = key.edge.get();
                    if best.as_ref().is_none_or(|(best_edge, _)| edge > *best_edge) {
                        best = Some((edge, png.clone()));
                    }
                }
            }
        }
        best
    }

    pub(super) fn remember(&mut self, key: &IconKey, status: &IconStatus, window_offered: bool) {
        self.clock += 1;
        let last_used = self.clock;
        let (existing_window, existing_ok) = self
            .entries
            .get(key)
            .map_or((false, false), |entry| {
                (entry.window_offered, matches!(entry.status, IconStatus::Ok(_)))
            });
        // A failure never replaces a known icon, and a no-window answer does not replace a
        // window-informed one.
        let new_ok = matches!(status, IconStatus::Ok(_));
        let keep_existing = !new_ok && (existing_ok || (existing_window && !window_offered));
        let window_offered = window_offered || existing_window;
        if keep_existing {
            if let Some(entry) = self.entries.get_mut(key) {
                entry.last_used = last_used;
            }
            return;
        }
        if self.entries.len() >= CACHE_CAP && !self.entries.contains_key(key) {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(oldest, _)| oldest.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(
            key.clone(),
            MemoEntry {
                last_used,
                status: status.clone(),
                window_offered,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::icons::key::{FileStamp, IconEdge};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "meerkat-icon-store-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn key() -> IconKey {
        IconKey {
            exe: "c:\\apps\\example.exe".into(),
            file: FileStamp {
                modified_ns: 42,
                len: 7,
            },
            package: None,
            edge: IconEdge::from_requested(24),
        }
    }

    fn tiny_png() -> IconPng {
        let image = image::RgbaImage::from_pixel(1, 1, image::Rgba([10, 20, 30, 255]));
        let mut cursor = std::io::Cursor::new(Vec::new());
        image.write_to(&mut cursor, image::ImageFormat::Png).unwrap();
        IconPng::from_vec(cursor.into_inner())
    }

    #[test]
    fn a_stored_png_is_read_back_by_a_fresh_store() {
        let dir = scratch("roundtrip");
        let key = key();
        let png = tiny_png();
        PngStore::open(&dir).write(&key, &png);

        let read = PngStore::open(&dir).read(&key).expect("the PNG is on disk");
        assert_eq!(read.bytes(), png.bytes());

        let files: Vec<_> = std::fs::read_dir(dir.join("app-icons"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(files.len(), 1, "one final file and no temp file");
    }

    #[test]
    fn a_corrupt_file_is_a_miss_and_is_removed() {
        let dir = scratch("corrupt");
        let key = key();
        let cache = dir.join("app-icons");
        std::fs::create_dir_all(&cache).unwrap();
        let file = cache.join(key.file_name());
        std::fs::write(&file, b"not a png at all").unwrap();

        assert_eq!(PngStore::open(&dir).read(&key), None);
        assert!(!file.exists(), "the unrecognised file is gone");
    }

    #[test]
    fn a_failure_without_a_window_is_not_reused_when_a_window_is_offered() {
        let key = key();
        let mut memo = Memo::new();
        memo.remember(&key, &IconStatus::NoIconResource, false);

        assert_eq!(memo.get(&key, false), Some(IconStatus::NoIconResource));
        assert_eq!(memo.get(&key, true), None, "the window rung never ran");

        memo.remember(&key, &IconStatus::NoIconResource, true);
        assert_eq!(memo.get(&key, true), Some(IconStatus::NoIconResource));
    }

    #[test]
    fn a_late_no_window_failure_does_not_replace_a_window_informed_answer() {
        let key = key();
        let mut memo = Memo::new();
        memo.remember(&key, &IconStatus::NoIconResource, true);
        memo.remember(&key, &IconStatus::PermissionDenied, false);
        assert_eq!(memo.get(&key, true), Some(IconStatus::NoIconResource));
    }

    #[test]
    fn a_failure_never_replaces_an_icon_already_extracted() {
        let key = key();
        let mut memo = Memo::new();
        memo.remember(&key, &IconStatus::Ok(tiny_png()), false);
        memo.remember(&key, &IconStatus::Unsupported, false);
        assert!(matches!(memo.get(&key, true), Some(IconStatus::Ok(_))));
    }

    #[test]
    fn an_ok_entry_is_reused_whether_or_not_a_window_is_offered() {
        let key = key();
        let mut memo = Memo::new();
        memo.remember(&key, &IconStatus::Ok(tiny_png()), false);
        assert!(matches!(memo.get(&key, true), Some(IconStatus::Ok(_))));
    }

    #[test]
    fn disk_cache_pruning_keeps_the_newest_files_up_to_cap() {
        let dir = scratch("prune");
        let cache = dir.join("app-icons");
        std::fs::create_dir_all(&cache).unwrap();
        let base = std::time::SystemTime::now() - std::time::Duration::from_secs(100);
        for i in 0..6u64 {
            let path = cache.join(format!("{i:016x}.png"));
            std::fs::write(&path, tiny_png().bytes()).unwrap();
            let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(base + std::time::Duration::from_secs(i * 10)).unwrap();
        }
        prune_disk_cache(&cache, 3);
        let mut remaining: Vec<String> = std::fs::read_dir(&cache)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        remaining.sort();
        assert_eq!(
            remaining,
            vec![
                "0000000000000003.png",
                "0000000000000004.png",
                "0000000000000005.png",
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn png_with_size(edge: u32) -> IconPng {
        let image = image::RgbaImage::from_pixel(edge, edge, image::Rgba([10, 20, 30, 255]));
        let mut cursor = std::io::Cursor::new(Vec::new());
        image.write_to(&mut cursor, image::ImageFormat::Png).unwrap();
        IconPng::from_vec(cursor.into_inner())
    }

    #[test]
    fn small_edge_extraction_does_not_overwrite_larger_by_name_entry() {
        let dir = scratch("edge-preserve");
        let large_key = IconKey {
            exe: "c:\\apps\\browser.exe".into(),
            file: FileStamp { modified_ns: 1, len: 10 },
            package: None,
            edge: IconEdge::from_requested(48),
        };
        let small_key = IconKey {
            exe: "c:\\apps\\browser.exe".into(),
            file: FileStamp { modified_ns: 1, len: 10 },
            package: None,
            edge: IconEdge::from_requested(16),
        };
        let large_png = png_with_size(48);
        let small_png = png_with_size(16);

        let store = PngStore::open(&dir);
        store.write(&large_key, &large_png);
        store.write(&small_key, &small_png);

        assert_eq!(store.by_name_edge("browser.exe"), Some(48));
        assert_eq!(
            store.read_by_name("BROWSER.EXE").map(|p| p.bytes().to_vec()),
            Some(large_png.bytes().to_vec()),
            "16px monitor icon must not clobber 48px Screen Time icon"
        );

        // Fresh store reopening from disk preserves the 48px icon.
        let reopened = PngStore::open(&dir);
        assert_eq!(reopened.by_name_edge("browser.exe"), Some(48));
        assert_eq!(
            reopened.read_by_name("browser.exe").map(|p| p.bytes().to_vec()),
            Some(large_png.bytes().to_vec())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn larger_edge_extraction_upgrades_smaller_by_name_entry() {
        let dir = scratch("edge-upgrade");
        let small_key = IconKey {
            exe: "c:\\apps\\editor.exe".into(),
            file: FileStamp { modified_ns: 1, len: 10 },
            package: None,
            edge: IconEdge::from_requested(16),
        };
        let large_key = IconKey {
            exe: "c:\\apps\\editor.exe".into(),
            file: FileStamp { modified_ns: 1, len: 10 },
            package: None,
            edge: IconEdge::from_requested(32),
        };
        let small_png = png_with_size(16);
        let large_png = png_with_size(32);

        let store = PngStore::open(&dir);
        store.write(&small_key, &small_png);
        assert_eq!(store.by_name_edge("editor.exe"), Some(16));
        store.write(&large_key, &large_png);
        assert_eq!(store.by_name_edge("editor.exe"), Some(32));
        assert_eq!(
            store.read_by_name("editor.exe").map(|p| p.bytes().to_vec()),
            Some(large_png.bytes().to_vec())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_by_name_reads_legacy_plain_string_entries_and_filters_missing_files() {
        let dir = scratch("legacy-index");
        let cache = dir.join("app-icons");
        std::fs::create_dir_all(&cache).unwrap();
        let real_png = png_with_size(32);
        std::fs::write(cache.join("abcd000000000001.png"), real_png.bytes()).unwrap();
        let index_path = dir.join(BY_NAME_FILE);
        std::fs::write(
            &index_path,
            r#"{"app.exe":"abcd000000000001.png","gone.exe":"missing.png","bad":"notexe.png","escape.exe":"../evil.png"}"#,
        )
        .unwrap();

        let store = PngStore::open(&dir);
        assert_eq!(store.by_name_edge("app.exe"), Some(32));
        assert_eq!(
            store.read_by_name("app.exe").map(|p| p.bytes().to_vec()),
            Some(real_png.bytes().to_vec())
        );
        assert_eq!(store.read_by_name("gone.exe"), None);
        assert_eq!(store.read_by_name("bad"), None);
        assert_eq!(store.read_by_name("escape.exe"), None);

        // Smaller 16px extraction should not clobber the legacy 32px PNG.
        let small_key = IconKey {
            exe: "c:\\apps\\app.exe".into(),
            file: FileStamp { modified_ns: 9, len: 9 },
            package: None,
            edge: IconEdge::from_requested(16),
        };
        store.write(&small_key, &png_with_size(16));
        assert_eq!(
            store.read_by_name("app.exe").map(|p| p.bytes().to_vec()),
            Some(real_png.bytes().to_vec())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_by_name_prunes_corrupt_png_and_stale_index_entry() {
        let dir = scratch("corrupt-by-name");
        let key = IconKey {
            exe: "c:\\apps\\corrupt.exe".into(),
            file: FileStamp { modified_ns: 1, len: 2 },
            package: None,
            edge: IconEdge::from_requested(32),
        };
        let store = PngStore::open(&dir);
        store.write(&key, &png_with_size(32));
        let cached_file = dir.join("app-icons").join(key.file_name());
        std::fs::write(&cached_file, b"corrupt").unwrap();

        assert_eq!(store.read_by_name("corrupt.exe"), None);
        assert!(!cached_file.exists());
        assert_eq!(store.by_name_edge("corrupt.exe"), None);

        let reopened = PngStore::open(&dir);
        assert_eq!(reopened.by_name_edge("corrupt.exe"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn memo_get_by_name_picks_highest_edge() {
        let mut memo = Memo::new();
        let small_key = IconKey {
            exe: "c:\\apps\\sample.exe".into(),
            file: FileStamp { modified_ns: 1, len: 2 },
            package: None,
            edge: IconEdge::from_requested(16),
        };
        let large_key = IconKey {
            exe: "c:\\apps\\sample.exe".into(),
            file: FileStamp { modified_ns: 1, len: 2 },
            package: None,
            edge: IconEdge::from_requested(48),
        };
        let small_png = png_with_size(16);
        let large_png = png_with_size(48);

        memo.remember(&small_key, &IconStatus::Ok(small_png), false);
        memo.remember(&large_key, &IconStatus::Ok(large_png.clone()), false);
        assert_eq!(
            memo.get_by_name("SAMPLE.EXE").map(|p| p.bytes().to_vec()),
            Some(large_png.bytes().to_vec())
        );
    }

    #[test]
    fn prune_disk_cache_with_cap_evicts_stale_by_name_entries() {
        let dir = scratch("prune-by-name");
        let store = PngStore::open(&dir);
        let base = std::time::SystemTime::now() - std::time::Duration::from_secs(120);
        let png = png_with_size(32);

        for (i, name) in ["old1.exe", "old2.exe", "new3.exe"].iter().enumerate() {
            let k = IconKey {
                exe: format!("c:\\apps\\{name}"),
                file: FileStamp { modified_ns: i as u64 + 1, len: 10 },
                package: None,
                edge: IconEdge::from_requested(32),
            };
            store.write(&k, &png);
            let p = dir.join("app-icons").join(k.file_name());
            let f = std::fs::OpenOptions::new().write(true).open(&p).unwrap();
            f.set_modified(base + std::time::Duration::from_secs((i as u64) * 20)).unwrap();
        }

        store.prune_disk_cache_with_cap(1);
        assert_eq!(store.by_name_edge("old1.exe"), None);
        assert_eq!(store.by_name_edge("old2.exe"), None);
        assert_eq!(store.by_name_edge("new3.exe"), Some(32));

        let index_text = std::fs::read_to_string(dir.join(BY_NAME_FILE)).unwrap();
        assert!(!index_text.contains("old1.exe"));
        assert!(!index_text.contains("old2.exe"));
        assert!(index_text.contains("new3.exe"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
