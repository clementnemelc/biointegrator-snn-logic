/**
 * Cost, budget and activity metrics, computed in the browser.
 *
 * These are the numbers the project exists to report, so the viewer must produce
 * them the same way the offline pipeline does.  Every formula below is a
 * transcription of its Python counterpart:
 *
 * ======================  ==================================================
 * quantity                source
 * ======================  ==================================================
 * ``critical_path_ticks`` ``cost.budget._latency_graph`` + ``structure.graph.critical_path``
 * ``energy_proxy``        ``cost.estimator`` (weights-dependent form, stated below)
 * budget violations       ``cost.budget.check_budget``
 * ``spikes_per_inference````cost.estimator.CostEstimator`` (non-input spikes / inferences)
 * ======================  ==================================================
 *
 * The energy proxy is a **dimensionless comparison quantity and not a measured
 * energy**; the interface must never present it as anything else, which is why
 * {@link costReport} carries the formula text in ``notes`` exactly as the Python
 * report does.
 */

/** Budget presets, mirroring ``cost.budget.DEFAULT_BUDGETS``. */
export const DEFAULT_BUDGETS = Object.freeze({
  tiny: Object.freeze({
    label: 'tiny',
    max_neurons: 64,
    max_synapses: 1024,
    max_fan_in: 16,
    max_fan_out: 16,
    max_delay: 4,
    max_latency_ticks: 16,
  }),
  research: Object.freeze({
    label: 'research',
    max_neurons: 1024,
    max_synapses: 65536,
    max_fan_in: 64,
    max_fan_out: 64,
    max_delay: 8,
    max_latency_ticks: 64,
  }),
});

/** The proxy formula, quoted in every report (mirrors ``cost.estimator``). */
export const ENERGY_FORMULA = 'energy_proxy = sum over synapses (pre_spike_count[pre] * |weight|)';

/** What the proxy is not, quoted next to it (mirrors ``cost.estimator``). */
export const ENERGY_CAVEAT = 'dimensionless proxy for comparison between architectures, not a measured energy';

/**
 * Collapse parallel synapses to the largest delay per endpoint pair, the
 * canonicalisation ``cost.budget._latency_graph`` performs before measuring.
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @returns {Array<[string, string, number]>} ``[source, target, delay]`` triples
 */
function latencyEdges(doc) {
  const byPair = new Map();
  for (const edge of doc.edges) {
    const key = `${edge.source}->${edge.target}`;
    const previous = byPair.get(key);
    if (previous === undefined || edge.delay > previous[2]) {
      byPair.set(key, [String(edge.source), String(edge.target), edge.delay]);
    }
  }
  return [...byPair.values()];
}

/**
 * Longest delayed path through a feed-forward network, in ticks.
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @returns {number} whole ticks (``ceil`` of the exact longest path)
 */
