//! The Win32 side of icon extraction. Every owned handle is released by a guard, every
//! borrowed one is only read, and COM is owned by the thread that runs this code.

use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, GetLastError, HWND, LPARAM, SIZE, S_FALSE, S_OK,
    WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS,
    DeleteDC, DeleteObject, GetDIBits, GetObjectW, HBITMAP, HDC, HGDIOBJ, SelectObject,
};
use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize, IBindCtx};
use windows::Win32::UI::Shell::{
    ExtractIconExW, IShellItemImageFactory, SHCreateItemFromParsingName, SHFILEINFOW,
    SHGFI_ICON, SHGFI_LARGEICON, SHGFI_SMALLICON, SHGetFileInfoW, SIIGBF_BIGGERSIZEOK,
    SIIGBF_ICONONLY,
};
#[cfg(any(target_arch = "aarch64", target_arch = "arm64ec", target_arch = "x86_64"))]
use windows::Win32::UI::WindowsAndMessaging::GetClassLongPtrW;
use windows::Win32::UI::WindowsAndMessaging::{
    DI_NORMAL, DestroyIcon, DrawIconEx, GCLP_HICON, GCLP_HICONSM, GetIconInfo,
    GetWindowThreadProcessId, HICON, ICONINFO, ICON_BIG, ICON_SMALL, ICON_SMALL2,
    SMTO_ABORTIFHUNG, SMTO_BLOCK, SendMessageTimeoutW, WM_GETICON,
};
use windows::core::PCWSTR;

use super::IconPng;
use super::key::IconKey;
use super::plan::{self, IconSource, Resources, ShellTarget};

/// How long a foreign window may take to answer `WM_GETICON`. The window belongs to another
/// process and may be hung; the ladder must not inherit its hang.
const WINDOW_ICON_TIMEOUT_MS: u32 = 100;

pub(super) enum SourceResult {
    Found(IconPng),
    Refused(super::IconStatus),
    Nothing,
}

/// COM must already be initialised on this thread; the workers do it once for their lifetime,
/// and the inline path wraps this call in its own `ComGuard`.
pub(super) fn extract(key: &IconKey, pid: Option<u32>, window: Option<isize>) -> super::IconStatus {
    let exe = usable_path(Path::new(&key.exe));
    let exe = exe.as_ref();
    let window = window.filter(|hwnd| window_belongs(*hwnd, pid));
    let planned = match &key.package {
        Some(package) => plan::plan_package(exe, &package.aumid, window),
        None => match classify_resources(exe) {
            Ok(resources) => plan::plan_file(exe, resources, window),
            Err(status) => return status,
        },
    };

    let mut first_refusal = None;
    for source in &planned.sources {
        match run(source, key.edge.get()) {
            SourceResult::Found(png) => return super::IconStatus::Ok(png),
            SourceResult::Refused(status) => {
                if first_refusal.is_none() {
                    first_refusal = Some(status);
                }
            }
            SourceResult::Nothing => {}
        }
    }
    first_refusal.unwrap_or(planned.exhausted)
}

fn run(source: &IconSource<'_>, edge: u16) -> SourceResult {
    match source {
        IconSource::ShellImage(ShellTarget::AppsFolder(aumid)) => {
            shell_image(Path::new(&format!("shell:AppsFolder\\{aumid}")), edge)
        }
        IconSource::ShellImage(ShellTarget::File(backed)) => shell_image(backed.path(), edge),
        IconSource::IconResource(path) => icon_resource(path, edge),
        IconSource::ShellFileInfo(backed) => file_info(backed.path(), edge),
        IconSource::Window(hwnd) => window_icon(*hwnd, edge),
    }
}

/// A positive count is the only proof of an icon resource; zero is re-checked against the file
/// so an unreadable file is not reported as an iconless one.
fn classify_resources(exe: &Path) -> Result<Resources, super::IconStatus> {
    let wide = wide_path(exe);
    let count = unsafe { ExtractIconExW(PCWSTR(wide.as_ptr()), -1, None, None, 0) };
    if count > 0 {
        return Ok(Resources::Count(count));
    }
    match std::fs::File::open(exe) {
        Ok(_) => Ok(Resources::Count(0)),
        Err(error) => match error.kind() {
            std::io::ErrorKind::PermissionDenied => Ok(Resources::Denied),
            std::io::ErrorKind::NotFound => Err(super::IconStatus::PathMissing),
            _ => Ok(Resources::Unknown),
        },
    }
}

