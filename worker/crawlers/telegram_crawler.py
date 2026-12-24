from __future__ import annotations

import ipaddress
import json
import logging
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qs, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from worker.models import RawJobPost

logger = logging.getLogger(__name__)
CHANNELS_PATH = Path(__file__).resolve().parent.parent / "config" / "telegram_channels.json"

SPAM_PATTERNS = re.compile(
    r"\b(?:buy course|enroll now for just|dm for paid|join our whatsapp|paid promotion|refer\s*&\s*earn|get certificate only|limited seats course|use coupon|udemy free coupon|add promo code|promo code|plans and billing)\b|\bget free\b.{0,40}\b(?:pro|subscription|trial)\b",
    re.I,
)
EMAIL_REGEX = re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", re.I)
URL_REGEX = re.compile(r"https?://[^\s<>)\"']+", re.I)
SHORTENER_HOSTS = ("bit.ly", "tinyurl.com", "lnkd.in", "t.co", "rb.gy", "ow.ly", "shorturl.at", "cutt.ly", "l.instagram.com")


def load_telegram_channels() -> list[str]:
    base = [c["username"] for c in json.loads(CHANNELS_PATH.read_text(encoding="utf-8")) if c.get("username")]
    override = (os.environ.get("TELEGRAM_JOB_CHANNELS") or "").strip()
    if override:
        custom = [c.strip().lstrip("@") for c in override.split(",") if c.strip()]
        return list(dict.fromkeys(custom + base))
    return base


def _is_public_http_url(raw: str) -> bool:
    try:
        u = urlparse(raw)
        if u.scheme not in ("http", "https") or not u.netloc or u.username or u.password:
            return False
        host = (u.hostname or "").lower()
        if host in ("localhost", "") or host.endswith((".local", ".internal")):
            return False
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                return False
        except ValueError:
            pass
        return True
    except Exception:
        return False


