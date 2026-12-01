//! The memory memo answers repeat asks; the disk store survives restarts and holds only real
//! extractions. A failure is never written to disk.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::key::IconKey;
use super::{IconPng, IconStatus};

/// The cap bounds distinct executables, not bytes.
const CACHE_CAP: usize = 256;

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

/// The PNG cache under `<data_dir>/app-icons`. A root that cannot be created disables disk
/// reuse only.
pub(super) struct PngStore {
    root: Option<PathBuf>,
}

impl PngStore {
    pub(super) fn open(data_dir: &Path) -> Self {
        let root = data_dir.join("app-icons");
        let usable = std::fs::create_dir_all(&root).is_ok();
        Self {
            root: usable.then_some(root),
        }
    }

    fn path(&self, key: &IconKey) -> Option<PathBuf> {
        self.root.as_ref().map(|root| root.join(key.file_name()))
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

    /// Temp file plus rename, so a reader never sees half a PNG. A failed write never changes
    /// an `Ok`.
    pub(super) fn write(&self, key: &IconKey, png: &IconPng) {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let Some(path) = self.path(key) else {
            return;
        };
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
        }
    }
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
}
