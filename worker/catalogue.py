"""Use the same admission rules for crawling, reel ingestion and catalogue cleanup."""
import json
import re
import unicodedata
from pathlib import Path

RULES = json.loads((Path(__file__).parent / "config/catalogue.json").read_text(encoding="utf-8"))
CAP = RULES["maximumRequiredYears"]
TECH = re.compile("|".join(RULES["technical"]), re.I)
BLOCKED = re.compile(RULES["nontechnical"], re.I)
SENIOR = re.compile(RULES["senior"], re.I)
DURATION = re.compile(RULES["experience"], re.I)
OPTIONAL = re.compile(RULES["preferred"], re.I)
REQUIRED = re.compile(RULES["required"], re.I)


def exclusion(role, minimum=None, level=None, experience=None, *details):
    title = re.sub(r"[-_/.\s–—]+", " ", unicodedata.normalize("NFKC", role)).strip()
    if BLOCKED.search(title) or not TECH.search(title):
        return "outside_tech"
    for text in (role, experience, *details):
        if not text:
            continue
        clean = re.sub(r"&(?:ndash|mdash);", "-", text, flags=re.I)
        clean = re.sub(r"&nbsp;|<[^>]+>", " ", clean, flags=re.I)
        for line in re.split(r"[\n;!?]|(?<!\d)\.\s+|,\s+(?=\D*\d)", clean):
            if OPTIONAL.search(line):
                continue
            for match in DURATION.finditer(line):
                qualifier = (match[1] or "").lower()
                if qualifier.startswith(("up to", "at most", "max", "no more")):
                    continue
                if text not in (role, experience) and not REQUIRED.search(line) and "+" not in match[0]:
                    continue
                years = float(match[2])
                if qualifier in ("more than", "over") and years >= CAP:
                    return "experience"
                minimum = max(minimum or 0, years)
    if minimum is not None:
        return "experience" if minimum > CAP else None
    if SENIOR.search(title) or level in ("SENIOR", "STAFF"):
        return "seniority_unknown"
    return None


def rejected_post(raw, meta=None):
    minimum = meta.min_years_exp if meta and meta.min_years_exp is not None else raw.min_years_exp
    level = meta.experience_level if meta and meta.experience_level else raw.experience_level
    return exclusion(raw.title, minimum, level, None, raw.eligibility, raw.description,
                     meta.concise_summary if meta else None)
