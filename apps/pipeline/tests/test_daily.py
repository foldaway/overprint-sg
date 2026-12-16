"""Tests for the daily job entry point."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from overprint_pipeline import daily
from overprint_pipeline.daily import default_sgt_date, main

SOURCES = ["cna", "st", "asiaone", "independent", "mothership"]


def make_record(n: int, source: str) -> dict[str, Any]:
    return {
        "id": f"{n:040x}",
        "native_id": None,
        "source": source,
        "sections": ["singapore"],
        "subsection": None,
        "format": "news",
        "url": f"https://example.com/{source}/{n}",
        "title": f"Title {n}",
        "standfirst": "",
        "published_at": "2026-12-15T02:00:00Z",
        "fetched_at": "2026-12-15T03:00:00Z",
        "schema_version": 1,
    }


@pytest.fixture
def env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    for name in ("DATA_DIR", "OVERPRINT_EXPORT_URL", "EXPORT_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("OVERPRINT_EXPORT_URL", "https://w.example.workers.dev")
    monkeypatch.setenv("EXPORT_TOKEN", "tok")
    return tmp_path


def stub_fetch(monkeypatch: pytest.MonkeyPatch, records: list[dict[str, Any]]) -> list[tuple]:
    calls: list[tuple] = []

    def fake(export_url: str, token: str, date_sgt: str, **kwargs: Any) -> list[dict[str, Any]]:
        calls.append((export_url, token, date_sgt))
        return records

    monkeypatch.setattr(daily, "fetch_export_records", fake)
    return calls


def test_all_sources_present_returns_zero(
    env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    calls = stub_fetch(monkeypatch, [make_record(i, s) for i, s in enumerate(SOURCES, 1)])
    assert main(["--date", "2026-12-15"]) == 0
    assert calls == [("https://w.example.workers.dev", "tok", "2026-12-15")]
    for source in SOURCES:
        assert (env / f"meta/{source}/2026/12.jsonl").is_file()
    out = capsys.readouterr().out
    for source in SOURCES:
        assert f"{source}: 1" in out


def test_missing_source_writes_files_then_returns_two(
    env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    healthy = [s for s in SOURCES if s != "asiaone"]
    stub_fetch(monkeypatch, [make_record(i, s) for i, s in enumerate(healthy, 1)])
    assert main(["--date", "2026-12-15"]) == 2
    for source in healthy:
        assert (env / f"meta/{source}/2026/12.jsonl").is_file()
    assert not (env / "meta/asiaone").exists()
    captured = capsys.readouterr()
    assert "asiaone: 0" in captured.out
    assert "cna: 1" in captured.out
    assert "asiaone" in captured.err


def test_expected_sources_option(env: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stub_fetch(monkeypatch, [make_record(1, "cna")])
    assert main(["--date", "2026-12-15", "--expected-sources", "cna"]) == 0
    assert main(["--date", "2026-12-15", "--expected-sources", "cna,st"]) == 2


def test_cli_args_override_env(env: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls = stub_fetch(monkeypatch, [make_record(1, "cna")])
    other = tmp_path / "other"
    code = main(
        [
            "--date",
            "2026-12-15",
            "--data-dir",
            str(other),
            "--export-url",
            "https://x.example/export",
            "--expected-sources",
            "cna",
        ]
    )
    assert code == 0
    assert calls[0][0] == "https://x.example/export"
    assert (other / "meta/cna/2026/12.jsonl").is_file()


@pytest.mark.parametrize("missing", ["DATA_DIR", "OVERPRINT_EXPORT_URL", "EXPORT_TOKEN"])
def test_missing_config_returns_one(
    env: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    missing: str,
) -> None:
    calls = stub_fetch(monkeypatch, [])
    monkeypatch.delenv(missing)
    assert main([]) == 1
    assert missing in capsys.readouterr().err
    assert calls == []


def test_blank_token_returns_one(env: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stub_fetch(monkeypatch, [])
    monkeypatch.setenv("EXPORT_TOKEN", "   ")
    assert main([]) == 1


def test_fetch_failure_returns_one(
    env: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def boom(*args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        raise OSError("network down")

    monkeypatch.setattr(daily, "fetch_export_records", boom)
    assert main(["--date", "2026-12-15"]) == 1
    assert "network down" in capsys.readouterr().err
    assert not (env / "meta").exists()


def test_default_date_defaults_to_yesterday_sgt(env: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls = stub_fetch(monkeypatch, [])
    monkeypatch.setattr(daily, "default_sgt_date", lambda now=None: "2026-12-15")
    main([])
    assert calls[0][2] == "2026-12-15"


def test_default_sgt_date_midnight_boundary() -> None:
    # 2026-12-15 16:00 UTC is 2026-12-16 00:00 SGT -> yesterday is 2026-12-15.
    assert default_sgt_date(datetime(2026, 12, 15, 16, 0, tzinfo=UTC)) == "2026-12-15"
    # One second earlier it is still 2026-12-15 SGT -> yesterday is 2026-12-14.
    assert default_sgt_date(datetime(2026, 12, 15, 15, 59, 59, tzinfo=UTC)) == "2026-12-14"
    # SGT date 2026-12-16 -> 2026-12-15.
    sgt = timezone(timedelta(hours=8))
    assert default_sgt_date(datetime(2026, 12, 16, 9, 0, tzinfo=sgt)) == "2026-12-15"
    # Month and year rollover.
    assert default_sgt_date(datetime(2026, 12, 31, 16, 0, tzinfo=UTC)) == "2026-12-31"
    assert default_sgt_date(datetime(2026, 12, 31, 15, 0, tzinfo=UTC)) == "2026-12-30"
    assert default_sgt_date(datetime(2027, 1, 1, 0, 0, tzinfo=UTC)) == "2026-12-31"
