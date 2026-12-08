//! Shared parts of HDR Button: switching Windows HDR on and off, and the settings that the
//! tray button and the Netflix helper share. Talks to Windows directly, without other crates.

pub mod hdr;
pub mod settings;
pub mod win;
