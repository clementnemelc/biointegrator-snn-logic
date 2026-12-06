/**
 * In-browser port of BioIntegrator V2's dynamics core.
 *
 * This is a **semantic port, not a reimplementation**: the tick order, the
 * refractory handling, the leak formulas, the two-wave inhibitory / excitatory
 * phase order and the delay-line convention are transcribed from
 * ``biointegrator/core/{neuron,delay_line,engine}.py`` and are checked tick by
 * tick against traces produced by the Python engine (see
 * ``web/tests/test_engine_parity.py`` and ``web/tests/reference/*.json``).
 *
 * Why the browser needs an engine at all
 * --------------------------------------
 * The V1 viewer ran a simulation in the browser, which is what made "flip the
 * input switches and press Fire" useful.  A V2 viewer that only drew a picture
 * would lose that, and a viewer that refused to draw a network whose weights are
 * still being trained would be worse still.  The port therefore keeps the exact
 * semantics of the offline engine so that what the viewer shows and what
 * ``python -m biointegrator.bench.run`` measures cannot disagree.
 *
 * What it deliberately does not do
 * --------------------------------
 * No plasticity and no growth.  Those belong to the offline pipeline; the viewer
 * visualises their *result* (which synapses are learnable, which are frozen) and
 * never mutates a weight on its own.
 *
 * Timing contract (identical to the Python core)
 * ----------------------------------------------
 * * ``push(delay, value)`` writes into slot ``delay - 1``; a spike emitted on tick
 *   ``t`` with delay ``d`` is integrated by the post-synaptic neuron on tick
 *   ``t + d``.
 * * Wave 1 is inhibitory by default, so an inhibitory spike is read one tick
 *   earlier than an excitatory one with the same delay - the asymmetry the
 *   published full-adder solution exploits.
 * * Inside a wave, neurons are visited by ascending depth and, within a depth, in
 *   the order they appear in ``Network.layers`` (creation order), which is
 *   floating-point-accumulation-order significant.
 */

/** Wave order inside one tick (``core.engine.PhaseOrder``). */
export const PhaseOrder = Object.freeze({
  INHIB_FIRST: 'INHIB_FIRST',
  EXC_FIRST: 'EXC_FIRST',
  SIMULTANEOUS: 'SIMULTANEOUS',
});

/** Dynamics defaults, transcribed from ``core.params.NeuronParams``. */
export const DEFAULT_NEURON_PARAMS = Object.freeze({
  threshold: 0.5,
  v_pos_leak: 0.9,
  v_neg_leak: 0.1,
  v_reset: -1.0,
  refrac_abs: 2,
  refrac_rel: 5,
  rel_alpha: 1.5,
  delay_line_size: 10,
});

/** Simulation defaults, transcribed from ``core.params.SimParams``. */
export const DEFAULT_SIM_PARAMS = Object.freeze({
  ticks_per_trial: 8,
  readout_ticks: 2,
  phase_order: PhaseOrder.INHIB_FIRST,
  clamp_overlong_delay: false,
});

/** Fixed-length shift register of arriving post-synaptic events. */
export class DelayLine {
  /**
   * @param {number} [size] number of slots (>= 1)
   */
  constructor(size = DEFAULT_NEURON_PARAMS.delay_line_size) {
    if (!Number.isFinite(size) || size < 1) {
      throw new Error(`delay line size must be >= 1, got ${size}`);
    }
    this.size = Math.trunc(size);
    this.slots = new Float64Array(this.size);
    /** Number of events whose delay exceeded the line and had to be clamped. */
    this.clampedEvents = 0;
  }

  /**
   * Schedule a value ``delay`` ticks ahead.
   *
   * @param {number} delay ticks, must be >= 1
   * @param {number} value signed post-synaptic contribution
   * @param {{clamp?: boolean}} [options]
   * @returns {number} the slot index used
   */
  push(delay, value, options = {}) {
    const steps = Math.trunc(delay);
    if (!(steps >= 1)) throw new Error(`delay must be >= 1, got ${delay}`);
    let index;
    if (steps > this.size) {
      if (!options.clamp) {
        throw new Error(
          `delay ${steps} exceeds delay line size ${this.size}; `
            + 'increase the neuron delay line size or enable clamping',
        );
      }
      index = this.size - 1;
      this.clampedEvents += 1;
    } else {
      index = steps - 1;
    }
    this.slots[index] += value;
    return index;
  }

