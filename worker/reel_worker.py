from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from bs4 import BeautifulSoup
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from worker.catalogue import exclusion
from worker.db import WorkerDB
from worker.crawlers.shared_jobs import lookup_shared_job, public_page, stated_deadline
from worker.models import CanonicalJob, EnrichedJobMetadata, RawJobPost
from worker.pipeline.dedup import city_bucket, compute_dedup_hash, compute_dedupe_key
from worker.pipeline.deterministic_parser import clean_apply_url, deterministic_parse, extract_canonical_skills
from worker.pipeline.embedder import build_job_embedding_text, embed_canonical_jobs
from worker.pipeline.llm_enricher import SYSTEM_PROMPT, _extract_json_block, enrich_with_llm

logger = logging.getLogger(__name__)
MAX_MEDIA_BYTES = 12 * 1024 * 1024

try:
    import truststore
    truststore.inject_into_ssl()
except Exception:
    pass


def decrypt_user_gemini_key(encrypted_payload: str | None) -> str:
    server_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not encrypted_payload:
        return server_key
    hex_key = (os.environ.get("ENCRYPTION_KEY") or "").strip()
    if len(hex_key) != 64:
        return server_key
    try:
        iv_b64, tag_b64, cipher_b64 = encrypted_payload.split(":", 2)
        iv = base64.b64decode(iv_b64)
        tag = base64.b64decode(tag_b64)
        ciphertext = base64.b64decode(cipher_b64)
        aesgcm = AESGCM(bytes.fromhex(hex_key))
        return aesgcm.decrypt(iv, ciphertext + tag, None).decode("utf-8").strip() or server_key
    except Exception:
        return server_key


def _canonicalize_social_url(raw_url: str) -> str:
    try:
        u = urlparse(raw_url)
        host = (u.hostname or "").lower()
        if host in ("instagr.am", "m.instagram.com", "instagram.com"):
            u = u._replace(netloc="www.instagram.com")
        if "instagram.com" in (u.hostname or "").lower():
            path = re.sub(r"^/reels/", "/reel/", u.path, flags=re.I)
            if re.match(r"^/(?:reel|p|tv)/[A-Za-z0-9_-]+", path, re.I):
                u = u._replace(path=path, query="", fragment="")
        return u.geturl()
    except Exception:
        return raw_url


def _unwrap_bio_redirect(url: str) -> str:
    try:
        u = urlparse(url)
        if (u.hostname or "").lower().endswith(("l.instagram.com", "l.facebook.com")):
            target = parse_qs(u.query).get("u", [""])[0]
            if target.startswith(("http://", "https://")):
                return target
    except Exception:
        pass
    return url


def _crawl_external_caption_links(text: str) -> str:
    urls = re.findall(r"https?://[^\s<>)\"']+", text or "")
    snippets: list[str] = []
    seen: set[str] = set()
    for raw in urls:
        cleaned = _unwrap_bio_redirect(raw.rstrip(".,;:!?)\"'"))
        host = (urlparse(cleaned).hostname or "").lower()
        if not cleaned or cleaned in seen or any(s in host for s in ("instagram.com", "cdninstagram.com", "fbcdn.net", "t.me")):
            continue
        seen.add(cleaned)
        try:
            fetched = public_page(cleaned)
            if fetched:
                final, html = fetched
                soup = BeautifulSoup(html[:250_000], "lxml")
                links = [
                    f"- {a.get_text(' ', strip=True)[:80] or 'Link'}: {_unwrap_bio_redirect(str(a['href']))}"
                    for a in soup.select("a[href]")
                    if str(a["href"]).startswith(("http://", "https://"))
                ][:12]
                body = soup.get_text(" ", strip=True)[:1500]
                snippets.append(f"Linked page ({final}):\n{body}\n" + "\n".join(links))
        except Exception:
            pass
        if len(snippets) >= 2:
            break
    return "\n\n".join(snippets)


