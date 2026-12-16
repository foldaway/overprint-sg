"""Entry point for the daily job (stub).

The full implementation is added in a later step. For now this prints usage
information and exits with code 0.
"""

from __future__ import annotations

import sys
from collections.abc import Sequence

USAGE = "usage: python -m overprint_pipeline.daily"


def main(argv: Sequence[str] | None = None) -> int:
    """Run the daily job stub."""
    args = list(sys.argv[1:] if argv is None else argv)
    print(USAGE)
    print("overprint-pipeline daily: stub only, no work done yet.")
    if args:
        print(f"ignored arguments: {' '.join(args)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
