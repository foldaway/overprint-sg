"""Load and apply the shared record JSON Schema.

The schema file lives in ``packages/schema/record.schema.json`` and is the single
source of truth for both the TypeScript and the Python side.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from functools import lru_cache
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator, FormatChecker, ValidationError

# src/overprint_pipeline/schema.py -> parents[4] is the repository root.
REPO_ROOT = Path(__file__).resolve().parents[4]
DEFAULT_SCHEMA_PATH = REPO_ROOT / "packages" / "schema" / "record.schema.json"


def load_schema(path: str | Path | None = None) -> dict[str, Any]:
    """Read a JSON Schema file. Use the shared record schema if no path is given."""
    schema_path = Path(path) if path is not None else DEFAULT_SCHEMA_PATH
    with schema_path.open(encoding="utf-8") as handle:
        return json.load(handle)


def build_validator(path: str | Path | None = None) -> Draft202012Validator:
    """Create a validator for the record schema. Check the schema itself first."""
    schema = load_schema(path)
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema, format_checker=FormatChecker())


@lru_cache(maxsize=1)
def _default_validator() -> Draft202012Validator:
    return build_validator()


def _get_validator(path: str | Path | None) -> Draft202012Validator:
    return _default_validator() if path is None else build_validator(path)


def iter_errors(
    record: Mapping[str, Any], path: str | Path | None = None
) -> Iterator[ValidationError]:
    """Yield every schema violation in ``record``."""
    return _get_validator(path).iter_errors(record)


def is_valid(record: Mapping[str, Any], path: str | Path | None = None) -> bool:
    """Return ``True`` if ``record`` satisfies the schema."""
    return _get_validator(path).is_valid(record)


def validate_record(record: Mapping[str, Any], path: str | Path | None = None) -> None:
    """Raise ``jsonschema.ValidationError`` if ``record`` breaks the schema."""
    _get_validator(path).validate(record)
