from __future__ import annotations

import json
import logging
import os
import random
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from worker.models import RawJobPost
from worker.pipeline.deterministic_parser import parse_experience_bounds
from worker.crawlers.rotation import rotating_window

logger = logging.getLogger(__name__)
CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "queries_india.json"


def _load_queries_config() -> dict[str, list[str]]:
    return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))


def _proxy_pool() -> list[str]:
    raw = (os.environ.get("PROXY_URLS") or os.environ.get("PROXY_URL") or "").strip()
    return [p.strip() for p in raw.split(",") if p.strip()]


def _safe_str(val: Any) -> str:
    if val is None:
        return ""
    text = str(val).strip()
    return "" if text.lower() in ("nan", "none", "nat", "<na>") else text


def crawl_jobspy(
    profile: str = "fresh-india",
    queries_override: list[str] | None = None,
    locations_override: list[str] | None = None,
) -> list[RawJobPost]:
    try:
        from jobspy import scrape_jobs
    except ImportError:
        logger.warning("python-jobspy is not installed; skipping JobSpy crawl.")
        return []

    cfg = _load_queries_config()
    fresher_queries = cfg.get("fresher_junior_queries", [])
    mid_queries = cfg.get("mid_level_queries", [])
    hubs = locations_override or cfg.get("india_hubs", ["Bengaluru", "Remote"])
    slot = int(time.time() // 10800)
    queries = queries_override or (
        rotating_window(fresher_queries + mid_queries, 4, slot) if profile == "fresh-india" else fresher_queries + mid_queries
    )

    proxies = _proxy_pool()
    sites = ["naukri", "indeed", "linkedin"]
    if proxies:
        sites.append("glassdoor")

    hours_old = 24 if profile == "fresh-india" else 72
    results: list[RawJobPost] = []
    proxy_idx = 0
    paused = set()

    shard_count = max(1, int(os.getenv("JOBSPY_SHARD_COUNT", "1")))
    shard_index = int(os.getenv("JOBSPY_SHARD_INDEX", "0"))
    if not 0 <= shard_index < shard_count:
        raise ValueError("Invalid JobSpy shard index")
    for query in queries[shard_index::shard_count]:
        target_hubs = rotating_window(hubs, 4, slot) if profile == "fresh-india" else hubs
        for hub in target_hubs:
            for site in sites:
                if site in paused:
                    continue
                kwargs: dict[str, Any] = {
                    "site_name": [site],
                    "search_term": query,
                    "location": f"{hub}, India" if hub.lower() != "remote" else "India",
                    "country_indeed": "India",
                    "hours_old": hours_old,
                    # Keep detail requests bounded. Indeed supplies descriptions in search results.
                    "results_wanted": 8 if site in {"naukri", "linkedin"} else 25,
                    "fetch_description": site in {"naukri", "linkedin"},
                }
                if proxies:
                    kwargs["proxies"] = [proxies[proxy_idx % len(proxies)]]
                    proxy_idx += 1

                try:
                    df = scrape_jobs(**kwargs)
                    if "429" in str(getattr(df, "attrs", {}).get("errors", {})):
                        paused.add(site)
                    if df is not None and not df.empty:
                        for row in df.to_dict(orient="records"):
                            title = _safe_str(row.get("title"))
                            apply_url = _safe_str(row.get("job_url_direct")) or _safe_str(row.get("job_url"))
                            source_url = _safe_str(row.get("job_url")) or apply_url
                            company = _safe_str(row.get("company"))
                            if not (title and apply_url):
                                continue
                            posted_raw = row.get("date_posted")
                            posted_at = None
                            if _safe_str(posted_raw) and hasattr(posted_raw, "year"):
                                posted_at = datetime(posted_raw.year, posted_raw.month, posted_raw.day, tzinfo=timezone.utc)

                            min_amt = _safe_str(row.get("min_amount"))
                            max_amt = _safe_str(row.get("max_amount"))
                            curr = _safe_str(row.get("currency")) or "INR"
                            comp = f"{curr} {min_amt}-{max_amt}" if min_amt and max_amt else None
                            loc = _safe_str(row.get("location")) or f"{hub}, India"

                            experience = _safe_str(row.get("experience_range"))
                            if re.fullmatch(r"\d+(?:\.\d+)?(?:\s*-\s*\d+)?\+?", experience):
                                experience += " years"
                            minimum, maximum, _ = parse_experience_bounds(experience)
                            if minimum is None and re.fullmatch(r"\d+(?:\.\d+)? years", experience):
                                minimum = float(experience.split()[0])
                            level = _safe_str(row.get("job_level")).lower()
                            skills = [s.strip() for s in _safe_str(row.get("skills")).split(",") if s.strip()]
                            results.append(
                                RawJobPost(
                                    source_channel=f"jobspy:{site}",
                                    source_type="LINKEDIN_URL" if site == "linkedin" else "MANUAL",
                                    board_key=site,
                                    attribution=f"{site.capitalize()} India" if site == "indeed" else site.capitalize(),
                                    company=company or "Employer",
                                    title=title,
                                    apply_url=apply_url,
                                    source_url=source_url,
                                    location=loc,
                                    description=_safe_str(row.get("description")),
                                    skills=skills,
                                    min_years_exp=minimum,
                                    max_years_exp=maximum,
                                    experience_level="SENIOR" if re.search(r"\b(senior|director|executive)\b", level) else None,
                                    eligibility=experience or None,
                                    posted_at=posted_at,
                                    compensation=comp,
                                    work_mode="REMOTE" if _safe_str(row.get("is_remote")).lower() in {"true", "1"} else None,
                                )
                            )
                except Exception as exc:
                    logger.warning("JobSpy batch error (%s | %s | %s): %s", site, query, hub, exc)
                time.sleep(random.uniform(0.8, 1.8))

    return results
