use keycount_proto::{
    is_valid_day, sanitize_counts, sum_counts, AccessPolicy, CompareResponse, CompareSide,
    DailyTotal, DeviceRecord, KeyCounts, StatsResponse, SyncRequest, SyncResponse,
    UpdateDeviceRequest,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeMap;
use std::fmt;
use std::path::Path;
use std::sync::{Arc, Mutex};

pub const VALID_LAYOUTS: &[&str] = &["full", "98", "tkl", "75", "60"];

pub fn is_valid_layout(layout: &str) -> bool {
    VALID_LAYOUTS.contains(&layout)
}

#[derive(Debug)]
pub enum DbError {
    InvalidInput(String),
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
    Json(serde_json::Error),
    LockPoisoned,
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DbError::InvalidInput(msg) => write!(f, "{msg}"),
            DbError::Sqlite(err) => write!(f, "database error: {err}"),
            DbError::Io(err) => write!(f, "io error: {err}"),
            DbError::Json(err) => write!(f, "json error: {err}"),
            DbError::LockPoisoned => write!(f, "database lock poisoned"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(err: rusqlite::Error) -> Self {
        DbError::Sqlite(err)
    }
}

impl From<std::io::Error> for DbError {
    fn from(err: std::io::Error) -> Self {
        DbError::Io(err)
    }
}

impl From<serde_json::Error> for DbError {
    fn from(err: serde_json::Error) -> Self {
        DbError::Json(err)
    }
}

/// Returns today's date (`YYYY-MM-DD`) in local time using `libc::localtime_r`.
pub fn today() -> String {
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        libc::localtime_r(&now, &mut tm);
    }
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
}

/// Returns the current UTC timestamp in ISO-8601 format (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn now_iso8601_utc() -> String {
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        libc::gmtime_r(&now, &mut tm);
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec
    )
}

/// Howard Hinnant's Gregorian calendar algorithm: civil date -> days since 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Howard Hinnant's Gregorian calendar algorithm: days since 1970-01-01 -> `(year, month, day)`.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

