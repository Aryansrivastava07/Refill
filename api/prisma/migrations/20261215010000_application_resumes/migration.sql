CREATE TABLE "ApplicationResume" (
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "slot" INTEGER NOT NULL CHECK ("slot" BETWEEN 1 AND 5),
  "name" TEXT NOT NULL,
  "content" BYTEA NOT NULL,
  PRIMARY KEY ("userId", "slot")
);
ALTER TABLE "QueueItem" ADD COLUMN "outcome" TEXT;
