"""Discover employer tenants through a licensed jobs index. Verify via the ATS."""
import logging
import os
import re
from urllib.parse import urlsplit

import httpx

from worker.models import RawJobPost
from worker.crawlers.jobspy_crawler import _load_queries_config
from worker.crawlers.rotation import rotating_window

logger = logging.getLogger(__name__)
ATS_HOSTS = {
    "boards.greenhouse.io": "greenhouse", "job-boards.greenhouse.io": "greenhouse",
    "jobs.lever.co": "lever", "jobs.ashbyhq.com": "ashby",
}
PORTAL_DOMAINS = [
    "naukri.com", "glassdoor.co.in", "linkedin.com", "indeed.com", "internshala.com",
    "foundit.in", "timesjobs.com", "cutshort.io", "instahyre.com", "hirist.tech",
    "iimjobs.com", "wellfound.com", "unstop.com", "joinsuperset.com", "ncs.gov.in",
    "apprenticeshipindia.gov.in", "workatastartup.com",
]


def parse_portal_results(payload: dict, domain: str) -> list[RawJobPost]:
    results = []
    for item in payload.get("organic_results", []):
        url = item.get("link") or ""
        try:
            parsed = urlsplit(url)
            host = parsed.hostname or ""
        except ValueError:
            continue
        if parsed.scheme != "https" or not (host == domain or host.endswith("." + domain)):
            continue
        if item.get("title"):
            results.append(RawJobPost(source_channel=f"index:{host}", source_url=url, title=item["title"],
                                      description=item.get("snippet") or "", location=""))
    return results


def parse_index(payload: dict) -> tuple[list[RawJobPost], set[tuple[str, str]]]:
    posts = []
    tenants = set()
    for hit in payload.get("jobs_results", []):
        for option in hit.get("apply_options", []):
            url = option.get("link") or ""
            try:
                parsed = urlsplit(url)
                host = parsed.hostname
            except ValueError:
                continue
            if parsed.scheme != "https" or not host or not hit.get("title"):
                continue
            slug = parsed.path.strip("/").split("/")[0]
            if host in ATS_HOSTS and re.fullmatch(r"[\w-]{1,100}", slug, re.ASCII):
                tenants.add((ATS_HOSTS[host], slug))
            posts.append(RawJobPost(source_channel=f"index:{host}", title=hit["title"],
                                    company=hit.get("company_name") or "", location=hit.get("location") or "",
                                    source_url=url, description=hit.get("description") or ""))
    return posts, tenants


def hiring_posts(payload: dict) -> list[RawJobPost]:
    posts = []
    for item in payload.get("organic_results", []):
        link = (item.get("link") or "").split("?")[0].split("#")[0]
        if not re.match(r"^https://(?:[a-z]+\.)?linkedin\.com/posts/[^/]+", link, re.I):
            continue
        title, text = item.get("title") or "", item.get("snippet") or ""
        evidence = f"{title} {text}"
        if not re.search(r"\b(founder|engineering manager|recruiter|talent acquisition|cofounder)\b", evidence, re.I):
            continue
        if not re.search(r"\b(hiring|join (our|my) team|open positions?)\b", evidence, re.I):
            continue
        if re.search(r"\b(not hiring|no longer hiring|position filled|applications closed)\b", evidence, re.I):
            continue
        posts.append(RawJobPost(source_channel="hidden:linkedin", source_type="LINKEDIN_URL",
                                source_url=link, title=title[:200], description=text[:1500], location=""))
    return posts


def discover_index() -> tuple[list[RawJobPost], set[tuple[str, str]]]:
    key = os.getenv("SERPAPI_API_KEY")
    posts, tenants = [], set()
    if not key:
        return posts, tenants
    queries = _load_queries_config()
    with httpx.Client(timeout=15) as client:
        for query in rotating_window(queries["fresher_junior_queries"] + queries["mid_level_queries"], 2):
            try:
                response = client.get("https://serpapi.com/search.json", params={
                    "engine": "google_jobs", "q": query, "location": "India", "gl": "in", "api_key": key,
                })
                response.raise_for_status()
                payload = response.json()
                if "error" in payload:
                    logger.warning("Jobs index reported an error for %s", query)
                    continue
                found, employers = parse_index(payload)
                posts.extend(found)
                tenants.update(employers)
            except (httpx.HTTPError, ValueError):
                logger.warning("Jobs index unavailable for %s", query)
        role = rotating_window(queries["fresher_junior_queries"], 1)[0]
        try:
            response = client.get("https://serpapi.com/search.json", params={
                "engine": "google", "gl": "in", "api_key": key, "tbs": "qdr:w",
                "q": 'site:linkedin.com/posts/ ("founder" OR "engineering manager" OR "recruiter") '
                     '("hiring" OR "join our team") India ' + role,
            })
            response.raise_for_status()
            posts.extend(hiring_posts(response.json()))
        except (httpx.HTTPError, ValueError):
            logger.warning("Public hiring post index unavailable")
        for domain in rotating_window(PORTAL_DOMAINS, 3):
            try:
                response = client.get("https://serpapi.com/search.json", params={
                    "engine": "google", "q": f"site:{domain} {role} India hiring", "gl": "in", "api_key": key,
                })
                response.raise_for_status()
                payload = response.json()
                if "error" in payload:
                    logger.warning("Portal index reported an error for %s", domain)
                else:
                    posts.extend(parse_portal_results(payload, domain))
            except (httpx.HTTPError, ValueError):
                logger.warning("Portal index unavailable for %s", domain)
    return posts, tenants