/// Shift a `YYYY-MM-DD` date by `delta_days` days.
pub fn shift_date(day: &str, delta_days: i64) -> Option<String> {
    if !is_valid_day(day) {
        return None;
    }
    let y: i64 = day[0..4].parse().ok()?;
    let m: u32 = day[5..7].parse().ok()?;
    let d: u32 = day[8..10].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let serial = days_from_civil(y, m, d).checked_add(delta_days)?;
    let (ny, nm, nd) = civil_from_days(serial);
    if !(0..=9999).contains(&ny) {
        return None;
    }
    Some(format!("{ny:04}-{nm:02}-{nd:02}"))
}

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, DbError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path)?;
        init_schema(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, DbError> {
        let conn = Connection::open_in_memory()?;
        init_schema(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn sync_device(&self, req: SyncRequest) -> Result<SyncResponse, DbError> {
        let device_id = req.device.id.trim().to_string();
        if device_id.is_empty() {
            return Err(DbError::InvalidInput(
                "device.id must not be empty".to_string(),
            ));
        }

        let name = {
            let trimmed = req.device.name.trim();
            if trimmed.is_empty() {
                device_id.clone()
            } else {
                trimmed.to_string()
            }
        };

        let layout = {
            let trimmed = req.device.layout.trim();
            if is_valid_layout(trimmed) {
                trimmed.to_string()
            } else {
                "full".to_string()
            }
        };

        let now = now_iso8601_utc();
        let mut conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let tx = conn.transaction()?;

        tx.execute(
            "INSERT INTO devices (id, name, layout, manual_override, last_seen_at, created_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?4)
             ON CONFLICT(id) DO UPDATE SET
                 name = CASE WHEN devices.manual_override = 0 THEN excluded.name ELSE devices.name END,
                 layout = CASE WHEN devices.manual_override = 0 THEN excluded.layout ELSE devices.layout END,
                 last_seen_at = excluded.last_seen_at",
            params![device_id, name, layout, now],
        )?;

        let mut synced_days = 0usize;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO daily_counts (device_id, day, counts_json, total, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(device_id, day) DO UPDATE SET
                     counts_json = excluded.counts_json,
                     total = excluded.total,
                     updated_at = excluded.updated_at",
            )?;

            for snap in &req.days {
                if !is_valid_day(&snap.day) {
                    continue;
                }
                let sanitized = sanitize_counts(&snap.counts);
                let total = sum_counts(&sanitized);
                let counts_json = serde_json::to_string(&sanitized)?;
                stmt.execute(params![
                    device_id,
                    snap.day,
                    counts_json,
                    total as i64,
                    now
                ])?;
                synced_days += 1;
            }
        }

        tx.commit()?;

        Ok(SyncResponse {
            ok: true,
            device_id,
            synced_days,
        })
    }

    pub fn list_devices(&self) -> Result<Vec<DeviceRecord>, DbError> {
        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT
                 d.id,
                 d.name,
                 d.layout,
                 d.last_seen_at,
                 COALESCE(SUM(dc.total), 0) AS total_presses,
                 COUNT(dc.day) AS days_count
             FROM devices d
             LEFT JOIN daily_counts dc ON dc.device_id = d.id
             GROUP BY d.id
             ORDER BY d.last_seen_at DESC, d.created_at DESC, d.id ASC",
        )?;

        let rows = stmt.query_map([], map_device_record)?;
        let mut devices = Vec::new();
        for row in rows {
            devices.push(row?);
        }
        Ok(devices)
    }

    pub fn update_device(
        &self,
        id: &str,
        req: UpdateDeviceRequest,
    ) -> Result<Option<DeviceRecord>, DbError> {
        let name = match req.name {
            Some(n) => {
                let trimmed = n.trim().to_string();
                if trimmed.is_empty() {
                    return Err(DbError::InvalidInput("name must not be empty".to_string()));
                }
                Some(trimmed)
            }
            None => None,
        };

        let layout = match req.layout {
            Some(l) => {
                let trimmed = l.trim().to_string();
                if !is_valid_layout(&trimmed) {
                    return Err(DbError::InvalidInput(format!(
                        "invalid layout '{trimmed}'; expected one of: {}",
                        VALID_LAYOUTS.join(", ")
                    )));
                }
                Some(trimmed)
            }
            None => None,
        };

        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let affected = conn.execute(
            "UPDATE devices
             SET
                 name = COALESCE(?2, name),
                 layout = COALESCE(?3, layout),
                 manual_override = 1
             WHERE id = ?1",
            params![id, name, layout],
        )?;

        if affected == 0 {
            return Ok(None);
        }

        get_device_locked(&conn, id)
    }

    pub fn list_days(&self, device_id: Option<&str>) -> Result<Vec<String>, DbError> {
        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let device_id = device_id.map(str::trim).filter(|s| !s.is_empty());
        let mut days = Vec::new();

        if let Some(dev_id) = device_id {
            let mut stmt = conn.prepare(
                "SELECT DISTINCT day FROM daily_counts WHERE device_id = ?1 ORDER BY day DESC",
            )?;
            let rows = stmt.query_map(params![dev_id], |row| row.get::<_, String>(0))?;
            for row in rows {
                days.push(row?);
            }
        } else {
            let mut stmt =
                conn.prepare("SELECT DISTINCT day FROM daily_counts ORDER BY day DESC")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for row in rows {
                days.push(row?);
            }
        }

        Ok(days)
    }

    pub fn query_stats(
        &self,
        device_id: Option<&str>,
        range: &str,
        day: Option<&str>,
        from: Option<&str>,
        to: Option<&str>,
        today: &str,
    ) -> Result<StatsResponse, DbError> {
        let device_id = device_id.map(str::trim).filter(|s| !s.is_empty());
        let bounds = resolve_bounds(range, day, from, to, today)?;

        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let agg = aggregate_counts_locked(
            &conn,
            device_id,
            bounds.from.as_deref(),
            bounds.to.as_deref(),
        )?;

        let resp_from = bounds
            .from
            .or_else(|| agg.daily.first().map(|d| d.day.clone()))
            .unwrap_or_default();
        let resp_to = bounds
            .to
            .or_else(|| agg.daily.last().map(|d| d.day.clone()))
            .unwrap_or_default();

        Ok(StatsResponse {
            device_id: device_id.map(str::to_string),
            range: bounds.range,
            from: resp_from,
            to: resp_to,
            today: today.to_string(),
            days_count: agg.daily.len(),
            total: agg.total,
            counts: agg.counts,
            daily: agg.daily,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn query_compare(
        &self,
        a_id: &str,
        b_id: &str,
        range: &str,
        day: Option<&str>,
        from: Option<&str>,
        to: Option<&str>,
        today: &str,
    ) -> Result<Option<CompareResponse>, DbError> {
        let a_id = a_id.trim();
        let b_id = b_id.trim();
        if a_id.is_empty() || b_id.is_empty() {
            return Err(DbError::InvalidInput(
                "both 'a' and 'b' device IDs are required".to_string(),
            ));
        }

        let bounds = resolve_bounds(range, day, from, to, today)?;
        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;

        let Some(dev_a) = get_device_locked(&conn, a_id)? else {
            return Ok(None);
        };
        let Some(dev_b) = get_device_locked(&conn, b_id)? else {
            return Ok(None);
        };

        let agg_a = aggregate_counts_locked(
            &conn,
            Some(a_id),
            bounds.from.as_deref(),
            bounds.to.as_deref(),
        )?;
        let agg_b = aggregate_counts_locked(
            &conn,
            Some(b_id),
            bounds.from.as_deref(),
            bounds.to.as_deref(),
        )?;

        let resp_from = bounds
            .from
            .or_else(|| {
                match (
                    agg_a.daily.first().map(|d| d.day.as_str()),
                    agg_b.daily.first().map(|d| d.day.as_str()),
                ) {
                    (Some(fa), Some(fb)) => Some(fa.min(fb).to_string()),
                    (Some(fa), None) => Some(fa.to_string()),
                    (None, Some(fb)) => Some(fb.to_string()),
                    (None, None) => None,
                }
            })
            .unwrap_or_default();

        let resp_to = bounds
            .to
            .or_else(|| {
                match (
                    agg_a.daily.last().map(|d| d.day.as_str()),
                    agg_b.daily.last().map(|d| d.day.as_str()),
                ) {
                    (Some(ta), Some(tb)) => Some(ta.max(tb).to_string()),
                    (Some(ta), None) => Some(ta.to_string()),
                    (None, Some(tb)) => Some(tb.to_string()),
                    (None, None) => None,
                }
            })
            .unwrap_or_default();

        Ok(Some(CompareResponse {
            range: bounds.range,
            from: resp_from,
            to: resp_to,
            a: CompareSide {
                device: dev_a,
                days_count: agg_a.daily.len(),
                total: agg_a.total,
                counts: agg_a.counts,
                daily: agg_a.daily,
            },
            b: CompareSide {
                device: dev_b,
                days_count: agg_b.daily.len(),
                total: agg_b.total,
                counts: agg_b.counts,
                daily: agg_b.daily,
            },
        }))
    }

    pub fn summary_counts(&self) -> Result<(u64, u64), DbError> {
        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let devices_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM devices", [], |row| row.get(0))?;
        let days_count: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT day) FROM daily_counts",
            [],
            |row| row.get(0),
        )?;
        Ok((devices_count.max(0) as u64, days_count.max(0) as u64))
    }

    pub fn get_policy(&self) -> Result<AccessPolicy, DbError> {
        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'access_policy'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(AccessPolicy::default()),
        }
    }

    pub fn set_policy(&self, policy: AccessPolicy) -> Result<AccessPolicy, DbError> {
        policy.validate().map_err(DbError::InvalidInput)?;
        let json = serde_json::to_string(&policy)?;
        let conn = self.conn.lock().map_err(|_| DbError::LockPoisoned)?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('access_policy', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        )?;
        Ok(policy)
    }
}

