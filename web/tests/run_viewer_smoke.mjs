/**
 * Headless smoke test of the viewer's application layer.
 *
 * The viewer is a browser application, and "it loads in my browser" is not a
 * check that can run in CI.  This test therefore installs a minimal DOM stub and
 * drives the real modules through their real code paths:
 *
 * * load an exported sample through ``model.readDocument``;
 * * build the engine and run a trial (the simulation mode);
 * * compute the cost report and compare it with the numbers the Python exporter
 *   wrote into the same file - a *round trip*, which is the check that would have
 *   caught every "the viewer disagrees with the pipeline" bug;
 * * edit the document (add a neuron, wire it, delete it) and verify the derived
 *   metrics and undo stack follow;
 * * draw once into a stub canvas context, so a broken renderer call is caught.
 *
 * It is deliberately not a unit-test framework: it prints a JSON report and exits
 * non-zero on failure, and it is invoked by ``web/tests/test_web_viewer.py``.
 *
 * Usage::
 *
 *     node web/tests/run_viewer_smoke.mjs <model.json> [<model.json> ...]
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

/** Repository web root, used to resolve the viewer's own relative data fetches. */
const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------------------------------------------ DOM stub */
class StubClassList {
  constructor() {
    this.tokens = new Set();
  }

  add(...names) {
    for (const name of names) this.tokens.add(name);
  }

  remove(...names) {
    for (const name of names) this.tokens.delete(name);
  }

  toggle(name, force) {
    const wanted = force === undefined ? !this.tokens.has(name) : Boolean(force);
    if (wanted) this.tokens.add(name);
    else this.tokens.delete(name);
    return wanted;
  }

  contains(name) {
    return this.tokens.has(name);
  }
}

class StubNode {}

