//! The identity of one icon request. A key owns its invalidation stamp, so an entry built from
//! a stale file cannot be looked up by a newer request; it simply hashes differently.

use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, HANDLE};
use windows::Win32::Storage::Packaging::Appx::{GetApplicationUserModelId, GetPackageFullName};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::core::PWSTR;

use super::IconStatus;

/// Bump when the key serialization changes. Old PNGs are then orphaned instead of misread.
const DIGEST_VERSION: u8 = 1;

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

const MIN_EDGE: i32 = 8;
const MAX_EDGE: i32 = 256;
const DEFAULT_EDGE: i32 = 32;

pub struct IconAsk {
    pub(super) exe: PathBuf,
    pub(super) pid: Option<u32>,
    pub(super) hwnd: Option<isize>,
    pub(super) edge: IconEdge,
}

impl IconAsk {
    /// Zero is not a valid process or window id, so it becomes `None` here rather than reaching
    /// Win32. A missing or negative size asks for 32; anything else is clamped to 8..=256.
    pub fn new(exe: PathBuf, pid: Option<u32>, hwnd: Option<isize>, edge: i32) -> Self {
        Self {
            exe,
            pid: pid.filter(|pid| *pid != 0),
            hwnd: hwnd.filter(|hwnd| *hwnd != 0),
            edge: IconEdge::from_requested(edge),
        }
    }
}

/// The requested edge, clamped to what the renderers can produce.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct IconEdge(u16);

impl IconEdge {
    pub(super) fn from_requested(edge: i32) -> Self {
        if edge <= 0 {
            Self(DEFAULT_EDGE as u16)
        } else {
            Self(edge.clamp(MIN_EDGE, MAX_EDGE) as u16)
        }
    }

    pub(super) fn get(self) -> u16 {
        self.0
    }
}

/// The file's invalidation pair. `(0, 0)` is used only when a package stamp carries the
/// invalidation instead.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub(super) struct FileStamp {
    pub modified_ns: u64,
    pub len: u64,
}

/// What a packaged app adds on top of its executable. Two Store apps can share one executable,
/// and a package update keeps the path while changing the full name, which contains the version.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct PackageStamp {
    pub aumid: String,
    pub full_name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct IconKey {
    pub exe: String,
    pub file: FileStamp,
    pub package: Option<PackageStamp>,
    pub edge: IconEdge,
}

impl IconKey {
    /// Sixteen lowercase hex digits keep every name a fixed width.
    pub(super) fn file_name(&self) -> String {
        format!("{:016x}.png", self.digest())
    }

    /// FNV-1a 64 over a version byte and length-prefixed fields, so a field cannot bleed into
    /// the next.
    fn digest(&self) -> u64 {
        let mut hash = FNV_OFFSET;
        hash_bytes(&mut hash, &[DIGEST_VERSION]);
        field(&mut hash, self.exe.as_bytes());
        field(&mut hash, &self.file.modified_ns.to_le_bytes());
        field(&mut hash, &self.file.len.to_le_bytes());
        field(&mut hash, &self.edge.0.to_le_bytes());
        match &self.package {
            Some(package) => {
                field(&mut hash, &[1]);
                field(&mut hash, package.aumid.as_bytes());
                field(&mut hash, package.full_name.as_bytes());
            }
            None => field(&mut hash, &[0]),
        }
        hash
    }
}

fn hash_bytes(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn field(hash: &mut u64, bytes: &[u8]) {
    hash_bytes(hash, &(bytes.len() as u64).to_le_bytes());
    hash_bytes(hash, bytes);
}

/// The process probe runs first so a packaged app survives the WindowsApps ACL: its executable
/// can be unreadable while its shell icon is available.
pub(super) fn seal(ask: &IconAsk) -> Result<IconKey, IconStatus> {
    if ask.exe.as_os_str().is_empty() {
        return Err(IconStatus::Unsupported);
    }
    let package = ask.pid.and_then(probe_package);
    let (exe, file) = match std::fs::metadata(&ask.exe) {
        Ok(metadata) => {
            if !metadata.is_file() && package.is_none() {
                return Err(IconStatus::Unsupported);
            }
            if package.is_none() && !has_icon_extension(&ask.exe) {
                return Err(IconStatus::Unsupported);
            }
            match std::fs::canonicalize(&ask.exe) {
                Ok(path) => (lowercase(&path), stamp(&metadata)),
                // The package version, not the unreadable file, is this app's clock.
                Err(_) if package.is_some() => (lowercase(&ask.exe), stamp(&metadata)),
                Err(error) => return Err(io_status(&error)),
            }
        }
        Err(_) if package.is_some() => (lowercase(&ask.exe), FileStamp::default()),
        Err(error) => return Err(io_status(&error)),
    };
    Ok(IconKey {
        exe,
        file,
        package,
        edge: ask.edge,
    })
}

fn stamp(metadata: &std::fs::Metadata) -> FileStamp {
    let modified_ns = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_nanos().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0);
    FileStamp {
        modified_ns,
        len: metadata.len(),
    }
}

