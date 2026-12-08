//! Settings shared by the tray button and the Netflix helper (HKCU\Software\HDRButton),
//! and the Windows light/dark theme.

use crate::win::{read_dword, write_dword};

const KEY: &str = r"Software\HDRButton";
const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

/// "Automatic for Netflix": the add-on may switch HDR by itself. On unless turned off.
pub fn netflix_auto() -> bool {
    read_dword(KEY, "NetflixAuto").is_none_or(|v| v != 0)
}

pub fn set_netflix_auto(on: bool) {
    write_dword(KEY, "NetflixAuto", on as u32);
}

/// HDR is on because the Netflix add-on turned it on. Lets the tray button say so, and turn
/// HDR off after a restart if the PC was shut down while HDR was on for Netflix.
pub fn netflix_owned() -> bool {
    read_dword(KEY, "NetflixOwned").is_some_and(|v| v != 0)
}

pub fn set_netflix_owned(on: bool) {
    write_dword(KEY, "NetflixOwned", on as u32);
}

/// The taskbar uses the dark theme.
pub fn taskbar_dark() -> bool {
    read_dword(PERSONALIZE, "SystemUsesLightTheme") == Some(0)
}

/// Apps use the dark theme.
pub fn apps_dark() -> bool {
    read_dword(PERSONALIZE, "AppsUseLightTheme") == Some(0)
}