class StubElement extends StubNode {
  constructor(tag = 'div', owner = null) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = owner;
    this.children = [];
    this.parentNode = null;
    this.style = new Proxy({ cssText: '' }, { set: (target, key, value) => { target[key] = value; return true; } });
    this.classList = new StubClassList();
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.hidden = false;
    this.width = 300;
    this.height = 150;
    this.id = '';
    this._classes = new Set();
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      this.children.push(node);
      if (node instanceof StubElement) node.parentNode = this;
    }
  }

  appendChild(node) {
    this.append(node);
    return node;
  }

  removeChild(node) {
    this.children = this.children.filter((child) => child !== node);
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(key, value) {
    this.attributes[key] = String(value);
    if (key === 'class') this.className = String(value);
  }

  getAttribute(key) {
    return this.attributes[key] ?? null;
  }

  removeAttribute(key) {
    delete this.attributes[key];
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter((entry) => entry !== handler));
  }

  dispatch(type, event = {}) {
    for (const handler of this.listeners.get(type) ?? []) handler({ target: this, ...event });
  }

  getBoundingClientRect() {
    return { x: 0, y: 0, width: this.width, height: this.height, top: 0, left: 0, right: this.width, bottom: this.height };
  }

  getContext() {
    /* One context per element, exactly as a real canvas behaves: a fresh stub per
     * call would silently lose every drawing call the renderer made. */
    if (!this._context) this._context = stubContext(this);
    return this._context;
  }

  setPointerCapture() {}

  releasePointerCapture() {}

  querySelector(selector) {
    const walk = (node) => {
      for (const child of node.children) {
        if (!(child instanceof StubElement)) continue;
        if (matches(child, selector)) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (!(child instanceof StubElement)) continue;
        if (matches(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  get className() {
    return [...this._classes].join(' ');
  }

  set className(value) {
    this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  get classListAll() {
    return this._classes;
  }

  get innerHTML() {
    return '';
  }

  set innerHTML(_value) {
    this.children = [];
  }
}

/** Minimal CSS-selector match: tag, ``.class``, ``#id`` and ``[attr=value]``. */
function matches(node, selector) {
  const text = String(selector).trim();
  if (!text) return false;
  const parts = text.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)((?:\[[^\]]+\])*)$/);
  if (!parts) return false;
  const [, tag, classes, attrs] = parts;
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const token of classes.match(/[.#][\w-]+/g) ?? []) {
    if (token.startsWith('.') && !node.classList.contains(token.slice(1))) return false;
    if (token.startsWith('#') && node.id !== token.slice(1)) return false;
  }
  for (const token of attrs.match(/\[[^\]]+\]/g) ?? []) {
    const [key, rawValue] = token.slice(1, -1).split('=');
    const value = rawValue === undefined ? undefined : rawValue.replace(/^["']|["']$/g, '');
    if (value === undefined) {
      if (node.getAttribute(key.trim()) === null) return false;
    } else if (String(node.getAttribute(key.trim())) !== value) {
      return false;
    }
  }
  return true;
}

/** A canvas 2D context that records what was drawn. */
function stubContext(canvas = null) {
  const calls = { fill: 0, stroke: 0, fillText: 0, fillRect: 0, strokeRect: 0, arc: 0, clearRect: 0 };
  const noop = () => {};
  return {
    calls,
    canvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: '',
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    scale: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    closePath: noop,
    setLineDash: noop,
    clip: noop,
    arc: () => { calls.arc += 1; },
    fill: () => { calls.fill += 1; },
    stroke: () => { calls.stroke += 1; },
    fillRect: () => { calls.fillRect += 1; },
    strokeRect: () => { calls.strokeRect += 1; },
    clearRect: () => { calls.clearRect += 1; },
    fillText: () => { calls.fillText += 1; },
    roundRect: noop,
    measureText: (text) => ({ width: String(text).length * 6 }),
  };
}

function installDom() {
  const document = new StubElement('#document');
  document.createElement = (tag) => new StubElement(tag, document);
  document.createElementNS = (_ns, tag) => new StubElement(tag, document);
  document.createTextNode = (text) => ({ textContent: String(text), nodeType: 3 });
  document.body = new StubElement('body', document);
  document.documentElement = new StubElement('html', document);
  document.documentElement.dataset = {};
  document.getElementById = (id) => document.querySelector(`#${id}`);

  const storage = new Map();
  const localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };

  const window = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1600,
    prompt: () => null,
  };

  globalThis.document = document;
  globalThis.window = window;
  globalThis.Node = StubNode;
  globalThis.localStorage = localStorage;
  globalThis.requestAnimationFrame = (callback) => { callback(0); return 0; };
  /* Only *root-relative* fetches reach the filesystem, and only three are ever
   * issued (``/models/manifest.json``, ``/runs/index.json``, ``/models/<file>``);
   * anything else answers 404, exactly as a missing artifact would in the browser.
   *
   * The leading slash is not cosmetic.  A relative path resolves against the
   * *page* URL in a browser, so ``models/manifest.json`` from ``/app/index.html``
   * means ``/app/models/manifest.json`` and 404s - a bug this stub reproduced only
   * after it started honouring the same rule. */
  globalThis.fetch = async (url) => {
    const text = String(url);
    const target = text.startsWith('/')
      ? resolve(WEB_ROOT, text.slice(1))
      : resolve(WEB_ROOT, 'app', text);
    if (!target.startsWith(WEB_ROOT)) {
      return { ok: false, status: 403, text: async () => '', json: async () => ({}) };
    }
    try {
      const body = readFileSync(target, 'utf8');
      return {
        ok: true,
        status: 200,
        text: async () => body,
        json: async () => JSON.parse(body),
      };
    } catch (error) {
      /* A missing artifact is not an error here: the viewer is required to run
       * with no generated library at all. */
      if (process.env.VIEWER_SMOKE_DEBUG) {
        process.stderr.write(`[fetch stub] ${url} -> ${target}: ${error.code ?? error.message}\n`);
      }
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    }
  };
  /* ``navigator`` is a getter-only global in Node 21+, so it is defined rather
   * than assigned. */
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async () => {} } },
    configurable: true,
    writable: true,
  });
  globalThis.setTimeout = globalThis.setTimeout ?? (() => 0);
  globalThis.clearTimeout = globalThis.clearTimeout ?? (() => {});
  globalThis.URL = globalThis.URL ?? { createObjectURL: () => 'blob:', revokeObjectURL: () => {} };
  globalThis.Blob = globalThis.Blob ?? class { constructor() {} };
  return document;
}

/* ------------------------------------------------------------------- checks */
const problems = [];
const report = { cases: [] };

function check(condition, message) {
  if (!condition) problems.push(message);
  return condition;
}

function close(a, b, tolerance = 1e-9) {
  return Math.abs(a - b) <= tolerance;
}