  /** Shift one tick and return the input arriving at the soma this tick. */
  advance() {
    const arriving = this.slots[0];
    for (let i = 1; i < this.size; i += 1) this.slots[i - 1] = this.slots[i];
    this.slots[this.size - 1] = 0;
    return arriving;
  }

  /** Zero every slot. */
  clear() {
    this.slots.fill(0);
    this.clampedEvents = 0;
  }

  /** Sum of all in-flight events. */
  get pending() {
    let total = 0;
    for (let i = 0; i < this.size; i += 1) total += this.slots[i];
    return total;
  }
}

/** Mutable per-neuron state (``core.neuron.NeuronState``). */
export class NeuronState {
  constructor() {
    this.v = 0;
    this.spike = 0;
    this.refracAbs = 0;
    this.refracRel = 0;
  }

  reset() {
    this.v = 0;
    this.spike = 0;
    this.refracAbs = 0;
    this.refracRel = 0;
  }
}

/**
 * A leaky integrate-and-fire unit.
 *
 * The update primitives are sequenced by {@link Engine#step}, exactly as
 * ``core.engine.update_wave`` sequences them in Python; nothing here decides
 * *when* to fire.
 */
export class EngineNeuron {
  /**
   * @param {object} spec
   * @param {number|string} spec.id
   * @param {number} spec.depth
   * @param {boolean} spec.excitatory
   * @param {number} spec.threshold
   * @param {object} [spec.params] overrides merged onto the defaults
   */
  constructor(spec) {
    this.id = spec.id;
    this.label = spec.label ?? `neuron_${spec.id}`;
    this.depth = Math.trunc(spec.depth ?? 0);
    this.role = spec.role ?? 'hidden';
    this.excitatory = spec.excitatory !== false;
    this.params = { ...DEFAULT_NEURON_PARAMS, ...(spec.params ?? {}) };
    if (Number.isFinite(spec.threshold)) this.params.threshold = spec.threshold;
    if (Number.isFinite(spec.delayLineSize)) this.params.delay_line_size = spec.delayLineSize;
    this.state = new NeuronState();
    this.delayLine = new DelayLine(this.params.delay_line_size);
  }

  /** Base firing threshold. */
  get threshold() {
    return this.params.threshold;
  }

  /** ``true`` when the neuron fired on the current tick. */
  get spiked() {
    return this.state.spike > 0;
  }

  /** Add synaptic input to the membrane potential. */
  integrate(input) {
    this.state.v += input;
    return this.state.v;
  }

  /** ``true`` while the neuron cannot fire at all. */
  inAbsoluteRefractory() {
    return this.state.refracAbs > 0;
  }

  /** Decrement the absolute refractory counter. */
  tickRefractory() {
    if (this.state.refracAbs > 0) this.state.refracAbs -= 1;
  }

  /** Threshold for this tick, decrementing the relative refractory counter. */
  effectiveThreshold() {
    if (this.state.refracRel > 0) {
      this.state.refracRel -= 1;
      return this.params.threshold * this.params.rel_alpha;
    }
    return this.params.threshold;
  }

  /** Fire when the potential reaches ``effThreshold``. */
  maybeFire(effThreshold) {
    if (this.state.v >= effThreshold) {
      this.state.spike = 1;
      this.state.v = this.params.v_reset;
      this.state.refracAbs = this.params.refrac_abs;
      this.state.refracRel = this.params.refrac_rel;
      return true;
    }
    return false;
  }

  /** Apply the leak appropriate for the sign of the membrane potential. */
  leak() {
    const v = this.state.v;
    if (v < 0) this.state.v = Math.min(0, v + this.params.v_neg_leak);
    else this.state.v = v * this.params.v_pos_leak;
  }

  /** Clear the spike flag without touching the membrane potential. */
  silence() {
    this.state.spike = 0;
  }

  /**
   * Drive an input neuron directly from a stimulus (V1 ``inject_input``):
   * a positive value sets the potential to twice the threshold and raises the
   * spike flag; a non-positive value clears both.
   */
  inject(value) {
    if (value > 0) {
      this.state.v = this.params.threshold * 2;
      this.state.spike = 1;
    } else {
      this.state.v = 0;
      this.state.spike = 0;
    }
  }

  resetState() {
    this.state.reset();
    this.delayLine.clear();
  }
}

/** Per-tick diagnostics (``core.engine.TickStats``). */
export class TickStats {
  constructor(spec) {
    this.tick = spec.tick;
    this.spiked = spec.spiked ?? [];
    this.inhibitorySpiked = spec.inhibitorySpiked ?? [];
    this.excitatorySpiked = spec.excitatorySpiked ?? [];
    this.deliveredEvents = spec.deliveredEvents ?? 0;
    this.deliveredWeight = spec.deliveredWeight ?? 0;
    this.clamped = spec.clamped ?? 0;
    this.phaseOrder = spec.phaseOrder ?? PhaseOrder.INHIB_FIRST;
  }

