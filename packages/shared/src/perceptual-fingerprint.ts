export const visualFingerprintVersion = 1;
export const visualFingerprintFrameCount = 15;
export const visualFingerprintPattern = /^v1:(?:\d{2}=[0-9a-f]{16})(?:;\d{2}=[0-9a-f]{16})*$/;

export type VisualFingerprintFrame = {
  index: number;
  hash: string;
};

export function perceptualHashFromGray9x8(pixels: Uint8Array): string {
  if (pixels.length !== 72) {
    throw new Error(`Expected 72 grayscale pixels, received ${pixels.length}`);
  }

  let hash = 0n;
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      hash <<= 1n;
      if (pixels[(y * 9) + x] > pixels[(y * 9) + x + 1]) hash |= 1n;
    }
  }
  return hash.toString(16).padStart(16, "0");
}

export function encodeVisualFingerprint(frames: VisualFingerprintFrame[]): string | null {
  const normalized = [...new Map(
    frames
      .filter((frame) => Number.isInteger(frame.index) && frame.index >= 1 && frame.index <= visualFingerprintFrameCount)
      .filter((frame) => /^[0-9a-f]{16}$/i.test(frame.hash))
      .map((frame) => [frame.index, { index: frame.index, hash: frame.hash.toLowerCase() }])
  ).values()].sort((a, b) => a.index - b.index);

  if (normalized.length < 8) return null;
  return `v${visualFingerprintVersion}:${normalized
    .map((frame) => `${String(frame.index).padStart(2, "0")}=${frame.hash}`)
    .join(";")}`;
}

export function parseVisualFingerprint(value: string | null | undefined): Map<number, bigint> | null {
  if (!value || !visualFingerprintPattern.test(value)) return null;
  const frames = new Map<number, bigint>();
  for (const item of value.slice(3).split(";")) {
    const [indexText, hash] = item.split("=");
    const index = Number(indexText);
    if (!Number.isInteger(index) || index < 1 || index > visualFingerprintFrameCount || frames.has(index)) return null;
    frames.set(index, BigInt(`0x${hash}`));
  }
  return frames.size >= 8 ? frames : null;
}

export function hammingDistance64(left: bigint, right: bigint): number {
  let value = left ^ right;
  let distance = 0;
  while (value !== 0n) {
    value &= value - 1n;
    distance += 1;
  }
  return distance;
}

// A fingerprint read once, for comparing it with many others: each 64-bit hash as two halves, at
// the frame's index, so a comparison only takes integer operations.
export type PackedFingerprint = {
  frames: number;
  indexes: number[];
  high: Uint32Array;
  low: Uint32Array;
};

export function packVisualFingerprint(value: string | null | undefined): PackedFingerprint | null {
  if (!value || !visualFingerprintPattern.test(value)) return null;
  const packed: PackedFingerprint = {
    frames: 0,
    indexes: [],
    high: new Uint32Array(visualFingerprintFrameCount + 1),
    low: new Uint32Array(visualFingerprintFrameCount + 1)
  };
  // "v1:" and then "NN=" + 16 hex digits + ";" for each frame, as the pattern has checked.
  for (let at = 3; at < value.length; at += 20) {
    const index = Number(value.slice(at, at + 2));
    if (index < 1 || index > visualFingerprintFrameCount || (packed.frames & (1 << index)) !== 0) return null;
    packed.frames |= 1 << index;
    packed.indexes.push(index);
    packed.high[index] = Number.parseInt(value.slice(at + 3, at + 11), 16);
    packed.low[index] = Number.parseInt(value.slice(at + 11, at + 19), 16);
  }
  return packed.indexes.length >= 8 ? packed : null;
}

function bitCount32(value: number): number {
  let bits = value - ((value >>> 1) & 0x55555555);
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return (((bits + (bits >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function packedFingerprintSimilarity(left: PackedFingerprint | null, right: PackedFingerprint | null): number | null {
  if (!left || !right) return null;
  const shared = left.frames & right.frames;
  let compared = 0;
  let differentBits = 0;
  for (let index = 1; index <= visualFingerprintFrameCount; index += 1) {
    if ((shared & (1 << index)) === 0) continue;
    compared += 1;
    differentBits += bitCount32(left.high[index] ^ right.high[index]) + bitCount32(left.low[index] ^ right.low[index]);
  }
  if (compared < 8) return null;
  return 1 - (differentBits / (compared * 64));
}

// Every quarter of every frame's hash as one number: two fingerprints that share one may match.
export function packedFingerprintBandKeys(packed: PackedFingerprint | null): number[] {
  if (!packed) return [];
  return packed.indexes.flatMap((index) => {
    const base = index * 4 * 65_536;
    const high = packed.high[index];
    const low = packed.low[index];
    return [base + (high >>> 16), base + 65_536 + (high & 0xffff), base + 131_072 + (low >>> 16), base + 196_608 + (low & 0xffff)];
  });
}

export function visualFingerprintSimilarity(left: string | null | undefined, right: string | null | undefined): number | null {
  return packedFingerprintSimilarity(packVisualFingerprint(left), packVisualFingerprint(right));
}

export function visualFingerprintBandKeys(value: string | null | undefined): string[] {
  const frames = parseVisualFingerprint(value);
  if (!frames) return [];
  const keys: string[] = [];
  for (const [index, hash] of frames) {
    const hex = hash.toString(16).padStart(16, "0");
    for (let band = 0; band < 4; band += 1) {
      keys.push(`${String(index).padStart(2, "0")}:${band}:${hex.slice(band * 4, (band + 1) * 4)}`);
    }
  }
  return keys;
}