async function main() {
  const files = process.argv.slice(2);
  if (!files.length) {
    process.stderr.write('usage: node run_viewer_smoke.mjs <model.json> [...]\n');
    process.exit(2);
  }

  const document = installDom();
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);

  const { boot } = await import('../app/js/app.js');
  const model = await import('../app/js/model.js');
  const cost = await import('../app/js/cost.js');
  const engine = await import('../app/js/engine.js');
  const ui = await import('../app/js/ui.js');
  /* ``replace``/``el`` are used directly below to build a pill for the status-row
   * assertions; both come from ui.js (the first version assumed them as globals). */
  const replace = ui.replace;
  const el = ui.el;

  const app = boot(root);
  check(root.children.includes(app.app), 'the application shell was not attached to the document root');
  check(app.header.children.length > 0, 'the header is empty');
  check(app.timeline.children.length > 0, 'the timeline is empty');

  /* The library is the viewer's front door.  ``refreshLibrary`` is async, so it is
   * awaited here: a manifest that exists but never reaches the panel (a wrong
   * relative path, a rejected MIME type, a swallowed error - the old editor's
   * GitHub-API library failed exactly that way) is the failure this catches. */
  await app.refreshLibrary();
  check(app.library.models.length > 0, 'the model library did not load models/manifest.json');
  check(app.library.runs.length > 0, 'the run index did not load runs/index.json');
  if (app.library.errors.length) {
    check(false, `the library reported: ${app.library.errors.join('; ')}`);
  }
  app._renderModels();
  check(app.modelsList.children.length > 0, 'the model list panel stayed empty after loading the manifest');
  app.library.activeRunId = app.library.runs[0]?.id ?? null;
  if (app.library.activeRunId) {
    app.setTab('runs');
    check(app.tabBody.children.length > 0, 'the run panel rendered nothing for a non-empty index');
  }

  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const payload = JSON.parse(text);
    const before = problems.length;
    const caseReport = { file, name: null, checks: [], problems: [] };
    let doc;
    try {
      doc = model.readDocument(text);
    } catch (error) {
      /* A directory of JSON files is not a directory of models: a manifest, a
       * summary or a config snapshot will legitimately fail to parse as a graph,
       * and the honest report is "not a model" rather than a crash. */
      caseReport.problems = [`not a network document: ${error.message}`];
      caseReport.skipped = true;
      report.cases.push(caseReport);
      continue;
    }
    caseReport.name = doc.name;
    check(doc.nodes.length === payload.nodes.length, `${file}: node count differs from the file`);
    check(doc.edges.length === payload.edges.length, `${file}: synapse count differs from the file`);

    /* --- cost round trip: the viewer must agree with the exporter ---------- */
    const exported = payload.metadata?.cost;
    const computed = cost.costReport(doc, {});
    check(
      computed.critical_path_ticks >= 0,
      `${file}: critical path is not a number`,
    );
    if (exported && exported.neurons !== undefined) {
      check(
        computed.neurons === exported.neurons,
        `${file}: viewer counted ${computed.neurons} neurons, exporter reported ${exported.neurons}`,
      );
      check(
        computed.synapses === exported.synapses,
        `${file}: viewer counted ${computed.synapses} synapses, exporter reported ${exported.synapses}`,
      );
      check(
        close(computed.energy_proxy, exported.energy_proxy, 1e-6),
        `${file}: energy proxy ${computed.energy_proxy} != exporter ${exported.energy_proxy}`,
      );
    }
    const manifestRatio = payload.metadata?.learnable_synapse_ratio;
    if (manifestRatio !== undefined) {
      check(
        close(doc.learnableSynapseRatio, manifestRatio, 1e-9),
        `${file}: learnable ratio ${doc.learnableSynapseRatio} != file ${manifestRatio}`,
      );
    }

    /* --- simulation: the engine must run and produce a sane trace ---------- */
    const sim = engine.createEngine(doc);
    check(sim.neurons.size === doc.nodes.length, `${file}: engine built ${sim.neurons.size} neurons`);
    const inputs = sim.inputNeurons().length;
    const trial = sim.runTrial(new Array(inputs).fill(1), 8, { reset: true });
    check(trial.stats.length === 8, `${file}: trial produced ${trial.stats.length} ticks, expected 8`);
    const totalSpikes = Object.values(trial.counts).reduce((a, b) => a + b, 0);
    check(totalSpikes > 0, `${file}: an all-ones stimulus produced no spikes at all`);
    caseReport.ticks = trial.stats.length;
    caseReport.spikes = totalSpikes;

    /* A recorded trace must replay into frames keyed by neuron id. */
    if (doc.spikeTrace || doc.history) {
      const history = model.spikeHistoryOf(doc);
      check(Array.isArray(history) && history.length > 0, `${file}: spike trace did not expand to frames`);
      if (history) {
        const frames = history.map((frame) => Object.values(frame).some((value) => value));
        check(frames.some(Boolean), `${file}: the recorded trace is empty (nothing ever fires)`);
      }
    }

    /* --- editing: load, add, wire, measure, delete ------------------------ */
    check(app.loadText(text, 'smoke'), `${file}: the application refused to load the document`);
    const nodeCountBefore = app.doc.nodes.length;
    const newNeuron = new model.ViewerNode({
      id: app.doc.nextNumericId(),
      label: 'smoke_added',
      depth: doc.depths()[doc.depths().length - 1] + 1,
      role: 'output',
      threshold: 0.5,
    });
    app.edit('smoke add', () => {
      app.doc.nodes.push(newNeuron);
      app.doc.edges.push(new model.ViewerEdge({
        id: app.doc.nextNumericEdgeId(),
        source: Number(doc.nodes[0].id),
        target: Number(newNeuron.id),
        weight: 0.6,
        delay: 1,
        sign: 1,
        plastic: true,
        learnable: true,
        origin: 'edited',
      }));
    });
    check(app.doc.nodes.length === nodeCountBefore + 1, `${file}: adding a neuron did not change the document`);
    check(app.undoStack.length === 1, `${file}: the edit was not recorded in the undo stack`);
    const afterEditRatio = app.doc.learnableSynapseRatio;
    check(afterEditRatio > 0, `${file}: the added learnable synapse is not counted`);
    app.undo();
    check(
      app.doc.nodes.length === nodeCountBefore,
      `${file}: undo did not restore the neuron count (${app.doc.nodes.length} != ${nodeCountBefore})`,
    );

    /* --- rendering: draw once into the stub context ----------------------- */
    app.fit();
    app.render();
    const context = app.canvas.getContext();
    check(context.calls.fill > 0 || context.calls.arc > 0, `${file}: nothing was drawn`);
    check(context.calls.clearRect > 0, `${file}: the canvas was never cleared`);

    /* Canvas text is drawn inside the world transform, so its font size must be
     * divided by the zoom to keep a constant on-screen size.  Getting this
     * backwards (dividing the floored size) makes labels *shrink* as you zoom in -
     * plausible-looking code, wrong output, and invisible to a screenshot taken at
     * the wrong zoom.  This pins the relation. */
    const renderer = app.renderer;
    for (const zoom of [0.4, 1, 1.6, 2.4]) {
      renderer.view = { zoom, panX: 0, panY: 0 };
      const declared = Number(/([\d.]+)px/.exec(renderer.monoFont('600', 10))[1]);
      const onScreen = declared * zoom;
      check(
        Math.abs(onScreen - 10) < 0.05,
        `${file}: at zoom ${zoom} a 10px label renders as ${onScreen.toFixed(2)}px on screen`,
      );
    }
    renderer.view = app.view;

    /* --- export round trip: schema-2 out, schema-2 in --------------------- */
    const schema2 = model.toSchema2(app.doc);
    const reparsed = model.readDocument(JSON.stringify(schema2));
    check(reparsed.nodes.length === app.doc.nodes.length, `${file}: schema-2 export lost neurons`);
    check(reparsed.edges.length === app.doc.edges.length, `${file}: schema-2 export lost synapses`);
    check(
      close(reparsed.learnableSynapseRatio, app.doc.learnableSynapseRatio),
      `${file}: schema-2 export changed the learnable ratio`,
    );

    /* The legacy viewer dialect is lossy by definition, so what is checked is
     * that it is lossy in the *documented* way: counts survive, and a file with
     * no provenance block is never read back as trainable. */
    const viewer = model.toViewerV1(app.doc);
    const reimported = model.readDocument(JSON.stringify(viewer));
    check(reimported.edges.length === app.doc.edges.length, `${file}: legacy viewer export lost synapses`);
    check(
      close(reimported.learnableSynapseRatio, app.doc.learnableSynapseRatio),
      `${file}: the viewer export's provenance block did not round-trip the learnable ratio`,
    );
    const stripped = JSON.parse(JSON.stringify(viewer));
    delete stripped.metadata.provenance;
    const withoutProvenance = model.readDocument(JSON.stringify(stripped));
    check(
      withoutProvenance.edges.every((edge) => edge.learnable === false),
      `${file}: a provenance-free viewer file must not claim learned synapses`,
    );
    check(
      withoutProvenance.issues.some((issue) => issue.severity === 'warning'),
      `${file}: a provenance-free viewer import must warn about the missing plasticity data`,
    );

    caseReport.checks = [
      `nodes=${doc.nodes.length}`,
      `synapses=${doc.edges.length}`,
      `ratio=${doc.learnableSynapseRatio.toFixed(3)}`,
      `latency=${computed.critical_path_ticks}`,
      `slope/energy=${computed.energy_proxy.toFixed(4)}`,
    ];
    caseReport.problems = problems.slice(before);
    report.cases.push(caseReport);
  }

  /* --- the layout must actually give the canvas the room ------------------ */
  /* The stub has no layout engine, so what is checked is the *contract*: the
   * panels carry their widths, a hidden panel carries none, and the stage is the
   * flexible one.  The real geometry is measured in a browser by
   * ``web/tests/cdp_probe.mjs`` - a grid-based first attempt passed this check and
   * still collapsed the canvas in Chrome, because ``hidden`` moves an element out
   * of grid placement entirely. */
  const width = (node) => app.layout.visible.left === undefined ? null : node.style.width;
  check(width(app.leftSidebar) === `${app.layout.left}px`, 'the left panel has no width');
  check(width(app.rightSidebar) === `${app.layout.right}px`, 'the right panel has no width');

  app.togglePanel('left', false);
  check(app.leftSidebar.hidden === true, 'hiding the left panel left it visible');
  check(app.leftSidebar.style.width === '0px', 'a hidden panel still occupies width');
  app.togglePanel('left', true);
  check(app.leftSidebar.hidden === false, 'showing the left panel again failed');
  check(app.leftSidebar.style.width === `${app.layout.left}px`, 'the restored panel has no width');

  app.setLayoutPreset('canvas-only');
  check(
    app.leftSidebar.hidden && app.rightSidebar.hidden,
    'the full-canvas preset did not hide both panels',
  );
  check(
    app.leftSidebar.style.width === '0px' && app.rightSidebar.style.width === '0px',
    'the full-canvas preset left a panel occupying space',
  );
  const summary = app.layoutSummary();
  check(summary.left === 0 && summary.right === 0, 'the full-canvas summary still claims panel width');

  app.rightSplitter.dispatch('pointerdown', { button: 0, clientX: 900, preventDefault: () => {} });
  check(
    app.rightSplitter.classList.contains('dragging'),
    'dragging the right splitter did not mark it as being dragged',
  );

  /* --- the canvas must be free of overlays -------------------------------- */
  /* The keyboard/pointer hint bubble that used to live here is deliberately gone:
   * it covered the editing surface and its collapse control misbehaved, so the
   * removal is asserted rather than trusted.  The status pills remain, because they
   * only appear while simulating and only when there is something to report. */
  check(
    !document.querySelector('.overlay-hint'),
    'the hint bubble is back, and it covers the canvas',
  );
  check(
    !document.querySelector('.overlay-toggle'),
    'the hint toggle button is back',
  );
  check(app.overlayRow !== null, 'the overlay row was not built into the stage');
  check(
    app.stage.children.includes(app.overlayRow),
    'the overlay row is not a child of the stage (it would not be positioned over the canvas)',
  );

  /* Empty status: the row hides itself instead of leaving an empty card. */
  replace(app.statusBar, []);
  app._applyOverlays();
  check(app.overlayRow.hidden === true, 'an empty status row is still occupying the canvas');

  /* With a pill it appears, and its close button hides it. */
  replace(app.statusBar, [el('span.pill', { text: 'demo' })]);
  app._applyOverlays();
  check(app.overlayRow.hidden === false, 'the status row did not appear with content');
  app.statusCard.querySelector('.overlay-close').dispatch('click', { preventDefault: () => {} });
  check(app.overlayRow.hidden === true, 'the status close button did not hide the row');
  check(app.hints.status === false, 'hiding the status row was not remembered');
  app.toggleStatus(true);
  check(app.hints.status === true, 'the status row could not be restored');
  replace(app.statusBar, []);
  app._applyOverlays();

  app.resetLayout();
  check(
    app.layout.visible.left && app.layout.visible.right,
    'resetting the layout did not restore both panels',
  );
  report.problems = problems;
  report.ok = problems.length === 0;
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(problems.length ? 1 : 0);
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exit(3);
});
