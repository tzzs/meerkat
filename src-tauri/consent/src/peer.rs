use super::*;
use std::{
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{FromRawHandle, OwnedHandle},
    },
    path::PathBuf,
};
use windows_sys::{
    core::GUID,
    Win32::{
        Security::*,
        Storage::FileSystem::*,
        System::{Com::CoTaskMemFree, Threading::*},
    },
};

pub fn owned(raw: HANDLE) -> Result<OwnedHandle> {
    require(!raw.is_null() && raw != INVALID_HANDLE_VALUE)?;
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub fn pipe(pid: u32) -> Vec<u16> {
    wide(&format!(r"\\.\pipe\Meerkat.Startup.{pid}"))
}

pub fn installed(caller: HANDLE, folder: &GUID, suffix: &str) -> Result<PathBuf> {
    let mut location = null_mut();
    require(
        unsafe { SHGetKnownFolderPath(folder, 0, null_mut(), &mut location) } == 0
            && !location.is_null(),
    )?;
    let root = unsafe {
        let mut len = 0;
        while *location.add(len) != 0 {
            len += 1;
        }
        let value = String::from_utf16(std::slice::from_raw_parts(location, len));
        CoTaskMemFree(location.cast());
        value.map_err(|_| Error::Denied)?
    };
    let path = Path::new(&root).join(suffix);
    require(
        matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_))),
    )?;
    for part in path.ancestors().take_while(|p| p.parent().is_some()) {
        let meta = part.symlink_metadata().map_err(|_| Error::Denied)?;
        require(meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)?;
        check_acl(caller, part, meta.is_dir())?;
    }
    Ok(path)
}

pub fn locked(path: &Path) -> Result<File> {
    File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| Error::Denied)
}

pub fn matches_image(caller: HANDLE, process: HANDLE, file: &str) -> Result<()> {
    let expected = installed(caller, &FOLDERID_ProgramFiles, file)?;
    let mut buf = [0u16; 1024];
    let mut n = buf.len() as u32;
    require(unsafe { QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut n) } != 0)?;
    let actual = String::from_utf16(&buf[..n as usize]).map_err(|_| Error::Denied)?;
    require(actual.eq_ignore_ascii_case(expected.to_str().ok_or(Error::Denied)?))
}

pub fn token(process: HANDLE, access: u32) -> Result<OwnedHandle> {
    let mut token = null_mut();
    require(unsafe { OpenProcessToken(process, access, &mut token) } != 0)?;
    owned(token)
}

pub fn token_number(token: HANDLE, field: i32) -> Result<u32> {
    let (mut value, mut len) = (0u32, 0);
    require(
        unsafe { GetTokenInformation(token, field, (&mut value as *mut u32).cast(), 4, &mut len) }
            != 0
            && len == 4,
    )?;
    Ok(value)
}

