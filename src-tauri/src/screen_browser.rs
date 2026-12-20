//! Optional Chrome/Edge native messaging. This binary also serves as a short-lived stdio
//! bridge when launched by the extension. No Tauri startup, HTTP endpoint or browsing log.
//! The desktop owns consent and decides whether an event may count towards foreground time.

use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs::{self, File},
    io::{self, Read, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
        Arc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, Cryptography::*, WinTrust::*, *},
    Storage::FileSystem::*,
    System::{Com::CoTaskMemFree, Console::*, Pipes::*, Registry::*, Threading::*},
    UI::Shell::*,
};

const NAME: &str = "com.tzz.meerkat.screen_time";
const ORIGIN: &str = "chrome-extension://feodamkapiidlbghgaklofmmpjdkpkca/";
const VENDORS: [&str; 2] = [r"Google\Chrome", r"Microsoft\Edge"];
const MAX_FRAME: usize = 512;
const FRESH_MS: u64 = 4_500;
const IDLE: Duration = Duration::from_secs(8);
const SLOTS: u32 = 4;

pub struct BrowserEvent {
    pub browser_pid: u32,
    pub disconnected: bool,
    pub at_ms: u64,
    pub host: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Message {
    // Explicit null means clear. An absent field is a protocol error.
    #[serde(deserialize_with = "Option::<String>::deserialize")]
    host: Option<String>,
    at_ms: u64,
}

impl Message {
    // Retain only a blank heartbeat whenever the browser is no longer
    // foreground or the local session is locked, remote, idle or unknown.
    fn for_session(mut self, active: bool) -> Self {
        if !active {
            self.host = None;
        }
        self
    }
}

fn require(ok: bool) -> io::Result<()> {
    if ok {
        Ok(())
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn hostname(name: &str) -> bool {
    // The extension passes URL.hostname (ASCII / IDNA). Never extract a domain from
    // arbitrary text. Exclude IP addresses, single-label and local-only names.
    name.len() <= 253
        && name.contains('.')
        && !name.ends_with(".localhost")
        && !name.ends_with(".local")
        && name
            .rsplit('.')
            .next()
            .is_some_and(|s| s.bytes().any(|b| b.is_ascii_lowercase()))
        && name.split('.').all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

fn parse(bytes: &[u8], now: u64) -> io::Result<Message> {
    require((1..=MAX_FRAME).contains(&bytes.len()))?;
    let m: Message = serde_json::from_slice(bytes)?;
    require(
        m.at_ms != 0
            && m.at_ms <= now
            && now - m.at_ms <= FRESH_MS
            && m.host.as_deref().is_none_or(hostname),
    )?;
    Ok(m)
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn local(path: &Path) -> io::Result<&str> {
    let s = path.to_str().ok_or(io::ErrorKind::InvalidData)?;
    let s = s.strip_prefix(r"\\?\").unwrap_or(s);
    let path = Path::new(s);
    require(
        path.is_absolute()
            && !s.contains('\0')
            && matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_))),
    )?;
    Ok(s)
}

// One file owned by this app, and two exact per-user default values. No browser
// preferences, extension installation or machine-wide keys are touched.
fn manifest(exe: &str) -> serde_json::Value {
    serde_json::json!({
        "name": NAME, "description": "Meerkat screen time", "path": exe,
        "type": "stdio", "allowed_origins": [ORIGIN]
    })
}

fn manifest_path(data_dir: &Path) -> PathBuf {
    data_dir.join("screen-browser.json")
}

fn existing(path: &Path) -> io::Result<Option<serde_json::Value>> {
    let file = match File::options()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let meta = file.metadata()?;
    require(
        meta.is_file()
            && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && meta.len() <= 8192,
    )?;
    let json: serde_json::Value = serde_json::from_reader(file.take(8193))?;
    let exe = json["path"].as_str().ok_or(io::ErrorKind::InvalidData)?;
    require(json == manifest(exe))?;
    Ok(Some(json))
}

fn key(vendor: &str) -> Vec<u16> {
    wide(&format!(r"Software\{vendor}\NativeMessagingHosts\{NAME}"))
}

fn installed(vendor: &str, path: &str) -> io::Result<bool> {
    let mut buf = [0u16; 4096];
    let mut bytes = size_of_val(&buf) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key(vendor).as_ptr(),
            null(),
            RRF_RT_REG_SZ | RRF_NOEXPAND,
            null_mut(),
            buf.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    match status {
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(false),
        ERROR_SUCCESS => {
            // An existing registration that points elsewhere is not ours to modify.
            let expected = wide(path);
            require(bytes as usize == expected.len() * 2 && buf.starts_with(&expected))?;
            Ok(true)
        }
        _ => Err(io::Error::from_raw_os_error(status as i32)),
    }
}

fn remove_registration(vendor: &str, path: &str) -> io::Result<()> {
    if !installed(vendor, path)? {
        return Ok(());
    }
    let name = key(vendor);
    let mut key = null_mut();
    let status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            name.as_ptr(),
            0,
            KEY_QUERY_VALUE,
            &mut key,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    let (mut children, mut values) = (0, 0);
    let status = unsafe {
        let result = RegQueryInfoKeyW(
            key,
            null_mut(),
            null_mut(),
            null(),
            &mut children,
            null_mut(),
            null_mut(),
            &mut values,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
        );
        RegCloseKey(key);
        result
    };
    require(status == ERROR_SUCCESS)?;
    let status = unsafe {
        if children == 0 && values == 1 {
            RegDeleteKeyW(HKEY_CURRENT_USER, name.as_ptr())
        } else {
            RegDeleteKeyValueW(HKEY_CURRENT_USER, name.as_ptr(), null())
        }
    };
    require(matches!(status, ERROR_SUCCESS | ERROR_FILE_NOT_FOUND))
}

fn add_registration(vendor: &str, path: &str) -> io::Result<()> {
    let value = wide(path);
    let status = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key(vendor).as_ptr(),
            null(),
            REG_SZ,
            value.as_ptr().cast(),
            (value.len() * 2) as u32,
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    Ok(())
}

fn create(path: &Path, json: &serde_json::Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(json)?;
    require(bytes.len() <= 8192)?;
    let mut file = File::create_new(path)?;
    if let Err(e) = file.write_all(&bytes) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(e);
    }
    Ok(())
}

fn change(data_dir: &Path, enabled: bool) -> io::Result<()> {
    identity(unsafe { GetCurrentProcess() })?; // Refuse elevated registration.
    let file = manifest_path(data_dir);
    let path = local(&file)?;
    if !enabled {
        // Attempt both even if one key is inaccessible. A missing manifest must
        // never prevent removal of registrations left after a partial setup.
        let first = remove_registration(VENDORS[0], path);
        let second = remove_registration(VENDORS[1], path);
        if existing(&file)?.is_some() {
            fs::remove_file(&file)?;
        }
        return first.and(second);
    }

    let before = [installed(VENDORS[0], path)?, installed(VENDORS[1], path)?];
    let old = existing(&file)?;
    let new = manifest(local(&std::env::current_exe()?)?);
    let replace = old.as_ref() != Some(&new);
    if replace {
        fs::create_dir_all(data_dir)?;
        if old.is_some() {
            fs::remove_file(&file)?;
        }
    }
    let result = (|| {
        if replace {
            create(&file, &new)?;
        }
        for (vendor, present) in VENDORS.into_iter().zip(before) {
            if !present {
                add_registration(vendor, path)?;
            }
        }
        require(registered(data_dir))
    })();
    if result.is_err() {
        for (vendor, present) in VENDORS.into_iter().zip(before) {
            if !present {
                let _ = remove_registration(vendor, path);
            }
        }
        if replace {
            if existing(&file).ok().flatten() == Some(new) {
                let _ = fs::remove_file(&file);
            }
            if let Some(previous) = old {
                let _ = create(&file, &previous);
            }
        }
    }
    result
}

pub fn set_registered(data_dir: &Path, enabled: bool) -> Result<(), String> {
    change(data_dir, enabled).map_err(|_| "screen_browser_registration".to_owned())
}

pub fn registered(data_dir: &Path) -> bool {
    let file = manifest_path(data_dir);
    let Ok(path) = local(&file) else {
        return false;
    };
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Ok(exe) = local(&exe) else {
        return false;
    };
    existing(&file).ok().flatten() == Some(manifest(exe))
        && VENDORS
            .iter()
            .all(|vendor| installed(vendor, path).unwrap_or(false))
}

// Peer verification. No process lists, window titles or command lines are queried.
fn owned(h: HANDLE) -> io::Result<OwnedHandle> {
    if h.is_null() || h == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(h) })
    }
}

