// One picture of the monitor the mouse is on, as a base64 PNG for Claude.
// Taken only through the assistant's `look_at_screen`, kept in memory, never
// written to disk.

use crate::lang::tr;

/// Claude sees no more detail above this, and a smaller picture is faster.
const MAX_SIDE: u32 = 1_568;

struct Pixels {
    width: u32,
    height: u32,
    rgb: Vec<u8>,
}

pub fn picture() -> Result<String, String> {
    use base64::Engine;
    let png = encode(&shrink(capture()?))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(png))
}

/// Averages blocks of pixels, so small text stays readable.
fn shrink(p: Pixels) -> Pixels {
    let longest = p.width.max(p.height);
    if longest <= MAX_SIDE {
        return p;
    }
    let scale = f64::from(longest) / f64::from(MAX_SIDE);
    let size = |side: u32| ((f64::from(side) / scale) as u32).max(1);
    let (width, height) = (size(p.width), size(p.height));
    let span = |i: u32, side: u32| {
        let from = (f64::from(i) * scale) as u32;
        let to = ((f64::from(i + 1) * scale).ceil() as u32).min(side);
        from.min(side - 1)..to.max(from + 1).min(side)
    };
    let mut rgb = Vec::with_capacity((width * height * 3) as usize);
    for y in 0..height {
        for x in 0..width {
            let (mut sum, mut count) = ([0u32; 3], 0u32);
            for sy in span(y, p.height) {
                for sx in span(x, p.width) {
                    let at = ((sy * p.width + sx) * 3) as usize;
                    for (total, value) in sum.iter_mut().zip(&p.rgb[at..at + 3]) {
                        *total += u32::from(*value);
                    }
                    count += 1;
                }
            }
            rgb.extend(sum.map(|s| (s / count.max(1)) as u8));
        }
    }
    Pixels { width, height, rgb }
}

fn encode(p: &Pixels) -> Result<Vec<u8>, String> {
    let failed = |_| tr("The picture of the screen couldn't be made.", "Das Bild vom Bildschirm liess sich nicht machen.").to_string();
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, p.width, p.height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(failed)?;
    writer.write_image_data(&p.rgb).map_err(failed)?;
    writer.finish().map_err(failed)?;
    Ok(out)
}

#[cfg(windows)]
fn capture() -> Result<Pixels, String> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, GetMonitorInfoW, MonitorFromPoint,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, MONITORINFO, MONITOR_DEFAULTTONEAREST, SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let failed = || tr("The picture of the screen couldn't be made.", "Das Bild vom Bildschirm liess sich nicht machen.").to_string();
    // SAFETY: plain GDI calls; every handle made here is released below, and
    // the buffer is as large as the header says.
    unsafe {
        let mut mouse = POINT::default();
        let _ = GetCursorPos(&mut mouse);
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST), &mut info).as_bool() {
            return Err(failed());
        }
        let area = info.rcMonitor;
        let (width, height) = (area.right - area.left, area.bottom - area.top);
        if width <= 0 || height <= 0 {
            return Err(failed());
        }
        let screen = GetDC(None);
        let copy = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let before = SelectObject(copy, bitmap.into());
        let copied = BitBlt(copy, 0, 0, width, height, Some(screen), area.left, area.top, SRCCOPY).is_ok();
        SelectObject(copy, before);
        let mut header = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top row first
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bgra = vec![0u8; width as usize * height as usize * 4];
        let rows = GetDIBits(copy, bitmap, 0, height as u32, Some(bgra.as_mut_ptr().cast()), &mut header, DIB_RGB_COLORS);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(copy);
        ReleaseDC(None, screen);
        if !copied || rows != height {
            return Err(failed());
        }
        let rgb = bgra.as_chunks::<4>().0.iter().flat_map(|p| [p[2], p[1], p[0]]).collect();
        Ok(Pixels { width: width as u32, height: height as u32, rgb })
    }
}

#[cfg(not(windows))]
fn capture() -> Result<Pixels, String> {
    Err(tr("Looking at the screen only works on Windows.", "Auf den Bildschirm schauen geht nur unter Windows.").into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_large_picture_shrinks_and_keeps_its_colours() {
        let (width, height) = (3_840, 2_160);
        let rgb = (0..width * height).flat_map(|i| if i % width < width / 2 { [200u8, 0, 0] } else { [0, 0, 100] }).collect();
        let small = shrink(Pixels { width, height, rgb });
        assert_eq!((small.width, small.height), (1_568, 882));
        assert_eq!(small.rgb.len(), 1_568 * 882 * 3);
        assert_eq!(small.rgb[..3], [200, 0, 0]);
        assert_eq!(small.rgb[small.rgb.len() - 3..], [0, 0, 100]);
        let png = encode(&small).unwrap();
        assert_eq!(png[1..4], *b"PNG");
    }

    #[test]
    fn a_small_picture_stays_as_it_is() {
        let p = shrink(Pixels { width: 2, height: 1, rgb: vec![1, 2, 3, 4, 5, 6] });
        assert_eq!((p.width, p.height, p.rgb), (2, 1, vec![1, 2, 3, 4, 5, 6]));
    }
}
