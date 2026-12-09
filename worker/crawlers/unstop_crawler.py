from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from typing import Any

import httpx

from worker.models import RawJobPost

logger = logging.getLogger(__name__)


def _parse_iso_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def parse_unstop_payload(payload: dict[str, Any], opp_type: str = "jobs") -> list[RawJobPost]:
    items = ((payload.get("data") or {}).get("data")) or []
    out: list[RawJobPost] = []
    now = datetime.now(timezone.utc)

    for item in items:
        title = (item.get("title") or "").strip()
        raw_url = (item.get("seo_url") or item.get("public_url") or "").strip()
        if not (title and raw_url):
            continue
        url = raw_url if raw_url.startswith("http") else f"https://unstop.com/{raw_url.lstrip('/')}"
        deadline = _parse_iso_dt(item.get("end_date"))
        if deadline and deadline < now:
            continue

        company = ((item.get("organisation") or {}).get("name") or "").strip() or "Employer on Unstop"
        jd = item.get("jobDetail") or {}
        raw_locs = jd.get("locations")
        loc = ", ".join(raw_locs) if isinstance(raw_locs, list) else str(raw_locs or "")
        loc = loc.strip() or "India"

        workplace = str(jd.get("workplace_type") or "").lower()
        work_mode = "REMOTE" if "remote" in workplace else "HYBRID" if "hybrid" in workplace else "ONSITE" if "office" in workplace else None

        min_sal = jd.get("min_salary")
        max_sal = jd.get("max_salary")
        raw_currency = str(jd.get("currency") or "").strip()
        currency = "INR" if raw_currency.lower() in ("", "fa-rupee", "fa-inr") else raw_currency
        comp = f"{currency} {min_sal}-{max_sal}" if min_sal and max_sal else (str(jd.get("salary")) if jd.get("salary") else None)

        skills = [str(f.get("name")).strip() for f in (item.get("filters") or []) if isinstance(f, dict) and f.get("name")]
        elig = jd.get("eligibility") or item.get("eligibility") or ""
        desc = " ".join(
            p for p in [
                title,
                str(item.get("details") or item.get("short_desc") or ""),
                f"Eligibility: {elig}" if elig else "",
                f"Skills: {', '.join(skills)}" if skills else "",
            ]
            if p
        )

        # Extract fresher / graduation batch normalization
        min_exp = jd.get("min_experience")
        max_exp = jd.get("max_experience")
        exp_level = None
        if opp_type == "internships" or re.search(r"\bintern(?:ship)?\b", title, re.I):
            min_exp = 0.0
            max_exp = max_exp if max_exp is not None else 0.0
            exp_level = "INTERN"
        elif re.search(r"\b202[4-7]\s*batch\b|\bfresher\b|\bgraduate\b", f"{title} {elig} {desc}", re.I):
            min_exp = 0.0
            max_exp = 1.0
            exp_level = "FRESHER"

        posted_at = _parse_iso_dt(item.get("start_date") or item.get("created_at"))
        out.append(
            RawJobPost(
                source_channel="unstop",
                source_type="MANUAL",
                board_key="unstop",
                attribution="Unstop",
                company=company,
                title=title,
                apply_url=url,
                source_url=url,
                location=loc,
                description=desc,
                posted_at=posted_at,
                deadline=deadline,
                skills=skills,
                compensation=comp,
                eligibility=str(elig or loc),
                min_years_exp=float(min_exp) if min_exp is not None else None,
                max_years_exp=float(max_exp) if max_exp is not None else None,
                experience_level=exp_level,
                work_mode=work_mode,
            )
        )
    return out


def crawl_unstop(pages: int = 5) -> list[RawJobPost]:
    out: list[RawJobPost] = []
    headers = {"User-Agent": "Mozilla/5.0 RefillWorker/1.0", "Accept": "application/json"}
    with httpx.Client(timeout=12.0, follow_redirects=True, headers=headers) as client:
        for opp in ("jobs", "internships"):
            for page in range(1, pages + 1):
                try:
                    res = client.get(
                        "https://unstop.com/api/public/opportunity/search-result",
                        params={"opportunity": opp, "oppstatus": "open", "per_page": 25, "page": page},
                    )
                    if res.status_code != 200:
                        break
                    batch = parse_unstop_payload(res.json(), opp_type=opp)
                    if not batch:
                        break
                    out.extend(batch)
                except Exception as exc:
                    logger.warning("Unstop crawl failed (%s page %s): %s", opp, page, exc)
                    break
    return out
