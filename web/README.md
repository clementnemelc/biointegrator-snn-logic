# BioIntegrator V2 web viewer

A static page that draws a BioIntegrator network, replays its spikes and reports
the same metrics the offline pipeline does - next to the code, with no build step,
no framework and no network access.

## Two ways to open it

**1. The single file (recommended first try).** Double-click

```
web/biointegrator-viewer.html
```

It is the whole viewer with the sample models embedded: no server, no network,
nothing to install. Works from a USB stick, an email attachment, or a remote
desktop where a locally started server is not reachable. Rebuild it after changing
anything under `app/` with:

```bash
python -m biointegrator.viz.bundle
```

**2. Served** - needed for *new* data, because a page cannot read arbitrary files
from disk:

```bash
cd biointegrator-v2

# produce the artifacts the viewer reads
python serve.py samples                 # hand-wired circuits (add --train-cascade)
python serve.py runs results/<run_id>   # publish a sweep

# serve it (ES modules cannot be loaded from file://)
python serve.py --port 8765
#    -> http://127.0.0.1:8765/app/index.html
```

`serve.py` needs no installation; `python -m biointegrator.viz.export_web serve`
does the same thing from inside the project directory (or from anywhere after
`pip install -e .`).

Opening `app/index.html` directly from the filesystem does not work - the browser
refuses to `import` a module over `file://`. The page detects that and says so,
pointing at the single file above instead of leaving a black screen.

### Deep links

The served page and the single file both accept query parameters, so a figure or a
bug report can point at an exact state:

```
?model=full_adder_handwired.json   which model to load
?sim=1&inputs=100                  start simulation mode with those input switches
?tick=3                            seek to this tick of the trace / trial
?lang=en&theme=light               interface language and theme
?layout=canvas-only                all | canvas-inspector | canvas-only
?hints=0                           hide the simulation status row
```

### The canvas comes first

Panel widths are adjustable and the canvas takes whatever is left:

* **drag** the thin line between a panel and the canvas to resize it;
* **double-click** that line to collapse or restore the panel;
* the toolbar's ◧ ◨ buttons toggle the left and right panels, and ⛶ gives the
  canvas the whole window;
* the **Layout** section in the help tab offers three presets - *Everything*,
  *Canvas + properties*, *Full-width canvas* - and a reset.

The layout is remembered between sessions. It is built on flexbox rather than
``grid-template-columns`` for a concrete reason: ``hidden`` removes an element from
grid placement, so a hidden panel moved the canvas into an implicit zero-width
column and the canvas collapsed - but only in the full-canvas layout, which is
precisely the one someone reaches for when the canvas feels cramped. That bug is
now pinned by a test of the layout contract and by a browser probe
(``web/tests/cdp_probe.mjs``) that measures real geometry.

### The canvas has no hint overlay

The keyboard/pointer hint bubble that used to sit on the canvas is **removed**, not
hidden: it covered the editing surface (a wrapped sentence grew into a full-height
column), and its collapse control misbehaved. Guidance lives where it does not
compete with the drawing:

* the **help tab** documents every shortcut, the file formats and the layout;
* the one instruction that is genuinely contextual - "source: X → click the target"
  while wiring, or the multi-selection count - is drawn **on the canvas**, attached
  to the neuron or the selection it concerns, so it cannot cover anything else.

The only remaining canvas overlay is the simulation status row (phase order, and
whether a recorded trace is playing). It appears only while simulating, only when
there is something to report, holds one line in the bottom-left corner, and has its
own `✕`. `?hints=0` turns it off.

---

## Why this exists, and what it replaced

V1's `snn-editor` was a good tool with one structural problem: **the viewer and
the simulator were different programs with different semantics**. Its in-browser
engine had a 15-slot delay line, a `0.85` leak, a hard `v = 0` reset and no
refractory relative threshold; the Python engine it was supposed to be showing
had none of those things. Every picture was therefore an approximation of a
measurement, and nothing in the file format recorded which synapses a learning
rule had actually acquired - the project's headline metric was invisible in the
one place a human looks.

This viewer keeps the interaction model V1 got right and fixes the semantics:

| kept from V1 | changed |
|---|---|
| single toolbar, full-width canvas, right-hand inspector, minimap, toasts | nodes can be dragged and the position survives |
| layer/depth columns, green solid = excitatory, red dashed = inhibitory | plasticity is drawn: learnable vs hand-wired vs frozen |
| step / play / prev / next tick with a progress bar and `FIRED!` labels | the in-browser engine is a port of the V2 core, checked tick by tick |
| multi-select and batch editing of thresholds, weights, delays, signs | the example library reads a local manifest, not the GitHub API |
| undo/redo, autosave, a suppressible delete confirmation | light theme, complete zh/en translations, working `Del` key |

