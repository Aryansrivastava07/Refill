import asyncio
from unittest.mock import Mock

import pytest

from worker import reel_worker


def test_drain_processes_multiple_reels_and_exits_when_idle(monkeypatch):
    db = Mock()
    tasks = [{"id": "a", "attempts": 1}, {"id": "b", "attempts": 1}]
    db.claim_ingestion_task.side_effect = [*tasks, None]
    process = Mock()
    monkeypatch.setattr(reel_worker, "WorkerDB", lambda: db)
    monkeypatch.setattr(reel_worker, "process_ingestion_task", process)

    assert asyncio.run(reel_worker.run_reel_worker(drain=True)) == 2
    assert [call.args for call in process.call_args_list] == [(db, task) for task in tasks]
    db.close.assert_called_once()


def test_drain_finishes_other_tasks_before_reporting_terminal_failure(monkeypatch):
    db = Mock()
    db.claim_ingestion_task.side_effect = [
        {"id": "a", "attempts": 3, "max_attempts": 3}, {"id": "b", "attempts": 1}, None,
    ]
    process = Mock(side_effect=[RuntimeError("download failed"), "lead-b"])
    monkeypatch.setattr(reel_worker, "WorkerDB", lambda: db)
    monkeypatch.setattr(reel_worker, "process_ingestion_task", process)

    with pytest.raises(RuntimeError, match="exhausted"):
        asyncio.run(reel_worker.run_reel_worker(drain=True))
    db.fail_ingestion_task.assert_called_once_with("a", 3, "download failed")
    assert process.call_count == 2
    db.close.assert_called_once()


def test_unreadable_reel_saves_original_link_without_inventing_job_details(monkeypatch):
    db = Mock()
    db.get_user_ai_context.return_value = {}
    db.save_ingestion_result.return_value = "lead"
    monkeypatch.setattr(reel_worker, "_extract_media_with_ytdlp", lambda url: ("", None, ""))
    monkeypatch.setattr(reel_worker, "embed_canonical_jobs", Mock())
    ai = Mock(side_effect=AssertionError("unexpected AI extraction"))
    monkeypatch.setattr(reel_worker, "_extract_gemini_multimodal", ai)
    url = "https://www.instagram.com/reel/example/"
    task = {"id": "a", "user_id": "user", "attempts": 1, "payload": {"url": url}}

    assert reel_worker.process_ingestion_task(db, task) == "lead"
    saved_task, job, score, reason, _ = db.save_ingestion_result.call_args.args
    assert score == 0 and "pending" in reason
    assert job.posted_at is None
    assert saved_task == task
    assert job.source_url == url and job.source_type == "INSTAGRAM_REEL"
    assert job.apply_url == "" and "caption" in job.summary
