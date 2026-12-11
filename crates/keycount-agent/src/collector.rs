use crate::config::AgentConfig;
use keycount_proto::{is_valid_day, sanitize_counts, DaySnapshot, KeyCounts};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

const SYSTEM_SOCKET_PATH: &str = "/run/keycount/keycount.sock";
const SOCKET_READ_TIMEOUT: Duration = Duration::from_secs(2);

pub fn resolve_state_dir(config: &AgentConfig) -> PathBuf {
    if let Some(dir) = config.state_dir.as_deref().filter(|s| !s.trim().is_empty()) {
        return PathBuf::from(dir);
    }
    let base = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| "/tmp".into()))
                .join(".local/state")
        });
    base.join("keycount")
}

pub fn resolve_socket_path(config: &AgentConfig) -> PathBuf {
    if let Some(path) = config
        .socket_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        return PathBuf::from(path);
    }
    if let Some(path) = std::env::var_os("KEYCOUNT_SOCKET").filter(|p| !p.is_empty()) {
        return PathBuf::from(path);
    }
    let system_sock = Path::new(SYSTEM_SOCKET_PATH);
    if system_sock.exists() {
        return system_sock.to_path_buf();
    }
    if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
    {
        let candidate = runtime_dir.join("keycount.sock");
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from(format!("/tmp/keycount-{}.sock", unsafe { libc::getuid() }))
}

pub fn read_live_snapshot(socket_path: &Path) -> Result<DaySnapshot, String> {
    let stream = UnixStream::connect(socket_path)
        .map_err(|e| format!("failed to connect to socket {}: {e}", socket_path.display()))?;
    stream
        .set_read_timeout(Some(SOCKET_READ_TIMEOUT))
        .map_err(|e| format!("failed to set socket read timeout: {e}"))?;

    let mut line = String::new();
    let mut reader = BufReader::new(stream);
    reader
        .read_line(&mut line)
        .map_err(|e| format!("failed to read from socket {}: {e}", socket_path.display()))?;

    parse_snapshot_json(&line)
}

pub fn is_socket_reachable(socket_path: &Path) -> bool {
    read_live_snapshot(socket_path).is_ok()
}

pub fn collect_days(
    state_dir: &Path,
    socket_path: Option<&Path>,
) -> Result<Vec<DaySnapshot>, String> {
    let mut by_day: BTreeMap<String, KeyCounts> = BTreeMap::new();

    if state_dir.exists() {
        let entries = fs::read_dir(state_dir)
            .map_err(|e| format!("failed to read state dir {}: {e}", state_dir.display()))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(stem) = name.strip_suffix(".json") else {
                continue;
            };
            if !is_valid_day(stem) {
                continue;
            }
            match fs::read_to_string(&path) {
                Ok(text) => match parse_snapshot_json(&text) {
                    Ok(snap) => {
                        by_day.insert(snap.day, snap.counts);
                    }
                    Err(err) => {
                        eprintln!("warning: ignoring {}: {err}", path.display());
                    }
                },
                Err(err) => {
                    eprintln!("warning: unable to read {}: {err}", path.display());
                }
            }
        }
    }

    if let Some(sock) = socket_path {
        if let Ok(live) = read_live_snapshot(sock) {
            by_day.insert(live.day, live.counts);
        }
    }

    Ok(by_day
        .into_iter()
        .map(|(day, counts)| DaySnapshot { day, counts })
        .collect())
}

fn parse_snapshot_json(text: &str) -> Result<DaySnapshot, String> {
    let snap: DaySnapshot =
        serde_json::from_str(text.trim()).map_err(|e| format!("invalid snapshot JSON: {e}"))?;
    if !is_valid_day(&snap.day) {
        return Err(format!("invalid day '{}'", snap.day));
    }
    Ok(DaySnapshot {
        day: snap.day,
        counts: sanitize_counts(&snap.counts),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::net::UnixListener;
    use std::thread;
    use uuid::Uuid;

    #[test]
    fn collects_valid_days_sanitizes_and_merges_live_socket() {
        let dir = std::env::temp_dir().join(format!("keycount-agent-col-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp dir");

        // Valid historical day with out-of-range and zero counts that should be sanitized.
        fs::write(
            dir.join("2026-01-01.json"),
            r#"{"day":"2026-01-01","counts":{"30":10,"0":5,"256":7,"31":0,"57":25}}"#,
        )
        .unwrap();

        // Disk version of today that should be overridden by the live socket.
        fs::write(
            dir.join("2026-01-02.json"),
            r#"{"day":"2026-01-02","counts":{"30":1}}"#,
        )
        .unwrap();

        // Non-day JSON files must be ignored.
        fs::write(dir.join(".agent-synced.json"), r#"{"2026-01-01":"abc"}"#).unwrap();
        fs::write(dir.join("notes.json"), r#"{"hello":"world"}"#).unwrap();

        // Spin up a one-shot Unix socket serving live counts for 2026-01-02.
        let sock_path = dir.join("keycount.sock");
        let listener = UnixListener::bind(&sock_path).expect("bind unix socket");
        let server = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream
                    .write_all(b"{\"day\":\"2026-01-02\",\"counts\":{\"30\":42,\"57\":9}}\n");
            }
        });

        let days = collect_days(&dir, Some(&sock_path)).expect("collect should succeed");
        server.join().unwrap();

        assert_eq!(days.len(), 2);

        assert_eq!(days[0].day, "2026-01-01");
        assert_eq!(days[0].counts.len(), 2);
        assert_eq!(days[0].counts.get("30"), Some(&10));
        assert_eq!(days[0].counts.get("57"), Some(&25));

        assert_eq!(days[1].day, "2026-01-02");
        assert_eq!(days[1].counts.get("30"), Some(&42));
        assert_eq!(days[1].counts.get("57"), Some(&9));

        let _ = fs::remove_dir_all(&dir);
    }
}
