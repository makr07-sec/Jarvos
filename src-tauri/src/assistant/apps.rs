// Everything in the Windows start menu, desktop programs and Store apps, read
// from the shell itself (the folder `shell:AppsFolder`): about 3 seconds for
// 200 programs, where PowerShell's Get-StartApps took up to half a minute.

use super::tools::App;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// An older list is read again in the background.
const FRESH: Duration = Duration::from_secs(10 * 60);
/// Somebody asks for a program that isn't in it: a list this new is right.
const JUST_READ: Duration = Duration::from_secs(60);

struct List {
    /// When somebody last set out to read it, and when it was read.
    asked: Instant,
    read: Instant,
    apps: Vec<App>,
}

static KNOWN: Mutex<Option<List>> = Mutex::new(None);

/// Reads the list without holding anybody up; an empty one is a failure.
fn read_again() -> Option<Vec<App>> {
    let asked = Instant::now();
    let apps = start_menu();
    if apps.is_empty() {
        return None;
    }
    *KNOWN.lock().unwrap_or_else(|broken| broken.into_inner()) = Some(List { asked, read: Instant::now(), apps: apps.clone() });
    Some(apps)
}

/// The list. An old one is good enough for now and read again in the
/// background, so nobody waits for it twice. Whoever comes while the first one
/// is being read waits for it.
pub fn known() -> Vec<App> {
    let mut known = KNOWN.lock().unwrap_or_else(|broken| broken.into_inner());
    if let Some(list) = known.as_mut().filter(|l| !l.apps.is_empty()) {
        if list.asked.elapsed() >= FRESH {
            // Noted first, so only one thread reads it.
            list.asked = Instant::now();
            std::thread::spawn(read_again);
        }
        return list.apps.clone();
    }
    let apps = start_menu();
    *known = Some(List { asked: Instant::now(), read: Instant::now(), apps: apps.clone() });
    apps
}

/// For a program that isn't in the list: it may have been installed since.
/// Takes seconds, but only when the list isn't from just now.
pub fn known_again() -> Vec<App> {
    let just_read = KNOWN.lock().unwrap_or_else(|broken| broken.into_inner()).as_ref().is_some_and(|l| l.read.elapsed() < JUST_READ);
    if just_read { known() } else { read_again().unwrap_or_else(known) }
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
