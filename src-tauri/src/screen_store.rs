//! One row per observation-local hour, app and optional host. A host is a
//! dimension of the foreground interval. It never receives a second copy.
//! Only completed intervals reach this layer. There is no open session to
//! replay on restart and no persisted event timestamp or window identity.
use std::path::Path;
use std::time::Duration;

use crate::screen_foreground::clean_name;
use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveDateTime, Timelike, Utc};
use rusqlite::{params, Connection, Error, ErrorCode, Result};
use serde::Serialize;

const FLUSH_MS: i64 = 30_000;
const MAX_ROWS: usize = 100_000;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Row {
    pub date: String,
    pub hour: u32,
    pub app: String,
    #[serde(rename = "displayName", skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub site: Option<String>,
    pub ms: i64,
}

pub struct Store {
    db: Connection,
    pending_ms: i64,
    has_labels: bool,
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
        Self::open_with_limit(path, 16_384)
    }

    fn open_with_limit(path: &Path, max_pages: u32) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_millis(250))?;
        // No enduring WAL or on-disk sort files. Scrub deleted cells and
        // return free pages on commit. Bound the new database to 64 MiB.
        db.execute_batch(&format!(
            "PRAGMA trusted_schema = OFF;
             PRAGMA page_size = 4096;
             PRAGMA max_page_count = {max_pages};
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
        ))?;
        let has_labels = Self::create_labels(&db)?;
        Ok(Self {
            db,
            pending_ms: 0,
            has_labels,
        })
    }

    fn create_labels(db: &Connection) -> Result<bool> {
        // A legacy database can already occupy every page. Its usage must
        // remain readable and deletable even if no new table can be allocated.
        match db.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_labels(
               day INTEGER NOT NULL,
               app TEXT NOT NULL,
               label TEXT,
               PRIMARY KEY(day, app)
             ) WITHOUT ROWID;",
        ) {
            Ok(()) => Ok(true),
            Err(e) if e.sqlite_error_code() == Some(ErrorCode::DiskFull) => Ok(false),
            Err(e) => Err(e),
        }
    }

    fn finish_removal(&mut self) -> Result<()> {
        self.flush()?;
        // FULL auto-vacuum returns space at commit. Retry only after that.
        if !self.has_labels {
            self.has_labels = Self::create_labels(&self.db)?;
        }
        Ok(())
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
        label: Option<&str>,
    ) -> Result<()> {
        self.record_in(start_ms, end_ms, app, site, label, |at| {
            at.with_timezone(&Local).naive_local()
        })
    }

    fn record_in(
        &mut self,
        start_ms: i64,
        end_ms: i64,
        app: &str,
        site: Option<&str>,
        label: Option<&str>,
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
        let label = if self.has_labels {
            label.and_then(clean_name)
        } else {
            None
        };
        self.stage(|db| {
            let mut stmt = db.prepare_cached(ADD)?;
            split(start_ms, end_ms, local, |day, hour, ms| {
                stmt.execute(params![day, app, site.unwrap_or(""), hour, ms])?;
                if let Some(label) = label {
                    // A name is descriptive only. Two installations may use
                    // the same exe key. NULL denotes a conflict for that day.
                    db.prepare_cached(
                        "INSERT INTO app_labels(day, app, label) VALUES (?1, ?2, ?3)
                         ON CONFLICT(day, app) DO UPDATE SET label = NULL
                         WHERE app_labels.label <> excluded.label",
                    )?
                    .execute(params![day, app, label])?;
                }
                Ok(())
            })
        })?;
        self.pending_ms += elapsed;
        if self.pending_ms >= FLUSH_MS {
            self.flush()?;
        }
        Ok(())
    }

    pub fn day_total(&self, date: NaiveDate) -> Result<Option<i64>> {
        self.db
            .prepare_cached("SELECT sum(ms) FROM usage WHERE day = ?1")?
            .query_row([date.num_days_from_ce()], |row| row.get(0))
    }

    /// Half-open local calendar range. The table order lets SQLite stream
    /// the daily aggregates without sorting a year's worth of hourly rows.
    pub fn rows(&self, start: &str, end: &str) -> Result<Vec<Row>> {
        let (start, end) = (day(start)?, day(end)?);
        if end <= start {
            return Err(Error::InvalidQuery);
        }
        let usage = if end - start == 1 {
            "SELECT day, hour, app, site, ms, names.label FROM usage LEFT JOIN names USING(app)
             WHERE day >= ?1 AND day < ?2 ORDER BY hour, app, site LIMIT ?3"
        } else {
            "SELECT day, 0, app, site, sum(ms), names.label FROM usage LEFT JOIN names USING(app)
             WHERE day >= ?1 AND day < ?2 GROUP BY day, app, site ORDER BY day, app, site LIMIT ?3"
        };
        // One row per exe, only when the available descriptions agree across
        // this period. Older stores have usage but no labels and stay readable.
        let names = if self.has_labels {
            "SELECT app, min(label) AS label FROM app_labels
             WHERE day >= ?1 AND day < ?2 GROUP BY app
             HAVING count(*) = count(label) AND min(label) = max(label)"
        } else {
            "SELECT NULL AS app, NULL AS label WHERE 0"
        };
        let sql = format!("WITH names AS ({names}) {usage}");
        let mut stmt = self.db.prepare_cached(&sql)?;
        let mut cursor = stmt.query(params![start, end, MAX_ROWS as i64 + 1])?;
        let mut out = Vec::new();
        let mut chars = 0;
        while let Some(row) = cursor.next()? {
            let day =
                NaiveDate::from_num_days_from_ce_opt(row.get(0)?).ok_or(Error::InvalidQuery)?;
            let app: String = row.get(2)?;
            let site: String = row.get(3)?;
            let display_name = row
                .get::<_, Option<String>>(5)
                .ok()
                .flatten()
                .as_deref()
                .and_then(clean_name)
                .map(str::to_owned);
            chars += app.len() + site.len() + display_name.as_ref().map_or(0, String::len);
            // A visible failure is preferable to a silently partial total.
            if out.len() >= MAX_ROWS || chars > 8 * 1024 * 1024 {
                return Err(Error::InvalidQuery);
            }
            out.push(Row {
                date: day.to_string(),
                hour: row.get(1)?,
                app,
                display_name,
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
        let has_labels = self.has_labels;
        self.stage(|db| {
            db.execute("DELETE FROM usage WHERE day < ?1", [first])?;
            if has_labels {
                db.execute("DELETE FROM app_labels WHERE day < ?1", [first])?;
            }
            Ok(())
        })?;
        self.finish_removal()
    }

    pub fn clear(&mut self) -> Result<()> {
        let sql = if self.has_labels {
            "DELETE FROM usage; DELETE FROM app_labels;"
        } else {
            "DELETE FROM usage;"
        };
        self.stage(|db| db.execute_batch(sql))?;
        self.finish_removal()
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
        self.finish_removal()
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
            .record_in(midnight - 701, midnight + 1299, "Editor", None, None, |t| {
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
                .record_in(at - 1000, at + 2000, "App", None, None, |t| {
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
            assert!(store.record(start, end, "Example", None, None).is_err());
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
            assert!(store.record(1, 2, "Example", Some(site), None).is_err());
        }
        assert!(store
            .record(1, 2, r"C:\People\Fixture\app.exe", None, None)
            .is_err());
        let at = utc("2024-02-29T23:59:59.999Z");
        store
            .record_in(at, at + 1, "Editor", None, None, |t| t.naive_utc())
            .unwrap();
        assert_eq!(total(&store.rows("2024-02-01", "2024-03-01").unwrap()), 1);
        assert!(store.rows("2024-03-01", "2024-03-02").unwrap().is_empty());
    }

    // Fill otherwise out-of-range synthetic rows to the exact page budget
    // without constructing tens of thousands of named applications.
    fn full_legacy_store(path: &Path, limit: u32) -> Store {
        let mut old = Store::open(path).unwrap();
        let t = utc("2024-01-01T12:00:00Z");
        old.record_in(t, t + 1000, "old.exe", Some("old.example"), None, |t| {
            t.naive_utc()
        })
        .unwrap();
        old.flush().unwrap();
        old.db
            .execute_batch("DROP TABLE app_labels; BEGIN IMMEDIATE;")
            .unwrap();
        for n in 0..256 {
            let pages: u32 = old
                .db
                .query_row("PRAGMA page_count", [], |row| row.get(0))
                .unwrap();
            if pages >= limit {
                break;
            }
            // Use short, non-overflow cells for the final page so a b-tree
            // split and blob growth cannot request two pages at once.
            let bytes = if limit - pages == 1 && limit == 16_384 {
                512
            } else {
                (limit - pages).saturating_sub(4).clamp(1, 512) * 4092
            };
            old.db
                .execute(
                    "INSERT INTO usage VALUES (?1, zeroblob(?2), '', 0, 1)",
                    params![n, bytes],
                )
                .unwrap();
        }
        old.db.execute_batch("COMMIT").unwrap();
        assert_eq!(
            old.db
                .query_row("PRAGMA page_count", [], |row| row.get::<_, u32>(0))
                .unwrap(),
            limit
        );
        assert_eq!(
            old.db
                .query_row("PRAGMA freelist_count", [], |row| row.get::<_, u32>(0))
                .unwrap(),
            0
        );
        drop(old);
        let store = Store::open_with_limit(path, limit).unwrap();
        assert!(!store.has_labels);
        store
    }

    #[test]
    fn full_legacy_store_remains_usable_until_space_is_reclaimed() {
        with_file(|path| {
            let mut store = full_legacy_store(path, 10);
            let t = utc("2024-01-01T12:00:00Z");
            let range = |s: &Store| s.rows("2024-01-01", "2024-01-03").unwrap();
            assert_eq!(total(&range(&store)), 1000);
            store
                .record_in(
                    t + 1000,
                    t + 2000,
                    "old.exe",
                    Some("old.example"),
                    Some("App"),
                    |t| t.naive_utc(),
                )
                .unwrap();
            assert_eq!(
                store
                    .day_total(NaiveDate::from_ymd_opt(2024, 1, 1).unwrap())
                    .unwrap(),
                Some(2000)
            );
            assert_eq!(range(&store)[0].display_name, None);
            store.clear_sites().unwrap();
            assert_eq!(range(&store)[0].site, None);
            store.prune("2024-01-01", 7).unwrap();
            assert!(store.has_labels);
            store
                .record_in(t + 2000, t + 3000, "old.exe", None, Some("App"), |t| {
                    t.naive_utc()
                })
                .unwrap();
            assert_eq!(total(&range(&store)), 3000);
            assert_eq!(range(&store)[0].display_name.as_deref(), Some("App"));
        });
        with_file(|path| {
            let mut store = full_legacy_store(path, 10);
            store.clear().unwrap();
            assert!(store.has_labels);
            assert!(store.rows("2024-01-01", "2024-01-02").unwrap().is_empty());
        });
    }

    #[test]
    #[ignore = "manual test of the production 64 MiB page limit"]
    fn full_legacy_store_at_production_limit_can_be_cleared() {
        with_file(|path| {
            drop(full_legacy_store(path, 16_384));
            assert_eq!(fs::metadata(path).unwrap().len(), 64 * 1024 * 1024);
            let mut store = Store::open(path).unwrap();
            assert!(!store.has_labels);
            assert_eq!(
                total(&store.rows("2024-01-01", "2024-01-02").unwrap()),
                1000
            );
            store.clear().unwrap();
            assert!(store.has_labels);
            assert!(store.rows("2024-01-01", "2024-01-02").unwrap().is_empty());
        });
    }

    #[test]
    fn labels_are_optional_scoped_to_retention_and_never_change_usage_keys() {
        with_file(|path| {
            let mut store = Store::open(path).unwrap();
            let t = utc("2024-01-01T00:00:00Z");
            store
                .record_in(t, t + 500, "a.exe", None, None, |t| t.naive_utc())
                .unwrap();
            store.flush().unwrap();
            // A pre-upgrade database only has the original usage table.
            store.db.execute_batch("DROP TABLE app_labels").unwrap();
            drop(store);
            let mut store = Store::open(path).unwrap();
            let jan = |s: &Store| s.rows("2024-01-01", "2024-02-01").unwrap();
            let legacy = jan(&store);
            assert_eq!(total(&legacy), 500);
            assert!(serde_json::to_value(&legacy[0])
                .unwrap()
                .get("displayName")
                .is_none());
            let t = utc("2024-01-02T00:00:00Z");
            for app in ["a.exe", "b.exe"] {
                store
                    .record_in(t - 500, t + 500, app, None, Some("Text Editor"), |t| {
                        t.naive_utc()
                    })
                    .unwrap();
            }
            let rows = jan(&store);
            assert_eq!(rows.len(), 4);
            assert_eq!(total(&rows), 2500);
            assert_eq!(
                serde_json::to_value(&rows[0]).unwrap()["displayName"],
                "Text Editor"
            );
            store.prune("2024-01-08", 7).unwrap();
            assert_eq!(total(&jan(&store)), 1000);
            assert!(jan(&store)
                .iter()
                .all(|r| r.display_name.as_deref() == Some("Text Editor")));
            store.prune("2024-01-09", 7).unwrap();
            assert!(jan(&store).is_empty());
            let count: i64 = store
                .db
                .query_row("SELECT COUNT(*) FROM app_labels", [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0);
        });
    }

    #[test]
    fn inconsistent_or_corrupt_descriptions_never_relabel_an_aggregate() {
        let mut store = fixture();
        let t = utc("2024-01-01T00:00:00Z");
        let add = |s: &mut Store, at, label| {
            s.record_in(at, at + 1000, "app.exe", None, Some(label), |t| {
                t.naive_utc()
            })
            .unwrap()
        };
        add(&mut store, t, "First");
        add(&mut store, t + 86_400_000, "Second");
        let rows = store.rows("2024-01-01", "2024-01-03").unwrap();
        assert_eq!(total(&rows), 2000);
        assert!(rows.iter().all(|r| r.display_name.is_none()));
        let one = |s: &Store| s.rows("2024-01-01", "2024-01-02").unwrap();
        assert_eq!(one(&store)[0].display_name.as_deref(), Some("First"));
        add(&mut store, t + 1000, "Second");
        add(&mut store, t + 2000, "First");
        assert_eq!(one(&store)[0].display_name, None);
        store
            .db
            .execute_batch("UPDATE app_labels SET label = X'FFFF'")
            .unwrap();
        assert_eq!(one(&store)[0].display_name, None);
        assert_eq!(total(&one(&store)), 3000);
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
                db.record_in(
                    at,
                    at + 1000,
                    "BrowserFixture",
                    site,
                    Some("Example Browser"),
                    |t| t.naive_utc(),
                )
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
            assert_eq!(rows[0].display_name.as_deref(), Some("Example Browser"));
            assert_eq!(rows[0].ms, 4000);
            db.clear().unwrap();
            drop(db);
            assert!(!contains("BrowserFixture") && !contains("Example Browser"));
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
                    .record_in(at, at + 5000, "Example", None, None, |t| t.naive_utc())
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
                .record_in(t, t + 1000, "Editor", None, None, |t| t.naive_utc())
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
            tx.execute_batch(
                "INSERT INTO app_labels(day, app, label)
                 SELECT DISTINCT day, app, 'Example ' || substr(app, 1, length(app) - 4) FROM usage"
            ).unwrap();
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
            assert!(year.iter().all(|r| r.display_name.is_some()));
            let bytes = serde_json::to_vec(&year).unwrap().len();
            let writes = Instant::now();
            let start = Utc
                .with_ymd_and_hms(2025, 12, 30, 20, 0, 0)
                .unwrap()
                .timestamp_millis();
            for i in 0..300 {
                let t = start + i * 1000;
                store
                    .record(t, t + 1000, "Test app", None, Some("Test Application"))
                    .unwrap();
            }
            store.flush().unwrap();
            eprintln!("730 days, {count} hourly rows, {size} bytes, seed {fill:?}; 2024 {} daily rows, {bytes} JSON bytes, query {query:?}; 300 synthetic 1s samples including 10 commits {:?}",year.len(),writes.elapsed());
        });
    }
}
