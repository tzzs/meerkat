//! Unelevated half. Only the local PID reaches ShellExecuteExW. The request
//! goes to exactly the new child, after Windows finishes its consent UI.
use super::*;
use std::{
    io::Read,
    os::windows::io::OwnedHandle,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Security::*,
    Storage::FileSystem::*,
    System::{Pipes::*, Threading::*},
};

fn checked_helper(expected: &[u8]) -> Result<(std::path::PathBuf, File)> {
    let own = unsafe { GetCurrentProcess() };
    let token = peer::token(own, TOKEN_QUERY)?;
    require(
        peer::token_number(token.as_raw_handle(), TokenElevationType)?
            == TokenElevationTypeLimited as u32,
    )?;
    peer::matches_image(own, own, HOST)?;
    let path = peer::installed(own, &FOLDERID_ProgramFiles, WORKER)?;
    let mut file = peer::locked(&path)?;
    let mut bytes = Vec::new();
    file.by_ref()
        .take(expected.len() as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Error::Denied)?;
    require(!expected.is_empty() && bytes == expected)?;
    Ok((path, file))
}

pub fn prepare(
    name: &str,
    wow32: bool,
    command: &str,
    enabled: bool,
    expected: &[u8],
) -> Option<Request> {
    let index = PROFILES
        .iter()
        .position(|p| p.name.eq_ignore_ascii_case(name))? as u8;
    checked_helper(expected).ok()?;
    let current = inspect(
        unsafe { GetCurrentProcess() },
        Target { index, wow32 },
        null_mut(),
    )
    .ok()?;
    (current.command == command && current.request.desired != enabled).then_some(current.request)
}

impl Request {
    pub fn revision(&self) -> String {
        self.revision.iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn launch(&self, desired: bool, expected: &[u8]) -> Result<()> {
        require(self.desired == desired)?;
        let (path, _locked) = checked_helper(expected)?;
        let own = unsafe { GetCurrentProcess() };
        let before = inspect(own, self.target, null_mut())?;
        if before.request != *self {
            return Err(Error::Changed);
        }
        let identity = before.identity;
        drop(before);
        let pid = std::process::id();
        let pipe = outbound(pid)?;
        // ShellExecuteEx may use STA shell extensions. Do not inherit the
        // COM apartment of a shared Tauri runtime worker.
        let child = std::thread::Builder::new()
            .spawn(move || {
                use windows_sys::Win32::System::Com::*;
                require(
                    unsafe {
                        CoInitializeEx(
                            null(),
                            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
                        )
                    } >= 0,
                )?;
                let result = elevate(&path, pid);
                unsafe { CoUninitialize() };
                result
            })
            .map_err(|_| Error::Denied)?
            .join()
            .map_err(|_| Error::Denied)??;
        send(pipe.as_raw_handle(), child.as_raw_handle(), &self.encode())?;
        let mut code = 0;
        require(
            unsafe { WaitForSingleObject(child.as_raw_handle(), 90000) } == WAIT_OBJECT_0
                && unsafe { GetExitCodeProcess(child.as_raw_handle(), &mut code) } != 0,
        )
        .map_err(|_| Error::Unknown)?;
        check_result(
            code,
            || {
                let after = inspect(own, self.target, null_mut())?;
                if after.identity != identity {
                    return Err(Error::Changed);
                }
                Ok(!after.request.desired)
            },
            desired,
        )
    }
}

fn check_result(code: u32, read: impl FnOnce() -> Result<bool>, desired: bool) -> Result<()> {
    match code {
        0 if read()? == desired => Ok(()),
        0 | 11 => Err(Error::Changed),
        12 => Err(Error::Cancelled),
        13 => Err(Error::Unknown),
        _ => Err(Error::Denied),
    }
}

fn elevate(path: &Path, pid: u32) -> Result<OwnedHandle> {
    let verb = wide("runas");
    let args = wide(&pid.to_string());
    let dir = wide(path.parent().and_then(Path::to_str).ok_or(Error::Denied)?);
    let exe = wide(path.to_str().ok_or(Error::Denied)?);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: verb.as_ptr(),
        lpFile: exe.as_ptr(),
        lpParameters: args.as_ptr(),
        lpDirectory: dir.as_ptr(),
        nShow: 1,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        return Err(if unsafe { GetLastError() } == ERROR_CANCELLED {
            Error::Cancelled
        } else {
            Error::Denied
        });
    }
    peer::owned(info.hProcess)
}

fn outbound(pid: u32) -> Result<OwnedHandle> {
    peer::owned(unsafe {
        CreateNamedPipeW(
            peer::pipe(pid).as_ptr(),
            PIPE_ACCESS_OUTBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT,
            1,
            128,
            0,
            3000,
            null(),
        )
    })
}

fn send(pipe: HANDLE, process: HANDLE, bytes: &[u8; PACKET]) -> Result<()> {
    let start = Instant::now();
    loop {
        // PIPE_NOWAIT may report success when merely listening.
        let connected = unsafe { ConnectNamedPipe(pipe, null_mut()) };
        if connected == 0 && unsafe { GetLastError() } == ERROR_PIPE_CONNECTED {
            break;
        }
        require(
            start.elapsed() < Duration::from_secs(4)
                && unsafe { WaitForSingleObject(process, 20) } == WAIT_TIMEOUT,
        )?;
    }
    let mut peer = 0;
    require(
        unsafe { GetNamedPipeClientProcessId(pipe, &mut peer) } != 0
            && peer != 0
            && peer == unsafe { GetProcessId(process) },
    )?;
    let mut sent = 0;
    require(
        unsafe { WriteFile(pipe, bytes.as_ptr(), PACKET as u32, &mut sent, null_mut()) } != 0
            && sent as usize == PACKET,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancelled_denied_changed_and_readback() {
        assert_eq!(check_result(12, || panic!(), true), Err(Error::Cancelled));
        assert_eq!(check_result(10, || panic!(), true), Err(Error::Denied));
        assert_eq!(check_result(0, || Ok(false), true), Err(Error::Changed));
        assert_eq!(check_result(0, || Ok(true), true), Ok(()));
    }

    #[test]
    fn local_pipe_sends_only_one_fixed_size_request_to_verified_peer() {
        let pid = std::process::id();
        let pipe = outbound(pid).unwrap();
        assert!(outbound(pid).is_err());
        let request = Request {
            target: Target {
                index: 0,
                wow32: false,
            },
            desired: true,
            revision: [7; 32],
        };
        let reader = std::thread::spawn(move || {
            let input = peer::connect(pid).unwrap();
            peer::receive(input.as_raw_handle(), unsafe { GetCurrentProcess() })
        });
        send(
            pipe.as_raw_handle(),
            unsafe { GetCurrentProcess() },
            &request.encode(),
        )
        .unwrap();
        assert_eq!(reader.join().unwrap(), Ok(request));
    }

    #[test]
    fn inaccessible_or_untrusted_items_cannot_route_to_elevation() {
        for name in [
            "System",
            "Meerkat",
            "SecurityHealth",
            "Script",
            "Driver",
            "Service",
        ] {
            assert!(prepare(name, false, "placeholder", false, &[]).is_none());
        }
        assert!(checked_helper(&[]).is_err());
    }
}
