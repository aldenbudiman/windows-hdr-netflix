//! HDR Tray - a system tray button for switching Windows HDR on and off.
//! Click the tray icon to open a small panel with an on/off switch.
#![windows_subsystem = "windows"]

mod art;
mod gdip;
mod win;

use art::{PANEL_WIDTH, Panel};
use core::ffi::c_void;
use core::mem::{size_of, zeroed};
use core::ptr::{null, null_mut};
use hdr_core::win::wide;
use hdr_core::{hdr, settings};
use std::cell::Cell;
use win::*;

const WM_TRAY: u32 = WM_APP + 1; // mouse messages from the tray icon
const WM_SWITCHED: u32 = WM_APP + 2; // a switch finished (wParam: ok, lParam: the target)
const WM_CLEANED: u32 = WM_APP + 3; // the after-restart clean-up finished
const TIMER_REFRESH: usize = 1;
const TIMER_PROMOTE: usize = 2;
const CMD_TOGGLE: i32 = 1;
const CMD_AUTO: i32 = 2;
const CMD_CLOSE: i32 = 3;
const COULDNT_TURN_ON: &str = "Couldn't turn HDR on. If the laptop is on battery, plug in the charger and try again.";
const COULDNT_TURN_OFF: &str = "Couldn't turn HDR off. Please try again.";

/// The app's state. Only the UI thread touches it; Cells keep re-entrant window messages safe.
struct App {
    scale: Cell<f32>,
    main: Cell<HWND>,
    popup: Cell<HWND>,
    state: Cell<i32>,
    busy: Cell<bool>,
    last_dark: Cell<bool>,
    auto: Cell<bool>,
    for_netflix: Cell<bool>,
    panel_dark: Cell<bool>,
    panel_at_top: Cell<bool>, // the panel opened below a taskbar at the top of the screen
    message: Cell<Option<&'static str>>,
    last_hidden: Cell<u64>,
    icon: Cell<HICON>,
    tip: Cell<&'static str>,
    icon_added: Cell<bool>,
    promote_attempts: Cell<u32>,
    taskbar_created: Cell<u32>,
}

// SAFETY: the App is only used from the UI thread (worker threads only post messages).
unsafe impl Sync for App {}

static APP: App = App {
    scale: Cell::new(1.0),
    main: Cell::new(null_mut()),
    popup: Cell::new(null_mut()),
    state: Cell::new(-2),
    busy: Cell::new(false),
    last_dark: Cell::new(false),
    auto: Cell::new(true),
    for_netflix: Cell::new(false),
    panel_dark: Cell::new(false),
    panel_at_top: Cell::new(false),
    message: Cell::new(None),
    last_hidden: Cell::new(0),
    icon: Cell::new(null_mut()),
    tip: Cell::new(""),
    icon_added: Cell::new(false),
    promote_attempts: Cell::new(0),
    taskbar_created: Cell::new(0),
};

fn s(v: f32) -> i32 {
    art::scaled(v, APP.scale.get())
}

