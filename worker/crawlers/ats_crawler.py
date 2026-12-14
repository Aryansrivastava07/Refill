from __future__ import annotations

import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

from worker.models import RawJobPost
from worker.crawlers.rotation import rotating_window

logger = logging.getLogger(__name__)
COMPANIES_PATH = Path(__file__).resolve().parent.parent / "config" / "indian_ats_companies.json"
QUERIES_PATH = Path(__file__).resolve().parent.parent / "config" / "queries_india.json"

EXCLUDE_INDIA_REGEX = re.compile(
    r"\b(?:excluding|except|outside|not available in|not open to|no)\s+india\b|\b(?:us|usa|uk|eu|europe|canada|americas|latam)\s+only\b",
    re.I,
)
FOREIGN_ONLY_CITY_REGEX = re.compile(
    r"\b(?:san francisco|new york|nyc|seattle|austin|boston|chicago|london|berlin|toronto|united states|usa|germany|france|netherlands|australia)\b",
    re.I,
)


def _load_companies() -> dict[str, list[str]]:
    return json.loads(COMPANIES_PATH.read_text(encoding="utf-8"))


def _load_india_keywords() -> list[str]:
    data = json.loads(QUERIES_PATH.read_text(encoding="utf-8"))
    return [k.lower() for k in data.get("india_ats_location_keywords", [])]


def is_india_ats_location(location: str, keywords: list[str] | None = None) -> bool:
    loc = (location or "").strip()
    if not loc:
        return False
    if EXCLUDE_INDIA_REGEX.search(loc):
        return False
    lower = loc.lower()
    kw = keywords or _load_india_keywords()
    if any(k in lower for k in kw if k != "anywhere"):
        return True
    if "anywhere" in lower and not FOREIGN_ONLY_CITY_REGEX.search(lower):
        return True
    return bool(re.search(r"(?:,\s*|[-/]\s*)IN\b", loc) and not re.search(r"\bindiana(?:polis)?\b", lower))


def parse_greenhouse_jobs(slug: str, payload: dict[str, Any], keywords: list[str] | None = None) -> list[RawJobPost]:
    out: list[RawJobPost] = []
    for item in payload.get("jobs", []):
        loc = ((item.get("location") or {}).get("name") or "").strip()
        if not is_india_ats_location(loc, keywords):
            continue
        title = (item.get("title") or "").strip()
        url = (item.get("absolute_url") or "").strip()
        if not (title and url):
            continue
        out.append(
            RawJobPost(
                source_channel=f"greenhouse:{slug}",
                source_type="GREENHOUSE",
                board_key=f"greenhouse/{slug}",
                attribution="Greenhouse",
                company=slug.replace("-", " ").title(),
                title=title,
                apply_url=url,
                source_url=url,
                location=loc,
                description=str(item.get("content") or ""),
                eligibility=loc,
            )
        )
    return out


def parse_lever_jobs(slug: str, rows: list[dict[str, Any]], keywords: list[str] | None = None) -> list[RawJobPost]:
    out: list[RawJobPost] = []
    for item in rows:
        loc = ((item.get("categories") or {}).get("location") or "").strip()
        if not is_india_ats_location(loc, keywords):
            continue
        title = (item.get("text") or "").strip()
        apply_url = (item.get("applyUrl") or item.get("hostedUrl") or "").strip()
        hosted = (item.get("hostedUrl") or apply_url).strip()
        if not (title and apply_url):
            continue
        sal = item.get("salaryRange")
        comp = (
            f"{sal.get('currency', '')} {sal.get('min', '')}-{sal.get('max', '')} / {sal.get('interval', '')}".strip()
            if isinstance(sal, dict) and sal.get("min")
            else item.get("salaryDescriptionPlain")
        )
        created_ms = item.get("createdAt")
        posted_at = datetime.fromtimestamp(created_ms / 1000.0, tz=timezone.utc) if isinstance(created_ms, (int, float)) else None
        out.append(
            RawJobPost(
                source_channel=f"lever:{slug}",
                source_type="LEVER",
                board_key=f"lever/{slug}",
                attribution="Lever",
                company=slug.replace("-", " ").title(),
                title=title,
                apply_url=apply_url,
                source_url=hosted,
                location=loc,
                description=str(item.get("descriptionPlain") or ""),
                posted_at=posted_at,
                compensation=comp,
                work_mode="REMOTE" if item.get("workplaceType") == "remote" else None,
                eligibility=loc,
            )
        )
    return out


