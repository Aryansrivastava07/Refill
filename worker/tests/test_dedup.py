from datetime import datetime, timedelta, timezone

from worker.models import CanonicalJob
from worker.pipeline.dedup import (
    city_bucket,
    compute_dedup_hash,
    deduplicate_canonical_jobs,
    normalize_company,
    normalize_title,
)


def _make_job(
    *,
    company: str = "Groww Pvt Ltd",
    role: str = "Frontend Engineer (React)",
    channel: str = "jobspy:naukri",
    apply_url: str = "https://www.naukri.com/job-listings-1",
    bucket: str = "bengaluru",
    posted_at: datetime | None = None,
    skills: list[str] | None = None,
) -> CanonicalJob:
    h = compute_dedup_hash(company, role, bucket)
    return CanonicalJob(
        dedup_hash=h,
        dedupe_key=h,
        source_channel=channel,
        company=company,
        role=role,
        normalized_role=role,
        location="Bengaluru",
        india_cities=["Bengaluru"],
        apply_url=apply_url,
        posted_at=posted_at,
        skills=skills or ["react"],
    )


def test_canonical_dedup_hash_normalizes_company_title_and_city():
    h1 = compute_dedup_hash("Razorpay Technologies Pvt. Ltd.", "SDE-I Frontend", city_bucket(["Bengaluru"], "Bangalore", "HYBRID"))
    h2 = compute_dedup_hash("Razorpay", "SDE 1 Frontend", "bengaluru")
    assert normalize_company("Groww Pvt. Ltd.") == "groww"
    assert normalize_title("Front-End Developer (Remote)") == "frontend developer"
    assert h1 == h2


def test_dedup_prefers_ats_url_merges_secondary_sources_and_drops_stale():
    now = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)
    naukri = _make_job(channel="jobspy:naukri", apply_url="https://www.naukri.com/job-1", posted_at=now - timedelta(days=2), skills=["react"])
    greenhouse = _make_job(
        company="Groww",
        channel="greenhouse:groww",
        apply_url="https://boards.greenhouse.io/groww/jobs/999",
        posted_at=now - timedelta(days=1),
        skills=["typescript"],
    )
    stale = _make_job(
        company="OldCo",
        role="Backend Dev",
        channel="indeed:india",
        apply_url="https://in.indeed.com/viewjob?jk=old",
        posted_at=now - timedelta(days=45),
    )

    merged = deduplicate_canonical_jobs([naukri, greenhouse, stale], now=now, max_age_days=30)
    assert len(merged) == 1
    winner = merged[0]
    assert winner.apply_url == "https://boards.greenhouse.io/groww/jobs/999"
    assert "greenhouse:groww" in winner.secondary_sources
    assert set(winner.skills) == {"react", "typescript"}
