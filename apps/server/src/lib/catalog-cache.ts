import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";

// Answers worked out from the whole catalogue (duplicates, folders, facets) are kept until the
// catalogue changes. What says so is not a clock nor a notice from whoever writes, which could be
// forgotten: PostgreSQL adds up a hash of the columns each answer uses, in every row. It takes
// milliseconds, does not occupy the server and sees any change, also from the S3 scanner.

const stamps = {
  // Where each video is and how much it takes.
  folders: Prisma.sql`
    SELECT COUNT(*)::text || ':' || COALESCE(SUM(hash_record_extended(("id", "diskId", "relativePath", "sizeBytes", "folderSizeBytes"), 0)), 0)::text
      || ':' || (SELECT COALESCE(SUM(hash_record_extended(("id", "name"), 0)), 0)::text FROM "Disk") AS "stamp"
    FROM "VideoFile" WHERE "isPresent"
  `,
  // The above plus names and tags.
  facets: Prisma.sql`
    SELECT COUNT(*)::text || ':' || COALESCE(SUM(hash_record_extended(("id", "diskId", "relativePath", "filename", "extension", "curationStatus"), 0)), 0)::text
      || ':' || (SELECT COALESCE(SUM(hash_record_extended(("videoFileId", "categoryKey"), 0)), 0)::text FROM "VideoFileCategory")
      || ':' || (SELECT COALESCE(SUM(hash_record_extended(("key", "label", "color", "builtIn"), 0)), 0)::text FROM "CurationCategory") AS "stamp"
    FROM "VideoFile" WHERE "isPresent"
  `,
  // What tells one video from another. Decisions (K, D…) are not in it: marking a copy does not
  // change which videos are copies of each other.
  duplicates: Prisma.sql`
    SELECT COUNT(*)::text || ':' || COALESCE(SUM(hash_record_extended(("id", "diskId", "relativePath", "filename", "sizeBytes", "durationSeconds", "width", "height", "visualFingerprint"), 0)), 0)::text AS "stamp"
    FROM "VideoFile" WHERE "isPresent"
  `
};

export type CatalogPart = keyof typeof stamps;

async function catalogStamp(part: CatalogPart): Promise<string> {
  const [row] = await prisma.$queryRaw<Array<{ stamp: string }>>(stamps[part]);
  return row.stamp;
}

type Entry<T> = { stamp: string; weight: number; value: Promise<T> };

// The most recently used answers, up to a total weight. Requests that arrive while an answer is
// being worked out wait for that one; a failed one is not kept.
export class StampedCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly maximumWeight: number, private readonly weigh: (value: T) => number) {}

  async get(key: string, stamp: string, compute: () => Promise<T>): Promise<T> {
    const known = this.entries.get(key);
    this.entries.delete(key);
    if (known && known.stamp === stamp) {
      this.entries.set(key, known);
      return known.value;
    }
    const entry: Entry<T> = { stamp, weight: 0, value: compute() };
    this.entries.set(key, entry);
    try {
      const value = await entry.value;
      entry.weight = this.weigh(value);
      this.trim();
      return value;
    } catch (error) {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    }
  }

  private trim(): void {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.weight;
    for (const [key, entry] of this.entries) {
      if (total <= this.maximumWeight) return;
      total -= entry.weight;
      this.entries.delete(key);
    }
  }
}

// Kept as the text that goes out: no work to answer again. In characters: about 48 MB.
const answers = new StampedCache<string>(48 * 1024 * 1024, (json) => json.length);

// "key" holds everything else the answer depends on: the route, its filters, whether the protected
// folders are unlocked and which ones they are.
export async function cachedJson(part: CatalogPart, key: unknown[], compute: () => Promise<unknown>): Promise<string> {
  return answers.get(JSON.stringify(key), await catalogStamp(part), async () => JSON.stringify(await compute()));
}

export async function cachedByCatalog<T>(cache: StampedCache<T>, part: CatalogPart, key: unknown[], compute: () => Promise<T>): Promise<T> {
  return cache.get(JSON.stringify(key), await catalogStamp(part), compute);
}
