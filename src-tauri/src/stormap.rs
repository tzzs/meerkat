//! What is actually taking the space on a volume.
//!
//! The map is the whole volume, not a list of folders that happens to fit: the biggest
//! directories the walk could read, the free space beside them, and one region for every used
//! byte none of them covers. A directory the walker could not open is not 0 bytes and is not
//! free — it comes out of that unknown region, because a map that adds up to "free" when it
//! actually failed to open 400 GB is worse than no map.
//!
//! The part worth testing is [`layout`]: it takes what the walk measured and what the volume
//! itself reports and produces the boxes to draw, so its honesty can be checked without a real
//! disk. The walking below is deliberately boring — `read_dir` over a real tree, never following
//! a reparse point.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::ipc::AppState;
use crate::models::{StorageMap, StorageMapBox};

/// One thing the walker found: a directory with a measured size, or one it could not open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub path: String,
    pub bytes: u64,
    /// The directory could not be opened, so `bytes` is 0 and its real size is unknown. It is
    /// not measured and not a box; its bytes come out of the unknown region.
    pub could_not_read: bool,
}

/// A box to draw: its size and its share of the whole volume, whether it stands for space that
/// could not be read, and whether it is the free region.
#[derive(Clone, Debug, PartialEq)]
pub struct MapBox {
    pub path: String,
    pub bytes: u64,
    pub share: f64,
    pub unknown: bool,
    pub free: bool,
}

/// How many of the biggest entries get their own box; the rest fold into the unknown region, so
/// a busy drive never turns into a wall of slivers.
pub const MAX_BOXES: usize = 40;

/// The smallest directory worth opening into boxes of its own, as one part of the volume used.
/// A directory smaller than this is shown whole rather than broken into children nobody can read.
const MIN_BOX_SHARE: u64 = 400;
/// Below this no directory is opened however small the volume is.
const MIN_BOX_FLOOR: u64 = 16 * 1024 * 1024;
/// A tree deeper than this is treated as unreadable: real nesting never goes this far, and a
/// walk that recurses to the limit of the stack is a crash waiting on one pathological folder.
const MAX_DEPTH: usize = 64;
/// Progress is emitted at most this often while the walk runs, whatever the file count.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// The boxes to draw: the `top` biggest measured entries, then everything the boxes do not
/// cover, then the free space.
///
/// `measured` is the walk's own total — every byte counted exactly once, which is why it is
/// passed in rather than summed from `entries`. The entries are a hierarchy: a directory that
/// was worth opening into boxes holds children whose own boxes are inside it, and a directory
/// that was not carries the rest as its residual. Adding them up counts the same disk more than
/// once, so the leftover has to come from the one number that did not.
pub fn layout(entries: &[Entry], total: u64, used: u64, free: u64, measured: u64, top: usize) -> Vec<MapBox> {
    let mut boxes = Vec::new();
    if total == 0 {
        return boxes;
    }
    let used = used.min(total);
    let measured = measured.min(used);
    let mut drawable: Vec<&Entry> = entries
        .iter()
        .filter(|e| !e.could_not_read && e.bytes > 0)
        .collect();
    drawable.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.path.cmp(&b.path)));

    let top_entries: Vec<&Entry> = drawable.into_iter().take(top).collect();
    let raw_drawn: u64 = top_entries.iter().map(|entry| entry.bytes).sum();
    let mut drawn_bytes: u64 = 0;

    if raw_drawn > measured && raw_drawn > 0 {
        let scale = measured as f64 / raw_drawn as f64;
        let mut remaining = measured;
        for entry in &top_entries {
            let bytes = ((entry.bytes as f64 * scale).round() as u64).min(remaining);
            if bytes == 0 {
                continue;
            }
            remaining = remaining.saturating_sub(bytes);
            drawn_bytes = drawn_bytes.saturating_add(bytes);
            boxes.push(MapBox {
                path: entry.path.clone(),
                bytes,
                share: bytes as f64 / total as f64,
                unknown: false,
                free: false,
            });
        }
    } else {
        for entry in &top_entries {
            drawn_bytes = drawn_bytes.saturating_add(entry.bytes);
            boxes.push(MapBox {
                path: entry.path.clone(),
                bytes: entry.bytes,
                share: entry.bytes as f64 / total as f64,
                unknown: false,
                free: false,
            });
        }
    }

    // Measured space that did not get a box: the directories past `top`, each one too small to be
    // worth a box of its own. They were measured, so they are not the unknown region, and they
    // are not free — dropping them would leave a hole in the map that the shares then do not add
    // up to. They become one box of the rest, so the picture covers the whole volume.
    let rest_bytes = measured.saturating_sub(drawn_bytes);
    if rest_bytes > 0 {
        boxes.push(MapBox {
            // Not a real path: the map draws the label from a path's last component, and this
            // box is everything measured that is not one of the named folders above it.
            path: String::new(),
            bytes: rest_bytes,
            share: rest_bytes as f64 / total as f64,
            unknown: false,
            free: false,
        });
    }

    // Whatever the volume says is in use that the walk could not put a box on: the folders it
    // was refused, the depth it refused to descend, and the rounding in the volume's own figure.
    // `used` is the ceiling, so a walk that counted more than the volume reports (a file that
    // grew while it ran) leaves the region empty instead of negative.
    let unknown_bytes = used.saturating_sub(measured);
    if unknown_bytes > 0 {
        boxes.push(MapBox {
            path: String::new(),
            bytes: unknown_bytes,
            share: unknown_bytes as f64 / total as f64,
            unknown: true,
            free: false,
        });
    }
    let free_bytes = free.min(total.saturating_sub(used));
    if free_bytes > 0 {
        boxes.push(MapBox {
            path: String::new(),
            bytes: free_bytes,
            share: free_bytes as f64 / total as f64,
            unknown: false,
            free: true,
        });
    }
    boxes
}

