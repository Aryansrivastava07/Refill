from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal
from pydantic import BaseModel, Field, field_validator

ExperienceTier = Literal["INTERN", "FRESHER", "JUNIOR", "MID", "SENIOR", "STAFF"]
WorkModeType = Literal["REMOTE", "HYBRID", "ONSITE", "UNKNOWN"]


def application_deadline(value: str | None) -> datetime | None:
    """Date-only Indian job listings stay open through the last millisecond of the day."""
    if not value:
        return None
    try:
        text = str(value).strip()
        if len(text) == 10:
            text += "T23:59:59.999+05:30"
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


class RawJobPost(BaseModel):
    source_channel: str
    source_type: Literal["MANUAL", "GREENHOUSE", "LEVER", "ASHBY", "TELEGRAM_POST", "INSTAGRAM_REEL", "LINKEDIN_URL"] = "MANUAL"
    board_key: str | None = None
    attribution: str | None = None
    company: str = ""
    title: str
    apply_url: str = ""
    source_url: str | None = None
    location: str = "India"
    description: str = ""
    posted_at: datetime | None = None
    deadline: datetime | None = None
    skills: list[str] = Field(default_factory=list)
    compensation: str | None = None
    eligibility: str | None = None
    recruiter_email: str | None = None
    min_years_exp: float | None = None
    max_years_exp: float | None = None
    experience_level: ExperienceTier | None = None
    work_mode: WorkModeType | None = None
    requires_llm: bool = False


class EnrichedJobMetadata(BaseModel):
    is_valid_job_post: bool
    company: str | None = None
    normalized_role: str | None = None
    min_years_exp: float | None = None
    max_years_exp: float | None = None
    experience_level: ExperienceTier | None = None
    required_skills: list[str] = Field(default_factory=list)
    work_mode: WorkModeType = "UNKNOWN"
    is_india_eligible: bool = True
    india_cities: list[str] = Field(default_factory=list)
    salary_min_lpa: float | None = None
    salary_max_lpa: float | None = None
    clean_apply_url: str | None = None
    concise_summary: str = ""

    @field_validator("work_mode", mode="before")
    @classmethod
    def _coerce_work_mode(cls, v: object) -> WorkModeType:
        s = str(v or "").strip().upper().replace("-", "_")
        if s in ("REMOTE", "WFH"):
            return "REMOTE"
        if s == "HYBRID":
            return "HYBRID"
        if s in ("ONSITE", "ON_SITE", "OFFICE", "IN_OFFICE"):
            return "ONSITE"
        return "UNKNOWN"

    @field_validator("experience_level", mode="before")
    @classmethod
    def _coerce_experience_level(cls, v: object) -> ExperienceTier | None:
        if v is None:
            return None
        s = str(v).strip().upper()
        if s in ("INTERN", "FRESHER", "JUNIOR", "MID", "SENIOR", "STAFF"):
            return s  # type: ignore[return-value]
        if "INTERN" in s:
            return "INTERN"
        if "FRESH" in s or "ENTRY" in s or "GRAD" in s:
            return "FRESHER"
        return None

    @field_validator("required_skills", mode="before")
    @classmethod
    def _coerce_skills(cls, v: object) -> list[str]:
        if not isinstance(v, list):
            return []
        return [str(s).strip().lower() for s in v if str(s).strip()][:12]

    @field_validator("concise_summary", mode="before")
    @classmethod
    def _coerce_summary(cls, v: object) -> str:
        return str(v or "").strip()[:300]


class CanonicalJob(BaseModel):
    dedup_hash: str
    dedupe_key: str
    source_type: Literal["MANUAL", "GREENHOUSE", "LEVER", "ASHBY", "TELEGRAM_POST", "INSTAGRAM_REEL", "LINKEDIN_URL"] = "MANUAL"
    source_channel: str
    secondary_sources: list[str] = Field(default_factory=list)
    board_key: str | None = None
    attribution: str | None = None
    company: str
    role: str
    normalized_role: str
    location: str = "India"
    work_mode: WorkModeType = "UNKNOWN"
    experience_level: ExperienceTier | Literal["UNKNOWN"] = "UNKNOWN"
    min_years_exp: float | None = None
    max_years_exp: float | None = None
    experience_text: str | None = None
    salary_min_lpa: float | None = None
    salary_max_lpa: float | None = None
    compensation: str | None = None
    skills: list[str] = Field(default_factory=list)
    summary: str = ""
    raw_source_text: str = ""
    eligibility: str | None = None
    deadline: datetime | None = None
    recruiter_email: str | None = None
    apply_url: str
    source_url: str | None = None
    is_india_eligible: bool = True
    india_cities: list[str] = Field(default_factory=list)
    posted_at: datetime | None = None
    embedding_text: str = ""
    embedding: list[float] | None = None
