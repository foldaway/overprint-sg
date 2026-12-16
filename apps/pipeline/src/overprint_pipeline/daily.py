"""Entry point for the daily job: fetch the export, write JSONL, check sources."""

from __future__ import annotations

import argparse
import os
import sys
from collections import Counter
from collections.abc import Sequence
from datetime import datetime, timedelta
from pathlib import Path

from overprint_pipeline.ingest import SGT, fetch_export_records, upsert_records_to_jsonl

DEFAULT_EXPECTED_SOURCES = "cna,st,asiaone,independent,mothership"


def default_sgt_date(now: datetime | None = None) -> str:
    """Return yesterday's date in Singapore Time as ``YYYY-MM-DD``."""
    current = datetime.now(SGT) if now is None else now.astimezone(SGT)
    return (current - timedelta(days=1)).strftime("%Y-%m-%d")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m overprint_pipeline.daily",
        description="Fetch one SGT day of records and update monthly JSONL files.",
    )
    parser.add_argument("--date", help="SGT date YYYY-MM-DD (default: yesterday in SGT)")
    parser.add_argument("--data-dir", help="Data repository root (env: DATA_DIR)")
    parser.add_argument("--export-url", help="Worker export URL (env: OVERPRINT_EXPORT_URL)")
    parser.add_argument(
        "--expected-sources",
        default=DEFAULT_EXPECTED_SOURCES,
        help="Comma-separated sources that must have records (default: %(default)s)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Run the daily job. Return 0, 1 (config or fetch error) or 2 (missing source)."""
    args = build_parser().parse_args(list(sys.argv[1:] if argv is None else argv))

    data_dir = args.data_dir or os.environ.get("DATA_DIR", "")
    export_url = args.export_url or os.environ.get("OVERPRINT_EXPORT_URL", "")
    token = os.environ.get("EXPORT_TOKEN", "").strip()
    missing = [
        name
        for name, value in (
            ("DATA_DIR (or --data-dir)", data_dir.strip()),
            ("OVERPRINT_EXPORT_URL (or --export-url)", export_url.strip()),
            ("EXPORT_TOKEN", token),
        )
        if not value
    ]
    if missing:
        print(f"error: missing required setting: {', '.join(missing)}", file=sys.stderr)
        return 1

    date_sgt = args.date or default_sgt_date()
    expected = [s.strip() for s in args.expected_sources.split(",") if s.strip()]

    try:
        records = fetch_export_records(export_url.strip(), token, date_sgt)
        written = upsert_records_to_jsonl(records, Path(data_dir))
    except Exception as error:  # noqa: BLE001 - report any fetch, validation or write failure
        print(f"error: {type(error).__name__}: {error}", file=sys.stderr)
        return 1

    counts = Counter(record["source"] for record in records)
    print(f"date: {date_sgt}")
    print(f"files written: {len(written)}")
    for source in expected:
        print(f"{source}: {counts.get(source, 0)}")

    empty = [source for source in expected if counts.get(source, 0) == 0]
    if empty:
        print(f"error: no records for expected source(s): {', '.join(empty)}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