  get nSpikes() {
    return this.spiked.length;
  }
}

/**
 * The tick engine: a network plus its simulation state.
 */
export class Engine {
  /**
   * @param {object} spec
   * @param {Array<object>} spec.neurons neuron specs (see {@link EngineNeuron})
   * @param {Array<object>} spec.synapses ``{pre, post, weight, delay, sign}``
   * @param {object} [spec.params] {@link DEFAULT_SIM_PARAMS} overrides
   */
  constructor(spec) {
    this.params = { ...DEFAULT_SIM_PARAMS, ...(spec.params ?? {}) };
    /** @type {Map<string, EngineNeuron>} */
    this.neurons = new Map();
    for (const neuronSpec of spec.neurons ?? []) {
      const neuron = new EngineNeuron(neuronSpec);
      this.neurons.set(String(neuron.id), neuron);
    }
    /** @type {Array<{pre: string, post: string, weight: number, delay: number, sign: number}>} */
    this.synapses = [];
    /** @type {Map<string, number[]>} outgoing synapse indices */
    this.outgoing = new Map();
    /** @type {Map<string, number[]>} incoming synapse indices */
    this.incoming = new Map();
    for (const key of this.neurons.keys()) {
      this.outgoing.set(key, []);
      this.incoming.set(key, []);
    }
    (spec.synapses ?? []).forEach((raw, index) => {
      const pre = String(raw.pre);
      const post = String(raw.post);
      if (!this.neurons.has(pre) || !this.neurons.has(post)) {
        throw new Error(
          `synapse ${index} references an unknown neuron (${pre} -> ${post})`,
        );
      }
      const delay = Math.trunc(raw.delay ?? 1);
      if (delay < 1) throw new Error(`synapse ${index} has delay ${delay} (< 1)`);
      const neuron = this.neurons.get(pre);
      if (delay > neuron.delayLine.size && !this.params.clamp_overlong_delay) {
        throw new Error(
          `synapse ${index} delay ${delay} exceeds the delay line `
            + `(${neuron.delayLine.size}) of pre-neuron ${pre}`,
        );
      }
      const synapse = {
        pre,
        post,
        weight: Math.abs(raw.weight ?? 0),
        delay,
        sign: (raw.sign ?? 1) < 0 ? -1 : 1,
      };
      this.synapses.push(synapse);
      this.outgoing.get(pre).push(this.synapses.length - 1);
      this.incoming.get(post).push(this.synapses.length - 1);
    });

    /** Tick counter, 1-based after the first step (V1's convention). */
    this.tick = 0;
    /** Per-tick spike snapshots, ``[{neuronId: 0|1}, ...]``. */
    this.history = [];
    /** Per-tick delivered-event counts. */
    this.eventsPerTick = [];
    /** @type {TickStats|null} */
    this.lastStats = null;
    /** Neuron visit order inside a wave: ascending depth, then creation order. */
    this.order = [...this.neurons.values()].sort((a, b) => a.depth - b.depth);
    /** Excitatory / inhibitory sub-orders, precomputed once per structure. */
    this.excitatoryOrder = this.order.filter((neuron) => neuron.excitatory);
    this.inhibitoryOrder = this.order.filter((neuron) => !neuron.excitatory);
  }

  /** Input-role neurons in engine order. */
  inputNeurons() {
    return this.order.filter((neuron) => neuron.role === 'input');
  }

  /** Output-role neurons in engine order. */
  outputNeurons() {
    return this.order.filter((neuron) => neuron.role === 'output');
  }

  /** Drive the input neurons with one stimulus vector. */
  inject(values) {
    const inputs = this.inputNeurons();
    if (values.length !== inputs.length) {
      throw new Error(
        `stimulus has ${values.length} values but there are ${inputs.length} input neurons`,
      );
    }
    inputs.forEach((neuron, index) => neuron.inject(values[index]));
  }

  /**
   * Present one pattern for a whole trial and collect per-neuron spike counts,
   * mirroring ``bench.tasks.run_trial``: the stimulus is injected before *every*
   * tick (V1 semantics; non-input ticks get zeros), then the network is stepped
   * and the neurons whose spike flag is set are counted.
   *
   * @param {number[]} stimulus input vector, one entry per input neuron
   * @param {number} ticks trial length
   * @param {{reset?: boolean, onTick?: (tick: number, stats: TickStats) => void}} [options]
   * @returns {{counts: Object<string, number>, fired: Set<string>, stats: TickStats[]}}
   */