/// `IShellItemImageFactory` returns exactly the requested edge as a 32bpp bitmap whose alpha
/// lane is meaningful. That straight alpha is what keeps the icon's edges clean on the dark
/// theme, so it is carried into the PNG untouched.
fn shell_image(path: &Path, edge: u16) -> SourceResult {
    let wide = wide_path(path);
    let factory = unsafe {
        SHCreateItemFromParsingName::<_, _, IShellItemImageFactory>(
            PCWSTR(wide.as_ptr()),
            None::<&IBindCtx>,
        )
    };
    let factory = match factory {
        Ok(factory) => factory,
        Err(error) => return refused(error),
    };
    let bitmap = unsafe {
        factory.GetImage(
            SIZE {
                cx: i32::from(edge),
                cy: i32::from(edge),
            },
            SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK,
        )
    };
    let bitmap = match bitmap {
        Ok(bitmap) => BitmapGuard(bitmap),
        Err(error) => return refused(error),
    };
    decode_bitmap(bitmap.0)
}

/// Reads an `HBITMAP` back as top-down 32bpp pixels. `GetDIBits` may hand back an image larger
/// than asked for (`SIIGBF_BIGGERSIZEOK` allows that), so the bitmap's own extent is used.
fn decode_bitmap(bitmap: HBITMAP) -> SourceResult {
    let mut info = BITMAP::default();
    let copied = unsafe {
        GetObjectW(
            HGDIOBJ(bitmap.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut info as *mut BITMAP as *mut core::ffi::c_void),
        )
    };
    if copied != std::mem::size_of::<BITMAP>() as i32 || info.bmWidth <= 0 || info.bmHeight <= 0 {
        return SourceResult::Nothing;
    }
    let (width, height) = (info.bmWidth, info.bmHeight);
    let dc = DcGuard(unsafe { CreateCompatibleDC(None) });
    if dc.0.0.is_null() {
        return SourceResult::Nothing;
    }
    let mut header = bitmap_header(width, height);
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    let lines = unsafe {
        GetDIBits(
            dc.0,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr().cast()),
            &mut header,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 || !pixels.chunks_exact(4).any(|pixel| pixel[3] != 0) {
        return SourceResult::Nothing;
    }
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    match encode(pixels, width as u32, height as u32) {
        Some(png) => SourceResult::Found(png),
        None => SourceResult::Nothing,
    }
}

/// `ExtractIconExW` index 0, preferring the large icon and falling back to the small one. Both
/// handles are owned by the caller and destroyed here.
fn icon_resource(path: &Path, edge: u16) -> SourceResult {
    let wide = wide_path(path);
    let mut large = HICON(std::ptr::null_mut());
    let mut small = HICON(std::ptr::null_mut());
    let count = unsafe {
        ExtractIconExW(
            PCWSTR(wide.as_ptr()),
            0,
            Some(&mut large),
            Some(&mut small),
            1,
        )
    };
    if count == 0 {
        return SourceResult::Nothing;
    }
    let large = OwnedIcon(large);
    let small = OwnedIcon(small);
    for icon in [large.0, small.0] {
        if !icon.0.is_null() {
            if let Some(png) = render_hicon(icon, edge) {
                return SourceResult::Found(png);
            }
        }
    }
    SourceResult::Nothing
}

/// `SHGetFileInfoW` on a path the plan has proven carries resources. The icon it returns is
/// owned by the caller.
fn file_info(path: &Path, edge: u16) -> SourceResult {
    let wide = wide_path(path);
    let mut info = SHFILEINFOW::default();
    let size_class = if i32::from(edge) > small_icon_edge() {
        SHGFI_LARGEICON
    } else {
        SHGFI_SMALLICON
    };
    let returned = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | size_class,
        )
    };
    if returned == 0 {
        let error = unsafe { GetLastError() };
        return match error {
            ERROR_ACCESS_DENIED => SourceResult::Refused(super::IconStatus::PermissionDenied),
            ERROR_FILE_NOT_FOUND => SourceResult::Refused(super::IconStatus::PathMissing),
            _ => SourceResult::Nothing,
        };
    }
    if info.hIcon.0.is_null() {
        return SourceResult::Nothing;
    }
    let icon = OwnedIcon(info.hIcon);
    match render_hicon(icon.0, edge) {
        Some(png) => SourceResult::Found(png),
        None => SourceResult::Nothing,
    }
}

