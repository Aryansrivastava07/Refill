"""Resolve a shared opportunity against the contents of public job pages."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import ipaddress
import re
import socket
from urllib.parse import parse_qs, urljoin, urlsplit

from bs4 import BeautifulSoup
import httpx

from worker.crawlers.company_sites import parse_job_page
from worker.models import RawJobPost, application_deadline
from worker.pipeline.dedup import normalize_company, normalize_title
from worker.pipeline.deterministic_parser import clean_apply_url, extract_india_cities


def public_page(url: str) -> tuple[str, str] | None:
    """Limit response sizes and check the destination again on every redirect."""
    try:
        for _ in range(4):
            u = urlsplit(url)
            if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password or u.port not in (None, 80, 443):
                return None
            addresses = socket.getaddrinfo(u.hostname, u.port or 443, type=socket.SOCK_STREAM)
            if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
                return None
            with httpx.stream("GET", url, timeout=6, follow_redirects=False, headers={"User-Agent": "Mozilla/5.0"}) as res:
                if res.is_redirect and res.headers.get("location"):
                    url = urljoin(url, res.headers["location"])
                    continue
                if res.status_code != 200 or "html" not in res.headers.get("content-type", "").lower():
                    return None
                data = bytearray()
                for chunk in res.iter_bytes(16384):
                    data.extend(chunk)
                    if len(data) >= 512_000:
                        break
                return url, data.decode("utf-8", errors="replace")
    except (OSError, ValueError, httpx.HTTPError):
        return None
    return None


def stated_deadline(text: str) -> datetime | None:
    match = re.search(
        r"\b(?:deadline|apply (?:by|before|until|till)|last date(?: to apply)?|applications? close|closing date)"
        r"\s*(?:is\s*)?[:–-]?\s*(\d{4}-\d\d-\d\d|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,2}\s+\w+\s+\d{4}|\w+ \d{1,2},? \d{4})",
        text, re.I)
    if not match:
        return None
    value = match[1].replace(",", "").replace("/", "-")
    for fmt in ("%d-%m-%Y", "%d %B %Y", "%d %b %Y", "%B %d %Y", "%b %d %Y"):
        try:
            return application_deadline(datetime.strptime(value, fmt).date().isoformat())
        except ValueError:
            continue
    return application_deadline(value)


def lookup_shared_job(company: str, role: str, text: str, extracted: str, cities: list[str]) -> RawJobPost | None:
    named = company.lower() not in ("", "shared post", "instagram reel", "employer", "forwarded clip")
    titled = role.lower() not in ("", "saved hiring post", "saved hiring reel")
    direct = [clean_apply_url(link.rstrip(".,;!")) for link in re.findall(r'https?://[^\s<>)"\]]+', text)]
    direct = list(dict.fromkeys(filter(None, [*direct, clean_apply_url(extracted)])))[:2]
    hits = []
    if named and titled and not re.search(r"@|https?:", company + role):
        try:
            res = httpx.get("https://html.duckduckgo.com/html/", params={"q": f'"{company}" "{role}" careers apply'},
                            timeout=6, headers={"User-Agent": "Mozilla/5.0"})
            for link in BeautifulSoup(res.text[:300000], "html.parser").select("a.result__a[href]"):
                href = str(link["href"])
                target = clean_apply_url(parse_qs(urlsplit(href).query).get("uddg", [href])[0])
                if target and target not in hits + direct:
                    hits.append(target)
                if len(hits) >= 4:
                    break
        except (httpx.HTTPError, ValueError):
            pass

    def inspect(url):
        fetched = public_page(url)
        if not fetched or not clean_apply_url(fetched[0]):
            return None
        final, html = fetched
        jobs = parse_job_page(final, html, shared=True)
        if len(jobs) > 1:
            return None
        if jobs:
            job = jobs[0]
        else:
            soup = BeautifulSoup(html, "html.parser")
            title = " ".join(h.get_text(" ", strip=True) for h in soup.select("title, h1"))
            body = soup.get_text(" ", strip=True)
            if not named or not titled or not re.search(r"\b(apply|responsibilities|qualifications)\b", body, re.I):
                return None
            if not re.search(r"\b" + re.escape(company) + r"\b", title, re.I):
                return None
            if not re.search(r"jobs?|careers?|positions?|apply|greenhouse|lever|ashby", final, re.I):
                return None
            job = RawJobPost(source_channel="web", company=company, title=title, apply_url=final, description=body[:12000], location="")
        if named and normalize_company(job.company) != normalize_company(company):
            return None
        if titled and not set(normalize_title(role).split()).issubset(normalize_title(job.title).split()):
            return None
        if url not in direct and re.search(r"\b(senior|staff|intern|junior|lead|principal)\b", job.title, re.I) and not re.search(r"\b(senior|staff|intern|junior|lead|principal)\b", role, re.I):
            return None
        found, _ = extract_india_cities(job.location, "")
        if cities and found and not set(cities).intersection(found):
            return None
        job.deadline = job.deadline or stated_deadline(job.description)
        return job

    if direct or hits:
        with ThreadPoolExecutor(max_workers=5) as pool:
            futures = [pool.submit(inspect, url) for url in direct + hits]
            for future in futures:
                try:
                    result = future.result()
                    if result:
                        return result
                except (ValueError, TypeError, AttributeError):
                    continue
    return None
