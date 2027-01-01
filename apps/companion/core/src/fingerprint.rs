//! The visual fingerprint: a 64-bit hash of up to 15 frames.

pub const VERSION: u32 = 1;
pub const MINIMUM_FRAMES: usize = 8;

/// The hash of a frame scaled to 9×8 grey pixels: one bit per pixel brighter than the next one.
pub fn hash_from_gray(pixels: &[u8]) -> Result<u64, String> {
    if pixels.len() != 72 {
        return Err(format!("Expected 72 grayscale pixels, received {}", pixels.len()));
    }
    let bits = pixels
        .as_chunks::<9>()
        .0
        .iter()
        .flat_map(|row| row.windows(2).map(|pair| pair[0] > pair[1]));
    Ok(bits.fold(0, |hash, bit| hash << 1 | u64::from(bit)))
}

/// `v1:01=<hash>;02=<hash>…`, or nothing with fewer than eight frames.
pub fn encode(frames: &[(usize, u64)]) -> Option<String> {
    if frames.len() < MINIMUM_FRAMES {
        return None;
    }
    let mut frames = frames.to_vec();
    frames.sort_unstable();
    let items: Vec<String> = frames
        .iter()
        .map(|(index, hash)| format!("{index:02}={hash:016x}"))
        .collect();
    Some(format!("v{VERSION}:{}", items.join(";")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_and_encodes() {
        let falling: Vec<u8> = (0..72).map(|at| 200 - (at % 9) as u8).collect();
        assert_eq!(hash_from_gray(&falling), Ok(u64::MAX));
        assert_eq!(hash_from_gray(&[7; 72]), Ok(0));
        assert_eq!(
            hash_from_gray(&[]),
            Err("Expected 72 grayscale pixels, received 0".into())
        );
        let mut one = [0; 72];
        one[0] = 1;
        assert_eq!(hash_from_gray(&one), Ok(1 << 63), "the first pixel is the highest bit");

        let frames: Vec<(usize, u64)> = (1..=8).rev().map(|index| (index, index as u64)).collect();
        assert!(encode(&frames).unwrap().starts_with("v1:01=0000000000000001;02="));
        assert_eq!(encode(&frames[1..]), None);
    }
}
