//! Connected Bluetooth devices, and what their batteries can honestly say.
//!
//! Windows only hands a battery percentage to a device that exposes the standard GATT Battery
//! Service (0x180F) with its Battery Level characteristic (0x2A19). That covers most mice,
//! keyboards and Xbox controllers; it does not cover AirPods (Apple's own protocol), Logitech
//! devices on a 2.4 GHz receiver (not Bluetooth at all), or most headsets. For those the honest
//! answer is "does not report a battery", never a made-up 0%.
//!
//! A GATT connect can block for seconds on a device that is asleep or out of range, so each
//! read runs on its own thread with a deadline, and every `BluetoothLEDevice` is closed the
//! moment its answer is read — a handle left open leaks the radio and makes the next refresh
//! fail. Nothing here runs on the sampler thread: the tab asks, and at most every couple of
//! minutes, because a scan per second would drain the very batteries it is reporting.

use std::cmp::Ordering;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use windows::core::{GUID, HSTRING, Interface};
use windows::Devices::Bluetooth::BluetoothConnectionStatus;
use windows::Devices::Bluetooth::BluetoothDevice;
use windows::Devices::Bluetooth::BluetoothLEDevice;
use windows::Devices::Bluetooth::GenericAttributeProfile::{GattCommunicationStatus, GattDeviceService};
use windows::Devices::Enumeration::{DeviceInformation, DevicePicker};
use windows::Foundation::{IPropertyValue, PropertyType};
use windows::Storage::Streams::{DataReader, IBuffer};

/// The standard GATT Battery Service, 0x180F, expanded to the 128-bit UUID WinRT expects.
const BATTERY_SERVICE: GUID = GUID::from_u128(0x0000_180f_0000_1000_8000_0080_5f9b_34fb);
/// The Battery Level characteristic inside it, 0x2A19.
const BATTERY_LEVEL: GUID = GUID::from_u128(0x0000_2a19_0000_1000_8000_0080_5f9b_34fb);
/// `DEVPKEY_Bluetooth_Battery`: PnP property Windows populates for classic HFP headsets when
/// the device reports its battery level.
const PNP_BATTERY_PROPERTY: &str = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";

/// How long one device gets to open and answer before it is reported as not answering.
const READ_TIMEOUT: Duration = Duration::from_secs(3);
/// How long one scan's answer is reused before the radio is asked again.
const SCAN_TTL: Duration = Duration::from_secs(120);

/// Whether a device talks the modern low-energy protocol or the older classic one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Le,
    Classic,
}

/// What a device's battery reads as, or the honest reason there is no number to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Battery {
    /// One byte Windows read from the standard 0x2A19 characteristic, already in range.
    Percent { percent: u8 },
    /// The device does not expose the standard Battery Service, so there is nothing to read.
    NoService,
    /// It exposes the service but the read produced nothing usable: an error status, a value
    /// over 100, or bytes that are not one single percent.
    Unreadable,
    /// The device did not answer within the deadline, so there is no number either way.
    NoAnswer,
}

impl Battery {
    /// The percent when there is one, so devices with a reading sort before those without.
    fn percent(self) -> Option<u8> {
        match self {
            Battery::Percent { percent } => Some(percent),
            _ => None,
        }
    }
}

/// One connected device and its battery, as the frontend draws it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub connected: bool,
    pub battery: Battery,
}

/// Decides a battery reading from the two facts a GATT read establishes: whether the device has
/// the standard Battery Service, and what its level characteristic returned. This is the part
/// that can be tested without a radio.
///
/// `read_ok` is false when the device answered with an error rather than bytes; `payload` is the
/// raw 0x2A19 value, `None` when there was nothing to read. A value over 100 is a device speaking
/// outside the specification, so the honest display is "no reading" rather than a number this
/// code made up — 101 is not clamped to 100.
pub fn decide_battery(has_battery_service: bool, read_ok: bool, payload: Option<&[u8]>) -> Battery {
    if !has_battery_service {
        return Battery::NoService;
    }
    if !read_ok {
        return Battery::Unreadable;
    }
    match payload.and_then(battery_percent) {
        Some(percent) => Battery::Percent { percent },
        None => Battery::Unreadable,
    }
}

