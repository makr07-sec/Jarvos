//! Microsoft Store copy.
//!
//! JarvOS ships twice on Windows: the `.exe`/`.msi` downloads, which update
//! themselves, and a Microsoft Store package (MSIX, `src-tauri/msix/`), which the
//! Store installs and updates. The same binary runs in both; it tells them apart
//! by asking Windows whether the process has a package identity. A Store copy
//! skips the own update check (`main.rs`) and keeps "start at sign-in" in the
//! package's startup task instead of the Run key (`autostart.rs`).

/// True when this process runs from a Microsoft Store (MSIX) package. The
/// downloads, macOS and Linux return false.
pub fn is_store_package() -> bool {
    static PACKAGED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *PACKAGED.get_or_init(packaged)
}

/// For the frontend: Settings → About shows "Updates come through the
/// Microsoft Store" instead of the update check.
#[tauri::command]
pub fn store_package() -> bool {
    is_store_package()
}

#[cfg(windows)]
fn packaged() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFullName(len: *mut u32, name: *mut u16) -> i32;
    }
    // A packaged process answers the size query with ERROR_INSUFFICIENT_BUFFER
    // (or ERROR_SUCCESS); APPMODEL_ERROR_NO_PACKAGE (15700) or any other code
    // counts as a plain install, which keeps the own updater on.
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
    let mut len: u32 = 0;
    // SAFETY: a zero length with a null buffer only asks for the size; the
    // call writes nothing but `len`.
    let rc = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
    rc == ERROR_INSUFFICIENT_BUFFER || rc == ERROR_SUCCESS
}

#[cfg(not(windows))]
fn packaged() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    // cargo test runs as a plain process, never from a Store package.
    #[test]
    fn a_plain_process_is_not_a_store_package() {
        assert!(!is_store_package());
        assert!(!store_package());
    }
}
