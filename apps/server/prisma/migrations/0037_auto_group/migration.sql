-- "Agrupar automáticamente" per starred folder, and a mark on the transfer it fills. Both off by
-- default, so the previous image keeps working against this schema.
ALTER TABLE "TransferDestination" ADD COLUMN "autoGroup" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TransferJob" ADD COLUMN "autoGroup" BOOLEAN NOT NULL DEFAULT false;