def _extract_media_with_ytdlp(url: str) -> tuple[str, bytes | None, str]:
    with tempfile.TemporaryDirectory(prefix="refill-ytdlp-") as tmpdir:
        out_tpl = str(Path(tmpdir) / "%(id)s.%(ext)s")
        cmd = [
            sys.executable, "-m", "yt_dlp",
            "--no-playlist",
            "--no-warnings",
            "--write-info-json",
            "--max-filesize", "12M",
            "-f", "mp4[filesize<=12M]/best[ext=mp4][height<=720]/best[ext=mp4]/best",
            "-o", out_tpl,
            url,
        ]
        try:
            subprocess.run(cmd, cwd=tmpdir, capture_output=True, text=True, timeout=45, check=False)
        except Exception as exc:
            logger.warning("yt-dlp failed: %s", exc)
            return "", None, "error"

        caption = ""
        video_bytes: bytes | None = None
        mime = ""
        for p in Path(tmpdir).iterdir():
            if p.name.endswith(".info.json"):
                try:
                    info = json.loads(p.read_text(encoding="utf-8", errors="ignore"))
                    caption = "\n".join(
                        str(info.get(k) or "").strip()
                        for k in ("uploader", "title", "description")
                        if info.get(k)
                    ).strip()
                except Exception:
                    pass
            elif p.suffix.lower() in (".mp4", ".mov", ".webm") and p.stat().st_size <= MAX_MEDIA_BYTES:
                data = p.read_bytes()
                if len(data) >= 12:
                    video_bytes = data
                    mime = "video/mp4"
        return caption, video_bytes, mime


def _extract_gemini_multimodal(api_key: str, text_prompt: str, media_bytes: bytes | None, mime: str) -> EnrichedJobMetadata | None:
    if not api_key:
        return None
    parts: list[dict[str, Any]] = []
    if text_prompt:
        parts.append({"text": text_prompt[:6000]})
    if media_bytes and mime:
        parts.append({"inlineData": {"mimeType": mime, "data": base64.b64encode(media_bytes).decode("ascii")}})
    if not parts:
        return None

    model = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
    for candidate_model in (model, "gemini-3.1-flash-lite"):
        try:
            res = httpx.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{candidate_model}:generateContent",
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                timeout=45.0,
                json={
                    "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT + " Output is_valid_job_post=true even for brief captions if any hiring intent exists."}]},
                    "contents": [{"role": "user", "parts": parts}],
                    "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
                },
            )
            if res.status_code == 200:
                raw_text = res.json()["candidates"][0]["content"]["parts"][0]["text"]
                return EnrichedJobMetadata.model_validate(_extract_json_block(raw_text))
        except Exception as exc:
            logger.warning("Reel multimodal Gemini error (%s): %s", candidate_model, exc)
    return None


