"""Tests for the export fetch and the monthly JSONL writer."""

from __future__ import annotations

import json
import threading
import urllib.error
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pytest
from jsonschema import ValidationError

from overprint_pipeline.ingest import (
    USER_AGENT,
    build_export_url,
    fetch_export_records,
    record_bucket_path,
    upsert_records_to_jsonl,
)


def make_record(**overrides: Any) -> dict[str, Any]:
    record: dict[str, Any] = {
        "id": "0123456789abcdef0123456789abcdef01234567",
        "native_id": "6638896",
        "source": "cna",
        "sections": ["singapore"],
        "subsection": None,
        "format": "news",
        "url": "https://www.channelnewsasia.com/singapore/example-6638896",
        "title": "Example headline",
        "standfirst": "Example standfirst.",
        "published_at": "2026-12-15T02:30:00Z",
        "fetched_at": "2026-12-15T03:00:00Z",
        "schema_version": 1,
    }
    record.update(overrides)
    return record


def hex_id(n: int) -> str:
    return f"{n:040x}"


@contextmanager
def serve(status: int, body: Any) -> Iterator[tuple[str, list[dict[str, Any]]]]:
    seen: list[dict[str, Any]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen.append({"path": self.path, "headers": dict(self.headers)})
            payload = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args: Any) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", seen
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


# build_export_url


@pytest.mark.parametrize(
    "base",
    [
        "https://w.example.workers.dev",
        "https://w.example.workers.dev/",
        "https://w.example.workers.dev/export",
        "https://w.example.workers.dev/export/",
    ],
)
def test_build_export_url_variants(base: str) -> None:
    assert (
        build_export_url(base, "2026-12-15")
        == "https://w.example.workers.dev/export?date=2026-12-15"
    )


@pytest.mark.parametrize("bad", ["2026-02-30", "2026-13-01", "20261215", "2026-1-5", "", "x"])
def test_build_export_url_rejects_bad_date(bad: str) -> None:
    with pytest.raises(ValueError):
        build_export_url("https://w.example.workers.dev", bad)


def test_build_export_url_rejects_bad_url() -> None:
    with pytest.raises(ValueError):
        build_export_url("not-a-url", "2026-12-15")


# fetch_export_records


def test_fetch_sends_headers_and_returns_records() -> None:
    record = make_record()
    body = {"date": "2026-12-15", "count": 1, "records": [record]}
    with serve(200, body) as (base, seen):
        result = fetch_export_records(base, "secret-token", "2026-12-15")
    assert result == [record]
    assert seen[0]["path"] == "/export?date=2026-12-15"
    headers = {k.lower(): v for k, v in seen[0]["headers"].items()}
    assert headers["authorization"] == "Bearer secret-token"
    assert headers["accept"] == "application/json"
    assert headers["user-agent"] == USER_AGENT


def test_fetch_accepts_full_export_url() -> None:
    with serve(200, {"date": "2026-12-15", "count": 0, "records": []}) as (base, seen):
        assert fetch_export_records(f"{base}/export", "t", "2026-12-15") == []
    assert seen[0]["path"] == "/export?date=2026-12-15"


def test_fetch_propagates_http_error() -> None:
    with (
        serve(401, {"error": "Unauthorized"}) as (base, _),
        pytest.raises(urllib.error.HTTPError) as info,
    ):
        fetch_export_records(base, "bad", "2026-12-15")
    assert info.value.code == 401


@pytest.mark.parametrize(
    "body",
    [[], {"date": "2026-12-15"}, {"records": "nope"}, {"records": ["x"]}],
)
def test_fetch_rejects_malformed_envelope(body: Any) -> None:
    with serve(200, body) as (base, _), pytest.raises(ValueError, match="Malformed"):
        fetch_export_records(base, "t", "2026-12-15")


def test_fetch_rejects_schema_invalid_record() -> None:
    bad = make_record(source="unknown-source")
    with (
        serve(200, {"date": "2026-12-15", "count": 2, "records": [make_record(), bad]}) as (
            base,
            _,
        ),
        pytest.raises(ValidationError),
    ):
        fetch_export_records(base, "t", "2026-12-15")


# record_bucket_path


def test_bucket_path_sgt_month_boundary(tmp_path: Path) -> None:
    record = make_record(published_at="2026-12-31T17:00:00Z")
    assert record_bucket_path(record, tmp_path) == tmp_path / "meta/cna/2027/01.jsonl"
    record = make_record(published_at="2026-12-31T15:59:59Z")
    assert record_bucket_path(record, tmp_path) == tmp_path / "meta/cna/2026/12.jsonl"


