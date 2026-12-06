/** Document edits, their dialogs, and export. Installed onto ``App``; see app.js. */

import { costReport } from './cost.js';
import { placeNewNode } from './layout.js';
import { toSchema2, toViewerV1, uniqueLabel, ViewerEdge, ViewerNode } from './model.js';
import { clear, copyText, download, el, parseNumber, replace, STORAGE } from './ui.js';

export class Editing {
  renameModel() {
    const name = window.prompt(this.t('app.rename'), this.doc.name);
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    this.edit('rename', () => { this.doc.name = trimmed; });
  }

  confirmClear() {
    this.confirm(this.t('toolbar.clear'), this.t('dialog.clearDesc'), () => {
      this.edit('clear', () => {
        this.doc.nodes.length = 0;
        this.doc.edges.length = 0;
        this.selection.nodes.clear();
        this.selection.edges.clear();
      });
      this.toast(this.t('toast.cleared'));
    });
  }

  confirmDeleteNode(node) {
    this.confirm(this.t('props.deleteNode'), this.t('dialog.deleteNodeDesc', { label: node.label }), () => {
      this.edit('delete node', () => this._deleteNode(String(node.id)));
      this.toast(this.t('toast.nodeDeleted'));
    });
  }

  confirmDeleteEdge(edge) {
    const source = this._nodeById(edge.source)?.label ?? edge.source;
    const target = this._nodeById(edge.target)?.label ?? edge.target;
    this.confirm(this.t('props.deleteEdge'), this.t('dialog.deleteEdgeDesc', { label: `${source} → ${target}` }), () => {
      this.edit('delete edge', () => this._deleteEdge(String(edge.id)));
      this.toast(this.t('toast.edgeDeleted'));
    });
  }

  confirmDeleteSelection() {
    const nodes = this.selection.nodes.size;
    const edges = this.selection.edges.size;
    if (!nodes && !edges) return;
    this.confirm(
      this.t('props.deleteSelection'),
      this.t('dialog.deleteBulkDesc', { nodes, edges }),
      () => {
        this.edit('delete selection', () => {
          for (const id of [...this.selection.edges]) this._deleteEdge(id);
          for (const id of [...this.selection.nodes]) this._deleteNode(id);
        });
        this.selection.nodes.clear();
        this.selection.edges.clear();
        this.toast(this.t('toast.bulkDeleted', { nodes, edges }));
      },
    );
  }

  _deleteNode(id) {
    const index = this.doc.nodes.findIndex((node) => String(node.id) === String(id));
    if (index >= 0) this.doc.nodes.splice(index, 1);
    this.doc.edges = this.doc.edges.filter((edge) => String(edge.source) !== String(id) && String(edge.target) !== String(id));
    this.selection.nodes.delete(String(id));
    if (this.focusedNodeId === String(id)) this.focusedNodeId = null;
  }

  _deleteEdge(id) {
    const index = this.doc.edges.findIndex((edge) => String(edge.id) === String(id));
    if (index >= 0) this.doc.edges.splice(index, 1);
    this.selection.edges.delete(String(id));
  }

  openAddNode() {
    const depths = this.doc.depths();
    const layer = el('select', {}, depths.map((depth) => el('option', { value: String(depth), text: `Layer ${depth}` })));
    const role = el('select', {}, ['hidden', 'input', 'output', 'readout'].map((name) => el('option', { value: name, text: name })));
    const label = el('input', { type: 'text', placeholder: 'label' });
    const threshold = el('input', { type: 'number', step: '0.01', value: '0.5' });
    const excitatory = el('input', { type: 'checkbox', checked: true });
    this.modal(this.t('palette.addNodeTitle'), [
      el('div.field', {}, [el('label', { text: this.t('palette.layer') }), layer]),
      el('div.field', {}, [el('label', { text: this.t('props.role') }), role]),
      el('div.field', {}, [el('label', { text: this.t('props.label') }), label]),
      el('div.field', {}, [el('label', { text: this.t('props.threshold') }), threshold]),
      el('label.checkbox', {}, [excitatory, el('span', { text: this.t('props.excitatory') })]),
    ], [
      el('button.btn', { onclick: () => this.closeOverlay() }, [this.t('palette.cancel')]),
      el('button.btn.primary', {
        onclick: () => {
          const parsedThreshold = parseNumber(threshold.value);
          if (parsedThreshold === null || parsedThreshold <= 0) {
            threshold.classList.add('invalid');
            return;
          }
          const depth = Number(layer.value);
          const node = new ViewerNode({
            id: this.doc.nextNumericId(),
            label: uniqueLabel(this.doc, label.value.trim() || `${role.value}_${depth}`),
            depth,
            index: this.doc.nodesAtDepth(depth).length,
            role: role.value,
            excitatory: excitatory.checked,
            threshold: parsedThreshold,
          });
          this.edit('add node', () => {
            this.doc.nodes.push(node);
            placeNewNode(this.doc, node);
          });
          this.closeOverlay();
          this.toast(this.t('toast.nodeAdded', { label: node.label }));
        },
      }, [this.t('palette.create')]),
    ]);
  }

