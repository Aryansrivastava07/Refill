from __future__ import annotations

import logging
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from worker.crawlers.ats_crawler import crawl_ats_companies
from worker.crawlers.jobspy_crawler import crawl_jobspy
from worker.crawlers.search_index import discover_index
from worker.crawlers.company_sites import crawl_company_sitemaps
from worker.crawlers.telegram_crawler import crawl_telegram_channels
from worker.crawlers.unstop_crawler import crawl_unstop
from worker.catalogue import rejected_post
from worker.db import WorkerDB
from worker.models import CanonicalJob, EnrichedJobMetadata, RawJobPost
from worker.pipeline.dedup import (
    city_bucket,
    compute_dedup_hash,
    compute_dedupe_key,
    deduplicate_canonical_jobs,
)
from worker.pipeline.deterministic_parser import deterministic_parse, needs_llm_enrichment
from worker.pipeline.embedder import build_job_embedding_text, embed_canonical_jobs
from worker.pipeline.llm_enricher import enrich_with_llm

logger = logging.getLogger(__name__)


def _to_canonical(raw: RawJobPost, meta: EnrichedJobMetadata) -> CanonicalJob | None:
    if not meta.is_valid_job_post or rejected_post(raw, meta):
        return None
    if not meta.is_india_eligible:
        return None

    company = (meta.company or raw.company or "Employer").strip()[:120]
    role = raw.title.strip()[:140]
    norm_role = (meta.normalized_role or role).strip()[:140]
    apply_url = (meta.clean_apply_url or raw.apply_url or "").strip()
    source_url = (raw.source_url or apply_url or "").strip() or None
    if not (apply_url or raw.recruiter_email or source_url):
        return None

    bucket = city_bucket(meta.india_cities, raw.location, meta.work_mode)
    dedup_hash = compute_dedup_hash(company, norm_role, bucket)
    if raw.source_type in {"GREENHOUSE", "LEVER", "ASHBY"} and apply_url:
        dedup_hash = compute_dedupe_key(raw.source_channel, "", apply_url)
    dedupe_key = compute_dedupe_key(company, role, apply_url or source_url or dedup_hash)
    location = ", ".join(meta.india_cities) if meta.india_cities else (raw.location or "India")

    exp_text = None
    if meta.min_years_exp is not None and meta.max_years_exp is not None:
        exp_text = f"{meta.min_years_exp:g}-{meta.max_years_exp:g} yrs"
    elif meta.min_years_exp is not None:
        exp_text = f"{meta.min_years_exp:g}+ yrs"

    elif meta.max_years_exp is not None:
        exp_text = f"up to {meta.max_years_exp:g} yrs"

    comp = raw.compensation
    if not comp and meta.salary_min_lpa is not None:
        comp = (
            f"₹{meta.salary_min_lpa:g}-{meta.salary_max_lpa:g} LPA"
            if meta.salary_max_lpa and meta.salary_max_lpa != meta.salary_min_lpa
            else f"₹{meta.salary_min_lpa:g} LPA"
        )

    job = CanonicalJob(
        dedup_hash=dedup_hash,
        dedupe_key=dedupe_key,
        source_type=raw.source_type,
        source_channel=raw.source_channel,
        board_key=raw.board_key,
        attribution=raw.attribution,
        company=company,
        role=role,
        normalized_role=norm_role,
        location=location[:140],
        work_mode=meta.work_mode,
        experience_level=meta.experience_level or "UNKNOWN",
        min_years_exp=meta.min_years_exp,
        max_years_exp=meta.max_years_exp,
        experience_text=exp_text,
        salary_min_lpa=meta.salary_min_lpa,
        salary_max_lpa=meta.salary_max_lpa,
        compensation=comp,
        skills=meta.required_skills,
        summary=meta.concise_summary,
        raw_source_text=raw.description[:8000],
        eligibility=raw.eligibility,
        deadline=raw.deadline,
        recruiter_email=raw.recruiter_email,
        apply_url=apply_url,
        source_url=source_url,
        is_india_eligible=meta.is_india_eligible,
        india_cities=meta.india_cities,
        posted_at=raw.posted_at,
    )
    job.embedding_text = build_job_embedding_text(job)
    return job