// Check the *unelevated* caller's effective rights, including replacement
// through a parent directory. Do this before requesting consent.
fn check_acl(caller: HANDLE, path: &Path, directory: bool) -> Result<()> {
    use windows_sys::Win32::Security::Authorization::*;
    let mut sd = null_mut();
    let name = wide(path.to_str().ok_or(Error::Denied)?);
    require(
        unsafe {
            GetNamedSecurityInfoW(
                name.as_ptr(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                &mut sd,
            )
        } == ERROR_SUCCESS
            && !sd.is_null(),
    )?;
    let mapping = GENERIC_MAPPING {
        GenericRead: FILE_GENERIC_READ,
        GenericWrite: FILE_GENERIC_WRITE,
        GenericExecute: FILE_GENERIC_EXECUTE,
        GenericAll: FILE_ALL_ACCESS,
    };
    let mutation = DELETE
        | WRITE_OWNER
        | WRITE_DAC
        | FILE_WRITE_DATA
        | FILE_APPEND_DATA
        | if directory { FILE_DELETE_CHILD } else { 0 };
    reject_mutable(caller, sd, mapping, mutation)
}

pub fn registry_acl(caller: HANDLE, key: HKEY) -> Result<()> {
    use windows_sys::Win32::Security::Authorization::*;
    let mut sd = null_mut();
    require(
        unsafe {
            GetSecurityInfo(
                key,
                SE_REGISTRY_KEY,
                OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
                &mut sd,
            )
        } == ERROR_SUCCESS
            && !sd.is_null(),
    )?;
    let mapping = GENERIC_MAPPING {
        GenericRead: KEY_READ,
        GenericWrite: KEY_WRITE,
        GenericExecute: KEY_EXECUTE,
        GenericAll: KEY_ALL_ACCESS,
    };
    reject_mutable(
        caller,
        sd,
        mapping,
        DELETE | WRITE_OWNER | WRITE_DAC | KEY_SET_VALUE | KEY_CREATE_SUB_KEY | KEY_CREATE_LINK,
    )
}

fn reject_mutable(
    caller: HANDLE,
    sd: PSECURITY_DESCRIPTOR,
    mapping: GENERIC_MAPPING,
    mutation: u32,
) -> Result<()> {
    struct Descriptor(PSECURITY_DESCRIPTOR);
    impl Drop for Descriptor {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
    let _free = Descriptor(sd);
    const MAXIMUM_ALLOWED: u32 = 0x02000000;
    let token = token(caller, TOKEN_DUPLICATE | TOKEN_QUERY)?;
    let mut duplicate = null_mut();
    require(
        unsafe {
            DuplicateToken(
                token.as_raw_handle(),
                SecurityIdentification,
                &mut duplicate,
            )
        } != 0,
    )?;
    let impersonation = owned(duplicate)?;
    let mut privileges = [0usize; 128];
    let mut size = size_of_val(&privileges) as u32;
    let (mut granted, mut allowed) = (0, 0);
    let ok = unsafe {
        AccessCheck(
            sd,
            impersonation.as_raw_handle(),
            MAXIMUM_ALLOWED,
            &mapping,
            privileges.as_mut_ptr().cast(),
            &mut size,
            &mut granted,
            &mut allowed,
        )
    };
    require(ok != 0 && allowed != 0 && granted & mutation == 0)
}

#[cfg(any(test, not(feature = "launcher")))]
use std::time::{Duration, Instant};
#[cfg(any(test, not(feature = "launcher")))]
use windows_sys::Win32::System::Pipes::*;
#[cfg(any(test, not(feature = "launcher")))]
pub fn connect(pid: u32) -> Result<OwnedHandle> {
    // Never let the server impersonate an elevated pipe client.
    let pipe = peer::owned(unsafe {
        CreateFileW(
            peer::pipe(pid).as_ptr(),
            GENERIC_READ,
            0,
            null(),
            OPEN_EXISTING,
            SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
            null_mut(),
        )
    })?;
    let mut server = 0;
    require(
        unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server) } != 0
            && server == pid,
    )?;
    Ok(pipe)
}

#[cfg(any(test, not(feature = "launcher")))]
pub fn receive(pipe: HANDLE, host: HANDLE) -> Result<Request> {
    let start = Instant::now();
    loop {
        let mut available = 0;
        require(
            unsafe { PeekNamedPipe(pipe, null_mut(), 0, null_mut(), &mut available, null_mut()) }
                != 0,
        )?;
        if available != 0 {
            require(available as usize == PACKET)?;
            break;
        }
        require(
            start.elapsed() < Duration::from_secs(4)
                && unsafe { WaitForSingleObject(host, 20) } == WAIT_TIMEOUT,
        )?;
    }
    let mut packet = [0; PACKET];
    let mut n = 0;
    require(
        unsafe { ReadFile(pipe, packet.as_mut_ptr(), PACKET as u32, &mut n, null_mut()) } != 0
            && n as usize == PACKET,
    )?;
    Request::decode(&packet)
}
