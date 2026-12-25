from unittest import TestCase
from worker.crawlers.search_index import hiring_posts


class HiringPostsTest(TestCase):
    def test_only_public_hiring_posts_with_role_evidence(self):
        item = {"title": "Founder at Example", "snippet": "We are hiring developers in India",
                "link": "https://www.linkedin.com/posts/example?trk=feed"}
        posts = hiring_posts({"organic_results": [
            item, {**item, "snippet": "We are not hiring"},
            {**item, "link": "https://linkedin.com.invalid/posts/example"},
            {**item, "title": "Other"},
        ]})
        self.assertEqual([post.source_url for post in posts], ["https://www.linkedin.com/posts/example"])
        self.assertEqual(posts[0].source_channel, "hidden:linkedin")
