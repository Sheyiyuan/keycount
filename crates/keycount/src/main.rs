use evdev::{Device, EventType, KeyCode};
use serde_json::{Map, Value};
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Key codes below `BTN_MISC` (256). Mouse buttons start at 256.
const KEY_CNT: usize = 256;
const FLUSH_EVERY: Duration = Duration::from_secs(60);
const SCAN_EVERY: Duration = Duration::from_secs(2);

static STOP: AtomicBool = AtomicBool::new(false);

struct Keyboard {
    path: PathBuf,
    dev: Device,
}

fn main() -> io::Result<()> {
    install_stop();
    let dir = state_dir();
    fs::create_dir_all(&dir)?;
    let sock_path = socket_path();
    let listener = bind_socket(&sock_path)?;
    listener.set_nonblocking(true)?;

    let mut day = today();
    let mut counts = load(&dir.join(format!("{day}.json")));
    let mut keys: Vec<Keyboard> = Vec::new();
    adopt(&mut keys);
    eprintln!(
        "{}  {} keyboard(s)  {}",
        sock_path.display(),
        keys.len(),
        dir.display()
    );

    let _sock = RemoveOnDrop(sock_path);
    let mut flushed = Instant::now();
    let mut scanned = Instant::now();
    loop {
        if STOP.load(Ordering::Relaxed) {
            write_day(&dir, &day, &counts)?;
            return Ok(());
        }
        pump(&listener, &mut keys, &day, &mut counts)?;
        if scanned.elapsed() >= SCAN_EVERY {
            adopt(&mut keys);
            scanned = Instant::now();
        }
        let now = today();
        if now != day {
            write_day(&dir, &day, &counts)?;
            counts = [0; KEY_CNT];
            day = now;
            flushed = Instant::now();
        } else if flushed.elapsed() >= FLUSH_EVERY {
            write_day(&dir, &day, &counts)?;
            flushed = Instant::now();
        }
    }
}

/// Wait until a key is pressed or a client connects, then update `counts`.
fn pump(
    listener: &UnixListener,
    keys: &mut Vec<Keyboard>,
    day: &str,
    counts: &mut [u64],
) -> io::Result<()> {
    let mut fds = Vec::with_capacity(keys.len() + 1);
    fds.push(pollfd(listener.as_raw_fd()));
    for key in keys.iter() {
        fds.push(pollfd(key.dev.as_raw_fd()));
    }
    let rc = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as _, 1_000) };
    if rc < 0 {
        let err = io::Error::last_os_error();
        return if err.kind() == io::ErrorKind::Interrupted {
            Ok(())
        } else {
            Err(err)
        };
    }

    if fds[0].revents & libc::POLLIN != 0 {
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    if let Err(err) = send(stream, day, counts) {
                        eprintln!("client: {err}");
                    }
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                Err(err) => return Err(err),
            }
        }
    }

    let mut dead = Vec::new();
    for (i, key) in keys.iter_mut().enumerate() {
        let revents = fds[i + 1].revents;
        if revents == 0 {
            continue;
        }
        let gone = revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0;
        let failed = revents & libc::POLLIN != 0 && read_presses(&mut key.dev, counts).is_err();
        if gone || failed {
            eprintln!("dropped {}", key.path.display());
            dead.push(i);
        }
    }
    for i in dead.into_iter().rev() {
        keys.swap_remove(i);
    }
    Ok(())
}

fn pollfd(fd: i32) -> libc::pollfd {
    libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    }
}

/// Count `EV_KEY` presses only. `value == 1` is a press; release and repeat are ignored.
fn read_presses(dev: &mut Device, counts: &mut [u64]) -> io::Result<()> {
    let events = match dev.fetch_events() {
        Ok(events) => events,
        Err(err) if err.kind() == io::ErrorKind::WouldBlock => return Ok(()),
        Err(err) => return Err(err),
    };
    for event in events {
        if event.event_type() != EventType::KEY || event.value() != 1 {
            continue;
        }
        let code = event.code() as usize;
        if (1..counts.len()).contains(&code) {
            counts[code] += 1;
        }
    }
    Ok(())
}

