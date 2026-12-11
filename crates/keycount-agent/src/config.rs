use keycount_proto::DeviceMeta;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::{self, OpenOptions, Permissions};
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const VALID_LAYOUTS: &[&str] = &["full", "98", "tkl", "75", "60"];
pub const DEFAULT_LAYOUT: &str = "full";
pub const DEFAULT_SERVER_URL: &str = "http://127.0.0.1:4321";
pub const DEFAULT_SYNC_INTERVAL_SECS: u64 = 300;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubTarget {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub token: String,
}

impl HubTarget {
    pub fn normalized_url(&self) -> String {
        self.url.trim().trim_end_matches('/').to_string()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentConfig {
    pub device_id: String,
    pub name: String,
    #[serde(default = "default_layout")]
    pub layout: String,
    #[serde(default = "default_server_url")]
    pub server_url: String,
    #[serde(default)]
    pub token: String,
    #[serde(default = "default_sync_interval_secs")]
    pub sync_interval_secs: u64,
    pub socket_path: Option<String>,
    pub state_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hubs: Vec<HubTarget>,
}

fn default_layout() -> String {
    DEFAULT_LAYOUT.to_string()
}

fn default_server_url() -> String {
    DEFAULT_SERVER_URL.to_string()
}

fn default_sync_interval_secs() -> u64 {
    DEFAULT_SYNC_INTERVAL_SECS
}

impl AgentConfig {
    pub fn new_default() -> Self {
        Self {
            device_id: Uuid::new_v4().to_string(),
            name: default_hostname(),
            layout: DEFAULT_LAYOUT.to_string(),
            server_url: DEFAULT_SERVER_URL.to_string(),
            token: String::new(),
            sync_interval_secs: DEFAULT_SYNC_INTERVAL_SECS,
            socket_path: None,
            state_dir: None,
            hubs: Vec::new(),
        }
    }

    /// Returns explicit `[[hubs]]` when configured, or falls back to the legacy single `server_url`.
    pub fn effective_hubs(&self) -> Vec<HubTarget> {
        if !self.hubs.is_empty() {
            self.hubs.clone()
        } else {
            vec![HubTarget {
                name: "default".to_string(),
                url: self.server_url.clone(),
                token: self.token.clone(),
            }]
        }
    }

    /// Materializes `[[hubs]]` from the legacy `server_url` if empty, then adds or updates a hub.
    pub fn upsert_hub(&mut self, hub: HubTarget) {
        if self.hubs.is_empty() && !self.server_url.trim().is_empty() {
            self.hubs.push(HubTarget {
                name: "default".to_string(),
                url: self.server_url.clone(),
                token: self.token.clone(),
            });
        }
        if let Some(existing) = self.hubs.iter_mut().find(|h| h.name == hub.name) {
            existing.url = hub.url;
            existing.token = hub.token;
        } else {
            self.hubs.push(hub);
        }
    }

    pub fn remove_hub(&mut self, name: &str) -> bool {
        let before = self.hubs.len();
        self.hubs.retain(|h| h.name != name);
        self.hubs.len() != before
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.device_id.trim().is_empty() {
            return Err("device_id must not be empty".to_string());
        }
        if self.name.trim().is_empty() {
            return Err("name must not be empty".to_string());
        }
        validate_layout(&self.layout)?;
        if self.sync_interval_secs == 0 {
            return Err("sync_interval_secs must be greater than 0".to_string());
        }

        let hubs = self.effective_hubs();
        if hubs.is_empty() {
            return Err("at least one hub must be configured".to_string());
        }
        let mut seen_names = BTreeSet::new();
        for hub in &hubs {
            if hub.name.trim().is_empty() {
                return Err("hub name must not be empty".to_string());
            }
            if !seen_names.insert(hub.name.as_str()) {
                return Err(format!("duplicate hub name '{}'", hub.name));
            }
            validate_url(&hub.url)?;
        }
        Ok(())
    }

    pub fn load(path: &Path) -> Result<Self, String> {
        let content = fs::read_to_string(path)
            .map_err(|e| format!("failed to read config {}: {e}", path.display()))?;
        let cfg: Self = toml::from_str(&content)
            .map_err(|e| format!("failed to parse config {}: {e}", path.display()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        self.validate()?;
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create config dir {}: {e}", parent.display()))?;
            }
        }
        let body = toml::to_string_pretty(self)
            .map_err(|e| format!("failed to serialize config: {e}"))?;

        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("agent.toml");
        let tmp_name = format!(".{file_name}.tmp.{}", std::process::id());
        let tmp_path = path.with_file_name(tmp_name);

        let write_result = (|| -> Result<(), String> {
            let mut file = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp_path)
                .map_err(|e| format!("failed to create temp config {}: {e}", tmp_path.display()))?;
            fs::set_permissions(&tmp_path, Permissions::from_mode(0o600))
                .map_err(|e| format!("failed to set 0600 on {}: {e}", tmp_path.display()))?;
            file.write_all(body.as_bytes())
                .map_err(|e| format!("failed to write config {}: {e}", tmp_path.display()))?;
            file.sync_all()
                .map_err(|e| format!("failed to sync config {}: {e}", tmp_path.display()))?;
            drop(file);
            fs::rename(&tmp_path, path)
                .map_err(|e| format!("failed to move config to {}: {e}", path.display()))?;
            Ok(())
        })();

        if write_result.is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
        write_result
    }

    pub fn to_device_meta(&self) -> DeviceMeta {
        DeviceMeta {
            id: self.device_id.clone(),
            name: self.name.clone(),
            layout: self.layout.clone(),
        }
    }
}

pub fn validate_url(raw: &str) -> Result<(), String> {
    let url = raw.trim();
    if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
        return Err(format!(
            "invalid hub url '{raw}': must start with http:// or https://"
        ));
    }
    Ok(())
}

