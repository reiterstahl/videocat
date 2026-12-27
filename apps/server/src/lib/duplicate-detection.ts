import { packVisualFingerprint, packedFingerprintBandKeys, packedFingerprintSimilarity, tagsFromFilename, type PackedFingerprint } from "@videocat/shared";

export type DuplicateCandidate = {
  id: string;
  filename: string;
  sizeBytes: bigint | number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  visualFingerprint: string | null;
};

export type DuplicateMatch = {
  leftId: string;
  rightId: string;
  confidence: number;
  matchType: "same_size" | "visual";
  visualSimilarity: number | null;
  durationDeltaSeconds: number | null;
  reasons: string[];
};

export type DetectedDuplicateGroup = {
  key: string;
  fileIds: string[];
  count: number;
  confidence: number;
  matchType: "same_size" | "visual" | "mixed";
  reasons: string[];
  recoverableBytes: number;
};

// A candidate as a JSON array, for reading a whole catalogue as one text (see duplicate-worker.ts).
export type CandidateRow = [string, string, number, number | null, number | null, number | null, string | null];

export function candidatesFromRows(rows: CandidateRow[]): DuplicateCandidate[] {
  return rows.map(([id, filename, sizeBytes, durationSeconds, width, height, visualFingerprint]) => ({ id, filename, sizeBytes, durationSeconds, width, height, visualFingerprint }));
}

const maximumVisualBandOccupancy = 64;
const maximumVisualCandidatesPerFile = 192;
const maximumStoredMatches = 100_000;

function visualFingerprintIsInformative(value: string | null | undefined): boolean {
  if (!value) return false;
  const hashes = value
    .slice(value.indexOf(":") + 1)
    .split(";")
    .map((frame) => frame.split("=")[1])
    .filter((hash): hash is string => /^[0-9a-f]{16}$/i.test(hash ?? ""));
  if (hashes.length < 8) return false;
  const informative = hashes.filter((hash) => hash !== "0000000000000000" && hash !== "ffffffffffffffff");
  return informative.length >= 8 && new Set(hashes).size >= 3;
}

function durationTolerance(left: number, right: number): number {
  return Math.max(2.5, Math.max(left, right) * 0.015);
}

function durationScore(left: number | null, right: number | null): { compatible: boolean; score: number; delta: number | null } {
  if (left == null || right == null || left <= 0 || right <= 0) {
    return { compatible: false, score: 0, delta: null };
  }
  const delta = Math.abs(left - right);
  const tolerance = durationTolerance(left, right);
  return { compatible: delta <= tolerance, score: Math.max(0, 1 - (delta / tolerance)), delta };
}

function aspectScore(left: DuplicateCandidate, right: DuplicateCandidate): { compatible: boolean; score: number } {
  if (!left.width || !left.height || !right.width || !right.height) return { compatible: true, score: 0.5 };
  const leftRatio = left.width / left.height;
  const rightRatio = right.width / right.height;
  const difference = Math.abs(leftRatio - rightRatio) / Math.max(leftRatio, rightRatio);
  return { compatible: difference <= 0.06, score: Math.max(0, 1 - (difference / 0.06)) };
}

// A candidate with what every comparison needs read once: a large catalogue compares the same
// video with dozens of others.
type PreparedCandidate = {
  candidate: DuplicateCandidate;
  size: number;
  fingerprint: PackedFingerprint | null;
  tags: ReadonlySet<string> | null;
};

function prepare(candidate: DuplicateCandidate): PreparedCandidate {
  return { candidate, size: Number(candidate.sizeBytes), fingerprint: packVisualFingerprint(candidate.visualFingerprint), tags: null };
}

