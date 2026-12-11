mod collector;
mod config;
mod sync;

use collector::{collect_days, is_socket_reachable, resolve_socket_path, resolve_state_dir};
use config::{default_config_path, AgentConfig, HubTarget, VALID_LAYOUTS};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;
use sync::sync_all_hubs;

static STOP: AtomicBool = AtomicBool::new(false);

#[derive(Default)]
struct ConfigOverrides {
    name: Option<String>,
    layout: Option<String>,
    server: Option<String>,
    token: Option<String>,
    interval: Option<u64>,
    socket: Option<String>,
    state_dir: Option<String>,
}

impl ConfigOverrides {
    fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.layout.is_none()
            && self.server.is_none()
            && self.token.is_none()
            && self.interval.is_none()
            && self.socket.is_none()
            && self.state_dir.is_none()
    }

    fn apply(self, cfg: &mut AgentConfig) {
        if let Some(v) = self.name {
            cfg.name = v;
        }
        if let Some(v) = self.layout {
            cfg.layout = v;
        }
        if let Some(v) = self.server {
            cfg.server_url = v;
        }
        if let Some(v) = self.token {
            cfg.token = v;
        }
        if let Some(v) = self.interval {
            cfg.sync_interval_secs = v;
        }
        if let Some(v) = self.socket {
            cfg.socket_path = if v.is_empty() { None } else { Some(v) };
        }
        if let Some(v) = self.state_dir {
            cfg.state_dir = if v.is_empty() { None } else { Some(v) };
        }
    }
}

fn main() {
    if let Err(err) = run_cli() {
        eprintln!("error: {err}");
        process::exit(1);
    }
}

fn run_cli() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        print_usage();
        return Err("missing subcommand".to_string());
    }

    let mut config_path: Option<PathBuf> = None;
    let mut idx = 0;

    while idx < args.len() {
        match args[idx].as_str() {
            "-h" | "--help" => {
                print_usage();
                return Ok(());
            }
            "--config" => {
                let val = args
                    .get(idx + 1)
                    .ok_or_else(|| "--config requires a path".to_string())?;
                config_path = Some(PathBuf::from(val));
                idx += 2;
            }
            arg if arg.starts_with("--config=") => {
                let val = &arg["--config=".len()..];
                if val.is_empty() {
                    return Err("--config requires a non-empty path".to_string());
                }
                config_path = Some(PathBuf::from(val));
                idx += 1;
            }
            _ => break,
        }
    }

    let subcommand = args
        .get(idx)
        .map(String::as_str)
        .ok_or_else(|| "missing subcommand".to_string())?;
    let rest = &args[idx + 1..];
    let cfg_path = config_path.unwrap_or_else(default_config_path);

    match subcommand {
        "init" => cmd_init(&cfg_path, rest),
        "config" => cmd_config(&cfg_path, rest),
        "hub" => cmd_hub(&cfg_path, rest),
        "status" => cmd_status(&cfg_path, rest),
        "sync" => cmd_sync(&cfg_path, rest),
        "run" => cmd_run(&cfg_path, rest),
        "help" => {
            print_usage();
            Ok(())
        }
        other => {
            print_usage();
            Err(format!("unknown subcommand '{other}'"))
        }
    }
}

fn parse_config_overrides(args: &[String]) -> Result<ConfigOverrides, String> {
    let mut ov = ConfigOverrides::default();
    let mut i = 0;
    while i < args.len() {
        let flag = args[i].as_str();
        let next_val = |flag_name: &str, idx: usize| -> Result<String, String> {
            args.get(idx + 1)
                .cloned()
                .ok_or_else(|| format!("{flag_name} requires a value"))
        };
        match flag {
            "--name" => {
                ov.name = Some(next_val("--name", i)?);
                i += 2;
            }
            "--layout" => {
                ov.layout = Some(next_val("--layout", i)?);
                i += 2;
            }
            "--server" => {
                ov.server = Some(next_val("--server", i)?);
                i += 2;
            }
            "--token" => {
                ov.token = Some(next_val("--token", i)?);
                i += 2;
            }
            "--interval" => {
                let raw = next_val("--interval", i)?;
                let secs = raw
                    .parse::<u64>()
                    .map_err(|_| format!("invalid --interval '{raw}': expected positive integer"))?;
                ov.interval = Some(secs);
                i += 2;
            }
            "--socket" => {
                ov.socket = Some(next_val("--socket", i)?);
                i += 2;
            }
            "--state-dir" => {
                ov.state_dir = Some(next_val("--state-dir", i)?);
                i += 2;
            }
            other => return Err(format!("unknown option '{other}'")),
        }
    }
    Ok(ov)
}