unsafe fn copy_string(s: *const u16) -> io::Result<String> {
    let mut len = 0;
    while unsafe { *s.add(len) } != 0 {
        len += 1;
    }
    String::from_utf16(unsafe { std::slice::from_raw_parts(s, len) })
        .map_err(|_| io::ErrorKind::InvalidData.into())
}

#[derive(PartialEq)]
struct Identity {
    sid: String,
    session: u32,
}

impl Identity {
    fn name(&self) -> Vec<u16> {
        wide(&format!(
            r"\\.\pipe\Meerkat.ScreenTime.{}.{}",
            self.sid, self.session
        ))
    }
}

fn identity(process: HANDLE) -> io::Result<Identity> {
    unsafe {
        let mut h = null_mut();
        require(OpenProcessToken(process, TOKEN_QUERY, &mut h) != 0)?;
        let token = owned(h)?;
        let number = |field| -> io::Result<u32> {
            let (mut n, mut len) = (0u32, 0u32);
            require(
                GetTokenInformation(
                    token.as_raw_handle(),
                    field,
                    (&mut n as *mut u32).cast(),
                    4,
                    &mut len,
                ) != 0
                    && len == 4,
            )?;
            Ok(n)
        };
        require(number(TokenElevation)? == 0)?;
        let session = number(TokenSessionId)?;
        let mut buf = [0usize; 64];
        let mut len = 0;
        require(
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                buf.as_mut_ptr().cast(),
                size_of_val(&buf) as u32,
                &mut len,
            ) != 0,
        )?;
        let user = &*buf.as_ptr().cast::<TOKEN_USER>();
        let mut text = null_mut();
        require(ConvertSidToStringSidW(user.User.Sid, &mut text) != 0)?;
        let sid = copy_string(text);
        LocalFree(text.cast());
        Ok(Identity { sid: sid?, session })
    }
}

