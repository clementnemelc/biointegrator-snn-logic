/**
 * BioIntegrator V2 viewer - application shell.
 *
 * ``App`` holds the state and builds the page; its other methods live in
 * panels.js, simulation.js, interaction.js, editing.js and library.js, and are
 * copied onto its prototype below, so they all share one ``this``.
 *
 * Responsibilities, and nothing else:
 *
 * * own the in-memory {@link NetworkDoc}, the selection, the undo history and the
 *   view state;
 * * wire the canvas (pan / zoom / select / drag / wire) to those;
 * * run the {@link Engine} for simulation mode and animate the recorded spike
 *   trace;
 * * render the side panels (properties, metrics, runs, help) and the modals;
 * * import/export the three supported dialects and keep the numbers honest.
 *
 * The design follows the old SNN Editor where its users already have muscle
 * memory (toolbar on top, canvas in the middle, inspector on the right, minimap
 * bottom-right, toasts at the bottom centre) and fixes what it got wrong:
 * nodes are draggable and their position survives, the example library reads a
 * local manifest instead of the GitHub API, every modal is translated, Del
 * really deletes, and the two dialogs that cannot be represented in its file
 * format (plasticity provenance, membrane potential) are simply visible.
 */

import { DEFAULT_BUDGETS } from './cost.js';
import { translator } from './i18n.js';
import { COLUMN_WIDTH, layoutNetwork, relayout as relayoutDoc } from './layout.js';
import { NetworkDoc, readDocument, toSchema2 } from './model.js';
import { nodeColor, Viewer } from './renderer.js';
import { el, fmt, replace, STORAGE } from './ui.js';
import { Editing } from './editing.js';
import { Interaction } from './interaction.js';
import { Library } from './library.js';
import { Panels } from './panels.js';
import { Simulation } from './simulation.js';

/** Panel geometry defaults and limits, in CSS pixels. */
const LAYOUT = {
  left: 264,
  right: 340,
  min: 180,
  max: 720,
  /** The canvas must keep at least this much room, however far a handle is dragged. */
  minStage: 320,
  handle: 6,
};

/** Undo depth (the old editor used 50 whole-model snapshots). */
const HISTORY_LIMIT = 50;

const THEME_COLORS = {
  dark: { background: '#0b0f16', grid: 'rgba(255,255,255,0.06)', muted: 'rgba(214,222,235,0.55)', flow: '#ffffff' },
  light: { background: '#eef2f7', grid: 'rgba(15,23,42,0.10)', muted: 'rgba(15,23,42,0.55)', flow: '#0f172a' },
};

/** Clamp ``value`` into ``[low, high]``. */
function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