/// What one walk of a volume produced.
pub struct Walk {
    pub entries: Vec<Entry>,
    /// Directories that could not be opened; their sizes are part of the unknown region.
    pub unreadable: u64,
    /// Files whose length was counted.
    pub files: u64,
    /// Every byte the walk actually counted, each one exactly once.
    ///
    /// This is the sum over the files as they were walked, and it is deliberately not the sum
    /// over `entries`: the boxes are a hierarchy, so a child's bytes also sit inside the
    /// residual of the parent that holds it, and adding them counts the same disk twice. On a
    /// real 215 GB volume the boxes add to 203 GB while the walk counted 170 GB, which is what
    /// the difference between "measured" and "could not be read" is read against.
    pub bytes: u64,
    /// A newer scan (or a cancel) took over and this one stopped early.
    pub cancelled: bool,
}

/// The scan currently in charge. Starting one, or cancelling, bumps it; a walker that sees its
/// own generation gone knows a newer scan owns the answer and stops.
static SCAN: AtomicU64 = AtomicU64::new(0);

struct Ctx {
    unreadable: u64,
    files: u64,
    bytes: u64,
    /// Files already counted, by the identity Windows gives them regardless of their name.
    ///
    /// A hard link is one file with several names: each name reports the same length, and a walk
    /// that counted by path counted that data once per link. A cargo target directory is full of
    /// them, and on a real volume it made the map measure 90 GB of an 87 GB disk. Only files big
    /// enough to matter are asked for their identity, because the question costs a file open and
    /// the links worth catching are the large ones.
    seen: HashSet<(u64, u64)>,

    generation: u64,
    cancelled: bool,
    last_emit: Instant,
    app: AppHandle,
    volume_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    volume_id: String,
    files: u64,
    bytes: u64,
    unreadable: u64,
}

impl Ctx {
    fn emit_progress(&mut self) {
        if self.last_emit.elapsed() < PROGRESS_EVERY {
            return;
        }
        self.last_emit = Instant::now();
        let progress = Progress {
            volume_id: self.volume_id.clone(),
            files: self.files,
            bytes: self.bytes,
            unreadable: self.unreadable,
        };
        let _ = self.app.emit("storage-map-progress", &progress);
    }
}

const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;
const IO_REPARSE_TAG_APPEXECLINK: u32 = 0x8000_001B;