/// The last rung: the window's own icon, asked of the process that owns it. Both `WM_GETICON`
/// and the class long are borrowed handles belonging to that process, so nothing here may
/// destroy them. `SMTO_BLOCK` pairs with the timeout so a hung window cannot strand the worker.
fn window_icon(hwnd: isize, edge: u16) -> SourceResult {
    let window = HWND(hwnd as *mut core::ffi::c_void);
    for kind in [ICON_BIG, ICON_SMALL2, ICON_SMALL] {
        let mut answer = 0usize;
        let sent = unsafe {
            SendMessageTimeoutW(
                window,
                WM_GETICON,
                WPARAM(kind as usize),
                LPARAM(0),
                SMTO_ABORTIFHUNG | SMTO_BLOCK,
                WINDOW_ICON_TIMEOUT_MS,
                Some(&mut answer),
            )
        };
        if sent.0 != 0 && answer != 0 {
            if let Some(png) = render_hicon(HICON(answer as *mut core::ffi::c_void), edge) {
                return SourceResult::Found(png);
            }
        }
    }
    for index in [GCLP_HICON, GCLP_HICONSM] {
        let raw = class_icon(window, index);
        if raw != 0 {
            if let Some(png) = render_hicon(HICON(raw as *mut core::ffi::c_void), edge) {
                return SourceResult::Found(png);
            }
        }
    }
    SourceResult::Nothing
}

#[cfg(any(target_arch = "aarch64", target_arch = "arm64ec", target_arch = "x86_64"))]
fn class_icon(window: HWND, index: windows::Win32::UI::WindowsAndMessaging::GET_CLASS_LONG_INDEX) -> isize {
    unsafe { GetClassLongPtrW(window, index) as isize }
}

#[cfg(target_arch = "x86")]
fn class_icon(window: HWND, index: windows::Win32::UI::WindowsAndMessaging::GET_CLASS_LONG_INDEX) -> isize {
    use windows::Win32::UI::WindowsAndMessaging::GetClassLongW;
    unsafe { GetClassLongW(window, index) as isize }
}

fn window_belongs(hwnd: isize, pid: Option<u32>) -> bool {
    let Some(pid) = pid else {
        return true;
    };
    let mut owner = 0u32;
    unsafe { GetWindowThreadProcessId(HWND(hwnd as *mut core::ffi::c_void), Some(&mut owner)) };
    owner == pid
}

fn refused(error: windows::core::Error) -> SourceResult {
    // HRESULT_FROM_WIN32 codes, which is what the shell returns for a missing or protected file.
    const FILE_NOT_FOUND: i32 = 0x8007_0002u32 as i32;
    const ACCESS_DENIED: i32 = 0x8007_0005u32 as i32;
    match error.code().0 {
        FILE_NOT_FOUND => SourceResult::Refused(super::IconStatus::PathMissing),
        ACCESS_DENIED => SourceResult::Refused(super::IconStatus::PermissionDenied),
        _ => SourceResult::Nothing,
    }
}

/// Renders a borrowed or owned `HICON` through the black/white double draw. GDI cannot be
/// trusted for the alpha lane of an HICON, so the two fields recover it: the white draw adds
/// coverage, and the difference between them is the alpha.
fn render_hicon(icon: HICON, edge: u16) -> Option<IconPng> {
    let size = i32::from(edge);
    unsafe {
        let mut info = ICONINFO::default();
        if GetIconInfo(icon, &mut info).is_err() {
            return None;
        }
        let extent = icon_native_extent(&info);
        // Both bitmaps `GetIconInfo` returns are new handles; `DestroyIcon` does not free them.
        let _mask = BitmapGuard(info.hbmMask);
        let _color = BitmapGuard(info.hbmColor);
        if extent.is_none() {
            return None;
        }

        let dc = DcGuard(CreateCompatibleDC(None));
        if dc.0.0.is_null() {
            return None;
        }
        let header = bitmap_header(size, size);
        let byte_count = (size * size * 4) as usize;

        let mut dark_bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dark = CreateDIBSection(Some(dc.0), &header, DIB_RGB_COLORS, &mut dark_bits, None, 0)
            .ok()
            .map(BitmapGuard)?;
        if dark_bits.is_null() {
            return None;
        }
        let mut light_bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let light = CreateDIBSection(Some(dc.0), &header, DIB_RGB_COLORS, &mut light_bits, None, 0)
            .ok()
            .map(BitmapGuard)?;
        if light_bits.is_null() {
            return None;
        }

        if !paint(dc.0, dark.0, dark_bits.cast(), byte_count, icon, size, false)
            || !paint(dc.0, light.0, light_bits.cast(), byte_count, icon, size, true)
        {
            return None;
        }
        let dark_pixels = std::slice::from_raw_parts(dark_bits.cast::<u8>(), byte_count);
        let light_pixels = std::slice::from_raw_parts(light_bits.cast::<u8>(), byte_count);
        let rgba = compose(dark_pixels, light_pixels, size)?;
        encode(rgba, size as u32, size as u32)
    }
}

