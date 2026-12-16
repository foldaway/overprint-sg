"""Fetch daily records from the worker export endpoint and write monthly JSONL files."""

from __future__ import annotations

import json
import os
import tempfile
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlsplit, urlunsplit

from overprint_pipeline.schema import validate_record

USER_AGENT = "SGNewsOverprint/0.1 (+https://github.com/sg-news-overprint/sg-news-overprint)"
SGT = timezone(timedelta(hours=8), "SGT")


class ExportFormatError(ValueError):
    """The export response does not have the expected ``{date, count, records}`` shape."""


def _parse_date(date_sgt: str) -> None:
    try:
        parsed = datetime.strptime(date_sgt, "%Y-%m-%d")
    except (TypeError, ValueError):
        raise ValueError(f"Invalid date {date_sgt!r}; expected a real YYYY-MM-DD date") from None
    if parsed.strftime("%Y-%m-%d") != date_sgt:
        raise ValueError(f"Invalid date {date_sgt!r}; expected a real YYYY-MM-DD date")


def build_export_url(export_url: str, date_sgt: str) -> str:
    """Return the ``/export?date=...`` URL for a worker base URL or an ``/export`` URL."""
    _parse_date(date_sgt)
    parts = urlsplit(export_url.strip())
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError(f"Invalid export URL {export_url!r}; expected an http(s) URL")
    path = parts.path.rstrip("/")
    if not path.endswith("/export"):
        path = f"{path}/export"
    return urlunsplit((parts.scheme, parts.netloc, path, urlencode({"date": date_sgt}), ""))


def fetch_export_records(
    export_url: str, token: str, date_sgt: str, *, timeout: float = 30.0
) -> list[dict[str, Any]]:
    """Fetch one SGT day of records. Validate every record against the record schema."""
    url = build_export_url(export_url, date_sgt)
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
        method="GET",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))

    if not isinstance(payload, dict) or not isinstance(payload.get("records"), list):
        raise ExportFormatError(
            "Malformed export response: expected an object with a 'records' list"
        )
    records = payload["records"]
    for index, record in enumerate(records):
        if not isinstance(record, dict):
            raise ExportFormatError(f"Malformed export response: record {index} is not an object")
        validate_record(record)
    return records


def _to_sgt(timestamp: str) -> datetime:
    return datetime.fromisoformat(timestamp).astimezone(SGT)


def record_bucket_path(record: dict[str, Any], data_dir: Path) -> Path:
    """Return ``{data_dir}/meta/{source}/{YYYY}/{MM}.jsonl`` using the SGT month."""
    timestamp = record.get("published_at") or record["fetched_at"]
    local = _to_sgt(timestamp)
    return Path(data_dir) / "meta" / record["source"] / f"{local:%Y}" / f"{local:%m}.jsonl"


def _sort_key(record: dict[str, Any]) -> tuple[str, str]:
    return (record.get("published_at") or record["fetched_at"], record["id"])


def _merge(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    merged = dict(incoming)
    sections = list(existing.get("sections", []))
    for section in incoming.get("sections", []):
        if section not in sections:
            sections.append(section)
    merged["sections"] = sections
    return merged


def _read_jsonl(path: Path) -> dict[str, dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    if not path.exists():
        return by_id
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                record = json.loads(line)
                by_id[record["id"]] = record
    return by_id


def _write_atomic(path: Path, records: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "".join(
        json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n" for record in records
    )
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def upsert_records_to_jsonl(records: list[dict[str, Any]], data_dir: Path) -> dict[Path, int]:
    """Upsert records by ``id`` into monthly JSONL files. Return total lines per written file."""
    grouped: dict[Path, list[dict[str, Any]]] = defaultdict(list)
    for record in records:
        grouped[record_bucket_path(record, data_dir)].append(record)

    totals: dict[Path, int] = {}
    for path in sorted(grouped):
        by_id = _read_jsonl(path)
        for record in grouped[path]:
            previous = by_id.get(record["id"])
            by_id[record["id"]] = _merge(previous, record) if previous else dict(record)
        ordered = sorted(by_id.values(), key=_sort_key)
        _write_atomic(path, ordered)
        totals[path] = len(ordered)
    return totals


__all__ = [
    "SGT",
    "build_export_url",
    "fetch_export_records",
    "record_bucket_path",
    "upsert_records_to_jsonl",
]
