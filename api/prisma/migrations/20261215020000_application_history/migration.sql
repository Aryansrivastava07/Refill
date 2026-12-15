CREATE TABLE "ReferralRequest" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "jobLeadId" TEXT NOT NULL, "company" TEXT NOT NULL, "role" TEXT NOT NULL, "recipient" TEXT NOT NULL,
  "message" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'pending', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ReferralRequest_userId_jobLeadId_recipient_key" ON "ReferralRequest"("userId","jobLeadId","recipient");
ALTER TABLE "QueueItem" ADD COLUMN "historyHidden" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "formAnswers" JSONB;