const FILE_ATTRIBUTE_SPARSE_FILE: u32 = 0x0000_0200;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
const FILE_ATTRIBUTE_COMPRESSED: u32 = 0x0000_0800;
const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;

/// Only true link/mount reparse points (symlinks, junctions, AppExecLinks) redirect into
/// another location and risk double-counting or loops. Cloud Files placeholders (OneDrive
/// `IO_REPARSE_TAG_CLOUD*`) are real directories/files on this volume and must still be walked.
fn is_link_reparse_tag(tag: u32) -> bool {
    matches!(tag, IO_REPARSE_TAG_SYMLINK | IO_REPARSE_TAG_MOUNT_POINT | IO_REPARSE_TAG_APPEXECLINK)
}

/// Reads a reparse point's tag (`WIN32_FIND_DATAW.dwReserved0`) via `FindFirstFileW`.
fn reparse_tag(path: &Path) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, WIN32_FIND_DATAW};

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut data = WIN32_FIND_DATAW::default();
    let handle = unsafe { FindFirstFileW(windows::core::PCWSTR(wide.as_ptr()), &mut data) }.ok()?;
    let _ = unsafe { FindClose(handle) };
    Some(data.dwReserved0)
}

/// Whether `path` is a symlink, junction, mount point or AppExecLink that should not be followed.
fn is_link_reparse_point(path: &Path, meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return false;
    }
    match reparse_tag(path) {
        Some(tag) => is_link_reparse_tag(tag),
        // Could not inspect the tag: conservatively skip to avoid symlink loops.
        None => true,
    }
}

/// Actual on-disk bytes for sparse, compressed, or cloud-placeholder files (`GetCompressedFileSizeW`),
/// falling back to logical length for regular files or if the query fails.
fn file_disk_size(path: &Path, meta: &std::fs::Metadata) -> u64 {
    use std::os::windows::fs::MetadataExt;
    const ALLOCATED_SIZE_ATTRS: u32 = FILE_ATTRIBUTE_SPARSE_FILE
        | FILE_ATTRIBUTE_COMPRESSED
        | FILE_ATTRIBUTE_OFFLINE
        | FILE_ATTRIBUTE_RECALL_ON_OPEN
        | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
        | FILE_ATTRIBUTE_REPARSE_POINT;
    if meta.file_attributes() & ALLOCATED_SIZE_ATTRS == 0 {
        return meta.len();
    }
    compressed_file_size(path).unwrap_or_else(|| meta.len())
}

fn compressed_file_size(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Foundation::{GetLastError, NO_ERROR};
    use windows::Win32::Storage::FileSystem::{GetCompressedFileSizeW, INVALID_FILE_SIZE};

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut high = 0u32;
    let low = unsafe { GetCompressedFileSizeW(windows::core::PCWSTR(wide.as_ptr()), Some(&mut high)) };
    if low == INVALID_FILE_SIZE && unsafe { GetLastError() } != NO_ERROR {
        return None;
    }
    Some((u64::from(high) << 32) | u64::from(low))
}

/// Files at least this large are asked for their identity, so a hard link is counted once. Below
/// it the open costs more than the duplicate it would find, and a few small links cannot move a
/// volume's total by anything a person would notice.
const LINK_CHECK_BYTES: u64 = 1024 * 1024;

/// The identity Windows keeps for a file however many names point at it: the volume's serial
/// number and the file's index. Two hard links to one file share both, which is the only way to
/// tell them from two files that happen to be the same size.
fn file_identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, GetFileInformationByHandle, OPEN_EXISTING, BY_HANDLE_FILE_INFORMATION,
    };

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let handle = unsafe {
        CreateFileW(
            windows::core::PCWSTR(wide.as_ptr()),
            FILE_READ_ATTRIBUTES.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
    }
    .ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let read = unsafe { GetFileInformationByHandle(handle, &mut info) };
    let _ = unsafe { CloseHandle(handle) };
    read.ok()?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Some((u64::from(info.dwVolumeSerialNumber), index))
}