pub fn validate_layout(layout: &str) -> Result<(), String> {
    if VALID_LAYOUTS.contains(&layout) {
        Ok(())
    } else {
        Err(format!(
            "invalid layout '{layout}': expected one of {}",
            VALID_LAYOUTS.join(", ")
        ))
    }
}

pub fn default_config_path() -> PathBuf {
    if let Some(path) = std::env::var_os("KEYCOUNT_AGENT_CONFIG").filter(|p| !p.is_empty()) {
        return PathBuf::from(path);
    }
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| "/tmp".into())).join(".config")
        });
    base.join("keycount").join("agent.toml")
}

pub fn default_hostname() -> String {
    let mut buf = [0u8; 256];
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
    if rc == 0 {
        let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        if let Ok(name) = std::str::from_utf8(&buf[..end]) {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "linux-host".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    #[test]
    fn default_config_is_valid_and_has_uuid() {
        let cfg = AgentConfig::new_default();
        assert!(cfg.validate().is_ok());
        assert!(Uuid::parse_str(&cfg.device_id).is_ok());
        assert_eq!(cfg.layout, "full");
        assert_eq!(cfg.server_url, "http://127.0.0.1:4321");
        assert_eq!(cfg.sync_interval_secs, 300);
        assert_eq!(cfg.effective_hubs().len(), 1);
    }

    #[test]
    fn validates_layouts() {
        for layout in VALID_LAYOUTS {
            assert!(validate_layout(layout).is_ok());
        }
        assert!(validate_layout("ergo").is_err());
        assert!(validate_layout("").is_err());
    }

    #[test]
    fn rejects_invalid_config_fields() {
        let mut cfg = AgentConfig::new_default();
        cfg.layout = "invalid".to_string();
        assert!(cfg.validate().is_err());

        let mut cfg = AgentConfig::new_default();
        cfg.sync_interval_secs = 0;
        assert!(cfg.validate().is_err());

        let mut cfg = AgentConfig::new_default();
        cfg.server_url = "ftp://example.com".to_string();
        assert!(cfg.validate().is_err());
    }

    #[test]
    fn multi_hub_upsert_remove_and_round_trip() {
        let dir = std::env::temp_dir().join(format!("keycount-agent-cfg-test-{}", Uuid::new_v4()));
        let path = dir.join("agent.toml");

        let mut cfg = AgentConfig::new_default();
        cfg.name = "thinkpad".to_string();
        cfg.layout = "98".to_string();
        cfg.upsert_hub(HubTarget {
            name: "cf".to_string(),
            url: "https://keycount.example.workers.dev".to_string(),
            token: "cf-secret".to_string(),
        });
        assert_eq!(cfg.effective_hubs().len(), 2);

        cfg.save(&path).expect("save should succeed");
        let meta = fs::metadata(&path).expect("metadata should exist");
        assert_eq!(meta.mode() & 0o777, 0o600);

        let mut loaded = AgentConfig::load(&path).expect("load should succeed");
        assert_eq!(loaded, cfg);
        assert!(loaded.remove_hub("cf"));
        assert_eq!(loaded.effective_hubs().len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }
}
