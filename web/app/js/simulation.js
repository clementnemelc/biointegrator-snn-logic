/** Timeline controls, the engine, and trace / trial playback. Installed onto ``App``; see app.js. */

import { DEFAULT_BUDGETS } from './cost.js';
import { createEngine, delayLineAdvice, traceFrames } from './engine.js';
import { spikeHistoryOf } from './model.js';
import { el, replace, STORAGE } from './ui.js';

/** Playback interval bounds, in milliseconds. */
const PLAY_MIN_MS = 60;
const PLAY_MAX_MS = 800;

export class Simulation {
  _buildTimeline() {
    const t = this.t;
    const sim = this.sim;
    this.fireButton = el('button.btn.fire', {
      onclick: () => (sim.playing ? this.stopPlayback() : this.fire()),
      disabled: this.mode !== 'sim',
    }, [sim.playing ? `⏸ ${t('controls.stop')}` : t('controls.fire')]);

    this.tickReadout = el('span.tick-readout', { text: t('controls.tick', { tick: sim.tick, total: sim.ticks }) });

    const speed = el('input', {
      type: 'range', min: String(PLAY_MIN_MS), max: String(PLAY_MAX_MS), step: '10',
      value: String(sim.intervalMs),
      oninput: (event) => { sim.intervalMs = Number(event.target.value); },
    });

    const ticks = el('input', {
      type: 'range', min: '1', max: '100', value: String(sim.ticks),
      /* Only the number beside it is updated: rebuilding the timeline here replaced
       * the slider under the pointer and ended the drag after one step. */
      oninput: (event) => {
        sim.ticks = Number(event.target.value);
        ticksValue.textContent = String(sim.ticks);
        this.resetSimulation();
      },
    });
    const ticksValue = el('span.mono.small', { text: String(sim.ticks) });

    const budgetSelect = el('select', {
      style: { width: 'auto' },
      onchange: (event) => {
        this.budgetName = event.target.value;
        localStorage.setItem(STORAGE.budget, this.budgetName);
        this.render();
      },
    }, ['none', ...Object.keys(DEFAULT_BUDGETS)].map((name) => el('option', {
      value: name, selected: this.budgetName === name, text: `budget: ${name}`,
    })));

    replace(this.timeline, [
      el('div.group', {}, [this.fireButton]),
      el('div.group', {}, [
        el('button.btn.small', { title: t('controls.reset'), onclick: () => this.resetSimulation(), disabled: this.mode !== 'sim' }, ['⟲']),
        el('button.btn.small', { title: t('controls.prev'), onclick: () => this.seekTick(sim.tick - 1), disabled: this.mode !== 'sim' }, ['◀']),
        this.playButton = el('button.btn.small', {
          title: sim.playing ? t('controls.pause') : t('controls.play'),
          onclick: () => (sim.playing ? this.stopPlayback() : this.play()),
          disabled: this.mode !== 'sim',
        }, [sim.playing ? '⏸' : '▶▶']),
        el('button.btn.small', { title: t('controls.next'), onclick: () => this.seekTick(sim.tick + 1), disabled: this.mode !== 'sim' }, ['▶']),
        el('button.btn.small', { title: t('controls.step'), onclick: () => this.stepOnce(), disabled: this.mode !== 'sim' }, [t('controls.step')]),
      ]),
      el('div.group', {}, [
        el('span.small.muted', { text: t('controls.ticks') }),
        ticks,
        ticksValue,
      ]),
      el('div.group', {}, [
        el('span.small.muted', { text: t('controls.speed') }),
        speed,
      ]),
      el('div.group', {}, [
        el('label.checkbox', {}, [
          el('input', {
            type: 'checkbox', checked: this.showPotential,
            onchange: (event) => { this.showPotential = event.target.checked; this.requestDraw(); },
          }),
          el('span', { text: t('controls.showPotential') }),
        ]),
        el('label.checkbox', {}, [
          el('input', {
            type: 'checkbox', checked: this.showEdgeLabels,
            onchange: (event) => { this.showEdgeLabels = event.target.checked; this.requestDraw(); },
          }),
          el('span', { text: t('controls.showEdgeLabels') }),
        ]),
        el('label.checkbox', {}, [
          el('input', {
            type: 'checkbox', checked: this.showFlow,
            onchange: (event) => { this.showFlow = event.target.checked; this.requestDraw(); },
          }),
          el('span', { text: t('controls.showFlow') }),
        ]),
      ]),
      el('div.group', {}, [this.tickReadout]),
      el('div.spacer'),
      el('div.group', {}, [budgetSelect]),
      el('div.group#inputs'),
    ]);
    this.inputToggles = this.timeline.querySelector('#inputs');
    this._renderInputToggles();
  }