fn bitmap_header(width: i32, height: i32) -> BITMAPINFO {
    BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // A negative height asks for top-down rows, which is the order the PNG encoder gets.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0 as u32,
            ..Default::default()
        },
        ..Default::default()
    }
}

/// Paints one field with its background and draws the icon into it. The background is written
/// into the DIB's own bits, and the alpha lane is left at the zero GDI itself leaves, so the two
/// fields differ only in RGB, which is what `compose` solves against.
unsafe fn paint(
    dc: HDC,
    bitmap: HBITMAP,
    bits: *mut u8,
    byte_count: usize,
    icon: HICON,
    size: i32,
    white: bool,
) -> bool {
    if bits.is_null() {
        return false;
    }
    let value = if white { 255 } else { 0 };
    for lane in std::slice::from_raw_parts_mut(bits, byte_count).chunks_exact_mut(4) {
        lane[0] = value;
        lane[1] = value;
        lane[2] = value;
        lane[3] = 0;
    }
    let previous = SelectObject(dc, HGDIOBJ(bitmap.0));
    let drawn = DrawIconEx(dc, 0, 0, icon, size, size, 0, None, DI_NORMAL).is_ok();
    SelectObject(dc, previous);
    drawn
}

/// The edge the icon resource really has, used to reject a malformed icon. A monochrome icon
/// stacks its XOR and AND planes in one bitmap, so its mask is twice as tall as the image.
fn icon_native_extent(info: &ICONINFO) -> Option<(i32, i32)> {
    let candidate = if !info.hbmColor.0.is_null() {
        info.hbmColor
    } else {
        info.hbmMask
    };
    let mut bitmap = BITMAP::default();
    let copied = unsafe {
        GetObjectW(
            HGDIOBJ(candidate.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bitmap as *mut BITMAP as *mut core::ffi::c_void),
        )
    };
    if copied != std::mem::size_of::<BITMAP>() as i32 {
        return None;
    }
    let height = if info.hbmColor.0.is_null() {
        bitmap.bmHeight / 2
    } else {
        bitmap.bmHeight
    };
    if bitmap.bmWidth <= 0 || height <= 0 {
        return None;
    }
    Some((bitmap.bmWidth, height))
}

/// Recovers straight RGBA from the black-background and white-background renders.
///
/// `DrawIconEx` gives a premultiplied blend, so `dark = c * a` and
/// `light = c * a + 255 * (1 - a)`. Subtracting removes the unknown colour: the difference is
/// the coverage, and dividing the dark field by that coverage un-premultiplies it.
fn compose(dark: &[u8], light: &[u8], size: i32) -> Option<Vec<u8>> {
    let count = (size * size) as usize;
    if dark.len() < count * 4 || light.len() < count * 4 {
        return None;
    }
    let mut rgba = vec![0u8; count * 4];
    let mut any_covered = false;
    for index in 0..count {
        let offset = index * 4;
        let dark_lane = [
            dark[offset] as u16,
            dark[offset + 1] as u16,
            dark[offset + 2] as u16,
        ];
        let mut alpha = 0u16;
        for channel in 0..3 {
            let lift = (i32::from(light[offset + channel]) - i32::from(dark_lane[channel])).clamp(0, 255) as u16;
            alpha = alpha.max(255 - lift);
        }
        if alpha == 0 {
            continue;
        }
        any_covered = true;
        for channel in 0..3 {
            let colour = if alpha == 255 {
                dark_lane[channel].min(255) as u8
            } else {
                // Round, so a 50%-covered edge does not drift darker on every decode.
                ((dark_lane[channel] * 255 + alpha / 2) / alpha).min(255) as u8
            };
            rgba[offset + channel] = colour;
        }
        rgba[offset + 3] = alpha as u8;
        // GDI stores a 32bpp DIB as B, G, R, unused; the PNG wants R, G, B, A.
        rgba[offset..offset + 3].reverse();
    }
    if !any_covered {
        return None;
    }
    Some(rgba)
}

