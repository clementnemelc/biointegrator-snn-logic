/** URL state, the model / run library, and loading documents. Installed onto ``App``; see app.js. */

import { ModelError, readDocument } from './model.js';
import { el, fmt, replace } from './ui.js';

export class Library {
  /**
   * Apply the viewer's URL parameters, once, at boot.
   *
   * The parameters turn a picture into a citable reference - a figure in a paper
   * or a bug report can point at the exact model, stimulus and tick:
   *
   * ============  ==================================================================
   * ``model``     file name under ``/models/`` (``?model=full_adder_handwired.json``)
   * ``sim``       ``1`` starts simulation mode with the given ``inputs``
   * ``inputs``    input switches, one character per input neuron (``inputs=100``)
   * ``tick``      seek to this tick of the recorded trace / trial
   * ``lang``      ``zh`` or ``en``
   * ``theme``     ``dark`` or ``light``
   * ``layout``    ``all``, ``canvas-inspector`` or ``canvas-only``
   * ============  ==================================================================
   *
   * A bad value is ignored with a warning toast rather than throwing: a URL is
   * user input like any other.
   */
  _applyUrlState() {
    if (typeof window === 'undefined' || !window.location) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('lang') === 'zh' || params.get('lang') === 'en') {
      this.setLanguage(params.get('lang'));
    }
    if (params.has('theme')) this.setTheme(params.get('theme') === 'light' ? 'light' : 'dark');
    const layout = params.get('layout');
    if (layout) this.setLayoutPreset(layout);
    if (params.get('tags') === '1') {
      this.toggleTags(true);
    }
    if (params.get('hints') === '0') {
      this.hints.status = false;
      this._applyOverlays();
    }

    const model = params.get('model');
    const inputs = params.get('inputs');
    const tick = Number(params.get('tick'));
    const simulate = params.get('sim') === '1';

    if (!model && !simulate && !Number.isFinite(tick)) return;

    const finish = () => {
      if (simulate || inputs) {
        if (this.mode !== 'sim') this.toggleMode();
        if (inputs) {
          this.sim.inputs = this.doc.inputNodes().map((_, index) => (inputs[index] === '1' ? 1 : 0));
          this._renderInputToggles();
        }
      }
      if (Number.isFinite(tick) && tick > 0) {
        this.resetSimulation();
        this.seekTick(tick);
      }
      this.render();
    };

