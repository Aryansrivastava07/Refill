import sys
from types import SimpleNamespace

from worker.crawlers import jobspy_crawler


def test_missing_pandas_values_preserve_listing_and_later_rows(monkeypatch):
    class Missing:
        year = float("nan")

        def __str__(self):
            return "NaT"

        def __bool__(self):
            raise ValueError("ambiguous")

    rows = [
        dict(title="Developer", company="Example", job_url_direct=Missing(),
             job_url="https://example.org/one", experience_range="3-6 Yrs", skills="Python, SQL", date_posted=Missing(), is_remote=float("nan")),
        dict(title="Engineer", company="Example", job_url="https://example.org/two", is_remote=True),
    ]
    frame = SimpleNamespace(empty=False, to_dict=lambda orient: rows)
    monkeypatch.setitem(sys.modules, "jobspy", SimpleNamespace(scrape_jobs=lambda **kwargs: frame))
    monkeypatch.setattr(jobspy_crawler.time, "sleep", lambda _: None)
    monkeypatch.setattr(jobspy_crawler, "_proxy_pool", lambda: [])
    monkeypatch.setenv("JOBSPY_SHARD_COUNT", "1")
    monkeypatch.setenv("JOBSPY_SHARD_INDEX", "0")
    posts = jobspy_crawler.crawl_jobspy("full", ["developer"], ["Bengaluru"])
    assert len(posts) == 6
    assert posts[0].apply_url == rows[0]["job_url"]
    assert posts[0].posted_at is None
    assert (posts[0].min_years_exp, posts[0].max_years_exp) == (3, 6)
    assert posts[0].skills == ["Python", "SQL"]
    assert posts[0].work_mode is None
    assert posts[1].work_mode == "REMOTE"
