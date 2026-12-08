//! HDR button - Netflix helper.
//!
//! Edge starts this small program for the "HDR button for Netflix" add-on (native messaging:
//! length-prefixed JSON on stdin/stdout). It switches Windows HDR on or off when the add-on
//! asks, tells the add-on when HDR or the "Automatic for Netflix" setting changes, and keeps a
//! short log in ..\log.txt. Nothing leaves this PC.

mod json;

use hdr_core::{hdr, settings};
use json::Value;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

struct Shared {
    last_hdr: i32,
    last_auto: bool,
    /// A switch requested by the add-on is in progress (the poll must not report it as a manual change).
    switching: bool,
    /// Bumped around every switch, so a poll that started before it is ignored.
    generation: u64,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared { last_hdr: -2, last_auto: true, switching: false, generation: 0 });
static OWNED: AtomicBool = AtomicBool::new(false);
static LOG_LOCK: Mutex<()> = Mutex::new(());
static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();

fn shared() -> MutexGuard<'static, Shared> {
    SHARED.lock().unwrap_or_else(|e| e.into_inner())
}

fn main() {
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| Some(p.parent()?.parent()?.to_path_buf())) {
        let _ = LOG_PATH.set(dir.join("log.txt"));
    }
    {
        let mut s = shared();
        s.last_hdr = hdr::state();
        s.last_auto = settings::netflix_auto();
    }
    let _ = std::thread::Builder::new().stack_size(64 * 1024).spawn(poll);

    let mut stdin = std::io::stdin().lock();
    loop {
        let mut len = [0u8; 4];
        if stdin.read_exact(&mut len).is_err() {
            break;
        }
        let len = i32::from_le_bytes(len);
        if len <= 0 || len > 1024 * 1024 {
            break;
        }
        let mut body = vec![0u8; len as usize];
        if stdin.read_exact(&mut body).is_err() {
            break;
        }
        let reply = match json::parse(&String::from_utf8_lossy(&body)) {
            Ok(msg) => handle(&msg),
            Err(e) => {
                log(&format!("helper error: {e}"));
                let mut r = String::from("{\"ok\":false,\"error\":");
                json::write_str(&e, &mut r);
                r.push('}');
                r
            }
        };
        send(&reply);
    }

    // Edge closed the connection: the Netflix app (or Edge) was closed.
    if OWNED.load(Ordering::SeqCst) {
        log("Edge closed while HDR was on for Netflix: turning HDR off");
        if hdr::state() == 1 {
            hdr::set(false);
        }
        settings::set_netflix_owned(false);
    }
}

fn handle(m: &Value) -> String {
    if !matches!(m, Value::Object(_)) {
        return r#"{"ok":false,"error":"bad message"}"#.to_string();
    }
    let mut r = String::from("{");
    if let Some(id) = m.get("id") {
        r.push_str("\"id\":");
        id.write(&mut r);
        r.push(',');
    }
    let on = m.get("on").is_some_and(Value::is_true);

    match m.get("cmd").and_then(Value::as_str).unwrap_or("") {
        "status" => {
            let s = shared();
            r.push_str(&format!("\"ok\":true,\"hdr\":{},\"auto\":{}", s.last_hdr, s.last_auto));
        }
        "set" => {
            {
                let mut s = shared();
                s.switching = true;
                s.generation += 1;
            }
            let before = hdr::state();
            let mut ok = true;
            let mut err: Option<&str> = None;
            if before < 0 {
                ok = false;
                err = Some("no HDR screen is connected");
            } else if before != on as i32 {
                ok = hdr::set(on);
                if !ok {
                    err = Some(if !on {
                        "Windows didn't turn HDR off"
                    } else if hdr::limited() {
                        "Windows blocked HDR (the laptop is probably on battery)"
                    } else {
                        "Windows didn't turn HDR on"
                    });
                }
            }
            let after = hdr::state();
            {
                let mut s = shared();
                s.last_hdr = after;
                s.generation += 1;
                s.switching = false;
            }
            r.push_str(&format!("\"ok\":{ok},\"hdr\":{after}"));
            if let Some(e) = err {
                r.push_str(",\"error\":");
                json::write_str(e, &mut r);
            }
        }
        "own" => {
            OWNED.store(on, Ordering::SeqCst);
            settings::set_netflix_owned(on);
            r.push_str("\"ok\":true");
        }
        "log" => {
            log(m.get("line").and_then(Value::as_str).unwrap_or(""));
            r.push_str("\"ok\":true");
        }
        _ => r.push_str("\"ok\":false,\"error\":\"unknown command\""),
    }
    r.push('}');
    r
}

/// Tells the add-on when HDR is switched elsewhere (tray button, Settings, Win+Alt+B) or the
/// "Automatic for Netflix" setting changes.
fn poll() {
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let g = shared().generation;
        let h = hdr::state();
        let a = settings::netflix_auto();
        let changed = {
            let mut s = shared();
            if !s.switching && g == s.generation && (h != s.last_hdr || a != s.last_auto) {
                s.last_hdr = h;
                s.last_auto = a;
                true
            } else {
                false
            }
        };
        if changed {
            send(&format!("{{\"push\":\"state\",\"hdr\":{h},\"auto\":{a}}}"));
        }
    }
}

fn send(text: &str) {
    let mut out = std::io::stdout().lock();
    let b = text.as_bytes();
    let _ = out.write_all(&(b.len() as u32).to_le_bytes()).and_then(|_| out.write_all(b)).and_then(|_| out.flush());
}

#[repr(C)]
#[derive(Default)]
struct SystemTime {
    year: u16,
    month: u16,
    day_of_week: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    milliseconds: u16,
}

#[link(name = "kernel32", kind = "raw-dylib")]
unsafe extern "system" {
    fn GetLocalTime(time: *mut SystemTime);
}

fn log(text: &str) {
    let Some(path) = LOG_PATH.get() else { return };
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if std::fs::metadata(path).is_ok_and(|m| m.len() > 512 * 1024) {
        let old = path.with_file_name("log.old.txt");
        let _ = std::fs::remove_file(&old);
        let _ = std::fs::rename(path, &old);
    }
    let line: String = text.chars().map(|c| if c == '\r' || c == '\n' { ' ' } else { c }).take(600).collect();
    let mut t = SystemTime::default();
    unsafe { GetLocalTime(&mut t) };
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = write!(f, "{:04}-{:02}-{:02} {:02}:{:02}:{:02}  {}\r\n", t.year, t.month, t.day, t.hour, t.minute, t.second, line);
    }
}
