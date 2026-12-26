// Everything in the Windows start menu, desktop programs and Store apps, read
// from the shell itself (the folder `shell:AppsFolder`): about 3 seconds for
// 200 programs, where PowerShell's Get-StartApps took up to half a minute.

use super::tools::App;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A program installed since shows up after this time.
const FRESH: Duration = Duration::from_secs(10 * 60);
static KNOWN: Mutex<Option<(Instant, Vec<App>)>> = Mutex::new(None);

/// The list, read again when it is old. Whoever comes while it is being read
/// waits for the same list.
pub fn known() -> Vec<App> {
    let mut known = KNOWN.lock().unwrap_or_else(|broken| broken.into_inner());
    if let Some((_, apps)) = known.as_ref().filter(|(at, apps)| at.elapsed() < FRESH && !apps.is_empty()) {
        return apps.clone();
    }
    let apps = start_menu();
    *known = Some((Instant::now(), apps.clone()));
    apps
}

#[cfg(windows)]
fn start_menu() -> Vec<App> {
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    // COM is set up per thread, so this gets its own.
    std::thread::spawn(|| {
        // SAFETY: the thread is ours, and every successful start has its end.
        let started = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok();
        let apps = read().unwrap_or_default();
        if started {
            unsafe { CoUninitialize() };
        }
        apps
    })
    .join()
    .unwrap_or_default()
}

#[cfg(windows)]
fn read() -> windows::core::Result<Vec<App>> {
    use windows::Win32::UI::Shell::{BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, SHGetKnownFolderItem, KF_FLAG_DEFAULT};
    let mut apps = vec![];
    // SAFETY: plain COM calls on objects this function owns.
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
        let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        loop {
            let mut next = [None];
            if items.Next(&mut next, None).is_err() {
                break;
            }
            let [Some(item)] = next else { break };
            apps.extend(entry(&item));
        }
    }
    Ok(apps)
}

/// The name in the start menu and the id that starts it.
#[cfg(windows)]
fn entry(item: &windows::Win32::UI::Shell::IShellItem) -> Option<App> {
    use windows::Win32::UI::Shell::{SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING};
    let text = |kind: SIGDN| {
        // SAFETY: the shell allocates the text; it is copied, then freed.
        unsafe {
            let raw = item.GetDisplayName(kind).ok()?;
            let copy = raw.to_string().ok();
            windows::Win32::System::Com::CoTaskMemFree(Some(raw.0 as *const _));
            copy
        }
    };
    Some(App { name: text(SIGDN_NORMALDISPLAY)?, id: text(SIGDN_PARENTRELATIVEPARSING)? })
}

#[cfg(not(windows))]
fn start_menu() -> Vec<App> {
    vec![]
}
