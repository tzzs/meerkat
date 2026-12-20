//! Optional LibreHardwareMonitor /data.json reader. Does not launch the server, install
//! drivers, or accept a URL from the WebView. Only the provider's sensor values are retained.
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::models::{HardwareReading, LibreReadings, LibreState};

const TIMEOUT: Duration = Duration::from_millis(900);
const MAX_RESPONSE: usize = 1024 * 1024;
const EXPIRY: Duration = Duration::from_secs(6);

#[derive(Default)]
pub(super) struct Reader {
    task: Option<JoinHandle<Result<LibreReadings, LibreState>>>,
    started: Option<Instant>,
    latest: LibreReadings,
    discard: bool,
}

impl Reader {
    // Never wait for HTTP on the sampler thread. At most one bounded read can be in flight.
    pub(super) fn sample(&mut self, enabled: bool) -> LibreReadings {
        if !enabled {
            self.latest = LibreReadings::default();
            self.discard = self.task.is_some();
            self.started = None;
            return self.latest.clone();
        }
        if self.task.as_ref().is_some_and(|t| t.is_finished()) {
            let result = self.task.take().unwrap().join();
            if !self.discard {
                self.latest = match result {
                    Ok(Ok(value)) => value,
                    Ok(Err(state)) => LibreReadings::empty(state),
                    Err(_) => LibreReadings::empty(LibreState::Failed),
                };
            }
            self.discard = false;
        }
        if self.latest.state == LibreState::Off {
            self.latest.state = LibreState::Connecting;
        }
        if let Some(at) = self.latest.received_at_ms {
            if super::now_ms()
                .checked_sub(at)
                .is_none_or(|age| age > EXPIRY.as_millis() as u64)
            {
                self.latest = LibreReadings::empty(LibreState::Failed);
            }
        }
        let period = if matches!(
            self.latest.state,
            LibreState::Failed | LibreState::Unauthorized
        ) {
            15
        } else {
            2
        };
        if self.task.is_none()
            && self
                .started
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(period))
        {
            self.started = Some(Instant::now());
            self.task = std::thread::Builder::new()
                .name("lhm-read".into())
                .spawn(|| fetch(SocketAddr::from((Ipv4Addr::LOCALHOST, 8085))))
                .ok();
            if self.task.is_none() {
                self.latest = LibreReadings::empty(LibreState::Failed);
            }
        }
        self.latest.clone()
    }
}

fn fetch(addr: SocketAddr) -> Result<LibreReadings, LibreState> {
    let failed = |_| LibreState::Failed;
    let started = Instant::now();
    let mut socket = TcpStream::connect_timeout(&addr, TIMEOUT).map_err(failed)?;
    socket.set_write_timeout(Some(TIMEOUT)).map_err(failed)?;
    socket.write_all(b"GET /data.json HTTP/1.0\r\nHost: 127.0.0.1:8085\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n").map_err(failed)?;
    let mut response = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        let left = TIMEOUT
            .checked_sub(started.elapsed())
            .ok_or(LibreState::Failed)?;
        socket.set_read_timeout(Some(left)).map_err(failed)?;
        let n = socket.read(&mut chunk).map_err(failed)?;
        if n == 0 {
            break;
        }
        if response.len() + n > MAX_RESPONSE {
            return Err(LibreState::Failed);
        }
        response.extend_from_slice(&chunk[..n]);
    }
    decode(&response)
}

fn decode(response: &[u8]) -> Result<LibreReadings, LibreState> {
    let (headers, body) = std::str::from_utf8(response)
        .ok()
        .and_then(|raw| raw.split_once("\r\n\r\n"))
        .ok_or(LibreState::Failed)?;
    match headers.split_ascii_whitespace().nth(1) {
        Some("200") => {}
        Some("401" | "403") => return Err(LibreState::Unauthorized),
        _ => return Err(LibreState::Failed),
    }
    let root: Value = serde_json::from_str(body).map_err(|_| LibreState::Failed)?;
    if !root["Children"].is_array() {
        return Err(LibreState::Failed);
    }
    let mut out = LibreReadings::empty(LibreState::Empty);
    out.received_at_ms = Some(super::now_ms());
    visit(&root, false, &mut out);
    if !out.temperatures.is_empty() || !out.fans.is_empty() {
        out.state = LibreState::Ready;
    }
    Ok(out)
}

// 0.9.6 formats RawValue with the provider locale and a fixed °C or RPM suffix.
// A missing value can be just the suffix. Never interpret a missing fan as stopped.
fn number(raw: &Value, suffix: &str) -> Option<f64> {
    let value = match raw {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s
            .trim()
            .strip_suffix(suffix)?
            .trim()
            .replace(',', ".")
            .parse()
            .ok()?,
        _ => return None,
    };
    value.is_finite().then_some(value)
}

