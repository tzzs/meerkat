//! One row per observation-local hour, app and optional host. A host is a
//! dimension of the foreground interval. It never receives a second copy.
//! Only completed intervals reach this layer. There is no open session to
//! replay on restart and no persisted event timestamp or window identity.
use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveDateTime, Timelike, Utc};
use rusqlite::{params, Connection, Error, Result};
use serde::Serialize;

const FLUSH_MS: i64 = 30_000;
const MAX_ROWS: usize = 100_000;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Row {
    pub date: String,
    pub hour: u32,
    pub app: String,
    pub site: Option<String>,
    pub ms: i64,
}

pub struct Store {
    db: Connection,
    pending_ms: i64,
}

fn day(text: &str) -> Result<i32> {
    let date = NaiveDate::parse_from_str(text, "%Y-%m-%d").map_err(|_| Error::InvalidQuery)?;
    if date.to_string() != text {
        return Err(Error::InvalidQuery);
    }
    Ok(date.num_days_from_ce())
}

fn host_only(host: &str) -> bool {
    host.len() <= 253
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

// Work on UTC instants. Mapping local time back to UTC would be ambiguous
// during fall-back and can fail completely during spring-forward.
fn split(
    start: i64,
    end: i64,
    local: impl Fn(DateTime<Utc>) -> NaiveDateTime,
    mut add: impl FnMut(i32, u32, i64) -> Result<()>,
) -> Result<()> {
    let bucket = |ms| -> Result<(i32, u32)> {
        let at = local(DateTime::from_timestamp_millis(ms).ok_or(Error::InvalidQuery)?);
        Ok((at.num_days_from_ce(), at.hour()))
    };
    let first = bucket(start)?;
    let last = bucket(end - 1)?;
    if first == last {
        return add(first.0, first.1, end - start);
    }

    // A sample spans at most five seconds. Find the exact first instant of
    // the next civil hour even for time zones with fractional-hour offsets.
    let (mut lo, mut hi) = (start, end - 1);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if bucket(mid)? == first {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    add(first.0, first.1, hi - start)?;
    add(last.0, last.1, end - hi)
}

const ADD: &str = "INSERT INTO usage(day, app, site, hour, ms) VALUES (?1, ?2, ?3, ?4, ?5)
                   ON CONFLICT(day, app, site, hour) DO UPDATE SET ms = usage.ms + excluded.ms";

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_millis(250))?;
        // No enduring WAL or on-disk sort files. Scrub deleted cells and
        // return free pages on commit. Bound the new database to 64 MiB.
        db.execute_batch(
            "PRAGMA trusted_schema = OFF;
             PRAGMA page_size = 4096;
             PRAGMA max_page_count = 16384;
             PRAGMA cache_size = -2048;
             PRAGMA journal_mode = DELETE;
             PRAGMA secure_delete = ON;
             PRAGMA auto_vacuum = FULL;
             PRAGMA temp_store = MEMORY;
             CREATE TABLE IF NOT EXISTS usage(
               day INTEGER NOT NULL,
               app TEXT NOT NULL,
               site TEXT NOT NULL,
               hour INTEGER NOT NULL CHECK(hour BETWEEN 0 AND 23),
               ms INTEGER NOT NULL CHECK(ms > 0),
               PRIMARY KEY(day, app, site, hour)
             ) WITHOUT ROWID;",
        )?;
        Ok(Self { db, pending_ms: 0 })
    }

    // A single connection makes even uncommitted counters immediately visible
    // to queries. Batch fsyncs and commit both halves of a split atomically.
    fn stage(&mut self, update: impl FnOnce(&Connection) -> Result<()>) -> Result<()> {
        if self.db.is_autocommit() {
            self.db.execute_batch("BEGIN IMMEDIATE")?;
        }
        if let Err(err) = update(&self.db) {
            self.rollback();
            return Err(err);
        }
        Ok(())
    }

    fn rollback(&mut self) {
        self.pending_ms = 0;
        let _ = self.db.execute_batch("ROLLBACK");
    }

    pub fn flush(&mut self) -> Result<()> {
        if !self.db.is_autocommit() {
            if let Err(err) = self.db.execute_batch("COMMIT") {
                self.rollback();
                return Err(err);
            }
        }
        self.pending_ms = 0;
        Ok(())
    }

    pub fn record(
        &mut self,
        start_ms: i64,
        end_ms: i64,
        app: &str,
        site: Option<&str>,
    ) -> Result<()> {
        self.record_in(start_ms, end_ms, app, site, |at| {
            at.with_timezone(&Local).naive_local()
        })
    }

    fn record_in(
        &mut self,
        start_ms: i64,
        end_ms: i64,
        app: &str,
        site: Option<&str>,
        local: impl Fn(DateTime<Utc>) -> NaiveDateTime,
    ) -> Result<()> {
        let elapsed = end_ms.checked_sub(start_ms).ok_or(Error::InvalidQuery)?;
        if !(1..=5000).contains(&elapsed)
            || app.trim().is_empty()
            || app.len() > 1024
            || app.contains(['/', '\\', ':', '?'])
            || app.chars().any(char::is_control)
            || site.is_some_and(|s| !host_only(s))
        {
            return Err(Error::InvalidQuery);
        }
        self.stage(|db| {
            let mut stmt = db.prepare_cached(ADD)?;
            split(start_ms, end_ms, local, |day, hour, ms| {
                stmt.execute(params![day, app, site.unwrap_or(""), hour, ms])?;
                Ok(())
            })
        })?;
        self.pending_ms += elapsed;
        if self.pending_ms >= FLUSH_MS {
            self.flush()?;
        }
        Ok(())
    }

    /// Half-open local calendar range. The table order lets SQLite stream
    /// the daily aggregates without sorting a year's worth of hourly rows.
    pub fn rows(&self, start: &str, end: &str) -> Result<Vec<Row>> {
        let (start, end) = (day(start)?, day(end)?);
        if end <= start {
            return Err(Error::InvalidQuery);
        }
        let sql = if end - start == 1 {
            "SELECT day, hour, app, site, ms FROM usage WHERE day >= ?1 AND day < ?2
             ORDER BY hour, app, site LIMIT ?3"
        } else {
            "SELECT day, 0, app, site, sum(ms) FROM usage WHERE day >= ?1 AND day < ?2
             GROUP BY day, app, site ORDER BY day, app, site LIMIT ?3"
        };
        let mut stmt = self.db.prepare_cached(sql)?;
        let mut cursor = stmt.query(params![start, end, MAX_ROWS as i64 + 1])?;
        let mut out = Vec::new();
        let mut chars = 0;
        while let Some(row) = cursor.next()? {
            let day =
                NaiveDate::from_num_days_from_ce_opt(row.get(0)?).ok_or(Error::InvalidQuery)?;
            let app: String = row.get(2)?;
            let site: String = row.get(3)?;
            chars += app.len() + site.len();
            // A visible failure is preferable to a silently partial total.
            if out.len() >= MAX_ROWS || chars > 8 * 1024 * 1024 {
                return Err(Error::InvalidQuery);
            }
            out.push(Row {
                date: day.to_string(),
                hour: row.get(1)?,
                app,
                site: (!site.is_empty()).then_some(site),
                ms: row.get(4)?,
            });
        }
        Ok(out)
    }

    pub fn prune(&mut self, today: &str, days: u32) -> Result<()> {
        if !matches!(days, 7 | 30 | 90 | 365 | 730) {
            return Err(Error::InvalidQuery);
        }
        let first = day(today)? - days as i32 + 1;
        self.stage(|db| {
            db.execute("DELETE FROM usage WHERE day < ?1", [first])?;
            Ok(())
        })?;
        self.flush()
    }

    pub fn clear(&mut self) -> Result<()> {
        self.stage(|db| db.execute_batch("DELETE FROM usage"))?;
        self.flush()
    }

    pub fn clear_sites(&mut self) -> Result<()> {
        // Merge with any existing unattributed time in the very same hour.
        self.stage(|db| {
            db.execute_batch(
                "INSERT INTO usage(day, app, site, hour, ms)
                 SELECT day, app, '', hour, ms FROM usage WHERE site <> ''
                 ON CONFLICT(day, app, site, hour) DO UPDATE SET ms = usage.ms + excluded.ms;
                 DELETE FROM usage WHERE site <> '';",
            )
        })?;
        self.flush()
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        let _ = self.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, TimeZone};
    use std::{
        fs,
        time::{Instant, SystemTime, UNIX_EPOCH},
    };

    fn fixture() -> Store {
        Store::open(Path::new(":memory:")).unwrap()
    }

    fn with_file(f: impl FnOnce(&Path)) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("meerkat-screen-{}-{nonce}.db", std::process::id()));
        fs::File::create_new(&path).unwrap();
        f(&path);
        fs::remove_file(path).unwrap();
    }

    fn utc(iso: &str) -> i64 {
        DateTime::parse_from_rfc3339(iso)
            .unwrap()
            .timestamp_millis()
    }

    fn total(rows: &[Row]) -> i64 {
        rows.iter().map(|r| r.ms).sum()
    }

    #[test]
    fn civil_midnight_crosses_week_month_and_year_in_a_fractional_time_zone() {
        let mut store = fixture();
        let midnight = utc("2024-01-01T00:00:00+05:45");
        let zone = FixedOffset::east_opt(5 * 3600 + 45 * 60).unwrap();
        store
            .record_in(midnight - 701, midnight + 1299, "Editor", None, |t| {
                t.with_timezone(&zone).naive_local()
            })
            .unwrap();
        let before = store.rows("2023-12-31", "2024-01-01").unwrap();
        let after = store.rows("2024-01-01", "2024-01-02").unwrap();
        assert_eq!((before[0].hour, before[0].ms), (23, 701));
        assert_eq!((after[0].hour, after[0].ms), (0, 1299));
        for (start, end, ms) in [
            ("2023-12-25", "2024-01-01", 701),
            ("2024-01-01", "2024-01-08", 1299),
            ("2024-01-01", "2024-02-01", 1299),
            ("2024-01-01", "2025-01-01", 1299),
            ("2023-12-31", "2024-01-02", 2000),
        ] {
            assert_eq!(total(&store.rows(start, end).unwrap()), ms);
        }
    }

    #[test]
    fn spring_gap_has_no_phantom_hour_and_repeated_fall_hour_counts_real_time() {
        let mut store = fixture();
        for (transition, before, after, start, end, expected) in [
            (
                "2024-03-10T07:00:00Z",
                5,
                4,
                "2024-03-10",
                "2024-03-11",
                vec![(1, 1000), (3, 2000)],
            ),
            (
                "2024-11-03T06:00:00Z",
                4,
                5,
                "2024-11-03",
                "2024-11-04",
                vec![(1, 3000)],
            ),
        ] {
            let at = utc(transition);
            store
                .record_in(at - 1000, at + 2000, "App", None, |t| {
                    let offset = if t.timestamp_millis() < at {
                        before
                    } else {
                        after
                    };
                    t.with_timezone(&FixedOffset::west_opt(offset * 3600).unwrap())
                        .naive_local()
                })
                .unwrap();
            let rows = store.rows(start, end).unwrap();
            assert_eq!(
                rows.iter().map(|r| (r.hour, r.ms)).collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn empty_short_and_malformed_samples() {
        let mut store = fixture();
        assert!(store.rows("2024-01-01", "2024-01-02").unwrap().is_empty());
        assert!(store.rows("2024-02-30", "2024-03-01").is_err());
        assert!(store.rows("2024-01-02", "2024-01-01").is_err());
        for (start, end) in [(1, 1), (10, 9), (0, 5001), (i64::MIN, i64::MAX)] {
            assert!(store.record(start, end, "Example", None).is_err());
        }
        for site in [
            "",
            "https://test.invalid",
            "test.invalid/path",
            "user@host.invalid",
            "test.invalid?q",
            "example..org",
            "example.org:8080",
        ] {
            assert!(store.record(1, 2, "Example", Some(site)).is_err());
        }
        assert!(store
            .record(1, 2, r"C:\People\Fixture\app.exe", None)
            .is_err());
        let at = utc("2024-02-29T23:59:59.999Z");
        store
            .record_in(at, at + 1, "Editor", None, |t| t.naive_utc())
            .unwrap();
        assert_eq!(total(&store.rows("2024-02-01", "2024-03-01").unwrap()), 1);
        assert!(store.rows("2024-03-01", "2024-03-02").unwrap().is_empty());
    }

    #[test]
    fn privacy_clear_erases_hosts_but_keeps_accurate_browser_totals_across_restarts() {
        with_file(|path| {
            let mut db = Store::open(path).unwrap();
            let t = utc("2024-07-17T12:00:00Z");
            let range = |s: &Store| s.rows("2024-07-17", "2024-07-18").unwrap();
            for (i, site) in [
                None,
                Some("erase-a.invalid"),
                Some("erase-b.invalid"),
                Some("erase-a.invalid"),
            ]
            .into_iter()
            .enumerate()
            {
                let at = t + i as i64 * 1000;
                db.record_in(at, at + 1000, "BrowserFixture", site, |t| t.naive_utc())
                    .unwrap();
            }
            assert_eq!(total(&range(&db)), 4000);
            assert_eq!(range(&db).len(), 3);
            db.flush().unwrap();
            let contains = |s: &str| {
                fs::read(path)
                    .unwrap()
                    .windows(s.len())
                    .any(|w| w == s.as_bytes())
            };
            assert!(contains("erase-a.invalid"));
            db.clear_sites().unwrap();
            db.clear_sites().unwrap();
            drop(db);
            assert!(!contains("erase-a.invalid") && !contains("erase-b.invalid"));
            let mut db = Store::open(path).unwrap();
            let rows = range(&db);
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].site, None);
            assert_eq!(rows[0].ms, 4000);
            db.clear().unwrap();
            drop(db);
            assert!(!contains("BrowserFixture"));
            assert!(range(&Store::open(path).unwrap()).is_empty());
        });
    }

    #[test]
    fn uncommitted_work_disappears_without_replaying_a_prior_session() {
        with_file(|path| {
            let mut store = Store::open(path).unwrap();
            let t = utc("2025-06-01T12:00:00Z");
            for n in 0..7 {
                let at = t + n * 5000;
                store
                    .record_in(at, at + 5000, "Example", None, |t| t.naive_utc())
                    .unwrap();
            }
            assert_eq!(
                total(&store.rows("2025-06-01", "2025-06-02").unwrap()),
                35000
            );
            // Drop the raw connection without running the normal Store flush.
            store.db = Connection::open_in_memory().unwrap();
            let reopened = Store::open(path).unwrap();
            assert_eq!(
                total(&reopened.rows("2025-06-01", "2025-06-02").unwrap()),
                30000
            );
        });
    }

    #[test]
    fn retention_includes_today_and_removes_only_older_local_dates() {
        let mut store = fixture();
        let today = utc("2024-03-01T00:00:00Z");
        for i in 0..731 {
            let t = today - i * 86_400_000;
            store
                .record_in(t, t + 1000, "Editor", None, |t| t.naive_utc())
                .unwrap();
        }
        assert!(store.prune("2024-03-01", 0).is_err());
        for days in [730, 365, 90, 30, 7] {
            store.prune("2024-03-01", days).unwrap();
            let rows = store.rows("2022-01-01", "2024-03-02").unwrap();
            assert_eq!(rows.len(), days as usize);
            assert_eq!(rows.last().unwrap().date, "2024-03-01");
        }
    }

    #[test]
    #[ignore = "manual local benchmark, synthetic input only"]
    fn screen_store_two_years() {
        with_file(|path| {
            let mut store = Store::open(path).unwrap();
            let first = day("2024-01-01").unwrap();
            let started = Instant::now();
            // 730 days, 12 observed hours/day, 8 active hours/day. Populate
            // the same hourly keys in bulk rather than replay 4.2M ticks.
            let tx = store.db.transaction().unwrap();
            {
                let mut stmt = tx.prepare(ADD).unwrap();
                for d in 0..730 {
                    for hour in 8..20 {
                        for n in 0..12 {
                            let (app, site) = if n < 4 {
                                (format!("app-{}.exe", (hour + n) % 12), String::new())
                            } else {
                                (
                                    "browser.exe".to_owned(),
                                    format!("site-{}.invalid", (n + hour * 4 + d) % 64),
                                )
                            };
                            stmt.execute(params![first + d, app, site, hour, 200_000])
                                .unwrap();
                        }
                    }
                }
            }
            tx.commit().unwrap();
            let fill = started.elapsed();
            let count: i64 = store
                .db
                .query_row("SELECT count(*) FROM usage", [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 105120);
            let size = fs::metadata(path).unwrap().len();
            let read = Instant::now();
            let year = store.rows("2024-01-01", "2025-01-01").unwrap();
            let query = read.elapsed();
            assert_eq!(total(&year), 366 * 8 * 3_600_000);
            let bytes = serde_json::to_vec(&year).unwrap().len();
            let writes = Instant::now();
            let start = Utc
                .with_ymd_and_hms(2025, 12, 30, 20, 0, 0)
                .unwrap()
                .timestamp_millis();
            for i in 0..300 {
                let t = start + i * 1000;
                store.record(t, t + 1000, "Test app", None).unwrap();
            }
            store.flush().unwrap();
            eprintln!("730 days, {count} hourly rows, {size} bytes, seed {fill:?}; 2024 {} daily rows, {bytes} JSON bytes, query {query:?}; 300 synthetic 1s samples including 10 commits {:?}",year.len(),writes.elapsed());
        });
    }
}
