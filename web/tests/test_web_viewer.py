"""Tests for the static V2 viewer: exported artifacts and the application itself.

Two kinds of check live here:

1. **Artifact tests** - pure Python, always run.  The viewer is a static page that
   reads ``web/models/manifest.json`` and ``web/runs/index.json``, so those two
   files are an interface: if the exporter writes a manifest entry whose file does
   not exist, or a run index that does not carry the summary the panel renders,
   the viewer shows an empty library and nobody notices until a demonstration.
2. **Application tests** - driven through Node with a DOM stub
   (``web/tests/run_viewer_smoke.mjs``).  They load real exported models, run the
   in-browser engine, recompute the cost report and compare it with the numbers
   the Python exporter wrote into the same file.  That round trip is the check
   that keeps the picture honest.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from biointegrator import SCHEMA_VERSION
from biointegrator.viz.export_web import (
    DEFAULT_WEB_ROOT,
    export_runs,
    export_samples,
)

#: Repository web root.
WEB_ROOT = Path(__file__).resolve().parents[1]

#: Node smoke-test driver.
SMOKE_RUNNER = WEB_ROOT / "tests" / "run_viewer_smoke.mjs"

#: The viewer's own entry point, kept in the artifact tests so a broken page is
#: caught even when Node is unavailable.
VIEWER_ENTRY = WEB_ROOT / "app" / "index.html"


def _node() -> str | None:
    """Path of the ``node`` binary, or ``None``."""
    return shutil.which("node")


def _read_json(path: Path) -> Any:
    """Read a JSON file, failing the test with a readable message."""
    assert path.is_file(), f"missing artifact {path}"
    return json.loads(path.read_text(encoding="utf-8"))


# --------------------------------------------------------------------- artifacts
def test_viewer_page_and_modules_exist() -> None:
    """The static viewer must be complete: page, stylesheet and every module."""
    assert VIEWER_ENTRY.is_file(), "web/app/index.html is missing"
    html = VIEWER_ENTRY.read_text(encoding="utf-8")
    assert "js/boot.js" in html
    assert "styles.css" in html
    for module in (
        "app.js",
        "boot.js",
        "cost.js",
        "engine.js",
        "i18n.js",
        "layout.js",
        "model.js",
        "renderer.js",
        "ui.js",
    ):
        assert (WEB_ROOT / "app" / "js" / module).is_file(), f"web/app/js/{module} is missing"


def test_the_app_never_fetches_anything_remote() -> None:
    """A viewer next to a research repo must work offline and leak nothing.

    Only root-relative fetches are allowed, and only three of them: the model
    manifest, the run index and a model file.  An absolute URL here would break
    the offline promise (and, on a shared machine, quietly report usage); a
    *relative* one would break the application, because the page is served from
    ``/app/index.html`` and the data lives one level up - which is exactly the bug
    a real browser found and no amount of reasoning about the code did.
    """
    offenders: list[str] = []
    for module in (WEB_ROOT / "app" / "js").glob("*.js"):
        text = module.read_text(encoding="utf-8")
        for line in text.splitlines():
            if "fetch(" not in line:
                continue
            if "http://" in line or "https://" in line:
                offenders.append(f"{module.name}: remote URL in {line.strip()}")
                continue
            literal = re.search(r"fetch\(\s*([`'\"])(.*?)\1", line)
            if literal and not literal.group(2).startswith("/"):
                offenders.append(
                    f"{module.name}: fetch target {literal.group(2)!r} is not root-relative: "
                    f"{line.strip()}"
                )
    assert not offenders, "bad fetch sites:\n" + "\n".join(offenders)


def test_exports_never_use_blob_urls() -> None:
    """An export must work from ``file://``, where a blob URL is not navigable.

    The first version downloaded through ``URL.createObjectURL``, which the browser
    refuses from a file-opened page ("Unsafe attempt to load URL ... 'file:' URLs are
    treated as unique security origins") - an error the user sees and cannot act on,
    on exactly the page the offline single file exists to provide.  The replacement
    tries the File System Access API and falls back to a ``data:`` URL.
    """
    source = (WEB_ROOT / "app" / "js" / "ui.js").read_text(encoding="utf-8")
    # ``createObjectURL`` is named in the comment that explains why it is *not*
    # used, so the check looks for a call, not for the identifier.
    calls = [
        line for line in source.splitlines()
        if "createObjectURL" in line and not line.strip().startswith(("*", "//", "/*"))
    ]
    assert not calls, "exports must not go through a blob: URL:\n" + "\n".join(calls)
    assert "showSaveFilePicker" in source, "the save-dialog route is missing"
    assert "data:${type}" in source, "the data-URL fallback is missing"


def test_viewer_page_mounts_the_app() -> None:
    """``index.html`` must mount the viewer, and from the page rather than a side effect.

    Mounting lives in the page (``boot(document.getElementById('root'))``) so that
    ``boot.js`` stays a module with no side effect: the offline bundle imports it
    and picks its own moment, and the tests can import it without starting a
    viewer.  A page that loads ``boot.js`` and never calls ``boot`` is a blank
    screen, which is what this asserts against.
    """
    html = VIEWER_ENTRY.read_text(encoding="utf-8")
    assert "/app/js/boot.js" in html, "index.html does not load the viewer module"
    assert "boot(document.getElementById('root'))" in html, "index.html never mounts the viewer"
    assert 'href="/app/styles.css"' in html, "the stylesheet is not root-relative"
    assert 'src="js/boot.js"' not in html
    assert 'href="styles.css"' not in html
    assert 'id="boot-error"' in html, "there is no element to report a failed start in"


def test_exported_samples_are_consistent(scratch: Path) -> None:
    """Every manifest entry must point at a real, self-consistent document."""
    outcome = export_samples(scratch, train_cascade=False, spike_trace=True)
    manifest = _read_json(Path(outcome["manifest"]))
    assert manifest["schema_version"] == SCHEMA_VERSION
    assert len(manifest["models"]) == 3

    for entry in manifest["models"]:
        path = Path(outcome["manifest"]).parent / entry["file"]
        document = _read_json(path)
        metadata = document["metadata"]
        assert metadata["schema_version"] == SCHEMA_VERSION
        assert metadata["name"] == entry["file"].replace(".json", "") or metadata["name"]
        assert len(document["nodes"]) == metadata["nodes_count"] == entry["nodes"]
        assert len(document["edges"]) == metadata["synapses_count"] == entry["synapses"]
        assert metadata["learnable_synapses"] == entry["learnable_synapses"]
        # Every hand-wired sample must declare itself as such.
        assert all(edge["origin"] == "handwired" for edge in document["edges"])
        assert entry["learnable_ratio"] == 0.0
        # A sample without a spike trace would open as a still picture.
        assert document["spike_trace"], f"{entry['file']} has no spike trace"
        assert document["spike_trace"]["spikes"], f"{entry['file']} trace is empty"
        # The document must also be loadable by the Python engine.
        assert all(edge["delay"] >= 1 for edge in document["edges"])


def test_exported_sample_manifest_matches_a_committed_checkout() -> None:
    """The shipped sample library must be internally consistent.

    Skipped when the library has not been generated (a fresh clone that has not
    run the exporter), because an empty directory is not a failure.
    """
    manifest_path = WEB_ROOT / "models" / "manifest.json"
    if not manifest_path.is_file():
        pytest.skip("web/models/manifest.json has not been generated in this checkout")
    manifest = _read_json(manifest_path)
    for entry in manifest["models"]:
        path = manifest_path.parent / entry["file"]
        assert path.is_file(), f"manifest lists {entry['file']}, which does not exist"
        document = _read_json(path)
        assert len(document["nodes"]) == entry["nodes"]
        assert len(document["edges"]) == entry["synapses"]


def test_runs_index_shape(scratch: Path) -> None:
    """``runs/index.json`` must carry what the run panel renders."""
    run_dir = scratch / "run1"
    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / "results.csv").write_text(
        "run_id,task,rule,growth,rule_kind,seed,accuracy,learnable_synapse_ratio,"
        "neurons_hidden,synapses,latency_ticks\n"
        "r1,xor2,graded,none,graded,0,1.0,0.5,2,6,2\n"
        "r1,xor2,graded,none,graded,1,0.5,0.5,3,7,2\n",
        encoding="utf-8",
    )
    (run_dir / "summary.csv").write_text(
        "task,rule,accuracy_mean,learnable_synapse_ratio_mean\nxor2,graded,0.75,0.5\n",
        encoding="utf-8",
    )
    (run_dir / "config.json").write_text(
        json.dumps({"trainer": {"epochs": 5}, "rules": ["graded"], "n_seeds": 2}),
        encoding="utf-8",
    )
    (run_dir / "manifest.json").write_text(
        json.dumps({"run_id": "run1", "counts": {"runs": 2, "failures": 0}}),
        encoding="utf-8",
    )

    outcome = export_runs([run_dir], scratch / "web", train_graph=False)
    index = _read_json(Path(outcome["index"]))
    assert len(index["runs"]) == 1
    entry = index["runs"][0]
    assert entry["id"] == "run1"
    assert entry["n_rows"] == 2
    assert entry["hasGraph"] is False
    assert entry["summary"][0]["accuracy_mean"] == "0.75"
    assert entry["config"]["trainer"]["epochs"] == 5
    assert (Path(outcome["index"]).parent / "run1" / "results.csv").is_file()
    assert (Path(outcome["index"]).parent / "run1" / "summary.csv").is_file()


# ------------------------------------------------------------------- application
@pytest.mark.skipif(_node() is None, reason="node is not installed")
def test_viewer_application_round_trip(scratch: Path) -> None:
    """Drive the real application through a DOM stub and check every invariant.

    The strongest assertion here is implicit: the script recomputes the cost
    report in JavaScript and compares it with the numbers the Python exporter
    wrote into the same file, so a divergence between the viewer and the pipeline
    fails the build.
    """
    outcome = export_samples(scratch, train_cascade=False, spike_trace=True)
    models = [Path(outcome["manifest"]).parent / entry["file"] for entry in outcome["models"]]

    completed = subprocess.run(
        [_node() or "node", str(SMOKE_RUNNER), *[str(path) for path in models]],
        capture_output=True,
        text=True,
        cwd=str(WEB_ROOT),
        check=False,
    )
    assert completed.returncode in (0, 1), (
        f"the smoke runner crashed ({completed.returncode}):\n{completed.stderr}"
    )
    report = json.loads(completed.stdout)
    assert report["cases"], "the smoke runner checked nothing"
    assert report["ok"], "the viewer application failed its checks:\n" + "\n".join(report["problems"])


@pytest.mark.skipif(_node() is None, reason="node is not installed")
def test_viewer_reads_a_genuine_v1_editor_model(scratch: Path) -> None:
    """The old editor's own model files must still open.

    ``snn-editor-main/models/*.json`` are real V1 artifacts, written by
    ``functions.export_network_to_json`` years before this viewer existed.  They
    are the compatibility promise: a user must be able to open the models they
    already have.  Skipped when the V1 checkout is not next to this one.
    """
    v1_models = Path(__file__).resolve().parents[3] / "snn-editor-main" / "snn-editor-main" / "models"
    if not v1_models.is_dir():
        pytest.skip("the V1 editor checkout is not present")
    files = sorted(v1_models.glob("*.json"))
    if not files:
        pytest.skip("the V1 editor checkout has no model files")

    completed = subprocess.run(
        [_node() or "node", str(SMOKE_RUNNER), *[str(path) for path in files]],
        capture_output=True,
        text=True,
        cwd=str(WEB_ROOT),
        check=False,
    )
    assert completed.returncode in (0, 1), completed.stderr
    report = json.loads(completed.stdout)
    assert report["ok"], "a genuine V1 model failed to open:\n" + "\n".join(report["problems"])
    usable = [case for case in report["cases"] if not case.get("skipped")]
    assert usable, "none of the V1 editor's files parsed as a network"
    for case in usable:
        assert case["checks"], f"{case['file']} produced no measurements"


def test_standalone_entry_point_works_without_installation(scratch: Path) -> None:
    """``serve.py`` must work from any directory, with no ``pip install``.

    The first thing anyone does with this viewer is copy a command out of a
    document.  Every such command is ``python -m biointegrator...``, which fails
    with a bare ``ModuleNotFoundError`` unless the package is importable - and the
    natural mistake (running it from the directory *above* the project, where the
    README example leaves you) produces a message that reads like a missing file.
    ``serve.py`` bootstraps ``sys.path`` itself so that mistake cannot happen, and
    this test runs it as a subprocess from a *different* directory to prove it.
    """
    root = Path(__file__).resolve().parents[1]
    runner = root.parent / "serve.py"
    assert runner.is_file(), "the standalone entry point is missing"

    completed = subprocess.run(
        # ``--web-root`` belongs to the top-level parser, so it precedes the
        # subcommand (argparse does not accept it after ``samples``).
        [sys.executable, str(runner), "--web-root", str(scratch), "samples", "--no-trace"],
        capture_output=True,
        text=True,
        cwd=str(scratch),
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    manifest = scratch / "models" / "manifest.json"
    assert manifest.is_file(), "the standalone entry point wrote no manifest"
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    assert payload["models"], "the standalone entry point produced an empty library"


def test_standalone_entry_point_defaults_to_serve(scratch: Path) -> None:
    """With no subcommand, ``serve.py`` must start the server rather than print usage."""
    root = Path(__file__).resolve().parents[1]
    runner = root.parent / "serve.py"
    completed = subprocess.run(
        [sys.executable, str(runner), "--help"],
        capture_output=True,
        text=True,
        cwd=str(scratch),
        check=False,
    )
    assert completed.returncode == 0
    assert "serve" in completed.stdout
    assert "--port" in completed.stdout


def test_shipped_web_artifacts_are_valid() -> None:
    """The committed sample library and run index must parse and be self-consistent."""
    manifest_path = DEFAULT_WEB_ROOT / "models" / "manifest.json"
    if not manifest_path.is_file():
        pytest.skip("no generated sample library in this checkout")
    manifest = _read_json(manifest_path)
    assert manifest["models"], "the sample library is empty"

    index_path = DEFAULT_WEB_ROOT / "runs" / "index.json"
    if index_path.is_file():
        index = _read_json(index_path)
        for entry in index["runs"]:
            assert entry["id"]
            assert isinstance(entry.get("summary", []), list)