fn main() {
    unsafe { SetProcessDPIAware() };
    let scale = unsafe {
        let dc = GetDC(null_mut());
        let dpi = GetDeviceCaps(dc, LOGPIXELSX);
        ReleaseDC(null_mut(), dc);
        dpi as f32 / 96.0
    };
    APP.scale.set(scale);
    let _gdiplus = gdip::Session::start();

    let args: Vec<String> = std::env::args().collect();
    // --preview <folder>: save the icons and panel as PNG files (for checking the design)
    if args.len() == 3 && args[1] == "--preview" {
        preview(std::path::Path::new(&args[2]));
        return;
    }
    // --icons <folder>: save the add-on's icons as PNG files
    if args.len() == 3 && args[1] == "--icons" {
        for size in [16, 32, 48, 128] {
            art::save_png(&art::addon_icon(size), &std::path::Path::new(&args[2]).join(format!("hdr-{size}.png")));
        }
        return;
    }

    // Only one tray button at a time.
    let name = wide(r"Local\HDRTrayButton");
    let mutex = unsafe { CreateMutexW(null(), 1, name.as_ptr()) };
    if mutex.is_null() || unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        return;
    }

    unsafe { create_windows() };
    refresh_state(true);
    notify(NIM_ADD, None);
    APP.icon_added.set(true);
    unsafe {
        // Keep the icon in sync if HDR is changed elsewhere (Settings, Win+Alt+B) or the theme changes.
        SetTimer(APP.main.get(), TIMER_REFRESH, 2000, null());
        // Windows registers the tray icon a little while after it appears, so retry for up to a minute.
        SetTimer(APP.main.get(), TIMER_PROMOTE, 5000, null());
    }
    clean_up_after_restart();

    unsafe {
        let mut msg: MSG = zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let icon = APP.icon.replace(null_mut());
        if !icon.is_null() {
            DestroyIcon(icon);
        }
        CloseHandle(mutex);
    }
}

unsafe fn create_windows() {
    unsafe {
        let instance = GetModuleHandleW(null());
        let main_class = wide("HDRTrayHidden");
        let popup_class = wide("HDRTrayPanel");
        let mut wc: WNDCLASSEXW = zeroed();
        wc.cbSize = size_of::<WNDCLASSEXW>() as u32;
        wc.hInstance = instance;
        wc.lpfnWndProc = Some(main_proc);
        wc.lpszClassName = main_class.as_ptr();
        RegisterClassExW(&wc);

        wc.lpfnWndProc = Some(popup_proc);
        wc.lpszClassName = popup_class.as_ptr();
        wc.style = CS_DROPSHADOW;
        wc.hCursor = LoadCursorW(null_mut(), IDC_HAND);
        RegisterClassExW(&wc);

        // A hidden top-level window (not message-only, so it hears Explorer restarting).
        let title = wide("HDR button");
        APP.main.set(CreateWindowExW(0, main_class.as_ptr(), title.as_ptr(), 0, 0, 0, 0, 0, null_mut(), null_mut(), instance, null_mut()));

        let popup_title = wide("HDR");
        let popup = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_TOPMOST, // no taskbar or Alt+Tab entry
            popup_class.as_ptr(),
            popup_title.as_ptr(),
            WS_POPUP,
            0,
            0,
            s(PANEL_WIDTH),
            s(art::panel_height(&panel_state())),
            null_mut(),
            null_mut(),
            instance,
            null_mut(),
        );
        let round = DWMWCP_ROUND; // Windows 11 rounded corners
        DwmSetWindowAttribute(popup, DWMWA_WINDOW_CORNER_PREFERENCE, (&round as *const i32).cast::<c_void>(), 4);
        APP.popup.set(popup);

        let event = wide("TaskbarCreated");
        APP.taskbar_created.set(RegisterWindowMessageW(event.as_ptr()));
    }
}

fn panel_state() -> Panel {
    Panel {
        state: APP.state.get(),
        busy: APP.busy.get(),
        message: APP.message.get(),
        dark: APP.panel_dark.get(),
        auto: APP.auto.get(),
        for_netflix: APP.state.get() == 1 && APP.for_netflix.get(),
        scale: APP.scale.get(),
    }
}

/// Adds, updates or removes the tray icon; `info` shows a notification (title, text).
fn notify(action: u32, info: Option<(&str, &str)>) {
    unsafe {
        let mut nid: NOTIFYICONDATAW = zeroed();
        nid.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = APP.main.get();
        nid.uID = 1;
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.uCallbackMessage = WM_TRAY;
        nid.hIcon = APP.icon.get();
        copy_wide(&mut nid.szTip, APP.tip.get());
        if let Some((title, text)) = info {
            nid.uFlags |= NIF_INFO;
            copy_wide(&mut nid.szInfoTitle, title);
            copy_wide(&mut nid.szInfo, text);
            nid.dwInfoFlags = NIIF_WARNING;
            nid.uTimeoutOrVersion = 8000;
        }
        Shell_NotifyIconW(action, &nid);
    }
}