---

## Files

```
web/
├── biointegrator-viewer.html   GENERATED single-file viewer (offline, no server)
├── app/
│   ├── index.html          the page (root-relative asset paths)
│   ├── styles.css          theme, layout, panels (dark + light)
│   └── js/
│       ├── boot.js         starts the app; explains a load failure
│       ├── app.js          application shell: state, page layout, overlays, drawing
│       ├── panels.js       right-hand tabs: properties, metrics, runs, help
│       ├── simulation.js   timeline controls, engine, trace / trial playback
│       ├── interaction.js  pointer and keyboard input, selection, wiring
│       ├── editing.js      document edits, dialogs, export
│       ├── library.js      URL state, model / run library, loading documents
│       ├── model.js        the three document dialects -> one NetworkDoc
│       ├── engine.js       port of core/{neuron,delay_line,engine}.py
│       ├── cost.js         port of cost/{budget,estimator}.py metrics
│       ├── layout.js       depth-column layout
│       ├── renderer.js     canvas drawing and hit-testing
│       ├── i18n.js         zh / en strings
│       └── ui.js           dependency-free DOM helpers
├── models/                 generated samples + manifest.json
├── runs/                   generated sweep summaries + index.json
└── tests/                  Node + pytest checks (see below)
```

The viewer is **pure ES modules**: no bundler, no `node_modules`, no CDN. That is
a deliberate constraint - a viewer shipped next to a research codebase has to
still open in five years, and a toolchain is the first thing to rot. The single
file is produced by a ~300-line Python bundler rather than an npm dependency,
which keeps the promise: the only requirement to rebuild it is the same Python
that runs the simulator.

---

## What it reads

Three dialects, detected from the document itself:

1. **schema-2** (`biointegrator.io.schema`, written by
   `python -m biointegrator.viz.export_web samples`) - stable integer ids,
   `role` / `depth` / `frozen` per node, `plastic` / `frozen` / `learnable` /
   `origin` per synapse, run metadata and an optional compact spike trace.
2. **legacy viewer format** (`biointegrator.viz.adapter.to_viewer_dict`), including
   the provenance block this exporter adds so a round trip through the old format
   does not lose the headline metric.
3. **raw V1 models** (`functions.export_network_to_json`), i.e. the files the old
   editor already has on disk. `delay = 0` is normalised to `1` exactly as
   `io.schema.from_v1_document` does, and a file with no provenance block is
   reported as "every synapse hand-wired" - imported wiring is never silently made
   trainable.

Also supported: `results/<run_id>/` directories (summary tables, per-seed rows,
config snapshot, manifest) and a regenerated `network_graph.json` per condition.

---

## Metrics, and why they are computed twice

The viewer recomputes the cost report in JavaScript rather than trusting the file:

```
critical_path_ticks   longest delayed path          (cost.budget._latency_graph + structure.graph.critical_path)
learnable_ratio       plastic and not frozen / all  (Network.learnable_synapse_ratio)
energy_proxy          Σ_pre_spikes |w|              (cost.estimator, weights-dependent form)
violations            budget comparison             (cost.budget.check_budget)
```

Every formula is a transcription, and `web/tests/test_web_viewer.py` compares the
JavaScript result against the numbers the Python exporter wrote into the same
file. If the two ever disagree, the suite fails - because a viewer that disagrees
with the pipeline is worse than no viewer.

**The energy proxy is a dimensionless comparison quantity, not a measured energy.**
The interface says so wherever the number appears.

---

## The in-browser engine

`js/engine.js` is a semantic port of `biointegrator/core/`, not a lookalike:

* two waves per tick (inhibitory first by default, configurable), which is the
  asymmetry the published full-adder solution exploits;
* a delay line per neuron: a spike emitted on tick `t` with delay `d` is
  integrated on tick `t + d`;
* per-neuron parameters (`threshold`, `v_pos_leak`, `v_neg_leak`, `v_reset`,
  refractory counters, `rel_alpha`, delay-line size) read from the document when
  it carries them, defaulting to the V1 constants otherwise;
* neurons visited by ascending depth, then creation order - floating-point
  accumulation order is part of the semantics;
* no plasticity and no growth: the viewer shows the *result* of a rule, it never
  applies one.