  openAddLayer() {
    const t = this.t;
    const depths = this.doc.depths();
    const options = [
      el('option', { value: 'append', text: t('palette.append') }),
      ...depths.map((depth) => el('option', { value: String(depth), text: t('palette.insertBefore', { layer: depth }) })),
    ];
    const position = el('select', {}, options);
    const count = el('input', { type: 'number', min: '1', value: '2' });
    const role = el('select', {}, ['hidden', 'input', 'output'].map((name) => el('option', { value: name, text: name })));
    const excitatory = el('input', { type: 'checkbox', checked: true });
    const threshold = el('input', { type: 'number', step: '0.01', value: '0.5' });
    this.modal(t('palette.addLayerTitle'), [
      el('div.field', {}, [el('label', { text: t('palette.layer') }), position]),
      el('div.field', {}, [el('label', { text: t('palette.count') }), count]),
      el('div.field', {}, [el('label', { text: t('props.role') }), role]),
      el('div.field', {}, [el('label', { text: t('props.threshold') }), threshold]),
      el('label.checkbox', {}, [excitatory, el('span', { text: t('props.excitatory') })]),
    ], [
      el('button.btn', { onclick: () => this.closeOverlay() }, [t('palette.cancel')]),
      el('button.btn.primary', {
        onclick: () => {
          const parsedThreshold = parseNumber(threshold.value);
          const parsedCount = parseNumber(count.value);
          if (parsedThreshold === null || parsedThreshold <= 0 || parsedCount === null || parsedCount < 1) return;
          this.edit('add layer', () => {
            let depth;
            if (position.value === 'append') {
              depth = depths.length ? depths[depths.length - 1] + 1 : 0;
            } else {
              depth = Number(position.value);
              for (const node of this.doc.nodes) {
                if (node.depth >= depth) node.depth += 1;
              }
            }
            for (let index = 0; index < Math.trunc(parsedCount); index += 1) {
              const node = new ViewerNode({
                id: this.doc.nextNumericId(),
                label: `${role.value}_${depth}_${index}`,
                depth,
                index,
                role: role.value,
                excitatory: excitatory.checked,
                threshold: parsedThreshold,
              });
              this.doc.nodes.push(node);
              placeNewNode(this.doc, node);
            }
          });
          this.closeOverlay();
        },
      }, [t('palette.create')]),
    ]);
  }

