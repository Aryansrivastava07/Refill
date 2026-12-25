import json
from pathlib import Path
from unittest.mock import Mock

from worker.catalogue import exclusion
from worker.models import RawJobPost
from worker.pipeline import runner


def test_shared_policy():
    for case in json.loads(Path(__file__).with_name("catalogue_cases.json").read_text(encoding="utf-8")):
        role, expected, minimum, experience, details, level = case + [None] * (6 - len(case))
        assert bool(exclusion(role, minimum, level, experience, details)) == expected, case


def test_excluded_jobs_do_not_reach_enrichment_storage_or_observations(monkeypatch):
    db = Mock()
    db.find_already_embedded.return_value = (set(), set())
    monkeypatch.setenv("DATABASE_URL", "fixture")
    monkeypatch.setattr(runner, "WorkerDB", lambda: db)
    posts = [RawJobPost(source_channel="jobspy:test", title=role, apply_url="https://example.org/job",
                        company="Demo", description=description, location="Pune, India") for role, description in [
        ("Account Executive", "Work for a software company"),
        ("Data Engineer", "Requires 6 years experience"),
        ("Backend Engineer", "Python. 2-6 years of experience"),
    ]]
    monkeypatch.setattr(runner, "crawl_jobspy", lambda profile: posts)
    monkeypatch.setattr(runner, "embed_canonical_jobs", Mock())
    result = runner.run_crawl(source="jobspy", max_llm=0)
    assert result["policy_rejected"] == 2
    assert [job.role for job in db.upsert_canonical_jobs.call_args.args[0]] == ["Backend Engineer"]
    assert len(db.record_observations.call_args.args[0]) == 1