class App {
  constructor(root) {
    /* Checked up front: everything below assumes a container, and the failure
     * without this check is "Cannot read properties of null (reading
     * 'firstChild')" from deep inside the DOM helpers, which says nothing about
     * what is actually wrong.  A page without the mount point is a real case -
     * a copy-pasted or stripped-down HTML file. */
    if (!root) {
      throw new Error(
        'the viewer needs a mount point: no element with id="root" was found in the page',
      );
    }
    this.root = root;
    /** @type {NetworkDoc} */
    this.doc = new NetworkDoc({ name: 'empty' });
    this.language = localStorage.getItem(STORAGE.language) ?? 'zh';
    this.t = translator(this.language);
    this.theme = localStorage.getItem(STORAGE.theme) ?? 'dark';
    this.budgetName = localStorage.getItem(STORAGE.budget) ?? 'none';

    this.selection = { nodes: new Set(), edges: new Set() };
    this.focusedNodeId = null;
    this.pendingSource = null;
    /** The palette's "add edge" is waiting for its source neuron to be clicked. */
    this.linking = false;
    this.suppressDelete = localStorage.getItem(STORAGE.suppressDelete) === '1';

    /* Panel geometry, restored from the last session.  ``visible`` is what the
     * toolbar toggles and what the help tab's three layouts set - the canvas is
     * the point of the page, so it must be possible to give it the whole window. */
    this.layout = { left: LAYOUT.left, right: LAYOUT.right, visible: { left: true, right: true } };
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE.layout) ?? 'null');
      if (saved && typeof saved === 'object') {
        if (Number.isFinite(saved.left)) this.layout.left = clamp(saved.left, LAYOUT.min, LAYOUT.max);
        if (Number.isFinite(saved.right)) this.layout.right = clamp(saved.right, LAYOUT.min, LAYOUT.max);
        if (saved.visible) {
          this.layout.visible.left = saved.visible.left !== false;
          this.layout.visible.right = saved.visible.right !== false;
        }
      }
    } catch {
      /* A corrupt or unreadable layout must not stop the viewer from starting. */
    }

    this.view = { zoom: 1, panX: 0, panY: 0 };
    this.pointerWorld = null;

    this.mode = 'edit';
    this.sim = {
      engine: null,
      inputs: [],
      ticks: 8,
      tick: 0,
      playing: false,
      timer: null,
      intervalMs: 350,
      frames: [],
      source: 'none',
      potentials: new Map(),
      spikes: new Set(),
      flows: new Map(),
      result: null,
    };

    this.showPotential = true;
    this.showEdgeLabels = false;
    this.showFlow = true;

    /* Overlay preferences.  The keyboard/pointer hint overlay was removed (it
     * covered the canvas), so only the simulation status pills remain and only
     * their visibility is remembered. */
    this.hints = { status: true };
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE.hints) ?? 'null');
      if (saved && typeof saved === 'object') {
        this.hints.status = saved.status !== false;
      }
    } catch {
      /* ignore a corrupt preference */
    }
    /* Visible identifier labels on every canvas overlay; diagnostics, off by default. */
    this.showTags = localStorage.getItem(STORAGE.tags) === '1';

    this.undoStack = [];
    this.redoStack = [];
    this.library = { models: [], runs: [], activeRunId: null };

    this.renderer = new Viewer(el('canvas'), { t: this.t });
    this._build();
    this._restoreAutosave();
    this.refreshLibrary();
    this._applyUrlState();
    this.render();
  }

  // ------------------------------------------------------------------ helpers
  /** Re-create the translator after a language change. */
  setLanguage(language) {
    this.language = language;
    localStorage.setItem(STORAGE.language, language);
    this.t = translator(language);
    this.renderer.t = this.t;
    this._buildChrome();
    this.render();
  }

  setTheme(theme) {
    this.theme = theme;
    localStorage.setItem(STORAGE.theme, theme);
    document.documentElement.dataset.theme = theme;
    Object.assign(this.renderer.colors, THEME_COLORS[theme] ?? THEME_COLORS.dark);
    this.render();
  }

  get budget() {
    if (this.budgetName === 'none') return null;
    return DEFAULT_BUDGETS[this.budgetName] ?? null;
  }

  toast(message, options = {}) {
    const node = el('div.toast', { class: options.kind ? `toast ${options.kind}` : 'toast' }, [
      el('div', { text: message }),
      options.lines && options.lines.length
        ? el('div.lines', {}, options.lines.slice(0, 8).map((line) => el('div', { text: line })))
        : null,
    ]);
    this.toasts.append(node);
    setTimeout(() => node.remove(), options.duration ?? 3500);
  }

  /** Snapshot the document for undo, then call ``mutate``. */
  edit(label, mutate) {
    this._pushUndo(this._snapshot());
    mutate();
    this.afterEdit(label);
  }

  _pushUndo(snapshot) {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  afterEdit() {
    this.syncSimulation({ keepTick: false });
    this.autosave();
    this.render();
  }

  _snapshot() {
    return JSON.stringify({
      doc: toSchema2(this.doc, { includeTrace: Boolean(this.doc.spikeTrace) }),
      name: this.doc.name,
      positions: Object.fromEntries(this.doc.nodes.map((node) => [String(node.id), { x: node.x, y: node.y }])),
    });
  }

  /** Rebuild a document from {@link App#_snapshot} text, positions included. */
  _docFromSnapshot(snapshot) {
    const payload = JSON.parse(snapshot);
    const doc = readDocument(payload.doc);
    doc.name = payload.name ?? doc.name;
    for (const node of doc.nodes) {
      const position = payload.positions?.[String(node.id)];
      if (position) {
        node.x = position.x;
        node.y = position.y;
      }
    }
    return doc;
  }

  _restore(snapshot) {
    this.doc = this._docFromSnapshot(snapshot);
    this.selection.nodes.clear();
    this.selection.edges.clear();
    this.focusedNodeId = null;
    this.pendingSource = null;
    this.afterEdit();
  }

  undo() {
    if (!this.undoStack.length) {
      this.toast(this.t('toast.undoEmpty'), { kind: 'warn' });
      return;
    }
    this.redoStack.push(this._snapshot());
    this._restore(this.undoStack.pop());
    this.toast(this.t('toast.undo'));
  }

  redo() {
    if (!this.redoStack.length) {
      this.toast(this.t('toast.redoEmpty'), { kind: 'warn' });
      return;
    }
    this.undoStack.push(this._snapshot());
    this._restore(this.redoStack.pop());
    this.toast(this.t('toast.redo'));
  }

  autosave() {
    try {
      localStorage.setItem(STORAGE.autosave, this._snapshot());
    } catch {
      /* A full quota must never break editing. */
    }
  }

  _restoreAutosave() {
    const raw = localStorage.getItem(STORAGE.autosave);
    if (!raw) {
      this.doc = new NetworkDoc({ name: 'empty' });
      return;
    }
    try {
      this.doc = this._docFromSnapshot(raw);
      if (this.doc.nodes.length) setTimeout(() => this.toast(this.t('toast.restored')), 400);
    } catch {
      this.doc = new NetworkDoc({ name: 'empty' });
    }
  }

  // ------------------------------------------------------------------ geometry
  canvasSize() {
    const rect = this.canvas.getBoundingClientRect();
    return { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
  }

  /**
   * The drawn bounds of the network, with a margin for node labels.
   *
   * Measured from the nodes themselves, not from the world origin: zooming out
   * used to assume the drawing started at (0, 0), so on a wide canvas the graph
   * ended up stuck in the top-left corner of a mostly empty view.
   */
  _bounds(margin = 70) {
    if (!this.doc.nodes.length) {
      return { minX: 0, minY: 0, width: 400, height: 300 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of this.doc.nodes) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x);
      maxY = Math.max(maxY, node.y);
    }
    return {
      minX: minX - margin,
      minY: minY - margin,
      width: Math.max(1, maxX - minX + margin * 2),
      height: Math.max(1, maxY - minY + margin * 2),
    };
  }

  fit() {
    layoutNetwork(this.doc);
    this.view = this.renderer.fit(this.canvasSize(), this._bounds());
    this.requestDraw();
  }

  // ------------------------------------------------------------------ building
  _build() {
    document.documentElement.dataset.theme = this.theme;
    Object.assign(this.renderer.colors, THEME_COLORS[this.theme] ?? THEME_COLORS.dark);

    this.header = el('header.header');
    this.canvas = this.renderer.canvas;
    this.canvas.className = 'snn-canvas';
    this.minimap = el('canvas.minimap', { width: 176, height: 112 });
    this.progressBar = el('div');
    this.fileInput = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
    this.stage = el('div.stage', {}, [
      this.canvas,
      el('div.progress', { dataset: { tag: 'progress-bar' } }, [this.progressBar]),
      this.minimap,
      this.fileInput,
    ]);
    /* Built after the stage exists, and appended into it: the overlays need the
     * stage as their positioning context. */
    this._buildOverlays();

    this.leftSidebar = el('div.sidebar.left');
    this.rightSidebar = el('div.sidebar.right');
    this.leftSplitter = el('div.splitter.left', { title: this.t('layout.dragHint') });
    this.rightSplitter = el('div.splitter.right', { title: this.t('layout.dragHint') });
    this.body = el('div.body', {}, [
      this.leftSidebar,
      this.leftSplitter,
      this.stage,
      this.rightSplitter,
      this.rightSidebar,
    ]);
    this.timeline = el('div.timeline');
    this.overlay = el('div.overlay');
    this.toasts = el('div.toasts');

    this.app = el('div.app', {}, [this.header, this.body, this.timeline]);
    replace(this.root, [this.app, this.overlay, this.toasts]);

    this._bindSplitters();
    this._applyLayout();
    this._applyTags();
    this._buildChrome();
    this._bindCanvas();
    this._bindKeyboard();
  }

  // ------------------------------------------------------------------- layout
  /**
   * Write the panel geometry into the grid.
   *
   * The canvas is the point of the page: it takes whatever is left over, and a
   * hidden panel takes no column at all (its handle is hidden with it), so
   * "full canvas" really is full width rather than a wide sidebar column.
   */
  _applyLayout() {
    if (!this.body) return;
    const { left, right, visible } = this.layout;
    /* Widths are set on the panels themselves, and the stage takes what is left
     * (``flex: 1`` in the stylesheet).  The shell deliberately does not use
     * ``grid-template-columns``: ``hidden`` removes an element from grid placement,
     * so a hidden panel moved the stage into an implicit zero-width column and the
     * canvas collapsed - only in the full-canvas layout, which is the one the user
     * reaches for when the canvas feels cramped. */
    this.leftSidebar.style.width = visible.left ? `${left}px` : '0px';
    this.rightSidebar.style.width = visible.right ? `${right}px` : '0px';
    this.leftSidebar.hidden = !visible.left;
    this.rightSidebar.hidden = !visible.right;
    this.leftSplitter.hidden = !visible.left;
    this.rightSplitter.hidden = !visible.right;

    this._renderStatus();
    this.requestDraw();
  }

  /** The effective panel widths, for tests and diagnostics. */
  layoutSummary() {
    const { left, right, visible } = this.layout;
    return {
      left: visible.left ? left : 0,
      right: visible.right ? right : 0,
      visible: { ...visible },
    };
  }

  /** Persist the layout (best effort: a full quota must not break the viewer). */
  _saveLayout() {
    try {
      localStorage.setItem(STORAGE.layout, JSON.stringify(this.layout));
    } catch {
      /* ignore */
    }
  }

  /** Show or hide one panel; used by the toolbar buttons and the help tab. */
  togglePanel(side, force) {
    const wanted = force === undefined ? !this.layout.visible[side] : Boolean(force);
    this.layout.visible[side] = wanted;
    this._layoutChanged();
  }

  _layoutChanged() {
    this._applyLayout();
    this._saveLayout();
    if (this._layoutControls) this._updateLayoutControls();
    /* The canvas just changed size, so the drawing is re-fitted rather than left
     * half off-screen - which is what a user notices immediately. */
    this.fit();
  }

  /**
   * Apply one of the three named layouts from the help tab.
   *
   * @param {'all'|'canvas-inspector'|'canvas-only'} name
   */
  setLayoutPreset(name) {
    const presets = {
      all: { left: true, right: true },
      'canvas-inspector': { left: false, right: true },
      'canvas-only': { left: false, right: false },
    };
    const preset = presets[name] ?? presets.all;
    this.layout.visible = { ...preset };
    this._layoutChanged();
  }

  /** Restore the default panel widths and visibility. */
  resetLayout() {
    this.layout = {
      left: LAYOUT.left,
      right: LAYOUT.right,
      visible: { left: true, right: true },
    };
    this._layoutChanged();
  }

  /** Dragging a handle resizes one panel; the stage keeps a floor. */
  _bindSplitters() {
    const start = (side, event) => {
      event.preventDefault();
      const splitter = side === 'left' ? this.leftSplitter : this.rightSplitter;
      splitter.classList.add('dragging');
      const bodyRect = this.body.getBoundingClientRect();
      const move = (moveEvent) => {
        const raw = side === 'left'
          ? moveEvent.clientX - bodyRect.left
          : bodyRect.right - moveEvent.clientX;
        const other = side === 'left'
          ? (this.layout.visible.right ? this.layout.right + LAYOUT.handle : 0)
          : (this.layout.visible.left ? this.layout.left + LAYOUT.handle : 0);
        const ceiling = Math.max(
          LAYOUT.min,
          Math.min(LAYOUT.max, bodyRect.width - other - LAYOUT.minStage - LAYOUT.handle),
        );
        this.layout[side] = clamp(Math.round(raw), LAYOUT.min, ceiling);
        this._applyLayout();
      };
      const stop = () => {
        splitter.classList.remove('dragging');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', stop);
        this._saveLayout();
        this.fit();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
    };

    this.leftSplitter.addEventListener('pointerdown', (event) => start('left', event));
    this.rightSplitter.addEventListener('pointerdown', (event) => start('right', event));
    /* Double-click a handle: collapse that panel, or restore it. */
    this.rightSplitter.addEventListener('dblclick', () => this.togglePanel('right'));
    this.leftSplitter.addEventListener('dblclick', () => this.togglePanel('left'));
  }

  /** Rebuild the header and both sidebars (called on language change). */
  _buildChrome() {
    this._buildHeader();
    this._buildLeft();
    this._buildRight();
    this._buildTimeline();
  }

  _buildHeader() {
    const t = this.t;
    const buttons = [
      el('button.btn.highlight', { title: t('toolbar.tipLibrary'), onclick: () => this.openLibrary() }, [
        `☰ ${t('toolbar.library')}`,
      ]),
      el('button.btn', { title: t('toolbar.tipImport'), onclick: () => this.fileInput.click() }, [t('toolbar.import')]),
      el('button.btn', { title: t('toolbar.tipExport'), onclick: (event) => this.openExportMenu(event.currentTarget) }, [
        t('toolbar.export'),
      ]),
      el('div.divider'),
      el('button.btn.small', {
        title: `Ctrl+Z`,
        disabled: !this.undoStack.length,
        onclick: () => this.undo(),
      }, [t('toolbar.undo')]),
      el('button.btn.small', {
        title: `Ctrl+Y`,
        disabled: !this.redoStack.length,
        onclick: () => this.redo(),
      }, [t('toolbar.redo')]),
      el('div.divider'),
      el('button.btn.small', { title: t('toolbar.tipFit'), onclick: () => this.fit() }, [t('toolbar.fit')]),
      el('button.btn.small', {
        title: t('toolbar.tipRelayout'),
        onclick: () => { relayoutDoc(this.doc); this.toast(t('toast.relayout')); this.afterEdit(); },
      }, [t('toolbar.relayout')]),
      el('button.btn.small.danger', {
        title: t('toolbar.tipClear'),
        onclick: () => this.confirmClear(),
      }, [t('toolbar.clear')]),
      el('div.divider'),
      this.leftPanelButton = el('button.btn.small', {
        title: t('toolbar.tipPanelLeft'),
        onclick: () => this.togglePanel('left'),
      }, ['◧']),
      this.rightPanelButton = el('button.btn.small', {
        title: t('toolbar.tipPanelRight'),
        onclick: () => this.togglePanel('right'),
      }, ['◨']),
      el('button.btn.small', {
        title: t('toolbar.tipFullCanvas'),
        onclick: () => this.setLayoutPreset('canvas-only'),
      }, ['⛶']),
      this.tagButton = el('button.btn.small', {
        title: t('toolbar.tipTags'),
        onclick: () => this.toggleTags(),
      }, ['🏷']),
      el('button.btn.small.ghost', { title: t('toolbar.tipHelp'), onclick: () => this.setTab('help') }, ['?']),
      el('div.divider'),
      el('button.btn.small', {
        title: t('toolbar.tipSimulate'),
        class: this.mode === 'sim' ? 'btn small active' : 'btn small',
        onclick: () => this.toggleMode(),
      }, [this.mode === 'sim' ? t('toolbar.endSimulate') : t('toolbar.simulate')]),
      el('button.btn.small.ghost', { title: t('toolbar.tipReveal'), onclick: () => this.openJsonView() }, ['{ }']),
    ];

    const modelName = el('button.btn.ghost.brand-name', {
      title: t('app.rename'),
      style: { fontWeight: 600 },
      onclick: () => this.renameModel(),
    }, [this.doc.name]);

    const stats = this.doc.nodes.length
      ? `L: ${this.doc.depths().length}  N: ${this.doc.nodes.length}  S: ${this.doc.edges.length}`
      : '—';

    replace(this.header, [
      el('div.brand', {}, [
        this._logo(),
        el('div', {}, [
          el('div.brand-title', { text: t('app.title') }),
          el('div.brand-sub', { text: this.doc.name || t('app.subtitle') }),
        ]),
      ]),
      el('div.divider'),
      modelName,
      ...buttons,
      el('span.stats', { text: stats, style: { marginLeft: 'auto' } }),
      this._legend(),
      el('button.btn.small.ghost', {
        title: t('app.language'),
        onclick: () => this.setLanguage(this.language === 'zh' ? 'en' : 'zh'),
      }, [this.language === 'zh' ? 'EN' : '中文']),
      el('button.btn.small.ghost', {
        title: t('app.theme'),
        onclick: () => this.setTheme(this.theme === 'dark' ? 'light' : 'dark'),
      }, [this.theme === 'dark' ? '☀' : '☾']),
    ]);
    this._updateLayoutControls();
  }

  /** Reflect the current panel visibility in the toolbar buttons. */
  _updateLayoutControls() {
    const set = (key, visible) => {
      const button = this[key];
      if (!button) return;
      button.classList.toggle('active', visible);
      button.setAttribute('aria-pressed', visible ? 'true' : 'false');
    };
    set('leftPanelButton', this.layout.visible.left);
    set('rightPanelButton', this.layout.visible.right);
    if (this.tagButton) {
      this.tagButton.classList.toggle('active', this.showTags);
      this.tagButton.setAttribute('aria-pressed', this.showTags ? 'true' : 'false');
    }
  }

  _logo() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('viewBox', '0 0 24 24');
    const dots = [
      { x: 4, y: 12, fill: '#38bdf8' },
      { x: 12, y: 5, fill: '#34d399' },
      { x: 12, y: 19, fill: '#f87171' },
      { x: 20, y: 12, fill: '#a78bfa' },
    ];
    for (const dot of dots) {
      const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      circle.setAttribute('cx', String(dot.x));
      circle.setAttribute('cy', String(dot.y));
      circle.setAttribute('r', '3');
      circle.setAttribute('fill', dot.fill);
      svg.append(circle);
    }
    for (const [x1, y1, x2, y2] of [[6, 11, 10, 6], [6, 13, 10, 18], [14, 6, 18, 11], [14, 18, 18, 13]]) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(x2));
      line.setAttribute('y2', String(y2));
      line.setAttribute('stroke', '#38bdf8');
      line.setAttribute('stroke-width', '1');
      line.setAttribute('opacity', '0.6');
      svg.append(line);
    }
    return svg;
  }

  _legend() {
    const item = (color, label, kind = 'dot') => el('span.legend-item', {}, [
      kind === 'dot'
        ? el('span.legend-dot', { style: { background: color } })
        : el('span.legend-line', { style: { borderTopColor: color, borderTopStyle: kind === 'dashed' ? 'dashed' : 'solid' } }),
      label,
    ]);
    return el('div.legend', {}, [
      item('#38bdf8', 'Input'),
      item('#34d399', 'Exc'),
      item('#f87171', 'Inh'),
      item('#a78bfa', 'Output'),
      item('#34d399', 'exc', 'solid'),
      item('#f87171', 'inh', 'dashed'),
    ]);
  }

  _buildLeft() {
    const t = this.t;
    const body = el('div.section-body', {}, [
      el('div.row', { style: { marginBottom: '6px' } }, [
        el('span.small.muted', { text: t('library.samples') }),
        el('span.grow'),
        el('button.btn.small.ghost', { title: t('library.tipReload'), onclick: () => this.refreshLibrary() }, ['⟳']),
      ]),
      el('div.list#models'),
      el('div.row', { style: { margin: '12px 0 6px' } }, [
        el('span.small.muted', { text: t('library.runs') }),
      ]),
      el('div.list#runs'),
    ]);
    this.modelsList = body.querySelector('#models');
    this.runsList = body.querySelector('#runs');

    replace(this.leftSidebar, [
      el('div.section', {}, [
        el('div.section-title', {}, [el('span', { text: t('panel.library') })]),
        body,
      ]),
      el('div.section', {}, [
        el('div.section-title', {}, [el('span', { text: t('panel.notes') })]),
        el('div.section-body#notes'),
      ]),
      el('div.section', {}, [
        el('div.section-title', {}, [el('span', { text: t('panel.palette') })]),
        el('div.section-body#palette'),
      ]),
    ]);
    this.notesBox = this.leftSidebar.querySelector('#notes');
    this.paletteBox = this.leftSidebar.querySelector('#palette');
    this._buildPalette();
    this._renderNotes();
  }

  _buildPalette() {
    const t = this.t;
    const depths = this.doc.depths();
    const disabled = !this.doc.nodes.length;
    replace(this.paletteBox, [
      el('div.list', {}, [
        el('button.list-item', {
          disabled,
          onclick: () => this.openAddNode(),
        }, [el('span.grow', { text: t('palette.addNode') })]),
        el('button.list-item', {
          onclick: () => this.startEdge(),
        }, [el('span.grow', { text: t('palette.addEdge') })]),
        el('button.list-item', {
          disabled,
          onclick: () => this.openAddLayer(),
        }, [el('span.grow', { text: t('palette.addLayer') })]),
        el('button.list-item', {
          disabled: depths.length < 2,
          onclick: () => this.openFullConnect(),
        }, [el('span.grow', { text: t('palette.fullConnect') })]),
        el('button.list-item', {
          disabled: !depths.length,
          onclick: () => this.openDeleteLayer(),
        }, [el('span.grow', { text: t('palette.deleteLayer') })]),
      ]),
    ]);
  }

  _renderNotes() {
    const t = this.t;
    const issues = this.doc.issues ?? [];
    const notes = [
      ...issues.map((issue) => ({ kind: issue.severity, text: `${issue.where ? `${issue.where}: ` : ''}${issue.message}` })),
      ...(this.doc.notes ?? []).map((text) => ({ kind: 'note', text })),
    ];
    const cost = this.doc.cost;
    replace(this.notesBox, [
      el('div.small.muted', {
        text: `${t('metrics.task')}: ${this.doc.schemaVersion === 2 ? 'schema-2' : 'legacy viewer'} · `
          + `${this.doc.metadata?.package_version ?? '—'}`,
      }),
      ...(notes.length
        ? notes.map((note) => el('div.note', { class: `note ${note.kind === 'error' ? 'error' : note.kind === 'warning' ? 'warn' : ''}`, text: note.text }))
        : [el('div.small.muted', { text: '—' })]),
      cost && cost.critical_path_ticks !== undefined
        ? el('div.note', { text: `${t('metrics.exportedCost')}: latency ${cost.critical_path_ticks}, ratio ${fmt(cost.learnable_synapse_ratio, 3)}` })
        : null,
    ]);
  }

  _buildRight() {
    const t = this.t;
    this.tabs = {
      properties: el('button.btn.small', { onclick: () => this.setTab('properties') }, [t('panel.tabs.properties')]),
      metrics: el('button.btn.small', { onclick: () => this.setTab('metrics') }, [t('panel.tabs.metrics')]),
      runs: el('button.btn.small', { onclick: () => this.setTab('runs') }, [t('panel.tabs.runs')]),
      help: el('button.btn.small', { onclick: () => this.setTab('help') }, [t('panel.tabs.help')]),
    };
    this.tabBody = el('div');
    replace(this.rightSidebar, [
      el('div.section', {}, [
        el('div.section-title', { style: { gap: '4px' } }, Object.values(this.tabs)),
      ]),
      this.tabBody,
    ]);
    this.setTab(this.activeTab ?? 'properties');
  }

  setTab(tab) {
    this.activeTab = tab;
    for (const [name, button] of Object.entries(this.tabs ?? {})) {
      button.className = name === tab ? 'btn small active' : 'btn small';
    }
    const renderers = {
      properties: () => this._renderProperties(),
      metrics: () => this._renderMetrics(),
      runs: () => this._renderRuns(),
      help: () => this._renderHelp(),
    };
    replace(this.tabBody, renderers[tab] ? [renderers[tab]()] : []);
  }

  // ------------------------------------------------------------------ overlays
  /**
   * The only canvas overlay: the simulation status pills.
   *
   * There used to be a keyboard/pointer hint bubble here as well, in a collapsible
   * row.  It is **gone**, on purpose: it covered the editing surface, its collapse
   * control misbehaved, and the canvas is the point of the page.  Whatever the hint
   * said is documented where it belongs - the help tab, and the README - and the
   * one piece of guidance that is genuinely contextual (a pending wire, a
   * multi-selection) is already drawn on the canvas itself, next to the neuron,
   * where it cannot be missed or cover anything.
   *
   * What remains appears only while simulating, only when there is something to
   * say, and is a single small row in the bottom-left corner.
   */
  _buildOverlays() {
    const t = this.t;
    this.statusBar = el('div.overlay-status');
    this.statusCard = el('div.overlay-card.status', {
      hidden: true,
      dataset: { tag: 'status-row' },
    }, [
      this.statusBar,
      el('button.overlay-close', {
        type: 'button',
        title: t('overlay.hideStatus'),
        onclick: () => this.toggleStatus(false),
      }, ['✕']),
    ]);
    /* Bottom-left, never wider than a third of the canvas, and it holds one line. */
    this.overlayRow = el('div.overlay-row', {}, [this.statusCard]);
    this.stage.append(this.overlayRow);
    this._applyOverlays();
  }

  /**
   * Label every floating element that sits on the canvas.
   *
   * This exists so a report of "something is covering the canvas" can name the
   * thing instead of describing it: each overlay carries its identifier visibly
   * (``[minimap]``, ``[status-row]``, ...), and the ones drawn *into* the canvas
   * (the pending-wire badge, the FIRED! badge, the edge weight pills) are labelled
   * by the renderer with the same vocabulary.
   *
   * Off by default - a debug aid that is always on becomes part of the interface.
   * Turn it on with ``?tags=1`` or the toolbar's label button.
   */
  _applyTags() {
    if (!this.stage) return;
    this.stage.classList.toggle('tags-on', this.showTags);
    this.minimap.dataset.tag = 'minimap';
    this.overlayRow.dataset.tag = 'status-row';
    this.requestDraw();
  }

  toggleTags(force) {
    this.showTags = force === undefined ? !this.showTags : Boolean(force);
    try {
      localStorage.setItem(STORAGE.tags, this.showTags ? '1' : '0');
    } catch {
      /* ignore */
    }
    this._applyTags();
    if (this.tagButton) {
      this.tagButton.classList.toggle('active', this.showTags);
      this.tagButton.setAttribute('aria-pressed', this.showTags ? 'true' : 'false');
    }
    /* Reveal/hide the labels the renderer draws into the canvas itself. */
    if (this.renderer.scene) this.renderer.scene.showTags = this.showTags;
    this.requestDraw();
    return this.showTags;
  }

  /** Show or hide the status pills (they also hide themselves when empty). */
  toggleStatus(force) {
    this.hints.status = force === undefined ? !this.hints.status : Boolean(force);
    this._applyOverlays();
    this._saveHints();
    return this.hints.status;
  }

  _applyOverlays() {
    if (!this.overlayRow) return;
    const hasContent = this.statusBar.children.length > 0;
    const show = this.hints.status && hasContent;
    this.statusCard.hidden = !show;
    this.overlayRow.hidden = !show;
  }

  _saveHints() {
    try {
      localStorage.setItem(STORAGE.hints, JSON.stringify(this.hints));
    } catch {
      /* ignore */
    }
  }

  _renderStatus() {
    if (!this.statusBar) return;
    const t = this.t;
    const items = [];
    if (this.sim.engine) {
      items.push(el('span.pill', {
        text: `${t('controls.phaseOrder')}: ${(this.sim.engine.params.phase_order ?? 'INHIB_FIRST').toLowerCase()}`,
      }));
    }
    if (this.sim.source === 'trace') items.push(el('span.pill.accent', { text: t('controls.recorded') }));
    if (this.sim.error) items.push(el('span.pill.amber', { text: this.sim.error }));
    replace(this.statusBar, items);
    this._applyOverlays();
  }

  // ------------------------------------------------------------------ render
  requestDraw() {
    if (this._drawQueued) return;
    this._drawQueued = true;
    requestAnimationFrame(() => {
      this._drawQueued = false;
      this._draw();
    });
  }

  render() {
    this._buildHeader();
    this._renderNotes();
    this._buildPalette();
    this.setTab(this.activeTab ?? 'properties');
    this._renderInputToggles();
    this._updateReadout();
    this.requestDraw();
  }

  _draw() {
    const size = this.canvasSize();
    const highlightNodes = new Set(this.selection.nodes);
    const highlightEdges = new Set(this.selection.edges);
    if (this.focusedNodeId !== null) {
      highlightNodes.add(this.focusedNodeId);
      for (const edge of this.doc.edges) {
        if (String(edge.source) === this.focusedNodeId) {
          highlightEdges.add(String(edge.id));
          highlightNodes.add(String(edge.target));
        }
        if (String(edge.target) === this.focusedNodeId) {
          highlightEdges.add(String(edge.id));
          highlightNodes.add(String(edge.source));
        }
      }
    }
    this.renderer.view = this.view;
    this.renderer.scene = {
      doc: this.doc,
      positions: new Map(this.doc.nodes.map((node) => [String(node.id), { x: node.x, y: node.y }])),
      columns: this.doc.depths().map((depth, index) => {
        const nodes = this.doc.nodesAtDepth(depth);
        const x = nodes.length ? nodes[0].x : 120 + index * COLUMN_WIDTH;
        const top = nodes.length ? Math.min(...nodes.map((node) => node.y)) : 70;
        return { depth, x, top };
      }),
      selectedNodes: this.selection.nodes,
      selectedEdges: this.selection.edges,
      focusedNodeId: this.focusedNodeId,
      focusedEdgeId: this.selection.edges.size === 1 ? [...this.selection.edges][0] : null,
      spikes: this.sim.spikes,
      flows: this.sim.flows,
      potentials: this.sim.potentials,
      pendingSource: this.pendingSource,
      pointer: this.pointerWorld,
      showPotential: this.showPotential,
      showEdgeLabels: this.showEdgeLabels,
      showFlow: this.showFlow,
      dim: this.focusedNodeId !== null,
      highlightNodes,
      highlightEdges,
      zoom: this.view.zoom,
      /* Identifier labels drawn into the canvas (pending-wire badge, FIRED!,
       * edge weight pills).  Diagnostic, off unless asked for. */
      showTags: this.showTags,
    };
    this.renderer.draw();
    this._drawMinimap(size);
  }

  _drawMinimap(size) {
    const ctx = this.minimap.getContext('2d');
    const bounds = this._bounds();
    const width = this.minimap.width;
    const height = this.minimap.height;    ctx.clearRect(0, 0, width, height);
    const scale = Math.min(
      width / Math.max(1, bounds.width),
      height / Math.max(1, bounds.height),
    );
    /* Centre the drawing in the minimap instead of anchoring it at (0, 0): a graph
     * that does not start at the origin used to hug one corner. */
    const offsetX = (width - bounds.width * scale) / 2 - bounds.minX * scale;
    const offsetY = (height - bounds.height * scale) / 2 - bounds.minY * scale;
    const project = (value) => value * scale;
    ctx.fillStyle = this.theme === 'dark' ? 'hsl(222 30% 5%)' : 'hsl(0 0% 100%)';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = 'rgba(148,163,184,0.35)';
    ctx.lineWidth = 0.6;
    const nodesById = new Map(this.doc.nodes.map((node) => [String(node.id), node]));
    for (const edge of this.doc.edges) {
      const from = nodesById.get(String(edge.source));
      const to = nodesById.get(String(edge.target));
      if (!from || !to) continue;
      ctx.beginPath();
      ctx.moveTo(project(from.x) + offsetX, project(from.y) + offsetY);
      ctx.lineTo(project(to.x) + offsetX, project(to.y) + offsetY);
      ctx.stroke();
    }
    for (const node of this.doc.nodes) {
      ctx.beginPath();
      ctx.arc(
        project(node.x) + offsetX,
        project(node.y) + offsetY,
        Math.max(2, 26 * scale),
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = nodeColor(node);
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    /* Viewport rectangle: world -> minimap, inverted from the renderer transform. */
    const zoom = this.view.zoom;
    const visibleWidth = size.width / zoom;
    const visibleHeight = size.height / zoom;
    const centreX = (-this.view.panX) / zoom;
    const centreY = (-this.view.panY) / zoom;
    ctx.strokeStyle = '#fbbf24';
    ctx.fillStyle = 'rgba(251,191,36,0.12)';
    const rectX = project(centreX - visibleWidth / 2) + offsetX;
    const rectY = project(centreY - visibleHeight / 2) + offsetY;
    const rectW = visibleWidth * scale;
    const rectH = visibleHeight * scale;
    ctx.fillRect(rectX, rectY, rectW, rectH);
    ctx.strokeRect(rectX, rectY, rectW, rectH);

    /* The minimap is a <canvas>, so its identifier label cannot be a CSS
     * pseudo-element - it is painted here, in the same vocabulary as the CSS tags.
     * Its backing store is smaller than its CSS box (176x112 drawn into a ~44px
     * element), so the label has to be scaled up or it renders four times too big -
     * which is exactly what the first version did. */
    if (this.showTags) {
      const box = this.minimap.getBoundingClientRect();
      const ratio = box.width > 0 ? width / box.width : 1;
      const label = '[minimap]';
      ctx.save();
      ctx.font = `600 ${Math.round(10 * ratio)}px "JetBrains Mono", ui-monospace, monospace`;
      const labelWidth = ctx.measureText(label).width + 8 * ratio;
      ctx.fillStyle = 'rgba(251, 191, 36, 0.95)';
      ctx.beginPath();
      ctx.roundRect(0, 0, labelWidth, 14 * ratio, 3 * ratio);
      ctx.fill();
      ctx.fillStyle = '#24190a';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 4 * ratio, 7 * ratio);
      ctx.restore();
    }
  }

}

for (const part of [Panels, Simulation, Interaction, Editing, Library]) {
  for (const name of Object.getOwnPropertyNames(part.prototype)) {
    if (name !== 'constructor') App.prototype[name] = part.prototype[name];
  }
}

/** Boot the viewer. */
export function boot(root) {
  const app = new App(root);
  window.__biointegratorViewer = app;
  return app;
}
