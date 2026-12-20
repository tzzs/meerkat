//! One instantaneous sample on Windows 10+. The caller drops gaps across
//! suspend/resume. Executable names group apps; only the independent browser
//! host's verified PID can associate a domain with a sample.
use std::collections::HashMap;
use std::hash::BuildHasher;
use std::mem::{size_of, size_of_val};

use crate::metrics::grouping::NameCache;
use windows_sys::Win32::{
    Storage::FileSystem::GetDriveTypeW, System::WindowsProgramming::DRIVE_FIXED,
};

use windows::core::{Owned, PWSTR};
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::Security::{
    EqualSid, GetTokenInformation, TokenUser, PSID, SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER,
};
use windows::Win32::System::RemoteDesktop::{
    ProcessIdToSessionId, WTSActive, WTSClientProtocolType, WTSFreeMemory,
    WTSGetActiveConsoleSessionId, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
    WTS_INFO_CLASS, WTS_PROTOCOL_TYPE_CONSOLE, WTS_SESSIONSTATE_UNLOCK,
};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken,
    QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetSystemMetrics,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SM_REMOTECONTROL, SM_REMOTESESSION,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Focus {
    pub pid: u32,
    pub app: String,
}

// The caller must match the WTS information class to its documented output type.
unsafe fn session_info<T: Copy>(session: u32, class: WTS_INFO_CLASS) -> Option<T> {
    let mut ptr = PWSTR::null();
    let mut bytes = 0;
    unsafe {
        WTSQuerySessionInformationW(None, session, class, &mut ptr, &mut bytes).ok()?;
        if ptr.is_null() {
            return None;
        }
        let result = (bytes as usize >= size_of::<T>()).then(|| ptr.0.cast::<T>().read_unaligned());
        WTSFreeMemory(ptr.0.cast());
        result
    }
}

fn local_unlocked(session: u32, protocol: u16, info: &WTSINFOEXW) -> bool {
    if session == 0
        || session == u32::MAX
        || u32::from(protocol) != WTS_PROTOCOL_TYPE_CONSOLE
        || info.Level != 1
    {
        return false;
    }
    // Only level 1 defines this union member. Unknown lock flags are ineligible.
    let state = unsafe { &info.Data.WTSInfoExLevel1 };
    state.SessionId == session
        && state.SessionState == WTSActive
        && state.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
}

fn recent_input(now: u32, last: u32) -> bool {
    // Both Win32 millisecond counters wrap after ~49.7 days. No input content is read.
    last != 0 && now.wrapping_sub(last) < 60_000
}

fn process_session(pid: u32) -> Option<u32> {
    let mut id = 0;
    unsafe { ProcessIdToSessionId(pid, &mut id).ok()? };
    Some(id)
}

fn active_console() -> Option<u32> {
    let mut input = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        let session = process_session(GetCurrentProcessId())?;
        if session == 0
            || session == u32::MAX
            || session != WTSGetActiveConsoleSessionId()
            || GetSystemMetrics(SM_REMOTESESSION) != 0
            || GetSystemMetrics(SM_REMOTECONTROL) != 0
            || !GetLastInputInfo(&mut input).as_bool()
            || !recent_input(GetTickCount(), input.dwTime)
        {
            return None;
        }
        let protocol = session_info::<u16>(session, WTSClientProtocolType)?;
        let info = session_info::<WTSINFOEXW>(session, WTSSessionInfoEx)?;
        local_unlocked(session, protocol, &info).then_some(session)
    }
}