struct Process {
    h: OwnedHandle,
    pid: u32,
    path: String,
    started: u64,
}

impl Process {
    fn open(pid: u32, id: &Identity) -> io::Result<Self> {
        require(pid != 0)?;
        unsafe {
            let h = owned(OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                pid,
            ))?;
            let raw = h.as_raw_handle();
            require(identity(raw)? == *id)?;
            let mut buf = [0u16; 4096];
            let mut n = buf.len() as u32;
            require(QueryFullProcessImageNameW(raw, 0, buf.as_mut_ptr(), &mut n) != 0)?;
            let path =
                String::from_utf16(&buf[..n as usize]).map_err(|_| io::ErrorKind::InvalidData)?;
            let mut times = [FILETIME::default(); 4];
            require(
                GetProcessTimes(
                    raw,
                    &mut times[0],
                    &mut times[1],
                    &mut times[2],
                    &mut times[3],
                ) != 0,
            )?;
            let started = ((times[0].dwHighDateTime as u64) << 32) | times[0].dwLowDateTime as u64;
            Ok(Self {
                h,
                pid,
                path,
                started,
            })
        }
    }

    fn running(&self) -> bool {
        unsafe { WaitForSingleObject(self.h.as_raw_handle(), 0) == WAIT_TIMEOUT }
    }

    fn peer(pid: u32, id: &Identity) -> io::Result<Self> {
        require(pid != std::process::id())?;
        let p = Self::open(pid, id)?;
        require(
            p.running()
                && p.path
                    .eq_ignore_ascii_case(local(&std::env::current_exe()?)?),
        )?;
        Ok(p)
    }

    fn launcher(&self, id: &Identity) -> io::Result<Self> {
        let mut browser = self.parent(id)?;
        // NativeHostsExecutablesLaunchDirectly may be off. Only one system cmd
        // intermediary is allowed, never an arbitrary launcher or ancestor search.
        if within(&browser.path, &FOLDERID_System, "cmd.exe")
            || within(&browser.path, &FOLDERID_SystemX86, "cmd.exe")
        {
            browser = browser.parent(id)?;
        }
        Ok(browser)
    }

    fn parent(&self, id: &Identity) -> io::Result<Self> {
        use windows::{
            Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation},
            Win32::{
                Foundation::HANDLE as ProcessHandle, System::Threading::PROCESS_BASIC_INFORMATION,
            },
        };
        let mut basic = PROCESS_BASIC_INFORMATION::default();
        let status = unsafe {
            NtQueryInformationProcess(
                ProcessHandle(self.h.as_raw_handle()),
                ProcessBasicInformation,
                (&mut basic as *mut PROCESS_BASIC_INFORMATION).cast(),
                size_of_val(&basic) as u32,
                null_mut(),
            )
        };
        require(status.is_ok() && basic.UniqueProcessId == self.pid as usize)?;
        let parent = Self::open(basic.InheritedFromUniqueProcessId as u32, id)?;
        require(parent.started <= self.started && parent.running())?;
        Ok(parent)
    }
}

fn folder(folder: &windows_sys::core::GUID) -> io::Result<PathBuf> {
    unsafe {
        let mut path = null_mut();
        require(SHGetKnownFolderPath(folder, 0, null_mut(), &mut path) == 0 && !path.is_null())?;
        let s = copy_string(path);
        CoTaskMemFree(path.cast());
        Ok(PathBuf::from(s?))
    }
}

fn within(actual: &str, root: &windows_sys::core::GUID, suffix: &str) -> bool {
    folder(root)
        .ok()
        .and_then(|p| p.join(suffix).into_os_string().into_string().ok())
        .is_some_and(|p| actual.eq_ignore_ascii_case(&p))
}

fn signer(state: HANDLE, expected: &str) -> bool {
    // Ask WinTrust for the leaf of the exact chain it verified.
    unsafe {
        if state.is_null() {
            return false;
        }
        let data = WTHelperProvDataFromStateData(state);
        if data.is_null() {
            return false;
        }
        let signer = WTHelperGetProvSignerFromChain(data, 0, 0, 0);
        if signer.is_null() {
            return false;
        }
        let cert = WTHelperGetProvCertFromChain(signer, 0);
        if cert.is_null() || (*cert).pCert.is_null() {
            return false;
        }
        let mut name = [0u16; 128];
        let n = CertGetNameStringW(
            (*cert).pCert,
            CERT_NAME_SIMPLE_DISPLAY_TYPE,
            0,
            null(),
            name.as_mut_ptr(),
            name.len() as u32,
        );
        n > 1 && name[..n as usize] == wide(expected)
    }
}

fn verify_browser(path: &str) -> io::Result<()> {
    let publisher = [
        (r"Google\Chrome\Application\chrome.exe", "Google LLC"),
        (
            r"Microsoft\Edge\Application\msedge.exe",
            "Microsoft Corporation",
        ),
    ]
    .into_iter()
    .find_map(|(suffix, company)| {
        [
            &FOLDERID_ProgramFiles,
            &FOLDERID_ProgramFilesX86,
            &FOLDERID_LocalAppData,
        ]
        .iter()
        .any(|root| within(path, root, suffix))
        .then_some(company)
    })
    .ok_or(io::ErrorKind::PermissionDenied)?;
    let file = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    require(file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)?;
    let text = wide(path);
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: text.as_ptr(),
        hFile: file.as_raw_handle(),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let mut verify = |d: &mut WINTRUST_DATA| unsafe {
        WinVerifyTrust(
            INVALID_HANDLE_VALUE,
            &mut action,
            (d as *mut WINTRUST_DATA).cast(),
        )
    };
    let trusted = verify(&mut data) == 0 && signer(data.hWVTStateData, publisher);
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    verify(&mut data);
    require(trusted)
}

