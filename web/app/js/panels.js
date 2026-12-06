/** Right-hand tabs: properties, metrics, runs and help. Installed onto ``App``; see app.js. */

import { costReport, DEFAULT_BUDGETS, spikeCountsFromTrace, structureStats } from './cost.js';
import { DEFAULT_NEURON_PARAMS } from './engine.js';
import { nodeColor } from './renderer.js';
import { el, fmt, parseNumber, pct, STORAGE } from './ui.js';

export class Panels {
  _renderProperties() {
    const t = this.t;
    if (this.selection.nodes.size > 1) return this._renderBatchNodes();
    if (this.selection.edges.size > 1) return this._renderBatchEdges();
    if (this.selection.nodes.size === 1) return this._renderNode([...this.selection.nodes][0]);
    if (this.selection.edges.size === 1) return this._renderEdge([...this.selection.edges][0]);
    return el('div.section', {}, [
      el('div.empty', {}, [
        el('div', { text: t('props.empty'), style: { fontWeight: 600, marginBottom: '4px' } }),
        el('div', { text: t('props.emptySub') }),
        el('div.note', { text: t('props.edgeLegend') }),
        el('div.note', { text: t('props.plasticLegend') }),
      ]),
    ]);
  }

  _nodeById(id) {
    return this.doc.nodes.find((node) => String(node.id) === String(id));
  }

  _edgeById(id) {
    return this.doc.edges.find((edge) => String(edge.id) === String(id));
  }