/// Windows path comparison is case-insensitive, so one executable must not produce two entries.
fn lowercase(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

fn io_status(error: &std::io::Error) -> IconStatus {
    match error.kind() {
        std::io::ErrorKind::NotFound => IconStatus::PathMissing,
        std::io::ErrorKind::PermissionDenied => IconStatus::PermissionDenied,
        _ => IconStatus::Unsupported,
    }
}

/// The extensions that can carry an icon resource. The shell invents a generic glyph for a
/// document or a directory, which would look like a real result.
const ICON_EXTENSIONS: [&str; 6] = ["exe", "dll", "com", "scr", "cpl", "drv"];

fn has_icon_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            let lower = extension.to_ascii_lowercase();
            ICON_EXTENSIONS.contains(&lower.as_str())
        })
}

/// Both facts are required: an AUMID addresses the shell entry, and the package full name
/// carries the version that invalidates it.
fn probe_package(pid: u32) -> Option<PackageStamp> {
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let _process = ProcessHandle(process);
    let aumid = read_package_string(|length, buffer| unsafe {
        GetApplicationUserModelId(process, length, buffer)
    })?;
    let full_name = read_package_string(|length, buffer| unsafe {
        GetPackageFullName(process, length, buffer)
    })?;
    Some(PackageStamp { aumid, full_name })
}

/// The two-step Win32 string read. An unpackaged process answers APPMODEL_ERROR_NO_APPLICATION
/// or APPMODEL_ERROR_NO_PACKAGE, which is a `None`, not an error.
fn read_package_string(
    call: impl Fn(*mut u32, Option<PWSTR>) -> windows::Win32::Foundation::WIN32_ERROR,
) -> Option<String> {
    let mut length = 0u32;
    if call(&mut length, None) != ERROR_INSUFFICIENT_BUFFER || length == 0 {
        return None;
    }
    let mut buffer = vec![0u16; length as usize];
    if call(&mut length, Some(PWSTR(buffer.as_mut_ptr()))) != ERROR_SUCCESS {
        return None;
    }
    let end = buffer
        .iter()
        .position(|character| *character == 0)
        .unwrap_or(buffer.len());
    if end == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..end]))
}

struct ProcessHandle(HANDLE);

