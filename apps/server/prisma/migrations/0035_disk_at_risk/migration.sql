-- Drives marked at risk in Administración: Duplicados proposes deleting their copies.
ALTER TABLE "Disk" ADD COLUMN "atRisk" BOOLEAN NOT NULL DEFAULT false;