struct Peer {
    bridge: Process,
    browser: Process,
}

impl Peer {
    fn connect(pipe: HANDLE, id: &Identity) -> io::Result<Self> {
        let mut pid = 0;
        require(unsafe { GetNamedPipeClientProcessId(pipe, &mut pid) } != 0)?;
        let bridge = Process::peer(pid, id)?;
        let browser = bridge.launcher(id)?;
        verify_browser(&browser.path)?;
        Ok(Self { bridge, browser })
    }
}

// Private local pipe. A message is one bounded JSON request; its ACK is a single
// byte. Neither end waits for an unbounded length or flushes a stalled peer.
fn available(pipe: HANDLE) -> io::Result<usize> {
    let mut n = 0;
    require(unsafe { PeekNamedPipe(pipe, null_mut(), 0, null_mut(), &mut n, null_mut()) } != 0)?;
    Ok(n as usize)
}

fn receive(pipe: HANDLE, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    require(
        unsafe { ReadFile(pipe, buf.as_mut_ptr(), buf.len() as u32, &mut n, null_mut()) } != 0
            && n != 0,
    )?;
    Ok(n as usize)
}

fn send(pipe: HANDLE, bytes: &[u8]) -> io::Result<()> {
    let mut n = 0;
    require(
        unsafe { WriteFile(pipe, bytes.as_ptr(), bytes.len() as u32, &mut n, null_mut()) } != 0
            && n as usize == bytes.len(),
    )
}

fn servers(id: &Identity) -> io::Result<Vec<Slot>> {
    let acl = wide(&format!("D:P(A;;GA;;;{})", id.sid));
    let mut sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        ..Default::default()
    };
    require(
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                acl.as_ptr(),
                SDDL_REVISION_1,
                &mut sa.lpSecurityDescriptor,
                null_mut(),
            )
        } != 0,
    )?;
    let name = id.name();
    let result = (0..SLOTS)
        .map(|i| {
            let flags = if i == 0 {
                FILE_FLAG_FIRST_PIPE_INSTANCE
            } else {
                0
            };
            let pipe = owned(unsafe {
                CreateNamedPipeW(
                    name.as_ptr(),
                    PIPE_ACCESS_DUPLEX | flags,
                    PIPE_TYPE_MESSAGE
                        | PIPE_READMODE_MESSAGE
                        | PIPE_NOWAIT
                        | PIPE_REJECT_REMOTE_CLIENTS,
                    SLOTS,
                    MAX_FRAME as u32,
                    MAX_FRAME as u32,
                    0,
                    &sa,
                )
            })?;
            Ok(Slot { pipe, client: None })
        })
        .collect();
    unsafe {
        LocalFree(sa.lpSecurityDescriptor);
    }
    result
}

// Remember only a timestamp and a connection number per PID across reconnects.
// A previous port closing must never clear a newer port's sample.
#[derive(Default)]
struct Gate {
    recent: Vec<(u32, u64, Option<usize>)>,
}

impl Gate {
    fn accept(
        &mut self,
        slot: usize,
        pid: u32,
        first: bool,
        m: Message,
        now: u64,
        callback: &impl Fn(BrowserEvent) -> bool,
    ) -> bool {
        self.recent
            .retain(|&(_, stamp, _)| now.saturating_sub(stamp) <= FRESH_MS);
        let previous = self.recent.iter().find(|&&(p, _, _)| p == pid);
        // Different profiles can share a browser process. Never let an idle
        // profile's recurring clear evict the foreground one's fresh sample.
        if !first
            && m.host.is_none()
            && previous.is_some_and(|&(_, _, owner)| owner.is_some_and(|s| s != slot))
        {
            return true;
        }
        if first && m.host.is_some()
            || previous.is_some_and(|&(_, stamp, _)| m.at_ms <= stamp)
            || previous.is_none() && (self.recent.len() >= 16 || !first)
        {
            return false;
        }
        let stamp = m.at_ms;
        let owner = Some(slot);
        if !callback(BrowserEvent {
            browser_pid: pid,
            at_ms: stamp,
            host: m.host,
            disconnected: false,
        }) {
            return false;
        }
        self.recent.retain(|&(p, _, _)| p != pid);
        self.recent.push((pid, stamp, owner));
        true
    }

    fn clear(&mut self, slot: usize, pid: u32, now: u64, callback: &impl Fn(BrowserEvent) -> bool) {
        if let Some((_, stamp, owner)) = self
            .recent
            .iter_mut()
            .find(|entry| entry.0 == pid && entry.2 == Some(slot))
        {
            *owner = None;
            *stamp = now.max(stamp.saturating_add(1));
            callback(BrowserEvent {
                browser_pid: pid,
                at_ms: *stamp,
                disconnected: true,
                host: None,
            });
        }
    }
}