export function criticalPathTicks(doc) {
  const ids = doc.nodes.map((node) => String(node.id));
  if (!ids.length) return 0;
  const edges = latencyEdges(doc);
  const indegree = new Map(ids.map((id) => [id, 0]));
  const out = new Map(ids.map((id) => [id, []]));
  for (const [source, target, delay] of edges) {
    if (!indegree.has(source) || !indegree.has(target)) continue;
    indegree.set(target, indegree.get(target) + 1);
    out.get(source).push([target, delay]);
  }
  const queue = ids.filter((id) => indegree.get(id) === 0);
  const best = new Map(ids.map((id) => [id, 0]));
  let processed = 0;
  while (queue.length) {
    const node = queue.shift();
    processed += 1;
    for (const [target, delay] of out.get(node)) {
      const candidate = best.get(node) + delay;
      if (candidate > best.get(target)) best.set(target, candidate);
      indegree.set(target, indegree.get(target) - 1);
      if (indegree.get(target) === 0) queue.push(target);
    }
  }
  if (processed < ids.length) {
    /* A cycle: ``critical_path`` condenses the graph.  The longest path in a
     * condensation is at least the longest acyclic path, and for a recurrent
     * viewer document that is the honest number to show next to a warning. */
    for (let pass = 0; pass < ids.length; pass += 1) {
      let changed = false;
      for (const [source, target, delay] of edges) {
        const candidate = best.get(source) + delay;
        if (candidate > best.get(target)) {
          best.set(target, candidate);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  let maximum = 0;
  for (const value of best.values()) if (value > maximum) maximum = value;
  return Math.ceil(maximum - 1e-9);
}

/**
 * Fan-in / fan-out and hidden-neuron statistics.
 *
 * @param {import('./model.js').NetworkDoc} doc
 */
export function structureStats(doc) {
  const fanIn = new Map();
  const fanOut = new Map();
  for (const node of doc.nodes) {
    fanIn.set(String(node.id), 0);
    fanOut.set(String(node.id), 0);
  }
  for (const edge of doc.edges) {
    const source = String(edge.source);
    const target = String(edge.target);
    fanOut.set(source, (fanOut.get(source) ?? 0) + 1);
    fanIn.set(target, (fanIn.get(target) ?? 0) + 1);
  }
  const values = (map) => [...map.values()];
  const maxFanIn = values(fanIn).reduce((max, value) => Math.max(max, value), 0);
  const maxFanOut = values(fanOut).reduce((max, value) => Math.max(max, value), 0);
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  const hidden = doc.nodes.filter((node) => node.role === 'hidden').length;
  const depths = doc.depths();
  return {
    neurons: doc.nodes.length,
    hiddenNeurons: hidden,
    synapses: doc.edges.length,
    layers: depths.length,
    maxDepth: depths.length ? depths[depths.length - 1] : 0,
    maxFanIn,
    maxFanOut,
    meanFanIn: mean(values(fanIn)),
    meanFanOut: mean(values(fanOut)),
    maxDelay: doc.edges.reduce((max, edge) => Math.max(max, edge.delay), 0),
    fanIn,
    fanOut,
  };
}

/**
 * Compare measured quantities against a budget (``cost.budget.check_budget``).
 *
 * @param {object} budget limits; ``null``/``undefined`` means unbounded
 * @param {object} measured ``{neurons, synapses, maxFanIn, maxFanOut, maxDelay, criticalPathTicks}``
 * @returns {string[]} one message per exceeded limit, in the same fixed order
 */
export function checkBudget(budget, measured) {
  if (!budget) return [];
  const checks = [
    ['neurons', measured.neurons, 'max_neurons', budget.max_neurons],
    ['synapses', measured.synapses, 'max_synapses', budget.max_synapses],
    ['fan-in', measured.maxFanIn, 'max_fan_in', budget.max_fan_in],
    ['fan-out', measured.maxFanOut, 'max_fan_out', budget.max_fan_out],
    ['delay', measured.maxDelay, 'max_delay', budget.max_delay],
    ['latency', measured.criticalPathTicks, 'max_latency_ticks', budget.max_latency_ticks],
  ];
  const violations = [];
  for (const [quantity, value, limitName, limit] of checks) {
    if (value === null || value === undefined) continue;
    if (limit === null || limit === undefined) continue;
    if (Number(value) > Number(limit)) {
      const render = (number) => (Number.isInteger(Number(number)) ? String(Number(number)) : String(Number(number)));
      violations.push(`${quantity} ${render(value)} exceeds ${limitName} ${render(limit)}`);
    }
  }
  return violations;
}

/**
 * Build the activity profile used by the energy proxy.
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @param {object} [options]
 * @param {Object<string, number>} [options.spikeCounts] per-neuron spike counts
 * @param {number} [options.inferences] number of inference presentations the counts cover
 * @param {number} [options.ticksPerInference] ticks per presentation (for reporting)
 * @returns {object} counts, notes and derived numbers
 */
export function activityProfile(doc, options = {}) {
  const notes = [];
  let counts = options.spikeCounts ?? null;
  if (!counts || Object.keys(counts).length === 0) {
    counts = {};
    for (const node of doc.nodes) counts[String(node.id)] = 1;
    notes.push(
      'no measured spikes: assumed 1.0 spike per neuron over the window '
        + '(the documented neutral fallback of cost.estimator)',
    );
  }
  const inferences = Number(options.inferences);
  const nInferences = Number.isFinite(inferences) && inferences > 0 ? inferences : 1;
  let weighted = 0;
  let events = 0;
  let nonInputSpikes = 0;
  for (const node of doc.nodes) {
    const value = Number(counts[String(node.id)] ?? 0);
    if (node.role !== 'input') nonInputSpikes += value;
  }
  for (const edge of doc.edges) {
    const pre = Number(counts[String(edge.source)] ?? 0);
    weighted += pre * edge.weight;
    events += pre;
  }
  return {
    counts,
    energyProxy: weighted,
    synapticEvents: events,
    nonInputSpikes,
    inferences: nInferences,
    spikesPerInference: nonInputSpikes / nInferences,
    notes,
  };
}

/**
 * Full cost report for a document (``cost.estimator.CostReport``).
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @param {object} [options]
 * @param {object|null} [options.budget] budget limits to check
 * @param {Object<string, number>} [options.spikeCounts]
 * @param {number} [options.inferences]
 * @param {number} [options.ticksPerInference]
 * @returns {object} report with the same field names the Python report uses
 */
export function costReport(doc, options = {}) {
  const stats = structureStats(doc);
  const criticalPathTicksValue = criticalPathTicks(doc);
  const activity = activityProfile(doc, options);
  const measured = {
    neurons: stats.neurons,
    synapses: stats.synapses,
    maxFanIn: stats.maxFanIn,
    maxFanOut: stats.maxFanOut,
    maxDelay: stats.maxDelay,
    criticalPathTicks: criticalPathTicksValue,
  };
  const violations = checkBudget(options.budget ?? null, measured);
  const notes = [
    `${ENERGY_FORMULA} [${ENERGY_CAVEAT}]`,
    ...activity.notes,
  ];
  if (options.budget) {
    notes.push(`budget '${options.budget.label ?? 'custom'}' checked: ${violations.length} violation(s)`);
  }
  return {
    neurons: stats.neurons,
    synapses: stats.synapses,
    layers: stats.layers,
    hidden_neurons: stats.hiddenNeurons,
    max_fan_in: stats.maxFanIn,
    max_fan_out: stats.maxFanOut,
    max_delay: stats.maxDelay,
    critical_path_ticks: criticalPathTicksValue,
    spikes_per_inference: activity.spikesPerInference,
    energy_proxy: activity.energyProxy,
    mapping_feasible: null,
    violations,
    learnable_synapses: doc.learnableSynapses,
    learnable_synapse_ratio: doc.learnableSynapseRatio,
    notes,
    activity,
  };
}

/**
 * Per-neuron spike counts from either trace shape.
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @returns {{counts: Object<string, number>, source: string}|null}
 */
export function spikeCountsFromTrace(doc) {
  const history = doc.history ?? null;
  if (history) {
    const counts = {};
    for (const node of doc.nodes) counts[String(node.id)] = 0;
    const byLabel = new Map(doc.nodes.map((node) => [node.label, String(node.id)]));
    for (const frame of history) {
      for (const [key, value] of Object.entries(frame)) {
        if (!value) continue;
        const id = byLabel.get(key) ?? (String(Number(key)) === key ? key : null);
        if (id !== null && id !== undefined && id in counts) counts[id] += 1;
      }
    }
    return { counts, source: `recorded trace (${history.length} ticks)` };
  }
  if (doc.spikeTrace && doc.spikeTrace.shape === 'compact') {
    const counts = {};
    for (const node of doc.nodes) counts[String(node.id)] = 0;
    for (const [id, ticks] of Object.entries(doc.spikeTrace.spikes)) {
      if (id in counts) counts[id] = ticks.length;
    }
    return { counts, source: `recorded trace (${doc.spikeTrace.ticks} ticks)` };
  }
  return null;
}
