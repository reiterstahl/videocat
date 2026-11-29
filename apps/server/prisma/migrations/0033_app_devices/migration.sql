-- Phones with the Android app that sign in with the fingerprint, without the password.
CREATE TABLE "AppDevice" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "passwordKey" TEXT NOT NULL,
    "protectedPinKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AppDevice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppDevice_tokenHash_key" ON "AppDevice"("tokenHash");
CREATE INDEX "AppDevice_expiresAt_idx" ON "AppDevice"("expiresAt");
