//! Every app row shows the program's own icon, extracted from Windows and cached as a PNG.
//!
//! Extraction is blocking and thread-affine (the shell and GDI both load per-thread state), so
//! it runs on two dedicated workers rather than on the sampler or the async runtime.

mod key;
mod plan;
mod sources;
mod store;

use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};

pub use key::IconAsk;

/// Two is enough to keep a list's first paint from serialising behind one slow shell call, and
/// small enough that COM apartments and GDI handles stay bounded.
const WORKER_THREADS: usize = 2;

#[derive(Clone)]
pub struct Icons(Arc<Inner>);

struct Inner {
    store: store::PngStore,
    memo: Mutex<store::Memo>,
    jobs: Sender<Job>,
}

struct Job {
    key: key::IconKey,
    pid: Option<u32>,
    window: Option<isize>,
    reply: Sender<IconStatus>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IconStatus {
    Ok(IconPng),
    PermissionDenied,
    PathMissing,
    NoIconResource,
    Unsupported,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IconPng(Arc<[u8]>);

impl IconPng {
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }

    pub(super) fn from_vec(bytes: Vec<u8>) -> Self {
        Self(bytes.into())
    }
}

impl Icons {
    /// Creates `<data_dir>/app-icons`. A cache directory that cannot be created disables disk
    /// reuse, not extraction.
    pub fn open(data_dir: &Path) -> Self {
        let store = store::PngStore::open(data_dir);
        let (jobs, queue) = mpsc::channel();
        let queue = Arc::new(Mutex::new(queue));
        for index in 0..WORKER_THREADS {
            let queue = Arc::clone(&queue);
            let spawned = std::thread::Builder::new()
                .name(format!("meerkat-icon-{index}"))
                .spawn(move || worker(queue));
            if let Err(error) = spawned {
                crate::diag::warn(format!("icon worker {index} did not start: {error}"));
            }
        }
        Self(Arc::new(Inner {
            store,
            memo: Mutex::new(store::Memo::new()),
            jobs,
        }))
    }

    /// Blocking: call from `spawn_blocking`, never from the sampler.
    pub fn resolve(&self, ask: IconAsk) -> IconStatus {
        let sealed = match key::seal(&ask) {
            Ok(sealed) => sealed,
            Err(status) => return status,
        };
        let window_offered = ask.hwnd.is_some();

        if let Some(status) = lock(&self.0.memo).get(&sealed, window_offered) {
            return status;
        }
        // A warm read happens before the queue, so it never waits for a worker.
        if let Some(png) = self.0.store.read(&sealed) {
            let status = IconStatus::Ok(png);
            self.remember(&sealed, &status, window_offered);
            return status;
        }

        let (reply, answer) = mpsc::channel();
        let job = Job {
            key: sealed.clone(),
            pid: ask.pid,
            window: ask.hwnd,
            reply,
        };
        let status = if self.0.jobs.send(job).is_ok() {
            answer.recv().unwrap_or(IconStatus::Unsupported)
        } else {
            let _com = sources::ComGuard::init();
            sources::extract(&sealed, ask.pid, ask.hwnd)
        };

        if let IconStatus::Ok(png) = &status {
            self.0.store.write(&sealed, png);
        }
        self.remember(&sealed, &status, window_offered);
        status
    }