fn refresh_state(force: bool) {
    if APP.busy.get() {
        return;
    }
    let st = hdr::state();
    let dark = settings::taskbar_dark();
    let auto = settings::netflix_auto();
    let owned = settings::netflix_owned();
    if !force && st == APP.state.get() && dark == APP.last_dark.get() && auto == APP.auto.get() && owned == APP.for_netflix.get() {
        return;
    }
    APP.state.set(st);
    APP.last_dark.set(dark);
    APP.auto.set(auto);
    APP.for_netflix.set(owned);
    update_visuals();
}

fn update_visuals() {
    let st = APP.state.get();
    let size = unsafe { GetSystemMetrics(SM_CXSMICON) };
    let image = art::tray_icon(size, st == 1, APP.last_dark.get());
    let mut icon: HICON = null_mut();
    unsafe { gdip::GdipCreateHICONFromBitmap(image.0, &mut icon) };
    drop(image);
    let old = APP.icon.replace(icon);
    let netflix_on = st == 1 && APP.for_netflix.get();
    APP.tip.set(match st {
        1 if netflix_on => "HDR is on (for Netflix)",
        1 => "HDR is on",
        0 => "HDR is off",
        _ => "HDR not available",
    });
    if APP.icon_added.get() {
        notify(NIM_MODIFY, None);
    }
    unsafe {
        if !old.is_null() {
            DestroyIcon(old);
        }
    }
    fit_popup();
    unsafe { InvalidateRect(APP.popup.get(), null(), 0) };
}

/// Makes the open panel taller or shorter to fit what it shows (an error message needs room),
/// keeping the edge next to the taskbar in place.
fn fit_popup() {
    if !popup_visible() {
        return;
    }
    let popup = APP.popup.get();
    let h = s(art::panel_height(&panel_state()));
    let mut r = RECT::default();
    unsafe { GetWindowRect(popup, &mut r) };
    if r.bottom - r.top == h {
        return;
    }
    let y = if APP.panel_at_top.get() { r.top } else { r.bottom - h };
    unsafe { SetWindowPos(popup, null_mut(), r.left, y, r.right - r.left, h, SWP_NOZORDER | SWP_NOACTIVATE) };
}

fn now_ms() -> u64 {
    unsafe { GetTickCount64() }
}

fn popup_visible() -> bool {
    unsafe { IsWindowVisible(APP.popup.get()) != 0 }
}

fn hide_popup() {
    unsafe { ShowWindow(APP.popup.get(), SW_HIDE) };
    APP.last_hidden.set(now_ms());
}

fn show_popup() {
    if popup_visible() {
        hide_popup();
        return;
    }
    // The click that closed the panel (by taking focus away) shouldn't immediately reopen it.
    if now_ms().saturating_sub(APP.last_hidden.get()) < 400 {
        return;
    }
    APP.message.set(None);
    refresh_state(true);
    APP.panel_dark.set(settings::apps_dark());
    unsafe {
        let mut cursor = POINT::default();
        GetCursorPos(&mut cursor);
        let mut mi: MONITORINFO = zeroed();
        mi.cbSize = size_of::<MONITORINFO>() as u32;
        GetMonitorInfoW(MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST), &mut mi);
        let wa = mi.rcWork;
        let (w, h) = (s(PANEL_WIDTH), s(art::panel_height(&panel_state())));
        let x = (wa.left + s(12.0)).max((cursor.x - w / 2).min(wa.right - w - s(12.0)));
        APP.panel_at_top.set(cursor.y < wa.top);
        let y = if cursor.y < wa.top { wa.top + s(12.0) } else { wa.bottom - h - s(12.0) };
        let popup = APP.popup.get();
        SetWindowPos(popup, HWND_TOPMOST, x, y, w, h, SWP_SHOWWINDOW);
        SetForegroundWindow(popup);
        InvalidateRect(popup, null(), 0);
    }
}

