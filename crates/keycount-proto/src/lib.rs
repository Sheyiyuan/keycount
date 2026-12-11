use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Map from evdev keycode (stringified integer "1".."255") to press count.
pub type KeyCounts = BTreeMap<String, u64>;

/// Device metadata sent by `keycount-agent` and stored by `keycount-hub`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceMeta {
    pub id: String,
    pub name: String,
    pub layout: String,
}

/// One day's aggregated key counts (`YYYY-MM-DD`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaySnapshot {
    pub day: String,
    pub counts: KeyCounts,
}

/// Request body for `POST /api/v1/sync`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncRequest {
    pub device: DeviceMeta,
    pub days: Vec<DaySnapshot>,
}

/// Response body for `POST /api/v1/sync`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncResponse {
    pub ok: bool,
    pub device_id: String,
    pub synced_days: usize,
}

/// Device record returned by `GET /api/devices`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceRecord {
    pub id: String,
    pub name: String,
    pub layout: String,
    pub last_seen_at: Option<String>,
    pub total_presses: u64,
    pub days_count: u64,
}

/// Request body for `PATCH /api/devices/:id`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateDeviceRequest {
    pub name: Option<String>,
    pub layout: Option<String>,
}

/// Response body for `GET /api/days`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaysResponse {
    pub days: Vec<String>,
    pub today: String,
}

/// Daily total point for trend charts.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyTotal {
    pub day: String,
    pub total: u64,
}

/// Response body for `GET /api/stats`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsResponse {
    pub device_id: Option<String>,
    pub range: String,
    pub from: String,
    pub to: String,
    pub today: String,
    pub days_count: usize,
    pub total: u64,
    pub counts: KeyCounts,
    pub daily: Vec<DailyTotal>,
}

/// Per-device slice in `GET /api/compare`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareSide {
    pub device: DeviceRecord,
    pub days_count: usize,
    pub total: u64,
    pub counts: KeyCounts,
    pub daily: Vec<DailyTotal>,
}

/// Response body for `GET /api/compare`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareResponse {
    pub range: String,
    pub from: String,
    pub to: String,
    pub a: CompareSide,
    pub b: CompareSide,
}

/// Configurable public access policy for `keycount-hub` and Cloudflare Hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AccessPolicy {
    /// `"open"` | `"restricted"` | `"private"`
    pub public_mode: String,
    /// Allowed public endpoint groups: `"stats"`, `"devices"`, `"days"`, `"compare"`, `"embed"`
    pub allowed_endpoints: Vec<String>,
    /// Allowed public range presets: `"today"`, `"7d"`, `"30d"`, `"all"`
    pub allowed_ranges: Vec<String>,
    /// Whether public visitors may query `?day=YYYY-MM-DD`
    pub allow_single_day: bool,
    /// Whether public visitors may query `?from=...&to=...`
    pub allow_custom_range: bool,
    /// Whether public `/api/stats` includes per-day `daily` breakdown
    pub include_daily_trend: bool,
    /// Allowed public layouts (empty = all layouts allowed)
    pub allowed_layouts: Vec<String>,
    /// Device ID allowlist for public access (empty = all non-denied devices)
    pub device_allowlist: Vec<String>,
    /// Device ID denylist for public access
    pub device_denylist: Vec<String>,
    /// Client IP allowlist (empty = all non-denied IPs)
    pub ip_allowlist: Vec<String>,
    /// Client IP denylist
    pub ip_denylist: Vec<String>,
}

impl Default for AccessPolicy {
    fn default() -> Self {
        Self {
            public_mode: "open".to_string(),
            allowed_endpoints: vec![
                "stats".into(),
                "devices".into(),
                "days".into(),
                "compare".into(),
                "embed".into(),
            ],
            allowed_ranges: vec!["today".into(), "7d".into(), "30d".into(), "all".into()],
            allow_single_day: true,
            allow_custom_range: true,
            include_daily_trend: true,
            allowed_layouts: Vec::new(),
            device_allowlist: Vec::new(),
            device_denylist: Vec::new(),
            ip_allowlist: Vec::new(),
            ip_denylist: Vec::new(),
        }
    }
}

impl AccessPolicy {
    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.public_mode.as_str(), "open" | "restricted" | "private") {
            return Err(format!(
                "invalid public_mode '{}': expected open, restricted, or private",
                self.public_mode
            ));
        }
        for ep in &self.allowed_endpoints {
            if !matches!(ep.as_str(), "stats" | "devices" | "days" | "compare" | "embed") {
                return Err(format!("invalid endpoint '{ep}'"));
            }
        }
        for r in &self.allowed_ranges {
            if !matches!(r.as_str(), "today" | "7d" | "30d" | "all") {
                return Err(format!("invalid range '{r}'"));
            }
        }
        for l in &self.allowed_layouts {
            if !matches!(l.as_str(), "full" | "98" | "tkl" | "75" | "60") {
                return Err(format!("invalid layout '{l}'"));
            }
        }
        Ok(())
    }

    pub fn is_ip_allowed(&self, ip: &str) -> bool {
        if self.ip_denylist.iter().any(|d| d == ip) {
            return false;
        }
        if !self.ip_allowlist.is_empty() && !self.ip_allowlist.iter().any(|a| a == ip) {
            return false;
        }
        true
    }

    pub fn is_endpoint_allowed(&self, endpoint: &str) -> bool {
        match self.public_mode.as_str() {
            "private" => false,
            "open" => true,
            _ => self.allowed_endpoints.iter().any(|e| e == endpoint),
        }
    }

    pub fn is_device_allowed(&self, device_id: &str) -> bool {
        if self.device_denylist.iter().any(|d| d == device_id) {
            return false;
        }
        if !self.device_allowlist.is_empty() && !self.device_allowlist.iter().any(|a| a == device_id)
        {
            return false;
        }
        true
    }

    pub fn is_layout_allowed(&self, layout: &str) -> bool {
        if self.public_mode == "open" || self.allowed_layouts.is_empty() {
            return true;
        }
        self.allowed_layouts.iter().any(|l| l == layout)
    }
}

/// Validate `YYYY-MM-DD` date string.
pub fn is_valid_day(day: &str) -> bool {
    let b = day.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

/// Filter counts to valid evdev keycodes (1..255) with non-zero values.
pub fn sanitize_counts(counts: &KeyCounts) -> KeyCounts {
    counts
        .iter()
        .filter_map(|(k, &v)| {
            let code = k.parse::<u16>().ok()?;
            if (1..256).contains(&code) && v > 0 {
                Some((code.to_string(), v))
            } else {
                None
            }
        })
        .collect()
}

pub fn sum_counts(counts: &KeyCounts) -> u64 {
    counts.values().copied().sum()
}
