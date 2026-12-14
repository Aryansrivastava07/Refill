from worker.models import RawJobPost
from worker.pipeline.deterministic_parser import (
    clean_apply_url,
    deterministic_parse,
    needs_llm_enrichment,
    parse_experience_bounds,
    parse_lpa_range,
)


def test_experience_bounds_and_tiers():
    assert parse_experience_bounds("Software Engineer 0-2 years experience") == (0.0, 2.0, "JUNIOR")
    assert parse_experience_bounds("Hiring 2026 batch graduates for SDE role") == (None, None, "FRESHER")
    assert parse_experience_bounds("Backend Engineering Internship") == (None, None, "INTERN")
    assert parse_experience_bounds("SDE-2 Backend Developer 3-5 yrs") == (3.0, 5.0, "MID")
    assert parse_experience_bounds("SDE-3 / Senior Systems Engineer 6+ years") == (6.0, None, "SENIOR")
    assert parse_experience_bounds("At least 3 years of experience")[:2] == (3, None)
    assert parse_experience_bounds("Up to 3 years of experience")[:2] == (None, 3)
    assert parse_experience_bounds("3 years of experience preferred")[:2] == (None, None)
    assert parse_experience_bounds("Staff Engineer 10+ yrs") == (10.0, None, "STAFF")


def test_lpa_and_india_eligibility():
    assert parse_lpa_range("CTC: ₹14.5 - 22 LPA + ESOPs") == (14.5, 22.0)
    assert parse_lpa_range("Up to 18 Lacs P.A.") == (18.0, 18.0)

    india_job = RawJobPost(
        source_channel="jobspy:naukri",
        company="Razorpay",
        title="Frontend Engineer (React)",
        apply_url="https://www.naukri.com/job-listings-123",
        location="Bangalore, Karnataka",
        description="Looking for 1-3 years experience in React, TypeScript, and Next.js. Hybrid in Bengaluru. 16-24 LPA.",
    )
    meta = deterministic_parse(india_job)
    assert meta.is_india_eligible is True
    assert "Bengaluru" in meta.india_cities
    assert meta.experience_level == "JUNIOR"
    assert meta.work_mode == "HYBRID"
    assert meta.salary_min_lpa == 16.0
    assert "react" in meta.required_skills
    assert "typescript" in meta.required_skills
    assert needs_llm_enrichment(india_job, meta) is False

    us_only = RawJobPost(
        source_channel="greenhouse:example",
        company="Example US",
        title="Software Engineer",
        apply_url="https://boards.greenhouse.io/example/jobs/1",
        location="San Francisco, CA (US only)",
        description="On-site role in San Francisco.",
    )
    us_meta = deterministic_parse(us_only)
    assert us_meta.is_india_eligible is False


def test_clean_apply_url_strips_social_links():
    assert clean_apply_url("https://t.me/techjobs/123") == ""
    assert clean_apply_url("https://www.instagram.com/reel/ABC/") == ""
    assert clean_apply_url("https://www.linkedin.com/posts/someone-123") == ""
    assert clean_apply_url("https://www.linkedin.com/jobs/view/999") == "https://www.linkedin.com/jobs/view/999"
    assert clean_apply_url("https://boards.greenhouse.io/groww/jobs/55") == "https://boards.greenhouse.io/groww/jobs/55"