  openFullConnect() {
    const t = this.t;
    const depths = this.doc.depths();
    const source = el('select', {}, depths.map((depth) => el('option', { value: String(depth), text: `Layer ${depth}` })));
    const target = el('select', {}, depths.map((depth) => el('option', {
      value: String(depth), text: `Layer ${depth}`, selected: depth === depths[1],
    })));
    const weight = el('input', { type: 'number', step: '0.01', value: '1' });
    const delay = el('input', { type: 'number', step: '1', value: '1' });
    const sign = el('select', {}, [
      el('option', { value: '1', text: '+1 (excitatory)' }),
      el('option', { value: '-1', text: '−1 (inhibitory)' }),
    ]);
    const warning = el('div.note.warn', { text: '' });
    this.modal(t('palette.fullConnectTitle'), [
      el('div.field', {}, [el('label', { text: t('palette.sourceLayer') }), source]),
      el('div.field', {}, [el('label', { text: t('palette.targetLayer') }), target]),
      el('div.field', {}, [el('label', { text: t('props.weight') }), weight]),
      el('div.field', {}, [el('label', { text: t('props.delay') }), delay]),
      el('div.field', {}, [el('label', { text: t('props.sign') }), sign]),
      warning,
    ], [
      el('button.btn', { onclick: () => this.closeOverlay() }, [t('palette.cancel')]),
      el('button.btn.primary', {
        onclick: () => {
          if (source.value === target.value) {
            warning.textContent = t('palette.sameLayer');
            return;
          }
          const parsedWeight = parseNumber(weight.value) ?? 1;
          const parsedDelay = parseNumber(delay.value) ?? 1;
          const sources = this.doc.nodesAtDepth(Number(source.value));
          const targets = this.doc.nodesAtDepth(Number(target.value));
          let created = 0;
          this.edit('full connect', () => {
            for (const from of sources) {
              for (const to of targets) {
                const exists = this.doc.edges.some((edge) => String(edge.source) === String(from.id) && String(edge.target) === String(to.id));
                if (exists) continue;
                this.doc.edges.push(new ViewerEdge({
                  id: this.doc.nextNumericEdgeId(),
                  source: Number(from.id),
                  target: Number(to.id),
                  weight: Math.abs(parsedWeight),
                  delay: Math.max(1, Math.trunc(parsedDelay)),
                  sign: Number(sign.value),
                  plastic: true,
                  learnable: true,
                  origin: 'edited',
                }));
                created += 1;
              }
            }
          });
          this.closeOverlay();
          if (!created) this.toast(t('toast.edgeExists'), { kind: 'warn' });
        },
      }, [t('palette.create')]),
    ]);
  }

  openDeleteLayer() {
    const t = this.t;
    const depths = this.doc.depths();
    const layer = el('select', {}, depths.map((depth) => el('option', { value: String(depth), text: `Layer ${depth}` })));
    const renumber = el('input', { type: 'checkbox', checked: true });
    this.modal(t('palette.deleteLayerTitle'), [
      el('div.field', {}, [el('label', { text: t('palette.layer') }), layer]),
      el('label.checkbox', {}, [renumber, el('span', { text: t('palette.renumber') })]),
    ], [
      el('button.btn', { onclick: () => this.closeOverlay() }, [t('palette.cancel')]),
      el('button.btn.danger', {
        onclick: () => {
          const depth = Number(layer.value);
          this.edit('delete layer', () => {
            for (const node of [...this.doc.nodesAtDepth(depth)]) this._deleteNode(String(node.id));
            if (renumber.checked) {
              for (const node of this.doc.nodes) if (node.depth > depth) node.depth -= 1;
            }
          });
          this.closeOverlay();
        },
      }, [t('palette.delete')]),
    ]);
  }

  openJsonView() {
    const text = JSON.stringify(toSchema2(this.doc, { includeTrace: Boolean(this.doc.spikeTrace) }), null, 2);
    const pre = el('pre.mono.small', { text, style: { maxHeight: '60vh', overflow: 'auto', margin: 0 } });
    this.modal(this.t('modal.json'), [pre], [
      el('button.btn', {
        onclick: async () => {
          const ok = await copyText(text);
          this.toast(ok ? this.t('modal.copied') : 'clipboard unavailable', { kind: ok ? undefined : 'warn' });
        },
      }, [this.t('modal.copy')]),
      el('button.btn.primary', { onclick: () => this.closeOverlay() }, [this.t('dialog.close')]),
    ]);
  }

  openExportMenu(anchor) {
    const t = this.t;
    this.edgePicker(anchor, [
      { label: t('toolbar.exportV2'), action: () => this.exportDocument('v2') },
      { label: t('toolbar.exportV1'), action: () => this.exportDocument('v1') },
      { label: t('toolbar.exportCsv'), action: () => this.exportCsv() },
    ]);
  }

  async exportDocument(kind) {
    if (!this.doc.nodes.length) {
      this.toast(this.t('toast.noModel'), { kind: 'warn' });
      return;
    }
    const payload = kind === 'v2'
      ? toSchema2(this.doc, { includeTrace: Boolean(this.doc.spikeTrace) })
      : toViewerV1(this.doc);
    const filename = `${(this.doc.name || 'network').replace(/[^\w.-]+/g, '_')}${kind === 'v2' ? '.schema2.json' : '.viewer.json'}`;
    const note = await download(filename, `${JSON.stringify(payload, null, 2)}\n`);
    if (note === 'cancelled') return;
    if (note) {
      this.toast(note, { kind: 'warn', duration: 8000 });
      return;
    }
    this.toast(this.t('toast.exported', { file: filename }));
  }

