from worker.crawlers.telegram_crawler import parse_telegram_channel_html, unwrap_redirect_url


SAMPLE_TG_HTML = """
<html><body>
  <div class="tgme_widget_message" data-post="techjobs_in/100">
    <div class="tgme_widget_message_text">
      Razorpay is hiring Software Engineer (0-2 years)!
      <a href="https://jobs.lever.co/razorpay/fe-100">Apply here</a>
      #jobs #india
    </div>
    <time datetime="2026-12-08T09:00:00+00:00"></time>
  </div>
  <div class="tgme_widget_message" data-post="techjobs_in/101">
    <div class="tgme_widget_message_text">
      Buy course now! Join our WhatsApp group for paid promotion links
      <a href="https://t.me/spamchannel/1">Channel</a>
    </div>
    <time datetime="2026-12-08T10:00:00+00:00"></time>
  </div>
  <div class="tgme_widget_message" data-post="techjobs_in/102">
    <div class="tgme_widget_message_text">
      Groww is hiring Backend Developer in Bengaluru! Python, PostgreSQL, Redis.
      Apply: <a href="https://boards.greenhouse.io/groww/jobs/444">Direct Career Link</a>
    </div>
    <time datetime="2026-12-08T11:30:00+00:00"></time>
  </div>
  <div class="tgme_widget_message" data-post="techjobs_in/103">
    <div class="tgme_widget_message_text">
      Only internal channel link mentioned with no external application link!
      <a href="https://t.me/techjobs_in/102">See above</a>
    </div>
  </div>
</body></html>
"""


def test_parse_telegram_channel_html_filters_spam_and_enforces_watermark_and_url_separation():
    # Skip msg 100 because last_cursor == 100
    posts, highest = parse_telegram_channel_html("techjobs_in", SAMPLE_TG_HTML, last_cursor=100, resolve_redirects=False)
    assert highest == 103
    assert len(posts) == 1

    post = posts[0]
    assert post.source_channel == "telegram:techjobs_in"
    assert post.source_url == "https://t.me/techjobs_in/102"
    assert post.apply_url == "https://boards.greenhouse.io/groww/jobs/444"
    assert "t.me" not in post.apply_url
    assert post.company == "Groww"
    assert post.requires_llm is True


def test_unwrap_redirect_url_unwraps_query_wrappers_and_uses_cache():
    cache: dict[str, str] = {}
    wrapped = "https://redirect.viglink.com?u=https%3A%2F%2Fjobs.lever.co%2Fswiggy%2F123&key=abc"
    assert unwrap_redirect_url(wrapped, cache=cache) == "https://jobs.lever.co/swiggy/123"
    assert cache[wrapped] == "https://jobs.lever.co/swiggy/123"

    ig_wrapped = "https://l.instagram.com/?u=https%3A%2F%2Fcareers.razorpay.com%2Frole&e=1"
    assert unwrap_redirect_url(ig_wrapped, cache=cache) == "https://careers.razorpay.com/role"

    html = """
    <div class="tgme_widget_message" data-post="jobs_in/205">
      <div class="tgme_widget_message_text">
        Company: Swiggy Role: Backend SDE-1
        Join <a href="https://whatsapp.com/channel/abc">Channel</a>
        Apply: <a href="https://jobs.lever.co/swiggy/123">Lever</a>
      </div>
    </div>
    """
    posts, highest = parse_telegram_channel_html("jobs_in", html, resolve_redirects=False, redirect_cache=cache)
    assert highest == 205
    assert len(posts) == 1
    assert posts[0].apply_url == "https://jobs.lever.co/swiggy/123"
