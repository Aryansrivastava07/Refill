CREATE TABLE "SavedResume" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "content" BYTEA NOT NULL
);

-- Older uploads retained only extracted text. Preserve it as a text download.
INSERT INTO "SavedResume" ("userId", "name", "content")
SELECT "userId", 'resume.txt', convert_to("rawResumeText", 'UTF8')
FROM "CandidateProfile" WHERE "rawResumeText" <> '';
