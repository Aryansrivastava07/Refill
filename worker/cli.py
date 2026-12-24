from __future__ import annotations

import argparse
import asyncio
import json
import logging

from dotenv import load_dotenv

from worker.pipeline.runner import run_crawl
from worker.reel_worker import run_reel_worker
from worker.db import WorkerDB


def main(argv: list[str] | None = None) -> int:
    load_dotenv()
    logging.basicConfig(level=logging.INFO, format="[%(levelname)s] %(name)s: %(message)s")

    parser = argparse.ArgumentParser(prog="worker.cli", description="Refill Python data ingestion & reel worker CLI")
    sub = parser.add_subparsers(dest="command", required=True)
    trace_cmd = sub.add_parser("trace-url", help="Look up a public job URL in crawl observations")
    trace_cmd.add_argument("url")

    crawl_cmd = sub.add_parser("crawl", help="Run job discovery & normalization pipeline")
    crawl_cmd.add_argument("--source", choices=["all", "ats", "jobspy", "telegram", "unstop", "company"], default="all")
    crawl_cmd.add_argument(
        "--profile",
        choices=["fresh-india", "full", "telegram", "ats"],
        default="fresh-india",
        help="Crawl scope profile",
    )
    crawl_cmd.add_argument("--dry-run", action="store_true", help="Output structured JSON without database writes")
    crawl_cmd.add_argument("--max-llm", type=int, default=None, help="Override MAX_LLM_ENRICH_PER_RUN cap")

    reel_cmd = sub.add_parser("reel-worker", help="Process pending IngestionTask rows")
    reel_mode = reel_cmd.add_mutually_exclusive_group()
    reel_mode.add_argument("--once", action="store_true", help="Process at most one task and exit")
    reel_mode.add_argument("--drain", action="store_true", help="Process queued reels until the queue is empty, then exit")
    reel_cmd.add_argument("--interval", type=float, default=3.0, help="Poll interval seconds")

    args = parser.parse_args(argv)
    if args.command == "trace-url":
        db = WorkerDB()
        try:
            print(json.dumps(db.trace_url(args.url), default=str))
        finally:
            db.close()
        return 0
    if args.command == "crawl":
        summary = run_crawl(profile=args.profile, dry_run=args.dry_run, max_llm=args.max_llm, source=args.source)
        print(json.dumps(summary, indent=2, default=str))
        return 0
    if args.command == "reel-worker":
        count = asyncio.run(run_reel_worker(once=args.once, poll_interval_sec=args.interval, drain=args.drain))
        print(json.dumps({"processed": count}))
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
