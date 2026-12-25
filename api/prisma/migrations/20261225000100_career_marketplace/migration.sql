-- CreateTable
CREATE TABLE "CareerPlan" (
    "userId" TEXT NOT NULL,
    "college" TEXT NOT NULL DEFAULT '',
    "companies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "followUpDays" INTEGER NOT NULL DEFAULT 5,
    "reminders" BOOLEAN NOT NULL DEFAULT false,
    "lastReminderDay" TEXT,

    CONSTRAINT "CareerPlan_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "ApplicationUpdate" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApplicationUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TalentCard" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT false,
    "alias" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "skills" TEXT[],
    "location" TEXT NOT NULL,
    "years" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "blocked" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TalentCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Recruiter" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "website" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Recruiter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HiringOpening" (
    "id" TEXT NOT NULL,
    "recruiterId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HiringOpening_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HiringInvitation" (
    "id" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "openingId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "contact" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HiringInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApplicationUpdate_itemId_createdAt_idx" ON "ApplicationUpdate"("itemId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TalentCard_userId_key" ON "TalentCard"("userId");

-- CreateIndex
CREATE INDEX "TalentCard_visible_updatedAt_idx" ON "TalentCard"("visible", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Recruiter_userId_key" ON "Recruiter"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "HiringOpening_jobId_key" ON "HiringOpening"("jobId");

-- CreateIndex
CREATE INDEX "HiringOpening_recruiterId_idx" ON "HiringOpening"("recruiterId");

-- CreateIndex
CREATE INDEX "HiringInvitation_openingId_idx" ON "HiringInvitation"("openingId");

-- CreateIndex
CREATE UNIQUE INDEX "HiringInvitation_cardId_openingId_key" ON "HiringInvitation"("cardId", "openingId");

-- AddForeignKey
ALTER TABLE "CareerPlan" ADD CONSTRAINT "CareerPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationUpdate" ADD CONSTRAINT "ApplicationUpdate_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "QueueItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TalentCard" ADD CONSTRAINT "TalentCard_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recruiter" ADD CONSTRAINT "Recruiter_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HiringOpening" ADD CONSTRAINT "HiringOpening_recruiterId_fkey" FOREIGN KEY ("recruiterId") REFERENCES "Recruiter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HiringOpening" ADD CONSTRAINT "HiringOpening_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "JobLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HiringInvitation" ADD CONSTRAINT "HiringInvitation_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "TalentCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HiringInvitation" ADD CONSTRAINT "HiringInvitation_openingId_fkey" FOREIGN KEY ("openingId") REFERENCES "HiringOpening"("id") ON DELETE CASCADE ON UPDATE CASCADE;