  /** Reset every neuron, the tick counter and the recorded history. */
  resetState() {
    for (const neuron of this.neurons.values()) neuron.resetState();
    this.tick = 0;
    this.history = [];
    this.eventsPerTick = [];
    this.lastStats = null;
  }

  /**
   * Run one update wave over ``neurons`` and return the ids that spiked.
   *
   * Transcribed from ``core.engine.update_wave``; the per-neuron sequence is the
   * documented V1 sequence.
   */
  updateWave(neurons) {
    const spiked = [];
    for (const neuron of neurons) {
      const arriving = neuron.delayLine.advance();
      neuron.integrate(arriving);
      if (neuron.inAbsoluteRefractory()) {
        neuron.tickRefractory();
        neuron.silence();
        continue;
      }
      const threshold = neuron.effectiveThreshold();
      if (neuron.maybeFire(threshold)) spiked.push(neuron.id);
      else {
        neuron.silence();
        neuron.leak();
      }
    }
    return spiked;
  }

  /**
   * Deliver the spikes of ``sourceIds`` into post-synaptic delay lines.
   *
   * @returns {{events: number, magnitude: number}}
   */
  deliverSpikes(sourceIds) {
    let events = 0;
    let magnitude = 0;
    const clamp = Boolean(this.params.clamp_overlong_delay);
    for (const sourceId of sourceIds) {
      for (const index of this.outgoing.get(String(sourceId)) ?? []) {
        const synapse = this.synapses[index];
        const post = this.neurons.get(synapse.post);
        post.delayLine.push(synapse.delay, synapse.sign * synapse.weight, { clamp });
        events += 1;
        magnitude += synapse.weight;
      }
    }
    return { events, magnitude };
  }

  /**
   * Advance the network by exactly one tick.
   *
   * @param {string} [phases] one of {@link PhaseOrder}
   * @returns {TickStats}
   */
  step(phases) {
    const order = phases ?? this.params.phase_order;
    this.tick += 1;
    let spiked = [];
    let inhib = [];
    let exc = [];
    let events = 0;
    let magnitude = 0;

    if (order === PhaseOrder.SIMULTANEOUS) {
      const fired = this.updateWave(this.order);
      for (const id of fired) {
        (this.neurons.get(String(id)).excitatory ? exc : inhib).push(id);
      }
      const delivered = this.deliverSpikes(fired);
      events += delivered.events;
      magnitude += delivered.magnitude;
      spiked = fired;
    } else {
      const firstIsInhibitory = order === PhaseOrder.INHIB_FIRST;
      const waves = firstIsInhibitory
        ? [this.inhibitoryOrder, this.excitatoryOrder]
        : [this.excitatoryOrder, this.inhibitoryOrder];
      for (const wave of waves) {
        const fired = this.updateWave(wave);
        if (wave === this.excitatoryOrder) exc = fired;
        else inhib = fired;
        const delivered = this.deliverSpikes(fired);
        events += delivered.events;
        magnitude += delivered.magnitude;
      }
      spiked = firstIsInhibitory ? [...inhib, ...exc] : [...exc, ...inhib];
    }

    let clamped = 0;
    for (const neuron of this.neurons.values()) clamped += neuron.delayLine.clampedEvents;

    const stats = new TickStats({
      tick: this.tick,
      spiked,
      inhibitorySpiked: inhib,
      excitatorySpiked: exc,
      deliveredEvents: events,
      deliveredWeight: magnitude,
      clamped,
      phaseOrder: order,
    });
    this.lastStats = stats;
    this.eventsPerTick.push(events);

    const snapshot = {};
    for (const key of this.neurons.keys()) snapshot[key] = 0;
    for (const id of spiked) snapshot[String(id)] = 1;
    this.history.push(snapshot);
    return stats;
  }

