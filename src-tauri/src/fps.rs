//! PresentMon is the only FPS source. A missing or stale CSV is reported as no measurement,
//! never as a number derived from refresh rate or GPU utilisation.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::{Duration, SystemTime};

use crate::models::FpsSource;

const FILE_NAME: &str = "presentmon.csv";
const COLUMN: &str = "MsBetweenPresents";
const PID_COLUMN: &str = "ProcessID";
const APP_COLUMN: &str = "Application";
const TAIL_BYTES: u64 = 16 * 1024;
const MAX_AGE: Duration = Duration::from_secs(5);

/// FPS from the newest presentation in PresentMon's log, if it is still current.
pub fn last_fps(data_dir: &Path) -> (Option<f64>, FpsSource) {
    last_fps_for(data_dir, None, None)
}

/// FPS from recent PresentMon rows, filtered to `target_pids` / `target_name` when provided
/// (averaging `MsBetweenPresents` over the recent tail window) or falling back to the last valid
/// row when no target is given.
pub fn last_fps_for(
    data_dir: &Path,
    target_pids: Option<&[u32]>,
    target_name: Option<&str>,
) -> (Option<f64>, FpsSource) {
    let path = data_dir.join(FILE_NAME);
    let Ok(modified) = std::fs::metadata(&path).and_then(|meta| meta.modified()) else {
        return (None, FpsSource::None);
    };
    if !SystemTime::now().duration_since(modified).is_ok_and(|age| age <= MAX_AGE) {
        return (None, FpsSource::None);
    }
    let has_target = target_pids.is_some_and(|pids| !pids.is_empty())
        || target_name.is_some_and(|name| !name.trim().is_empty());
    let reading = if has_target {
        read_filtered_fps(&path, target_pids, target_name)
    } else {
        read_last_fps(&path)
    };
    match reading.ok().flatten() {
        Some(fps) => (Some(fps), FpsSource::PresentMon),
        None => (None, FpsSource::None),
    }
}

fn read_last_fps(path: &Path) -> std::io::Result<Option<f64>> {
    let mut file = File::open(path)?;
    let mut header = String::new();
    {
        let mut reader = BufReader::new(&file);
        if reader.read_line(&mut header)? == 0 {
            return Ok(None);
        }
    }
    Ok(fps_from_header_and_row(&header, &last_line(&mut file)?))
}

fn read_filtered_fps(
    path: &Path,
    target_pids: Option<&[u32]>,
    target_name: Option<&str>,
) -> std::io::Result<Option<f64>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut header = String::new();
    let header_end = {
        let mut reader = BufReader::new(&file);
        if reader.read_line(&mut header)? == 0 {
            return Ok(None);
        }
        reader.stream_position()?
    };
    if len <= header_end {
        return Ok(None);
    }
    let remaining = len - header_end;
    let truncated = remaining > TAIL_BYTES;
    let seek_to = if truncated { len - TAIL_BYTES } else { header_end };
    file.seek(SeekFrom::Start(seek_to))?;
    let mut bytes = Vec::with_capacity((len - seek_to) as usize);
    file.read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    let body = if truncated {
        match text.find('\n') {
            Some(pos) => &text[pos + 1..],
            None => "",
        }
    } else {
        text.as_ref()
    };
    Ok(fps_from_header_and_tail(&header, body, target_pids, target_name))
}

