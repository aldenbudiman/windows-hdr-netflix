//! The few Windows registry calls both programs need, plus small helpers.
#![allow(non_snake_case)]

use core::ffi::c_void;
use core::ptr::{null, null_mut};

pub type HKEY = *mut c_void;

/// HKEY_CURRENT_USER, as Windows defines it: (HKEY)(LONG)0x80000001, sign-extended.
pub const HKEY_CURRENT_USER: HKEY = 0x8000_0001u32 as i32 as isize as HKEY;

pub const RRF_RT_REG_SZ: u32 = 0x0000_0002;
pub const RRF_RT_REG_DWORD: u32 = 0x0000_0010;
pub const RRF_RT_ANY: u32 = 0x0000_ffff;
pub const REG_DWORD: u32 = 4;
pub const KEY_QUERY_VALUE: u32 = 0x0001;
pub const KEY_SET_VALUE: u32 = 0x0002;
pub const KEY_ENUMERATE_SUB_KEYS: u32 = 0x0008;
pub const KEY_READ: u32 = 0x0002_0019;
pub const ERROR_SUCCESS: i32 = 0;
pub const ERROR_NO_MORE_ITEMS: i32 = 259;

#[link(name = "advapi32", kind = "raw-dylib")]
unsafe extern "system" {
    pub fn RegGetValueW(key: HKEY, sub_key: *const u16, value: *const u16, flags: u32, ty: *mut u32, data: *mut c_void, len: *mut u32) -> i32;
    pub fn RegCreateKeyExW(key: HKEY, sub_key: *const u16, reserved: u32, class: *const u16, options: u32, sam: u32, security: *const c_void, result: *mut HKEY, disposition: *mut u32) -> i32;
    pub fn RegSetValueExW(key: HKEY, value: *const u16, reserved: u32, ty: u32, data: *const u8, len: u32) -> i32;
    pub fn RegOpenKeyExW(key: HKEY, sub_key: *const u16, options: u32, sam: u32, result: *mut HKEY) -> i32;
    pub fn RegEnumKeyExW(key: HKEY, index: u32, name: *mut u16, name_len: *mut u32, reserved: *mut u32, class: *mut u16, class_len: *mut u32, last_write: *mut c_void) -> i32;
    pub fn RegCloseKey(key: HKEY) -> i32;
}

/// A null-terminated UTF-16 copy of `s`, for passing to Windows.
pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(core::iter::once(0)).collect()
}

/// Reads a DWORD value under HKEY_CURRENT_USER. None if it is missing or not a DWORD.
pub fn read_dword(sub_key: &str, name: &str) -> Option<u32> {
    let (k, n) = (wide(sub_key), wide(name));
    let mut value: u32 = 0;
    let mut len: u32 = 4;
    let r = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, k.as_ptr(), n.as_ptr(), RRF_RT_REG_DWORD, null_mut(), (&mut value as *mut u32).cast(), &mut len)
    };
    (r == ERROR_SUCCESS).then_some(value)
}

/// Writes a DWORD value under HKEY_CURRENT_USER, creating the key if needed.
pub fn write_dword(sub_key: &str, name: &str, value: u32) -> bool {
    let (k, n) = (wide(sub_key), wide(name));
    let mut key: HKEY = null_mut();
    unsafe {
        if RegCreateKeyExW(HKEY_CURRENT_USER, k.as_ptr(), 0, null(), 0, KEY_SET_VALUE, null(), &mut key, null_mut()) != ERROR_SUCCESS {
            return false;
        }
        let r = RegSetValueExW(key, n.as_ptr(), 0, REG_DWORD, (&value as *const u32).cast(), 4);
        RegCloseKey(key);
        r == ERROR_SUCCESS
    }
}