fn toggle() {
    let st = APP.state.get();
    if APP.busy.get() || st < 0 {
        return;
    }
    let target = st != 1;
    APP.busy.set(true);
    APP.message.set(None);
    fit_popup();
    unsafe { InvalidateRect(APP.popup.get(), null(), 0) };
    let main = APP.main.get() as usize;
    let _ = std::thread::Builder::new().stack_size(64 * 1024).spawn(move || {
        let ok = hdr::set(target);
        if ok {
            settings::set_netflix_owned(false); // switched by hand: no longer "turned on for Netflix"
        }
        unsafe { PostMessageW(main as HWND, WM_SWITCHED, ok as usize, target as isize) };
    });
}

fn toggle_auto() {
    APP.auto.set(!APP.auto.get());
    settings::set_netflix_auto(APP.auto.get());
    update_visuals();
}

/// If the PC was shut down while HDR was on for Netflix, Windows keeps HDR on after the restart.
/// Turn it back off - but only when Netflix isn't open (its helper isn't running).
fn clean_up_after_restart() {
    if !settings::netflix_owned() || process_running("HDRNetflixHost.exe") {
        return;
    }
    settings::set_netflix_owned(false);
    APP.for_netflix.set(false);
    if APP.state.get() != 1 {
        return;
    }
    APP.busy.set(true);
    let main = APP.main.get() as usize;
    let _ = std::thread::Builder::new().stack_size(64 * 1024).spawn(move || {
        hdr::set(false);
        unsafe { PostMessageW(main as HWND, WM_CLEANED, 0, 0) };
    });
}

/// Is a program with this file name running? Answers yes if Windows can't tell.
fn process_running(exe: &str) -> bool {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return true;
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = false;
        let mut ok = Process32FirstW(snap, &mut entry) != 0;
        while ok {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..len]).eq_ignore_ascii_case(exe) {
                found = true;
                break;
            }
            ok = Process32NextW(snap, &mut entry) != 0;
        }
        CloseHandle(snap);
        found
    }
}

/// Windows 11 hides new tray icons under the ^ arrow. Show this one on the taskbar the first
/// time only; if someone later hides it on purpose, that choice is respected. Returns true once
/// this app's entry has been found.
fn promote_tray_icon() -> bool {
    use hdr_core::win::*;
    // Windows may store the path with a known-folder id in front, so match the end of it:
    // "\<folder>\HDRTray.exe".
    let Ok(exe) = std::env::current_exe() else { return false };
    let suffix = match (exe.parent().and_then(|p| p.file_name()), exe.file_name()) {
        (Some(dir), Some(file)) => format!(r"\{}\{}", dir.to_string_lossy(), file.to_string_lossy()).to_lowercase(),
        _ => return false,
    };
    let mut found = false;
    unsafe {
        let root_path = wide(r"Control Panel\NotifyIconSettings");
        let mut root: HKEY = null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, root_path.as_ptr(), 0, KEY_READ, &mut root) != ERROR_SUCCESS {
            return false;
        }
        let exe_value = wide("ExecutablePath");
        let promoted_value = wide("IsPromoted");
        let mut index = 0;
        loop {
            let mut name = [0u16; 256];
            let mut name_len = name.len() as u32;
            let r = RegEnumKeyExW(root, index, name.as_mut_ptr(), &mut name_len, null_mut(), null_mut(), null_mut(), null_mut());
            index += 1;
            if r == ERROR_NO_MORE_ITEMS {
                break;
            }
            if r != ERROR_SUCCESS {
                continue;
            }
            let mut key: HKEY = null_mut();
            if RegOpenKeyExW(root, name.as_ptr(), 0, KEY_QUERY_VALUE | KEY_SET_VALUE, &mut key) != ERROR_SUCCESS {
                continue;
            }
            let mut path = [0u16; 1024];
            let mut bytes = (path.len() * 2) as u32;
            if RegGetValueW(key, null(), exe_value.as_ptr(), RRF_RT_REG_SZ, null_mut(), path.as_mut_ptr().cast(), &mut bytes) == ERROR_SUCCESS {
                let len = path.iter().position(|&c| c == 0).unwrap_or(path.len());
                if String::from_utf16_lossy(&path[..len]).to_lowercase().ends_with(&suffix) {
                    found = true;
                    let mut size = 0u32;
                    let missing = RegGetValueW(key, null(), promoted_value.as_ptr(), RRF_RT_ANY, null_mut(), null_mut(), &mut size) != ERROR_SUCCESS;
                    if missing {
                        let one: u32 = 1;
                        RegSetValueExW(key, promoted_value.as_ptr(), 0, REG_DWORD, (&one as *const u32).cast(), 4);
                    }
                }
            }
            RegCloseKey(key);
        }
        RegCloseKey(root);
    }
    found
}