def test_bucket_path_falls_back_to_fetched_at(tmp_path: Path) -> None:
    record = make_record(source="st", published_at=None, fetched_at="2026-12-31T16:30:00Z")
    assert record_bucket_path(record, tmp_path) == tmp_path / "meta/st/2027/01.jsonl"


def test_bucket_path_handles_fractional_seconds(tmp_path: Path) -> None:
    record = make_record(published_at="2026-12-31T16:00:00.123Z")
    assert record_bucket_path(record, tmp_path) == tmp_path / "meta/cna/2027/01.jsonl"


# upsert_records_to_jsonl


def read_lines(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def test_upsert_writes_sorted_compact_jsonl(tmp_path: Path) -> None:
    late = make_record(id=hex_id(2), published_at="2026-12-15T05:00:00Z", title="Zürich 新加坡")
    early = make_record(id=hex_id(1), published_at="2026-12-15T01:00:00Z")
    written = upsert_records_to_jsonl([late, early], tmp_path)
    path = tmp_path / "meta/cna/2026/12.jsonl"
    assert written == {path: 2}
    text = path.read_text(encoding="utf-8")
    assert text.endswith("\n") and "\r" not in text
    assert "Zürich 新加坡" in text and ", " not in text.splitlines()[0]
    assert [r["id"] for r in read_lines(path)] == [hex_id(1), hex_id(2)]
    assert [p.name for p in path.parent.iterdir()] == ["12.jsonl"]


def test_upsert_splits_files_by_source_and_month(tmp_path: Path) -> None:
    records = [
        make_record(id=hex_id(1), published_at="2026-12-31T17:00:00Z"),
        make_record(id=hex_id(2), published_at="2026-12-31T15:00:00Z"),
        make_record(
            id=hex_id(3), source="st", published_at=None, fetched_at="2026-12-15T00:00:00Z"
        ),
    ]
    written = upsert_records_to_jsonl(records, tmp_path)
    assert set(written) == {
        tmp_path / "meta/cna/2027/01.jsonl",
        tmp_path / "meta/cna/2026/12.jsonl",
        tmp_path / "meta/st/2026/12.jsonl",
    }


def test_upsert_is_idempotent(tmp_path: Path) -> None:
    records = [make_record(id=hex_id(1)), make_record(id=hex_id(2))]
    upsert_records_to_jsonl(records, tmp_path)
    path = tmp_path / "meta/cna/2026/12.jsonl"
    first = path.read_bytes()
    assert upsert_records_to_jsonl(records, tmp_path) == {path: 2}
    assert path.read_bytes() == first


def test_upsert_merges_sections_and_updates_fields(tmp_path: Path) -> None:
    path = tmp_path / "meta/cna/2026/12.jsonl"
    path.parent.mkdir(parents=True)
    existing = make_record(id=hex_id(1), sections=["singapore", "politics"], title="Old title")
    other = make_record(id=hex_id(2), published_at="2026-12-16T01:00:00Z")
    path.write_text(
        "\n" + json.dumps(existing) + "\n\n" + json.dumps(other) + "\n", encoding="utf-8"
    )
    incoming = make_record(id=hex_id(1), sections=["politics", "asia"], title="New title")
    assert upsert_records_to_jsonl([incoming], tmp_path) == {path: 2}
    lines = read_lines(path)
    assert [r["id"] for r in lines] == [hex_id(1), hex_id(2)]
    assert lines[0]["sections"] == ["singapore", "politics", "asia"]
    assert lines[0]["title"] == "New title"
    assert lines[1] == other


def test_upsert_dedupes_within_batch(tmp_path: Path) -> None:
    a = make_record(id=hex_id(1), sections=["a"])
    b = make_record(id=hex_id(1), sections=["b"])
    written = upsert_records_to_jsonl([a, b], tmp_path)
    path = tmp_path / "meta/cna/2026/12.jsonl"
    assert written == {path: 1}
    assert read_lines(path)[0]["sections"] == ["a", "b"]


def test_upsert_empty_writes_nothing(tmp_path: Path) -> None:
    assert upsert_records_to_jsonl([], tmp_path) == {}
    assert list(tmp_path.iterdir()) == []
