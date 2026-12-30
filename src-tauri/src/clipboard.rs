//! Pictures on the Windows clipboard, transparency included.
//!
//! `owner` must be a real window. Opened with none, the clipboard is not locked against
//! another program that also opens it with none (clipboard managers do, at every change),
//! which then takes it over halfway: all of 60 copies failed beside such a reader.

use clipboard_win::{
    formats::{CF_DIB, CF_DIBV5},
    raw, Clipboard,
};
use image::{codecs::bmp::BmpDecoder, DynamicImage, ImageFormat, RgbaImage};
use std::{io::Cursor, thread::sleep, time::Duration};

const V5_HEADER: usize = 124;
const BI_BITFIELDS: u32 = 3;
const LCS_SRGB: u32 = 0x7352_4742;
/// Red, green, blue: where each lies in a pixel stored as B, G, R, A.
const MASKS: [u32; 3] = [0x00FF_0000, 0x0000_FF00, 0x0000_00FF];
const ALPHA_MASK: u32 = 0xFF00_0000;

/// Someone else holds it for a moment after every change, so a refusal or two is routine.
fn open(owner: isize) -> Option<Clipboard> {
    for _ in 0..20 {
        if let Ok(opened) = Clipboard::new_for(owner as _) {
            return Some(opened);
        }
        sleep(Duration::from_millis(15));
    }
    None
}

/// Everything is made ready before the clipboard is opened: it is locked for every
/// other program until this is done.
pub fn write_png(owner: isize, png: &[u8]) -> bool {
    let Ok(image) = image::load_from_memory_with_format(png, ImageFormat::Png) else {
        return false;
    };
    let dib = v5_dib(&image.to_rgba8());
    let Some(png_format) = raw::register_format("PNG") else {
        return false;
    };
    let Some(_opened) = open(owner) else {
        return false;
    };
    raw::empty().is_ok()
        && raw::set_without_clear(png_format.get(), png).is_ok()
        && raw::set_without_clear(CF_DIBV5, &dib).is_ok()
}

pub use raw::seq_num as number;

