BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '90s';

-- Prevent concurrent saves from racing the cascading foreign keys.
LOCK TABLE "QueueItem", "HiringOpening", "ReferralRequest", "IngestionTask" IN SHARE MODE;

DELETE FROM "JobLead" j
WHERE j."ownerId" IS NULL AND j."scopeKey" = 'global'
  AND greatest(j."lastSeenAt", j."scrapedAt") < now() - interval '30 days'
  AND (j.deadline IS NULL OR j.deadline < now())
  AND NOT EXISTS (SELECT FROM "QueueItem" WHERE "jobLeadId" = j.id)
  AND NOT EXISTS (SELECT FROM "HiringOpening" WHERE "jobId" = j.id)
  AND NOT EXISTS (SELECT FROM "ReferralRequest" WHERE "jobLeadId" = j.id)
  AND NOT EXISTS (SELECT FROM "IngestionTask" WHERE "resultLeadId" = j.id);

-- Keep user history intact while hiding stale public listings from discovery.
UPDATE "JobLead" j SET "linkStatus" = 'EXPIRED', "updatedAt" = now()
WHERE j."ownerId" IS NULL AND j."scopeKey" = 'global'
  AND j."linkStatus" = 'OPEN'
  AND greatest(j."lastSeenAt", j."scrapedAt") < now() - interval '30 days'
  AND (j.deadline IS NULL OR j.deadline < now())
  AND NOT EXISTS (SELECT FROM "HiringOpening" WHERE "jobId" = j.id);
COMMIT;

DELETE FROM "DiscoveryObservation" WHERE "lastSeenAt" < now() - interval '30 days';
