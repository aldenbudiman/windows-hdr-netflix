//! Reading and switching Windows HDR through the display configuration API, the same one the
//! Settings app uses.

use core::ffi::c_void;
use core::mem::size_of;
use core::ptr::null_mut;
use std::thread::sleep;
use std::time::Duration;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Luid {
    low: u32,
    high: i32,
}

/// DISPLAYCONFIG_DEVICE_INFO_HEADER
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Header {
    ty: i32,
    size: u32,
    adapter: Luid,
    id: u32,
}

/// DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO_2 (Windows 11 24H2 and later)
#[repr(C)]
#[derive(Default)]
struct GetInfo2 {
    h: Header,
    value: u32,
    color_encoding: i32,
    bits: i32,
    active_color_mode: i32,
}

/// DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO (older Windows)
#[repr(C)]
#[derive(Default)]
struct GetInfo1 {
    h: Header,
    value: u32,
    color_encoding: i32,
    bits: i32,
}

/// DISPLAYCONFIG_SET_HDR_STATE / DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE
#[repr(C)]
#[derive(Default)]
struct SetState {
    h: Header,
    value: u32,
}

#[link(name = "user32", kind = "raw-dylib")]
unsafe extern "system" {
    fn GetDisplayConfigBufferSizes(flags: u32, num_paths: *mut u32, num_modes: *mut u32) -> i32;
    fn QueryDisplayConfig(flags: u32, num_paths: *mut u32, paths: *mut u32, num_modes: *mut u32, modes: *mut u32, topology: *mut c_void) -> i32;
    fn DisplayConfigGetDeviceInfo(packet: *mut Header) -> i32;
    fn DisplayConfigSetDeviceInfo(packet: *mut Header) -> i32;
}

const QDC_ONLY_ACTIVE_PATHS: u32 = 2;
const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
const PATH_WORDS: usize = 72 / 4; // DISPLAYCONFIG_PATH_INFO is 72 bytes
const MODE_WORDS: usize = 64 / 4; // DISPLAYCONFIG_MODE_INFO is 64 bytes

struct Display {
    adapter: Luid,
    id: u32,
    v2: bool,
    supported: bool,
    on: bool,
    limited: bool,
}

fn displays() -> Vec<Display> {
    let mut list = Vec::new();
    let (paths, count) = loop {
        let (mut np, mut nm) = (0u32, 0u32);
        if unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm) } != 0 {
            return list;
        }
        // u32 buffers keep the 4-byte alignment Windows expects for these structures.
        let mut paths = vec![0u32; np as usize * PATH_WORDS];
        let mut modes = vec![0u32; nm as usize * MODE_WORDS];
        let r = unsafe { QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, paths.as_mut_ptr(), &mut nm, modes.as_mut_ptr(), null_mut()) };
        match r {
            0 => break (paths, np as usize),
            ERROR_INSUFFICIENT_BUFFER => continue, // the display setup changed meanwhile: try again
            _ => return list,
        }
    };

    for i in 0..count {
        let o = i * PATH_WORDS;
        // targetInfo starts at byte 20 of each path: adapterId (8 bytes), then id.
        let adapter = Luid { low: paths[o + 5], high: paths[o + 6] as i32 };
        let id = paths[o + 7];

        let mut g2 = GetInfo2 { h: Header { ty: 15, size: size_of::<GetInfo2>() as u32, adapter, id }, ..Default::default() };
        let display = if unsafe { DisplayConfigGetDeviceInfo((&mut g2 as *mut GetInfo2).cast()) } == 0 {
            Display {
                adapter,
                id,
                v2: true,
                limited: g2.value & (1 << 3) != 0,   // advancedColorLimitedByPolicy (e.g. on battery)
                supported: g2.value & (1 << 4) != 0, // highDynamicRangeSupported
                on: g2.value & (1 << 5) != 0,        // highDynamicRangeUserEnabled
            }
        } else {
            let mut g1 = GetInfo1 { h: Header { ty: 9, size: size_of::<GetInfo1>() as u32, adapter, id }, ..Default::default() };
            if unsafe { DisplayConfigGetDeviceInfo((&mut g1 as *mut GetInfo1).cast()) } != 0 {
                continue;
            }
            Display {
                adapter,
                id,
                v2: false,
                supported: g1.value & 1 != 0, // advancedColorSupported
                on: g1.value & 2 != 0,        // advancedColorEnabled
                limited: g1.value & (1 << 3) != 0,
            }
        };
        list.push(display);
    }
    list
}

/// -1 = no HDR-capable screen, 0 = off, 1 = on.
pub fn state() -> i32 {
    let mut any = false;
    for d in displays().iter().filter(|d| d.supported) {
        if d.on {
            return 1;
        }
        any = true;
    }
    if any { 0 } else { -1 }
}

/// Windows doesn't allow HDR right now, for example because the laptop is on battery.
pub fn limited() -> bool {
    displays().iter().any(|d| d.supported && d.limited)
}

/// Switches HDR on every HDR-capable screen. Returns true once Windows confirms the change
/// (it may refuse, e.g. on battery).
pub fn set(enable: bool) -> bool {
    let screens: Vec<Display> = displays().into_iter().filter(|d| d.supported).collect();
    if screens.is_empty() {
        return false;
    }
    for d in &screens {
        let mut s = SetState {
            h: Header { ty: if d.v2 { 16 } else { 10 }, size: size_of::<SetState>() as u32, adapter: d.adapter, id: d.id },
            value: enable as u32,
        };
        unsafe { DisplayConfigSetDeviceInfo((&mut s as *mut SetState).cast()) };
    }
    let want = enable as i32;
    for _ in 0..10 {
        sleep(Duration::from_millis(300));
        if state() == want {
            return true;
        }
    }
    false
}