pub fn read(owner: isize) -> Option<DynamicImage> {
    let png_format = raw::register_format("PNG").map_or(0, |format| format.get());
    let found: Vec<(u32, Vec<u8>)> = {
        let _opened = open(owner)?;
        // They are listed as they were put there, and what Windows converts by itself
        // comes last, so the first bitmap is the real one. A PNG is best of all.
        let mut formats: Vec<u32> = raw::EnumFormats::new()
            .filter(|format| [png_format, CF_DIBV5, CF_DIB].contains(format))
            .collect();
        formats.sort_by_key(|format| *format != png_format);
        formats
            .into_iter()
            .take(2)
            .filter_map(|format| {
                let mut data = Vec::new();
                raw::get_vec(format, &mut data).ok()?;
                Some((format, data))
            })
            .collect()
    };
    found.into_iter().find_map(|(format, data)| {
        if format == png_format {
            image::load_from_memory_with_format(&data, ImageFormat::Png).ok()
        } else {
            decode_dib(data)
        }
    })
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn decode_dib(dib: Vec<u8>) -> Option<DynamicImage> {
    if let Some(image) = decode_masked_dib(&dib) {
        return Some(DynamicImage::ImageRgba8(image));
    }
    DynamicImage::from_decoder(BmpDecoder::new_without_file_header(Cursor::new(dib)).ok()?).ok()
}

/// A V4/V5 bitmap with its color masks inside the header, the form transparent images are
/// copied in. The `image` crate looks for the masks after the header, reads every pixel
/// three places off and gives up.
fn decode_masked_dib(dib: &[u8]) -> Option<RgbaImage> {
    let header = u32_at(dib, 0)? as usize;
    let bits = u32_at(dib, 12)? >> 16;
    if header < 108 || bits != 32 || u32_at(dib, 16)? != BI_BITFIELDS {
        return None;
    }
    let masks_at = |at: usize| (0..3).all(|i| u32_at(dib, at + i * 4) == Some(MASKS[i]));
    if !masks_at(40) {
        return None;
    }
    let width = u32_at(dib, 4)?;
    let rows = u32_at(dib, 8)? as i32; // negative: stored from the top down
    let height = rows.unsigned_abs();
    let row_bytes = (width as usize).checked_mul(4)?;
    if row_bytes == 0 || height == 0 {
        return None;
    }
    // Some programs repeat the masks after the header all the same.
    let start = header + if masks_at(header) { 12 } else { 0 };
    let pixels = dib.get(start..start.checked_add(row_bytes.checked_mul(height as usize)?)?)?;

    // Many programs leave the fourth byte at 0 and mean an opaque picture.
    let see_through = u32_at(dib, 52)? == ALPHA_MASK && pixels.chunks_exact(4).any(|p| p[3] != 0);
    let mut rgba = Vec::with_capacity(pixels.len());
    let mut add = |row: &[u8]| {
        for p in row.chunks_exact(4) {
            rgba.extend_from_slice(&[p[2], p[1], p[0], if see_through { p[3] } else { 255 }]);
        }
    };
    if rows < 0 {
        pixels.chunks_exact(row_bytes).for_each(&mut add);
    } else {
        pixels.chunks_exact(row_bytes).rev().for_each(&mut add);
    }
    RgbaImage::from_raw(width, height, rgba)
}

/// Rows from the bottom up: Word and WordPad cannot paste the other way round.
fn v5_dib(image: &RgbaImage) -> Vec<u8> {
    let (width, height) = image.dimensions();
    let mut dib = vec![0u8; V5_HEADER];
    let mut put = |at: usize, value: u32| dib[at..at + 4].copy_from_slice(&value.to_le_bytes());
    put(0, V5_HEADER as u32);
    put(4, width);
    put(8, height);
    put(12, 1 | (32 << 16)); // one plane, 32 bits
    put(16, BI_BITFIELDS);
    put(20, width * height * 4);
    for (i, mask) in MASKS.into_iter().chain([ALPHA_MASK]).enumerate() {
        put(40 + i * 4, mask);
    }
    put(56, LCS_SRGB);
    put(108, 4); // LCS_GM_IMAGES
    dib.reserve(image.len());
    for row in image.chunks_exact(width as usize * 4).rev() {
        for p in row.chunks_exact(4) {
            dib.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    dib
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Half-transparent red and nothing at all, over green and blue.
    fn sample() -> RgbaImage {
        let pixels = vec![255, 0, 0, 128, 0, 0, 0, 0, 0, 255, 0, 255, 0, 0, 255, 255];
        RgbaImage::from_raw(2, 2, pixels).unwrap()
    }

    #[test]
    fn a_transparent_bitmap_keeps_its_transparency() {
        assert_eq!(decode_dib(v5_dib(&sample())).unwrap().to_rgba8(), sample());
    }

    #[test]
    fn repeated_masks_and_top_down_rows_are_understood() {
        let mut dib = v5_dib(&sample());
        for (i, mask) in MASKS.into_iter().enumerate() {
            dib.splice(V5_HEADER + i * 4..V5_HEADER + i * 4, mask.to_le_bytes());
        }
        assert_eq!(decode_dib(dib).unwrap().to_rgba8(), sample());

        let mut dib = v5_dib(&sample());
        dib[8..12].copy_from_slice(&(-2i32).to_le_bytes());
        let flipped = image::imageops::flip_vertical(&sample());
        assert_eq!(decode_dib(dib).unwrap().to_rgba8(), flipped);
    }

    #[test]
    fn an_unused_fourth_byte_means_opaque() {
        let mut dib = v5_dib(&sample());
        dib[V5_HEADER..].chunks_exact_mut(4).for_each(|p| p[3] = 0);
        assert!(decode_dib(dib).unwrap().to_rgba8().pixels().all(|p| p[3] == 255));
    }

    #[test]
    fn a_cut_off_bitmap_is_no_image() {
        let mut dib = v5_dib(&sample());
        dib.truncate(V5_HEADER + 10);
        assert!(decode_dib(dib).is_none());
    }

    /// On a window station of its own, which has its own clipboard: the user's is not
    /// touched. A reader that opens it at every change stands in for a clipboard manager.
    #[test]
    fn every_copy_lands_beside_a_clipboard_manager() {
        use std::{ptr::{null, null_mut}, sync::atomic::{AtomicBool, Ordering}};
        use windows_sys::{w, Win32::System::StationsAndDesktops as station, Win32::UI::WindowsAndMessaging as ui};

        let owner = unsafe {
            let own = station::CreateWindowStationW(null(), 0, 0x000F_037F, null());
            assert!(!own.is_null() && station::SetProcessWindowStation(own) != 0);
            let desktop = station::CreateDesktopW(w!("clipboard-test"), null(), null_mut(), 0, 0x1000_0000, null());
            assert!(!desktop.is_null() && station::SetThreadDesktop(desktop) != 0);
            ui::CreateWindowExW(0, w!("STATIC"), null(), 0, 0, 0, 0, 0, null_mut(), null_mut(), null_mut(), null())
        };
        assert!(!owner.is_null());

        let picture = RgbaImage::from_fn(640, 480, |x, y| image::Rgba([x as u8, y as u8, 9, (x + y) as u8]));
        let mut png = Vec::new();
        picture.write_to(&mut Cursor::new(&mut png), ImageFormat::Png).unwrap();

        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let mut seen = None;
                while !done.load(Ordering::Relaxed) {
                    let now = raw::seq_num();
                    if now != seen {
                        seen = now;
                        if let Ok(_opened) = Clipboard::new() {
                            let _ = raw::get_vec(CF_DIBV5, &mut Vec::new());
                        }
                    }
                    sleep(Duration::from_millis(1));
                }
            });
            let landed = (0..30).filter(|_| {
                sleep(Duration::from_millis(10));
                write_png(owner as isize, &png)
            });
            let landed = landed.count();
            done.store(true, Ordering::Relaxed);
            assert_eq!(landed, 30);
        });
        // Reading it, also in a form Windows has to make first, is not a change.
        let copied = number();
        assert!(copied.is_some());
        assert_eq!(read(owner as isize).unwrap().to_rgba8(), picture);
        {
            let _opened = open(owner as isize).unwrap();
            raw::get_vec(CF_DIB, &mut Vec::new()).unwrap();
        }
        assert_eq!(number(), copied);

        // Without the PNG, as a browser may leave it.
        {
            let _opened = open(owner as isize).unwrap();
            raw::set(CF_DIBV5, &v5_dib(&picture)).unwrap();
        }
        assert_ne!(number(), copied);
        assert_eq!(read(owner as isize).unwrap().to_rgba8(), picture);
    }
}