fn cmd_init(cfg_path: &Path, args: &[String]) -> Result<(), String> {
    let overrides = parse_config_overrides(args)?;
    let mut cfg = if cfg_path.exists() {
        AgentConfig::load(cfg_path)?
    } else {
        AgentConfig::new_default()
    };
    overrides.apply(&mut cfg);
    cfg.save(cfg_path)?;
    println!("initialized config at {}", cfg_path.display());
    print_config_summary(&cfg);
    Ok(())
}

fn cmd_config(cfg_path: &Path, args: &[String]) -> Result<(), String> {
    let overrides = parse_config_overrides(args)?;
    let mut cfg = AgentConfig::load(cfg_path)?;
    if overrides.is_empty() {
        println!("config_path: {}", cfg_path.display());
        print_config_summary(&cfg);
        return Ok(());
    }
    overrides.apply(&mut cfg);
    cfg.save(cfg_path)?;
    println!("updated config at {}", cfg_path.display());
    print_config_summary(&cfg);
    Ok(())
}

fn cmd_hub(cfg_path: &Path, args: &[String]) -> Result<(), String> {
    let action = args.first().map(String::as_str).unwrap_or("list");
    let rest = if args.is_empty() { &[][..] } else { &args[1..] };

    match action {
        "list" => {
            let cfg = AgentConfig::load(cfg_path)?;
            for hub in cfg.effective_hubs() {
                println!(
                    "{:<16} {} (token: {})",
                    hub.name,
                    hub.normalized_url(),
                    if hub.token.is_empty() { "empty" } else { "set" }
                );
            }
            Ok(())
        }
        "add" => {
            let mut name = None;
            let mut url = None;
            let mut token = String::new();
            let mut i = 0;
            while i < rest.len() {
                let next_val = |flag: &str, idx: usize| -> Result<String, String> {
                    rest.get(idx + 1)
                        .cloned()
                        .ok_or_else(|| format!("{flag} requires a value"))
                };
                match rest[i].as_str() {
                    "--name" => {
                        name = Some(next_val("--name", i)?);
                        i += 2;
                    }
                    "--url" | "--server" => {
                        url = Some(next_val(rest[i].as_str(), i)?);
                        i += 2;
                    }
                    "--token" => {
                        token = next_val("--token", i)?;
                        i += 2;
                    }
                    other => return Err(format!("unknown option '{other}'")),
                }
            }
            let hub = HubTarget {
                name: name.ok_or_else(|| "hub add requires --name".to_string())?,
                url: url.ok_or_else(|| "hub add requires --url".to_string())?,
                token,
            };
            let mut cfg = AgentConfig::load(cfg_path)?;
            cfg.upsert_hub(hub.clone());
            cfg.save(cfg_path)?;
            println!("saved hub '{}' -> {}", hub.name, hub.normalized_url());
            Ok(())
        }
        "remove" | "rm" => {
            let mut name = None;
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--name" => {
                        name = rest.get(i + 1).cloned();
                        i += 2;
                    }
                    other if name.is_none() && !other.starts_with('-') => {
                        name = Some(other.to_string());
                        i += 1;
                    }
                    other => return Err(format!("unknown option '{other}'")),
                }
            }
            let name = name.ok_or_else(|| "hub remove requires --name".to_string())?;
            let mut cfg = AgentConfig::load(cfg_path)?;
            if !cfg.remove_hub(&name) {
                return Err(format!("hub '{name}' not found"));
            }
            cfg.save(cfg_path)?;
            println!("removed hub '{name}'");
            Ok(())
        }
        other => Err(format!(
            "unknown hub action '{other}' (expected list, add, or remove)"
        )),
    }
}

fn cmd_status(cfg_path: &Path, args: &[String]) -> Result<(), String> {
    if !args.is_empty() {
        return Err(format!("unexpected argument '{}'", args[0]));
    }
    let cfg = AgentConfig::load(cfg_path)?;
    let state_dir = resolve_state_dir(&cfg);
    let socket_path = resolve_socket_path(&cfg);
    let reachable = is_socket_reachable(&socket_path);
    let days = collect_days(&state_dir, Some(&socket_path))?;

    println!("config_path:        {}", cfg_path.display());
    print_config_summary(&cfg);
    println!("resolved_state_dir: {}", state_dir.display());
    println!(
        "resolved_socket:    {} ({})",
        socket_path.display(),
        if reachable { "reachable" } else { "unreachable" }
    );
    println!("local_days_count:   {}", days.len());
    Ok(())
}