def process_ingestion_task(db: WorkerDB, task: dict[str, Any]) -> str | None:
    payload = task["payload"]
    user_id = task["user_id"]
    raw_url = str(payload.get("url") or "").strip()
    supplied_text = str(payload.get("text") or "").strip()
    canonical_url = _canonicalize_social_url(raw_url) if raw_url else ""

    ctx = db.get_user_ai_context(user_id)
    api_key = decrypt_user_gemini_key(ctx.get("gemini_api_key_enc"))

    yt_caption, video_bytes, video_mime = ("", None, "")
    if canonical_url:
        yt_caption, video_bytes, video_mime = _extract_media_with_ytdlp(canonical_url)

    combined_text = "\n\n".join(p for p in [supplied_text, yt_caption] if p).strip()
    if combined_text:
        linked_info = _crawl_external_caption_links(combined_text)
        if linked_info:
            combined_text = combined_text + "\n\n" + linked_info

    host = (urlparse(canonical_url).hostname or "").lower() if canonical_url else ""
    source_type = (
        "INSTAGRAM_REEL" if "instagram.com" in host
        else "TELEGRAM_POST" if host == "t.me"
        else "LINKEDIN_URL" if "linkedin.com" in host
        else "MANUAL"
    )
    raw = RawJobPost(
        source_channel=f"async:{source_type.lower()}",
        source_type=source_type,
        company="Instagram Reel" if source_type == "INSTAGRAM_REEL" else "Shared Post",
        title="Saved Hiring Post",
        apply_url="",
        source_url=canonical_url or None,
        location="India",
        description=combined_text or canonical_url,
        requires_llm=True,
    )

    det_meta = deterministic_parse(raw)
    if video_bytes or combined_text.replace(raw_url, "").strip():
        llm_meta = _extract_gemini_multimodal(
            api_key,
            f"Source URL: {canonical_url}\nContent:\n{combined_text}",
            video_bytes if len(combined_text) < 120 else None,
            video_mime,
        )
        meta = llm_meta or enrich_with_llm(raw, det_meta)
    else:
        meta = det_meta
        meta.concise_summary = "Saved the original link. Add the caption in Social leads to extract hiring details."

    company = (meta.company or det_meta.company or "Instagram Reel")[:120]
    role = (meta.normalized_role or det_meta.normalized_role or "Saved Hiring Reel")[:140]
    apply_url = clean_apply_url(meta.clean_apply_url or det_meta.clean_apply_url or "")
    if company in ("Instagram Reel", "Shared Post"):
        employer = re.search(r"(?:^|\n)\s*(?:company\s*:\s*)?([\w&. -]{2,75}?)(?: is hiring|\s+hiring|\nrole:)", combined_text, re.I)
        if employer:
            company = employer[1].strip()
    if role in ("Saved Hiring Post", "Saved Hiring Reel"):
        opening = re.search(r"(?:hiring|role:|position:)\s+(?:an? )?([\w/+ .-]{3,80}?)(?:\s+(?:at|in|for)\b|[,!.\n]|$)", combined_text, re.I)
        if opening:
            role = opening[1].strip()

    cities = meta.india_cities or det_meta.india_cities
    listing = lookup_shared_job(company, role, combined_text, apply_url, cities)
    deadline = stated_deadline(combined_text)
    skills = meta.required_skills or extract_canonical_skills([], combined_text)
    if listing:
        details = deterministic_parse(listing)
        company = listing.company
        role = listing.title[:140] if listing.source_channel != "web" else role
        apply_url = listing.apply_url
        deadline = listing.deadline or deadline
        cities = details.india_cities or cities
        skills = list(dict.fromkeys(details.required_skills + skills))
        for field in ("min_years_exp", "max_years_exp", "experience_level", "salary_min_lpa", "salary_max_lpa"):
            value = getattr(details, field)
            if value is not None:
                setattr(meta, field, value)
        if details.work_mode != "UNKNOWN":
            meta.work_mode = details.work_mode
        meta.concise_summary = details.concise_summary or meta.concise_summary
        combined_text = f"{combined_text[:8000]}\n\nVerified listing: {apply_url}\n{listing.description[:16000]}"
    elif apply_url not in combined_text:
        apply_url = ""
    bucket = city_bucket(cities, ", ".join(cities) or "India", meta.work_mode)
    dedup_hash = compute_dedup_hash(company, role, bucket)
    dedupe_key = compute_dedupe_key(company, role, canonical_url or apply_url or dedup_hash)

    job = CanonicalJob(
        dedup_hash=dedup_hash,
        dedupe_key=dedupe_key,
        source_type=source_type,
        source_channel=f"user-task:{task['id']}",
        company=company,
        role=role,
        normalized_role=role,
        location=", ".join(cities) or (listing and listing.location) or "India",
        work_mode=meta.work_mode,
        experience_level=meta.experience_level or "UNKNOWN",
        min_years_exp=meta.min_years_exp,
        max_years_exp=meta.max_years_exp,
        salary_min_lpa=meta.salary_min_lpa,
        salary_max_lpa=meta.salary_max_lpa,
        skills=skills,
        summary=meta.concise_summary or combined_text[:320],
        raw_source_text=combined_text[:25000],
        deadline=deadline,
        compensation=listing.compensation if listing else None,
        eligibility=listing.eligibility if listing else None,
        posted_at=listing.posted_at if listing else None,
        apply_url=apply_url,
        source_url=canonical_url or None,
        is_india_eligible=meta.is_india_eligible,
        india_cities=cities,
    )
    if exclusion(job.role, job.min_years_exp, job.experience_level, job.experience_text,
                 job.eligibility, job.raw_source_text, job.summary):
        db.fail_ingestion_task(task["id"], task["attempts"],
                               "Only technical roles requiring at most 3 years are accepted.", terminal=True)
        return None
    job.embedding_text = build_job_embedding_text(job)
    embed_canonical_jobs([job], api_key=api_key or None)

    # The API checks eligibility against the current profile on read and sync.
    match_score = 0
    match_reason = "Reel saved. Eligibility check pending."
    name = ctx.get("user_name") or "Candidate"
    draft = {
        "subject": f"Interest in the {role} role at {company}",
        "body": f"Hi {company} team,\n\nI'm interested in the {role} opening.\n\nBest,\n{name}",
        "referral": f"Hi! I saw the {role} role at {company} and would appreciate connecting.",
    }
    return db.save_ingestion_result(task, job, match_score, match_reason, draft)


async def run_reel_worker(once: bool = False, poll_interval_sec: float = 3.0, drain: bool = False) -> int:
    db = WorkerDB()
    processed = 0
    failed = 0
    try:
        while True:
            task = db.claim_ingestion_task()
            if task is None:
                if drain and failed:
                    raise RuntimeError(f"{failed} reel task(s) exhausted their retries.")
                if once or drain:
                    return processed
                await asyncio.sleep(poll_interval_sec)
                continue

            try:
                await asyncio.to_thread(process_ingestion_task, db, task)
                processed += 1
            except Exception as exc:
                logger.exception("IngestionTask %s failed: %s", task["id"], exc)
                db.fail_ingestion_task(task["id"], task["attempts"], str(exc))
                if task["attempts"] >= task["max_attempts"]:
                    failed += 1

            if once:
                return processed
    finally:
        db.close()