/// The last non-empty CSV record without reading the whole log, which PresentMon appends to for hours.
fn last_line(file: &mut File) -> std::io::Result<String> {
    let len = file.metadata()?.len();
    if len == 0 {
        return Ok(String::new());
    }
    let mut end = len;
    // Skip any trailing blank or whitespace-only lines.
    while end > 0 {
        let take = end.min(4096);
        let start = end - take;
        file.seek(SeekFrom::Start(start))?;
        let mut chunk = vec![0u8; take as usize];
        file.read_exact(&mut chunk)?;
        if let Some(pos) = chunk.iter().rposition(|b| !matches!(b, b'\n' | b'\r' | b' ' | b'\t')) {
            end = start + pos as u64 + 1;
            break;
        }
        end = start;
    }
    if end == 0 {
        return Ok(String::new());
    }

    let mut tail = Vec::new();
    while end > 0 {
        let take = end.min(4096);
        let start = end - take;
        file.seek(SeekFrom::Start(start))?;
        let mut chunk = vec![0u8; take as usize];
        file.read_exact(&mut chunk)?;
        if let Some(index) = chunk.iter().rposition(|byte| *byte == b'\n') {
            let mut line = chunk[index + 1..].to_vec();
            line.extend_from_slice(&tail);
            return Ok(String::from_utf8_lossy(&line).into_owned());
        }
        let mut next = chunk;
        next.extend_from_slice(&tail);
        tail = next;
        end = start;
    }
    Ok(String::from_utf8_lossy(&tail).into_owned())
}

/// Parses one CSV record. PresentMon quotes fields that can contain commas.
fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = line.trim_end_matches(['\r', '\n']).chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if quoted && chars.peek() == Some(&'"') => {
                field.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => fields.push(std::mem::take(&mut field)),
            _ => field.push(ch),
        }
    }
    fields.push(field);
    fields
}

fn fps_from_header_and_row(header: &str, row: &str) -> Option<f64> {
    let index = parse_csv_line(header)
        .iter()
        .position(|name| name.trim().eq_ignore_ascii_case(COLUMN))?;
    let raw = parse_csv_line(row).get(index)?.trim().parse::<f64>().ok()?;
    (raw.is_finite() && raw > 0.0).then_some(1000.0 / raw)
}

fn app_name_matches(csv_app: &str, target: &str) -> bool {
    let normalize = |value: &str| {
        let base = value.trim().rsplit(['\\', '/']).next().unwrap_or("").to_lowercase();
        base.strip_suffix(".exe").unwrap_or(&base).to_string()
    };
    let a = normalize(csv_app);
    let b = normalize(target);
    !a.is_empty() && a == b
}

fn fps_from_header_and_tail(
    header: &str,
    body: &str,
    target_pids: Option<&[u32]>,
    target_name: Option<&str>,
) -> Option<f64> {
    let cols = parse_csv_line(header);
    let ms_idx = cols.iter().position(|name| name.trim().eq_ignore_ascii_case(COLUMN))?;
    let pid_idx = cols.iter().position(|name| name.trim().eq_ignore_ascii_case(PID_COLUMN));
    let app_idx = cols.iter().position(|name| name.trim().eq_ignore_ascii_case(APP_COLUMN));

    let pids = target_pids.filter(|p| !p.is_empty());
    let name = target_name.map(str::trim).filter(|n| !n.is_empty());

    // If the CSV carries neither ProcessID nor Application columns, fall back to the last valid row.
    if (pids.is_none() && name.is_none()) || (pid_idx.is_none() && app_idx.is_none()) {
        for line in body.lines().rev() {
            if line.trim().is_empty() {
                continue;
            }
            let fields = parse_csv_line(line);
            if let Some(raw) = fields.get(ms_idx).and_then(|v| v.trim().parse::<f64>().ok()) {
                if raw.is_finite() && raw > 0.0 {
                    return Some(1000.0 / raw);
                }
            }
        }
        return None;
    }

    let mut sum_ms = 0.0f64;
    let mut count = 0usize;
    for line in body.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let fields = parse_csv_line(line);
        let pid_matches = pids.is_some_and(|wanted| {
            pid_idx
                .and_then(|idx| fields.get(idx))
                .and_then(|v| v.trim().parse::<u32>().ok())
                .is_some_and(|pid| wanted.contains(&pid))
        });
        let name_matches = name.is_some_and(|wanted| {
            app_idx
                .and_then(|idx| fields.get(idx))
                .is_some_and(|app| app_name_matches(app, wanted))
        });
        if !pid_matches && !name_matches {
            continue;
        }
        if let Some(raw) = fields.get(ms_idx).and_then(|v| v.trim().parse::<f64>().ok()) {
            if raw.is_finite() && raw > 0.0 {
                sum_ms += raw;
                count += 1;
            }
        }
    }
    if count == 0 {
        return None;
    }
    let avg_ms = sum_ms / count as f64;
    (avg_ms.is_finite() && avg_ms > 0.0).then_some(1000.0 / avg_ms)
}

