CREATE TABLE "AdminOwnerLoginChallenge" (
  "userId" TEXT PRIMARY KEY REFERENCES "AdminUser"("id") ON DELETE CASCADE,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "email" TEXT NOT NULL,
  "permissionEpoch" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "failedAttempts" INTEGER NOT NULL DEFAULT 0
);
