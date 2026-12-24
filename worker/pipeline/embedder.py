from __future__ import annotations

import logging
import os
from typing import Iterable

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from worker.models import CanonicalJob

logger = logging.getLogger(__name__)


class EmbedRateLimitError(RuntimeError):
    pass


def build_job_embedding_text(job: CanonicalJob) -> str:
    if job.min_years_exp is not None and job.max_years_exp is not None:
        exp_str = f" ({job.min_years_exp:g}-{job.max_years_exp:g} yrs)"
    elif job.min_years_exp is not None:
        exp_str = f" ({job.min_years_exp:g}+ yrs)"
    elif job.max_years_exp is not None:
        exp_str = f" (0-{job.max_years_exp:g} yrs)"
    else:
        exp_str = ""
    skills = ", ".join(job.skills[:12])
    cities = ", ".join(job.india_cities) or job.location
    return (
        f"Role: {job.normalized_role} | "
        f"Level: {job.experience_level}{exp_str} | "
        f"Skills: {skills} | "
        f"Mode: {job.work_mode} | "
        f"Cities: {cities} | "
        f"Summary: {job.summary[:300]}"
    )


@retry(
    retry=retry_if_exception_type(EmbedRateLimitError),
    wait=wait_exponential(multiplier=1, min=1, max=3),
    stop=stop_after_attempt(2),
    reraise=True,
)
def _batch_embed_texts(texts: list[str], api_key: str) -> list[list[float]]:
    model = "models/gemini-embedding-001"
    requests = [
        {
            "model": model,
            "content": {"parts": [{"text": t}]},
            "outputDimensionality": 768,
        }
        for t in texts
    ]
    res = httpx.post(
        f"https://generativelanguage.googleapis.com/v1beta/{model}:batchEmbedContents",
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
        timeout=15.0,
        json={"requests": requests},
    )
    if res.status_code in (429, 503):
        raise EmbedRateLimitError(f"Gemini embeddings HTTP {res.status_code}")
    res.raise_for_status()
    embeddings = res.json().get("embeddings", [])
    return [list(e["values"]) for e in embeddings]


def embed_canonical_jobs(
    jobs: Iterable[CanonicalJob],
    api_key: str | None = None,
    batch_size: int = 50,
    skip_hashes: set[str] | None = None,
    skip_urls: set[str] | None = None,
) -> list[CanonicalJob]:
    key = (api_key or os.environ.get("GEMINI_API_KEY") or "").strip()
    job_list = list(jobs)
    for job in job_list:
        if not job.embedding_text:
            job.embedding_text = build_job_embedding_text(job)

    if not key:
        return job_list

    existing_hashes = skip_hashes or set()
    existing_urls = skip_urls or set()
    pending_idx = [
        i
        for i, j in enumerate(job_list)
        if j.embedding is None
        and j.dedup_hash not in existing_hashes
        and (not j.apply_url or j.apply_url not in existing_urls)
    ]
    if not pending_idx:
        return job_list

    logger.info("Generating 768-dim embeddings for %d unembedded job(s)...", len(pending_idx))
    for start in range(0, len(pending_idx), batch_size):
        chunk_indices = pending_idx[start : start + batch_size]
        texts = [job_list[i].embedding_text for i in chunk_indices]
        try:
            vectors = _batch_embed_texts(texts, key)
            for idx, vec in zip(chunk_indices, vectors):
                if len(vec) == 768:
                    job_list[idx].embedding = vec
        except EmbedRateLimitError as exc:
            logger.warning("Embedding rate limit reached (%s); saving remaining jobs without embeddings (will backfill next run).", exc)
            break
        except Exception as exc:
            logger.warning("Batch embedding failed (%s); leaving embeddings null for chunk.", exc)
    return job_list
