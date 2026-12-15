ALTER TABLE "User" ADD COLUMN "whatsappNumber" TEXT UNIQUE, ADD COLUMN "whatsappCode" TEXT UNIQUE, ADD COLUMN "whatsappCodeExpires" TIMESTAMP(3);
CREATE TABLE "WorkspaceMessage" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE, "prompt" TEXT NOT NULL, "reply" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"externalId" TEXT UNIQUE);
CREATE INDEX "WorkspaceMessage_userId_createdAt_idx" ON "WorkspaceMessage"("userId","createdAt");
