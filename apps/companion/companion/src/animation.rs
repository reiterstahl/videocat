//! The icon while the Companion works: the accent chosen in the web travels around the cat's white
//! outline, fading back to white behind it. Only the white pixels change.

use std::f64::consts::TAU;

use videocat_core::js::round;

pub const FRAMES: usize = 24;
pub const TURN_MS: u32 = 1800;
/// The comet's tail, as a share of the turn.
const TAIL: f64 = 0.38;

fn strength(distance: f64) -> f64 {
    if distance > TAIL {
        0.0
    } else {
        (1.0 - distance / TAIL).powi(2)
    }
}

/// The frames of a turn. The picture is BGRA, as Windows keeps it, and not premultiplied.
pub fn frames(picture: &[u8], width: usize, [red, green, blue]: [u8; 3]) -> Vec<Vec<u8>> {
    let pixels = || picture.as_chunks::<4>().0.iter().enumerate();
    let place = |index: usize| ((index % width) as f64, (index / width) as f64);
    let solid: Vec<(f64, f64)> = pixels()
        .filter(|(_, pixel)| pixel[3] > 24)
        .map(|(index, _)| place(index))
        .collect();
    let count = solid.len().max(1) as f64;
    let center_x = solid.iter().map(|(x, _)| x).sum::<f64>() / count;
    let center_y = solid.iter().map(|(_, y)| y).sum::<f64>() / count;
    // Each pixel of the outline: where it is in the turn, and how much accent it takes. The ones
    // that soften the edge are less white and take less.
    let outline: Vec<(usize, f64, f64)> = pixels()
        .filter_map(|(index, pixel)| {
            let light = pixel[..3].iter().map(|part| f64::from(*part)).sum::<f64>() / 3.0;
            if pixel[3] == 0 || light <= 150.0 {
                return None;
            }
            let (x, y) = place(index);
            let turn = ((y - center_y).atan2(x - center_x) / TAU + 1.0) % 1.0;
            Some((index * 4, turn, ((light - 150.0) / 90.0).min(1.0)))
        })
        .collect();
    (0..FRAMES)
        .map(|frame| {
            let head = frame as f64 / FRAMES as f64;
            let mut picture = picture.to_vec();
            for (index, turn, weight) in &outline {
                let mix = strength((head - turn + 1.0) % 1.0) * weight;
                for (part, accent) in picture[*index..].iter_mut().zip([blue, green, red]) {
                    let was = f64::from(*part);
                    *part = round(was + (f64::from(accent) - was) * mix) as u8;
                }
            }
            picture
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_comet_goes_around_the_outline_and_the_cat_stays() {
        // 9×9: a black cat of 3×3 inside a white ring, and nothing around it.
        let mut picture = vec![0u8; 9 * 9 * 4];
        for (index, pixel) in picture.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let ring = (index % 9).abs_diff(4).max((index / 9).abs_diff(4));
            if ring <= 2 {
                pixel.copy_from_slice(&[if ring == 2 { 255 } else { 0 }; 4]);
                pixel[3] = 255;
            }
        }
        let frames = frames(&picture, 9, [255, 0, 0]);
        assert_eq!(frames.len(), FRAMES);
        let changed = |frame: &Vec<u8>| {
            let pairs = frame.as_chunks::<4>().0.iter().zip(picture.as_chunks::<4>().0);
            pairs.filter(|(is, was)| is != was).count()
        };
        // Some of the 16 white pixels at a time, never all, and not the same ones later.
        assert!(frames.iter().all(|frame| (1..16).contains(&changed(frame))));
        assert_ne!(frames[0], frames[12]);
        for frame in &frames {
            let center = (4 * 9 + 4) * 4;
            assert_eq!(frame[center..center + 4], [0, 0, 0, 255]);
            assert_eq!(frame[..4], [0, 0, 0, 0]);
            // Red accent in BGRA: red stays and the others go down.
            assert!(
                frame
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .filter(|pixel| pixel[0] > 0)
                    .all(|pixel| pixel[2] == 255)
            );
        }
    }

    /// The current Companion's icon.ico has no white outline: nothing would move, nor be seen in the dark.
    #[test]
    fn the_programs_icon_has_an_outline_to_colour() {
        let icon = include_bytes!("../icon.ico");
        let number = |at: usize| u32::from_le_bytes(icon[at..at + 4].try_into().unwrap()) as usize;
        let sizes = (0..usize::from(icon[4])).map(|index| 6 + index * 16);
        for entry in sizes.filter(|entry| (16..=40).contains(&icon[*entry])) {
            let size = usize::from(icon[entry]);
            let start = number(entry + 12) + 40;
            let picture = &icon[start..start + size * size * 4];
            for frame in frames(picture, size, [0xfc, 0x61, 0x21]) {
                let pairs = frame.as_chunks::<4>().0.iter().zip(picture.as_chunks::<4>().0);
                let changed = pairs.filter(|(is, was)| is != was).count();
                assert!(changed >= size / 2, "{size}: {changed}");
            }
        }
    }
}