  /**
   * Present one pattern and collect the per-neuron spike counts, mirroring
   * ``bench.tasks.run_trial``: inject before every tick (V1 semantics), step,
   * then count the neurons whose spike flag is set.
   *
   * @param {number[]} stimulus input vector (one entry per input neuron)
   * @param {number} ticks trial length
   * @param {{reset?: boolean, onTick?: (tick: number, stats: TickStats) => void}} [options]
   * @returns {{counts: Object<string, number>, fired: Set<string>, stats: TickStats[]}}
   */
  runTrial(stimulus, ticks, options = {}) {
    if (options.reset !== false) this.resetState();
    const counts = {};
    for (const key of this.neurons.keys()) counts[key] = 0;
    const fired = new Set();
    const stats = [];
    const stream = [stimulus, ...Array.from({ length: Math.max(0, ticks - 1) }, () => stimulus.map(() => 0))];
    for (let index = 0; index < ticks; index += 1) {
      this.inject(stream[index] ?? stimulus.map(() => 0));
      const tickStats = this.step();
      stats.push(tickStats);
      for (const neuron of this.order) {
        if (neuron.spiked) {
          counts[String(neuron.id)] += 1;
          fired.add(String(neuron.id));
        }
      }
      if (options.onTick) options.onTick(this.tick, tickStats);
    }
    return { counts, fired, stats };
  }
}

/**
 * Build an {@link Engine} from a viewer document.
 *
 * Every number the document system knows about is used when present:
 * ``metadata.params.neuron`` (threshold and the dynamics constants),
 * ``metadata.params.sim`` (trial length, phase order, clamping) and each node's
 * own threshold.  Legacy documents carry none of that, so the V1/V2 defaults
 * apply unchanged - which is exactly what the offline engine would do, because
 * those defaults *are* the V1 constants.
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @param {object} [options]
 * @param {object} [options.neuronParams] per-run overrides (the UI's parameter panel)
 * @param {object} [options.simParams] per-run overrides
 * @returns {Engine}
 */
export function createEngine(doc, options = {}) {
  const metadataParams = doc?.metadata?.params ?? {};
  const neuronParams = { ...(metadataParams.neuron ?? {}), ...(options.neuronParams ?? {}) };
  const simParams = { ...(metadataParams.sim ?? {}), ...(options.simParams ?? {}) };
  const delayLineSize = Number.isFinite(neuronParams.delay_line_size)
    ? neuronParams.delay_line_size
    : DEFAULT_NEURON_PARAMS.delay_line_size;
  const maxDelay = doc.edges.reduce((max, edge) => Math.max(max, edge.delay), 1);
  if (maxDelay > delayLineSize) {
    /* A document can legitimately describe a delay longer than the model's own
     * delay line (the viewer is allowed to edit delays).  Rather than refusing to
     * simulate - the old viewer simply clamped - the line is stretched to fit and
     * the fact is recorded, because a silent behaviour change is worse. */
    neuronParams.delay_line_size = maxDelay;
  }
  return new Engine({
    params: simParams,
    neurons: doc.nodes.map((node) => ({
      id: node.id,
      label: node.label,
      depth: node.depth,
      role: node.role,
      excitatory: node.excitatory,
      threshold: node.threshold,
      params: neuronParams,
    })),
    synapses: doc.edges.map((edge) => ({
      pre: edge.source,
      post: edge.target,
      weight: edge.weight,
      delay: edge.delay,
      sign: edge.sign,
    })),
  });
}

/** Whether a document's longest delay fits its own delay line. */
export function delayLineAdvice(doc) {
  const declared = Number(doc?.metadata?.params?.neuron?.delay_line_size);
  const maxDelay = doc.edges.reduce((max, edge) => Math.max(max, edge.delay), 1);
  if (!Number.isFinite(declared)) return null;
  if (maxDelay <= declared) return null;
  return `longest delay ${maxDelay} exceeds the declared delay line ${declared}; `
    + 'the viewer stretches the line to simulate the file as written';
}

/**
 * Replay a recorded spike trace into per-tick frames.
 *
 * Accepts both trace shapes so that a schema-2 export and a legacy viewer file
 * animate identically.
 *
 * @param {object} trace ``{ticks, spikes}`` or ``{ticks, history}``
 * @returns {Array<Object<string, number>>} one frame per tick, keyed by neuron id
 */
export function traceFrames(trace) {
  if (!trace) return [];
  if (Array.isArray(trace.history)) {
    /* Legacy frames are keyed by *label*; the caller converts them, because only
     * the document knows the label -> id mapping. */
    return trace.history.map((frame) => ({ ...frame }));
  }
  const frames = [];
  const ticks = Math.max(0, Math.trunc(trace.ticks ?? 0));
  for (let tick = 0; tick < ticks; tick += 1) frames.push({});
  for (const [neuronId, tickList] of Object.entries(trace.spikes ?? {})) {
    for (const tick of tickList) {
      if (tick >= 1 && tick <= frames.length) frames[tick - 1][String(neuronId)] = 1;
    }
  }
  return frames;
}
