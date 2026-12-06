/**
 * Execute the *generated* offline bundle under a DOM stub.
 *
 * Why this test exists
 * --------------------
 * ``web/biointegrator-viewer.html`` is generated: ``viz/bundle.py`` rewrites the
 * ES modules into function-wrapped classic scripts, and three real bugs lived in
 * that rewrite, all of them invisible until the file was actually run:
 *
 * 1. ``import { boot as start }`` became ``const { boot } = ...`` - the imported and
 *    local names were swapped, so every alias was silently dropped and the module
 *    redeclared its own name;
 * 2. concatenating the modules at the top level made one module's ``function boot``
 *    collide with the bundle's own entry variable;
 * 3. the embedded-data ``fetch`` was defined but never installed on ``window``, so
 *    the page rendered while the model library stayed empty and the console filled
 *    with CORS errors.
 *
 * A "does the bundle build" test would have passed through all three.  So this
 * runs the bundle's script for real, with a DOM stub, and asserts the application
 * came up with the embedded models - which is the thing a user sees.
 *
 * Usage::
 *
 *     node web/tests/run_bundle_smoke.mjs <bundle.html>
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';
import vm from 'node:vm';

/* --------------------------------------------------------------- DOM stub ---- */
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
  constructor(tag = 'div') {
    super();
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.classList = new StubClassList();
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.hidden = false;
    this.width = 900;
    this.height = 400;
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

  removeEventListener() {}

  getBoundingClientRect() {
    return { x: 0, y: 0, width: this.width, height: this.height, top: 0, left: 0, right: this.width, bottom: this.height };
  }

  getContext() {
    if (!this._context) this._context = stubContext();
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

  get innerHTML() {
    return '';
  }

  set innerHTML(_value) {
    this.children = [];
  }
}

function matches(node, selector) {
  const text = String(selector).trim();
  if (!text || !node || !node.tagName) return false;
  const parts = text.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)((?:\[[^\]]+\])*)$/);
  if (!parts) return false;
  const [, tag, classes, attrs] = parts;
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const cls of classes.match(/[.#][\w-]+/g) ?? []) {
    if (cls.startsWith('.') && !node.classList.contains(cls.slice(1))) return false;
    if (cls.startsWith('#') && node.id !== cls.slice(1)) return false;
  }
  for (const attr of attrs.match(/\[[^\]]+\]/g) ?? []) {
    const [key, rawValue] = attr.slice(1, -1).split('=');
    const value = rawValue === undefined ? undefined : rawValue.replace(/^["']|["']$/g, '');
    if (value === undefined) {
      if (node.getAttribute(key.trim()) === null) return false;
    } else if (String(node.getAttribute(key.trim())) !== value) {
      return false;
    }
  }
  return true;
}

/**
 * Depth-first search that visits each element once.
 *
 * The stub tree is allowed to contain back-references (a real DOM cannot), so the
 * walk carries a ``seen`` set: without it a cycle turns into "Maximum call stack
 * size exceeded" inside this test file, which reads like a bundler bug and is not
 * one - it cost a debugging round to find out.
 */
function findElement(from, selector) {
  const seen = new Set();
  const stack = [from];
  while (stack.length) {
    const node = stack.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    for (const child of node.children ?? []) {
      if (!(child instanceof StubElement)) continue;
      if (matches(child, selector)) return child;
      stack.push(child);
    }
  }
  return null;
}

function stubContext() {
  const calls = { fill: 0, stroke: 0, fillText: 0, clearRect: 0, arc: 0 };
  const noop = () => {};
  return {
    calls,
    canvas: null,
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
    fillRect: noop,
    strokeRect: noop,
    clearRect: () => { calls.clearRect += 1; },
    fillText: () => { calls.fillText += 1; },
    roundRect: noop,
    measureText: (text) => ({ width: String(text).length * 6 }),
  };
}

const problems = [];

/** Extract the bundle's single inline script. */
function scriptOf(html) {
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error('the bundle has no inline script');
  return match[1];
}

async function main() {
  const bundlePath = process.argv[2];
  if (!bundlePath) {
    process.stderr.write('usage: node run_bundle_smoke.mjs <bundle.html>\n');
    process.exit(2);
  }
  const html = readFileSync(bundlePath, 'utf8');
  const script = scriptOf(html);

  const document = new StubElement('#document');
  document.createElement = (tag) => new StubElement(tag);
  document.createElementNS = (_ns, tag) => new StubElement(tag);
  document.createTextNode = (text) => ({ textContent: String(text), nodeType: 3 });
  document.body = new StubElement('body');
  document.documentElement = new StubElement('html');
  document.documentElement.dataset = {};
  const root = new StubElement('div');
  root.id = 'root';
  document.body.append(root);
  /* ``find`` walks the tree once; assigning it to both getElementById and
   * querySelector keeps the stub from calling itself (the first version did, and
   * the resulting "Maximum call stack size exceeded" looked like a bundler bug).
   * The walk starts at the document, not at ``body``: a check that starts at body
   * cannot see the element it is asked for when that element *is* a child of body
   * in the first place... so it searches from the root node and lets the matcher
   * decide. */
  const find = (selector) => (selector === '#root' || selector === 'root' ? root : findElement(document, selector));
  document.getElementById = (id) => find(`#${id}`);
  document.querySelector = find;

  const storage = new Map();
  const window = {
    devicePixelRatio: 1,
    innerWidth: 1600,
    /* A deep link, so the loader path (which fetches one model) is exercised too,
     * not only the manifest path.  The name must exist in the embedded library -
     * an earlier version pointed at a model that is not in it, and a passing
     * manifest check then coexisted with an empty library, which is exactly the
     * kind of "the test cannot see the bug" case this file exists to avoid. */
    location: { search: '?model=full_adder_handwired.json' },
    addEventListener: () => {},
    removeEventListener: () => {},
    fetch: undefined,
  };

  const sandbox = {
    document,
    window,
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    navigator: { clipboard: { writeText: async () => {} } },
    requestAnimationFrame: (callback) => { callback(0); return 0; },
    setTimeout,
    clearTimeout,
    console,
    Promise,
    JSON,
    Object,
    Array,
    Math,
    Number,
    String,
    Boolean,
    Set,
    Map,
    Error,
    Date,
    URLSearchParams,
    Node: StubNode,
  };
  sandbox.globalThis = sandbox;
  sandbox.window.document = document;
  /* In a browser ``fetch`` and ``window.fetch`` are the same function; in this vm
   * context they are not, because the bundle installs its data-backed fetch on
   * ``window``.  Bridging it here keeps the sandbox faithful to the browser. */
  sandbox.fetch = (...args) => window.fetch(...args);

  try {
    vm.createContext(sandbox);
    vm.runInContext(script, sandbox, { filename: 'biointegrator-viewer.html' });
  } catch (error) {
    problems.push(`the bundle script threw: ${error.message}`);
    if (process.env.BUNDLE_SMOKE_DEBUG) {
      process.stderr.write(`${error.stack}\n`);
    }
  }

  const app = sandbox.window.__biointegratorViewer;

  /* The constructor kicks off ``refreshLibrary()`` and ``_applyUrlState()``, both
   * of which await: the first ``await`` suspends the constructor and returns to
   * this script, so the embedded data has *not* arrived when ``runInContext``
   * returns.  Without this drain the library always looks empty - which cost a
   * debugging round, because "models: 0" looked like a failed fetch rather than a
   * test that checks before the data lands. */
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  if (!app) {
    const bootError = sandbox.window.__biointegratorBootError;
    problems.push(
      'the bundle did not start the application (window.__biointegratorViewer is missing)'
        + (bootError ? `: ${bootError.stack ?? bootError.message}` : ' and no error was recorded'),
    );
  } else {
    if (app.library.models.length === 0) {
      problems.push('the embedded model library did not load (fetch was probably not installed)');
    }
    if (app.library.errors.length) {
      problems.push(`the library reported ${app.library.errors.join('; ')}`);
    }
    if (root.children.length === 0) {
      problems.push('the application rendered nothing into #root');
    }
  }

  const report = {
    bundle: bundlePath,
    modulesFound: (script.match(/__bi_define\(/g) ?? []).length,
    models: app ? app.library.models.length : 0,
    problems,
    ok: problems.length === 0,
  };
  if (process.env.BUNDLE_SMOKE_DEBUG) {
    report.debug = {
      libraryErrors: app ? app.library.errors : null,
      document: app ? app.doc?.name : null,
      nodes: app ? app.doc?.nodes.length : null,
      libraryState: app ? app.library : null,
    };
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(problems.length ? 1 : 0);
}

main();
