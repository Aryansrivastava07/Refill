-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lastDigestDay" TEXT;

-- AlterTable
ALTER TABLE "JobLead" ADD COLUMN     "boardKey" TEXT;

-- AlterTable
ALTER TABLE "CronRun" ADD COLUMN     "runningKey" TEXT;

-- CreateTable
CREATE TABLE "TelegramUpdate" (
    "id" INTEGER NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "replyText" TEXT,

    CONSTRAINT "TelegramUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_telegramLinkCode_key" ON "User"("telegramLinkCode");

-- CreateIndex
CREATE UNIQUE INDEX "User_extensionTokenHash_key" ON "User"("extensionTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "CronRun_runningKey_key" ON "CronRun"("runningKey");
