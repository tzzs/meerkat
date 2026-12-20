//! Standalone Windows worker. No Tauri, elevation API, backup ledger, arbitrary
//! key, executable path, child command or persistent listener.
use super::*;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use windows_sys::Win32::{
    Security::*,
    Storage::FileSystem::*,
    System::{LibraryLoader::*, Threading::*},
};

pub fn run() -> Result<()> {
    require(unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) } != 0)?;
    let pid = parse_pid(
        std::env::args_os()
            .skip(1)
            .map(|s| s.into_string().unwrap_or_default()),
    )?;
    let own = unsafe { GetCurrentProcess() };
    let parent = peer::owned(unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    })?;
    let host = parent.as_raw_handle();
    verify_user(host, own)?;
    peer::matches_image(host, host, HOST)?;
    peer::matches_image(host, own, WORKER)?;
    let pipe = peer::connect(pid)?;
    let request = peer::receive(pipe.as_raw_handle(), host)?;
    if inspect(host, request.target, null_mut())?.request != request {
        return Err(Error::Changed);
    }
    confirm(&request)?;
    let tx =
        peer::owned(unsafe { CreateTransaction(null_mut(), null_mut(), 0, 0, 0, 10000, null()) })?;
    let current = inspect(host, request.target, tx.as_raw_handle())?;
    let ticks = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Error::Denied)?
        .as_nanos()
        / 100
        + 116444736000000000;
    let next = transition(&request, &current.request, ticks as u64)?;
    let name = wide(request.target.profile()?.name);
    // Transacted handles are opened on existing keys only. No early return
    // commits. Closing the transaction rolls back conflicts and partial writes.
    require(unsafe { WaitForSingleObject(host, 0) } == WAIT_TIMEOUT)?;
    require(
        unsafe {
            RegSetValueExW(
                current.approval.0,
                name.as_ptr(),
                0,
                REG_BINARY,
                next.as_ptr(),
                12,
            )
        } == ERROR_SUCCESS,
    )?;
    require(
        current
            .approval
            .value(request.target.profile()?, REG_BINARY)?
            == next,
    )?;
    require(unsafe { CommitTransaction(tx.as_raw_handle()) } != 0)?;
    Ok(())
}

// UAC names the program, not the operation. Show a trusted, fixed-string
// confirmation and expire it without holding a transaction or a startup lock.
fn confirm(request: &Request) -> Result<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let name = request.target.profile()?.name;
    let view = if request.target.wow32 { 32 } else { 64 };
    let (cn, en) = if request.desired {
        ("启用", "Enable")
    } else {
        ("禁用", "Disable")
    };
    let body=wide(&format!("{cn} {name} 的开机启动？\n所有用户 · {view} 位\n\n{en} {name} at sign-in for all users ({view}-bit)?"));
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let button = unsafe {
            MessageBoxW(
                null_mut(),
                body.as_ptr(),
                wide("Meerkat").as_ptr(),
                MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION | MB_SETFOREGROUND,
            )
        };
        let _ = tx.send(button);
    });
    match rx.recv_timeout(Duration::from_secs(60)) {
        Ok(IDYES) => Ok(()),
        Ok(0) => Err(Error::Denied),
        _ => Err(Error::Cancelled),
    }
}

fn parse_pid(mut args: impl Iterator<Item = String>) -> Result<u32> {
    let s = args.next().ok_or(Error::Denied)?;
    let pid: u32 = s.parse().map_err(|_| Error::Denied)?;
    require(pid != 0 && s == pid.to_string() && args.next().is_none())?;
    Ok(pid)
}

fn transition(request: &Request, fresh: &Request, ticks: u64) -> Result<[u8; 12]> {
    if request != fresh {
        return Err(Error::Changed);
    }
    let mut next = [0; 12];
    next[0] = if request.desired { 2 } else { 3 };
    if !request.desired {
        next[4..].copy_from_slice(&ticks.to_le_bytes());
    }
    require(state(&next)? == request.desired)?;
    Ok(next)
}

fn verify_user(host: HANDLE, own: HANDLE) -> Result<()> {
    let a = peer::token(host, TOKEN_QUERY)?;
    let b = peer::token(own, TOKEN_QUERY)?;
    let (a, b) = (a.as_raw_handle(), b.as_raw_handle());

    // TOKEN_USER contains a pointer into the supplied, pointer-aligned buffer.
    // Neither buffer may move until EqualSid returns.
    let mut users = [[0usize; 64]; 2];
    for (token, buf) in [a, b].into_iter().zip(&mut users) {
        let mut len = 0;
        require(
            unsafe {
                GetTokenInformation(
                    token,
                    TokenUser,
                    buf.as_mut_ptr().cast(),
                    size_of_val(buf) as u32,
                    &mut len,
                )
            } != 0,
        )?;
    }
    unsafe {
        let sid = |idx: usize| (*users[idx].as_ptr().cast::<TOKEN_USER>()).User.Sid;
        same_user_session(
            EqualSid(sid(0), sid(1)) != 0,
            peer::token_number(a, TokenSessionId)?,
            peer::token_number(b, TokenSessionId)?,
            peer::token_number(a, TokenElevationType)?,
            peer::token_number(b, TokenElevationType)?,
        )
    }
}

fn same_user_session(
    same_sid: bool,
    caller_session: u32,
    worker_session: u32,
    caller_kind: u32,
    worker_kind: u32,
) -> Result<()> {
    require(
        same_sid
            && caller_session != 0
            && caller_session == worker_session
            && caller_kind == TokenElevationTypeLimited as u32
            && worker_kind == TokenElevationTypeFull as u32,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cross_user_session_zero_and_unexpected_tokens_are_rejected() {
        let limited = TokenElevationTypeLimited as u32;
        let full = TokenElevationTypeFull as u32;
        assert!(same_user_session(true, 1, 1, limited, full).is_ok());
        assert!(same_user_session(false, 1, 1, limited, full).is_err());
        assert!(same_user_session(true, 1, 2, limited, full).is_err());
        assert!(same_user_session(true, 0, 0, limited, full).is_err());
        assert!(same_user_session(true, 1, 1, full, full).is_err());
        assert!(same_user_session(true, 1, 1, limited, limited).is_err());
    }

    #[test]
    fn only_a_single_canonical_pid_is_accepted() {
        for invalid in [
            "",
            "0",
            "+2",
            "01",
            "1 a",
            "-3",
            "cmd",
            "C:\\x.exe",
            "4294967296",
        ] {
            assert!(parse_pid([invalid.to_string()].into_iter()).is_err());
        }
        assert!(parse_pid(["3".into(), "enable".into()].into_iter()).is_err());
        assert_eq!(parse_pid(["42".into()].into_iter()), Ok(42));
    }

    #[test]
    fn stale_or_redirected_request_cannot_commit() {
        let request = Request {
            target: Target {
                index: 0,
                wow32: false,
            },
            desired: false,
            revision: [9; 32],
        };
        let mut fresh = request.clone();
        for index in [1, 2, 3, 4, 35] {
            let mut bytes = request.encode();
            bytes[index] ^= 1;
            assert_eq!(
                transition(&request, &Request::decode(&bytes).unwrap(), 42),
                Err(Error::Changed)
            );
        }
        assert_eq!(
            transition(&request, &fresh, 42).unwrap(),
            [3, 0, 0, 0, 42, 0, 0, 0, 0, 0, 0, 0]
        );
        fresh.desired = true;
        assert_eq!(
            transition(&fresh, &fresh, 42).unwrap(),
            [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
        );
    }
}