    fn remember(&self, sealed: &key::IconKey, status: &IconStatus, window_offered: bool) {
        lock(&self.0.memo).remember(sealed, status, window_offered);
    }
}

fn worker(queue: Arc<Mutex<Receiver<Job>>>) {
    // One apartment per worker, for the thread's whole life. The guard balances only the calls
    // that succeeded, and tolerates a thread that was already in another apartment.
    let _com = sources::ComGuard::init();
    loop {
        let job = {
            let queue = lock(&queue);
            queue.recv()
        };
        let Ok(job) = job else {
            return;
        };
        let status = sources::extract(&job.key, job.pid, job.window);
        let _ = job.reply.send(status);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "meerkat-icon-pipeline-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn resolve(icons: &Icons, exe: &Path, pid: Option<u32>, hwnd: Option<isize>, edge: i32) -> IconStatus {
        icons.resolve(IconAsk::new(exe.to_path_buf(), pid, hwnd, edge))
    }

    fn cache_pngs(dir: &Path) -> Vec<PathBuf> {
        let cache = dir.join("app-icons");
        let mut files: Vec<PathBuf> = std::fs::read_dir(cache)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|extension| extension.to_str()) == Some("png"))
            .collect();
        files.sort();
        files
    }

    fn copy_cmd(dir: &Path, name: &str) -> PathBuf {
        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let source = root.join("System32").join("cmd.exe");
        let target = dir.join(name);
        std::fs::copy(&source, &target)
            .unwrap_or_else(|error| panic!("copy {}: {error}", source.display()));
        target
    }

    fn tiny_png() -> Vec<u8> {
        let image = image::RgbaImage::from_pixel(1, 1, image::Rgba([1, 2, 3, 255]));
        let mut cursor = std::io::Cursor::new(Vec::new());
        image.write_to(&mut cursor, image::ImageFormat::Png).unwrap();
        cursor.into_inner()
    }

    const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

    #[test]
    fn an_empty_path_is_unsupported() {
        let dir = scratch("empty");
        let icons = Icons::open(&dir);
        assert_eq!(
            icons.resolve(IconAsk::new(PathBuf::new(), None, None, 24)),
            IconStatus::Unsupported
        );
    }

    #[test]
    fn a_missing_path_is_path_missing() {
        let dir = scratch("missing");
        let icons = Icons::open(&dir);
        assert_eq!(
            resolve(&icons, &dir.join("gone.exe"), None, None, 24),
            IconStatus::PathMissing
        );
    }

    #[test]
    fn a_text_file_is_unsupported_and_writes_no_icon() {
        let dir = scratch("text");
        let note = dir.join("note.txt");
        std::fs::write(&note, b"a document, not a program").unwrap();
        let icons = Icons::open(&dir);
        assert_eq!(resolve(&icons, &note, None, None, 24), IconStatus::Unsupported);
        assert!(cache_pngs(&dir).is_empty());
    }

    #[test]
    fn an_executable_without_resources_is_no_icon_resource_and_writes_no_icon() {
        let dir = scratch("without-resources");
        let exe = dir.join("nothing.exe");
        std::fs::write(&exe, [0u8; 128]).unwrap();
        let icons = Icons::open(&dir);
        assert_eq!(
            resolve(&icons, &exe, None, None, 32),
            IconStatus::NoIconResource
        );
        assert!(cache_pngs(&dir).is_empty(), "a failure is never cached as an icon");
    }

    #[test]
    fn a_real_executable_is_extracted_and_cached() {
        let dir = scratch("real");
        let exe = copy_cmd(&dir, "real-copy.exe");
        let icons = Icons::open(&dir);
        let status = resolve(&icons, &exe, None, None, 32);
        let IconStatus::Ok(png) = status else {
            panic!("expected an icon, got {status:?}");
        };
        assert!(png.bytes().starts_with(&PNG_SIGNATURE));

        let files = cache_pngs(&dir);
        assert_eq!(files.len(), 1, "one PNG on disk");
        assert_eq!(std::fs::read(&files[0]).unwrap(), png.bytes());
    }

    #[test]
    fn a_warm_cache_answers_without_extracting_again() {
        let dir = scratch("warm");
        let exe = copy_cmd(&dir, "warm-copy.exe");
        let first = Icons::open(&dir).resolve(IconAsk::new(exe.clone(), None, None, 32));
        assert!(matches!(first, IconStatus::Ok(_)));

        let cache_file = cache_pngs(&dir).pop().expect("the first extraction cached a PNG");
        let forged = tiny_png();
        std::fs::write(&cache_file, &forged).unwrap();

        // A fresh service has an empty memo; a real extraction would replace the forged bytes.
        let second = resolve(&Icons::open(&dir), &exe, None, None, 32);
        assert_eq!(second, IconStatus::Ok(IconPng::from_vec(forged.clone())));
        assert_eq!(std::fs::read(&cache_file).unwrap(), forged);
    }

    #[test]
    fn a_changed_mtime_writes_a_second_png() {
        let dir = scratch("mtime");
        let exe = copy_cmd(&dir, "bump-copy.exe");
        let icons = Icons::open(&dir);
        assert!(matches!(resolve(&icons, &exe, None, None, 32), IconStatus::Ok(_)));
        assert_eq!(cache_pngs(&dir).len(), 1);

        let file = std::fs::OpenOptions::new().write(true).open(&exe).unwrap();
        file.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60))
            .unwrap();
        drop(file);

        assert!(matches!(resolve(&icons, &exe, None, None, 32), IconStatus::Ok(_)));
        assert_eq!(cache_pngs(&dir).len(), 2, "the old stamp is a different key");
    }

    #[test]
    fn a_corrupt_cache_file_is_deleted_and_the_icon_is_extracted_again() {
        let dir = scratch("corrupt");
        let exe = copy_cmd(&dir, "corrupt-copy.exe");
        assert!(matches!(
            resolve(&Icons::open(&dir), &exe, None, None, 32),
            IconStatus::Ok(_)
        ));
        let cache_file = cache_pngs(&dir).pop().unwrap();
        std::fs::write(&cache_file, b"not a png").unwrap();

        let status = resolve(&Icons::open(&dir), &exe, None, None, 32);
        let IconStatus::Ok(png) = status else {
            panic!("expected the icon to be extracted again, got {status:?}");
        };
        assert!(png.bytes().starts_with(&PNG_SIGNATURE));
        assert_eq!(std::fs::read(&cache_file).unwrap(), png.bytes());
    }

    /// Straight alpha must survive the PNG, or the dark theme draws a gray matte.
    #[test]
    fn alpha_survives_the_disk_round_trip() {
        let dir = scratch("alpha");
        let exe = copy_cmd(&dir, "alpha-copy.exe");
        let status = resolve(&Icons::open(&dir), &exe, None, None, 32);
        let IconStatus::Ok(png) = status else {
            panic!("expected an icon, got {status:?}");
        };
        let decoded = image::load_from_memory_with_format(png.bytes(), image::ImageFormat::Png)
            .expect("the cached bytes decode as a PNG")
            .to_rgba8();
        assert!(
            decoded.pixels().any(|pixel| pixel[3] == 0),
            "at least one cleared pixel kept its alpha through the PNG"
        );
    }
}