/// The total size of `dir`, and how to draw it: a box for each child directory big enough to be
/// worth its own box (its children in turn), plus one box for `dir`'s own residual — its files,
/// its reparse points and its too-small directories. The two together partition `dir` exactly, so
/// nothing is counted twice and nothing is left out.
fn walk_dir(dir: &Path, min_bytes: u64, depth: usize, ctx: &mut Ctx) -> (u64, Vec<Entry>) {
    if ctx.cancelled || SCAN.load(Ordering::SeqCst) != ctx.generation {
        ctx.cancelled = true;
        return (0, Vec::new());
    }

    let read = match std::fs::read_dir(dir) {
        Ok(read) => read,
        Err(_) => {
            ctx.unreadable += 1;
            return (
                0,
                vec![Entry { path: dir.display().to_string(), bytes: 0, could_not_read: true }],
            );
        }
    };

    let mut total: u64 = 0;
    let mut boxes: Vec<Entry> = Vec::new();
    let mut residual: u64 = 0;

    for child in read {
        let child = match child {
            Ok(child) => child,
            Err(_) => {
                ctx.unreadable += 1;
                continue;
            }
        };
        let path = child.path();
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(_) => {
                ctx.unreadable += 1;
                continue;
            }
        };
        if is_link_reparse_point(&path, &meta) {
            // A link's bytes belong to whatever it points at, which is counted where it lives.
            // Counting them here as well is what made the total exceed the volume.
            continue;
        }
        if meta.is_dir() {
            if depth + 1 > MAX_DEPTH {
                ctx.unreadable += 1;
                continue;
            }
            let (size, child_boxes) = walk_dir(&path, min_bytes, depth + 1, ctx);
            if ctx.cancelled {
                return (0, Vec::new());
            }
            total += size;
            if size >= min_bytes {
                boxes.extend(child_boxes);
            } else {
                residual += size;
            }
        } else {
            let len = file_disk_size(&path, &meta);
            // A hard link's bytes are already counted under the name the walk reached first.
            // Asking costs one file open, so only files big enough to matter are asked.
            if len >= LINK_CHECK_BYTES {
                match file_identity(&path) {
                    Some(identity) if !ctx.seen.insert(identity) => continue,
                    Some(_) => {}
                    // Without an identity the file is counted by its path: a figure that may
                    // over-count is still better than one that silently drops a file.
                    None => {}
                }
            }
            total += len;
            residual += len;
            ctx.files += 1;
            ctx.bytes = ctx.bytes.saturating_add(len);
        }
        ctx.emit_progress();
    }

    if residual > 0 {
        boxes.push(Entry { path: dir.display().to_string(), bytes: residual, could_not_read: false });
    }
    (total, boxes)
}

/// Walks `mount` and returns the boxes worth drawing, plus how many directories it could not open
/// and how many files it counted. `min_bytes` is the smallest directory worth opening into boxes.
pub fn walk_volume(
    mount: &str,
    min_bytes: u64,
    generation: u64,
    app: &AppHandle,
    volume_id: &str,
) -> Walk {
    let mut ctx = Ctx {
        unreadable: 0,
        files: 0,
        bytes: 0,
        seen: HashSet::new(),
        generation,
        cancelled: false,
        last_emit: Instant::now(),
        app: app.clone(),
        volume_id: volume_id.to_string(),
    };
    let (_, entries) = walk_dir(&PathBuf::from(mount), min_bytes, 0, &mut ctx);
    Walk {
        entries,
        unreadable: ctx.unreadable,
        files: ctx.files,
        bytes: ctx.bytes,
        cancelled: ctx.cancelled,
    }
}

/// The last component of a box's path, which is what the map shows; the volume root itself has no
/// component, so it keeps its own name.
fn box_name(box_: &MapBox) -> String {
    Path::new(&box_.path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| box_.path.clone())
}