struct Client {
    peer: Peer,
    last: Option<Instant>,
    connected: Instant,
    rejected: bool,
}

struct Slot {
    pipe: OwnedHandle,
    client: Option<Client>,
}

impl Slot {
    fn poll(
        &mut self,
        index: usize,
        id: &Identity,
        gate: &mut Gate,
        callback: &impl Fn(BrowserEvent) -> bool,
    ) -> io::Result<()> {
        let h = self.pipe.as_raw_handle();
        if self.client.is_none() {
            // PIPE_NOWAIT also reports success on the transition to listening.
            // Only ERROR_PIPE_CONNECTED means there is a client to authenticate.
            if unsafe { ConnectNamedPipe(h, null_mut()) } != 0 {
                return Ok(());
            }
            match unsafe { GetLastError() } {
                ERROR_PIPE_LISTENING => return Ok(()),
                ERROR_PIPE_CONNECTED => (),
                _ => return Err(io::ErrorKind::BrokenPipe.into()),
            }
            let peer = Peer::connect(h, id)?;
            self.client = Some(Client {
                peer,
                last: None,
                connected: Instant::now(),
                rejected: false,
            });
        }
        let client = self.client.as_mut().ok_or(io::ErrorKind::NotConnected)?;
        let pending = available(h)?;
        let idle = client.last.unwrap_or(client.connected).elapsed();
        require(client.peer.bridge.running() && client.peer.browser.running() && idle < IDLE)?;
        if client.rejected {
            return require(idle < Duration::from_secs(1));
        }
        if pending == 0 {
            return Ok(());
        }
        let mut buf = [0u8; MAX_FRAME];
        let n = receive(h, &mut buf)?;
        let now = now_ms();
        let m = parse(&buf[..n], now)?;
        let active = crate::screen_foreground::browser_active(client.peer.browser.pid);
        let ok = gate.accept(
            index,
            client.peer.browser.pid,
            client.last.is_none(),
            m.for_session(active),
            now,
            callback,
        );
        if !ok {
            if client.last.is_some() {
                gate.clear(index, client.peer.browser.pid, now, callback);
            }
            client.rejected = true;
        }
        client.last = Some(Instant::now());
        // Zero closes the port, one grants connectivity only, two permits a tab query.
        send(h, &[if ok { 1 + u8::from(active) } else { 0 }])
    }

    fn close(&mut self, index: usize, gate: &mut Gate, callback: &impl Fn(BrowserEvent) -> bool) {
        if let Some(c) = self.client.take() {
            if !c.rejected && c.last.is_some() {
                gate.clear(index, c.peer.browser.pid, now_ms(), callback);
            }
        }
        unsafe {
            DisconnectNamedPipe(self.pipe.as_raw_handle());
        }
    }
}

pub struct Listener {
    stop: Arc<AtomicBool>,
    worker: thread::Thread,
}

impl Drop for Listener {
    fn drop(&mut self) {
        // Don't join from the owner's settings lock. The callback also checks
        // current consent, so an in-flight message cannot reactivate collection.
        self.stop.store(true, Ordering::Release);
        self.worker.unpark();
    }
}

pub fn listen(
    on_event: impl Fn(BrowserEvent) -> bool + Send + Sync + 'static,
) -> io::Result<Listener> {
    let id = identity(unsafe { GetCurrentProcess() })?;
    // A just-dropped listener may still be releasing its first pipe instance.
    // Retain FIRST_PIPE_INSTANCE and fail closed if the name stays occupied.
    let start = Instant::now();
    let mut slots = loop {
        match servers(&id) {
            Err(e)
                if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32)
                    && start.elapsed() < Duration::from_millis(500) =>
            {
                thread::sleep(Duration::from_millis(10))
            }
            result => break result?,
        }
    };
    let stop = Arc::new(AtomicBool::new(false));
    let done = stop.clone();
    let worker = thread::Builder::new()
        .name("meerkat-browser".into())
        .spawn(move || {
            let mut gate = Gate::default();
            let accept = |event| !done.load(Ordering::Acquire) && on_event(event);
            while !done.load(Ordering::Acquire) {
                for (index, slot) in slots.iter_mut().enumerate() {
                    if slot.poll(index, &id, &mut gate, &accept).is_err() {
                        slot.close(index, &mut gate, &accept);
                    }
                }
                let active = slots.iter().any(|slot| slot.client.is_some());
                thread::park_timeout(Duration::from_millis(if active { 60 } else { 350 }));
            }
            for (index, slot) in slots.iter_mut().enumerate() {
                slot.close(index, &mut gate, &on_event);
            }
        })?;
    Ok(Listener {
        stop,
        worker: worker.thread().clone(),
    })
}

// Chromium native messaging uses UTF-8 preceded by a native-endian u32. Operate
// directly on the inherited binary handles, including in GUI-subsystem builds.
fn frame_len(bytes: [u8; 4]) -> io::Result<usize> {
    let n = u32::from_ne_bytes(bytes) as usize;
    require((1..=MAX_FRAME).contains(&n))?;
    Ok(n)
}