fn show_menu() {
    unsafe {
        let menu = CreatePopupMenu();
        let st = APP.state.get();
        let toggle_text = wide(if st == 1 { "Turn HDR off" } else { "Turn HDR on" });
        let auto_text = wide("Automatic for Netflix");
        let close_text = wide("Close HDR button");
        let enabled = if st >= 0 && !APP.busy.get() { MF_STRING } else { MF_STRING | MF_GRAYED };
        AppendMenuW(menu, enabled, CMD_TOGGLE as usize, toggle_text.as_ptr());
        AppendMenuW(menu, MF_STRING | if APP.auto.get() { MF_CHECKED } else { 0 }, CMD_AUTO as usize, auto_text.as_ptr());
        AppendMenuW(menu, MF_SEPARATOR, 0, null());
        AppendMenuW(menu, MF_STRING, CMD_CLOSE as usize, close_text.as_ptr());
        let mut pt = POINT::default();
        GetCursorPos(&mut pt);
        let main = APP.main.get();
        SetForegroundWindow(main); // so the menu closes when you click elsewhere
        let cmd = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_NONOTIFY, pt.x, pt.y, 0, main, null());
        PostMessageW(main, WM_NULL, 0, 0);
        DestroyMenu(menu);
        match cmd {
            CMD_TOGGLE => toggle(),
            CMD_AUTO => toggle_auto(),
            CMD_CLOSE => quit(),
            _ => {}
        }
    }
}

fn quit() {
    unsafe {
        KillTimer(APP.main.get(), TIMER_REFRESH);
        KillTimer(APP.main.get(), TIMER_PROMOTE);
        notify(NIM_DELETE, None);
        APP.icon_added.set(false);
        DestroyWindow(APP.popup.get());
        DestroyWindow(APP.main.get());
        PostQuitMessage(0);
    }
}

unsafe extern "system" fn main_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_TRAY => match lparam as u32 {
            WM_LBUTTONUP => show_popup(),
            WM_RBUTTONUP => show_menu(),
            _ => {}
        },
        WM_TIMER if wparam == TIMER_REFRESH => refresh_state(false),
        WM_TIMER if wparam == TIMER_PROMOTE => {
            let done = promote_tray_icon() || {
                APP.promote_attempts.set(APP.promote_attempts.get() + 1);
                APP.promote_attempts.get() >= 12
            };
            if done {
                unsafe { KillTimer(hwnd, TIMER_PROMOTE) };
            }
        }
        WM_SWITCHED => {
            APP.busy.set(false);
            if wparam == 0 {
                let msg = if lparam != 0 { COULDNT_TURN_ON } else { COULDNT_TURN_OFF };
                APP.message.set(Some(msg));
                if !popup_visible() {
                    notify(NIM_MODIFY, Some(("HDR", msg)));
                }
            }
            refresh_state(true);
        }
        WM_CLEANED => {
            APP.busy.set(false);
            refresh_state(true);
        }
        m if m != 0 && m == APP.taskbar_created.get() => notify(NIM_ADD, None), // Explorer restarted
        _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
    0
}

