//! One running app per data folder, whichever shell it is. Electron (js/core/instance-lock.js) and Tauri both lock
//! `rd-instance.lock` in the store's folder before they open the store. Electron opens the file with no sharing, Tauri
//! takes LockFileEx on it, and either one makes the other's attempt fail. The OS drops both when the process dies, so a
//! crash never leaves a lock behind.

use std::fs::{File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime};

pub const LOCK_FILE: &str = "rd-instance.lock";
pub const HELD_MESSAGE: &str =
    "Phần mềm đang mở ở cửa sổ khác (bản cũ hoặc bản mới). Hãy dùng cửa sổ đó, hoặc đóng nó rồi mở lại.";
const TITLE: &str = "Kế toán Rạng Đông";

/// Windows ERROR_SHARING_VIOLATION: Electron has the lock file open with no sharing.
const SHARING_VIOLATION: i32 = 32;

pub enum Lock {
    Acquired(File),
    HeldByOther,
    Error(io::Error),
}

pub fn acquire(dir: &Path) -> Lock {
    let opened = std::fs::create_dir_all(dir).and_then(|()| {
        OpenOptions::new().read(true).write(true).create(true).truncate(false).open(dir.join(LOCK_FILE))
    });
    let file = match opened {
        Ok(file) => file,
        Err(e) if e.raw_os_error() == Some(SHARING_VIOLATION) => return Lock::HeldByOther,
        Err(e) => return Lock::Error(e),
    };
    match file.try_lock() {
        Ok(()) => Lock::Acquired(file),
        Err(TryLockError::WouldBlock) => Lock::HeldByOther,
        Err(TryLockError::Error(e)) => Lock::Error(e),
    }
}

/// Held in app state, so the lock lasts as long as the app.
struct Held {
    _file: File,
}

/// Locks the folder that holds the store, or tells the user why not and exits. A plugin because Tauri sets plugins up
/// inside `Builder::build`, before it creates the config's windows: a refused start never shows the app or runs the page.
pub fn plugin<R: Runtime>(db_path: fn(&AppHandle<R>) -> Result<PathBuf, String>) -> TauriPlugin<R> {
    tauri::plugin::Builder::new("instance-lock")
        .setup(move |app, _api| {
            let path = db_path(app)?;
            let (message, code) = match acquire(path.parent().unwrap_or(Path::new(""))) {
                Lock::Acquired(file) => {
                    app.manage(Held { _file: file });
                    return Ok(());
                }
                Lock::HeldByOther => (HELD_MESSAGE.to_string(), 0),
                Lock::Error(e) => {
                    (format!("Không khoá được thư mục dữ liệu ({e}). Đóng các cửa sổ phần mềm khác rồi mở lại."), 1)
                }
            };
            show_error(&message);
            std::process::exit(code);
        })
        .build()
}

#[cfg(windows)]
fn show_error(text: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: *mut std::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    const MB_ICONWARNING: u32 = 0x30;
    const MB_SETFOREGROUND: u32 = 0x1_0000;
    const MB_TOPMOST: u32 = 0x4_0000;
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (text, title) = (wide(text), wide(TITLE));
    // SAFETY: both strings are NUL-terminated UTF-16 that outlive the call; a null owner is allowed.
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST)
    };
}

#[cfg(not(windows))]
fn show_error(text: &str) {
    eprintln!("{text}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_acquirer_waits_until_the_first_drops() {
        let dir = tempfile::tempdir().unwrap();
        let first = acquire(dir.path());
        assert!(matches!(first, Lock::Acquired(_)));
        assert!(matches!(acquire(dir.path()), Lock::HeldByOther));
        drop(first);
        assert!(matches!(acquire(dir.path()), Lock::Acquired(_)));
    }

    #[test]
    fn creates_a_missing_data_folder() {
        let dir = tempfile::tempdir().unwrap();
        assert!(matches!(acquire(&dir.path().join("data")), Lock::Acquired(_)));
    }

    /// What Electron's lock looks like from here: the file open with no sharing.
    #[cfg(windows)]
    #[test]
    fn electron_holding_the_file_reads_as_held_by_other() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let electron = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .share_mode(0)
            .open(dir.path().join(LOCK_FILE))
            .unwrap();
        assert!(matches!(acquire(dir.path()), Lock::HeldByOther));
        drop(electron);
        assert!(matches!(acquire(dir.path()), Lock::Acquired(_)));
    }

    #[test]
    fn electron_locks_the_same_file_with_the_same_message() {
        let electron = include_str!("../../js/core/instance-lock.js");
        assert!(electron.contains(&format!("'{LOCK_FILE}'")));
        assert!(electron.contains(&format!("'{HELD_MESSAGE}'")));
    }
}