  _numberField(label, value, { step = '0.01', min = null, onCommit, validate } = {}) {
    const input = el('input', { type: 'number', value, step });
    if (min !== null) input.min = String(min);
    const commit = () => {
      const parsed = parseNumber(input.value);
      const problem = validate ? validate(parsed) : null;
      if (parsed === null || problem) {
        input.classList.add('invalid');
        input.title = problem ?? 'not a number';
        return;
      }
      input.classList.remove('invalid');
      input.removeAttribute('title');
      onCommit(parsed);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') commit();
    });
    return el('div.field', {}, [el('label', { text: label }), input]);
  }

  _textField(label, value, onCommit) {
    const input = el('input', { type: 'text', value });
    const commit = () => {
      const text = String(input.value ?? '').trim();
      if (!text) {
        input.classList.add('invalid');
        return;
      }
      input.classList.remove('invalid');
      if (text !== value) onCommit(text);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') commit();
    });
    return el('div.field', {}, [el('label', { text: label }), input]);
  }

  _readonly(label, value) {
    return el('div.field', {}, [
      el('label', { text: label }),
      el('span.mono.small', { text: String(value), style: { opacity: 0.75, overflowWrap: 'anywhere' } }),
    ]);
  }

  _renderNode(id) {
    const t = this.t;
    const node = this._nodeById(id);
    if (!node) return this._renderProperties();
    const stats = structureStats(this.doc);
    return el('div.section', {}, [
      el('div.section-title', {}, [
        el('span', { text: `${t('props.node')} · ${node.role}` }),
        el('span', { style: { width: '10px', height: '10px', borderRadius: '50%', background: nodeColor(node) } }),
      ]),
      el('div.section-body', {}, [
        this._readonly('ID', node.id),
        this._textField(t('props.label'), node.label, (text) => this.edit('label', () => { node.label = text; })),
        this._numberField(t('props.depth'), node.depth, {
          step: '1',
          validate: (value) => (value === null || Number.isInteger(value) ? null : 'depth must be an integer'),
          onCommit: (value) => this.edit('depth', () => { node.depth = Math.trunc(value); }),
        }),
        this._numberField(t('props.index'), node.index, {
          step: '1',
          validate: (value) => (value === null || Number.isInteger(value) ? null : 'index must be an integer'),
          onCommit: (value) => this.edit('index', () => { node.index = Math.trunc(value); }),
        }),
        el('div.field', {}, [
          el('label', { text: t('props.role') }),
          el('select', {
            onchange: (event) => this.edit('role', () => { node.role = event.target.value; }),
          }, ['input', 'hidden', 'output', 'readout'].map((role) => el('option', {
            value: role,
            selected: node.role === role,
            text: role,
          }))),
        ]),
        this._numberField(t('props.threshold'), node.threshold, {
          step: '0.01',
          validate: (value) => (value === null ? 'not a number' : (value > 0 ? null : 'threshold must be > 0')),
          onCommit: (value) => this.edit('threshold', () => { node.threshold = value; }),
        }),
        el('label.checkbox', {}, [
          el('input', {
            type: 'checkbox',
            checked: node.excitatory,
            onchange: (event) => this.edit('excitatory', () => { node.excitatory = event.target.checked; }),
          }),
          el('span', { text: t('props.excitatory') }),
        ]),
        el('label.checkbox', { title: t('props.frozenTip') }, [
          el('input', {
            type: 'checkbox',
            checked: node.frozen,
            onchange: (event) => this.edit('frozen', () => { node.frozen = event.target.checked; }),
          }),
          el('span', { text: t('props.frozen') }),
        ]),
        node.origin ? this._readonly(t('props.origin'), node.origin) : null,
        this._readonly(t('props.fanIn'), `${stats.fanIn.get(String(node.id)) ?? 0} / ${stats.fanOut.get(String(node.id)) ?? 0}`),
        el('div.row', { style: { marginTop: '10px' } }, [
          el('button.btn.small.danger.grow', {
            onclick: () => this.confirmDeleteNode(node),
          }, [t('props.deleteNode')]),
        ]),
      ]),
    ]);
  }

  _renderEdge(id) {
    const t = this.t;
    const edge = this._edgeById(id);
    if (!edge) return this._renderProperties();
    const source = this._nodeById(edge.source);
    const target = this._nodeById(edge.target);
    return el('div.section', {}, [
      el('div.section-title', {}, [el('span', { text: `${t('props.edge')} · ${edge.learnable ? 'learnable' : 'hand-wired'}` })]),
      el('div.section-body', {}, [
        this._readonly('ID', edge.id),
        this._readonly(`${t('props.source')} → ${t('props.target')}`, `${source?.label ?? edge.source} → ${target?.label ?? edge.target}`),
        this._numberField(t('props.weight'), edge.weight, {
          step: '0.01',
          validate: (value) => (value === null ? 'not a number' : (value >= 0 ? null : 'weight must be >= 0')),
          onCommit: (value) => this.edit('weight', () => { edge.weight = value; }),
        }),
        this._numberField(t('props.delay'), edge.delay, {
          step: '1',
          validate: (value) => {
            if (value === null || !Number.isInteger(value)) return 'delay must be an integer';
            if (value < 1) return 'delay must be >= 1';
            return null;
          },
          onCommit: (value) => {
            const limit = Number(this.doc.metadata?.params?.neuron?.delay_line_size) || DEFAULT_NEURON_PARAMS.delay_line_size;
            this.edit('delay', () => { edge.delay = Math.trunc(value); });
            if (value > limit) {
              this.toast(this.t('toast.delayStretched', { delay: Math.trunc(value), size: limit }), { kind: 'warn' });
            }
          },
        }),
        el('div.field', {}, [
          el('label', { text: t('props.sign') }),
          el('select', {
            onchange: (event) => this.edit('sign', () => { edge.sign = Number(event.target.value); }),
          }, [
            el('option', { value: '1', selected: edge.sign > 0, text: '+1 (excitatory)' }),
            el('option', { value: '-1', selected: edge.sign < 0, text: '−1 (inhibitory)' }),
          ]),
        ]),
        el('div.small.muted', { text: t('props.edgeLegend') }),
        el('label.checkbox', { title: t('props.frozenTip') }, [
          el('input', {
            type: 'checkbox',
            checked: edge.plastic,
            onchange: (event) => this.edit('plastic', () => {
              edge.plastic = event.target.checked;
              edge.learnable = edge.plastic && !edge.frozen;
            }),
          }),
          el('span', { text: t('props.plastic') }),
        ]),
        el('label.checkbox', { title: t('props.frozenTip') }, [
          el('input', {
            type: 'checkbox',
            checked: edge.frozen,
            onchange: (event) => this.edit('frozen', () => {
              edge.frozen = event.target.checked;
              edge.learnable = edge.plastic && !edge.frozen;
            }),
          }),
          el('span', { text: t('props.frozen') }),
        ]),
        el('div.small.muted', {
          text: `${t('props.learnable')}: ${edge.learnable ? 'yes' : 'no'} · ${t('props.origin')}: ${edge.origin}`,
        }),
        el('div.row', { style: { marginTop: '10px' } }, [
          el('button.btn.small.danger.grow', {
            onclick: () => this.confirmDeleteEdge(edge),
          }, [t('props.deleteEdge')]),
        ]),
      ]),
    ]);
  }

  _renderBatchNodes() {
    const t = this.t;
    const nodes = [...this.selection.nodes].map((id) => this._nodeById(id)).filter(Boolean);
    const thresholds = new Set(nodes.map((node) => node.threshold));
    const excitatory = new Set(nodes.map((node) => node.excitatory));
    const frozen = new Set(nodes.map((node) => node.frozen));

    const thresholdInput = el('input', {
      type: 'number',
      step: '0.01',
      placeholder: thresholds.size === 1 ? String(nodes[0].threshold) : t('props.mixed'),
    });

    return el('div.section', {}, [
      el('div.section-title', {}, [el('span', { text: t('props.nodes', { count: nodes.length }) })]),
      el('div.section-body', {}, [
        el('div.field', {}, [
          el('label', { text: t('props.threshold') }),
          el('div.row', {}, [
            thresholdInput,
            el('button.btn.small', {
              onclick: () => {
                const value = parseNumber(thresholdInput.value);
                if (value === null || value <= 0) {
                  thresholdInput.classList.add('invalid');
                  return;
                }
                this.edit('batch threshold', () => {
                  for (const node of nodes) node.threshold = value;
                });
              },
            }, [t('props.apply')]),
          ]),
        ]),
        el('div.row.wrap', {}, [
          el('button.btn.small', {
            onclick: () => this.edit('batch excitatory', () => {
              for (const node of nodes) node.excitatory = true;
            }),
          }, [t('props.setExcitatory')]),
          el('button.btn.small', {
            onclick: () => this.edit('batch inhibitory', () => {
              for (const node of nodes) node.excitatory = false;
            }),
          }, [t('props.setInhibitory')]),
          el('button.btn.small', {
            onclick: () => this.edit('batch freeze', () => {
              const target = frozen.has(false);
              for (const node of nodes) node.frozen = target;
            }),
          }, [t('props.applyFrozen')]),
        ]),
        el('div.small.muted', {
          text: `${t('props.excitatory')}: ${excitatory.size === 1 ? (excitatory.has(true) ? 'exc' : 'inh') : t('props.mixed')}`,
        }),
        el('div.row', { style: { marginTop: '10px' } }, [
          el('button.btn.small.danger.grow', {
            onclick: () => this.confirmDeleteSelection(),
          }, [t('props.deleteSelection')]),
        ]),
      ]),
    ]);
  }

  _renderBatchEdges() {
    const t = this.t;
    const edges = [...this.selection.edges].map((id) => this._edgeById(id)).filter(Boolean);
    const weights = new Set(edges.map((edge) => edge.weight));
    const delays = new Set(edges.map((edge) => edge.delay));
    const signs = new Set(edges.map((edge) => edge.sign));
    const field = (label, step, placeholder, apply) => {
      const input = el('input', { type: 'number', step, placeholder });
      return el('div.field', {}, [
        el('label', { text: label }),
        el('div.row', {}, [
          input,
          el('button.btn.small', {
            onclick: () => {
              const value = parseNumber(input.value);
              if (value === null) {
                input.classList.add('invalid');
                return;
              }
              apply(value);
            },
          }, [t('props.apply')]),
        ]),
      ]);
    };
    return el('div.section', {}, [
      el('div.section-title', {}, [el('span', { text: t('props.edges', { count: edges.length }) })]),
      el('div.section-body', {}, [
        field(t('props.weight'), '0.01', weights.size === 1 ? String(edges[0].weight) : t('props.mixed'), (value) => (
          this.edit('batch weight', () => {
            for (const edge of edges) edge.weight = Math.max(0, value);
          })
        )),
        field(t('props.delay'), '1', delays.size === 1 ? String(edges[0].delay) : t('props.mixed'), (value) => (
          this.edit('batch delay', () => {
            for (const edge of edges) edge.delay = Math.max(1, Math.trunc(value));
          })
        )),
        field(t('props.sign'), '1', signs.size === 1 ? String(edges[0].sign) : t('props.mixed'), (value) => (
          this.edit('batch sign', () => {
            for (const edge of edges) edge.sign = value < 0 ? -1 : 1;
          })
        )),
        el('div.row.wrap', {}, [
          el('button.btn.small', {
            onclick: () => this.edit('batch learnable', () => {
              for (const edge of edges) {
                edge.plastic = true;
                edge.frozen = false;
                edge.learnable = true;
              }
            }),
          }, [`${t('props.learnable')}: on`]),
          el('button.btn.small', {
            onclick: () => this.edit('batch frozen', () => {
              for (const edge of edges) {
                edge.frozen = true;
                edge.learnable = false;
              }
            }),
          }, [t('props.frozen')]),
        ]),
        el('div.row', { style: { marginTop: '10px' } }, [
          el('button.btn.small.danger.grow', {
            onclick: () => this.confirmDeleteSelection(),
          }, [t('props.deleteSelection')]),
        ]),
      ]),
    ]);
  }

  _renderMetrics() {
    const t = this.t;
    const traceCounts = spikeCountsFromTrace(this.doc);
    const report = costReport(this.doc, {
      budget: this.budget,
      spikeCounts: traceCounts?.counts,
      inferences: 1,
      ticksPerInference: this.doc.metadata?.params?.sim?.ticks_per_trial,
    });
    const exported = this.doc.cost;
    const cost = exported ?? report;
    const ratio = this.doc.learnableSynapseRatio;
    const totalSpikes = traceCounts
      ? Object.values(traceCounts.counts).reduce((a, b) => a + b, 0)
      : null;
    const row = (key, value, kind) => [
      el('div.k', { text: key }),
      el('div.v', { class: kind ? `v ${kind}` : 'v', text: value }),
    ];
    const task = this.doc.task;

    return el('div', {}, [
      el('div.section', {}, [
        el('div.section-title', {}, [
          el('span', { text: t('metrics.title') }),
          el('span.tiny.muted', { text: exported ? t('metrics.exportedCost') : t('metrics.measure') }),
        ]),
        el('div.section-body', {}, [
          el('div.metric-grid', {}, [
            ...row(t('metrics.neurons'), fmt(report.neurons)),
            ...row(t('metrics.hidden'), fmt(report.hidden_neurons)),
            ...row(t('metrics.layers'), fmt(report.layers)),
            ...row(t('metrics.synapses'), fmt(report.synapses)),
            ...row(t('metrics.learnable'), `${report.learnable_synapses} / ${report.synapses}`),
          ]),
          el('div', { style: { marginTop: '8px' } }, [
            el('div.row', {}, [
              el('span.small.muted.grow', { text: t('metrics.learnableRatio') }),
              el('span.mono.small', { text: pct(ratio) }),
            ]),
            el('div.bar', {}, [el('div', { style: { width: `${Math.round(ratio * 100)}%` } })]),
          ]),
          el('div.metric-grid', { style: { marginTop: '10px' } }, [
            ...row(t('metrics.maxFanIn'), fmt(report.max_fan_in)),
            ...row(t('metrics.maxFanOut'), fmt(report.max_fan_out)),
            ...row(t('metrics.maxDelay'), fmt(report.max_delay)),
            ...row(t('metrics.latency'), fmt(report.critical_path_ticks)),
          ]),
        ]),
      ]),
      el('div.section', {}, [
        el('div.section-title', {}, [el('span', { text: t('metrics.activity') })]),
        el('div.section-body', {}, [
          el('div.metric-grid', {}, [
            ...row(t('metrics.spikesPerInference'), fmt(report.spikes_per_inference, 2)),
            ...row(t('metrics.energy'), fmt(report.energy_proxy, 4)),
            ...(totalSpikes !== null ? row(t('metrics.spikeTotal'), fmt(totalSpikes)) : []),
            ...(traceCounts ? row(t('metrics.spikesSource'), traceCounts.source) : row(t('metrics.spikesSource'), '—')),
          ]),
          el('div.note', { text: t('metrics.energyNote') }),
          el('div.note.mono', { text: t('metrics.formula') + ': Σ pre_spikes × |w|' }),
        ]),
      ]),
      el('div.section', {}, [
        el('div.section-title', {}, [
          el('span', { text: t('metrics.budget') }),
          el('select', {
            style: { width: 'auto', padding: '2px 6px' },
            onchange: (event) => {
              this.budgetName = event.target.value;
              localStorage.setItem(STORAGE.budget, this.budgetName);
              this.setTab('metrics');
            },
          }, ['none', ...Object.keys(DEFAULT_BUDGETS)].map((name) => el('option', {
            value: name,
            selected: this.budgetName === name,
            text: name,
          }))),
        ]),
        el('div.section-body', {}, [
          this.budget
            ? el('div', {}, [
              el('div.metric-grid', {}, [
                ...row('max_neurons', fmt(this.budget.max_neurons ?? '∞')),
                ...row('max_synapses', fmt(this.budget.max_synapses ?? '∞')),
                ...row('max_fan_in', fmt(this.budget.max_fan_in ?? '∞')),
                ...row('max_fan_out', fmt(this.budget.max_fan_out ?? '∞')),
                ...row('max_delay', fmt(this.budget.max_delay ?? '∞')),
                ...row('max_latency_ticks', fmt(this.budget.max_latency_ticks ?? '∞')),
              ]),
              el('div.metric-grid', { style: { marginTop: '8px' } }, [
                ...row(
                  t('metrics.violations'),
                  report.violations.length ? String(report.violations.length) : t('metrics.violationsNone'),
                  report.violations.length ? 'bad' : 'good',
                ),
              ]),
              ...report.violations.map((violation) => el('div.note.error', { text: violation })),
            ])
            : el('div.small.muted', { text: t('metrics.budgetNone') }),
        ]),
      ]),
      task
        ? el('div.section', {}, [
          el('div.section-title', {}, [el('span', { text: t('metrics.task') })]),
          el('div.section-body', {}, [
            el('div.metric-grid', {}, [
              ...row('name', task.name ?? '—'),
              ...row(t('metrics.patterns'), fmt(task.n_patterns ?? task.patterns ?? '—')),
              ...row(t('metrics.targets'), fmt(task.n_outputs ?? '—')),
            ]),
            task.description ? el('div.note', { text: task.description }) : null,
          ]),
        ])
        : null,
      el('div.section', {}, [
        el('div.section-body', {}, [
          el('div.tiny.muted', { text: t('metrics.viewerComputed') }),
          cost !== report && cost.notes
            ? el('div.note', { text: cost.notes.join(' · ') })
            : el('div.note', { text: report.notes.join(' · ') }),
        ]),
      ]),
    ]);
  }

  _renderRuns() {
    const t = this.t;
    const run = this.library.runs.find((item) => item.id === this.library.activeRunId) ?? this.library.runs[0] ?? null;
    if (!run) {
      return el('div.section', {}, [
        el('div.empty', { text: t('runs.empty') }),
        el('div.section-body', {}, [
          el('button.btn.small', { onclick: () => this.refreshLibrary() }, [t('runs.refresh')]),
        ]),
      ]);
    }
    this.library.activeRunId = run.id;
    const summary = run.summary ?? [];
    const columns = ['task', 'rule', 'accuracy_mean', 'seed_success_rate', 'learnable_synapse_ratio_mean', 'neurons_hidden_median', 'synapses_mean', 'latency_ticks_mean'];

    const table = el('table.data', {}, [
      el('thead', {}, [el('tr', {}, columns.map((column) => el('th', { text: column.replace(/_/g, ' ') })))]),
      el('tbody', {}, summary.slice(0, 200).map((row) => el('tr', {}, columns.map((column) => el('td', {
        text: row[column] === undefined || row[column] === '' ? '—' : fmt(Number(row[column]), 3),
      }))))),
    ]);

    return el('div', {}, [
      el('div.section', {}, [
        el('div.section-title', {}, [
          el('span', { text: t('panel.runs') }),
          el('select', {
            style: { width: 'auto', padding: '2px 6px' },
            onchange: (event) => {
              this.library.activeRunId = event.target.value;
              this.setTab('runs');
            },
          }, this.library.runs.map((item) => el('option', {
            value: item.id,
            selected: item.id === run.id,
            text: item.id,
          }))),
        ]),
        el('div.section-body', {}, [
          el('div.small.muted', {
            text: `${run.id} · runs: ${run.manifest?.counts?.runs ?? '—'} · failures: ${run.manifest?.counts?.failures ?? 0}`,
          }),
          run.hasGraph
            ? el('button.btn.small', {
              style: { marginTop: '6px' },
              onclick: () => this.loadRunGraph(run),
            }, [t('runs.model')])
            : el('div.note.warn', { text: t('runs.noGraph') }),
          run.config?.trainer
            ? el('div.note', {
              text: `epochs=${run.config.trainer.epochs} ticks=${run.config.trainer.ticks ?? '—'} `
                + `seeds=${run.config.n_seeds ?? '—'} rules=${(run.config.rules ?? []).join(',')}`,
            })
            : null,
        ]),
      ]),
      el('div.section', {}, [
        el('div.section-title', {}, [el('span', { text: t('runs.summary') })]),
        el('div.section-body', {}, [table]),
      ]),
    ]);
  }

  _renderHelp() {
    const t = this.t;
    const row = (keys, text) => [el('kbd', { text: keys }), el('span', { text })];
    return el('div.section', {}, [
      el('div.section-title', {}, [el('span', { text: t('help.title') })]),
      el('div.section-body', {}, [
        el('div.small.muted', { text: t('help.canvas') }),
        el('div.help-grid', {}, [
          ...row('scroll', this.language === 'zh' ? '以游標為中心縮放' : 'zoom around the cursor'),
          ...row('right/middle drag', this.language === 'zh' ? '平移畫布' : 'pan the canvas'),
          ...row('left click', this.language === 'zh' ? '選取節點或連線' : 'select a neuron or synapse'),
          ...row('Shift/Ctrl+Click', this.language === 'zh' ? '多選' : 'multi-select'),
          ...row('drag node', this.language === 'zh' ? '移動節點（位置會保留）' : 'move a neuron (position is kept)'),
          ...row('dblclick', this.language === 'zh' ? '聚焦節點並淡化其餘' : 'focus a neuron and dim the rest'),
          ...row('right click node', this.language === 'zh' ? '快速建立連線' : 'start a wire from that neuron'),
          ...row('Del', this.language === 'zh' ? '刪除選取項目' : 'delete the selection'),
          ...row('Ctrl+Z / Ctrl+Y', this.language === 'zh' ? '復原 / 重做' : 'undo / redo'),
        ]),
        el('div.small.muted', { style: { marginTop: '10px' }, text: t('help.sim') }),
        el('div.note', { text: t('help.simText') }),
        el('div.small.muted', { text: t('help.schema') }),
        el('div.note', { text: t('help.schemaText') }),
        el('div.small.muted', { text: t('help.edit') }),
        el('div.note', { text: t('help.metricsText') }),
        el('div.small.muted', { text: t('layout.title') }),
        el('div.note', { text: t('layout.hint') }),
        this._layoutControls = el('div.row.wrap', {}, [
          el('button.btn.small', { onclick: () => this.setLayoutPreset('all') }, [t('layout.all')]),
          el('button.btn.small', {
            onclick: () => this.setLayoutPreset('canvas-inspector'),
          }, [t('layout.canvasInspector')]),
          el('button.btn.small', {
            onclick: () => this.setLayoutPreset('canvas-only'),
          }, [t('layout.canvasOnly')]),
          el('button.btn.small.ghost', { onclick: () => this.resetLayout() }, [t('layout.reset')]),
        ]),
        el('div.small.muted', { text: t('help.tags') }),
        el('div.note', { text: t('help.tagsText') }),
        this._tagControls = el('div.row.wrap', {}, [
          el('button.btn.small', {
            title: t('toolbar.tipTags'),
            class: this.showTags ? 'btn small active' : 'btn small',
            onclick: (event) => {
              this.toggleTags();
              event.currentTarget.className = this.showTags ? 'btn small active' : 'btn small';
            },
          }, [t('help.tags')]),
        ]),
      ]),
    ]);
  }
}
