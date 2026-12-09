from __future__ import annotations

import html
import re
from worker.models import EnrichedJobMetadata, ExperienceTier, RawJobPost, WorkModeType

CITY_ALIASES: dict[str, str] = {
    "bengaluru": "Bengaluru",
    "bangalore": "Bengaluru",
    "blr": "Bengaluru",
    "mumbai": "Mumbai",
    "navi mumbai": "Mumbai",
    "thane": "Mumbai",
    "delhi": "Delhi",
    "new delhi": "Delhi",
    "ncr": "Delhi NCR",
    "delhi ncr": "Delhi NCR",
    "gurgaon": "Gurugram",
    "gurugram": "Gurugram",
    "noida": "Noida",
    "greater noida": "Noida",
    "hyderabad": "Hyderabad",
    "secunderabad": "Hyderabad",
    "pune": "Pune",
    "chennai": "Chennai",
    "kolkata": "Kolkata",
    "ahmedabad": "Ahmedabad",
    "jaipur": "Jaipur",
    "chandigarh": "Chandigarh",
    "kochi": "Kochi",
    "cochin": "Kochi",
    "indore": "Indore",
    "coimbatore": "Coimbatore",
    "thiruvananthapuram": "Thiruvananthapuram",
    "trivandrum": "Thiruvananthapuram",
}

TECH_SKILLS = [
    "react native", "spring boot", "next.js", "node.js", "tailwind css",
    "python", "typescript", "javascript", "react", "angular", "vue", "svelte",
    "java", "go", "golang", "rust", "c++", "ruby", "rails", "php", "laravel",
    "kotlin", "swift", "flutter", "django", "fastapi", "flask", "express",
    "graphql", "rest", "html", "css", "redux", "sql", "postgresql", "mysql",
    "sqlite", "mongodb", "redis", "kafka", "rabbitmq", "docker", "kubernetes",
    "terraform", "aws", "gcp", "azure", "linux", "git", "playwright", "cypress",
    "jest", "pytorch", "tensorflow", "langchain", "rag", "pgvector", "figma",
]

SOCIAL_NON_APPLY_HOSTS = (
    "t.me", "telegram.me", "instagram.com", "instagr.am",
    "facebook.com", "fb.watch", "x.com", "twitter.com", "youtube.com", "youtu.be",
)

EXCLUDE_INDIA_RE = re.compile(
    r"\b(?:excluding|except|outside|not available in|not open to|no)\s+india\b|\b(?:us|usa|u\.s\.|uk|eu|europe|canada|americas|latam|emea)\s+only\b",
    re.I,
)
FOREIGN_CITY_RE = re.compile(
    r"\b(?:san francisco|new york|nyc|seattle|austin|boston|chicago|los angeles|palo alto|london|berlin|munich|paris|amsterdam|dublin|toronto|vancouver|sydney|melbourne|tokyo|united states|usa|united kingdom|germany)\b",
    re.I,
)
WORLDWIDE_RE = re.compile(r"\b(?:worldwide|anywhere|global|apac remote)\b", re.I)

EXP_RANGE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*\+?\s*(?:yrs?|years?)", re.I)
EXP_PLUS_RE = re.compile(r"(\d+(?:\.\d+)?)\s*\+\s*(?:yrs?|years?)", re.I)
EXP_SINGLE_RE = re.compile(
    r"\b(?:at\s+least|minimum(?:\s+of)?|min\.?)?\s*(\d+(?:\.\d+)?)\+?\s*(?:yrs?|years?)(?:\s+of)?(?:\s+[a-z]+){0,2}\s*(?:experience|exp)\b",
    re.I,
)

BATCH_YEAR_RE = re.compile(r"\b(?:202[4-7])\s*(?:batch|passout|graduates?|grads?)\b", re.I)
LPA_RANGE_RE = re.compile(r"(?:₹|INR|Rs\.?)?\s*(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*(?:LPA|Lacs?\s*P\.?A\.?|Lakhs?)", re.I)
LPA_SINGLE_RE = re.compile(r"(?:₹|INR|Rs\.?)?\s*(\d+(?:\.\d+)?)\s*(?:LPA|Lacs?\s*P\.?A\.?)\b", re.I)


def strip_html(raw: str) -> str:
    decoded = html.unescape(raw or "")
    text = re.sub(r"<[^>]+>", " ", decoded)
    return re.sub(r"\s+", " ", text).strip()