/// The percent a 0x2A19 payload means, or `None` when it is not one single byte in 0..=100.
fn battery_percent(payload: &[u8]) -> Option<u8> {
    if payload.len() != 1 {
        return None;
    }
    (payload[0] <= 100).then_some(payload[0])
}

/// Decides a classic Bluetooth battery reading from the Windows PnP `DEVPKEY_Bluetooth_Battery`
/// property (`{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2`). Missing means the device/driver does
/// not report it (`NoService`); an out-of-range number is `Unreadable` rather than clamped.
pub fn parse_pnp_battery(raw: Option<u32>) -> Battery {
    match raw {
        None => Battery::NoService,
        Some(percent) if percent <= 100 => Battery::Percent { percent: percent as u8 },
        Some(_) => Battery::Unreadable,
    }
}

/// What a GATT read returns when it hits [`READ_TIMEOUT`]: never claim `connected: true`.
fn timeout_fallback() -> (bool, Battery) {
    (false, Battery::NoAnswer)
}

/// The last scan and when it ran, so the tab can re-read its answer without re-opening every
/// radio link. Battery percentages move over minutes.
static LAST_SCAN: Mutex<Option<(Instant, Vec<Device>)>> = Mutex::new(None);

/// The connected devices and their batteries, reusing a scan younger than [`SCAN_TTL`]. An empty
/// list means nothing is connected, or the radio cannot be reached — not an error.
#[allow(dead_code)]
pub fn scan() -> Vec<Device> {
    scan_with_force(false)
}

/// Like [`scan`], optionally bypassing the cached scan when `force` is true.
pub fn scan_with_force(force: bool) -> Vec<Device> {
    if !force {
        if let Ok(guard) = LAST_SCAN.lock() {
            if let Some((at, devices)) = guard.as_ref() {
                if at.elapsed() < SCAN_TTL {
                    return devices.clone();
                }
            }
        }
    }
    let devices = scan_now();
    if let Ok(mut guard) = LAST_SCAN.lock() {
        *guard = Some((Instant::now(), devices.clone()));
    }
    devices
}