/// Maps one volume. The walk runs off the main thread (`spawn_blocking`) and can take minutes on
/// a full drive; a new scan, or a cancel, abandons the walk in flight. Nothing is walked until
/// this is called.
#[tauri::command]
pub async fn storage_map_scan(app: AppHandle, volume_id: String) -> Result<StorageMap, String> {
    let state = app.state::<AppState>();
    let (mount, total, used, free) = {
        let latest = state.latest.read().unwrap_or_else(|p| p.into_inner());
        let Some(snapshot) = latest.as_ref() else {
            return Err("no-reading".to_string());
        };
        let Some(volume) = snapshot.disk.volumes.iter().find(|v| v.id == volume_id) else {
            return Err("no-such-volume".to_string());
        };
        (
            volume.mount_point.clone(),
            volume.total_bytes,
            volume.used_bytes,
            volume.free_bytes,
        )
    };
    if total == 0 || mount.is_empty() {
        return Err("empty-volume".to_string());
    }

    let generation = SCAN.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
    let min_bytes = (used / MIN_BOX_SHARE).max(MIN_BOX_FLOOR);

    let walk_volume_id = volume_id.clone();
    let walk = tauri::async_runtime::spawn_blocking(move || {
        walk_volume(&mount, min_bytes, generation, &app, &walk_volume_id)
    })
    .await
    .map_err(|error| format!("walk did not finish: {error}"))?;

    // A volume with hard links — a cargo target directory is full of them — reports the same
    // bytes under every name, so a walk that counts by path can measure more than the disk holds.
    // The volume's own figure is the authority here: it is what Explorer and the Disk tab already
    // show, and a map that drew 84.6 GB of a 83.6 GB volume would be wrong in a way the picture
    // makes obvious. Clamping means the unknown region is empty rather than negative, which is
    // what `layout` already does with a total at or above `used`.
    let measured = walk.bytes.min(used);
    let boxes: Vec<StorageMapBox> = layout(&walk.entries, total, used, free, measured, MAX_BOXES)
        .into_iter()
        .map(|box_| StorageMapBox {
            name: box_name(&box_),
            path: box_.path,
            bytes: box_.bytes,
            share: box_.share,
            unknown: box_.unknown,
            free: box_.free,
        })
        .collect();
    let measured_bytes = measured;

    Ok(StorageMap {
        volume_id,
        total_bytes: total,
        used_bytes: used,
        free_bytes: free,
        measured_bytes,
        unreadable: walk.unreadable,
        scanned_files: walk.files,
        cancelled: walk.cancelled,
        boxes,
    })
}

