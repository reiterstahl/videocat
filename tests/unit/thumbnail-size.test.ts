import assert from "node:assert/strict";
import test from "node:test";
import { isThumbnailWidth, thumbnailWidths } from "../../packages/shared/src/thumbnail-widths.ts";
import { thumbnailScaleFilter } from "../../packages/shared/src/media.ts";
import { jpegDimensions } from "../../apps/server/src/lib/jpeg-dimensions.ts";
import { disksFollowingGeneral, estimateWidthChange, type ThumbnailDiskUsage } from "../../apps/web/src/lib/thumbnail-estimate.ts";
import { translateText } from "../../apps/web/src/i18n.ts";

test("the widths are fixed, 2160p included, and the filter never enlarges", () => {
  assert.deepEqual([...thumbnailWidths], [480, 640, 960, 1280, 1920, 3840]);
  assert.ok(isThumbnailWidth(3840));
  assert.ok(!isThumbnailWidth(1000));
  assert.ok(!isThumbnailWidth("640"));
  assert.equal(thumbnailScaleFilter(1280), "scale='min(1280,iw)':-2");
  // Anything else falls back to 640: nothing odd reaches ffmpeg.
  assert.equal(thumbnailScaleFilter(12345), "scale='min(640,iw)':-2");
});

test("a JPEG's size is read from its frame header, past the other segments", () => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0)];
  const sof = [0xff, 0xc2, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  assert.deepEqual(jpegDimensions(Uint8Array.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9])), { width: 1280, height: 720 });
  // A DHT (0xC4) is not a frame header.
  const dht = [0xff, 0xc4, 0x00, 0x04, 0, 0];
  assert.deepEqual(jpegDimensions(Uint8Array.from([0xff, 0xd8, ...dht, ...sof])), { width: 1280, height: 720 });
  assert.equal(jpegDimensions(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null, "not a JPEG");
  assert.equal(jpegDimensions(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0, 0, 0, 0, 0])), null, "image data before any frame header");
  assert.equal(jpegDimensions(Uint8Array.from([0xff, 0xd8, ...app0.slice(0, 6)])), null, "cut short");
});

function disk(id: string, width: number, bytes: number, override: number | null = null, extra: Partial<ThumbnailDiskUsage> = {}): ThumbnailDiskUsage {
  return {
    id, name: id, kind: "drive", override, width, frames: 150, measuredFrames: 150, bytes, videos: 10, videosAtWidth: 10,
    estimates: { "480": bytes * 0.5625, "640": bytes, "960": bytes * 2.25, "1280": bytes * 4, "1920": bytes * 9, "3840": bytes * 9 },
    ...extra
  };
}

test("a new width warns according to the free space and only counts the disks it touches", () => {
  const disks = [disk("a", 640, 1000), disk("b", 640, 3000), disk("c", 1280, 2000, 1280)];
  assert.deepEqual(disksFollowingGeneral(disks).map((item) => item.id), ["a", "b"]);

  const bigger = estimateWidthChange(disksFollowingGeneral(disks), 1280, 1_000_000);
  assert.deepEqual(bigger, { level: "fits", currentBytes: 4000, nextBytes: 16000, deltaBytes: 12000, videosToRedo: 20, partial: false });
  assert.equal(estimateWidthChange(disksFollowingGeneral(disks), 1280, 20_000).level, "large");
  assert.equal(estimateWidthChange(disksFollowingGeneral(disks), 1280, 13_000).level, "exceeds");
  assert.equal(estimateWidthChange(disksFollowingGeneral(disks), 480, 10).level, "saves");
  assert.equal(estimateWidthChange(disksFollowingGeneral(disks), 1280, null).level, "unknown");
  // A disk already at the new width is not touched.
  assert.equal(estimateWidthChange([disks[2]], 1280, 10).level, "same");
  // Nothing measured yet: no figure to give.
  assert.equal(estimateWidthChange([disk("d", 640, 0, null, { measuredFrames: 0 })], 1280, 10).level, "unknown");
  assert.equal(estimateWidthChange([disk("e", 640, 1000, null, { measuredFrames: 75 })], 1280, 1_000_000).partial, true);
  // Made again at about the same size (videos narrower than both widths).
  assert.equal(estimateWidthChange([disk("g", 640, 1000, null, { estimates: { "1920": 1005 } })], 1920, 10).level, "even");
  // Every frame missing on the server: measured, but nothing to go by.
  assert.equal(estimateWidthChange([disk("f", 640, 0, null, { estimates: {} })], 480, 10).level, "unknown");
});

test("the Capturas texts read in English", () => {
  assert.equal(translateText("Ocupan 3.2 GB en el servidor · 120 GB libres", "en"), "They take 3.2 GB on the server · 120 GB free");
  assert.equal(translateText("1 240 de 5 000 videos en 1280 px · 1.4 GB", "en"), "1 240 of 5 000 videos at 1280 px · 1.4 GB");
  assert.equal(translateText("Ocuparía unos 9.6 GB más: más de la mitad del espacio libre", "en"), "It would take about 9.6 GB more: over half of the free space");
  assert.equal(
    translateText("Harían falta unos 40 GB más. De 3.2 GB a unos 43.2 GB, con 30 GB libres en el servidor. Libera espacio o elige un tamaño menor. Se rehacen las capturas de 5 000 videos al conectar cada disco: es como volver a leer cada video, en un disco grande lleva horas. Estimación con parte de las capturas medidas.", "en"),
    "About 40 GB more would be needed. From 3.2 GB to about 43.2 GB, with 30 GB free on the server. Free some space or choose a smaller size. The frames of 5 000 videos are remade when each drive is connected: it is like reading each video again, hours on a big drive. Estimate with part of the frames measured."
  );
  assert.equal(
    translateText("De 3.2 GB a unos 800 MB. Se rehacen las capturas de 12 videos al conectar cada disco: es como volver a leer cada video, en un disco grande lleva horas.", "en"),
    "From 3.2 GB to about 800 MB. The frames of 12 videos are remade when each drive is connected: it is like reading each video again, hours on a big drive."
  );
  assert.equal(translateText("Tamaño general", "en"), "General size");
});