// TOKEN_USER and the variable-length SID pointed to by it occupy the same buffer.
// Keep both aligned buffers in place through EqualSid. A Run As window may share
// our session without belonging to our account.
fn same_user(process: HANDLE) -> Option<()> {
    const WORDS: usize = (size_of::<TOKEN_USER>() + SECURITY_MAX_SID_SIZE as usize).div_ceil(8);
    let mut buffers = [[0_u64; WORDS]; 2];
    let mut sids = [PSID::default(); 2];
    unsafe {
        for (i, handle) in [GetCurrentProcess(), process].into_iter().enumerate() {
            let mut token = HANDLE::default();
            OpenProcessToken(handle, TOKEN_QUERY, &mut token).ok()?;
            let token = Owned::new(token);
            let mut bytes = 0;
            let buf = &mut buffers[i];
            GetTokenInformation(
                *token,
                TokenUser,
                Some(buf.as_mut_ptr().cast()),
                size_of_val(buf) as u32,
                &mut bytes,
            )
            .ok()?;
            if (bytes as usize) < size_of::<TOKEN_USER>() {
                return None;
            }
            sids[i] = (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        }
        EqualSid(sids[0], sids[1]).ok()
    }
}

fn window_pid(hwnd: HWND) -> Option<u32> {
    let mut pid = 0;
    let thread = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (thread != 0 && pid != 0).then_some(pid)
}

fn app_name(image: &[u16]) -> Option<String> {
    // Decode only the final component. The full path never leaves this module.
    let leaf = image.rsplit(|&ch| ch == b'\\' as u16).next()?;
    let app = String::from_utf16(leaf).ok()?.to_lowercase();
    if app.len() <= 4
        || !app.ends_with(".exe")
        || app.contains([':', '/'])
        || app.chars().any(char::is_control)
        || matches!(
            app.as_str(),
            "lockapp.exe"
                | "logonui.exe"
                | "winlogon.exe"
                | "consent.exe"
                | "sihost.exe"
                | "shellexperiencehost.exe"
                | "shellhost.exe"
                | "startmenuexperiencehost.exe"
                | "searchhost.exe"
                | "searchapp.exe"
                | "searchui.exe"
                | "textinputhost.exe"
                | "widgets.exe"
        )
    {
        return None;
    }
    Some(app)
}

fn file_explorer(class: &[u16]) -> bool {
    class.iter().copied().eq("CabinetWClass".encode_utf16())
        || class.iter().copied().eq("ExploreWClass".encode_utf16())
}

// The peer has already authenticated the browser and its user, so the
// preflight needs only the current console and foreground window owner.
pub fn browser_active(pid: u32) -> bool {
    active_console().is_some()
        && unsafe {
            let hwnd = GetForegroundWindow();
            !hwnd.is_invalid()
                && IsWindowVisible(hwnd).as_bool()
                && !IsIconic(hwnd).as_bool()
                && window_pid(hwnd) == Some(pid)
        }
}

// Version strings are publisher-controlled. Reject paths, resource references,
// executable names, malformed text and directional overrides before caching.
pub(super) fn clean_name(raw: &str) -> Option<&str> {
    let name = raw.trim();
    (!name.is_empty()
        && name.len() <= 384
        && !name.starts_with('@')
        && !name.to_ascii_lowercase().ends_with(".exe")
        && !name.contains(['\\', '/', '\u{fffd}'])
        && !name.chars().any(|c| c.is_control() || matches!(c,
            '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
        && name.chars().any(char::is_alphanumeric))
        .then_some(name)
}

fn describe(path: &str) -> Option<String> {
    // Do not open UNC, device or mapped network paths to fetch metadata.
    let letter = *path.as_bytes().first()?;
    if !letter.is_ascii_alphabetic() || !path[1..].starts_with(":\\") {
        return None;
    }
    let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
    if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
        return None;
    }
    // Reuse the monitor's FileDescription reader but drop its path-keyed cache
    // immediately. Across samples we retain only opaque, in-memory keys.
    NameCache::default().describe(path)
}

#[derive(Default)]
pub struct Descriptions {
    cached: HashMap<u64, Option<String>>,
}

impl Descriptions {
    fn lookup(
        &mut self,
        pid: u32,
        path: &[u16],
        read: impl FnOnce(&str) -> Option<String>,
    ) -> Option<String> {
        let key = self.cached.hasher().hash_one((pid, path));
        if let Some(hit) = self.cached.get(&key) {
            return hit.clone();
        }
        let label = String::from_utf16(path)
            .ok()
            .and_then(|p| read(&p))
            .as_deref()
            .and_then(clean_name)
            .map(str::to_owned);
        if self.cached.len() >= 256 {
            self.cached.clear();
        }
        self.cached.insert(key, label.clone());
        label
    }
}

// The deferred lookup is only invoked for a credited interval. The timeline
// never receives a path, and missing metadata cannot interrupt foreground time.
pub fn foreground() -> Option<(Focus, impl FnOnce(&mut Descriptions) -> Option<String>)> {
    let session = active_console()?;
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid()
            || hwnd == GetDesktopWindow()
            || hwnd == GetShellWindow()
            || !IsWindowVisible(hwnd).as_bool()
            || IsIconic(hwnd).as_bool()
        {
            return None;
        }
        let pid = window_pid(hwnd)?;
        if process_session(pid)? != session {
            return None;
        }
        let process = Owned::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        same_user(*process)?;
        let mut path = [0_u16; 1024];
        let mut len = path.len() as u32;
        QueryFullProcessImageNameW(
            *process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        )
        .ok()?;
        let app = app_name(path.get(..len as usize)?)?;
        if app == "explorer.exe" {
            // Explorer also owns the desktop, taskbar and other shell windows.
            let mut class = [0_u16; 64];
            let len = GetClassNameW(hwnd, &mut class);
            if !file_explorer(class.get(..len as usize)?) {
                return None;
            }
        }
        // Keep the process handle open through the second window/owner check.
        if hwnd != GetForegroundWindow()
            || pid != window_pid(hwnd)?
            || session != WTSGetActiveConsoleSessionId()
        {
            return None;
        }
        Some((Focus { pid, app }, move |names: &mut Descriptions| {
            names.lookup(pid, &path[..len as usize], describe)
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::RemoteDesktop::{
        WTSDisconnected, WTSINFOEX_LEVEL1_W, WTSINFOEX_LEVEL_W, WTS_PROTOCOL_TYPE_RDP,
        WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNKNOWN,
    };

    #[test]
    fn only_an_active_unlocked_matching_console_qualifies() {
        let eligible = |session, protocol, level, state, flag: u32| {
            let info = WTSINFOEXW {
                Level: level,
                Data: WTSINFOEX_LEVEL_W {
                    WTSInfoExLevel1: WTSINFOEX_LEVEL1_W {
                        SessionId: 3,
                        SessionState: state,
                        SessionFlags: flag as i32,
                        ..Default::default()
                    },
                },
            };
            local_unlocked(session, protocol, &info)
        };
        let unlocked = WTS_SESSIONSTATE_UNLOCK;
        assert!(eligible(3, 0, 1, WTSActive, unlocked));
        assert!(!eligible(4, 0, 1, WTSActive, unlocked));
        assert!(!eligible(
            3,
            WTS_PROTOCOL_TYPE_RDP as u16,
            1,
            WTSActive,
            unlocked
        ));
        assert!(!eligible(3, u16::MAX, 1, WTSActive, unlocked));
        assert!(!eligible(3, 0, 2, WTSActive, unlocked));
        assert!(!eligible(3, 0, 1, WTSDisconnected, unlocked));
        assert!(!eligible(3, 0, 1, WTSActive, WTS_SESSIONSTATE_LOCK));
        assert!(!eligible(3, 0, 1, WTSActive, WTS_SESSIONSTATE_UNKNOWN));
    }

    #[test]
    fn idle_boundary_and_tick_wrap() {
        assert!(recent_input(60_000, 1));
        assert!(!recent_input(60_001, 1));
        assert!(!recent_input(50, 0));
        assert!(!recent_input(50, 51));
        assert!(recent_input(100, u32::MAX - 10));
        assert!(!recent_input(100, u32::MAX - 60_000));
    }

    // Read only a stock Windows binary's static version resource. This does
    // not start it, query running programs, or inspect any user's activity.
    #[test]
    fn version_description_from_windows_system_file_is_usable() {
        let file = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("cmd.exe");
        let text = describe(file.to_str().unwrap()).expect("Windows file description");
        assert!(clean_name(&text).is_some());
    }

    #[test]
    fn descriptions_cache_misses_and_hits_without_aliasing_reused_pids() {
        let mut names = Descriptions::default();
        let first = r"C:\Fixture A\editor.exe"
            .encode_utf16()
            .collect::<Vec<_>>();
        let other = r"C:\Fixture B\editor.exe"
            .encode_utf16()
            .collect::<Vec<_>>();
        assert_eq!(
            names
                .lookup(7, &first, |_| Some("  文本编辑器  ".into()))
                .as_deref(),
            Some("文本编辑器")
        );
        assert_eq!(
            names
                .lookup(7, &first, |_| panic!("second read"))
                .as_deref(),
            Some("文本编辑器")
        );
        assert_eq!(names.lookup(7, &other, |_| None), None);
        assert_eq!(names.lookup(7, &other, |_| panic!("second read")), None);
        assert_eq!(
            names
                .lookup(8, &first, |_| Some("Different".into()))
                .as_deref(),
            Some("Different")
        );
        assert_eq!(names.lookup(9, &[0xd800], |_| panic!("not a path")), None);
        assert!(describe(r"\\server\share\never-open.exe").is_none());
        for invalid in [
            "",
            " ",
            "7z.EXE",
            r"C:\Fixture\App.exe",
            "https://invalid",
            "@resource",
            "\u{fffd}",
            "ok\u{202e}bad",
            "bad\nname",
            &"X".repeat(385),
        ] {
            assert!(clean_name(invalid).is_none(), "{invalid:?}");
        }
    }

    #[test]
    fn only_basename_and_no_system_shell() {
        let name = |p: &str| app_name(&p.encode_utf16().collect::<Vec<_>>());
        assert_eq!(
            name(r"C:\Example\Chrome.EXE").as_deref(),
            Some("chrome.exe")
        );
        assert_eq!(
            name(r"C:\Example\msEDGE.exe").as_deref(),
            Some("msedge.exe")
        );
        for invalid in [
            "",
            "LockApp.exe",
            "ShellExperienceHost.EXE",
            "StartMenuExperienceHost.exe",
            "SearchHost.exe",
            "path/app.exe",
            "bad\0.exe",
            "menu.dll",
        ] {
            assert_eq!(name(invalid), None);
        }
        assert_eq!(app_name(&[0xd800]), None);
        let explorer = |c: &str| file_explorer(&c.encode_utf16().collect::<Vec<_>>());
        assert!(explorer("CabinetWClass"));
        assert!(explorer("ExploreWClass"));
        for shell in [
            "",
            "Progman",
            "WorkerW",
            "Shell_TrayWnd",
            "Shell_SecondaryTrayWnd",
        ] {
            assert!(!explorer(shell));
        }
    }
}