/// Abandons the scan in flight, whatever window started it.
#[tauri::command]
pub fn storage_map_cancel() {
    SCAN.fetch_add(1, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, bytes: u64) -> Entry {
        Entry { path: path.to_string(), bytes, could_not_read: false }
    }

    fn shares(boxes: &[MapBox]) -> f64 {
        boxes.iter().map(|b| b.share).sum()
    }

    #[test]
    fn the_shares_add_to_one() {
        let entries = vec![entry("a", 300), entry("b", 200), entry("c", 100)];
        let boxes = layout(&entries, 1000, 600, 400, 600, 40);
        assert!((shares(&boxes) - 1.0).abs() < 1e-9, "shares sum to {}", shares(&boxes));
    }

    #[test]
    fn an_unknown_amount_is_not_counted_as_free() {
        // One readable directory, the rest of used space unreadable: the unknown region holds
        // what was not measured, and the free region stays exactly the free space.
        let entries = vec![entry("a", 400)];
        // The walk counted 400 of the 600 in use; the other 200 is what it could not open.
        let boxes = layout(&entries, 1000, 600, 400, 400, 40);
        let free = boxes.iter().find(|b| b.free).expect("a free box");
        assert_eq!(free.bytes, 400);
        let unknown = boxes.iter().find(|b| b.unknown).expect("an unknown box");
        assert_eq!(unknown.bytes, 200);
    }

    #[test]
    fn a_drive_with_nothing_readable_is_one_unknown_box_not_an_empty_map() {
        let entries = vec![
            Entry { path: "x".into(), bytes: 0, could_not_read: true },
            Entry { path: "y".into(), bytes: 0, could_not_read: true },
        ];
        let boxes = layout(&entries, 500, 500, 0, 0, 40);
        assert_eq!(boxes.len(), 1, "one box, the unknown remainder, rather than nothing");
        assert!(boxes[0].unknown);
        assert_eq!(boxes[0].bytes, 500);
    }

    #[test]
    fn a_zero_size_entry_never_becomes_a_zero_share_box() {
        let entries = vec![entry("empty", 0), entry("real", 250)];
        let boxes = layout(&entries, 1000, 500, 500, 250, 40);
        assert!(boxes.iter().all(|b| b.bytes > 0 && b.share > 0.0));
        assert!(!boxes.iter().any(|b| b.path == "empty"));
    }

    #[test]
    fn ties_order_stably_by_path() {
        let entries = vec![entry("b", 100), entry("a", 100), entry("c", 100)];
        let boxes = layout(&entries, 1000, 300, 700, 300, 40);
        let names: Vec<&str> = boxes.iter().filter(|b| !b.unknown && !b.free).map(|b| b.path.as_str()).collect();
        assert_eq!(names, vec!["a", "b", "c"]);
    }

    // A volume full of hard links reports the same bytes under several names, so a walk that
    // counts by path can measure more than the disk holds. The volume's own figure is clipped
    // against at the call site; what must hold here is that a total at the volume's ceiling does
    // not produce a negative or double-counted remainder.
    #[test]
    fn a_total_at_the_volume_ceiling_leaves_no_unknown_region() {
        let entries = vec![entry("a", 400), entry("b", 200)];
        let boxes = layout(&entries, 600, 600, 0, 600, 40);
        assert!(boxes.iter().all(|b| !b.unknown), "nothing was left unmeasured");
        let total: u64 = boxes.iter().map(|b| b.bytes).sum();
        assert_eq!(total, 600, "the boxes account for exactly the volume");
    }

    #[test]
    fn the_top_n_fold_the_rest_into_the_unknown_region() {
        let entries: Vec<Entry> = (0..50).map(|i| entry(&format!("d{i:02}"), 10)).collect();
        // The walk counted all 500 of the used space, so nothing here is unmeasured: the 470
        // that did not get a box of its own is measured disk that was too small to draw, and it
        // becomes the rest of the picture rather than a hole in it.
        let boxes = layout(&entries, 1000, 500, 500, 500, 3);
        let shown = boxes.iter().filter(|b| !b.unknown && !b.free && !b.path.is_empty()).count();
        assert_eq!(shown, 3, "the three biggest are drawn");
        assert!(boxes.iter().all(|b| !b.unknown), "nothing was unmeasured");
        assert!((shares(&boxes) - 1.0).abs() < 1e-9, "the shares still add to the whole volume");
    }

    #[test]
    fn only_link_reparse_tags_are_skipped_and_onedrive_cloud_tags_are_walked() {
        assert!(is_link_reparse_tag(IO_REPARSE_TAG_SYMLINK));
        assert!(is_link_reparse_tag(IO_REPARSE_TAG_MOUNT_POINT));
        assert!(is_link_reparse_tag(IO_REPARSE_TAG_APPEXECLINK));
        // OneDrive Cloud Files reparse tags (IO_REPARSE_TAG_CLOUD through CLOUD_F).
        assert!(!is_link_reparse_tag(0x9000_001A));
        assert!(!is_link_reparse_tag(0x9000_101A));
        assert!(!is_link_reparse_tag(0x9000_301A));
        assert!(!is_link_reparse_tag(0x9000_F01A));
        // Deduplication / WOF compressed file reparse tags are not links either.
        assert!(!is_link_reparse_tag(0x8000_0017));
    }

    #[test]
    fn drawable_boxes_clamp_when_walk_exceeds_volume_used() {
        // Walk counted 1200 across two entries, while the volume reports only 800 used and 200 free.
        let entries = vec![entry("a", 750), entry("b", 450)];
        let boxes = layout(&entries, 1000, 800, 200, 1200, 40);
        let total_share = shares(&boxes);
        assert!(total_share <= 1.0 + 1e-9, "shares must never exceed 1.0 (got {total_share})");
        assert!((total_share - 1.0).abs() < 1e-9, "shares should still account for the volume (got {total_share})");
        let drawn_used: u64 = boxes.iter().filter(|b| !b.free).map(|b| b.bytes).sum();
        assert_eq!(drawn_used, 800);
    }
}
