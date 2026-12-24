from __future__ import annotations

import hashlib
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from worker.models import CanonicalJob

COMPANY_SUFFIX_RE = re.compile(
    r"\b(?:pvt\.?|private|ltd\.?|limited|inc\.?|corp\.?|corporation|llc|llp|technologies|tech|solutions|india)\b",
    re.I,
)


def normalize_company(company: str) -> str:
    cleaned = COMPANY_SUFFIX_RE.sub("", company or "")
    cleaned = re.sub(r"[^a-z0-9]+", " ", cleaned.lower()).strip()
    return re.sub(r"\s+", " ", cleaned) or "employer"


def normalize_title(title: str) -> str:
    s = (title or "").lower()
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"\b(front|back|full)[ -](end|stack)\b", r"\1\2", s)
    s = re.sub(r"\bsde[\s-]*i\b", "sde 1", s)
    s = re.sub(r"\bsde[\s-]*ii\b", "sde 2", s)
    s = re.sub(r"\bsde[\s-]*iii\b", "sde 3", s)
    s = re.sub(r"[^a-z0-9+#]+", " ", s).strip()
    return re.sub(r"\s+", " ", s)


def city_bucket(india_cities: list[str], location: str, work_mode: str) -> str:
    if india_cities:
        return india_cities[0].lower().replace(" ", "-")
    loc = (location or "").lower()
    if work_mode == "REMOTE" or "remote" in loc:
        return "remote"
    first = re.split(r"[,/|;]", loc)[0].strip()
    bucket = re.sub(r"[^a-z0-9]+", "-", first).strip("-")
    return bucket or "india"


def compute_dedup_hash(company: str, role: str, bucket: str) -> str:
    raw = f"{normalize_company(company)}|{normalize_title(role)}|{bucket.lower().strip()}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def compute_dedupe_key(company: str, role: str, url: str) -> str:
    norm_url = ""
    if url:
        try:
            u = urlparse(url)
            kept = [(k, v) for k, v in parse_qsl(u.query) if not re.match(r"^(?:utm_|fbclid|gclid)", k, re.I)]
            kept.sort()
            norm_url = urlunparse((u.scheme, u.netloc.lower(), u.path, u.params, urlencode(kept), ""))
        except Exception:
            norm_url = url.strip()
    import json
    parts = [re.sub(r"\s+", " ", company.strip().lower()), re.sub(r"\s+", " ", role.strip().lower()), norm_url]
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode("utf-8")).hexdigest()


def is_fresh_job(posted_at: datetime | None, now: datetime | None = None, max_age_days: int = 30) -> bool:
    if posted_at is None:
        return True
    ref_now = now or datetime.now(timezone.utc)
    if posted_at.tzinfo is None:
        posted_at = posted_at.replace(tzinfo=timezone.utc)
    return posted_at >= ref_now - timedelta(days=max_age_days)


def _is_direct_ats_channel(source_channel: str, apply_url: str) -> bool:
    if any(source_channel.startswith(p) for p in ("greenhouse:", "lever:", "ashby:", "unstop")):
        return True
    lower = apply_url.lower()
    return any(d in lower for d in ("greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "unstop.com"))


def deduplicate_canonical_jobs(
    jobs: list[CanonicalJob],
    now: datetime | None = None,
    max_age_days: int = 30,
) -> list[CanonicalJob]:
    by_hash: dict[str, CanonicalJob] = {}
    url_to_hash: dict[str, str] = {}

    for job in jobs:
        verified_employer = job.source_type in {"GREENHOUSE", "LEVER", "ASHBY"} or job.source_channel.startswith("company:")
        if not verified_employer and not is_fresh_job(job.posted_at, now=now, max_age_days=max_age_days):
            continue

        existing_key = by_hash.get(job.dedup_hash)
        key = job.dedup_hash
        if not existing_key and job.apply_url and job.apply_url in url_to_hash:
            key = url_to_hash[job.apply_url]
            existing_key = by_hash.get(key)

        if existing_key is None:
            by_hash[key] = job
            if job.apply_url:
                url_to_hash[job.apply_url] = key
            continue

        # Merge duplicate: retain primary identity, merge secondary_sources, prefer ATS applyUrl
        extra = [s for s in [job.source_channel, *job.secondary_sources] if s and s != existing_key.source_channel]
        merged_secondary = list(dict.fromkeys([*existing_key.secondary_sources, *extra]))

        new_is_ats = _is_direct_ats_channel(job.source_channel, job.apply_url)
        old_is_ats = _is_direct_ats_channel(existing_key.source_channel, existing_key.apply_url)
        best_apply = job.apply_url if (new_is_ats and not old_is_ats) or (not existing_key.apply_url and job.apply_url) else existing_key.apply_url

        merged_skills = list(dict.fromkeys([*existing_key.skills, *job.skills]))[:15]
        by_hash[key] = existing_key.model_copy(
            update={
                "secondary_sources": merged_secondary,
                "apply_url": best_apply,
                "skills": merged_skills,
                "min_years_exp": existing_key.min_years_exp if existing_key.min_years_exp is not None else job.min_years_exp,
                "max_years_exp": existing_key.max_years_exp if existing_key.max_years_exp is not None else job.max_years_exp,
                "salary_min_lpa": existing_key.salary_min_lpa if existing_key.salary_min_lpa is not None else job.salary_min_lpa,
                "salary_max_lpa": existing_key.salary_max_lpa if existing_key.salary_max_lpa is not None else job.salary_max_lpa,
            }
        )
        if best_apply:
            url_to_hash[best_apply] = key

    return list(by_hash.values())