fn visit(node: &Value, board: bool, out: &mut LibreReadings) {
    let board = board || node["HardwareId"].as_str() == Some("/motherboard");
    if let Some(children) = node["Children"].as_array() {
        for child in children {
            visit(child, board, out);
        }
    }
    let (Some(id), Some(label), Some(kind)) = (
        node["SensorId"].as_str(),
        node["Text"].as_str(),
        node["Type"].as_str(),
    ) else {
        return;
    };
    if label.trim().is_empty()
        || label.len() > 160
        || id.len() > 200
        || label.chars().any(char::is_control)
    {
        return;
    }
    let cpu = id.starts_with("/intelcpu/") || id.starts_with("/amdcpu/");
    let board = board || id.starts_with("/lpc/") || id.starts_with("/motherboard/");
    let (target, value) = match kind {
        "Temperature" if id.contains("/temperature/") => {
            // CPU sensors also include offsets such as Distance to TjMax.
            if cpu {
                if !matches!(
                    label,
                    "CPU Package"
                        | "Core (Tdie)"
                        | "Core (Tctl/Tdie)"
                        | "CPU (Tctl/Tdie)"
                        | "CPU Tdie"
                ) {
                    return;
                }
            } else if !board {
                return;
            }
            let Some(c) = number(&node["RawValue"], "°C").filter(|v| *v > 0.0 && *v <= 150.0)
            else {
                return;
            };
            (&mut out.temperatures, c)
        }
        "Fan" if id.contains("/fan/") => {
            let Some(rpm) =
                number(&node["RawValue"], "RPM").filter(|v| (0.0..=100_000.0).contains(v))
            else {
                return;
            };
            (&mut out.fans, rpm.round())
        }
        _ => return,
    };
    if target.len() < 64 && !target.iter().any(|v| v.id == id) {
        target.push(HardwareReading {
            id: id.into(),
            label: label.into(),
            value,
            cpu,
            board: board && !cpu,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn loopback_reads_only_named_hardware_and_preserves_zero() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                conn.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            assert!(request.starts_with(b"GET /data.json HTTP/1.0\r\n"));
            let data = serde_json::json!({"Children":[
                {"Type":"Temperature","Text":"CPU Package","SensorId":"/intelcpu/0/temperature/22","RawValue":"47,5 °C","Value":"117.5 °F"},
                {"Type":"Temperature","Text":"Distance to TjMax","SensorId":"/intelcpu/0/temperature/10","RawValue":89},
                {"HardwareId":"/motherboard","Children":[
                    {"Type":"Temperature","Text":"CPU","SensorId":"/lpc/chip/0/temperature/1","RawValue":38},
                    {"Type":"Fan","Text":"Fan #1","SensorId":"/lpc/chip/0/fan/1","RawValue":"0 RPM"},
                    {"Type":"Fan","Text":"Fan #2","SensorId":"/lpc/chip/0/fan/2","RawValue":960},
                    {"Type":"Fan","Text":"Fan #3","SensorId":"/lpc/chip/0/fan/3","RawValue":" RPM"},
                    {"Type":"Control","Text":"Fan control","SensorId":"/lpc/chip/0/control/1","RawValue":44}
                ]}
            ]});
            write!(conn, "HTTP/1.0 200 OK\r\n\r\n{data}").unwrap();
        });
        let out = fetch(address).unwrap();
        server.join().unwrap();
        assert_eq!(out.state, LibreState::Ready);
        assert_eq!(out.temperatures.len(), 2);
        assert!(out.temperatures[0].cpu && out.temperatures[0].value == 47.5);
        assert!(out.temperatures[1].board && !out.temperatures[1].cpu);
        assert_eq!(
            out.fans.iter().map(|f| f.value).collect::<Vec<_>>(),
            [0.0, 960.0]
        );
        assert!(fetch(address).is_err());
    }

    #[test]
    fn rejects_redirects_bad_payloads_and_old_results() {
        for input in [
            b"HTTP/1.0 302 Found\r\n\r\n".as_slice(),
            b"HTTP/1.0 200 OK\r\n\r\n{}",
            b"invalid",
        ] {
            assert_eq!(decode(input).unwrap_err(), LibreState::Failed);
        }
        assert_eq!(
            decode(b"HTTP/1.0 401 Unauthorized\r\n\r\n").unwrap_err(),
            LibreState::Unauthorized
        );
        let mut reader = Reader {
            started: Some(Instant::now()),
            ..Default::default()
        };
        reader.latest.received_at_ms = Some(1);
        assert_eq!(reader.sample(true).state, LibreState::Failed);
        assert_eq!(reader.sample(false).state, LibreState::Off);
    }
}
