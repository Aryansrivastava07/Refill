"""Preview by default. Run with --apply to prune public catalogue rows only."""
import argparse
import os
from collections import Counter

import psycopg

from worker.catalogue import exclusion


def prune(conn, apply=False, verbose=False):
    stats = Counter()
    last = ""
    while True:
        with conn.transaction():
            rows = conn.execute("""
                SELECT id, role, "minYearsExp", "experienceLevel", "experienceText",
                       eligibility, "rawSourceText", summary, "updatedAt"
                FROM "JobLead"
                WHERE "ownerId" IS NULL AND id > %s
                  AND NOT ("discoveryExcluded" AND "linkStatus" = 'EXPIRED')
                ORDER BY id LIMIT 250
            """, (last,)).fetchall()
            if not rows:
                break
            last = rows[-1][0]
            rejected = []
            for job_id, role, minimum, level, experience, eligibility, raw, summary, version in rows:
                reason = exclusion(role, minimum, level, experience, eligibility, raw, summary)
                stats[reason or "eligible"] += 1
                if verbose:
                    print(reason or "keep", role[:120])
                if reason:
                    rejected.append((job_id, version))
            if not apply or not rejected:
                continue
            # Protect concurrent saves and recheck versions before making changes.
            conn.execute("SET LOCAL lock_timeout = '3s'")
            conn.execute('LOCK TABLE "QueueItem", "HiringOpening", "ReferralRequest", "IngestionTask" IN SHARE MODE')
            ids, versions = zip(*rejected)
            args = (list(ids), list(versions))
            stats["deleted"] += conn.execute("""
                DELETE FROM "JobLead" j
                USING unnest(%s::text[], %s::timestamp[]) AS old(id, version)
                WHERE j.id = old.id AND j."updatedAt" = old.version
                  AND j."ownerId" IS NULL AND j."scopeKey" = 'global'
                  AND NOT EXISTS (SELECT FROM "QueueItem" WHERE "jobLeadId" = j.id)
                  AND NOT EXISTS (SELECT FROM "HiringOpening" WHERE "jobId" = j.id)
                  AND NOT EXISTS (SELECT FROM "ReferralRequest" WHERE "jobLeadId" = j.id)
                  AND NOT EXISTS (SELECT FROM "IngestionTask" WHERE "resultLeadId" = j.id)
            """, args).rowcount
            stats["protected_hidden"] += conn.execute("""
                UPDATE "JobLead" j SET "discoveryExcluded" = true,
                    "linkStatus" = 'EXPIRED', "updatedAt" = now() AT TIME ZONE 'UTC'
                FROM unnest(%s::text[], %s::timestamp[]) AS old(id, version)
                WHERE j.id = old.id AND j."updatedAt" = old.version AND j."ownerId" IS NULL
            """, args).rowcount

    cursor = ("", "")
    while True:
        with conn.transaction():
            rows = conn.execute("""
                SELECT channel, url, "lastSeenAt", payload->>'title', payload->>'min_years_exp',
                       payload->>'experience_level', payload->>'eligibility', payload->>'description'
                FROM "DiscoveryObservation" WHERE (channel, url) > (%s, %s)
                ORDER BY channel, url LIMIT 250
            """, cursor).fetchall()
            if not rows:
                break
            cursor = rows[-1][:2]
            rejected = [(channel, url, seen) for channel, url, seen, title, minimum, level, eligibility, text in rows
                        if title and exclusion(title, float(minimum) if minimum else None, level, None, eligibility, text)]
            stats["rejected_observations"] += len(rejected)
            if apply and rejected:
                stats["deleted_observations"] += conn.execute("""
                    DELETE FROM "DiscoveryObservation" o
                    USING unnest(%s::text[], %s::text[], %s::timestamptz[]) AS old(channel, url, seen)
                    WHERE o.channel = old.channel AND o.url = old.url AND o."lastSeenAt" = old.seen
                """, tuple(map(list, zip(*rejected)))).rowcount
    return dict(stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True, connect_timeout=15) as connection:
        print("Applied" if args.apply else "Preview", prune(connection, args.apply, args.verbose))