fn init_schema(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;

         CREATE TABLE IF NOT EXISTS devices (
             id TEXT PRIMARY KEY,
             name TEXT NOT NULL,
             layout TEXT NOT NULL,
             manual_override INTEGER NOT NULL DEFAULT 0,
             last_seen_at TEXT,
             created_at TEXT NOT NULL
         );

         CREATE TABLE IF NOT EXISTS daily_counts (
             device_id TEXT NOT NULL,
             day TEXT NOT NULL,
             counts_json TEXT NOT NULL,
             total INTEGER NOT NULL,
             updated_at TEXT NOT NULL,
             PRIMARY KEY (device_id, day),
             FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
         );

         CREATE INDEX IF NOT EXISTS idx_daily_counts_day ON daily_counts(day);

         CREATE TABLE IF NOT EXISTS settings (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );",
    )?;
    Ok(())
}

fn map_device_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<DeviceRecord> {
    let total_presses: i64 = row.get(4)?;
    let days_count: i64 = row.get(5)?;
    Ok(DeviceRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        layout: row.get(2)?,
        last_seen_at: row.get(3)?,
        total_presses: total_presses.max(0) as u64,
        days_count: days_count.max(0) as u64,
    })
}

fn get_device_locked(conn: &Connection, id: &str) -> Result<Option<DeviceRecord>, DbError> {
    let mut stmt = conn.prepare(
        "SELECT
             d.id,
             d.name,
             d.layout,
             d.last_seen_at,
             COALESCE(SUM(dc.total), 0) AS total_presses,
             COUNT(dc.day) AS days_count
         FROM devices d
         LEFT JOIN daily_counts dc ON dc.device_id = d.id
         WHERE d.id = ?1
         GROUP BY d.id",
    )?;
    let dev = stmt.query_row(params![id], map_device_record).optional()?;
    Ok(dev)
}

