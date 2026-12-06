"""Tests for the offline single-file viewer (``web/biointegrator-viewer.html``).

The viewer is normally served, but browsers refuse ES-module imports over
``file://``, and a served viewer is useless when the browser cannot reach the
machine running the server - a real case on a locked-down or remote desktop.  The
offline bundle answers both: one HTML file, modules rewritten as classic scripts,
the sample models embedded, nothing fetched.

What these tests protect
------------------------
The bundle is a *derivation* of the modules, so it can silently drift or silently
break.  Three real bugs lived in the first version of ``viz/bundle.py``, all
invisible until the file was executed in a browser: an aliased import was
rewritten with the imported/local names swapped, concatenating the modules let one
module's top-level name collide with the bundle entry variable, and the
data-backed ``fetch`` was defined but never installed.  So the tests are:

* a **staleness** check (the checked-in file must match a fresh build), and
* a **runtime** check (``run_bundle_smoke.mjs`` executes the generated script under
  a DOM stub and asserts the application comes up with the embedded models).
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from biointegrator.viz.bundle import (
    BUNDLE_NAME,
    BUNDLE_ENTRY_CALL,
    build_bundle,
    collect_data,
    module_order,
    rewrite_module,
)

#: Repository web root.
WEB_ROOT = Path(__file__).resolve().parents[1]

#: The checked-in bundle.
BUNDLE = WEB_ROOT / BUNDLE_NAME

#: Node driver that executes the bundle.
SMOKE_RUNNER = WEB_ROOT / "tests" / "run_bundle_smoke.mjs"


def _node() -> str | None:
    """Path of the ``node`` binary, or ``None``."""
    return shutil.which("node")


def _normalise(html: str) -> str:
    """Strip the generation timestamp so two builds can be compared.

    Two earlier versions of this regex failed silently, which shows up as a
    false-positive "the bundle is stale" and sends you looking for a source change
    that does not exist: ``[^ ]+`` left the ``+00:00`` offset behind, and anchoring
    on the literal ``generated at`` missed because the timestamp sits in a meta
    tag.  So this matches the ISO instant itself, anywhere in the file, and the
    test asserts that the normalisation actually removed something.
    """
    return re.sub(
        r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[.]\d+)?[+-]\d{2}:\d{2}",
        "<t>",
        html,
    )


def test_bundle_is_not_stale(scratch: Path) -> None:
    """The committed bundle must equal a fresh build of the current sources.

    A stale bundle is worse than a missing one: it opens, it looks right, and it
    quietly shows a previous version of the interface.
    """
    built = build_bundle(WEB_ROOT, output=scratch / BUNDLE_NAME)
    fresh = _normalise(built.read_text(encoding="utf-8"))
    assert "<t>" in fresh, "the normalisation did not remove a timestamp; the check would be vacuous"
    if not BUNDLE.is_file():
        pytest.skip(f"{BUNDLE_NAME} has not been generated; run python -m biointegrator.viz.bundle")
    committed = _normalise(BUNDLE.read_text(encoding="utf-8"))
    assert committed == fresh, (
        f"{BUNDLE_NAME} is stale; regenerate it with "
        "python -m biointegrator.viz.bundle"
    )


def test_bundle_is_self_contained() -> None:
    """No ESM syntax, no external references, and the data is embedded."""
    html = BUNDLE.read_text(encoding="utf-8")
    # No ``import``/``export`` statements may survive the rewrite.  The words do
    # appear in comments, so the check is anchored to the start of a line.
    offenders = [
        line
        for line in html.splitlines()
        if re.match(r"\s*(import|export)\s+[\w{*'\"]", line)
    ]
    assert not offenders, "ESM syntax survived the rewrite:\n" + "\n".join(offenders[:5])

    # Nothing may be loaded from another origin.  Two kinds of URL are legitimately
    # present and are not dependencies: XML namespace identifiers
    # (``http://www.w3.org/2000/svg``) and the help text that names the local
    # server URL.
    remote_lines = [
        line
        for line in html.splitlines()
        if ("http://" in line or "https://" in line)
        and "www.w3.org" not in line
        and "127.0.0.1" not in line
    ]
    assert not remote_lines, "remote references in the bundle:\n" + "\n".join(remote_lines[:5])
    assert "<link rel=" not in html, "the bundle must inline its stylesheet"
    assert BUNDLE_ENTRY_CALL in html, "the bundle does not start the application"

    # Every entry of the embedded manifest must have its document embedded too.
    data = collect_data(WEB_ROOT)
    manifest = data["/models/manifest.json"]
    for entry in manifest["models"]:
        assert f"/models/{entry['file']}" in data, f"{entry['file']} is missing from the bundle"
    assert "/runs/index.json" in data


def test_alias_imports_are_rewritten_correctly() -> None:
    """A unit check of the rewrite rule that produced the first real bug.

    ``import { boot as start } from './app.js'`` must become
    ``const { boot: start } = ...``.  Emitting ``const { boot }`` instead silently
    drops the alias and redeclares the local name, which is a syntax error the
    moment the module also declares it.
    """
    source = "import { boot as start } from './app.js';\nexport function go() { return start; }\n"
    rewritten = rewrite_module(source, "app/js/x.js", "x.js")
    assert "const { boot: start } = __bi_module('./app.js');" in rewritten
    assert "return { go: go };" in rewritten


def test_module_order_puts_dependencies_first() -> None:
    """The bundle is executed top to bottom, so the order is part of correctness."""
    order = module_order(WEB_ROOT)
    assert order[-1] == "app/js/boot.js", "the entry point must be defined last"
    assert order.index("app/js/engine.js") < order.index("app/js/app.js")
    assert order.index("app/js/model.js") < order.index("app/js/app.js")
    assert order.index("app/js/ui.js") < order.index("app/js/app.js")


@pytest.mark.skipif(_node() is None, reason="node is not installed")
def test_bundle_includes_the_latest_module_source() -> None:
    """A stale bundle must fail, not quietly serve last week's interface.

    The collapse button was a no-op in exactly this way: the sources were fixed, the
    generated single file still held the old module, and the user kept opening the
    old file.  A "does it build" check cannot see that; comparing the *content* can.
    Each module's distinctive current source text is looked for in the bundle, with
    one sentinel per module so a deleted function or an unshipped fix is caught.
    """
    sentinels = {
        "app.js": "_buildOverlays()",
        "renderer.js": "monoFont(weight, size)",
        "ui.js": "showSaveFilePicker",
        "model.js": "normaliseSchema2",
        "engine.js": "createEngine",
        "cost.js": "criticalPathTicks",
    }
    html = BUNDLE.read_text(encoding="utf-8")
    missing = [name for name, needle in sentinels.items() if needle not in html]
    assert not missing, (
        "the bundle does not contain the current source of: "
        + ", ".join(missing)
        + " - regenerate it with python -m biointergator.viz.bundle"
    )
    assert "__bi_define('./boot.js'" in html, "the bundle has no entry module"


@pytest.mark.skipif(_node() is None, reason="node is not installed")
def test_bundle_runs_and_loads_its_embedded_library() -> None:
    """Execute the generated script and check the application came up.

    This is the test that would have caught all three bundler bugs: it runs the
    real generated code, not a description of it.
    """
    assert BUNDLE.is_file(), f"{BUNDLE_NAME} is missing"
    completed = subprocess.run(
        [_node() or "node", str(SMOKE_RUNNER), str(BUNDLE)],
        capture_output=True,
        text=True,
        cwd=str(WEB_ROOT),
        check=False,
    )
    assert completed.returncode in (0, 1), f"the smoke runner crashed:\n{completed.stderr}"
    report = json.loads(completed.stdout)
    assert report["ok"], "the offline bundle failed:\n" + "\n".join(report["problems"])
    assert report["modulesFound"] >= 9, "the bundle is missing modules"
    assert report["models"] >= 3, "the embedded model library did not load"
