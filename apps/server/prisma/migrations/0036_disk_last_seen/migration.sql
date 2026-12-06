-- The last time a Companion reported the drive connected (Administración: up to date / connect
-- it again). Empty until the drive is next connected; its last scan counts meanwhile.
ALTER TABLE "Disk" ADD COLUMN "lastSeenAt" TIMESTAMP(3);
