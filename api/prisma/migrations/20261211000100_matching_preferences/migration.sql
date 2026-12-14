ALTER TABLE "CandidateProfile"
  ADD COLUMN "allowStretch" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "allowAdjacentRoles" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "onsiteCities" TEXT[] NOT NULL DEFAULT '{}';

-- The old worker wrote synthetic ranges even for title-only seniority. Recover
-- numeric requirements from the original listing. For Unstop, recheck only the
-- two ranges previously manufactured by its internship and graduate rules.
WITH legacy AS (
  SELECT id, concat_ws(E'\n', role, eligibility, "rawSourceText") AS source
  FROM "JobLead"
  WHERE "sourceChannel" IS NOT NULL
    AND ("sourceChannel" <> 'unstop'
      OR ("experienceLevel" = 'FRESHER' AND "experienceText" = '0-1 yrs')
      OR ("experienceLevel" = 'INTERN' AND "experienceText" = '0-0 yrs'))
    AND "experienceText" ~ '^[0-9.]+(-[0-9.]+|\+) yrs$'
), bounds AS (
  SELECT legacy.id, requirement.parts
  FROM legacy
  LEFT JOIN LATERAL (
    SELECT regexp_match(clause,
      '\m(?:(up to|at most|maximum(?: of)?|no more than|at least|minimum(?: of)?)\s+)?([0-9]+(?:\.[0-9]+)?)(?:\s*(?:[-–—]|to)\s*([0-9]+(?:\.[0-9]+)?))?\s*\+?\s*(?:years?|yrs?)\M', 'i') AS parts
    FROM regexp_split_to_table(regexp_replace(source, '<[^>]+>', E'\n', 'g'), '[\n;!?]|\.\s+') WITH ORDINALITY AS clauses(clause, pos)
    WHERE clause !~* '\m(preferred|nice[- ]to[- ]have|bonus|ideally)\M'
      AND clause ~* '[0-9]\s*\+?\s*(years?|yrs?)\M'
      AND (clause ~* '\m(experience|exp|minimum|maximum|requires?|required|at least|up to)\M'
        OR clause ~* '[0-9]\s*(\+|[-–—]|to)\s*[0-9.]*\s*(years?|yrs?)\M')
      AND clause !~* '\m(anniversary|company history|contract duration)\M'
    ORDER BY pos LIMIT 1
  ) requirement ON true
), corrected AS (
  SELECT id,
    CASE WHEN parts[1] ~* '^(up to|at most|maximum|no more)' THEN NULL ELSE parts[2]::float8 END AS lo,
    CASE WHEN parts[1] ~* '^(up to|at most|maximum|no more)' THEN parts[2]::float8 ELSE parts[3]::float8 END AS hi
  FROM bounds
)
UPDATE "JobLead" AS job
SET "minYearsExp" = lo, "maxYearsExp" = hi,
    "experienceText" = CASE WHEN lo IS NULL AND hi IS NOT NULL THEN 'up to ' || hi || ' yrs'
                            WHEN hi IS NULL THEN lo || '+ yrs'
                            ELSE lo || '-' || hi || ' yrs' END
FROM corrected WHERE job.id = corrected.id;