fn encode(rgba: Vec<u8>, width: u32, height: u32) -> Option<IconPng> {
    let image = image::RgbaImage::from_raw(width, height, rgba)?;
    let mut cursor = std::io::Cursor::new(Vec::new());
    image.write_to(&mut cursor, image::ImageFormat::Png).ok()?;
    Some(IconPng::from_vec(cursor.into_inner()))
}

fn small_icon_edge() -> i32 {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
    let edge = unsafe { GetSystemMetrics(SM_CXSMICON) };
    if edge > 0 {
        edge
    } else {
        16
    }
}

fn wide_path(path: &Path) -> Vec<u16> {
    path.to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect()
}

/// Strips the Win32 canonical prefix. `\\?\C:\...` becomes `C:\...`, and a canonical UNC path
/// `\\?\UNC\server\share` becomes `\\server\share`. The file APIs accept the prefixed form, but
/// `IShellItemImageFactory` rejects it with `E_INVALIDARG`, so every Win32 call above sees the
/// stripped spelling even though the cache key keeps the canonical one.
fn usable_path(path: &Path) -> std::borrow::Cow<'_, Path> {
    let Some(text) = path.to_str() else {
        return std::borrow::Cow::Borrowed(path);
    };
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return std::borrow::Cow::Owned(PathBuf::from(format!(r"\\{rest}")));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return std::borrow::Cow::Owned(PathBuf::from(rest));
    }
    std::borrow::Cow::Borrowed(path)
}

/// Initialises the calling thread's COM apartment once, and balances exactly the calls that
/// succeeded. A thread already in a multi-threaded apartment reports `RPC_E_CHANGED_MODE`;
/// shell extraction still works there, and that result must not be balanced with
/// `CoUninitialize`.
pub(super) struct ComGuard {
    balanced: bool,
}

impl ComGuard {
    pub(super) fn init() -> Self {
        let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        Self {
            balanced: result == S_OK || result == S_FALSE,
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.balanced {
            unsafe { CoUninitialize() };
        }
    }
}

struct OwnedIcon(HICON);

impl Drop for OwnedIcon {
    fn drop(&mut self) {
        if !self.0.0.is_null() {
            unsafe {
                let _ = DestroyIcon(self.0);
            }
        }
    }
}

struct BitmapGuard(HBITMAP);

impl Drop for BitmapGuard {
    fn drop(&mut self) {
        if !self.0.0.is_null() {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(self.0.0));
            }
        }
    }
}

struct DcGuard(HDC);

impl Drop for DcGuard {
    fn drop(&mut self) {
        if !self.0.0.is_null() {
            unsafe {
                let _ = DeleteDC(self.0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_win32_canonical_prefix_is_stripped() {
        assert_eq!(
            usable_path(Path::new(r"\\?\C:\Windows\cmd.exe")).as_ref(),
            Path::new(r"C:\Windows\cmd.exe")
        );
        assert_eq!(
            usable_path(Path::new(r"\\?\UNC\server\share\app.exe")).as_ref(),
            Path::new(r"\\server\share\app.exe")
        );
        assert_eq!(
            usable_path(Path::new(r"C:\Windows\cmd.exe")).as_ref(),
            Path::new(r"C:\Windows\cmd.exe")
        );
    }

    /// The shell must answer for the stripped spelling; a pure string assertion would not catch
    /// it rejecting the path. A runner without shell extraction skips this.
    #[test]
    fn the_shell_answers_for_a_stripped_canonical_path() {
        let _com = ComGuard::init();
        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let plain = root.join("System32").join("cmd.exe");
        if !matches!(shell_image(&plain, 16), SourceResult::Found(_)) {
            eprintln!("this environment has no shell image factory to test");
            return;
        }
        let canonical = format!(r"\\?\{}", plain.display());
        let stripped = usable_path(Path::new(&canonical));
        assert!(
            matches!(shell_image(stripped.as_ref(), 16), SourceResult::Found(_)),
            "the shell factory must answer for the stripped path"
        );
    }
}