impl Drop for ProcessHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "meerkat-icon-key-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ask(path: &Path, edge: i32) -> IconAsk {
        IconAsk::new(path.to_path_buf(), None, None, edge)
    }

    #[test]
    fn a_key_is_stable_and_separates_every_stamp() {
        let dir = scratch("stable");
        let exe = dir.join("app.exe");
        std::fs::write(&exe, b"first").unwrap();

        let first = seal(&ask(&exe, 24)).unwrap();
        assert_eq!(first, seal(&ask(&exe, 24)).unwrap(), "same file, same key");
        assert_eq!(first.file_name(), seal(&ask(&exe, 24)).unwrap().file_name());

        let another_edge = seal(&ask(&exe, 32)).unwrap();
        assert_ne!(first.file_name(), another_edge.file_name(), "the edge is part of the key");

        std::fs::write(&exe, b"second and longer").unwrap();
        let longer = seal(&ask(&exe, 24)).unwrap();
        assert_ne!(first.file_name(), longer.file_name(), "a new length is a new key");

        let file = std::fs::OpenOptions::new().write(true).open(&exe).unwrap();
        file.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(30))
            .unwrap();
        let later = seal(&ask(&exe, 24)).unwrap();
        assert_ne!(longer.file_name(), later.file_name(), "a new mtime is a new key");
    }

    #[test]
    fn the_path_is_canonicalized_and_lowercased() {
        let dir = scratch("case");
        let exe = dir.join("CaseApp.exe");
        std::fs::write(&exe, b"body").unwrap();

        let lower = seal(&ask(&exe, 24)).unwrap();
        let upper_path = PathBuf::from(exe.to_string_lossy().to_uppercase());
        let upper = seal(&ask(&upper_path, 24)).unwrap();
        assert_eq!(lower, upper);
        assert!(lower.exe.ends_with("caseapp.exe"));
    }

    #[test]
    fn package_identity_separates_apps_and_versions_that_share_a_file() {
        let dir = scratch("package");
        let exe = dir.join("shared.exe");
        std::fs::write(&exe, b"body").unwrap();
        let base = seal(&ask(&exe, 24)).unwrap();

        let mut first = base.clone();
        first.package = Some(PackageStamp {
            aumid: "PackageA!App".into(),
            full_name: "PackageA_1.0.0.0_x64__abc".into(),
        });
        let mut second = base.clone();
        second.package = Some(PackageStamp {
            aumid: "PackageB!App".into(),
            full_name: "PackageA_1.0.0.0_x64__abc".into(),
        });
        let mut updated = first.clone();
        updated.package = Some(PackageStamp {
            aumid: "PackageA!App".into(),
            full_name: "PackageA_2.0.0.0_x64__abc".into(),
        });

        let names = [
            first.file_name(),
            second.file_name(),
            updated.file_name(),
            base.file_name(),
        ];
        let mut unique = names.to_vec();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), names.len(), "{names:?}");
    }

    #[test]
    fn an_unreadable_file_stamp_still_tracks_the_package_version() {
        let key = |full_name: &str| IconKey {
            exe: "c:\\program files\\windowsapps\\app.exe".into(),
            file: FileStamp::default(),
            package: Some(PackageStamp {
                aumid: "Package!App".into(),
                full_name: full_name.into(),
            }),
            edge: IconEdge::from_requested(24),
        };
        assert_ne!(
            key("Package_1.0.0.0_x64__abc").file_name(),
            key("Package_2.0.0.0_x64__abc").file_name()
        );
    }

    #[test]
    fn the_digest_is_pinned_so_a_serialization_change_cannot_orphan_the_cache() {
        let key = IconKey {
            exe: "c:\\windows\\system32\\cmd.exe".into(),
            file: FileStamp {
                modified_ns: 1_234_567_890,
                len: 289_792,
            },
            package: Some(PackageStamp {
                aumid: "Package!App".into(),
                full_name: "Package_1.0.0.0_x64__abc".into(),
            }),
            edge: IconEdge::from_requested(24),
        };
        assert_eq!(key.file_name(), "3bf7e746bcd58dd0.png");
    }

    #[test]
    fn io_errors_keep_their_typed_status() {
        use std::io::{Error, ErrorKind};
        assert_eq!(
            io_status(&Error::from(ErrorKind::NotFound)),
            IconStatus::PathMissing
        );
        assert_eq!(
            io_status(&Error::from(ErrorKind::PermissionDenied)),
            IconStatus::PermissionDenied
        );
        assert_eq!(
            io_status(&Error::from(ErrorKind::Other)),
            IconStatus::Unsupported
        );
    }

    #[test]
    fn the_boundary_parse_drops_zero_and_clamps_the_edge() {
        let ask = IconAsk::new(PathBuf::from("x.exe"), Some(0), Some(0), 0);
        assert_eq!(ask.pid, None);
        assert_eq!(ask.hwnd, None);
        assert_eq!(ask.edge.get(), 32);
        assert_eq!(IconAsk::new(PathBuf::from("x"), None, None, 1).edge.get(), 8);
        assert_eq!(IconAsk::new(PathBuf::from("x"), None, None, 48).edge.get(), 48);
        assert_eq!(IconAsk::new(PathBuf::from("x"), None, None, 999).edge.get(), 256);
        assert_eq!(
            IconAsk::new(PathBuf::from("x"), Some(7), Some(9), 24).edge.get(),
            24
        );
    }
}
