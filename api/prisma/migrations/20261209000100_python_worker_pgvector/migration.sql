CREATE EXTENSION IF NOT EXISTS vector;

ALTER TYPE "ExperienceLevel" ADD VALUE IF NOT EXISTS 'STAFF';

CREATE TYPE "IngestionTaskStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

ALTER TABLE "CandidateProfile"
  ADD COLUMN IF NOT EXISTS "embedding" vector(768);

ALTER TABLE "JobLead"
  ADD COLUMN IF NOT EXISTS "dedupHash" TEXT,
  ADD COLUMN IF NOT EXISTS "normalizedRole" TEXT,
  ADD COLUMN IF NOT EXISTS "minYearsExp" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "maxYearsExp" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "isIndiaEligible" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "indiaCities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "salaryMinLpa" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "salaryMaxLpa" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "postedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sourceChannel" TEXT,
  ADD COLUMN IF NOT EXISTS "secondarySources" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "embedding" vector(768);

CREATE INDEX IF NOT EXISTS "JobLead_scopeKey_dedupHash_idx" ON "JobLead"("scopeKey", "dedupHash");
CREATE INDEX IF NOT EXISTS "JobLead_linkStatus_isIndiaEligible_postedAt_idx" ON "JobLead"("linkStatus", "isIndiaEligible", "postedAt");
CREATE INDEX IF NOT EXISTS "JobLead_embedding_hnsw_idx" ON "JobLead" USING hnsw ("embedding" vector_cosine_ops);

CREATE TABLE IF NOT EXISTS "CrawlWatermark" (
  "channel" TEXT NOT NULL,
  "lastCursor" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CrawlWatermark_pkey" PRIMARY KEY ("channel")
);

CREATE TABLE IF NOT EXISTS "IngestionTask" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "taskType" TEXT NOT NULL DEFAULT 'REEL_EXTRACT',
  "status" "IngestionTaskStatus" NOT NULL DEFAULT 'PENDING',
  "payload" JSONB NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "resultLeadId" TEXT,
  "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "IngestionTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "IngestionTask_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "IngestionTask_status_attempts_createdAt_idx" ON "IngestionTask"("status", "attempts", "createdAt");
CREATE INDEX IF NOT EXISTS "IngestionTask_userId_createdAt_idx" ON "IngestionTask"("userId", "createdAt");