/// Open keyboard event devices that are not already tracked.
fn adopt(keys: &mut Vec<Keyboard>) {
    let Ok(entries) = fs::read_dir("/dev/input") else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with("event") {
            continue;
        }
        let path = entry.path();
        if keys.iter().any(|key| key.path == path) {
            continue;
        }
        let Ok(dev) = Device::open(&path) else {
            continue;
        };
        let keyboard = dev
            .supported_keys()
            .is_some_and(|set| set.contains(KeyCode::KEY_A) && set.contains(KeyCode::KEY_SPACE));
        if !keyboard || dev.set_nonblocking(true).is_err() {
            continue;
        }
        eprintln!("keyboard {}", path.display());
        keys.push(Keyboard { path, dev });
    }
}

fn send(mut stream: UnixStream, day: &str, counts: &[u64]) -> io::Result<()> {
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    stream.write_all(snapshot(day, counts).as_bytes())?;
    stream.write_all(b"\n")
}

fn write_day(dir: &Path, day: &str, counts: &[u64]) -> io::Result<()> {
    let path = dir.join(format!("{day}.json"));
    let tmp = dir.join(format!(".{day}.json.tmp"));
    let mut file = File::create(&tmp)?;
    file.write_all(snapshot(day, counts).as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    fs::rename(tmp, path)
}

fn snapshot(day: &str, counts: &[u64]) -> String {
    let mut tally = Map::new();
    for (code, n) in counts.iter().copied().enumerate() {
        if n > 0 {
            tally.insert(code.to_string(), Value::from(n));
        }
    }
    let mut root = Map::new();
    root.insert("day".into(), Value::String(day.to_string()));
    root.insert("counts".into(), Value::Object(tally));
    Value::Object(root).to_string()
}

fn load(path: &Path) -> [u64; KEY_CNT] {
    let mut counts = [0; KEY_CNT];
    let Ok(text) = fs::read_to_string(path) else {
        return counts;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        eprintln!("ignore unreadable {}", path.display());
        return counts;
    };
    let Some(obj) = value.get("counts").and_then(Value::as_object) else {
        return counts;
    };
    for (key, n) in obj {
        let (Ok(code), Some(n)) = (key.parse::<usize>(), n.as_u64()) else {
            continue;
        };
        if code < counts.len() {
            counts[code] = n;
        }
    }
    counts
}

fn state_dir() -> PathBuf {
    let base = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| "/tmp".into()))
                .join(".local/state")
        });
    base.join("keycount")
}

fn socket_path() -> PathBuf {
    if let Some(path) = std::env::var_os("KEYCOUNT_SOCKET").filter(|path| !path.is_empty()) {
        return PathBuf::from(path);
    }
    if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
    {
        return dir.join("keycount.sock");
    }
    PathBuf::from(format!("/tmp/keycount-{}.sock", unsafe { libc::getuid() }))
}

fn bind_socket(path: &Path) -> io::Result<UnixListener> {
    if UnixStream::connect(path).is_ok() {
        return Err(io::Error::new(
            io::ErrorKind::AddrInUse,
            format!("{} is already in use", path.display()),
        ));
    }
    let _ = fs::remove_file(path);
    let old = unsafe { libc::umask(0o077) };
    let listener = UnixListener::bind(path);
    unsafe { libc::umask(old) };
    listener
}

fn today() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0) as libc::time_t;
    let mut tm = unsafe { std::mem::zeroed::<libc::tm>() };
    if unsafe { libc::localtime_r(&secs, &mut tm) }.is_null() {
        return "unknown".into();
    }
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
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
                eprintln!("signal {sig} not installed");
            }
        }
    }
}

struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

extern "C" fn on_stop(_: i32) {
    STOP.store(true, Ordering::Relaxed);
}
