"""Start the BioIntegrator V2 web viewer, with no setup.

Why this file exists
--------------------
Every instruction for this project uses ``python -m biointegrator.<something>``,
which only works when the package is importable - i.e. after ``pip install -e .``
or from the project directory with ``biointegrator/`` in it.  Run the same command
from the directory *above* the project and Python answers ``No module named
'biointegrator'``, which reads like a missing file rather than a missing editable
install.  That is a bad first experience for a viewer whose whole point is "open
it and look".

So this script does the bootstrap itself: it puts the project directory on
``sys.path`` and delegates to the real entry point.  Run it from anywhere::

    python biointegrator-v2/serve.py --port 8765
    cd biointegrator-v2 && python serve.py

Everything after the script name is passed through, so the full CLI is available::

    python serve.py samples --train-cascade
    python serve.py runs results/20261007T030000Z
    python serve.py serve --port 8765
"""

from __future__ import annotations

import sys
from pathlib import Path

#: Project directory (the one holding ``biointegrator/``).
PROJECT_DIR = Path(__file__).resolve().parent


def _ensure_importable() -> None:
    """Put the project directory on ``sys.path`` if the package is not installed.

    The insert-at-front is what makes the checkout win over an older installed
    copy, which is the behaviour a developer editing this repository expects.
    """
    candidate = str(PROJECT_DIR)
    if candidate not in sys.path:
        sys.path.insert(0, candidate)


def main(argv: list[str] | None = None) -> int:
    """Run the exporter / server CLI with ``serve`` as the default command.

    Parameters
    ----------
    argv:
        Arguments after the script name; ``sys.argv[1:]`` when omitted.  When no
        subcommand is given, ``serve`` is inserted so that a bare
        ``python serve.py`` starts the viewer rather than printing usage.

    Returns
    -------
    int
        Exit status of the delegated command.
    """
    args = list(sys.argv[1:] if argv is None else argv)
    _ensure_importable()
    try:
        from biointegrator.viz.export_web import main as export_main
    except ImportError as exc:  # pragma: no cover - only on a broken checkout
        sys.stderr.write(
            f"cannot import biointegrator from {PROJECT_DIR}: {exc}\n"
            "expected a checkout containing biointegrator/ next to this script\n"
        )
        return 1

    commands = {"samples", "runs", "serve"}
    if not any(argument in commands for argument in args):
        # No subcommand anywhere: default to serving.  Checking the whole argument
        # vector (not just ``args[0]``) matters because top-level options such as
        # ``--web-root PATH`` may precede the subcommand, and inserting ``serve``
        # in front of those makes argparse reject them.
        args = ["serve", *args]
    return export_main(args)


if __name__ == "__main__":
    raise SystemExit(main())