def infer_experience_level(
    min_exp: float | None,
    max_exp: float | None,
    text: str,
) -> ExperienceTier | None:
    lower = text.lower()
    if re.search(r"\b(?:intern|internship|trainee)\b", lower):
        return "INTERN"
    if re.search(r"\b(?:fresher|freshers|new\s*grad|entry[\s-]?level)\b", lower) or BATCH_YEAR_RE.search(lower):
        return "FRESHER"
    if re.search(r"\b(?:staff|principal|distinguished)\b", lower):
        return "STAFF"
    if re.search(r"\b(?:sde[\s-]?3|sde[\s-]?iii|senior|sr\.?)\b", lower):
        return "SENIOR"
    if re.search(r"\b(?:sde[\s-]?2|sde[\s-]?ii|mid[\s-]?level)\b", lower):
        return "MID"
    if re.search(r"\b(?:sde[\s-]?1|sde[\s-]?i|junior|jr\.?)\b", lower):
        return "JUNIOR"

    ref = max_exp if max_exp is not None else min_exp
    if ref is None:
        return None
    if min_exp == 0 and ref <= 0.2:
        return "INTERN"
    if ref <= 1.0:
        return "FRESHER"
    if ref <= 3.0:
        return "JUNIOR"
    if ref <= 6.0:
        return "MID"
    if ref <= 10.0:
        return "SENIOR"
    return "STAFF"


def parse_experience_bounds(text: str) -> tuple[float | None, float | None, ExperienceTier | None]:
    clean = strip_html(text)
    min_exp: float | None = None
    max_exp: float | None = None

    m_range = EXP_RANGE_RE.search(clean)
    if m_range:
        min_exp = float(m_range.group(1))
        max_exp = float(m_range.group(2))
    else:
        m_plus = EXP_PLUS_RE.search(clean)
        if m_plus:
            min_exp = float(m_plus.group(1))
            max_exp = min_exp + 2.0 if min_exp < 10 else None
        else:
            m_single = EXP_SINGLE_RE.search(clean)
            if m_single:
                val = float(m_single.group(1))
                min_exp = val
                max_exp = val

    level = infer_experience_level(min_exp, max_exp, clean)
    if level == "INTERN":
        min_exp = 0.0
        max_exp = 0.0 if max_exp is None else max_exp
    elif level == "FRESHER" and min_exp is None:
        min_exp = 0.0
        max_exp = 1.0
    elif level == "JUNIOR" and min_exp is None:
        min_exp = 1.0
        max_exp = 3.0
    elif level == "MID" and min_exp is None:
        min_exp = 3.0
        max_exp = 6.0
    elif level == "SENIOR" and min_exp is None:
        min_exp = 6.0
        max_exp = 10.0
    elif level == "STAFF" and min_exp is None:
        min_exp = 10.0
        max_exp = None

    return min_exp, max_exp, level


def parse_lpa_range(text: str) -> tuple[float | None, float | None]:
    m_range = LPA_RANGE_RE.search(text)
    if m_range:
        lo, hi = float(m_range.group(1)), float(m_range.group(2))
        return min(lo, hi), max(lo, hi)
    m_single = LPA_SINGLE_RE.search(text)
    if m_single:
        val = float(m_single.group(1))
        return val, val
    return None, None


def extract_india_cities(location: str, description: str) -> tuple[list[str], bool]:
    combined = f"{location} {description[:1200]}"
    if EXCLUDE_INDIA_RE.search(combined):
        return [], False

    found: list[str] = []
    lower_loc = location.lower()
    lower_comb = combined.lower()
    for token, canonical in CITY_ALIASES.items():
        if re.search(rf"\b{re.escape(token)}\b", lower_comb):
            if canonical not in found:
                found.append(canonical)

    has_india_country = bool(
        re.search(r"\bindia\b|\bpan[\s-]?india\b|(?:,\s*|[-/]\s*)IN\b", location, re.I)
        and not re.search(r"\bindiana(?:polis)?\b", lower_loc)
    )
    is_india = bool(found or has_india_country)
    if not is_india:
        has_foreign = bool(FOREIGN_CITY_RE.search(lower_loc))
        is_worldwide = bool(WORLDWIDE_RE.search(lower_loc))
        if has_foreign and not is_worldwide:
            return [], False
        if not has_foreign and (is_worldwide or "remote" in lower_loc):
            return [], True
    return found, is_india or ("india" in lower_comb and not FOREIGN_CITY_RE.search(lower_loc))