def _is_telegram_internal(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
        return host in ("t.me", "telegram.me", "telegram.dog") or host.endswith(".t.me")
    except Exception:
        return True


def _is_shortener(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return any(host == d or host.endswith("." + d) for d in SHORTENER_HOSTS)


def _is_community_invite(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return any(host == d or host.endswith("." + d) for d in ("whatsapp.com", "chat.whatsapp.com", "discord.gg", "discord.com"))


def _unwrap_query_wrapper(url: str) -> str | None:
    u = urlparse(url)
    host = (u.hostname or "").lower()
    qs = parse_qs(u.query)
    if host.endswith(("l.instagram.com", "l.facebook.com", "redirect.viglink.com")):
        return qs.get("u", [""])[0] or None
    if host.endswith(("google.com", "google.co.in")) and u.path == "/url":
        return qs.get("q", [""])[0] or qs.get("url", [""])[0] or None
    return None


def unwrap_redirect_url(
    url: str,
    client: httpx.Client | None = None,
    cache: dict[str, str] | None = None,
) -> str:
    if cache is not None and url in cache:
        return cache[url]
    if not _is_public_http_url(url):
        if cache is not None:
            cache[url] = ""
        return ""

    cur = url
    for _ in range(3):
        unwrapped = _unwrap_query_wrapper(cur)
        if unwrapped and _is_public_http_url(unwrapped):
            cur = unwrapped
            continue
        break

    if client is not None:
        for _ in range(3):
            if not _is_shortener(cur):
                break
            try:
                res = client.head(cur, follow_redirects=False, timeout=2.5)
                loc = res.headers.get("location")
                if not loc:
                    break
                nxt = urljoin(cur, loc.strip())
                if not _is_public_http_url(nxt) or _is_telegram_internal(nxt):
                    cur = ""
                    break
                cur = _unwrap_query_wrapper(nxt) or nxt
                if not _is_public_http_url(cur):
                    cur = ""
                    break
            except Exception:
                break

    final = "" if (not cur or _is_telegram_internal(cur)) else cur
    if cache is not None:
        cache[url] = final
    return final


def is_telegram_spam(text: str, external_urls: list[str], emails: list[str]) -> bool:
    if not external_urls and not emails:
        return True
    if SPAM_PATTERNS.search(text):
        return True
    return len(text.strip()) < 25


def _guess_title_and_company(text: str, channel: str) -> tuple[str, str]:
    lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines() if line.strip()]
    first = lines[0] if lines else f"Hiring update from @{channel}"
    company_match = (
        re.search(
            r"\bcompany\s*(?:name)?\s*[:\-]\s*([A-Za-z0-9&.\- ]{2,50}?)(?=\s+\b(?:role|position|profile|opening|batch|link|location|ctc|salary|apply|eligibility)\b|\n|$)",
            text,
            re.I,
        )
        or re.search(r"\b(?:at|@)\s+([A-Z][A-Za-z0-9&.\- ]{1,40})(?=[,\n.|]|$|\s+(?:is|for|in)\b)", first)
        or re.search(r"^([A-Z][A-Za-z0-9&.\- ]{1,40})\s+is\s+hiring\b", first, re.I)
    )
    role_match = (
        re.search(
            r"\b(?:role|position|profile|opening)\s*[:\-]\s*([^\n|]{2,80}?)(?=\s+\b(?:batch|link|location|ctc|salary|apply|eligibility|experience)\b|\n|$)",
            text,
            re.I,
        )
        or re.search(r"\bhiring\s+(?:for\s+|a\s+|an\s+)?([^\n|]{3,75})", first, re.I)
    )
    company = (company_match.group(1).strip() if company_match else "") or f"@{channel}"
    role = (role_match.group(1).strip() if role_match else first[:90])
    return role[:140], company[:100]


def parse_telegram_channel_html(
    channel: str,
    html: str,
    last_cursor: int = 0,
    resolve_redirects: bool = True,
    client: httpx.Client | None = None,
    redirect_cache: dict[str, str] | None = None,
) -> tuple[list[RawJobPost], int]:
    soup = BeautifulSoup(html, "lxml")
    posts: list[RawJobPost] = []
    highest_id = last_cursor

    for div in soup.select("div.tgme_widget_message"):
        data_post = div.get("data-post") or ""
        if "/" not in str(data_post):
            continue
        try:
            msg_id = int(str(data_post).rsplit("/", 1)[-1])
        except ValueError:
            continue

        if msg_id <= last_cursor:
            continue
        highest_id = max(highest_id, msg_id)

        text_el = div.select_one(".tgme_widget_message_text")
        if not text_el:
            continue
        raw_text = text_el.get_text("\n", strip=True)

        raw_links: list[str] = []
        for a in text_el.select("a[href]"):
            href = str(a.get("href") or "").strip()
            if href and _is_public_http_url(href) and not _is_telegram_internal(href):
                raw_links.append(href)
        for m in URL_REGEX.findall(raw_text):
            cleaned = m.rstrip(".,;:!?)\"'")
            if _is_public_http_url(cleaned) and not _is_telegram_internal(cleaned) and cleaned not in raw_links:
                raw_links.append(cleaned)

        emails = EMAIL_REGEX.findall(raw_text)
        if is_telegram_spam(raw_text, raw_links, emails):
            continue

        # Check direct non-shortener links first so we avoid extra network hops when an ATS/career link is already present.
        ordered_links = sorted(
            raw_links,
            key=lambda u: (_is_community_invite(u), _is_shortener(u)),
        )
        external_apply = ""
        for u in ordered_links:
            resolved = unwrap_redirect_url(
                u,
                client if resolve_redirects else None,
                redirect_cache,
            )
            if resolved and not _is_telegram_internal(resolved) and not _is_community_invite(resolved):
                external_apply = resolved
                break
        if not external_apply and not emails:
            continue

        source_url = f"https://t.me/{channel}/{msg_id}"
        time_el = div.select_one("time[datetime]")
        posted_at = None
        if time_el and time_el.get("datetime"):
            try:
                posted_at = datetime.fromisoformat(str(time_el["datetime"]).replace("Z", "+00:00"))
                if posted_at.tzinfo is None:
                    posted_at = posted_at.replace(tzinfo=timezone.utc)
            except ValueError:
                posted_at = None

        role, company = _guess_title_and_company(raw_text, channel)
        posts.append(
            RawJobPost(
                source_channel=f"telegram:{channel}",
                source_type="TELEGRAM_POST",
                board_key=f"telegram/{channel}",
                attribution=f"Telegram @{channel}",
                company=company,
                title=role,
                apply_url=external_apply,  # Strict separation: NEVER a t.me link
                source_url=source_url,
                location="India",
                description=raw_text,
                posted_at=posted_at,
                recruiter_email=emails[0] if emails else None,
                requires_llm=True,
            )
        )
    return posts, highest_id


def crawl_telegram_channels(
    get_watermark: Callable[[str], int] | None = None,
    set_watermark: Callable[[str, int], None] | None = None,
    dry_run: bool = False,
) -> list[RawJobPost]:
    channels = load_telegram_channels()
    out: list[RawJobPost] = []
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"}

    redirect_cache: dict[str, str] = {}
    with httpx.Client(timeout=8.0, follow_redirects=True, headers=headers) as client:
        for ch in channels:
            wm_key = f"telegram:{ch}"
            last_cursor = get_watermark(wm_key) if get_watermark else 0
            try:
                res = client.get(f"https://t.me/s/{ch}")
                if res.status_code != 200:
                    continue
                batch, new_cursor = parse_telegram_channel_html(
                    ch,
                    res.text,
                    last_cursor=last_cursor,
                    resolve_redirects=True,
                    client=client,
                    redirect_cache=redirect_cache,
                )
                out.extend(batch)
                if not dry_run and set_watermark and new_cursor > last_cursor:
                    set_watermark(wm_key, new_cursor)
            except Exception as exc:
                logger.warning("Telegram channel %s crawl skipped: %s", ch, exc)
    return out
