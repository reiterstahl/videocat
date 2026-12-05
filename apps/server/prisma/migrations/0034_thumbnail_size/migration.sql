-- Configurable frame width: a per-disk override and, per frame, the setting it was made with plus
-- its measured size. Only additions, so the previous image keeps working against this schema.
ALTER TABLE "Disk" ADD COLUMN "thumbnailWidth" INTEGER;

ALTER TABLE "Thumbnail" ADD COLUMN "targetWidth" INTEGER NOT NULL DEFAULT 640;
ALTER TABLE "Thumbnail" ADD COLUMN "width" INTEGER;
ALTER TABLE "Thumbnail" ADD COLUMN "height" INTEGER;
ALTER TABLE "Thumbnail" ADD COLUMN "sizeBytes" INTEGER;