#[cfg(test)]
fn fps_from_csv(text: &str) -> Option<f64> {
    let mut lines = text.lines().filter(|line| !line.trim().is_empty());
    let header = lines.next()?;
    let row = lines.last()?;
    fps_from_header_and_row(header, row)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_frame_time_is_converted_to_frames_per_second() {
        let csv = "FrameNumber,MsBetweenPresents,ProcessID\n1,20.0,42\n2,16.0,42\n";
        assert_eq!(fps_from_csv(csv), Some(62.5));
    }

    #[test]
    fn the_column_is_found_by_name_not_by_position() {
        let csv = "\"Frame info, raw\",MsBetweenPresents,GPUUtilization\n\"a,b\",8,90\n";
        assert_eq!(fps_from_csv(csv), Some(125.0));
    }

    #[test]
    fn a_missing_or_unusable_frame_time_is_no_measurement() {
        assert_eq!(fps_from_csv("FrameNumber,GpuUtilization\n1,99\n"), None);
        assert_eq!(fps_from_csv("MsBetweenPresents\n0\n"), None);
        assert_eq!(fps_from_csv("MsBetweenPresents\nNaN\n"), None);
        assert_eq!(fps_from_csv("MsBetweenPresents\n\n"), None);
        assert_eq!(fps_from_csv(""), None);
    }

    #[test]
    fn a_stale_presentmon_log_is_not_used() {
        let dir = std::env::temp_dir().join(format!("meerkat-fps-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        std::fs::write(&path, "MsBetweenPresents\n16\n").unwrap();
        assert_eq!(last_fps(&dir), (Some(62.5), FpsSource::PresentMon));

        let old = SystemTime::now() - MAX_AGE - Duration::from_secs(1);
        std::fs::OpenOptions::new().write(true).open(&path).unwrap().set_modified(old).unwrap();
        assert_eq!(last_fps(&dir), (None, FpsSource::None));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn last_line_handles_multi_chunk_lines_and_trailing_blank_lines() {
        let dir = std::env::temp_dir().join(format!("meerkat-fps-chunk-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("long.csv");
        let padding = "x".repeat(5000);
        let expected = format!("row2,{padding},16.0");
        std::fs::write(&path, format!("header\n{expected}\r\n\r\n   \n")).unwrap();

        let mut file = File::open(&path).unwrap();
        assert_eq!(last_line(&mut file).unwrap(), expected);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn filtered_fps_averages_matching_target_pid_rows_and_ignores_others() {
        let dir = std::env::temp_dir().join(format!("meerkat-fps-filter-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        let csv = concat!(
            "Application,ProcessID,MsBetweenPresents\n",
            "dwm.exe,100,16.0\n",
            "game.exe,200,10.0\n",
            "dwm.exe,100,50.0\n",
            "game.exe,200,30.0\n",
            "dwm.exe,100,100.0\n",
        );
        std::fs::write(&path, csv).unwrap();

        // Target PID 200 has MsBetweenPresents = 10.0 and 30.0 -> avg 20.0 ms -> 50.0 FPS.
        assert_eq!(last_fps_for(&dir, Some(&[200]), None), (Some(50.0), FpsSource::PresentMon));
        // Target by process name matches the same rows.
        assert_eq!(last_fps_for(&dir, None, Some("game.exe")), (Some(50.0), FpsSource::PresentMon));
        // A PID with no rows in the log reports no measurement instead of dwm.exe's FPS.
        assert_eq!(last_fps_for(&dir, Some(&[999]), None), (None, FpsSource::None));
        // No target falls back to the last valid row (100.0 ms -> 10.0 FPS).
        assert_eq!(last_fps(&dir), (Some(10.0), FpsSource::PresentMon));
        std::fs::remove_dir_all(&dir).ok();
    }
}
