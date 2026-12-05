// Widths a frame can be stored at (Administración → Capturas); every frame was 640 until this was
// configurable. 3840 is 2160p (4K). Shared by the server, the web, the scanner and the Companion.
export const thumbnailWidths = [480, 640, 960, 1280, 1920, 3840] as const;
export type ThumbnailWidth = (typeof thumbnailWidths)[number];
export const defaultThumbnailWidth: ThumbnailWidth = 640;

export function isThumbnailWidth(value: unknown): value is ThumbnailWidth {
  return typeof value === "number" && (thumbnailWidths as readonly number[]).includes(value);
}
