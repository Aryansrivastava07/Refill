from __future__ import annotations

import json
import os
import secrets
import string
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from worker.models import CanonicalJob


def _generate_cuid() -> str:
    alphabet = string.ascii_lowercase + string.digits
    return "w" + "".join(secrets.choice(alphabet) for _ in range(24))


def _vector_literal(vec: list[float] | None) -> str | None:
    if not vec:
        return None
    return "[" + ",".join(f"{float(n):.7f}" for n in vec) + "]"


class WorkerDB:
    def __init__(self, dsn: str | None = None):
        self.dsn = (dsn or os.environ.get("DATABASE_URL") or "").strip()
        self._pool = None

    def _ensure_pool(self):
        if self._pool is not None:
            return self._pool
        if not self.dsn:
            raise RuntimeError("DATABASE_URL is required for WorkerDB operations.")
        from pgvector.psycopg import register_vector
        from psycopg_pool import ConnectionPool

        def _configure(conn):
            register_vector(conn)

        self._pool = ConnectionPool(
            conninfo=self.dsn,
            min_size=1,
            max_size=5,
            timeout=15.0,
            configure=_configure,
            kwargs={"autocommit": False, "connect_timeout": 10},
        )
        return self._pool

    @contextmanager
    def connection(self) -> Iterator[Any]:
        try:
            pool = self._ensure_pool()
            with pool.connection() as conn:
                yield conn
        except Exception as exc:
            msg = str(exc)
            if "does not exist" in msg and ("IngestionTask" in msg or "CrawlWatermark" in msg or "dedupHash" in msg):
                raise RuntimeError(
                    "Database schema is missing worker/pgvector migration. Run: "
                    "$env:DATABASE_URL=$env:DATABASE_URL_UNPOOLED; npx prisma migrate deploy --schema api/prisma/schema.prisma"
                ) from exc
            raise

    def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
            self._pool = None

    def get_watermark(self, channel: str) -> int:
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT "lastCursor" FROM "CrawlWatermark" WHERE channel = %s',
                    (channel,),
                )
                row = cur.fetchone()
                return int(row[0]) if row else 0

    def set_watermark(self, channel: str, last_cursor: int) -> None:
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO "CrawlWatermark" ("channel", "lastCursor", "updatedAt")
                    VALUES (%s, %s, NOW())
                    ON CONFLICT ("channel")
                    DO UPDATE SET
                      "lastCursor" = GREATEST("CrawlWatermark"."lastCursor", EXCLUDED."lastCursor"),
                      "updatedAt" = NOW()
                    """,
                    (channel, int(last_cursor)),
                )
            conn.commit()

    def record_observations(self, observations, watermarks: dict[str, int]) -> None:
        with self.connection() as conn, conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO "DiscoveryObservation" (channel, url, "applyUrl", payload, decision)
                   VALUES (%s, %s, %s, %s::jsonb, %s)
                   ON CONFLICT (channel, url) DO UPDATE SET
                     "lastSeenAt" = now(), payload = EXCLUDED.payload,
                     "applyUrl" = EXCLUDED."applyUrl", decision = EXCLUDED.decision""",
                observations,
            )
            for channel, cursor in watermarks.items():
                cur.execute(
                    """INSERT INTO "CrawlWatermark" (channel, "lastCursor", "updatedAt")
                       VALUES (%s, %s, now()) ON CONFLICT (channel) DO UPDATE SET
                       "lastCursor" = GREATEST("CrawlWatermark"."lastCursor", EXCLUDED."lastCursor"),
                       "updatedAt" = now()""",
                    (channel, cursor),
                )

    def reconcile_snapshots(self, snapshots: dict[str, list[str]]) -> None:
        with self.connection() as conn, conn.cursor() as cur:
            for channel, urls in snapshots.items():
                cur.execute(
                    """UPDATE "JobLead" SET "missingSince" = NULL
                       WHERE "ownerId" IS NULL AND "sourceChannel" = %s AND "applyUrl" = ANY(%s)
                         AND "missingSince" IS NOT NULL""", (channel, urls))
                cur.execute(
                    """UPDATE "JobLead" SET "missingSince" = COALESCE("missingSince", now()),
                         "linkStatus" = CASE WHEN "missingSince" < now() - interval '6 hours'
                            THEN 'EXPIRED'::"LinkStatus" ELSE "linkStatus" END
                       WHERE "ownerId" IS NULL AND "sourceChannel" = %s
                         AND "linkStatus" = 'OPEN' AND NOT ("applyUrl" = ANY(%s))
                         AND "lastSeenAt" < now() - interval '1 hour'""", (channel, urls))

    def trace_url(self, url: str) -> dict:
        with self.connection() as conn, conn.cursor() as cur:
            cur.execute(
                """SELECT channel, decision, "lastSeenAt" FROM "DiscoveryObservation"
                   WHERE url = %s OR "applyUrl" = %s ORDER BY "lastSeenAt" DESC""",
                (url, url),
            )
            observations = [dict(zip(("source", "decision", "last_seen"), row)) for row in cur.fetchall()]
            cur.execute(
                """SELECT id, role, company, "linkStatus", "discoveryExcluded", deadline
                   FROM "JobLead" WHERE "ownerId" IS NULL AND ("sourceUrl" = %s OR "applyUrl" = %s)""",
                (url, url),
            )
            records = [dict(zip(("id", "role", "company", "status", "excluded", "deadline"), row))
                       for row in cur.fetchall()]
            return {"url": url, "observations": observations, "catalogue": records}

    def find_already_embedded(self, jobs: list[CanonicalJob]) -> tuple[set[str], set[str]]:
        hashes = list({j.dedup_hash for j in jobs if j.dedup_hash})
        urls = list({j.apply_url for j in jobs if j.apply_url})
        if not hashes and not urls:
            return set(), set()
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT "dedupHash", "applyUrl"
                    FROM "JobLead"
                    WHERE "scopeKey" = 'global'
                      AND "embedding" IS NOT NULL
                      AND ("dedupHash" = ANY(%s) OR ("applyUrl" <> '' AND "applyUrl" = ANY(%s)))
                    """,
                    (hashes or [""], urls or [""]),
                )
                rows = cur.fetchall()
        return ({r[0] for r in rows if r[0]}, {r[1] for r in rows if r[1]})

    def upsert_canonical_jobs(self, jobs: list[CanonicalJob]) -> dict[str, int]:
        if not jobs:
            return {"processed": 0, "inserted": 0, "updated": 0}

        now = datetime.now(timezone.utc)
        hashes = list({j.dedup_hash for j in jobs if j.dedup_hash})
        urls = list({j.apply_url for j in jobs if j.apply_url})
        update_rows: list[tuple[Any, ...]] = []
        insert_rows: list[tuple[Any, ...]] = []

        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT id, "dedupHash", "applyUrl", "secondarySources", "sourceChannel"
                    FROM "JobLead"
                    WHERE "scopeKey" = 'global'
                      AND ("dedupHash" = ANY(%s) OR ("applyUrl" <> '' AND "applyUrl" = ANY(%s)))
                    """,
                    (hashes or [""], urls or [""]),
                )
                existing_rows = cur.fetchall()
                by_hash: dict[str, tuple[Any, ...]] = {}
                by_url: dict[str, tuple[Any, ...]] = {}
                for row in existing_rows:
                    if row[1]:
                        by_hash[row[1]] = row
                    if row[2]:
                        by_url[row[2]] = row

                seen_update_ids: set[str] = set()
                seen_insert_keys: set[str] = set()
                for job in jobs:
                    existing = by_hash.get(job.dedup_hash) or (by_url.get(job.apply_url) if job.apply_url else None)
                    vec_value = _vector_literal(job.embedding)

                    if existing:
                        existing_id, _dh, prev_apply, prev_secondary, prev_channel = existing
                        if existing_id in seen_update_ids:
                            continue
                        seen_update_ids.add(existing_id)
                        merged_sources = list(
                            dict.fromkeys([*(prev_secondary or []), *job.secondary_sources, job.source_channel])
                        )
                        if prev_channel and prev_channel in merged_sources:
                            merged_sources = [s for s in merged_sources if s != prev_channel]
                        chosen_apply = _prefer_apply_url(prev_apply or "", job.apply_url, prev_channel or "", job.source_channel)
                        update_rows.append(
                            (
                                now,
                                now,
                                now,
                                merged_sources,
                                chosen_apply,
                                job.dedup_hash,
                                vec_value,
                                job.min_years_exp,
                                job.max_years_exp,
                                job.salary_min_lpa,
                                job.salary_max_lpa,
                                job.normalized_role,
                                job.posted_at,
                                job.deadline,
                                existing_id,
                            )
                        )
                    else:
                        if job.dedupe_key in seen_insert_keys:
                            continue
                        seen_insert_keys.add(job.dedupe_key)
                        new_id = _generate_cuid()
                        insert_rows.append(
                            (
                                new_id,
                                job.dedupe_key,
                                job.dedup_hash,
                                job.source_type,
                                job.source_channel,
                                job.secondary_sources,
                                job.board_key,
                                job.attribution,
                                job.source_url,
                                job.apply_url,
                                job.company,
                                job.role,
                                job.normalized_role,
                                job.location,
                                job.work_mode,
                                job.experience_level,
                                job.min_years_exp,
                                job.max_years_exp,
                                job.experience_text,
                                job.salary_min_lpa,
                                job.salary_max_lpa,
                                job.compensation,
                                job.skills,
                                job.summary,
                                job.raw_source_text,
                                job.eligibility,
                                job.deadline,
                                job.recruiter_email,
                                job.is_india_eligible,
                                job.india_cities,
                                job.posted_at,
                                now,
                                now,
                                now,
                                vec_value,
                            )
                        )

                if update_rows:
                    cur.executemany(
                        """
                        UPDATE "JobLead"
                        SET "lastSeenAt" = %s,
                            "lastVerifiedAt" = %s,
                            "scrapedAt" = %s,
                            "secondarySources" = %s,
                            "applyUrl" = %s,
                            "dedupHash" = COALESCE("dedupHash", %s),
                            "embedding" = COALESCE("embedding", %s::vector),
                            "minYearsExp" = COALESCE("minYearsExp", %s),
                            "maxYearsExp" = COALESCE("maxYearsExp", %s),
                            "salaryMinLpa" = COALESCE("salaryMinLpa", %s),
                            "salaryMaxLpa" = COALESCE("salaryMaxLpa", %s),
                            "normalizedRole" = COALESCE("normalizedRole", %s),
                            "postedAt" = COALESCE("postedAt", %s),
                            "deadline" = COALESCE(%s, "deadline"),
                            "linkStatus" = 'OPEN',
                            "updatedAt" = NOW()
                        WHERE id = %s
                        """,
                        update_rows,
                    )

                if insert_rows:
                    cur.executemany(
                        """
                        INSERT INTO "JobLead" (
                          "id", "ownerId", "scopeKey", "dedupeKey", "dedupHash",
                          "sourceType", "sourceChannel", "secondarySources",
                          "boardKey", "attribution", "sourceUrl", "applyUrl",
                          "company", "role", "normalizedRole", "location",
                          "workMode", "experienceLevel", "minYearsExp", "maxYearsExp",
                          "experienceText", "salaryMinLpa", "salaryMaxLpa", "compensation",
                          "skills", "summary", "rawSourceText", "eligibility",
                          "deadline", "recruiterEmail", "isIndiaEligible", "indiaCities",
                          "postedAt", "lastSeenAt", "scrapedAt", "lastVerifiedAt",
                          "linkStatus", "embedding", "createdAt", "updatedAt"
                        ) VALUES (
                          %s, NULL, 'global', %s, %s,
                          %s::"SourceType", %s, %s,
                          %s, %s, %s, %s,
                          %s, %s, %s, %s,
                          %s::"WorkMode", %s::"ExperienceLevel", %s, %s,
                          %s, %s, %s, %s,
                          %s, %s, %s, %s,
                          %s, %s, %s, %s,
                          %s, %s, %s, %s,
                          'OPEN'::"LinkStatus", %s::vector, NOW(), NOW()
                        )
                        ON CONFLICT ("scopeKey", "dedupeKey") DO UPDATE SET
                          "lastSeenAt" = EXCLUDED."lastSeenAt",
                          "scrapedAt" = EXCLUDED."scrapedAt",
                          "dedupHash" = EXCLUDED."dedupHash",
                          "embedding" = COALESCE("JobLead"."embedding", EXCLUDED."embedding"),
                          "deadline" = COALESCE(EXCLUDED."deadline", "JobLead"."deadline"),
                          "linkStatus" = 'OPEN',
                          "updatedAt" = NOW()
                        """,
                        insert_rows,
                    )
            conn.commit()
        return {"processed": len(jobs), "inserted": len(insert_rows), "updated": len(update_rows)}

    def prune_stale_jobs(self, max_age_days: int = 30) -> int:
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE "JobLead"
                    SET "linkStatus" = 'EXPIRED', "updatedAt" = NOW()
                    WHERE "ownerId" IS NULL
                      AND "linkStatus" = 'OPEN'
                      AND COALESCE("lastSeenAt", "scrapedAt") < NOW() - (%s || ' days')::INTERVAL
                    """,
                    (str(max_age_days),),
                )
                count = cur.rowcount or 0
                # Retain application history even when a listing is shared by several users.
                cur.execute(
                    """
                    DELETE FROM "QueueItem" q USING "JobLead" j
                    WHERE q."jobLeadId" = j.id AND q.status <> 'APPLIED'
                      AND (j.deadline + INTERVAL '1 month' <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
                           OR (j.deadline IS NULL AND j."linkStatus" = 'EXPIRED'
                               AND j."updatedAt" + INTERVAL '1 month' <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
                    """
                )
                cur.execute(
                    """
                    DELETE FROM "JobLead" j
                    WHERE (j.deadline + INTERVAL '1 month' <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
                           OR (j.deadline IS NULL AND j."linkStatus" = 'EXPIRED'
                               AND j."updatedAt" + INTERVAL '1 month' <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
                      AND NOT EXISTS (SELECT 1 FROM "QueueItem" q WHERE q."jobLeadId" = j.id)
                    """
                )
            conn.commit()
        return count

    def claim_ingestion_task(self) -> dict[str, Any] | None:
        with self.connection() as conn:
            with conn.cursor() as cur:
                # A runner may stop between claiming a reel and committing its lead.
                cur.execute(
                    """
                    UPDATE "IngestionTask"
                    SET status = CASE WHEN attempts < "maxAttempts" THEN 'PENDING'::"IngestionTaskStatus"
                                      ELSE 'FAILED'::"IngestionTaskStatus" END,
                        "errorMessage" = 'Extraction worker timed out.', "updatedAt" = NOW()
                    WHERE "taskType" = 'REEL_EXTRACT' AND status = 'PROCESSING'
                      AND "updatedAt" < NOW() - INTERVAL '30 minutes'
                    """
                )
                cur.execute(
                    """
                    WITH next_task AS (
                      SELECT id
                      FROM "IngestionTask"
                      WHERE "taskType" = 'REEL_EXTRACT' AND status = 'PENDING'::"IngestionTaskStatus"
                        AND attempts < "maxAttempts"
                      ORDER BY "createdAt" ASC
                      FOR UPDATE SKIP LOCKED
                      LIMIT 1
                    )
                    UPDATE "IngestionTask" t
                    SET status = 'PROCESSING'::"IngestionTaskStatus",
                        attempts = t.attempts + 1,
                        "updatedAt" = NOW()
                    FROM next_task
                    WHERE t.id = next_task.id
                    RETURNING t.id, t."userId", t."taskType", t.payload, t.attempts, t."maxAttempts"
                    """
                )
                row = cur.fetchone()
            conn.commit()
        if not row:
            return None
        payload = row[3] if isinstance(row[3], dict) else json.loads(row[3])
        return {
            "id": row[0],
            "user_id": row[1],
            "task_type": row[2],
            "payload": payload,
            "attempts": row[4],
            "max_attempts": row[5],
        }

    def fail_ingestion_task(self, task_id: str, attempt: int, message: str) -> None:
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE "IngestionTask"
                    SET status = CASE
                          WHEN attempts < "maxAttempts" THEN 'PENDING'::"IngestionTaskStatus"
                          ELSE 'FAILED'::"IngestionTaskStatus"
                        END,
                        "errorMessage" = %s,
                        "updatedAt" = NOW()
                    WHERE id = %s AND status = 'PROCESSING' AND attempts = %s
                    """,
                    (message[:1000], task_id, attempt),
                )
            conn.commit()

    def get_user_ai_context(self, user_id: str) -> dict[str, Any]:
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT u.name, u."geminiApiKeyEnc",
                           p.skills, p."targetRoles", p."experienceLevel", p."yearsOfExperience", p."workModes", p."rawResumeText", p."parsedJson"
                    FROM "User" u
                    LEFT JOIN "CandidateProfile" p ON p."userId" = u.id
                    WHERE u.id = %s
                    """,
                    (user_id,),
                )
                row = cur.fetchone()
        if not row:
            return {}
        return {
            "user_name": row[0],
            "gemini_api_key_enc": row[1],
            "skills": row[2] or [],
            "target_roles": row[3] or [],
            "experience_level": row[4] or "UNKNOWN",
            "years_of_experience": row[5],
            "work_modes": row[6] or [],
            "raw_resume_text": row[7] or "",
            "parsed_json": row[8] or {},
        }

    def save_ingestion_result(self, task: dict[str, Any], job: CanonicalJob, match_score: int, match_reason: str, draft: dict[str, str]) -> str:
        user_id = task["user_id"]
        now = datetime.now(timezone.utc)
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT "createdAt" FROM "IngestionTask"
                       WHERE id = %s AND "userId" = %s AND status = 'PROCESSING' AND attempts = %s FOR UPDATE""",
                    (task["id"], user_id, task["attempts"]),
                )
                task_row = cur.fetchone()
                if not task_row:
                    raise RuntimeError("Extraction task is no longer assigned to this worker.")
                new_id = _generate_cuid()
                vec_value = _vector_literal(job.embedding)
                cur.execute(
                    """
                    INSERT INTO "JobLead" (
                      "id", "ownerId", "scopeKey", "dedupeKey", "dedupHash",
                      "sourceType", "sourceChannel", "secondarySources",
                      "attribution", "sourceUrl", "applyUrl",
                      "company", "role", "normalizedRole", "location",
                      "workMode", "experienceLevel", "minYearsExp", "maxYearsExp",
                      "experienceText", "salaryMinLpa", "salaryMaxLpa", "compensation",
                      "skills", "summary", "rawSourceText", "eligibility",
                      "deadline", "recruiterEmail", "isIndiaEligible", "indiaCities",
                      "postedAt", "lastSeenAt", "scrapedAt", "linkStatus", "embedding", "createdAt", "updatedAt"
                    ) VALUES (
                      %s, %s, %s, %s, %s,
                      %s::"SourceType", %s, %s,
                      %s, %s, %s,
                      %s, %s, %s, %s,
                      %s::"WorkMode", %s::"ExperienceLevel", %s, %s,
                      %s, %s, %s, %s,
                      %s, %s, %s, %s,
                      %s, %s, %s, %s,
                      %s, %s, %s, 'UNKNOWN'::"LinkStatus", %s::vector, %s, NOW()
                    )
                    ON CONFLICT ("scopeKey", "dedupeKey") DO UPDATE SET
                      "deadline" = COALESCE(EXCLUDED."deadline", "JobLead"."deadline"),
                      "company" = EXCLUDED."company",
                      "role" = EXCLUDED."role",
                      "normalizedRole" = EXCLUDED."normalizedRole",
                      "applyUrl" = COALESCE(NULLIF(EXCLUDED."applyUrl", ''), "JobLead"."applyUrl"),
                      "location" = EXCLUDED."location",
                      "workMode" = EXCLUDED."workMode",
                      "experienceLevel" = EXCLUDED."experienceLevel",
                      "minYearsExp" = COALESCE(EXCLUDED."minYearsExp", "JobLead"."minYearsExp"),
                      "maxYearsExp" = COALESCE(EXCLUDED."maxYearsExp", "JobLead"."maxYearsExp"),
                      "experienceText" = COALESCE(EXCLUDED."experienceText", "JobLead"."experienceText"),
                      "salaryMinLpa" = COALESCE(EXCLUDED."salaryMinLpa", "JobLead"."salaryMinLpa"),
                      "salaryMaxLpa" = COALESCE(EXCLUDED."salaryMaxLpa", "JobLead"."salaryMaxLpa"),
                      "postedAt" = COALESCE(EXCLUDED."postedAt", "JobLead"."postedAt"),
                      "eligibility" = COALESCE(EXCLUDED."eligibility", "JobLead"."eligibility"),
                      "compensation" = COALESCE(EXCLUDED."compensation", "JobLead"."compensation"),
                      "summary" = EXCLUDED."summary",
                      "rawSourceText" = EXCLUDED."rawSourceText",
                      "skills" = EXCLUDED."skills",
                      "embedding" = COALESCE(EXCLUDED."embedding", "JobLead"."embedding"),
                      "updatedAt" = NOW()
                    RETURNING id
                    """,
                    (
                        new_id, user_id, user_id, job.dedupe_key, job.dedup_hash,
                        job.source_type, job.source_channel, job.secondary_sources,
                        job.attribution, job.source_url, job.apply_url,
                        job.company, job.role, job.normalized_role, job.location,
                        job.work_mode, job.experience_level, job.min_years_exp, job.max_years_exp,
                        job.experience_text, job.salary_min_lpa, job.salary_max_lpa, job.compensation,
                        job.skills, job.summary, job.raw_source_text, job.eligibility,
                        job.deadline, job.recruiter_email, job.is_india_eligible, job.india_cities,
                        job.posted_at, now, now, vec_value, task_row[0],
                    ),
                )
                lead_id = cur.fetchone()[0]
                queue_id = _generate_cuid()
                cur.execute(
                    """
                    INSERT INTO "QueueItem" (
                      "id", "userId", "jobLeadId", "matchScore", "matchReason",
                      "status", "coldEmailSubject", "coldEmailBody", "referralDmBody",
                      "createdAt", "updatedAt"
                    ) VALUES (
                      %s, %s, %s, %s, %s,
                      'QUEUED'::"QueueStatus", %s, %s, %s,
                      NOW(), NOW()
                    )
                    ON CONFLICT ("userId", "jobLeadId") DO UPDATE SET
                      "matchScore" = EXCLUDED."matchScore",
                      "matchReason" = EXCLUDED."matchReason",
                      "updatedAt" = NOW()
                    """,
                    (
                        queue_id, user_id, lead_id, match_score, match_reason,
                        draft.get("subject", ""), draft.get("body", ""), draft.get("referral", ""),
                    ),
                )
                cur.execute(
                    """UPDATE "IngestionTask" SET status = 'COMPLETED', "resultLeadId" = %s,
                              "errorMessage" = NULL, "updatedAt" = NOW() WHERE id = %s""",
                    (lead_id, task["id"]),
                )
            conn.commit()
        return lead_id


def _is_direct_ats(source_channel: str, url: str) -> bool:
    if any(source_channel.startswith(p) for p in ("greenhouse:", "lever:", "ashby:", "unstop")):
        return True
    lower = url.lower()
    return any(h in lower for h in ("greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "unstop.com"))


def _prefer_apply_url(prev_url: str, new_url: str, prev_source: str, new_source: str) -> str:
    if not prev_url:
        return new_url
    if not new_url:
        return prev_url
    if _is_direct_ats(new_source, new_url) and not _is_direct_ats(prev_source, prev_url):
        return new_url
    return prev_url
