//! NVIDIA GPUs through `nvml.dll`: temperature, fan speed and power draw.
//!
//! The library is opened by name the first time it is asked for and then kept, loaded and
//! initialised, for the life of the process. Opening and closing it around every reading cost a
//! `LoadLibrary`, an `nvmlInit` and an `nvmlShutdown` every few seconds, and on a hybrid laptop
//! each of those calls wakes the discrete GPU. A machine without the NVIDIA driver reads as "no
//! NVML here" instead of failing at start-up with a missing-DLL error, and a failed start is
//! tried again once a minute rather than at every reading.

use std::ffi::c_char;
use std::mem::size_of;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows::core::{PCSTR, PCWSTR};
use windows::Win32::Foundation::{FreeLibrary, HMODULE};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

#[derive(Clone, Debug)]
pub struct NvmlDevice {
    pub name: String,
    pub temperature_c: Option<f32>,
    pub fan_percent: Option<f32>,
    pub fan_target_rpm: Vec<Option<u32>>,
    pub power_watts: Option<f32>,
    /// Dedicated video memory in use. DXGI's own counter stays at zero on NVIDIA
    /// drivers, so this is the only real figure for it.
    pub memory_used_bytes: Option<u64>,
}

type NvmlReturn = u32;
type DeviceHandle = *mut std::ffi::c_void;

const NVML_SUCCESS: NvmlReturn = 0;
/// `NVML_TEMPERATURE_GPU`, the only sensor worth asking a monitoring app about.
const NVML_TEMPERATURE_GPU: u32 = 0;
const NVML_DEVICE_NAME_BUFFER_SIZE: usize = 96;
const MAX_DEVICES: u32 = 32;

type InitFn = unsafe extern "system" fn() -> NvmlReturn;
type ShutdownFn = unsafe extern "system" fn() -> NvmlReturn;
type DeviceCountFn = unsafe extern "system" fn(*mut u32) -> NvmlReturn;
type HandleByIndexFn = unsafe extern "system" fn(u32, *mut DeviceHandle) -> NvmlReturn;
type DeviceNameFn = unsafe extern "system" fn(DeviceHandle, *mut c_char, u32) -> NvmlReturn;
type TemperatureFn = unsafe extern "system" fn(DeviceHandle, u32, *mut u32) -> NvmlReturn;
type FanSpeedFn = unsafe extern "system" fn(DeviceHandle, *mut u32) -> NvmlReturn;
// nvmlFanSpeedInfo_v1_t from nvml.h. RPM here is the driver target, not a tachometer.
#[repr(C)]
struct FanInfo { version: u32, fan: u32, speed: u32 }
type FanRpmFn = unsafe extern "system" fn(DeviceHandle, *mut FanInfo) -> NvmlReturn;
type PowerUsageFn = unsafe extern "system" fn(DeviceHandle, *mut u32) -> NvmlReturn;
type MemoryFn = unsafe extern "system" fn(DeviceHandle, *mut NvmlMemory) -> NvmlReturn;

/// `nvmlMemory_t` (v1): total, free and used bytes of device memory.
#[repr(C)]
#[derive(Default, Clone, Copy)]
struct NvmlMemory {
    total: u64,
    free: u64,
    used: u64,
}

const _: () = assert!(size_of::<NvmlMemory>() == 24);

/// How long NVML is left alone after it could not be started, or stopped answering: nothing on
/// the machine changes in a few seconds, and every attempt is a `LoadLibrary` and an `nvmlInit`
/// that can wake the card.
const RETRY_AFTER: Duration = Duration::from_secs(60);

/// What this process holds of NVML.
enum Session {
    /// Not open: never tried, or the last attempt (or the library itself) failed at this moment.
    Closed { failed_at: Option<Instant> },
    Open(Open),
}

/// A loaded, initialised library and the entry points resolved from it.
struct Open {
    module: HMODULE,
    api: Api,
}

// The module handle and the resolved function pointers are process-wide and only ever used while
// holding SESSION's lock.
unsafe impl Send for Open {}

/// NVML's init and shutdown are process-wide, so everything that touches the library goes
/// through this one lock.
static SESSION: Mutex<Session> = Mutex::new(Session::Closed { failed_at: None });

/// Whether a start may be attempted now.
fn may_try_start(failed_at: Option<Instant>, now: Instant) -> bool {
    failed_at.map_or(true, |at| now.saturating_duration_since(at) >= RETRY_AFTER)
}