struct DateBounds {
    range: String,
    from: Option<String>,
    to: Option<String>,
}

fn resolve_bounds(
    range: &str,
    day: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    today: &str,
) -> Result<DateBounds, DbError> {
    let day = day.map(str::trim).filter(|s| !s.is_empty());
    let from = from.map(str::trim).filter(|s| !s.is_empty());
    let to = to.map(str::trim).filter(|s| !s.is_empty());

    if let Some(d) = day {
        if !is_valid_day(d) {
            return Err(DbError::InvalidInput(format!("invalid day: {d}")));
        }
        return Ok(DateBounds {
            range: "day".to_string(),
            from: Some(d.to_string()),
            to: Some(d.to_string()),
        });
    }

    if from.is_some() || to.is_some() {
        if let Some(f) = from {
            if !is_valid_day(f) {
                return Err(DbError::InvalidInput(format!("invalid from date: {f}")));
            }
        }
        if let Some(t) = to {
            if !is_valid_day(t) {
                return Err(DbError::InvalidInput(format!("invalid to date: {t}")));
            }
        }
        if let (Some(f), Some(t)) = (from, to) {
            if f > t {
                return Err(DbError::InvalidInput(
                    "'from' date must not be after 'to' date".to_string(),
                ));
            }
        }
        return Ok(DateBounds {
            range: "custom".to_string(),
            from: from.map(str::to_string),
            to: to.map(str::to_string),
        });
    }

    match range.trim() {
        "" | "today" => Ok(DateBounds {
            range: "today".to_string(),
            from: Some(today.to_string()),
            to: Some(today.to_string()),
        }),
        "7d" => {
            let start = shift_date(today, -6).ok_or_else(|| {
                DbError::InvalidInput(format!("invalid today date: {today}"))
            })?;
            Ok(DateBounds {
                range: "7d".to_string(),
                from: Some(start),
                to: Some(today.to_string()),
            })
        }
        "30d" => {
            let start = shift_date(today, -29).ok_or_else(|| {
                DbError::InvalidInput(format!("invalid today date: {today}"))
            })?;
            Ok(DateBounds {
                range: "30d".to_string(),
                from: Some(start),
                to: Some(today.to_string()),
            })
        }
        "all" => Ok(DateBounds {
            range: "all".to_string(),
            from: None,
            to: None,
        }),
        other => Err(DbError::InvalidInput(format!(
            "invalid range '{other}'; expected one of: today, 7d, 30d, all"
        ))),
    }
}

struct AggregatedCounts {
    counts: KeyCounts,
    daily: Vec<DailyTotal>,
    total: u64,
}