Parity is checked, not asserted: `web/tests/test_engine_parity.py` drives the
Python engine over five cases (two hand-wired circuits, a mixed-sign/mixed-delay
network, single-input and temporal stimuli), records every tick's spikes,
membrane potentials and delivered-event counts, and has Node replay the same case
through the browser engine. Potentials are compared at `1e-9`, so a real semantic
difference cannot hide behind rounding.

---

## Tests

```bash
cd biointegrator-v2
python -m pytest web/tests -v          # artifact + application tests
python -m pytest                       # the whole suite, including these
```

| test | what it protects |
|---|---|
| `test_engine_parity.py` | the browser engine reproduces the Python core tick by tick (needs `node`; skips with a message when it is absent) |
| `test_web_viewer.py` | artifact shape, the manifest/run index as an interface, **root-relative fetch sites**, offline-only, `serve.py` bootstrap, and the whole application driven through a DOM stub |
| `test_web_bundle.py` | the single-file viewer is not stale, carries no ESM syntax or remote reference, and **runs** (via `run_bundle_smoke.mjs`) |
| `run_viewer_smoke.mjs` | the real `app.js` under a DOM stub: load a model, run a trial, recompute the cost report, edit, undo, draw, export, re-import |
| `run_bundle_smoke.mjs` | the generated single file executed for real: does the application come up with the embedded models? |

The smoke tests are not mock-ups: they boot the actual `App` class with a stubbed
DOM. They have earned their keep three times over. The served viewer's smoke test
caught a `fetch` whose error path silently discarded the manifest (the library
rendered empty with no error anywhere); a real browser then caught that
`models/manifest.json` is `/app/models/manifest.json` when resolved against
`/app/index.html`. The bundle smoke test caught three more, all invisible to a
"does it build" check: an aliased import rewritten with the names swapped, a
top-level name collision from concatenating modules, and a data-backed `fetch`
that was defined but never installed. Two of those also fixed real code rather
than test code - `reportFailure` used to recurse until the stack overflowed when
the page had no error placeholder, and the app trusted that a mount point existed.

---

## Keyboard and pointer reference

| input | effect |
|---|---|
| scroll | zoom around the cursor |
| right/middle drag | pan |
| left click | select a neuron or synapse |
| Shift/Ctrl+Click | add to the selection |
| drag a neuron | move it (the position is kept, and undoable) |
| double click | focus a neuron and dim the rest |
| right-click a neuron | start a wire from it |
| `Del` / `Backspace` | delete the selection (with confirmation) |
| `Ctrl+Z` / `Ctrl+Y` | undo / redo |
| `Space` | play / pause the recorded trace |
| `Esc` | cancel a pending wire, close a dialog |

---

## Adding a model to the library

```bash
python serve.py samples --train-cascade --epochs 200
python serve.py runs results/20261007T030000Z --task full_adder --rule cascade
python -m biointegrator.viz.bundle        # refresh the single-file viewer
```

`samples` rebuilds the deterministic hand-wired circuits, optionally trains one,
writes `models/*.json` and rewrites `models/manifest.json`. `runs` copies the
summary tables into `runs/<run_id>/`, writes `runs/index.json`, and regenerates
the chosen condition's network so a sweep can be inspected as a graph rather than
only as a CSV. Both are idempotent, and both record their provenance (package
version, git commit, seed, rule) inside the artifacts.

Nothing in the app needs to change to add a model: the library is data. The
single-file viewer embeds whatever is in `models/` and `runs/` at build time, so
it must be rebuilt (one command, no toolchain) to carry new data - which is also
why it can never silently show a different model than the served page.

---

## Known limitations

* **No plasticity editing beyond the flags.** The viewer can mark a synapse
  learnable or frozen and edit its weight, but it does not run a rule - training
  belongs to `bench.run`.
* **Layout is deterministic, not pretty.** Depth columns plus one barycentre pass
  remove most crossings in the 7-40 neuron circuits this targets; the 108-neuron
  4-bit multiplier reads better zoomed in, and manual dragging is the escape hatch.
* **The trace is one stimulus.** An exported trace replays the busiest pattern of
  the matching task (all-zero patterns draw a still picture and are avoided), so
  the animation shows one presentation, not a sweep.
* **Big graphs are drawn eagerly.** 223 synapses are fine; a 10 000-synapse network
  would need spatial indexing and level-of-detail, which is not implemented.
* **No compare view.** Two models cannot be shown side by side yet.