def detect_work_mode(location: str, text: str, explicit: WorkModeType | None = None) -> WorkModeType:
    if explicit and explicit != "UNKNOWN":
        return explicit
    combined = f"{location} {text[:800]}"
    if re.search(r"\b(?:remote|work\s*from\s*home|wfh)\b", combined, re.I):
        return "REMOTE"
    if re.search(r"\bhybrid\b", combined, re.I):
        return "HYBRID"
    if re.search(r"\b(?:onsite|on-site|work\s*from\s*office|in-office)\b", combined, re.I):
        return "ONSITE"
    return "UNKNOWN"


def extract_canonical_skills(explicit: list[str], text: str) -> list[str]:
    seen: list[str] = []
    aliases = {"nodejs": "node.js", "reactjs": "react", "nextjs": "next.js", "postgres": "postgresql", "golang": "go"}
    for s in explicit:
        norm = aliases.get(s.strip().lower(), s.strip().lower())
        if norm and norm not in seen:
            seen.append(norm)
    lower = text.lower()
    for skill in TECH_SKILLS:
        pat = rf"\b{re.escape(skill)}\b" if re.fullmatch(r"[a-z0-9]+", skill) else re.escape(skill)
        if re.search(pat, lower):
            norm = aliases.get(skill, skill)
            if norm not in seen:
                seen.append(norm)
        if len(seen) >= 12:
            break
    return seen[:12]


def clean_apply_url(url: str) -> str:
    candidate = (url or "").strip()
    if not candidate.startswith(("http://", "https://")):
        return ""
    lower = candidate.lower()
    for social in SOCIAL_NON_APPLY_HOSTS:
        if f"://{social}" in lower or f".{social}" in lower:
            return ""
    if "linkedin.com/" in lower and "/jobs" not in lower:
        return ""
    return candidate


def deterministic_parse(raw: RawJobPost) -> EnrichedJobMetadata:
    clean_desc = strip_html(raw.description)
    combined_title_desc = f"{raw.title} {clean_desc}"

    min_exp, max_exp, level = parse_experience_bounds(f"{raw.title} {raw.eligibility or ''} {clean_desc[:4000]}")
    if raw.min_years_exp is not None:
        min_exp = raw.min_years_exp
    if raw.max_years_exp is not None:
        max_exp = raw.max_years_exp
    if raw.experience_level is not None:
        level = raw.experience_level

    cities, is_india = extract_india_cities(raw.location, f"{raw.eligibility or ''} {clean_desc}")
    work_mode = detect_work_mode(raw.location, clean_desc, raw.work_mode)
    skills = extract_canonical_skills(raw.skills, combined_title_desc)
    sal_min, sal_max = parse_lpa_range(f"{raw.compensation or ''} {clean_desc[:4000]}")
    apply_url = clean_apply_url(raw.apply_url)

    normalized_role = re.sub(r"\s*\([^)]*\)\s*", " ", raw.title).strip()
    normalized_role = re.sub(r"\s+", " ", normalized_role)[:140] or None

    summary_base = clean_desc[:280].rsplit(" ", 1)[0] if len(clean_desc) > 280 else clean_desc
    summary = summary_base or f"{raw.title} at {raw.company or 'Employer'} ({raw.location})"

    return EnrichedJobMetadata(
        is_valid_job_post=True,
        company=raw.company.strip() or None,
        normalized_role=normalized_role,
        min_years_exp=min_exp,
        max_years_exp=max_exp,
        experience_level=level,
        required_skills=skills,
        work_mode=work_mode,
        is_india_eligible=is_india,
        india_cities=cities,
        salary_min_lpa=sal_min,
        salary_max_lpa=sal_max,
        clean_apply_url=apply_url or None,
        concise_summary=summary[:300],
    )


def needs_llm_enrichment(raw: RawJobPost, meta: EnrichedJobMetadata) -> bool:
    if raw.requires_llm or raw.source_channel.startswith("telegram:"):
        return True
    if not meta.is_india_eligible and meta.work_mode != "REMOTE":
        return False
    return (
        meta.company is None
        or not meta.normalized_role
        or not meta.clean_apply_url
        or meta.experience_level is None
        or meta.min_years_exp is None
    )