  _renderInputToggles() {
    const t = this.t;
    if (!this.inputToggles) return;
    const inputs = this.doc.inputNodes();
    if (!inputs.length) {
      replace(this.inputToggles, [el('span.small.muted', { text: t('controls.noInputs') })]);
      return;
    }
    replace(this.inputToggles, [
      el('span.small.muted', { text: t('controls.inputs') }),
      ...inputs.map((node, index) => {
        const on = Boolean(this.sim.inputs[index]);
        const button = el('button.btn.small', {
          style: {
            background: on ? '#0ea5e9' : undefined,
            borderColor: on ? '#38bdf8' : undefined,
            color: on ? '#04121c' : undefined,
            fontFamily: 'var(--font-mono)',
          },
          title: node.label,
          disabled: this.mode !== 'sim',
          onclick: () => {
            this.sim.inputs[index] = on ? 0 : 1;
            /* The finished trial belongs to the old stimulus; replaying it is wrong. */
            this.sim.result = null;
            this._renderInputToggles();
          },
        }, [`${node.label.slice(0, 10)}:${on ? 1 : 0}`]);
        return button;
      }),
    ]);
  }

  toggleMode() {
    if (this.mode === 'sim') {
      this.mode = 'edit';
      this.stopPlayback();
      this.sim.spikes.clear();
      this.sim.flows.clear();
      this.sim.potentials.clear();
    } else {
      this.mode = 'sim';
      this.resetSimulation();
    }
    this._buildChrome();
    this.render();
  }

  /** Rebuild the engine from the current document (structure may have changed). */
  syncSimulation({ keepTick = false } = {}) {
    const tick = keepTick ? this.sim.tick : 0;
    try {
      this.sim.engine = createEngine(this.doc);
    } catch (error) {
      this.sim.engine = null;
      this.sim.error = error.message;
      return;
    }
    this.sim.error = null;
    const advice = delayLineAdvice(this.doc);
    this.sim.inputs = this.doc.inputNodes().map((_, index) => this.sim.inputs[index] ?? 0);
    this.sim.frames = this._framesForDocument();
    this.sim.source = this.sim.frames ? 'trace' : 'none';
    this.sim.potentials = new Map();
    this.sim.spikes = new Set();
    this.sim.flows = new Map();
    this.sim.tick = Math.min(tick, Math.max(0, (this.sim.frames?.length ?? 0) || this.sim.ticks));
    if (advice) this.toast(advice, { kind: 'warn', duration: 6000 });
    if (this.sim.frames) this._applyFrame(this.sim.tick);
  }

  /** Per-tick frames keyed by neuron id, from either trace shape. */
  _framesForDocument() {
    const history = spikeHistoryOf(this.doc);
    if (history) {
      const byLabel = new Map(this.doc.nodes.map((node) => [node.label, String(node.id)]));
      return history.map((frame) => {
        const out = {};
        for (const [key, value] of Object.entries(frame)) {
          if (!value) continue;
          const id = byLabel.get(key) ?? key;
          out[String(id)] = 1;
        }
        return out;
      });
    }
    if (this.doc.spikeTrace && this.doc.spikeTrace.shape === 'compact') {
      return traceFrames(this.doc.spikeTrace);
    }
    return null;
  }

  _applyFrame(tick) {
    const frames = this.sim.frames;
    if (!frames || !frames.length) return;
    this.sim.tick = Math.max(1, Math.min(frames.length, tick || 1));
    this._showCurrentTick();
  }

  /** Light up the neurons in ``ids`` and every synapse they drive. */
  _showSpikes(ids) {
    this.sim.spikes = new Set(ids);
    this.sim.flows = new Map();
    for (const id of this.sim.spikes) {
      for (const edge of this.doc.outgoing(id)) this.sim.flows.set(String(edge.id), 1);
    }
  }

  /** Draw ``sim.tick`` of whichever recording is active: a trace or a finished trial. */
  _showCurrentTick() {
    const { frames, result, tick } = this.sim;
    if (frames) {
      this._showSpikes(tick > 0 ? Object.keys(frames[tick - 1]) : []);
    } else if (result) {
      this._showSpikes(result.stats[tick - 1]?.spiked.map(String) ?? []);
      this.sim.potentials = result.potentials[tick - 1] ?? new Map();
    }
  }

  _potentials() {
    return new Map([...this.sim.engine.neurons.values()].map((neuron) => [String(neuron.id), neuron.state.v]));
  }

  resetSimulation() {
    if (this.sim.engine) {
      this.sim.engine.resetState();
    } else {
      this.syncSimulation();
    }
    /* A Step or Fire replaces the recorded trace on screen; reset brings it back. */
    this.sim.frames = this._framesForDocument();
    this.sim.source = this.sim.frames ? 'trace' : 'none';
    this.sim.tick = 0;
    this.sim.spikes = new Set();
    this.sim.flows = new Map();
    this.sim.potentials = new Map();
    this.sim.result = null;
    this.stopPlayback();
    if (this.sim.frames) this._applyFrame(1);
    this._updateReadout();
    this.requestDraw();
  }