function filenameScore(left: PreparedCandidate, right: PreparedCandidate): number {
  const leftTags = left.tags ??= new Set(tagsFromFilename(left.candidate.filename));
  const rightTags = right.tags ??= new Set(tagsFromFilename(right.candidate.filename));
  if (leftTags.size === 0 || rightTags.size === 0) return 0;
  let intersection = 0;
  for (const tag of leftTags) if (rightTags.has(tag)) intersection += 1;
  return intersection / (leftTags.size + rightTags.size - intersection);
}

export function compareDuplicateCandidates(left: DuplicateCandidate, right: DuplicateCandidate): DuplicateMatch | null {
  return comparePrepared(prepare(left), prepare(right));
}

function comparePrepared(leftSide: PreparedCandidate, rightSide: PreparedCandidate): DuplicateMatch | null {
  const left = leftSide.candidate;
  const right = rightSide.candidate;
  if (left.id === right.id) return null;
  const sameSize = leftSide.size === rightSide.size;
  const visual = packedFingerprintSimilarity(leftSide.fingerprint, rightSide.fingerprint);
  if (sameSize ? visual != null && visual < 0.6 : visual == null || visual < 0.82) return null;
  const duration = durationScore(left.durationSeconds, right.durationSeconds);
  const aspect = aspectScore(left, right);

  if (sameSize) {
    const confidence = visual == null
      ? (duration.compatible ? 91 : 86)
      : Math.max(90, Math.round((visual * 72) + (duration.score * 18) + (aspect.score * 5) + (filenameScore(leftSide, rightSide) * 5)));
    return {
      leftId: left.id,
      rightId: right.id,
      confidence: Math.min(100, confidence),
      matchType: "same_size",
      visualSimilarity: visual,
      durationDeltaSeconds: duration.delta,
      reasons: ["Mismo tamaño", ...(visual != null ? ["Contenido visual coincidente"] : []), ...(duration.compatible ? ["Duración coincidente"] : [])]
    };
  }

  if (visual == null || !duration.compatible || !aspect.compatible) return null;
  const confidence = Math.round((visual * 70) + (duration.score * 20) + (aspect.score * 5) + (filenameScore(leftSide, rightSide) * 5));
  if (confidence < 82) return null;
  return {
    leftId: left.id,
    rightId: right.id,
    confidence: Math.min(99, confidence),
    matchType: "visual",
    visualSimilarity: visual,
    durationDeltaSeconds: duration.delta,
    reasons: ["Contenido visual coincidente", "Duración coincidente", "Resolución o compresión diferente"]
  };
}

// A group still needs a decision while two or more of its copies are not marked for deletion,
// which is the same rule the assisted duplicate mode uses to pick its next comparison.
export function countPendingDuplicateGroups(groups: Array<{ fileIds: string[] }>, markedForDeletion: ReadonlySet<string>): number {
  return groups.filter((group) => group.fileIds.filter((id) => !markedForDeletion.has(id)).length > 1).length;
}