def run_crawl(profile: str = "fresh-india", dry_run: bool = False, max_llm: int | None = None,
              source: str = "all") -> dict[str, Any]:
    env_cap = os.environ.get("MAX_LLM_ENRICH_PER_RUN")
    default_budget = max(0, int(env_cap or 0))
    if max_llm is not None:
        budget = max(0, max_llm)
    elif dry_run:
        budget = min(default_budget, 15)
        logger.info("Dry-run capping LLM enrichment to %d items (pass --max-llm to override).", budget)
    else:
        budget = default_budget
    db = None if dry_run or not os.environ.get("DATABASE_URL") else WorkerDB()

    raw_posts: list[RawJobPost] = []
    pending_watermarks: dict[str, int] = {}
    snapshots: dict[str, list[str]] = {}
    try:
        logger.info("Starting crawl profile=%s (dry_run=%s)...", profile, dry_run)
        if profile not in {"telegram", "ats", "fresh-india", "full"}:
            raise ValueError(f"Unknown crawl profile: {profile}")
        index_posts, tenants = discover_index() if source in {"all", "ats"} and profile in {"fresh-india", "full"} else ([], set())
        if profile in {"telegram", "full"} and source in {"all", "telegram"}:
            raw_posts.extend(
                crawl_telegram_channels(
                    get_watermark=db.get_watermark if db else None,
                    set_watermark=pending_watermarks.__setitem__,
                    dry_run=dry_run,
                )
            )
        if profile == "full" and source in {"all", "company"}:
            raw_posts.extend(crawl_company_sitemaps())
        if profile in {"ats", "fresh-india", "full"} and source in {"all", "ats"}:
            raw_posts.extend(crawl_ats_companies(profile=profile, discovered=tenants, snapshots=snapshots))
        if profile in {"fresh-india", "full"}:
            if source in {"all", "jobspy"}:
                raw_posts.extend(crawl_jobspy(profile=profile))
            if source in {"all", "unstop"}:
                raw_posts.extend(crawl_unstop(pages=2 if profile == "fresh-india" else 5))

        # Discard ineligible listings before LLM calls, embeddings and raw observation storage.
        raw_count = len(raw_posts)
        raw_posts = [post for post in raw_posts if not rejected_post(post)]
        parsed_pairs: list[tuple[RawJobPost, EnrichedJobMetadata]] = [
            (raw, deterministic_parse(raw)) for raw in raw_posts
        ]
        llm_indices = [
            i for i, (raw, meta) in enumerate(parsed_pairs)
            if not rejected_post(raw, meta) and needs_llm_enrichment(raw, meta)
        ][:budget]
        llm_calls = len(llm_indices)
        logger.info(
            "Crawled %d raw posts; running LLM enrichment for %d item(s) (budget=%d)...",
            len(raw_posts),
            llm_calls,
            budget,
        )

        if llm_indices:
            workers = 4 if os.environ.get("GROQ_API_KEY") else 2
            done_count = 0
            with ThreadPoolExecutor(max_workers=workers) as pool:
                fut_map = {
                    pool.submit(enrich_with_llm, parsed_pairs[i][0], parsed_pairs[i][1]): i
                    for i in llm_indices
                }
                for fut in as_completed(fut_map):
                    idx = fut_map[fut]
                    try:
                        parsed_pairs[idx] = (parsed_pairs[idx][0], fut.result())
                    except Exception as exc:
                        logger.warning("LLM enrichment item %d failed: %s", idx, exc)
                    done_count += 1
                    if done_count % 10 == 0 or done_count == llm_calls:
                        logger.info("LLM enrichment progress: %d/%d", done_count, llm_calls)

        canonical: list[CanonicalJob] = []
        observations = [(post.source_channel, post.source_url, None, post.model_dump_json(),
                         "index_lead_unverified") for post in index_posts if not rejected_post(post)]
        rejected = raw_count - len(raw_posts)
        for raw, meta in parsed_pairs:
            if rejected_post(raw, meta):
                rejected += 1
                continue
            job = _to_canonical(raw, meta)
            if job:
                canonical.append(job)
            url = raw.source_url or raw.apply_url
            if url and db:
                reason = "canonical_candidate" if job else (
                    "invalid_post" if not meta.is_valid_job_post else
                    "outside_india" if not meta.is_india_eligible else "missing_destination"
                )
                observations.append((raw.source_channel, url, raw.apply_url, raw.model_dump_json(), reason))

        deduped = deduplicate_canonical_jobs(canonical)
        db_stats = {"processed": len(deduped), "inserted": 0, "updated": 0}

        if not dry_run and db is not None:
            logger.info("Checking existing embeddings & upserting %d canonical jobs into Postgres...", len(deduped))
            skip_hashes, skip_urls = db.find_already_embedded(deduped)
            embed_canonical_jobs(deduped, skip_hashes=skip_hashes, skip_urls=skip_urls)
            db_stats = db.upsert_canonical_jobs(deduped)
            db.record_observations(observations, pending_watermarks)
            db.reconcile_snapshots(snapshots)
            logger.info("Postgres upsert finished: %s", db_stats)

        return {
            "profile": profile,
            "dry_run": dry_run,
            "raw_count": raw_count,
            "policy_rejected": rejected,
            "llm_enriched": llm_calls,
            "canonical_count": len(deduped),
            "db": db_stats,
            "sample": [j.model_dump(exclude={"embedding", "raw_source_text"}, mode="json") for j in deduped[:5]],
        }
    finally:
        if db is not None:
            db.close()