  stepOnce() {
    if (!this.sim.engine) this.syncSimulation();
    if (!this.sim.engine) return;
    const values = this.sim.inputs.length
      ? this.sim.inputs
      : this.doc.inputNodes().map(() => 0);
    this.sim.engine.inject(values);
    const stats = this.sim.engine.step();
    this._showSpikes(stats.spiked.map(String));
    this.sim.tick = stats.tick;
    this.sim.frames = null;
    this.sim.result = null;
    this.sim.source = 'live';
    this.sim.potentials = this._potentials();
    this._updateReadout();
    this.requestDraw();
  }

  fire() {
    if (!this.sim.engine) this.syncSimulation();
    if (!this.sim.engine) return;
    const inputs = this.sim.inputs.length ? this.sim.inputs : this.doc.inputNodes().map(() => 0);
    const potentials = [];
    const trial = this.sim.engine.runTrial(inputs, this.sim.ticks, {
      reset: true,
      onTick: () => potentials.push(this._potentials()),
    });
    this.sim.frames = null;
    this.sim.source = 'live';
    this.sim.result = { ...trial, potentials };
    this.sim.tick = 0;
    this.startPlayback();
  }

  startPlayback() {
    this.stopPlayback();
    this.sim.playing = true;
    this._syncPlayButtons();
    const advance = () => {
      if (!this.sim.playing) return;
      const total = this.sim.frames?.length ?? this.sim.result.stats.length;
      if (this.sim.tick >= total) {
        this.stopPlayback();
        if (!this.sim.frames) this._reportResult();
        return;
      }
      this.sim.tick += 1;
      this._showCurrentTick();
      this._updateReadout();
      this.requestDraw();
      this.sim.timer = setTimeout(advance, this.sim.intervalMs);
    };
    this.sim.timer = setTimeout(advance, this.sim.intervalMs);
  }

  stopPlayback() {
    this.sim.playing = false;
    if (this.sim.timer) clearTimeout(this.sim.timer);
    this.sim.timer = null;
    this._syncPlayButtons();
    this._updateReadout();
  }

  /** Relabel the transport buttons in place, so a slider mid-drag is not replaced. */
  _syncPlayButtons() {
    const { playing } = this.sim;
    if (this.fireButton) {
      this.fireButton.textContent = playing ? `⏸ ${this.t('controls.stop')}` : this.t('controls.fire');
      this.fireButton.classList.toggle('running', playing);
    }
    if (this.playButton) {
      this.playButton.textContent = playing ? '⏸' : '▶▶';
      this.playButton.title = this.t(playing ? 'controls.pause' : 'controls.play');
    }
  }

  play() {
    if (this.mode !== 'sim') this.toggleMode();
    if (!this.sim.engine) this.syncSimulation();
    if (this.sim.frames) {
      if (this.sim.tick >= this.sim.frames.length) this.sim.tick = 0; // finished: replay
      this.startPlayback();
    } else if (this.sim.result) {
      this.sim.tick = 0;
      this.startPlayback();
    } else {
      this.fire();
    }
  }

  seekTick(tick) {
    const total = this.sim.frames?.length ?? this.sim.ticks;
    this.sim.tick = Math.max(0, Math.min(total, tick));
    this._showCurrentTick();
    this._updateReadout();
    this.requestDraw();
  }

  _updateReadout() {
    const total = this.sim.frames?.length ?? this.sim.ticks;
    /* Clamped: playback can finish one step after the last tick (the step that
     * discovers the trial is over), and a readout of "tick 9 / 8" is the kind of
     * small wrongness that makes a user distrust every other number on screen. */
    const tick = Math.max(0, Math.min(total, this.sim.tick));
    if (this.tickReadout) {
      this.tickReadout.textContent = this.t('controls.tick', { tick, total });
    }
    if (this.progressBar) {
      const fraction = total > 0 ? tick / total : 0;
      this.progressBar.style.width = `${Math.round(fraction * 100)}%`;
    }
    this._renderStatus();
  }

  _reportResult() {
    if (!this.sim.result) return;
    const outputs = this.doc.outputNodes();
    const fired = outputs.filter((node) => this.sim.result.fired.has(String(node.id)));
    const label = fired.length ? this.t('controls.fired') : this.t('controls.silent');
    this.toast(this.t('toast.simResult', {
      inputs: this.sim.inputs.join(','),
      result: `${label}${fired.length ? ` (${fired.map((node) => node.label).join(', ')})` : ''}`,
    }), { kind: fired.length ? undefined : 'warn' });
  }
}
