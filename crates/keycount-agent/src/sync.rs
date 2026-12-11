use crate::collector::{collect_days, resolve_socket_path, resolve_state_dir};
use crate::config::{AgentConfig, HubTarget};
use keycount_proto::{sum_counts, DaySnapshot, KeyCounts, SyncRequest, SyncResponse};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

const CURSOR_FILENAME: &str = ".agent-synced.json";
const SYNC_TIMEOUT: Duration = Duration::from_secs(15);

pub type SyncCursor = BTreeMap<String, String>;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MultiHubCursor {
    pub hubs: BTreeMap<String, SyncCursor>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncOutcome {
    pub attempted_days: usize,
    pub synced_days: usize,
    pub skipped: bool,
}

#[derive(Debug, Clone)]
pub struct HubSyncResult {
    pub hub_name: String,
    pub hub_url: String,
    pub result: Result<SyncOutcome, String>,
}

pub fn cursor_path(state_dir: &Path) -> PathBuf {
    state_dir.join(CURSOR_FILENAME)
}

pub fn load_cursor(state_dir: &Path, legacy_hub_url: Option<&str>) -> MultiHubCursor {
    let path = cursor_path(state_dir);
    let Ok(text) = fs::read_to_string(path) else {
        return MultiHubCursor::default();
    };
    if let Ok(multi) = serde_json::from_str::<MultiHubCursor>(&text) {
        return multi;
    }
    // Migrate legacy flat { "YYYY-MM-DD": "fingerprint" } format seamlessly.
    if let Ok(legacy) = serde_json::from_str::<SyncCursor>(&text) {
        let mut multi = MultiHubCursor::default();
        if let Some(url) = legacy_hub_url {
            multi
                .hubs
                .insert(url.trim().trim_end_matches('/').to_string(), legacy);
        }
        return multi;
    }
    MultiHubCursor::default()
}

pub fn save_cursor(state_dir: &Path, cursor: &MultiHubCursor) -> Result<(), String> {
    fs::create_dir_all(state_dir)
        .map_err(|e| format!("failed to create state dir {}: {e}", state_dir.display()))?;
    let path = cursor_path(state_dir);
    let tmp = state_dir.join(format!("{CURSOR_FILENAME}.tmp.{}", std::process::id()));
    let body = serde_json::to_string_pretty(cursor)
        .map_err(|e| format!("failed to serialize sync cursor: {e}"))?;

    let write_res = (|| -> Result<(), String> {
        let mut file = File::create(&tmp)
            .map_err(|e| format!("failed to create temp cursor {}: {e}", tmp.display()))?;
        file.write_all(body.as_bytes())
            .map_err(|e| format!("failed to write temp cursor {}: {e}", tmp.display()))?;
        file.write_all(b"\n")
            .map_err(|e| format!("failed to write newline to cursor {}: {e}", tmp.display()))?;
        file.sync_all()
            .map_err(|e| format!("failed to sync temp cursor {}: {e}", tmp.display()))?;
        drop(file);
        fs::rename(&tmp, &path)
            .map_err(|e| format!("failed to rename cursor to {}: {e}", path.display()))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    write_res
}

/// Deterministic fingerprint `"total:keys_len:fnv1a64_hex"` for a day's key counts.
pub fn fingerprint(counts: &KeyCounts) -> String {
    let total = sum_counts(counts);
    let keys_len = counts.len();
    let mut hash: u64 = 0xcbf29ce484222325;
    for (k, &v) in counts {
        for &b in k.as_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= b'=' as u64;
        hash = hash.wrapping_mul(0x100000001b3);
        for b in v.to_le_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= b',' as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{total}:{keys_len}:{hash:016x}")
}

pub fn filter_pending_days(
    days: &[DaySnapshot],
    cursor: &SyncCursor,
    force_all: bool,
) -> Vec<DaySnapshot> {
    if force_all {
        return days.to_vec();
    }
    days.iter()
        .filter(|day| {
            let fp = fingerprint(&day.counts);
            cursor.get(&day.day).map(String::as_str) != Some(fp.as_str())
        })
        .cloned()
        .collect()
}

fn sync_one_hub(
    config: &AgentConfig,
    hub: &HubTarget,
    days: &[DaySnapshot],
    cursor: &mut SyncCursor,
    force_all: bool,
) -> Result<SyncOutcome, String> {
    let pending = filter_pending_days(days, cursor, force_all);
    if pending.is_empty() {
        return Ok(SyncOutcome {
            attempted_days: 0,
            synced_days: 0,
            skipped: true,
        });
    }

    let attempted_days = pending.len();
    let payload = SyncRequest {
        device: config.to_device_meta(),
        days: pending.clone(),
    };
    let json_body = serde_json::to_value(&payload)
        .map_err(|e| format!("failed to serialize sync request: {e}"))?;

    let url = format!("{}/api/v1/sync", hub.normalized_url());
    let agent = ureq::AgentBuilder::new().timeout(SYNC_TIMEOUT).build();
    let mut req = agent.post(&url);
    if !hub.token.is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", hub.token));
    }

    let resp = req.send_json(json_body).map_err(|e| match e {
        ureq::Error::Status(code, r) => {
            let body = r.into_string().unwrap_or_default();
            format!("server returned HTTP {code}: {}", body.trim())
        }
        ureq::Error::Transport(t) => format!("sync request to {url} failed: {t}"),
    })?;

    let status = resp.status();
    if !(200..300).contains(&status) {
        return Err(format!("unexpected HTTP status {status} from {url}"));
    }

    let parsed: SyncResponse = resp
        .into_json()
        .map_err(|e| format!("failed to parse sync response JSON: {e}"))?;
    if !parsed.ok {
        return Err(format!("server rejected sync for device {}", parsed.device_id));
    }

    for day in &pending {
        cursor.insert(day.day.clone(), fingerprint(&day.counts));
    }

    Ok(SyncOutcome {
        attempted_days,
        synced_days: parsed.synced_days,
        skipped: false,
    })
}

pub fn sync_all_hubs(
    config: &AgentConfig,
    force_all: bool,
    hub_filter: Option<&str>,
) -> Result<Vec<HubSyncResult>, String> {
    let state_dir = resolve_state_dir(config);
    let socket_path = resolve_socket_path(config);
    let days = collect_days(&state_dir, Some(&socket_path))?;

    let targets: Vec<HubTarget> = config
        .effective_hubs()
        .into_iter()
        .filter(|h| hub_filter.is_none_or(|name| h.name == name))
        .collect();

    if targets.is_empty() {
        return Err(match hub_filter {
            Some(name) => format!("hub '{name}' not found in config"),
            None => "no hubs configured".to_string(),
        });
    }

    let mut multi_cursor = load_cursor(&state_dir, Some(&config.server_url));
    let mut results = Vec::with_capacity(targets.len());
    let mut dirty = false;

    for hub in &targets {
        let key = hub.normalized_url();
        let hub_cursor = multi_cursor.hubs.entry(key.clone()).or_default();
        let res = sync_one_hub(config, hub, &days, hub_cursor, force_all);
        if matches!(&res, Ok(outcome) if !outcome.skipped) {
            dirty = true;
        }
        results.push(HubSyncResult {
            hub_name: hub.name.clone(),
            hub_url: key,
            result: res,
        });
    }

    if dirty {
        save_cursor(&state_dir, &multi_cursor)?;
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn make_counts(pairs: &[(&str, u64)]) -> KeyCounts {
        pairs.iter().map(|&(k, v)| (k.to_string(), v)).collect()
    }

    #[test]
    fn fingerprint_is_deterministic_and_sensitive_to_changes() {
        let a = make_counts(&[("30", 10), ("57", 20)]);
        let b = make_counts(&[("57", 20), ("30", 10)]);
        let c = make_counts(&[("30", 11), ("57", 20)]);
        let d = make_counts(&[("30", 10), ("58", 20)]);

        assert_eq!(fingerprint(&a), fingerprint(&b));
        assert_ne!(fingerprint(&a), fingerprint(&c));
        assert_ne!(fingerprint(&a), fingerprint(&d));
    }

    #[test]
    fn filter_pending_days_diffs_against_cursor() {
        let d1_counts = make_counts(&[("30", 10)]);
        let d2_counts = make_counts(&[("30", 20)]);
        let d3_counts = make_counts(&[("30", 5)]);

        let mut cursor = SyncCursor::new();
        cursor.insert("2026-01-01".to_string(), fingerprint(&d1_counts));
        cursor.insert(
            "2026-01-02".to_string(),
            fingerprint(&make_counts(&[("30", 19)])),
        );

        let all = vec![
            DaySnapshot {
                day: "2026-01-01".to_string(),
                counts: d1_counts,
            },
            DaySnapshot {
                day: "2026-01-02".to_string(),
                counts: d2_counts,
            },
            DaySnapshot {
                day: "2026-01-03".to_string(),
                counts: d3_counts,
            },
        ];

        let diff = filter_pending_days(&all, &cursor, false);
        assert_eq!(diff.len(), 2);
        assert_eq!(diff[0].day, "2026-01-02");
        assert_eq!(diff[1].day, "2026-01-03");

        let forced = filter_pending_days(&all, &cursor, true);
        assert_eq!(forced.len(), 3);
    }

    #[test]
    fn multi_hub_cursor_save_load_and_legacy_migration() {
        let dir = std::env::temp_dir().join(format!("keycount-agent-cur-test-{}", Uuid::new_v4()));
        let mut multi = MultiHubCursor::default();
        let mut c1 = SyncCursor::new();
        c1.insert("2026-01-01".to_string(), "10:1:deadbeef".to_string());
        multi
            .hubs
            .insert("http://127.0.0.1:4322".to_string(), c1);

        save_cursor(&dir, &multi).expect("save cursor should succeed");
        let loaded = load_cursor(&dir, None);
        assert_eq!(loaded, multi);

        // Test legacy flat format migration
        fs::write(
            cursor_path(&dir),
            r#"{"2026-01-02":"20:2:cafebabe"}"#,
        )
        .unwrap();
        let migrated = load_cursor(&dir, Some("http://127.0.0.1:4322/"));
        assert_eq!(
            migrated
                .hubs
                .get("http://127.0.0.1:4322")
                .and_then(|m| m.get("2026-01-02"))
                .map(String::as_str),
            Some("20:2:cafebabe")
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
