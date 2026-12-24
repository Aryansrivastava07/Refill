from __future__ import annotations

import logging
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from worker.crawlers.ats_crawler import crawl_ats_companies
from worker.crawlers.jobspy_crawler import crawl_jobspy
from worker.crawlers.telegram_crawler import crawl_telegram_channels
from worker.crawlers.unstop_crawler import crawl_unstop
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
    if not meta.is_valid_job_post:
        return None
    if not meta.is_india_eligible and meta.work_mode != "REMOTE":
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
    dedupe_key = compute_dedupe_key(company, role, apply_url or source_url or dedup_hash)
    location = ", ".join(meta.india_cities) if meta.india_cities else (raw.location or "India")

    exp_text = None
    if meta.min_years_exp is not None and meta.max_years_exp is not None:
        exp_text = f"{meta.min_years_exp:g}-{meta.max_years_exp:g} yrs"
    elif meta.min_years_exp is not None:
        exp_text = f"{meta.min_years_exp:g}+ yrs"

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


def run_crawl(profile: str = "fresh-india", dry_run: bool = False, max_llm: int | None = None) -> dict[str, Any]:
    env_cap = os.environ.get("MAX_LLM_ENRICH_PER_RUN")
    default_budget = int(env_cap) if env_cap else (120 if os.environ.get("GROQ_API_KEY") else 35)
    if max_llm is not None:
        budget = max_llm
    elif dry_run:
        budget = min(default_budget, 15)
        logger.info("Dry-run capping LLM enrichment to %d items (pass --max-llm to override).", budget)
    else:
        budget = default_budget
    db = None if dry_run or not os.environ.get("DATABASE_URL") else WorkerDB()

    raw_posts: list[RawJobPost] = []
    try:
        logger.info("Starting crawl profile=%s (dry_run=%s)...", profile, dry_run)
        if profile == "telegram":
            raw_posts.extend(
                crawl_telegram_channels(
                    get_watermark=db.get_watermark if db else None,
                    set_watermark=db.set_watermark if db else None,
                    dry_run=dry_run,
                )
            )
        elif profile == "ats":
            raw_posts.extend(crawl_ats_companies(profile="full"))
        elif profile == "fresh-india":
            raw_posts.extend(crawl_jobspy(profile="fresh-india"))
            raw_posts.extend(crawl_unstop(pages=2))
            raw_posts.extend(crawl_ats_companies(profile="fresh-india"))
        elif profile == "full":
            raw_posts.extend(crawl_ats_companies(profile="full"))
            raw_posts.extend(crawl_jobspy(profile="full"))
            raw_posts.extend(crawl_unstop(pages=5))
            raw_posts.extend(
                crawl_telegram_channels(
                    get_watermark=db.get_watermark if db else None,
                    set_watermark=db.set_watermark if db else None,
                    dry_run=dry_run,
                )
            )
        else:
            raise ValueError(f"Unknown crawl profile: {profile}")

        parsed_pairs: list[tuple[RawJobPost, EnrichedJobMetadata]] = [
            (raw, deterministic_parse(raw)) for raw in raw_posts
        ]
        llm_indices = [
            i for i, (raw, meta) in enumerate(parsed_pairs)
            if needs_llm_enrichment(raw, meta)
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
        for raw, meta in parsed_pairs:
            job = _to_canonical(raw, meta)
            if job:
                canonical.append(job)

        deduped = deduplicate_canonical_jobs(canonical)
        db_stats = {"processed": len(deduped), "inserted": 0, "updated": 0}
        pruned = 0

        if not dry_run and db is not None:
            logger.info("Checking existing embeddings & upserting %d canonical jobs into Postgres...", len(deduped))
            skip_hashes, skip_urls = db.find_already_embedded(deduped)
            embed_canonical_jobs(deduped, skip_hashes=skip_hashes, skip_urls=skip_urls)
            db_stats = db.upsert_canonical_jobs(deduped)
            if profile == "full":
                pruned = db.prune_stale_jobs(30)
            logger.info("Postgres upsert finished: %s", db_stats)

        return {
            "profile": profile,
            "dry_run": dry_run,
            "raw_count": len(raw_posts),
            "llm_enriched": llm_calls,
            "canonical_count": len(deduped),
            "pruned_stale": pruned,
            "db": db_stats,
            "sample": [j.model_dump(exclude={"embedding", "raw_source_text"}, mode="json") for j in deduped[:5]],
        }
    finally:
        if db is not None:
            db.close()
