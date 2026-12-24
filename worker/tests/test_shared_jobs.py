import json
from unittest.mock import Mock
from worker.crawlers import shared_jobs
from worker import reel_worker


def test_reel_worker_uses_a_matching_job_page_even_when_the_caption_has_a_link(monkeypatch):
    direct = "https://jobs.lever.co/acme/42"
    source = "https://www.instagram.com/reel/abc/"
    posting = {"@type": "JobPosting", "title": "Frontend Engineer", "hiringOrganization": {"name": "Acme"},
               "qualifications": "Computer science degree", "validThrough": "2027-12-31",
               "skills": ["React"], "description": "Build web apps in TypeScript. 2-4 years of experience."}
    html = '<script type="application/ld+json">' + json.dumps(posting) + '</script>'
    monkeypatch.setattr(shared_jobs, "public_page", lambda url: (url, html))
    search = Mock(return_value=Mock(text=""))
    monkeypatch.setattr(shared_jobs.httpx, "get", search)
    monkeypatch.setattr(reel_worker, "_crawl_external_caption_links", lambda text: "")
    monkeypatch.setattr(reel_worker, "_extract_media_with_ytdlp", lambda url: ("", None, ""))
    monkeypatch.setattr(reel_worker, "_extract_gemini_multimodal", lambda *args: None)
    monkeypatch.setattr(reel_worker, "enrich_with_llm", lambda raw, meta: meta)
    monkeypatch.setattr(reel_worker, "embed_canonical_jobs", Mock())
    db = Mock()
    db.get_user_ai_context.return_value = {}
    task = {"id": "a", "user_id": "one", "payload": {"url": source, "text": "Acme is hiring Frontend Engineer. Apply: " + direct}}
    reel_worker.process_ingestion_task(db, task)
    job = db.save_ingestion_result.call_args.args[1]
    search.assert_called_once()
    assert job.source_url == source
    assert job.apply_url == direct
    assert job.deadline.isoformat() == "2027-12-31T18:29:59.999000+00:00"
    assert job.eligibility == "Computer science degree"
    assert "typescript" in [s.lower() for s in job.skills]
    assert job.min_years_exp == 2


def test_unrelated_web_result_is_not_used(monkeypatch):
    monkeypatch.setattr(shared_jobs.httpx, "get", lambda *args, **kwargs: Mock(
        text='<a class="result__a" href="https://example.org/jobs/1">Engineer</a>'))
    monkeypatch.setattr(shared_jobs, "public_page", lambda url: (url, '<title>Engineer at OtherCo</title>Apply now'))
    assert shared_jobs.lookup_shared_job("Acme", "Engineer", "", "", []) is None


def test_private_or_local_urls_are_not_fetched(monkeypatch):
    monkeypatch.setattr(shared_jobs.httpx, "stream", Mock(side_effect=AssertionError("unexpected request")))
    assert shared_jobs.public_page("http://127.0.0.1/apply") is None
    assert shared_jobs.public_page("file:///tmp/test") is None
