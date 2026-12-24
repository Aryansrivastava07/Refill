import json
from worker.crawlers.rotation import rotating_window
from worker.crawlers.search_index import parse_index
from worker.crawlers.company_sites import parse_job_page


def test_rotation_eventually_visits_entire_registry():
    registry = [str(n) for n in range(37)]
    assert {s for slot in range(10) for s in rotating_window(registry, 4, slot)} == set(registry)


def test_index_records_board_links_and_only_follows_known_ats_tenants():
    rows, tenants = parse_index({"jobs_results": [{"title": "Developer", "apply_options": [
        {"link": "https://jobs.lever.co/demo/123"}, {"link": "https://example.org/jobs/abc"},
        {"link": "https://jobs.lever.co.example.org/fake/123"},
    ]}]})
    assert tenants == {("lever", "demo")}
    assert len(rows) == 3 and all(not row.apply_url for row in rows)


def test_company_posting_country_and_deadline():
    job = {"@type": "JobPosting", "title": "Software engineer", "hiringOrganization": {"name": "Example"},
           "jobLocation": {"address": {"addressCountry": "IN", "addressLocality": "Noida"}}}
    def read():
        return parse_job_page("https://example.org/jobs/1",
                              '<script type="application/ld+json">' + json.dumps({"@graph": [job]}) + '</script>')
    assert read()[0].location == "Noida, India"
    job["validThrough"] = "2001-01-01"
    assert read() == []
    del job["validThrough"]
    job["jobLocation"]["address"]["addressCountry"] = "US"
    assert read() == []


def test_date_only_deadlines_include_the_full_indian_calendar_day():
    from worker.models import application_deadline
    assert application_deadline("2027-01-31").isoformat() == "2027-01-31T18:29:59.999000+00:00"
    assert application_deadline("2027-01-31T08:00:00Z").hour == 8
    assert application_deadline("unspecified") is None
