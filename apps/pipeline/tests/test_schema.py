"""Check that Python enforces the same record schema as the TypeScript package."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest
from jsonschema import ValidationError

from overprint_pipeline.schema import (
    DEFAULT_SCHEMA_PATH,
    is_valid,
    iter_errors,
    load_schema,
    validate_record,
)

REQUIRED_FIELDS = [
    "id",
    "native_id",
    "source",
    "sections",
    "subsection",
    "format",
    "url",
    "title",
    "standfirst",
    "published_at",
    "fetched_at",
    "schema_version",
]


def make_record(**overrides: Any) -> dict[str, Any]:
    record: dict[str, Any] = {
        "id": "0123456789abcdef0123456789abcdef01234567",
        "native_id": "6638896",
        "source": "cna",
        "sections": ["singapore", "business"],
        "subsection": "courts-crime",
        "format": "news",
        "url": "https://www.channelnewsasia.com/singapore/example-story-6638896",
        "title": "Example headline from Singapore news feed",
        "standfirst": "One-line summary of the article.",
        "published_at": "2026-12-08T13:11:55Z",
        "fetched_at": "2026-12-08T14:00:03Z",
        "schema_version": 1,
    }
    record.update(overrides)
    return record


def test_default_schema_path_points_at_shared_file() -> None:
    assert DEFAULT_SCHEMA_PATH.is_file()
    assert DEFAULT_SCHEMA_PATH.parts[-3:] == ("packages", "schema", "record.schema.json")


def test_load_schema_matches_file_and_accepts_explicit_path(tmp_path: Path) -> None:
    on_disk = json.loads(DEFAULT_SCHEMA_PATH.read_text(encoding="utf-8"))
    assert load_schema() == on_disk
    assert load_schema(DEFAULT_SCHEMA_PATH) == on_disk

    copied = tmp_path / "copy.schema.json"
    copied.write_text(json.dumps(on_disk), encoding="utf-8")
    assert is_valid(make_record(), copied)
    assert not is_valid(make_record(source="reuters"), copied)


def test_explicit_path_uses_given_schema(tmp_path: Path) -> None:
    custom = tmp_path / "custom.schema.json"
    custom.write_text(json.dumps({"type": "object", "required": ["x"]}), encoding="utf-8")
    assert is_valid({"x": 1}, custom)
    assert not is_valid(make_record(), custom)


def test_accepts_complete_valid_record() -> None:
    validate_record(make_record())
    assert list(iter_errors(make_record())) == []


def test_accepts_nullable_fields_and_empty_standfirst() -> None:
    record = make_record(native_id=None, subsection=None, standfirst="", published_at=None)
    assert is_valid(record)


def test_accepts_fractional_seconds_and_http_url() -> None:
    record = make_record(
        url="http://example.com/news/story",
        published_at="2026-12-08T13:11:55.482Z",
        fetched_at="2026-12-08T14:00:03.001234Z",
    )
    assert is_valid(record)


@pytest.mark.parametrize("source", ["cna", "st", "asiaone", "independent", "mothership"])
def test_accepts_every_source(source: str) -> None:
    assert is_valid(make_record(source=source))


@pytest.mark.parametrize("fmt", ["news", "commentary", "explainer", "column", "lifestyle"])
def test_accepts_every_format(fmt: str) -> None:
    assert is_valid(make_record(format=fmt))


@pytest.mark.parametrize(
    "bad_id",
    [
        "0123456789abcdef0123456789abcdef0123456",
        "0123456789abcdef0123456789abcdef012345678",
        "0123456789ABCDEF0123456789ABCDEF01234567",
        "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
        "",
        None,
    ],
)
def test_rejects_invalid_id(bad_id: Any) -> None:
    assert not is_valid(make_record(id=bad_id))


@pytest.mark.parametrize("source", ["reuters", "", "CNA", None])
def test_rejects_invalid_source(source: Any) -> None:
    assert not is_valid(make_record(source=source))


@pytest.mark.parametrize("fmt", ["live-blog", "", "News", None])
def test_rejects_invalid_format(fmt: Any) -> None:
    assert not is_valid(make_record(format=fmt))


@pytest.mark.parametrize(
    "sections",
    [[], ["singapore", "singapore"], [""], ["singapore", ""], "singapore", None],
)
def test_rejects_invalid_sections(sections: Any) -> None:
    assert not is_valid(make_record(sections=sections))


def test_rejects_empty_title_and_null_standfirst() -> None:
    assert not is_valid(make_record(title=""))
    assert not is_valid(make_record(standfirst=None))


@pytest.mark.parametrize(
    "url",
    [
        "ftp://example.com/article",
        "/singapore/article",
        "www.straitstimes.com/singapore/story",
        "",
        None,
    ],
)
def test_rejects_invalid_url(url: Any) -> None:
    assert not is_valid(make_record(url=url))


@pytest.mark.parametrize(
    "timestamp",
    [
        "2026-12-08T21:11:55+08:00",
        "2026-12-08 13:11:55Z",
        "2026-12-08T13:11:55",
        "2026-12-08",
        "",
    ],
)
def test_rejects_invalid_timestamps(timestamp: str) -> None:
    assert not is_valid(make_record(published_at=timestamp))
    assert not is_valid(make_record(fetched_at=timestamp))


def test_rejects_null_fetched_at() -> None:
    assert not is_valid(make_record(fetched_at=None))


@pytest.mark.parametrize("field", REQUIRED_FIELDS)
def test_rejects_missing_required_field(field: str) -> None:
    record = make_record()
    del record[field]
    assert not is_valid(record)


def test_rejects_extra_fields() -> None:
    assert not is_valid(make_record(extra_field="not-allowed"))


@pytest.mark.parametrize("version", [0, 2, "1", 1.5, True, None])
def test_rejects_wrong_schema_version(version: Any) -> None:
    assert not is_valid(make_record(schema_version=version))


def test_validate_record_raises_validation_error() -> None:
    with pytest.raises(ValidationError):
        validate_record(make_record(title=""))


def test_validation_does_not_mutate_record() -> None:
    record = make_record()
    snapshot = copy.deepcopy(record)
    validate_record(record)
    assert record == snapshot
