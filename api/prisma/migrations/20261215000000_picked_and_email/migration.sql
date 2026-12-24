ALTER TYPE "QueueStatus" ADD VALUE 'PICKED';
ALTER TABLE "QueueItem" ADD COLUMN "emailDispatch" TEXT;