fn cmd_sync(cfg_path: &Path, args: &[String]) -> Result<(), String> {
    let mut force_all = false;
    let mut hub_filter: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--all" => {
                force_all = true;
                i += 1;
            }
            "--hub" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| "--hub requires a hub name".to_string())?;
                hub_filter = Some(val.clone());
                i += 2;
            }
            other => return Err(format!("unknown option '{other}'")),
        }
    }
    let cfg = AgentConfig::load(cfg_path)?;
    let results = sync_all_hubs(&cfg, force_all, hub_filter.as_deref())?;
    let mut had_error = false;
    for item in results {
        match item.result {
            Ok(outcome) if outcome.skipped => {
                println!("[{}] up to date ({})", item.hub_name, item.hub_url);
            }
            Ok(outcome) => {
                println!(
                    "[{}] synced {} day(s) (sent {}) to {}",
                    item.hub_name, outcome.synced_days, outcome.attempted_days, item.hub_url
                );
            }
            Err(err) => {
                had_error = true;
                eprintln!("[{}] error: {err}", item.hub_name);
            }
        }
    }
    if had_error {
        return Err("one or more hubs failed to sync".to_string());
    }
    Ok(())
}

fn cmd_run(cfg_path: &Path, args: &[String]) -> Result<(), String> {
    if !args.is_empty() {
        return Err(format!("unexpected argument '{}'", args[0]));
    }
    let cfg = AgentConfig::load(cfg_path)?;
    install_stop();

    let hub_names: Vec<String> = cfg
        .effective_hubs()
        .into_iter()
        .map(|h| format!("{}={}", h.name, h.normalized_url()))
        .collect();
    eprintln!(
        "keycount-agent starting: device={} name={} hubs=[{}] interval={}s",
        cfg.device_id,
        cfg.name,
        hub_names.join(", "),
        cfg.sync_interval_secs
    );

    run_sync_logged(&cfg, "initial");

    while !STOP.load(Ordering::Relaxed) {
        for _ in 0..cfg.sync_interval_secs {
            if STOP.load(Ordering::Relaxed) {
                break;
            }
            thread::sleep(Duration::from_secs(1));
        }
        if STOP.load(Ordering::Relaxed) {
            break;
        }
        run_sync_logged(&cfg, "periodic");
    }

    eprintln!("keycount-agent stopping: running final sync");
    run_sync_logged(&cfg, "final");
    Ok(())
}

fn run_sync_logged(cfg: &AgentConfig, phase: &str) {
    match sync_all_hubs(cfg, false, None) {
        Ok(results) => {
            for item in results {
                match item.result {
                    Ok(outcome) if outcome.skipped => {
                        eprintln!("[{phase}][{}] up to date", item.hub_name);
                    }
                    Ok(outcome) => {
                        eprintln!(
                            "[{phase}][{}] synced {} day(s) (sent {})",
                            item.hub_name, outcome.synced_days, outcome.attempted_days
                        );
                    }
                    Err(err) => {
                        eprintln!("[{phase}][{}] sync error: {err}", item.hub_name);
                    }
                }
            }
        }
        Err(err) => {
            eprintln!("[{phase}] sync error: {err}");
        }
    }
}

fn print_config_summary(cfg: &AgentConfig) {
    println!("device_id:          {}", cfg.device_id);
    println!("name:               {}", cfg.name);
    println!("layout:             {}", cfg.layout);
    println!("sync_interval_secs: {}", cfg.sync_interval_secs);
    let hubs = cfg.effective_hubs();
    println!("hubs ({}):", hubs.len());
    for hub in hubs {
        println!(
            "  - {:<12} {} (token: {})",
            hub.name,
            hub.normalized_url(),
            if hub.token.is_empty() { "empty" } else { "set" }
        );
    }
    if let Some(sock) = &cfg.socket_path {
        println!("socket_path:        {sock}");
    }
    if let Some(dir) = &cfg.state_dir {
        println!("state_dir:          {dir}");
    }
}

fn print_usage() {
    eprintln!(
        "Usage:
  keycount-agent [--config PATH] init   [--name NAME] [--layout LAYOUT] [--server URL] [--token TOKEN] [--interval SECS]
  keycount-agent [--config PATH] config [--name NAME] [--layout LAYOUT] [--server URL] [--token TOKEN] [--interval SECS]
  keycount-agent [--config PATH] hub    list | add --name NAME --url URL [--token TOKEN] | remove --name NAME
  keycount-agent [--config PATH] status
  keycount-agent [--config PATH] sync   [--all] [--hub NAME]
  keycount-agent [--config PATH] run

Layouts: {}",
        VALID_LAYOUTS.join(", ")
    );
}

fn install_stop() {
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = on_stop as *const () as libc::sighandler_t;
        if libc::sigemptyset(std::ptr::addr_of_mut!(action.sa_mask)) != 0 {
            return;
        }
        for sig in [libc::SIGTERM, libc::SIGINT] {
            if libc::sigaction(sig, &action, std::ptr::null_mut()) != 0 {
                eprintln!("warning: signal {sig} handler not installed");
            }
        }
    }
}

extern "C" fn on_stop(_: i32) {
    STOP.store(true, Ordering::Relaxed);
}