fn aggregate_counts_locked(
    conn: &Connection,
    device_id: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<AggregatedCounts, DbError> {
    let mut sql = String::from("SELECT day, counts_json, total FROM daily_counts WHERE 1=1");
    let mut sql_params: Vec<String> = Vec::new();

    if let Some(dev_id) = device_id {
        sql.push_str(" AND device_id = ?");
        sql_params.push(dev_id.to_string());
    }
    if let Some(f) = from {
        sql.push_str(" AND day >= ?");
        sql_params.push(f.to_string());
    }
    if let Some(t) = to {
        sql.push_str(" AND day <= ?");
        sql_params.push(t.to_string());
    }
    sql.push_str(" ORDER BY day ASC");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(sql_params.iter()), |row| {
        let day: String = row.get(0)?;
        let counts_json: String = row.get(1)?;
        let total: i64 = row.get(2)?;
        Ok((day, counts_json, total.max(0) as u64))
    })?;

    let mut counts: KeyCounts = BTreeMap::new();
    let mut daily_totals: BTreeMap<String, u64> = BTreeMap::new();
    let mut grand_total: u64 = 0;

    for row in rows {
        let (day, counts_json, row_total) = row?;
        let parsed: KeyCounts = serde_json::from_str(&counts_json)?;
        for (k, v) in parsed {
            if v > 0 {
                *counts.entry(k).or_insert(0) += v;
            }
        }
        *daily_totals.entry(day).or_insert(0) += row_total;
        grand_total += row_total;
    }

    let daily = daily_totals
        .into_iter()
        .map(|(day, total)| DailyTotal { day, total })
        .collect();

    Ok(AggregatedCounts {
        counts,
        daily,
        total: grand_total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use keycount_proto::{DaySnapshot, DeviceMeta};

    fn make_counts(pairs: &[(&str, u64)]) -> KeyCounts {
        pairs.iter().map(|(k, v)| ((*k).to_string(), *v)).collect()
    }

    #[test]
    fn shift_date_handles_leap_years_and_boundaries() {
        assert_eq!(shift_date("2024-02-29", 1).as_deref(), Some("2024-03-01"));
        assert_eq!(shift_date("2024-03-01", -1).as_deref(), Some("2024-02-29"));
        assert_eq!(shift_date("2023-03-01", -1).as_deref(), Some("2023-02-28"));
        assert_eq!(shift_date("2025-01-01", -1).as_deref(), Some("2024-12-31"));
        assert_eq!(shift_date("2025-01-03", -6).as_deref(), Some("2024-12-28"));
        assert_eq!(shift_date("bad-date", 1), None);
    }

    #[test]
    fn sync_upsert_and_sanitization() {
        let db = Db::open_in_memory().unwrap();

        let resp = db
            .sync_device(SyncRequest {
                device: DeviceMeta {
                    id: "dev-1".to_string(),
                    name: "Workstation".to_string(),
                    layout: "tkl".to_string(),
                },
                days: vec![
                    DaySnapshot {
                        day: "2026-05-01".to_string(),
                        counts: make_counts(&[("30", 10), ("0", 5), ("999", 3), ("31", 0)]),
                    },
                    DaySnapshot {
                        day: "invalid".to_string(),
                        counts: make_counts(&[("30", 99)]),
                    },
                ],
            })
            .unwrap();

        assert!(resp.ok);
        assert_eq!(resp.device_id, "dev-1");
        assert_eq!(resp.synced_days, 1);

        let devices = db.list_devices().unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].name, "Workstation");
        assert_eq!(devices[0].layout, "tkl");
        assert_eq!(devices[0].total_presses, 10);
        assert_eq!(devices[0].days_count, 1);

        // Re-syncing updates counts and device metadata when manual_override = 0.
        db.sync_device(SyncRequest {
            device: DeviceMeta {
                id: "dev-1".to_string(),
                name: "Workstation Renamed".to_string(),
                layout: "75".to_string(),
            },
            days: vec![DaySnapshot {
                day: "2026-05-01".to_string(),
                counts: make_counts(&[("30", 25), ("31", 5)]),
            }],
        })
        .unwrap();

        let devices = db.list_devices().unwrap();
        assert_eq!(devices[0].name, "Workstation Renamed");
        assert_eq!(devices[0].layout, "75");
        assert_eq!(devices[0].total_presses, 30);
    }

    #[test]
    fn manual_override_preserves_web_edited_metadata() {
        let db = Db::open_in_memory().unwrap();

        db.sync_device(SyncRequest {
            device: DeviceMeta {
                id: "laptop".to_string(),
                name: "ThinkPad".to_string(),
                layout: "75".to_string(),
            },
            days: vec![DaySnapshot {
                day: "2026-05-01".to_string(),
                counts: make_counts(&[("30", 12)]),
            }],
        })
        .unwrap();

        let updated = db
            .update_device(
                "laptop",
                UpdateDeviceRequest {
                    name: Some("My Custom Laptop".to_string()),
                    layout: Some("60".to_string()),
                },
            )
            .unwrap()
            .expect("device should exist");

        assert_eq!(updated.name, "My Custom Laptop");
        assert_eq!(updated.layout, "60");

        // Invalid layout should fail cleanly.
        assert!(db
            .update_device(
                "laptop",
                UpdateDeviceRequest {
                    name: None,
                    layout: Some("invalid".to_string()),
                },
            )
            .is_err());

        // Subsequent agent sync must preserve web-edited name and layout.
        db.sync_device(SyncRequest {
            device: DeviceMeta {
                id: "laptop".to_string(),
                name: "Agent Hostname".to_string(),
                layout: "full".to_string(),
            },
            days: vec![DaySnapshot {
                day: "2026-05-02".to_string(),
                counts: make_counts(&[("30", 8)]),
            }],
        })
        .unwrap();

        let devices = db.list_devices().unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].name, "My Custom Laptop");
        assert_eq!(devices[0].layout, "60");
        assert_eq!(devices[0].total_presses, 20);
        assert_eq!(devices[0].days_count, 2);
    }

    #[test]
    fn multi_device_stats_aggregation_and_compare() {
        let db = Db::open_in_memory().unwrap();

        db.sync_device(SyncRequest {
            device: DeviceMeta {
                id: "desk".to_string(),
                name: "Desk PC".to_string(),
                layout: "full".to_string(),
            },
            days: vec![
                DaySnapshot {
                    day: "2026-05-01".to_string(),
                    counts: make_counts(&[("30", 100), ("31", 50)]),
                },
                DaySnapshot {
                    day: "2026-05-03".to_string(),
                    counts: make_counts(&[("30", 40)]),
                },
            ],
        })
        .unwrap();

        db.sync_device(SyncRequest {
            device: DeviceMeta {
                id: "laptop".to_string(),
                name: "Laptop".to_string(),
                layout: "75".to_string(),
            },
            days: vec![
                DaySnapshot {
                    day: "2026-05-01".to_string(),
                    counts: make_counts(&[("30", 20), ("32", 10)]),
                },
                DaySnapshot {
                    day: "2026-05-02".to_string(),
                    counts: make_counts(&[("32", 30)]),
                },
            ],
        })
        .unwrap();

        // All devices over 7d ending 2026-05-03
        let stats = db
            .query_stats(None, "7d", None, None, None, "2026-05-03")
            .unwrap();
        assert_eq!(stats.range, "7d");
        assert_eq!(stats.from, "2026-04-27");
        assert_eq!(stats.to, "2026-05-03");
        assert_eq!(stats.days_count, 3);
        assert_eq!(stats.total, 250);
        assert_eq!(stats.counts.get("30"), Some(&160));
        assert_eq!(stats.counts.get("31"), Some(&50));
        assert_eq!(stats.counts.get("32"), Some(&40));
        assert_eq!(stats.daily.len(), 3);
        assert_eq!(stats.daily[0].day, "2026-05-01");
        assert_eq!(stats.daily[0].total, 180);

        // Single device over custom range
        let desk_stats = db
            .query_stats(
                Some("desk"),
                "today",
                None,
                Some("2026-05-01"),
                Some("2026-05-02"),
                "2026-05-03",
            )
            .unwrap();
        assert_eq!(desk_stats.range, "custom");
        assert_eq!(desk_stats.total, 150);
        assert_eq!(desk_stats.days_count, 1);

        // Compare both devices over 7d
        let cmp = db
            .query_compare("desk", "laptop", "7d", None, None, None, "2026-05-03")
            .unwrap()
            .expect("both devices exist");
        assert_eq!(cmp.from, "2026-04-27");
        assert_eq!(cmp.to, "2026-05-03");
        assert_eq!(cmp.a.device.id, "desk");
        assert_eq!(cmp.a.total, 190);
        assert_eq!(cmp.a.days_count, 2);
        assert_eq!(cmp.b.device.id, "laptop");
        assert_eq!(cmp.b.total, 60);
        assert_eq!(cmp.b.days_count, 2);

        // Compare with unknown device returns None
        assert!(db
            .query_compare("desk", "missing", "7d", None, None, None, "2026-05-03")
            .unwrap()
            .is_none());

        // Summary counts
        assert_eq!(db.summary_counts().unwrap(), (2, 3));

        // List days
        assert_eq!(
            db.list_days(None).unwrap(),
            vec!["2026-05-03", "2026-05-02", "2026-05-01"]
        );
        assert_eq!(
            db.list_days(Some("laptop")).unwrap(),
            vec!["2026-05-02", "2026-05-01"]
        );
    }
}
