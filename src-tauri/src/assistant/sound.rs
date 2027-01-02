// Volume and music, through Windows itself: the volume of the speakers, and
// whatever player shows up in the media controls of Windows (Spotify, a video
// in the browser, ...). Nothing of it needs Claude or an account.

use super::reflex::{Music, Sound};

/// "Louder" and "quieter" move the volume this far.
#[cfg(any(windows, test))]
const STEP: i32 = 10;

/// The volume after `change`, from `now` in percent.
#[cfg(any(windows, test))]
fn target(now: u8, change: &Sound) -> Option<u8> {
    let moved = |by: i32| u8::try_from((i32::from(now) + by).clamp(0, 100)).ok();
    match change {
        Sound::To(n) => Some((*n).min(100)),
        Sound::Louder => moved(STEP),
        Sound::Quieter => moved(-STEP),
        Sound::Mute | Sound::Unmute => None,
    }
}

/// Whoever wants it quieter doesn't want to hear it again.
#[cfg(any(windows, test))]
fn switches_on(change: &Sound) -> bool {
    matches!(change, Sound::Unmute | Sound::Louder | Sound::To(1..))
}

/// The new volume in percent; `None` when the sound is off now.
#[cfg(windows)]
pub fn change(change: &Sound) -> Result<Option<u8>, String> {
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    let change = change.clone();
    own_thread(move || {
        // SAFETY: plain COM calls on objects this function owns; the null
        // pointer says "no particular program changed the volume".
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let volume: IAudioEndpointVolume = devices.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
            let percent = |level: f32| (level * 100.0).round().clamp(0.0, 100.0) as u8;
            let now = percent(volume.GetMasterVolumeLevelScalar()?);
            if change == Sound::Mute {
                volume.SetMute(true, std::ptr::null())?;
                return Ok(None);
            }
            if let Some(to) = target(now, &change) {
                volume.SetMasterVolumeLevelScalar(f32::from(to) / 100.0, std::ptr::null())?;
            }
            if switches_on(&change) {
                volume.SetMute(false, std::ptr::null())?;
            }
            if volume.GetMute()?.as_bool() {
                return Ok(None);
            }
            Ok(Some(percent(volume.GetMasterVolumeLevelScalar()?)))
        }
    })
}

/// Fails when no player is there, or it can't do that.
#[cfg(windows)]
pub fn music(what: Music) -> Result<(), String> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager as Players;
    let done = own_thread(move || {
        let player = Players::RequestAsync()?.get()?.GetCurrentSession()?;
        match what {
            Music::Play => player.TryPlayAsync()?.get(),
            Music::Pause => player.TryPauseAsync()?.get(),
            Music::Next => player.TrySkipNextAsync()?.get(),
            Music::Previous => player.TrySkipPreviousAsync()?.get(),
        }
    });
    match done {
        Ok(true) => Ok(()),
        _ => Err("No player is running that can do that.".into()),
    }
}

/// COM is set up per thread, so each of these gets its own.
#[cfg(windows)]
fn own_thread<T: Send + 'static>(work: impl FnOnce() -> windows::core::Result<T> + Send + 'static) -> Result<T, String> {
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
    std::thread::spawn(move || {
        // SAFETY: the thread is ours, and every successful start has its end.
        let started = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        let result = work().map_err(|e| e.message());
        if started {
            unsafe { CoUninitialize() };
        }
        result
    })
    .join()
    .unwrap_or_else(|_| Err("That didn't work.".into()))
}

#[cfg(not(windows))]
pub fn change(_: &Sound) -> Result<Option<u8>, String> {
    Err("Only on Windows so far.".into())
}

#[cfg(not(windows))]
pub fn music(_: Music) -> Result<(), String> {
    Err("Only on Windows so far.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_between_silent_and_full() {
        assert_eq!(target(40, &Sound::To(30)), Some(30));
        assert_eq!(target(40, &Sound::Louder), Some(50));
        assert_eq!(target(95, &Sound::Louder), Some(100));
        assert_eq!(target(4, &Sound::Quieter), Some(0));
        assert_eq!(target(40, &Sound::Mute), None);
        assert!(switches_on(&Sound::Louder) && switches_on(&Sound::To(5)) && switches_on(&Sound::Unmute));
        assert!(!switches_on(&Sound::Quieter) && !switches_on(&Sound::To(0)) && !switches_on(&Sound::Mute));
    }
}
