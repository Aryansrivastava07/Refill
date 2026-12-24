CREATE TABLE "PushDevice" (
  "endpointHash" TEXT PRIMARY KEY,
  "sessionHash" TEXT NOT NULL REFERENCES "Session"("tokenHash") ON DELETE CASCADE ON UPDATE CASCADE,
  "subscriptionEnc" TEXT NOT NULL,
  "lastDigestDay" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "PushDevice_sessionHash_idx" ON "PushDevice"("sessionHash");