unsafe extern "system" fn popup_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_PAINT => unsafe { paint(hwnd) },
        WM_ERASEBKGND => return 1, // everything is painted in WM_PAINT
        WM_ACTIVATE => {
            if wparam & 0xFFFF == WA_INACTIVE && popup_visible() {
                hide_popup();
            }
        }
        WM_LBUTTONUP => {
            // The top row switches HDR, the bottom row switches "Automatic for Netflix".
            let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            if y < s(art::divider(&panel_state())) {
                toggle();
            } else {
                toggle_auto();
            }
        }
        WM_KEYDOWN => match wparam {
            VK_ESCAPE => hide_popup(),
            VK_SPACE | VK_RETURN => toggle(),
            _ => {}
        },
        _ => return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
    0
}

/// Paints the panel through an off-screen bitmap, so it never flickers.
unsafe fn paint(hwnd: HWND) {
    unsafe {
        let mut ps: PAINTSTRUCT = zeroed();
        let hdc = BeginPaint(hwnd, &mut ps);
        let mut rc = RECT::default();
        GetClientRect(hwnd, &mut rc);
        let (w, h) = (rc.right, rc.bottom);
        let mem = CreateCompatibleDC(hdc);
        let bmp = CreateCompatibleBitmap(hdc, w, h);
        let old = SelectObject(mem, bmp);
        let mut g = null_mut();
        gdip::GdipCreateFromHDC(mem, &mut g);
        let g = gdip::Graphics(g);
        art::paint_panel(g.0, w, h, &panel_state());
        drop(g);
        BitBlt(hdc, 0, 0, w, h, mem, 0, 0, SRCCOPY);
        SelectObject(mem, old);
        DeleteObject(bmp);
        DeleteDC(mem);
        EndPaint(hwnd, &ps);
    }
}

/// Saves the icons and the panel in each theme and state as PNG files.
fn preview(dir: &std::path::Path) {
    let size = unsafe { GetSystemMetrics(SM_CXSMICON) };
    art::save_png(&art::icon_sheet(size), &dir.join("preview-icons.png"));
    // (name, HDR state, turned on for Netflix, Automatic for Netflix, error message)
    let samples = [
        ("on", 1, true, true, None),
        ("on-manual", 1, false, false, None),
        ("off", 0, false, false, None),
        ("unavailable", -1, false, false, None),
        ("error", 0, false, true, Some(COULDNT_TURN_ON)),
    ];
    for dark in [true, false] {
        for (sample, st, for_netflix, auto, message) in samples {
            let panel = Panel {
                state: st,
                busy: false,
                message,
                dark,
                auto,
                for_netflix,
                scale: APP.scale.get(),
            };
            let (w, h) = (s(PANEL_WIDTH), s(art::panel_height(&panel)));
            unsafe {
                let screen = GetDC(null_mut());
                let mem = CreateCompatibleDC(screen);
                let bmp = CreateCompatibleBitmap(screen, w, h);
                let old = SelectObject(mem, bmp);
                let mut g = null_mut();
                gdip::GdipCreateFromHDC(mem, &mut g);
                let g = gdip::Graphics(g);
                art::paint_panel(g.0, w, h, &panel);
                drop(g);
                SelectObject(mem, old);
                let mut image = null_mut();
                gdip::GdipCreateBitmapFromHBITMAP(bmp, null_mut(), &mut image);
                let image = gdip::Image(image);
                let name = format!("preview-panel-{}-{sample}.png", if dark { "dark" } else { "light" });
                art::save_png(&image, &dir.join(name));
                drop(image);
                DeleteObject(bmp);
                DeleteDC(mem);
                ReleaseDC(null_mut(), screen);
            }
        }
    }
}
