from __future__ import annotations

import json
import logging
import os
import re
from typing import Any

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from worker.models import EnrichedJobMetadata, RawJobPost
from worker.pipeline.deterministic_parser import clean_apply_url, strip_html

logger = logging.getLogger(__name__)


class RateLimitError(RuntimeError):
    """Raised on HTTP 429/503 to trigger exponential backoff."""


def _extract_json_block(text: str) -> dict[str, Any]:
    cleaned = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.I)
    if fence:
        cleaned = fence.group(1).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


SYSTEM_PROMPT = (
    "You normalize job postings into strict JSON for an Indian tech job search database. "
    "Experience-level rules: INTERN = internship / 0 yrs; FRESHER = 0-1 yrs / grad batch 2024-2027; "
    "JUNIOR = 1-3 yrs (SDE-1); MID = 3-6 yrs (SDE-2); SENIOR = 6-10 yrs (SDE-3/Senior); STAFF = 10+ yrs. "
    "Extract max 12 lowercase technical skills, set is_valid_job_post=false for spam/courses/ads, "
    "set is_india_eligible=false if location explicitly excludes India or is foreign onsite only, "
    "and NEVER copy a t.me, instagram.com, or social feed link into clean_apply_url. Return JSON only matching this schema keys: "
    "is_valid_job_post, company, normalized_role, min_years_exp, max_years_exp, experience_level, "
    "required_skills, work_mode, is_india_eligible, india_cities, salary_min_lpa, salary_max_lpa, clean_apply_url, concise_summary."
)


@retry(
    retry=retry_if_exception_type(RateLimitError),
    wait=wait_exponential(multiplier=1, min=1, max=3),
    stop=stop_after_attempt(3),
    reraise=True,
)
def _call_groq(payload: dict[str, Any], api_key: str) -> EnrichedJobMetadata:
    model = os.environ.get("GROQ_MODEL", "llama-3.1-8b-instant")
    res = httpx.post(
        "https://api.groq.com/openai/v1/chat/completions",
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        timeout=12.0,
        json={
            "model": model,
            "temperature": 0.1,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps(payload)},
            ],
        },
    )
    if res.status_code in (429, 503):
        raise RateLimitError(f"Groq HTTP {res.status_code}")
    res.raise_for_status()
    content = res.json()["choices"][0]["message"]["content"]
    return EnrichedJobMetadata.model_validate(_extract_json_block(content))


@retry(
    retry=retry_if_exception_type(RateLimitError),
    wait=wait_exponential(multiplier=1, min=1, max=3),
    stop=stop_after_attempt(2),
    reraise=True,
)
def _call_gemini_lite(payload: dict[str, Any], api_key: str) -> EnrichedJobMetadata:
    primary = os.environ.get("GEMINI_LITE_MODEL") or os.environ.get("GEMINI_MODEL") or "gemini-3.5-flash-lite"
    candidates = list(dict.fromkeys([primary, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]))
    last_exc: Exception | None = None
    last_rate_status: int | None = None
    for model in candidates:
        res = httpx.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            timeout=12.0,
            json={
                "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
                "contents": [{"role": "user", "parts": [{"text": json.dumps(payload)}]}],
                "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
            },
        )
        if res.status_code in (429, 503):
            last_rate_status = res.status_code
            continue
        if res.status_code == 404:
            last_exc = httpx.HTTPStatusError(f"Model {model} not found (404)", request=res.request, response=res)
            continue
        res.raise_for_status()
        text = res.json()["candidates"][0]["content"]["parts"][0]["text"]
        return EnrichedJobMetadata.model_validate(_extract_json_block(text))
    if last_rate_status is not None:
        raise RateLimitError(f"Gemini HTTP {last_rate_status}")
    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No Gemini Flash-Lite model available")


def _merge_enriched(det: EnrichedJobMetadata, llm: EnrichedJobMetadata, raw: RawJobPost) -> EnrichedJobMetadata:
    skills = [s.strip().lower() for s in (llm.required_skills or det.required_skills) if s and s.strip()][:12]
    clean_url = clean_apply_url(llm.clean_apply_url or det.clean_apply_url or raw.apply_url) or None
    return EnrichedJobMetadata(
        is_valid_job_post=llm.is_valid_job_post,
        company=llm.company or det.company,
        normalized_role=llm.normalized_role or det.normalized_role,
        min_years_exp=llm.min_years_exp if llm.min_years_exp is not None else det.min_years_exp,
        max_years_exp=llm.max_years_exp if llm.max_years_exp is not None else det.max_years_exp,
        experience_level=llm.experience_level or det.experience_level,
        required_skills=skills,
        work_mode=llm.work_mode if llm.work_mode != "UNKNOWN" else det.work_mode,
        is_india_eligible=llm.is_india_eligible,
        india_cities=llm.india_cities or det.india_cities,
        salary_min_lpa=llm.salary_min_lpa if llm.salary_min_lpa is not None else det.salary_min_lpa,
        salary_max_lpa=llm.salary_max_lpa if llm.salary_max_lpa is not None else det.salary_max_lpa,
        clean_apply_url=clean_url,
        concise_summary=(llm.concise_summary or det.concise_summary)[:300],
    )


def enrich_with_llm(raw: RawJobPost, det: EnrichedJobMetadata) -> EnrichedJobMetadata:
    payload = {
        "source_channel": raw.source_channel,
        "company": raw.company,
        "title": raw.title,
        "location": raw.location,
        "apply_url": raw.apply_url,
        "description": strip_html(raw.description)[:2500],
        "deterministic_hints": det.model_dump(),
    }

    groq_key = (os.environ.get("GROQ_API_KEY") or "").strip()
    gemini_key = (os.environ.get("GEMINI_API_KEY") or "").strip()

    if groq_key:
        try:
            return _merge_enriched(det, _call_groq(payload, groq_key), raw)
        except Exception as exc:
            logger.warning("Groq enrichment failed (%s); falling back to Gemini Flash-Lite.", exc)

    if gemini_key:
        try:
            return _merge_enriched(det, _call_gemini_lite(payload, gemini_key), raw)
        except Exception as exc:
            logger.warning("Gemini Flash-Lite enrichment failed (%s); keeping deterministic parse.", exc)

    return det
