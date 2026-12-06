"""Test configuration for the viewer tests.

One job: give these tests a scratch directory that is guaranteed writable.

This machine (and any sandboxed CI) may deny access to the OS temporary
directory, which makes pytest's ``tmp_path`` fail at *setup* with a
``PermissionError`` that says nothing about the code under test.  The fixtures
here provide a checkout-local alternative, so the suite runs anywhere.
"""

from __future__ import annotations

import shutil
import uuid
from pathlib import Path

import pytest

#: Workspace-local scratch root; ``.tmp/`` is ignored by git.
_SCRATCH_ROOT = Path(__file__).resolve().parent / ".tmp"


@pytest.fixture
def scratch() -> Path:
    """A per-test, writable directory inside the checkout.

    Yields
    ------
    pathlib.Path
        Empty directory, removed after the test (best effort: a sandbox may
        forbid the removal, which must not fail a passing test).
    """
    _SCRATCH_ROOT.mkdir(parents=True, exist_ok=True)
    target = _SCRATCH_ROOT / f"case-{uuid.uuid4().hex[:12]}"
    target.mkdir(parents=True, exist_ok=True)
    try:
        yield target
    finally:
        shutil.rmtree(target, ignore_errors=True)