fn reply(ack: u8) -> Vec<u8> {
    let json = match ack {
        2 => r#"{"ok":true,"active":true}"#,
        1 => r#"{"ok":true,"active":false}"#,
        _ => r#"{"ok":false}"#,
    };
    let mut bytes = (json.len() as u32).to_ne_bytes().to_vec();
    bytes.extend_from_slice(json.as_bytes());
    bytes
}

fn read_frame(reader: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut header = [0u8; 4];
    reader.read_exact(&mut header)?;
    let mut bytes = vec![0u8; frame_len(header)?];
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn inherited(which: STD_HANDLE) -> io::Result<File> {
    let h = unsafe { GetStdHandle(which) };
    require(unsafe { GetFileType(h) == FILE_TYPE_PIPE })?;
    // Never take ownership of a process-global standard handle.
    let borrowed = unsafe { BorrowedHandle::borrow_raw(h) };
    Ok(File::from(borrowed.try_clone_to_owned()?))
}

fn pipe_server(pipe: HANDLE) -> io::Result<u32> {
    let mut pid = 0;
    require(unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) } != 0 && pid != 0)?;
    Ok(pid)
}

fn same_browser(browser: u32, input: u32, output: u32) -> bool {
    browser != 0 && input == browser && output == browser
}

// Chromium grants minimal FILE_READ_DATA / FILE_WRITE_DATA on its stdio handles.
// Keep synchronous reads and writes off the thread enforcing deadlines. The bridge
// is a dedicated process: the caller exits it even when a browser stalls mid-frame.
fn stdio(
    mut input: File,
    mut output: File,
    frames: mpsc::SyncSender<Vec<u8>>,
    replies: mpsc::Receiver<u8>,
) -> io::Result<()> {
    loop {
        let bytes = read_frame(&mut input)?;
        require(frames.try_send(bytes).is_ok())?;
        let ack = replies
            .recv_timeout(IDLE)
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        output.write_all(&reply(ack))?;
        if ack == 0 {
            return Ok(());
        }
    }
}

fn bridge() -> io::Result<()> {
    let id = identity(unsafe { GetCurrentProcess() })?;
    let channel = owned(unsafe {
        CreateFileW(
            id.name().as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            0,
            null(),
            OPEN_EXISTING,
            SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
            null_mut(),
        )
    })?;
    let pipe = channel.as_raw_handle();
    // Authenticate the receiving process BEFORE reading any extension messages.
    let server = Process::peer(pipe_server(pipe)?, &id)?;
    // In Chromium's launch_context_win.cc the browser creates both named pipes.
    // cmd.exe, when used, only redirects the client handles. Bind them to the
    // actual launching process so a claimed parent alone is insufficient.
    let browser = Process::open(std::process::id(), &id)?.launcher(&id)?;
    let input = inherited(STD_INPUT_HANDLE)?;
    let output = inherited(STD_OUTPUT_HANDLE)?;
    require(same_browser(
        browser.pid,
        pipe_server(input.as_raw_handle())?,
        pipe_server(output.as_raw_handle())?,
    ))?;
    let mode = PIPE_READMODE_MESSAGE | PIPE_NOWAIT;
    require(unsafe { SetNamedPipeHandleState(pipe, &mode, null(), null()) } != 0)?;
    let (frames, incoming) = mpsc::sync_channel(1);
    let (outgoing, replies) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name("meerkat-stdio".into())
        .spawn(move || stdio(input, output, frames, replies))?;
    let mut last = 0;
    loop {
        let wait = Instant::now();
        let m = loop {
            require(
                wait.elapsed() < IDLE
                    && browser.running()
                    && server.running()
                    && available(pipe)? == 0,
            )?;
            match incoming.recv_timeout(Duration::from_millis(100)) {
                Ok(bytes) => break parse(&bytes, now_ms())?,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Ok(()),
            }
        };
        require(m.at_ms > last && (last != 0 || m.host.is_none()))?;
        last = m.at_ms;
        let m = if m.host.is_some() {
            m.for_session(crate::screen_foreground::browser_active(browser.pid))
        } else {
            m
        };
        let json = serde_json::to_vec(&m)?;
        send(pipe, &json)?;
        let start = Instant::now();
        while available(pipe)? == 0 {
            require(start.elapsed() < Duration::from_secs(3) && server.running())?;
            thread::sleep(Duration::from_millis(20));
        }
        let mut ack = [0];
        require(receive(pipe, &mut ack)? == 1 && ack[0] <= 2)?;
        require(outgoing.try_send(ack[0]).is_ok())?;
        if ack[0] == 0 {
            // Give the worker a bounded chance to deliver a negative reply.
            let _ = incoming.recv_timeout(Duration::from_millis(500));
            return Ok(());
        }
    }
}

fn invocation(args: &[OsString]) -> Option<bool> {
    if !args.iter().any(|arg| {
        let s = arg.to_string_lossy();
        s.starts_with("chrome-extension:") || s.starts_with("--parent-window")
    }) {
        return None;
    }
    Some(
        matches!(args,[origin] if origin == ORIGIN)
            || matches!(args,[origin,window] if origin == ORIGIN && window == "--parent-window=0"),
    )
}

