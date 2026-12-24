"""Read JobPosting markup on operator-configured employer career sites."""
import json
import logging
import os
from datetime import datetime, timezone
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

import httpx
from bs4 import BeautifulSoup

from worker.models import RawJobPost, application_deadline

logger = logging.getLogger(__name__)


def _objects(value):
    if isinstance(value, dict):
        yield value
        yield from _objects(value.get("@graph", []))
    elif isinstance(value, list):
        for item in value:
            yield from _objects(item)


def _date(value):
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def parse_job_page(url: str, html: str, *, shared: bool = False) -> list[RawJobPost]:
    soup = BeautifulSoup(html, "html.parser")
    result = []
    host = urlsplit(url).hostname
    for tag in soup.select('script[type="application/ld+json"]'):
        try:
            data = json.loads(tag.get_text())
        except ValueError:
            continue
        for job in _objects(data):
            if "JobPosting" not in (job.get("@type") if isinstance(job.get("@type"), list) else [job.get("@type")]):
                continue
            employer = job.get("hiringOrganization")
            if not isinstance(employer, dict) or not employer.get("name") or not job.get("title"):
                continue
            locations = []
            for place in _objects(job.get("jobLocation")):
                address = place.get("address")
                if not isinstance(address, dict):
                    continue
                country = address.get("addressCountry")
                country = country.get("name") if isinstance(country, dict) else country
                if not shared and country and str(country).lower() not in {"in", "india"}:
                    continue
                locations.extend(filter(None, [address.get("addressLocality"), "India" if str(country).lower() == "in" else country]))
            eligible = [p.get("name") for p in _objects(job.get("applicantLocationRequirements"))]
            if "India" in eligible or "IN" in eligible:
                locations.append("India")
            if not locations and not shared:
                continue
            deadline = application_deadline(job.get("validThrough"))
            if not shared and deadline and deadline <= datetime.now(timezone.utc):
                continue
            def field(name):
                value = job.get(name)
                return ", ".join(map(str, value)) if isinstance(value, list) else value if isinstance(value, str) else ""

            salary = job.get("baseSalary") or {}
            amount = salary.get("value") if isinstance(salary, dict) else None
            pay = None
            if isinstance(amount, dict):
                bounds = [str(amount[k]) for k in ("value", "minValue", "maxValue") if amount.get(k) is not None]
                if bounds:
                    pay = f"{salary.get('currency', '')} {'-'.join(bounds)} {amount.get('unitText', '')}".strip()
            result.append(RawJobPost(
                source_channel=f"company:{host}", board_key=host, attribution=employer["name"],
                title=job["title"], company=employer["name"], source_url=url, apply_url=url,
                description=BeautifulSoup(" ".join(field(k) for k in ("description", "responsibilities", "experienceRequirements")), "html.parser").get_text(" ", strip=True),
                skills=[v.strip() for v in field("skills").split(",") if v.strip()],
                eligibility=field("qualifications") or field("educationRequirements") or None, compensation=pay,
                location=", ".join(dict.fromkeys(locations)), posted_at=_date(job.get("datePosted")),
                deadline=deadline, work_mode="REMOTE" if job.get("jobLocationType") == "TELECOMMUTE" else None,
            ))
    return result


def crawl_company_sitemaps() -> list[RawJobPost]:
    """Traverse same-origin HTTPS sitemap entries for configured career sites."""
    results = []
    with httpx.Client(timeout=8) as client:
        for seed in os.getenv("COMPANY_JOB_SITEMAPS", "").split(","):
            seed = seed.strip()
            origin = urlsplit(seed)
            if origin.scheme != "https" or not origin.hostname:
                continue
            pending = [seed]
            visited = set()
            while pending:
                url = pending.pop()
                if url in visited or urlsplit(url).netloc != origin.netloc or urlsplit(url).scheme != "https":
                    continue
                visited.add(url)
                try:
                    response = client.get(url)
                    response.raise_for_status()
                    if response.text.lstrip().startswith(("<?xml", "<urlset", "<sitemapindex")):
                        root = ElementTree.fromstring(response.content)
                        pending.extend(urljoin(url, node.text.strip()) for node in root.findall("./*/{*}loc") if node.text)
                    else:
                        results.extend(parse_job_page(url, response.text))
                except (httpx.HTTPError, ValueError, ElementTree.ParseError):
                    logger.warning("Career site entry unavailable at %s", url)
    return results