/// One pass over both selectors, lowest battery first. WinRT needs COM on this thread.
fn scan_now() -> Vec<Device> {
    let _ = crate::audio::init_com();
    let mut devices = Vec::new();
    devices.extend(scan_le());
    devices.extend(scan_classic());
    devices.sort_by(|a, b| match (a.battery.percent(), b.battery.percent()) {
        (Some(x), Some(y)) => x.cmp(&y).then_with(|| a.name.cmp(&b.name)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.name.cmp(&b.name),
    });
    devices
}

/// Low-energy devices, the ones that can carry a battery level.
fn scan_le() -> Vec<Device> {
    // Every paired device, not the "connected" selector: Windows only marks a device connected
    // while it is actively talking, so a paired controller or headset that is merely on sits
    // outside that filter and would vanish from a tab whose whole purpose is to list it. The
    // real state comes back from each device's own ConnectionStatus.
    let Ok(selector) = BluetoothLEDevice::GetDeviceSelector() else {
        return Vec::new();
    };
    let Ok(collection) = DeviceInformation::FindAllAsyncAqsFilter(&selector).and_then(|op| op.join())
    else {
        return Vec::new();
    };
    let mut devices = Vec::new();
    for info in collection {
        let Ok(id) = info.Id() else { continue };
        let id = id.to_string();
        let name = info.Name().map(|n| n.to_string()).unwrap_or_default();
        let (connected, battery) = read_le(&id);
        devices.push(Device { id, name, kind: Kind::Le, connected, battery });
    }
    devices
}

/// Classic devices, reading `DEVPKEY_Bluetooth_Battery` when Windows exposes an HFP battery
/// percentage, and falling back to `Battery::NoService` when absent.
fn scan_classic() -> Vec<Device> {
    let Ok(selector) = BluetoothDevice::GetDeviceSelector() else {
        return Vec::new();
    };
    let additional = DevicePicker::new().ok().and_then(|picker| {
        let props = picker.RequestedProperties().ok()?;
        props.Append(&HSTRING::from(PNP_BATTERY_PROPERTY)).ok()?;
        Some(props)
    });
    let collection = match additional {
        Some(props) => DeviceInformation::FindAllAsyncAqsFilterAndAdditionalProperties(&selector, &props)
            .and_then(|op| op.join())
            .or_else(|_| DeviceInformation::FindAllAsyncAqsFilter(&selector).and_then(|op| op.join())),
        None => DeviceInformation::FindAllAsyncAqsFilter(&selector).and_then(|op| op.join()),
    };
    let Ok(collection) = collection else {
        return Vec::new();
    };
    let mut devices = Vec::new();
    for info in collection {
        let Ok(id) = info.Id() else { continue };
        let id = id.to_string();
        let name = info.Name().map(|n| n.to_string()).unwrap_or_default();
        let connected = BluetoothDevice::FromIdAsync(&HSTRING::from(&id))
            .and_then(|op| op.join())
            .ok()
            .and_then(|device| {
                let status = device.ConnectionStatus().ok();
                let _ = device.Close();
                status
            })
            .map(|status| status == BluetoothConnectionStatus::Connected)
            .unwrap_or(false);
        let battery = if connected {
            parse_pnp_battery(read_pnp_battery(&info))
        } else {
            Battery::NoService
        };
        devices.push(Device { id, name, kind: Kind::Classic, connected, battery });
    }
    devices
}

/// Reads `DEVPKEY_Bluetooth_Battery` out of a `DeviceInformation`'s additional properties.
fn read_pnp_battery(info: &DeviceInformation) -> Option<u32> {
    let props = info.Properties().ok()?;
    let value = props.Lookup(&HSTRING::from(PNP_BATTERY_PROPERTY)).ok()?;
    let pv: IPropertyValue = value.cast().ok()?;
    match pv.Type().ok()? {
        PropertyType::UInt8 => pv.GetUInt8().ok().map(u32::from),
        PropertyType::UInt16 => pv.GetUInt16().ok().map(u32::from),
        PropertyType::UInt32 => pv.GetUInt32().ok(),
        PropertyType::Int32 => pv.GetInt32().ok().and_then(|v| u32::try_from(v).ok()),
        _ => None,
    }
}

/// Opens one low-energy device on its own thread, reads its battery with a deadline, and answers
/// `(false, NoAnswer)` when that deadline passes. A device that never answers must not hold up
/// the rest.
fn read_le(id: &str) -> (bool, Battery) {
    let id = id.to_string();
    let (tx, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new().name("meerkat-bt-read".into()).spawn(move || {
        // WinRT needs COM on whichever thread touches it, and this is a fresh one.
        let _ = crate::audio::init_com();
        let _ = tx.send(read_le_inner(&id));
    });
    if spawned.is_err() {
        return (false, Battery::Unreadable);
    }
    rx.recv_timeout(READ_TIMEOUT).unwrap_or_else(|_| timeout_fallback())
}

fn read_le_inner(id: &str) -> (bool, Battery) {
    let Ok(device) = BluetoothLEDevice::FromIdAsync(&HSTRING::from(id)).and_then(|op| op.join()) else {
        return (false, Battery::Unreadable);
    };
    let connected = device
        .ConnectionStatus()
        .map(|status| status == BluetoothConnectionStatus::Connected)
        .unwrap_or(false);
    if !connected {
        let _ = device.Close();
        return (false, Battery::NoAnswer);
    }
    let battery = read_gatt(&device);
    // The handle must be closed, or the radio leaks and the next refresh fails.
    let _ = device.Close();
    (true, battery)
}

/// Reads the standard battery level out of one already-open device. `NoService` when the device
/// has no Battery Service at all; `Unreadable` when it has one but nothing usable came back.
fn read_gatt(device: &BluetoothLEDevice) -> Battery {
    let Ok(result) = device.GetGattServicesForUuidAsync(BATTERY_SERVICE).and_then(|op| op.join()) else {
        return Battery::Unreadable;
    };
    let Ok(status) = result.Status() else { return Battery::Unreadable };
    if status != GattCommunicationStatus::Success {
        return Battery::Unreadable;
    }
    let Ok(services) = result.Services() else { return Battery::Unreadable };
    // No service of that UUID means the device has nothing Windows can read a battery from.
    if services.Size().unwrap_or(0) == 0 {
        return Battery::NoService;
    }
    for service in services {
        let reading = read_gatt_service(&service);
        let _ = service.Close();
        if let Some(battery) = reading {
            return battery;
        }
    }
    // The service is there but no characteristic answered with anything usable.
    Battery::Unreadable
}

fn read_gatt_service(service: &GattDeviceService) -> Option<Battery> {
    let chars = service.GetCharacteristicsForUuidAsync(BATTERY_LEVEL).and_then(|op| op.join()).ok()?;
    if chars.Status().ok()? != GattCommunicationStatus::Success {
        return None;
    }
    let characteristics = chars.Characteristics().ok()?;
    for characteristic in characteristics {
        let Ok(read) = characteristic.ReadValueAsync().and_then(|op| op.join()) else {
            continue;
        };
        let Ok(status) = read.Status() else { continue };
        if status != GattCommunicationStatus::Success {
            return Some(Battery::Unreadable);
        }
        let Ok(buffer) = read.Value() else { return Some(Battery::Unreadable) };
        let Some(bytes) = read_bytes(&buffer) else { return Some(Battery::Unreadable) };
        return Some(decide_battery(true, true, Some(&bytes)));
    }
    None
}

/// The raw bytes of an `IBuffer`, via the `DataReader` that knows how to copy them out.
fn read_bytes(buffer: &IBuffer) -> Option<Vec<u8>> {
    let length = buffer.Length().ok()? as usize;
    let reader = DataReader::FromBuffer(buffer).ok()?;
    let mut bytes = vec![0u8; length];
    if length > 0 {
        reader.ReadBytes(&mut bytes).ok()?;
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_valid_level_byte_is_that_percent() {
        assert_eq!(decide_battery(true, true, Some(&[0])), Battery::Percent { percent: 0 });
        assert_eq!(decide_battery(true, true, Some(&[100])), Battery::Percent { percent: 100 });
        assert_eq!(decide_battery(true, true, Some(&[57])), Battery::Percent { percent: 57 });
    }

    #[test]
    fn an_out_of_range_value_is_not_clamped() {
        assert_eq!(decide_battery(true, true, Some(&[101])), Battery::Unreadable);
        assert_eq!(decide_battery(true, true, Some(&[255])), Battery::Unreadable);
    }

    #[test]
    fn a_two_byte_payload_is_not_a_percent() {
        assert_eq!(decide_battery(true, true, Some(&[50, 51])), Battery::Unreadable);
        assert_eq!(decide_battery(true, true, Some(&[])), Battery::Unreadable);
    }

    #[test]
    fn a_device_without_the_battery_service_reports_none() {
        assert_eq!(decide_battery(false, true, Some(&[50])), Battery::NoService);
    }

    #[test]
    fn a_device_that_answered_with_an_error_has_no_reading() {
        assert_eq!(decide_battery(true, false, None), Battery::Unreadable);
        assert_eq!(decide_battery(true, false, Some(&[50])), Battery::Unreadable);
    }

    #[test]
    fn pnp_battery_maps_absent_valid_and_out_of_range_values() {
        assert_eq!(parse_pnp_battery(None), Battery::NoService);
        assert_eq!(parse_pnp_battery(Some(0)), Battery::Percent { percent: 0 });
        assert_eq!(parse_pnp_battery(Some(85)), Battery::Percent { percent: 85 });
        assert_eq!(parse_pnp_battery(Some(100)), Battery::Percent { percent: 100 });
        assert_eq!(parse_pnp_battery(Some(101)), Battery::Unreadable);
        assert_eq!(parse_pnp_battery(Some(255)), Battery::Unreadable);
    }

    #[test]
    fn timeout_fallback_never_claims_connected() {
        assert_eq!(timeout_fallback(), (false, Battery::NoAnswer));
    }
}