def parse_ashby_jobs(slug: str, payload: dict[str, Any], keywords: list[str] | None = None) -> list[RawJobPost]:
    out: list[RawJobPost] = []
    for item in payload.get("jobs", []):
        if item.get("isListed") is False:
            continue
        loc = (item.get("location") or "").strip()
        if not is_india_ats_location(loc, keywords):
            continue
        title = (item.get("title") or "").strip()
        apply_url = (item.get("applyUrl") or item.get("jobUrl") or "").strip()
        job_url = (item.get("jobUrl") or apply_url).strip()
        if not (title and apply_url):
            continue
        comp_obj = item.get("compensation") or {}
        comp = comp_obj.get("compensationTierSummary") or comp_obj.get("scrapeableCompensationSalarySummary")
        out.append(
            RawJobPost(
                source_channel=f"ashby:{slug}",
                source_type="ASHBY",
                board_key=f"ashby/{slug}",
                attribution="Ashby",
                company=slug.replace("-", " ").title(),
                title=title,
                apply_url=apply_url,
                source_url=job_url,
                location=loc,
                description=str(item.get("descriptionPlain") or ""),
                compensation=comp,
                work_mode="REMOTE" if item.get("isRemote") else None,
                eligibility=loc,
            )
        )
    return out


def crawl_ats_companies(profile: str = "full", discovered=(), snapshots=None) -> list[RawJobPost]:
    companies = _load_companies()
    keywords = _load_india_keywords()
    if profile == "fresh-india":
        companies = {
            platform: rotating_window(companies.get(platform, []), size)
            for platform, size in (("greenhouse", 15), ("lever", 10), ("ashby", 8))
        }

    out: list[RawJobPost] = []
    with httpx.Client(
        timeout=httpx.Timeout(6.0, connect=4.0),
        follow_redirects=True,
        headers={"User-Agent": "Mozilla/5.0 RefillWorker/1.0"},
        limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
    ) as client:
        def _fetch_one(kind: str, slug: str) -> list[RawJobPost]:
            try:
                if kind == "greenhouse":
                    res = client.get(f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true")
                    if res.status_code == 200:
                        return parse_greenhouse_jobs(slug, res.json(), keywords)
                elif kind == "lever":
                    batch = []
                    seen_ids = set()
                    while True:
                        res = client.get(f"https://api.lever.co/v0/postings/{slug}",
                                         params={"mode": "json", "limit": 100, "skip": len(seen_ids)})
                        res.raise_for_status()
                        rows = res.json()
                        if not isinstance(rows, list):
                            raise ValueError("Unexpected postings response")
                        ids = {row.get("id") for row in rows}
                        if None in ids or ids & seen_ids or len(ids) != len(rows):
                            raise ValueError("Incomplete postings page")
                        seen_ids.update(ids)
                        batch.extend(parse_lever_jobs(slug, rows, keywords))
                        if len(rows) < 100:
                            return batch
                else:
                    res = client.get(f"https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true")
                    if res.status_code == 200:
                        return parse_ashby_jobs(slug, res.json(), keywords)
            except Exception as exc:
                logger.debug("%s %s skipped: %s", kind, slug, exc)
            return []

        tasks = (
            [("greenhouse", s) for s in companies.get("greenhouse", [])]
            + [("lever", s) for s in companies.get("lever", [])]
            + [("ashby", s) for s in companies.get("ashby", [])]
        )
        with ThreadPoolExecutor(max_workers=8) as pool:
            futures = {pool.submit(_fetch_one, kind, slug): (kind, slug)
                       for kind, slug in dict.fromkeys([*tasks, *discovered])}
            for fut in as_completed(futures):
                batch = fut.result()
                out.extend(batch)
                if snapshots is not None and batch:
                    kind, slug = futures[fut]
                    snapshots[f"{kind}:{slug}"] = [post.apply_url for post in batch]

    return out
