//! Closed set of existing machine-wide consumer app approvals. No path, registry
//! name, command or backup from the UI is ever an input to the privileged side.
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    os::windows::io::AsRawHandle,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{Foundation::*, Security::WinTrust::*, System::Registry::*, UI::Shell::*};

#[cfg(feature = "launcher")]
pub mod launcher;
mod peer;
#[cfg(not(feature = "launcher"))]
mod worker;
#[cfg(not(feature = "launcher"))]
pub use worker::run;

const HOST: &str = r"Meerkat\meerkat.exe";
const WORKER: &str = r"Meerkat\meerkat-startup-consent.exe";
const RUN: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
const APPROVED: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const PACKET: usize = 36;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    Denied = 10,
    Changed = 11,
    Cancelled = 12,
    Unknown = 13,
}
type Result<T> = std::result::Result<T, Error>;
fn require(ok: bool) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(Error::Denied)
    }
}

struct Profile {
    name: &'static str,
    relative: &'static str,
    suffix: &'static str,
}
const PROFILES: &[Profile] = &[
    Profile {
        name: "OneDrive",
        relative: r"Microsoft OneDrive\OneDrive.exe",
        suffix: " /background",
    },
    Profile {
        name: "iTunesHelper",
        relative: r"iTunes\iTunesHelper.exe",
        suffix: "",
    },
    Profile {
        name: "Dropbox",
        relative: r"Dropbox\Client\Dropbox.exe",
        suffix: " /systemstartup",
    },
    Profile {
        name: "Adobe Creative Cloud",
        relative: r"Adobe\Adobe Creative Cloud\ACC\Creative Cloud.exe",
        suffix: " --showwindow=0",
    },
    Profile {
        name: "Adobe Acrobat Synchronizer",
        relative: r"Adobe\Acrobat DC\Acrobat\AdobeCollabSync.exe",
        suffix: "",
    },
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Target {
    index: u8,
    wow32: bool,
}
impl Target {
    fn profile(self) -> Result<&'static Profile> {
        PROFILES.get(self.index as usize).ok_or(Error::Denied)
    }

    fn approval_path(self) -> String {
        if self.wow32 {
            format!("{APPROVED}32")
        } else {
            APPROVED.into()
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Request {
    target: Target,
    desired: bool,
    revision: [u8; 32],
}

impl Request {
    #[cfg(any(test, feature = "launcher"))]
    fn encode(&self) -> [u8; PACKET] {
        let mut bytes = [0; PACKET];
        bytes[..4].copy_from_slice(&[
            1,
            self.target.index,
            self.target.wow32 as u8,
            self.desired as u8,
        ]);
        bytes[4..].copy_from_slice(&self.revision);
        bytes
    }

    #[cfg(any(test, not(feature = "launcher")))]
    fn decode(bytes: &[u8]) -> Result<Self> {
        require(bytes.len() == PACKET && bytes[0] == 1 && bytes[2] <= 1 && bytes[3] <= 1)?;
        let target = Target {
            index: bytes[1],
            wow32: bytes[2] == 1,
        };
        target.profile()?;
        Ok(Self {
            target,
            desired: bytes[3] == 1,
            revision: bytes[4..].try_into().map_err(|_| Error::Denied)?,
        })
    }
}

// Only the two existing formats Meerkat can safely round-trip. Missing, policy
// managed, unknown flags or malformed records must never become writable.
fn state(bytes: &[u8]) -> Result<bool> {
    require(bytes.len() == 12 && bytes[1..4] == [0; 3])?;
    match bytes[0] {
        2 if bytes[4..] == [0; 8] => Ok(true),
        3 if bytes[4..] != [0; 8] && bytes[11] < 128 => Ok(false),
        _ => Err(Error::Denied),
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

fn command(raw: &[u8]) -> Result<String> {
    require(raw.len() >= 4 && raw.len() % 2 == 0 && raw.ends_with(&[0, 0]))?;
    let units: Vec<_> = raw[..raw.len() - 2]
        .chunks_exact(2)
        .map(|p| u16::from_le_bytes([p[0], p[1]]))
        .collect();
    require(!units.contains(&0))?;
    String::from_utf16(&units).map_err(|_| Error::Denied)
}

fn matches_profile(profile: &Profile, expected: &Path, cmd: &str) -> bool {
    expected.to_str().is_some_and(|path| {
        cmd.strip_suffix(profile.suffix)
            .is_some_and(|exe| exe.eq_ignore_ascii_case(&format!("\"{path}\"")))
    })
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            RegCloseKey(self.0);
        }
    }
}
impl Key {
    fn open(path: &str, flags: u32, tx: HANDLE) -> Result<Self> {
        let mut key = null_mut();
        let path = wide(path);
        let rc = unsafe {
            if tx.is_null() {
                RegOpenKeyExW(
                    HKEY_LOCAL_MACHINE,
                    path.as_ptr(),
                    REG_OPTION_OPEN_LINK,
                    flags,
                    &mut key,
                )
            } else {
                RegOpenKeyTransactedW(
                    HKEY_LOCAL_MACHINE,
                    path.as_ptr(),
                    0, // Reserved in the transacted API. Preflight already opened the link itself.
                    flags,
                    &mut key,
                    tx,
                    null(),
                )
            }
        };
        require(rc == ERROR_SUCCESS)?;
        Ok(Self(key))
    }

    fn value(&self, profile: &Profile, kind: u32) -> Result<Vec<u8>> {
        let mut buf = vec![0; 2048];
        let mut len = buf.len() as u32;
        let mut actual = 0;
        let rc = unsafe {
            RegQueryValueExW(
                self.0,
                wide(profile.name).as_ptr(),
                null(),
                &mut actual,
                buf.as_mut_ptr(),
                &mut len,
            )
        };
        require(rc == ERROR_SUCCESS && actual == kind && len as usize <= buf.len())?;
        buf.truncate(len as usize);
        Ok(buf)
    }
}

fn verify_signature(file: &File, path: &Path) -> Result<()> {
    let path = wide(path.to_str().ok_or(Error::Denied)?);
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: path.as_ptr(),
        hFile: file.as_raw_handle(),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    require(
        unsafe {
            WinVerifyTrust(
                INVALID_HANDLE_VALUE,
                &mut action,
                (&mut data as *mut WINTRUST_DATA).cast(),
            )
        } == 0,
    )
}

struct Snapshot {
    request: Request,
    #[cfg(feature = "launcher")]
    command: String,
    #[cfg(feature = "launcher")]
    identity: [u8; 32],
    // Retain both transaction handles and deny file updates through commit.
    _run: Key,
    #[cfg_attr(feature = "launcher", allow(dead_code))]
    approval: Key,
    _image: File,
}

fn inspect(caller: HANDLE, target: Target, tx: HANDLE) -> Result<Snapshot> {
    let profile = target.profile()?;
    let view = if target.wow32 {
        KEY_WOW64_32KEY
    } else {
        KEY_WOW64_64KEY
    };
    let run = Key::open(RUN, KEY_READ | view, tx)?;
    let write = if tx.is_null() { 0 } else { KEY_SET_VALUE };
    let approval = Key::open(
        &target.approval_path(),
        KEY_READ | KEY_WOW64_64KEY | write,
        tx,
    )?;
    peer::registry_acl(caller, run.0)?;
    peer::registry_acl(caller, approval.0)?;
    let raw = run.value(profile, REG_SZ)?;
    let cmd = command(&raw)?;
    let approval_bytes = approval.value(profile, REG_BINARY)?;
    let desired = !state(&approval_bytes)?;
    let path = [FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86]
        .iter()
        .filter_map(|folder| peer::installed(caller, folder, profile.relative).ok())
        .find(|path| matches_profile(profile, path, &cmd))
        .ok_or(Error::Denied)?;
    let mut file = peer::locked(&path)?;
    verify_signature(&file, &path)?;
    let mut hash = Sha256::new();
    hash.update([target.index, target.wow32 as u8]);
    hash.update(raw);
    use std::io::Seek;
    file.rewind().map_err(|_| Error::Denied)?;
    let meta = file.metadata().map_err(|_| Error::Denied)?;
    require(meta.is_file() && meta.len() > 0 && meta.len() <= 512 * 1024 * 1024)?;
    require(std::io::copy(&mut file, &mut hash).map_err(|_| Error::Denied)? == meta.len())?;
    #[cfg(feature = "launcher")]
    let identity = hash.clone().finalize().into();
    hash.update(approval_bytes);
    let request = Request {
        target,
        desired,
        revision: hash.finalize().into(),
    };
    Ok(Snapshot {
        request,
        #[cfg(feature = "launcher")]
        command: cmd,
        #[cfg(feature = "launcher")]
        identity,
        _run: run,
        approval,
        _image: file,
    })
}

#[cfg(test)]
mod tests;