/// `None` when this machine has no usable NVML: no NVIDIA card, `nvml.dll` missing, or the
/// library refusing to initialise (tried again at most once a minute). Otherwise one reading of
/// every device, through the library that stays open between calls.
pub fn devices() -> Option<Vec<NvmlDevice>> {
    let mut session = SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

    if let Session::Closed { failed_at } = &*session {
        if !may_try_start(*failed_at, Instant::now()) {
            return None;
        }
        match unsafe { Open::start() } {
            Some(open) => *session = Session::Open(open),
            None => {
                *session = Session::Closed { failed_at: Some(Instant::now()) };
                return None;
            }
        }
    }
    let Session::Open(open) = &*session else {
        return None;
    };
    // SAFETY: the library was initialised by `start` and has not been shut down since.
    match unsafe { open.api.devices() } {
        Some(list) => Some(list),
        None => {
            // The device count is refused after a driver reset or a lost GPU: close what is
            // open and start over after the delay.
            let closed = Session::Closed { failed_at: Some(Instant::now()) };
            if let Session::Open(open) = std::mem::replace(&mut *session, closed) {
                unsafe { open.stop() };
            }
            None
        }
    }
}

impl Open {
    unsafe fn start() -> Option<Self> {
        let path = to_wide("nvml.dll");
        let module = unsafe { LoadLibraryExW(PCWSTR(path.as_ptr()), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()?;
        let Some(api) = (unsafe { Api::resolve(module) }) else {
            let _ = unsafe { FreeLibrary(module) };
            return None;
        };
        if unsafe { (api.init)() } != NVML_SUCCESS {
            let _ = unsafe { FreeLibrary(module) };
            return None;
        }
        Some(Self { module, api })
    }

    unsafe fn stop(self) {
        let _ = unsafe { (self.api.shutdown)() };
        let _ = unsafe { FreeLibrary(self.module) };
    }
}

struct Api {
    init: InitFn,
    shutdown: ShutdownFn,
    device_count: DeviceCountFn,
    handle_by_index: HandleByIndexFn,
    device_name: Option<DeviceNameFn>,
    temperature: Option<TemperatureFn>,
    fan_speed: Option<FanSpeedFn>,
    fan_count: Option<FanSpeedFn>,
    fan_rpm: Option<FanRpmFn>,
    power_usage: Option<PowerUsageFn>,
    memory: Option<MemoryFn>,
}

impl Api {
    unsafe fn resolve(module: HMODULE) -> Option<Self> {
        // The suffixed exports are the ABIs a current driver implements; the bare names are
        // only reachable on a driver older than the suffix, where they mean the same thing.
        Some(Self {
            init: lookup(module, &[b"nvmlInit_v2\0", b"nvmlInit\0"])?,
            shutdown: lookup(module, &[b"nvmlShutdown\0"])?,
            device_count: lookup(
                module,
                &[b"nvmlDeviceGetCount_v2\0", b"nvmlDeviceGetCount\0"],
            )?,
            handle_by_index: lookup(
                module,
                &[
                    b"nvmlDeviceGetHandleByIndex_v2\0",
                    b"nvmlDeviceGetHandleByIndex\0",
                ],
            )?,
            device_name: lookup(module, &[b"nvmlDeviceGetName\0"]),
            temperature: lookup(module, &[b"nvmlDeviceGetTemperature\0"]),
            fan_speed: lookup(module, &[b"nvmlDeviceGetFanSpeed\0"]),
            fan_count: lookup(module, &[b"nvmlDeviceGetNumFans\0"]),
            fan_rpm: lookup(module, &[b"nvmlDeviceGetFanSpeedRPM\0"]),
            power_usage: lookup(module, &[b"nvmlDeviceGetPowerUsage\0"]),
            memory: lookup(module, &[b"nvmlDeviceGetMemoryInfo\0"]),
        })
    }

    /// One reading of every device. `None` when NVML will not even count them, which means the
    /// library is no longer in a usable state; a single figure a card does not report is just
    /// `None` inside its own `NvmlDevice`.
    unsafe fn devices(&self) -> Option<Vec<NvmlDevice>> {
        let mut count = 0u32;
        if (self.device_count)(&mut count) != NVML_SUCCESS {
            return None;
        }
        // A count out of NVML is still just a number; cap it before it becomes an allocation.
        let mut out = Vec::new();
        for index in 0..count.min(MAX_DEVICES) {
            let mut handle: DeviceHandle = std::ptr::null_mut();
            if (self.handle_by_index)(index, &mut handle) != NVML_SUCCESS || handle.is_null() {
                continue;
            }
            out.push(NvmlDevice {
                name: self.read_name(handle),
                temperature_c: self.read_temperature(handle),
                fan_percent: self.read_fan_speed(handle),
                fan_target_rpm: self.fan_targets(handle),
                power_watts: self.read_power_usage(handle),
                memory_used_bytes: self.read_memory_used(handle),
            });
        }
        Some(out)
    }

    unsafe fn read_memory_used(&self, device: DeviceHandle) -> Option<u64> {
        let get = self.memory?;
        let mut memory = NvmlMemory::default();
        if get(device, &mut memory) != NVML_SUCCESS || memory.total == 0 {
            return None;
        }
        Some(memory.used)
    }

    unsafe fn read_name(&self, device: DeviceHandle) -> String {
        let Some(get) = self.device_name else {
            return String::new();
        };
        let mut buffer: [c_char; NVML_DEVICE_NAME_BUFFER_SIZE] = [0; NVML_DEVICE_NAME_BUFFER_SIZE];
        if get(device, buffer.as_mut_ptr(), buffer.len() as u32) != NVML_SUCCESS {
            return String::new();
        }
        read_ascii(&buffer).unwrap_or_default()
    }

    unsafe fn read_temperature(&self, device: DeviceHandle) -> Option<f32> {
        let get = self.temperature?;
        let mut raw = 0u32;
        if get(device, NVML_TEMPERATURE_GPU, &mut raw) != NVML_SUCCESS {
            return None;
        }
        Some(raw as f32)
    }

    /// A card with no tachometer answers `NVML_ERROR_NOT_SUPPORTED` (3) rather than a
    /// number, which is an absence and not a failure — treated here like any other non-zero
    /// return.
    unsafe fn read_fan_speed(&self, device: DeviceHandle) -> Option<f32> {
        let get = self.fan_speed?;
        let mut raw = 0u32;
        if get(device, &mut raw) != NVML_SUCCESS {
            return None;
        }
        Some(raw as f32)
    }

    unsafe fn fan_targets(&self, device: DeviceHandle) -> Vec<Option<u32>> {
        let (Some(count_fn), Some(rpm_fn)) = (self.fan_count, self.fan_rpm) else { return vec![] };
        let mut count = 0;
        if count_fn(device, &mut count) != NVML_SUCCESS { return vec![]; }
        (0..count.min(16)).map(|fan| {
            let mut info = FanInfo { version: (1 << 24) | size_of::<FanInfo>() as u32, fan, speed: 0 };
            (rpm_fn(device, &mut info) == NVML_SUCCESS).then_some(info.speed)
        }).collect()
    }

    unsafe fn read_power_usage(&self, device: DeviceHandle) -> Option<f32> {
        let get = self.power_usage?;
        let mut milli = 0u32;
        if get(device, &mut milli) != NVML_SUCCESS {
            return None;
        }
        // NVML reports power draw in milliwatts.
        Some(milli as f32 / 1000.0)
    }
}

/// Takes the first name the driver exports and reinterprets its address as `T`, which has to
/// be a function pointer of the same width.
unsafe fn lookup<T: Copy>(module: HMODULE, names: &[&[u8]]) -> Option<T> {
    assert!(size_of::<T>() == size_of::<usize>());
    let mut address = 0usize;
    for name in names {
        let found = unsafe { GetProcAddress(module, PCSTR(name.as_ptr())) };
        address = found.map_or(0, |proc| proc as usize);
        if address != 0 {
            break;
        }
    }
    if address == 0 {
        return None;
    }
    Some(unsafe { std::mem::transmute_copy(&address) })
}

fn read_ascii(raw: &[c_char]) -> Option<String> {
    let end = raw.iter().position(|c| *c == 0).unwrap_or(raw.len());
    let bytes: Vec<u8> = raw[..end].iter().map(|c| *c as u8).collect();
    if bytes.is_empty() || !bytes.iter().all(|b| b.is_ascii_graphic() || *b == b' ') {
        return None;
    }
    String::from_utf8(bytes)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn to_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_start_is_not_repeated_before_the_delay() {
        let failed = Instant::now();
        assert!(may_try_start(None, failed), "the first start is always tried");
        assert!(!may_try_start(Some(failed), failed));
        assert!(!may_try_start(Some(failed), failed + Duration::from_secs(59)));
        assert!(may_try_start(Some(failed), failed + Duration::from_secs(60)));
        // A clock that reads earlier than the failure is not a reason to start again.
        assert!(!may_try_start(Some(failed + Duration::from_secs(5)), failed));
    }

    // The library stays open between readings, so two in a row come out of the same session:
    // the same devices, in the same order. A machine without NVIDIA's driver answers None both
    // times (the second is the "not for a minute" path) and passes too.
    #[test]
    fn readings_through_the_one_open_library_agree() {
        let names = |readings: Option<Vec<NvmlDevice>>| {
            readings.map(|list| list.into_iter().map(|d| d.name).collect::<Vec<_>>())
        };
        let first = names(devices());
        let second = names(devices());
        assert_eq!(first, second);
    }

    #[test]
    fn the_names_nvml_returns_are_plain_text() {
        let raw: Vec<c_char> = b"NVIDIA GeForce RTX 5060 Ti\0\0\0".iter().map(|b| *b as c_char).collect();
        assert_eq!(read_ascii(&raw).as_deref(), Some("NVIDIA GeForce RTX 5060 Ti"));
        assert_eq!(read_ascii(&[0 as c_char; 4]), None, "an empty name is not a name");
    }
}