pub fn run_if_host() -> Option<i32> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let allowed = invocation(&args)?;
    Some(if allowed && bridge().is_ok() { 0 } else { 1 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn exact_origin_only_no_wildcard_or_flag_fallthrough() {
        let args = |v: &[&str]| invocation(&v.iter().map(OsString::from).collect::<Vec<_>>());
        assert_eq!(args(&[]), None);
        assert_eq!(args(&["--mcp"]), None);
        assert_eq!(args(&[ORIGIN]), Some(true));
        assert_eq!(args(&[ORIGIN, "--parent-window=0"]), Some(true));
        for other in [
            vec!["chrome-extension://invalid/"],
            vec![ORIGIN, "--mcp"],
            vec![ORIGIN, "--parent-window=5"],
            vec!["--parent-window=0"],
            vec![ORIGIN, "--parent-window=0", "--extra"],
        ] {
            assert_eq!(args(&other), Some(false));
        }
        let exe = r"C:\Apps\Meerkat\meerkat.exe";
        let json = manifest(exe);
        assert_eq!(json["allowed_origins"], serde_json::json!([ORIGIN]));
        assert_eq!(json["path"], exe);
        assert_eq!(json["type"], "stdio");
        assert_eq!(json["name"], NAME);
        assert_eq!(
            local(Path::new(r"\\?\C:\Apps\Meerkat\meerkat.exe")).unwrap(),
            exe
        );
        assert!(local(Path::new(r"\\server\share\app.exe")).is_err());
        assert!(local(Path::new("meerkat.exe")).is_err());
    }

    #[test]
    fn frame_limits_and_ack_follow_native_wire_format() {
        for n in [0u32, MAX_FRAME as u32 + 1, u32::MAX] {
            assert!(frame_len(n.to_ne_bytes()).is_err());
        }
        assert_eq!(
            frame_len((MAX_FRAME as u32).to_ne_bytes()).unwrap(),
            MAX_FRAME
        );
        for ack in [0, 1, 2] {
            let data = reply(ack);
            assert_eq!(
                u32::from_ne_bytes(data[..4].try_into().unwrap()) as usize,
                data.len() - 4
            );
            let payload: serde_json::Value = serde_json::from_slice(&data[4..]).unwrap();
            assert_eq!(payload["ok"], ack != 0);
            assert_eq!(payload["active"].as_bool(), (ack != 0).then_some(ack == 2));
        }
        assert!(parse(&[b' '; MAX_FRAME + 1], 5000).is_err());
        assert!(parse(&[0xff], 5000).is_err());
    }

    #[test]
    fn both_inherited_pipes_must_belong_to_the_browser() {
        assert!(same_browser(42, 42, 42));
        assert!(!same_browser(42, 42, 43));
        assert!(!same_browser(42, 43, 42));
        assert!(!same_browser(42, 43, 43));
        assert!(!same_browser(0, 0, 0));
    }

    #[test]
    fn local_pipe_fixture_allows_pid_checks_with_both_launch_modes() -> io::Result<()> {
        // Only this test's own process and ephemeral pipes, no browser required.
        let pid = std::process::id();
        for (i, (direction, rights)) in [
            (PIPE_ACCESS_OUTBOUND, FILE_READ_DATA | SYNCHRONIZE),
            (PIPE_ACCESS_INBOUND, FILE_WRITE_DATA | SYNCHRONIZE),
            (PIPE_ACCESS_OUTBOUND, GENERIC_READ),
            (PIPE_ACCESS_INBOUND, GENERIC_WRITE),
        ]
        .into_iter()
        .enumerate()
        {
            let name = wide(&format!(r"\\.\pipe\Meerkat.ScreenTime.Test.{pid}.{i}"));
            let _server = owned(unsafe {
                CreateNamedPipeW(
                    name.as_ptr(),
                    direction | FILE_FLAG_FIRST_PIPE_INSTANCE,
                    PIPE_REJECT_REMOTE_CLIENTS,
                    1,
                    512,
                    512,
                    0,
                    null(),
                )
            })?;
            let client = owned(unsafe {
                CreateFileW(
                    name.as_ptr(),
                    rights,
                    0,
                    null(),
                    OPEN_EXISTING,
                    SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                    null_mut(),
                )
            })?;
            let duplicate = client.try_clone()?;
            assert_eq!(
                unsafe { GetFileType(duplicate.as_raw_handle()) },
                FILE_TYPE_PIPE
            );
            assert_eq!(pipe_server(duplicate.as_raw_handle())?, pid);
        }
        Ok(())
    }

    #[test]
    fn partial_and_back_to_back_frames_have_exact_boundaries() {
        struct Fragmented<'a>(&'a [u8]);
        impl Read for Fragmented<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                let n = buf.len().min(2);
                self.0.read(&mut buf[..n])
            }
        }
        let data = [reply(2), reply(0)].concat();
        let mut input = Fragmented(&data);
        assert_eq!(
            read_frame(&mut input).unwrap(),
            br#"{"ok":true,"active":true}"#
        );
        assert_eq!(read_frame(&mut input).unwrap(), br#"{"ok":false}"#);
        assert!(read_frame(&mut input).is_err());
        assert!(read_frame(&mut &data[..5]).is_err());
        assert!(read_frame(&mut &u32::MAX.to_ne_bytes()[..]).is_err());
    }

    #[test]
    fn accept_only_normalized_hostnames_or_explicit_clear() {
        for host in ["sub.example.org", "xn--bcher-kva.example", "a2.foo-1.com"] {
            assert!(hostname(host), "{host}");
        }
        for host in [
            "",
            "single",
            "localhost",
            "a.localhost",
            "a.local",
            "127.0.0.1",
            "a.123",
            "[::1]",
            "Example.COM",
            "ü.example",
            "example.org:80",
            "a..b",
            "-a.b",
            "a-.b",
            "a.b.",
            "a/b.com",
            "a_b.com",
            "x.example\n",
            "https://example.org/",
            "a@b.com",
            "a.example?q=1",
            "foo.example#section",
        ] {
            assert!(!hostname(host), "{host}");
        }
        assert!(!hostname(&format!("{}.example", "a".repeat(64))));
        assert!(!hostname(&format!("{}org", "example.".repeat(32))));
        assert!(parse(br#"{"host":null,"atMs":500}"#, 5000)
            .unwrap()
            .host
            .is_none());
        assert_eq!(
            parse(br#"{"host":"a.example","atMs":5000}"#, 5000)
                .unwrap()
                .host
                .as_deref(),
            Some("a.example")
        );
        for bad in [
            r#"{"host":"a.example","atMs":499}"#,
            r#"{"host":null,"atMs":5001}"#,
            r#"{"host":null,"atMs":5000,"title":"not allowed"}"#,
            r#"{"atMs":5000}"#,
            r#"{"host":null}"#,
            r#"{"host":"a.example","host":null,"atMs":5000}"#,
            r#"{"host":"https://invalid.example","atMs":5000}"#,
            r#"{"host":false,"atMs":5000}"#,
        ] {
            assert!(parse(bad.as_bytes(), 5000).is_err(), "{bad}");
        }
    }

    fn msg(at_ms: u64, host: Option<&str>) -> Message {
        Message {
            at_ms,
            host: host.map(str::to_owned),
        }
    }

    #[test]
    fn opt_in_and_strict_order_across_ports_disconnects_and_browsers() {
        let mut gate = Gate::default();
        let events = RefCell::new(Vec::new());
        let callback = |e: BrowserEvent| {
            events.borrow_mut().push((e.browser_pid, e.at_ms, e.host));
            true
        };
        let domain = Some("sub.example.org");
        assert!(!gate.accept(0, 10, true, msg(100, domain), 100, &callback));
        assert!(!gate.accept(0, 10, true, msg(100, None), 100, &|_| false));
        assert!(events.borrow().is_empty());
        assert!(gate.accept(0, 10, true, msg(100, None), 100, &callback));
        assert!(gate.accept(0, 10, false, msg(101, domain), 101, &callback));
        assert!(!gate.accept(0, 10, false, msg(101, domain), 101, &callback));
        assert!(!gate.accept(1, 10, true, msg(99, None), 101, &callback));
        assert!(gate.accept(1, 20, true, msg(101, None), 101, &callback));
        assert!(gate.accept(2, 10, true, msg(102, None), 102, &callback));
        assert!(gate.accept(2, 10, false, msg(103, domain), 103, &callback));
        // A background profile's heartbeat and disconnect cannot clear the new port.
        assert!(gate.accept(0, 10, false, msg(104, None), 104, &callback));
        gate.clear(0, 10, 104, &callback);
        assert_eq!(events.borrow().len(), 5);
        gate.clear(2, 10, 103, &callback);
        assert_eq!(events.borrow().last(), Some(&(10, 104, None)));
        // The still-connected profile can now carry its own idle heartbeat.
        assert!(gate.accept(0, 10, false, msg(106, None), 106, &callback));
        assert_eq!(events.borrow().last(), Some(&(10, 106, None)));
        assert!(!gate.accept(0, 10, true, msg(103, None), 110, &callback));
        assert!(gate.accept(0, 10, true, msg(111, None), 111, &callback));
        assert!(!gate.accept(0, 10, false, msg(9000, domain), 9000, &callback));
    }

    #[test]
    fn inactive_sessions_keep_only_blank_heartbeats_until_disconnect() {
        let mut gate = Gate::default();
        let events = RefCell::new(Vec::new());
        let callback = |e: BrowserEvent| {
            events.borrow_mut().push((e.host, e.disconnected));
            true
        };
        assert!(gate.accept(0, 10, true, msg(100, None), 100, &callback));
        for (at, active) in [(101, false), (102, true), (103, false)] {
            let m = msg(at, Some("synthetic.example")).for_session(active);
            assert!(gate.accept(0, 10, false, m, at, &callback));
            assert_eq!(events.borrow().last().unwrap().0.is_some(), active);
        }
        gate.clear(0, 10, 104, &callback);
        assert_eq!(events.borrow().last(), Some(&(None, true)));
    }

    #[test]
    fn bounded_replay_cache_expires_and_rejects_unknown_connections() {
        let mut gate = Gate::default();
        for pid in 1..=16 {
            assert!(gate.accept(0, pid, true, msg(50, None), 50, &|_| true));
        }
        assert!(!gate.accept(0, 17, true, msg(50, None), 50, &|_| true));
        let next = 51 + FRESH_MS;
        assert!(!gate.accept(0, 1, false, msg(next, Some("foo.example")), next, &|_| true));
        assert!(gate.accept(0, 17, true, msg(next, None), next, &|_| true));
        assert_eq!(gate.recent.len(), 1);
    }
}