    if (!model) {
      finish();
      return;
    }
    /* The library may not have arrived yet, so the model is fetched directly. */
    fetch(`/models/${model}`, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      })
      .then((text) => {
        if (this.loadText(text, model.replace(/\.json$/i, ''))) finish();
      })
      .catch((error) => this.toast(`?model=${model}: ${error.message}`, { kind: 'warn' }));
  }

  /**
   * Read the two static indexes the viewer ships with.
   *
   * Both are optional: the viewer must work when opened from a directory that has
   * no generated library at all, and it must not silently show an empty list when
   * the index *is* there - the old editor's GitHub-API library failed exactly that
   * way, with no error anywhere.  So a failed fetch is recorded and surfaced, and
   * the panel says why it is empty.
   */
  async refreshLibrary() {
    this.library.errors = [];
    const load = async (url) => {
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) {
          this.library.errors.push(`${url}: HTTP ${response.status}`);
          return null;
        }
        return await response.json();
      } catch (error) {
        this.library.errors.push(`${url}: ${error.message}`);
        return null;
      }
    };

    const manifest = await load('/models/manifest.json');
    this.library.models = Array.isArray(manifest?.models) ? manifest.models : [];
    if (manifest === null) this.library.models = [];

    const index = await load('/runs/index.json');
    this.library.runs = Array.isArray(index?.runs) ? index.runs : [];
    if (index === null) this.library.runs = [];

    this._renderModels();
    if (this.activeTab === 'runs') this.setTab('runs');
  }

  _renderModels() {
    if (!this.modelsList) return;
    if (!this.library.models.length) {
      replace(this.modelsList, [el('div.small.muted', {
        text: this.language === 'zh'
          ? '找不到 models/manifest.json；請以 serve.py 啟動，或用「匯入」開啟檔案'
          : 'no models/manifest.json; start with serve.py or use Import',
      })]);
      return;
    }
    replace(this.modelsList, this.library.models.map((model) => el('button.list-item', {
      onclick: () => this.loadModel(model),
    }, [
      el('div.grow', {}, [
        el('div.title', { text: model.name }),
        el('div.sub', {
          text: `${model.kind ?? 'model'} · ${model.nodes ?? '?'}N/${model.synapses ?? '?'}S`
            + (model.learnable_ratio !== undefined ? ` · ratio ${fmt(model.learnable_ratio, 2)}` : ''),
        }),
      ]),
    ])));
  }

  async loadModel(model) {
    try {
      const response = await fetch(`/models/${model.file}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      this.loadText(text, model.name);
    } catch (error) {
      this.toast(`${model.file}: ${error.message}`, { kind: 'error', lines: [] });
    }
  }

  async loadRunGraph(run) {
    try {
      const response = await fetch(`/runs/${run.id}/network_graph.json`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.loadText(await response.text(), `${run.id}/${run.graphCondition ?? 'graph'}`);
      this.toast(this.t('toast.runLoaded', { id: run.id }));
    } catch {
      this.toast(this.t('toast.graphMissing'), { kind: 'warn' });
    }
  }

  /** Load a document from text, reporting what had to be repaired. */
  loadText(text, name) {
    let doc;
    try {
      doc = readDocument(text);
    } catch (error) {
      const lines = error instanceof ModelError && error.issues.length
        ? error.issues.map((issue) => `${issue.where}: ${issue.message}`)
        : [];
      this.toast(this.t('toast.importErrors', { count: Math.max(1, lines.length) }), { kind: 'error', lines, duration: 7000 });
      return false;
    }
    this.doc = doc;
    if (name) this.doc.name = name;
    this.selection.nodes.clear();
    this.selection.edges.clear();
    this.focusedNodeId = null;
    this.pendingSource = null;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.sim.inputs = [];
    this.sim.ticks = Number(doc.metadata?.params?.sim?.ticks_per_trial) || Math.max(8, doc.depths().length + 1);
    this.syncSimulation();
    this.fit();
    this.afterEdit();
    const warnings = this.doc.issues.filter((issue) => issue.severity === 'warning');
    if (warnings.length) {
      this.toast(this.t('toast.importWarnings', { count: warnings.length }), {
        kind: 'warn',
        lines: warnings.map((issue) => issue.message),
        duration: 6000,
      });
    } else {
      this.toast(this.t('toast.imported', { name: this.doc.name }));
    }
    return true;
  }

  async importText(text, filename) {
    const ok = this.loadText(text, filename?.replace(/\.json$/i, ''));
    return ok;
  }

  openLibrary() {
    const t = this.t;
    const samples = this.library.models;
    const runs = this.library.runs;
    const content = [
      el('div.small.muted', { text: t('library.samples') }),
      samples.length
        ? el('div.cards', { style: { marginTop: '6px' } }, samples.map((model) => el('button.card', {
          onclick: () => { this.closeOverlay(); this.loadModel(model); },
        }, [
          el('div.title', { text: model.name }),
          el('div.sub', {
            text: `${model.nodes ?? '?'} neurons · ${model.synapses ?? '?'} synapses`
              + (model.learnable_ratio !== undefined ? `\nratio ${fmt(model.learnable_ratio, 2)}` : ''),
          }),
          model.description ? el('div.sub', { text: model.description }) : null,
        ])))
        : el('div.empty', { text: t('library.empty') }),
      el('div.small.muted', { style: { marginTop: '14px' }, text: t('library.runs') }),
      runs.length
        ? el('div.cards', { style: { marginTop: '6px' } }, runs.map((run) => el('button.card', {
          onclick: () => {
            this.library.activeRunId = run.id;
            this.closeOverlay();
            this.setTab('runs');
          },
        }, [
          el('div.title', { text: run.id }),
          el('div.sub', { text: `${run.manifest?.counts?.runs ?? '?'} runs · ${run.manifest?.counts?.failures ?? 0} failures` }),
          run.hasGraph ? el('div.sub', { text: 'network_graph.json ✓' }) : el('div.sub', { text: t('runs.noGraph') }),
        ])))
        : el('div.empty', { text: t('runs.empty') }),
    ];
    this.modal(t('toolbar.library'), content, [
      el('button.btn', { onclick: () => { this.closeOverlay(); this.refreshLibrary(); } }, [t('runs.refresh')]),
      el('button.btn.primary', { onclick: () => this.closeOverlay() }, [t('dialog.close')]),
    ]);
  }
}