export function findDuplicateGroups(candidates: DuplicateCandidate[]): DetectedDuplicateGroup[] {
  const files = candidates.map(prepare);
  // Positions in the list instead of ids: the groups are joined through plain integer arrays.
  const parent = Int32Array.from(files, (_file, index) => index);
  const matches: Array<{ left: number; match: DuplicateMatch }> = [];

  function find(index: number): number {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  }

  function compare(left: number, right: number): void {
    if (matches.length >= maximumStoredMatches) return;
    const match = comparePrepared(files[left], files[right]);
    if (!match) return;
    matches.push({ left, match });
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  }

  const sizeBuckets = new Map<number, number[]>();
  files.forEach((file, index) => {
    const bucket = sizeBuckets.get(file.size);
    if (bucket) bucket.push(index);
    else sizeBuckets.set(file.size, [index]);
  });
  for (const bucket of sizeBuckets.values()) {
    if (bucket.length < 2) continue;
    if (bucket.length > maximumVisualBandOccupancy) {
      for (let index = 1; index < bucket.length; index += 1) compare(bucket[0], bucket[index]);
      continue;
    }
    for (let leftIndex = 0; leftIndex < bucket.length - 1; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < bucket.length; rightIndex += 1) {
        compare(bucket[leftIndex], bucket[rightIndex]);
      }
    }
  }

  // By duration, each video only meets the ones of about the same length that share a band.
  const visual = files.flatMap((file, index) =>
    file.candidate.durationSeconds != null && visualFingerprintIsInformative(file.candidate.visualFingerprint) ? [index] : []
  ).sort((left, right) => files[left].candidate.durationSeconds! - files[right].candidate.durationSeconds!);
  const durations = visual.map((index) => files[index].candidate.durationSeconds!);
  // Positions in "visual", oldest first; those before activeStart are too short to match.
  const activeByBand = new Map<number, number[]>();
  const bandsOf: number[][] = [];
  const lastSeenBy = new Int32Array(visual.length).fill(-1);
  let activeStart = 0;

  for (let position = 0; position < visual.length; position += 1) {
    const current = visual[position];
    const maximumDelta = Math.max(2.5, durations[position] * 0.016);
    while (activeStart < position && durations[activeStart] < durations[position] - maximumDelta) {
      // Forgotten as they fall behind: memory follows the videos of a similar length, not them all.
      for (const key of bandsOf[activeStart]) {
        const bucket = activeByBand.get(key);
        if (bucket?.[0] !== activeStart) continue;
        if (bucket.length === 1) activeByBand.delete(key);
        else bucket.shift();
      }
      bandsOf[activeStart] = [];
      activeStart += 1;
    }

    const bands = packedFingerprintBandKeys(files[current].fingerprint);
    bandsOf.push(bands);
    const potential: number[] = [];
    search: for (const key of bands) {
      for (const other of activeByBand.get(key) ?? []) {
        if (lastSeenBy[other] === position) continue;
        lastSeenBy[other] = position;
        potential.push(other);
        if (potential.length >= maximumVisualCandidatesPerFile) break search;
      }
    }
    for (const other of potential) {
      if (files[visual[other]].size !== files[current].size) compare(visual[other], current);
    }
    for (const key of bands) {
      const bucket = activeByBand.get(key);
      if (!bucket) {
        activeByBand.set(key, [position]);
        continue;
      }
      if (bucket.length >= maximumVisualBandOccupancy) bucket.shift();
      bucket.push(position);
    }
  }

  const members = new Map<number, number[]>();
  files.forEach((_file, index) => {
    const root = find(index);
    const group = members.get(root);
    if (group) group.push(index);
    else members.set(root, [index]);
  });
  const matchesByRoot = new Map<number, DuplicateMatch[]>();
  for (const { left, match } of matches) {
    const root = find(left);
    const group = matchesByRoot.get(root);
    if (group) group.push(match);
    else matchesByRoot.set(root, [match]);
  }

  return [...members.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([root, group]) => {
      const groupMatches = matchesByRoot.get(root) ?? [];
      const matchTypes = new Set(groupMatches.map((match) => match.matchType));
      const fileIds = group.map((index) => files[index].candidate.id);
      let totalBytes = 0;
      let largestBytes = 0;
      for (const index of group) {
        totalBytes += files[index].size;
        largestBytes = Math.max(largestBytes, files[index].size);
      }
      return {
        key: [...fileIds].sort().join(":"),
        fileIds,
        count: fileIds.length,
        confidence: Math.round(groupMatches.reduce((sum, match) => sum + match.confidence, 0) / Math.max(1, groupMatches.length)),
        matchType: matchTypes.size > 1 ? "mixed" : (matchTypes.values().next().value ?? "same_size"),
        reasons: [...new Set(groupMatches.flatMap((match) => match.reasons))],
        recoverableBytes: totalBytes - largestBytes
      } satisfies DetectedDuplicateGroup;
    })
    .sort((left, right) => right.confidence - left.confidence || right.recoverableBytes - left.recoverableBytes);
}