  async exportCsv() {
    const report = costReport(this.doc, { budget: this.budget });
    const rows = [
      ['metric', 'value'],
      ['name', this.doc.name],
      ['schema_version', this.doc.schemaVersion],
      ['neurons', report.neurons],
      ['hidden_neurons', report.hidden_neurons],
      ['layers', report.layers],
      ['synapses', report.synapses],
      ['learnable_synapses', report.learnable_synapses],
      ['learnable_synapse_ratio', report.learnable_synapse_ratio],
      ['max_fan_in', report.max_fan_in],
      ['max_fan_out', report.max_fan_out],
      ['max_delay', report.max_delay],
      ['critical_path_ticks', report.critical_path_ticks],
      ['spikes_per_inference', report.spikes_per_inference],
      ['energy_proxy', report.energy_proxy],
      ['budget_violations', report.violations.join('; ')],
    ];
    const text = `${rows.map((row) => row.join(',')).join('\n')}\n`;
    const filename = `${(this.doc.name || 'network').replace(/[^\w.-]+/g, '_')}.metrics.csv`;
    const note = await download(filename, text, 'text/csv');
    if (note === 'cancelled') return;
    if (note) {
      this.toast(note, { kind: 'warn', duration: 8000 });
      return;
    }
    this.toast(this.t('toast.exported', { file: filename }));
  }

  modal(title, content, footer) {
    const box = el('div.modal', { dataset: { tag: 'dialog' } }, [
      el('header', {}, [
        el('span', { text: title }),
        el('button.btn.small.ghost', { onclick: () => this.closeOverlay() }, ['✕']),
      ]),
      el('div.content', {}, content),
      footer ? el('footer', {}, footer) : null,
    ]);
    this._modalBackdrop = el('div.modal-backdrop', {
      onclick: (event) => { if (event.target === this._modalBackdrop) this.closeOverlay(); },
    }, [box]);
    replace(this.overlay, [this._modalBackdrop]);
    return box;
  }

  confirm(title, description, onConfirm) {
    if (this.suppressDelete) {
      onConfirm();
      return;
    }
    const suppress = el('input', { type: 'checkbox' });
    this.modal(title, [
      el('div', { text: description }),
      el('label.checkbox', { style: { marginTop: '10px' } }, [suppress, el('span', { text: this.t('dialog.suppress') })]),
    ], [
      el('button.btn', { onclick: () => this.closeOverlay() }, [this.t('dialog.cancel')]),
      el('button.btn.danger', {
        onclick: () => {
          if (suppress.checked) {
            this.suppressDelete = true;
            localStorage.setItem(STORAGE.suppressDelete, '1');
          }
          this.closeOverlay();
          onConfirm();
        },
      }, [this.t('dialog.confirmDelete')]),
    ]);
  }

  closeOverlay() {
    this._modalBackdrop = null;
    replace(this.overlay, []);
    this._picker = null;
  }

  /** Generic floating picker, used by the export menu and the edge picker. */
  edgePicker(anchor, items) {
    const rect = anchor.getBoundingClientRect();
    const box = el('div.edge-picker', {
      dataset: { tag: 'edge-picker' },
      style: { left: `${Math.min(rect.left, window.innerWidth - 260)}px`, top: `${rect.bottom + 6}px` },
    }, [
      el('header', { text: this.t('canvas.edgePicker') }),
      ...items.map((item) => el('button', {
        onclick: () => { this.closePicker(); item.action(); },
      }, [item.label])),
    ]);
    this.closePicker();
    document.body.append(box);
    this._picker = box;
    const close = (event) => {
      if (box.contains(event.target)) return;
      this.closePicker();
      window.removeEventListener('pointerdown', close, true);
    };
    setTimeout(() => window.addEventListener('pointerdown', close, true), 0);
  }

  closePicker() {
    if (this._picker) this._picker.remove();
    this._picker = null;
  }
}
