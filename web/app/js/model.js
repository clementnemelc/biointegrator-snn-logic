/**
 * Data model of the BioIntegrator viewer.
 *
 * The viewer speaks three document dialects and normalises all of them into one
 * in-memory shape:
 *
 * ``schema 2`` (native)
 *     ``biointegrator.io.schema`` output: integer neuron / synapse ids, per-node
 *     ``role`` / ``depth`` / ``frozen``, per-edge ``plastic`` / ``frozen`` /
 *     ``learnable`` / ``origin``, a ``metadata`` block and an optional compact
 *     ``spike_trace``.
 * ``schema 1`` (legacy viewer format)
 *     ``biointegrator.viz.adapter.to_viewer_dict`` output: coordinate ids
 *     ``L{layer}_{index}``, no plasticity provenance, optional ``spike_trace``
 *     in the per-tick ``history`` shape.
 * ``name-keyed V1 model``
 *     the original ``functions.export_network_to_json`` files (``L0_0``,
 *     ``OutL10_0_...``) that the V1 editor read, including the model files that
 *     ship with it.
 *
 * All three become a {@link NetworkDoc}.  Normalisation is deliberately lossless
 * in the sense that matters for the UI: nothing is dropped silently, and every
 * fallback (a missing ``role``, a delay of ``0``, absent provenance) is recorded
 * in {@link NetworkDoc#notes} so the interface can say where a number came from.
 *
 * The module has no DOM dependency and no build step: it is a plain ES module so
 * that it can be unit-tested under Node and loaded directly by the browser.
 */

/** Graph schema version written by ``biointegrator`` 2.x. */
export const SCHEMA_VERSION_V2 = 2;

/** Version of the legacy coordinate-id viewer format. */
export const SCHEMA_VERSION_V1 = 1;

/** Metadata name the legacy V1 exporter wrote. */
export const V1_MODEL_NAME = 'SNN_Coordinate_Model';

/** Node roles understood by the viewer, mirroring ``core.neuron.Role``. */
export const ROLES = Object.freeze(['input', 'hidden', 'output', 'readout']);

/**
 * A structural problem found while reading a document.
 *
 * Severity ``error`` means the document cannot be used as-is; ``warning`` means
 * it was repaired by a documented fallback.
 */
export class ModelIssue {
  /**
   * @param {'error'|'warning'} severity
   * @param {string} message
   * @param {string} [where] location such as ``nodes[3].weight``
   */
  constructor(severity, message, where = '') {
    this.severity = severity;
    this.message = message;
    this.where = where;
  }

  toString() {
    return this.where ? `${this.where}: ${this.message}` : this.message;
  }
}

/** Raised when a document cannot be normalised at all. */
export class ModelError extends Error {
  /**
   * @param {string} message
   * @param {ModelIssue[]} [issues]
   */
  constructor(message, issues = []) {
    super(message);
    this.name = 'ModelError';
    this.issues = issues;
  }
}

/** Coerce to a finite number, or return ``null``. */
export function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function intOr(value, fallback) {
  const parsed = num(value);
  return parsed === null ? fallback : Math.trunc(parsed);
}

function boolOr(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'y'].includes(text)) return true;
    if (['0', 'false', 'no', 'n'].includes(text)) return false;
  }
  if (typeof value === 'number') return value !== 0;
  return fallback;
}

function strOr(value, fallback) {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

/** Map a ``role`` string (any case) onto the viewer vocabulary. */
export function normaliseRole(value, fallback = 'hidden') {
  if (typeof value !== 'string') return fallback;
  const text = value.trim().toLowerCase();
  return ROLES.includes(text) ? text : fallback;
}

/** Viewer ``type`` vocabulary derived from a role. */
export function viewerTypeOfRole(role) {
  if (role === 'input') return 'input';
  if (role === 'output') return 'output';
  return 'hidden';
}

/** Human-readable label for a role, used by the inspector and the legend. */
export function roleLabel(role) {
  switch (role) {
    case 'input':
      return 'Input';
    case 'output':
      return 'Output';
    case 'readout':
      return 'Readout';
    default:
      return 'Hidden';
  }
}

/**
 * One neuron of the viewer model.
 */
export class ViewerNode {
  /**
   * @param {object} spec
   * @param {number|string} spec.id stable id (integer for schema 2)
   * @param {string} [spec.label]
   * @param {number} [spec.depth]
   * @param {number} [spec.index]
   * @param {string} [spec.role]
   * @param {boolean} [spec.excitatory]
   * @param {number} [spec.threshold]
   * @param {boolean} [spec.frozen]
   */
  constructor(spec) {
    this.id = spec.id;
    this.label = strOr(spec.label, `node_${spec.id}`);
    this.depth = intOr(spec.depth, 0);
    this.index = intOr(spec.index, 0);
    this.role = normaliseRole(spec.role, 'hidden');
    this.excitatory = boolOr(spec.excitatory, true);
    this.threshold = num(spec.threshold) ?? 0.5;
    this.frozen = boolOr(spec.frozen, false);
    /** Identifier the document used, kept for export back to that dialect. */
    this.docId = spec.docId === undefined || spec.docId === null ? String(spec.id) : String(spec.docId);
    /** Free-form provenance that the UI shows but never edits. */
    this.origin = spec.origin ?? null;
    /** Layout position; assigned by {@link layoutNetwork}. */
    this.x = num(spec.x) ?? 0;
    this.y = num(spec.y) ?? 0;
  }

  /** Viewer ``type`` string (``input`` / ``hidden`` / ``output``). */
  get type() {
    return viewerTypeOfRole(this.role);
  }
}

/**
 * One synapse of the viewer model.
 *
 * ``weight`` is always the non-negative magnitude and ``sign`` carries the
 * direction, which is the convention of both the schema and the legacy format.
 */
export class ViewerEdge {
  /**
   * @param {object} spec
   * @param {number|string} spec.id
   * @param {number|string} spec.source
   * @param {number|string} spec.target
   * @param {number} spec.weight
   * @param {number} [spec.delay]
   * @param {number} [spec.sign]
   * @param {boolean} [spec.plastic]
   * @param {boolean} [spec.frozen]
   * @param {boolean} [spec.learnable]
   * @param {string} [spec.origin]
   */
  constructor(spec) {
    this.id = spec.id;
    this.source = spec.source;
    this.target = spec.target;
    this.weight = Math.abs(num(spec.weight) ?? 0);
    this.delay = Math.max(1, intOr(spec.delay, 1));
    this.sign = (num(spec.sign) ?? 1) < 0 ? -1 : 1;
    this.plastic = boolOr(spec.plastic, false);
    this.frozen = boolOr(spec.frozen, false);
    const learnable = spec.learnable;
    this.learnable = learnable === undefined || learnable === null
      ? this.plastic && !this.frozen
      : boolOr(learnable, this.plastic && !this.frozen);
    this.origin = strOr(spec.origin, this.learnable ? 'learned' : 'handwired');
    this.docId = spec.docId === undefined || spec.docId === null ? String(spec.id) : String(spec.docId);
  }

  /** Signed weight, i.e. what the engine adds to the post-synaptic potential. */
  get signedWeight() {
    return this.sign * this.weight;
  }
}

/**
 * A complete network plus everything the interface knows about where it came
 * from.
 */
export class NetworkDoc {
  /**
   * @param {object} [spec]
   */
  constructor(spec = {}) {
    /** @type {ViewerNode[]} */
    this.nodes = spec.nodes ? [...spec.nodes] : [];
    /** @type {ViewerEdge[]} */
    this.edges = spec.edges ? [...spec.edges] : [];
    /** @type {object} metadata exactly as the producing tool wrote it */
    this.metadata = spec.metadata ? { ...spec.metadata } : {};
    /** @type {object|null} compact schema-2 trace ``{ticks, spikes}`` */
    this.spikeTrace = spec.spikeTrace ?? null;
    /** @type {object|null} legacy per-tick history ``{ticks, history}`` */
    this.history = spec.history ?? null;
    /** @type {string[]} provenance notes shown in the run panel */
    this.notes = spec.notes ? [...spec.notes] : [];
    /** @type {object|null} cost report attached by the exporter */
    this.cost = spec.cost ?? null;
    /** @type {object|null} task description attached by the exporter */
    this.task = spec.task ?? null;
    /** @type {ModelIssue[]} everything repaired or rejected while reading */
    this.issues = spec.issues ? [...spec.issues] : [];
    /** Which dialect the document was written in: ``2``, ``1`` or ``name-keyed`` */
    this.schemaVersion = spec.schemaVersion ?? SCHEMA_VERSION_V2;
    this.name = strOr(spec.name, strOr(this.metadata.name, 'network'));
  }

  /** @returns {Map<string, ViewerNode>} */
  nodeById() {
    const map = new Map();
    for (const node of this.nodes) map.set(String(node.id), node);
    return map;
  }

  /** Sorted, distinct depths. */
  depths() {
    return [...new Set(this.nodes.map((node) => node.depth))].sort((a, b) => a - b);
  }

  /** Nodes at one depth in ``index`` order. */
  nodesAtDepth(depth) {
    return this.nodes
      .filter((node) => node.depth === depth)
      .sort((a, b) => a.index - b.index);
  }

  /** Nodes with one role, in document order. */
  nodesWithRole(role) {
    return this.nodes.filter((node) => node.role === role);
  }

  /** Input neurons in document order (matches ``Network.input_neurons()``). */
  inputNodes() {
    return this.nodesWithRole('input');
  }

  /** Output neurons in document order (matches ``Network.output_neurons()``). */
  outputNodes() {
    return this.nodesWithRole('output');
  }

  /** Edges leaving ``nodeId``. */
  outgoing(nodeId) {
    const key = String(nodeId);
    return this.edges.filter((edge) => String(edge.source) === key);
  }

  /** Edges entering ``nodeId``. */
  incoming(nodeId) {
    const key = String(nodeId);
    return this.edges.filter((edge) => String(edge.target) === key);
  }

  /** Number of learnable synapses. */
  get learnableSynapses() {
    return this.edges.filter((edge) => edge.learnable).length;
  }

  /** Headline metric: learnable synapses divided by all synapses. */
  get learnableSynapseRatio() {
    return this.edges.length ? this.learnableSynapses / this.edges.length : 0;
  }

  /** Next free integer id, used when the editor adds a node. */
  nextNumericId() {
    let max = -1;
    for (const node of this.nodes) {
      const value = Number(node.id);
      if (Number.isFinite(value) && value > max) max = value;
    }
    return max + 1;
  }

  /** Next free integer synapse id. */
  nextNumericEdgeId() {
    let max = -1;
    for (const edge of this.edges) {
      const value = Number(edge.id);
      if (Number.isFinite(value) && value > max) max = value;
    }
    return max + 1;
  }

  /** Structural problems that would also stop the Python engine. */
  structuralProblems() {
    const problems = [];
    const ids = new Set();
    for (const node of this.nodes) {
      const key = String(node.id);
      if (ids.has(key)) problems.push(`duplicate node id ${key}`);
      ids.add(key);
    }
    for (const edge of this.edges) {
      for (const [endpoint, value] of [['source', edge.source], ['target', edge.target]]) {
        if (!ids.has(String(value))) {
          problems.push(`edge ${edge.id} ${endpoint} ${value} is not a declared node`);
        }
      }
      if (edge.delay < 1) problems.push(`edge ${edge.id} has delay ${edge.delay} (< 1)`);
      if (edge.weight < 0) problems.push(`edge ${edge.id} has negative weight`);
    }
    return problems;
  }
}

/** Parse ``L{layer}_{index}``; returns ``null`` when the id is not a coordinate. */
export function parseCoordinateId(value) {
  if (typeof value !== 'string') return null;
  const match = /^L(-?\d+)_(\d+)$/.exec(value.trim());
  if (!match) return null;
  return { depth: Number(match[1]), index: Number(match[2]) };
}

function normaliseSpikeTrace(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ticks = intOr(raw.ticks, 0);
  if (raw.spikes && typeof raw.spikes === 'object') {
    const spikes = {};
    for (const [key, value] of Object.entries(raw.spikes)) {
      if (!Array.isArray(value)) continue;
      spikes[String(key)] = value.map((tick) => intOr(tick, 0)).filter((tick) => tick >= 1);
    }
    return { ticks, spikes, shape: 'compact' };
  }
  if (Array.isArray(raw.history)) {
    const history = raw.history.map((frame) => {
      const out = {};
      if (frame && typeof frame === 'object') {
        for (const [key, value] of Object.entries(frame)) out[key] = num(value) ? 1 : 0;
      }
      return out;
    });
    return { ticks: ticks || history.length, history, shape: 'history' };
  }
  return null;
}

/** Expand a compact trace into the per-tick ``history`` shape. */
export function traceToHistory(doc, trace) {
  if (!trace) return null;
  if (trace.shape === 'history') return trace.history;
  const history = [];
  for (let tick = 0; tick < trace.ticks; tick += 1) {
    const frame = {};
    for (const node of doc.nodes) frame[node.label] = 0;
    history.push(frame);
  }
  for (const [nodeId, ticks] of Object.entries(trace.spikes)) {
    const node = doc.nodes.find((candidate) => String(candidate.id) === String(nodeId));
    if (!node) continue;
    for (const tick of ticks) {
      if (tick >= 1 && tick <= history.length) history[tick - 1][node.label] = 1;
    }
  }
  return history;
}

function failure(message, where, issues) {
  issues.push(new ModelIssue('error', message, where));
  throw new ModelError(message, issues);
}

function normaliseSchema2(payload, issues) {
  const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
  const rawNodes = payload.nodes;
  if (!Array.isArray(rawNodes)) failure('schema-2 document has no nodes array', 'nodes', issues);
  const rawEdges = Array.isArray(payload.edges) ? payload.edges : [];
  if (!Array.isArray(payload.edges)) {
    issues.push(new ModelIssue('warning', 'document has no edges array; treated as empty', 'edges'));
  }

  const nodes = [];
  const seen = new Set();
  rawNodes.forEach((raw, position) => {
    const where = `nodes[${position}]`;
    if (!raw || typeof raw !== 'object') failure('node is not an object', where, issues);
    const id = num(raw.id);
    if (id === null) failure('node has no numeric id', where, issues);
    const key = String(Math.trunc(id));
    if (seen.has(key)) failure(`duplicate node id ${key}`, where, issues);
    seen.add(key);
    if (raw.index === undefined) {
      issues.push(new ModelIssue('warning', 'node has no index; derived from position', `${where}.index`));
    }
    nodes.push(new ViewerNode({
      id: Math.trunc(id),
      label: raw.label,
      depth: raw.depth,
      index: raw.index === undefined ? position : raw.index,
      role: raw.role ?? raw.type,
      excitatory: raw.excitatory,
      threshold: raw.threshold,
      frozen: raw.frozen,
      origin: raw.origin,
    }));
  });

  const edges = [];
  rawEdges.forEach((raw, position) => {
    const where = `edges[${position}]`;
    if (!raw || typeof raw !== 'object') failure('edge is not an object', where, issues);
    const id = num(raw.id);
    if (id === null) failure('edge has no numeric id', where, issues);
    for (const endpoint of ['source', 'target']) {
      const value = num(raw[endpoint]);
      if (value === null) failure(`edge has no ${endpoint}`, where, issues);
      if (!seen.has(String(Math.trunc(value)))) {
        failure(`edge ${endpoint} ${value} is not a declared node id`, `${where}.${endpoint}`, issues);
      }
    }
    edges.push(new ViewerEdge({
      id: Math.trunc(id),
      source: Math.trunc(num(raw.source)),
      target: Math.trunc(num(raw.target)),
      weight: raw.weight,
      delay: raw.delay,
      sign: raw.sign,
      plastic: raw.plastic,
      frozen: raw.frozen,
      learnable: raw.learnable,
      origin: raw.origin,
    }));
  });

  const trace = normaliseSpikeTrace(payload.spike_trace);
  if (payload.spike_trace && !trace) {
    issues.push(new ModelIssue('warning', 'spike_trace has an unrecognised shape; ignored', 'spike_trace'));
  }
  const cost = metadata.cost && typeof metadata.cost === 'object' ? metadata.cost : null;
  return new NetworkDoc({
    nodes,
    edges,
    metadata,
    spikeTrace: trace,
    cost,
    task: metadata.task && typeof metadata.task === 'object' ? metadata.task : null,
    schemaVersion: SCHEMA_VERSION_V2,
    name: strOr(metadata.name, 'network'),
    notes: Array.isArray(metadata.notes) ? metadata.notes.map(String) : [],
    issues,
  });
}

/**
 * Read the legacy viewer / V1 coordinate format.
 *
 * Both dialects use string node ids and no plasticity provenance.  ``delay == 0``
 * used to behave exactly like ``delay == 1`` in V1's engine, so it is normalised
 * (and reported) exactly as ``biointegrator.io.schema.from_v1_document`` does.
 */
function normaliseV1(payload, issues, { viewer = false } = {}) {
  const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
  const rawNodes = payload.nodes;
  if (!Array.isArray(rawNodes)) {
    failure('V1 document has no nodes array (functions.export_network_to_json always writes one)', 'nodes', issues);
  }
  const rawEdges = Array.isArray(payload.edges) ? payload.edges : [];
  if (!Array.isArray(payload.edges)) failure('V1 document has no edges array', 'edges', issues);

  const nodes = [];
  const idMap = new Map();
  rawNodes.forEach((raw, position) => {
    const where = `nodes[${position}]`;
    if (!raw || typeof raw !== 'object') failure('node is not an object', where, issues);
    if (raw.id === undefined) failure('node has no id', where, issues);
    const docId = String(raw.id);
    if (idMap.has(docId)) failure(`node id ${docId} is used twice`, where, issues);

    const coordinate = parseCoordinateId(docId);
    const depth = intOr(raw.layer, coordinate ? coordinate.depth : 0);
    const index = intOr(raw.index, coordinate ? coordinate.index : nodes.length);
    if (coordinate && (coordinate.depth !== depth || coordinate.index !== index)) {
      issues.push(new ModelIssue(
        'warning',
        `id ${docId} declares layer/index ${coordinate.depth}/${coordinate.index} `
          + `but the node says ${depth}/${index}; the declared fields are used`,
        `${where}.id`,
      ));
    }
    const roleFromType = typeof raw.type === 'string' && ROLES.includes(raw.type.toLowerCase())
      ? raw.type.toLowerCase()
      : null;
    if (!roleFromType) {
      issues.push(new ModelIssue(
        'warning',
        `node has no usable type (${JSON.stringify(raw.type)}); treated as hidden`,
        `${where}.type`,
      ));
    }
    idMap.set(docId, nodes.length);
    nodes.push(new ViewerNode({
      id: nodes.length,
      docId,
      label: raw.label,
      depth,
      index,
      role: roleFromType ?? (raw.role ?? 'hidden'),
      excitatory: raw.excitatory,
      threshold: raw.threshold,
      // A legacy file cannot express freezing; imported wiring is never trainable.
      frozen: false,
    }));
  });

  let normalisedDelays = 0;
  const edges = [];
  rawEdges.forEach((raw, position) => {
    const where = `edges[${position}]`;
    if (!raw || typeof raw !== 'object') failure('edge is not an object', where, issues);
    const source = String(raw.source ?? '');
    const target = String(raw.target ?? '');
    for (const [endpoint, value] of [['source', source], ['target', target]]) {
      if (!idMap.has(value)) {
        failure(`edge ${endpoint} ${JSON.stringify(value)} is not a declared node id`, `${where}.${endpoint}`, issues);
      }
    }
    if (raw.weight === undefined) failure('edge has no weight', where, issues);
    let delay = intOr(raw.delay, 1);
    if (delay === 0) {
      delay = 1;
      normalisedDelays += 1;
    }
    if (delay < 1) failure(`edge delay ${delay} is not >= 1`, `${where}.delay`, issues);
    edges.push(new ViewerEdge({
      id: edges.length,
      docId: strOr(raw.id, `e_${source}_to_${target}`),
      source: idMap.get(source),
      target: idMap.get(target),
      weight: raw.weight,
      delay,
      sign: raw.sign,
      plastic: false,
      frozen: false,
      learnable: false,
      origin: 'handwired',
    }));
  });

  if (normalisedDelays) {
    issues.push(new ModelIssue(
      'warning',
      `${normalisedDelays} synapse(s) had delay 0, normalised to 1 `
        + '(V1 clamped slot d-1 at 0, so delay 0 behaved as delay 1)',
      'edges',
    ));
  }

  /* The viewer adapter may attach provenance (``metadata.provenance``) and a
   * trace in either shape; both are optional and never assumed. */
  const provenance = metadata.provenance && typeof metadata.provenance === 'object'
    ? metadata.provenance
    : null;
  if (provenance) {
    const byOriginalId = new Map();
    for (const node of nodes) byOriginalId.set(node.docId, node);
    for (const entry of Array.isArray(provenance.nodes) ? provenance.nodes : []) {
      const node = byOriginalId.get(String(entry.id));
      if (!node) continue;
      if (entry.frozen !== undefined) node.frozen = boolOr(entry.frozen, node.frozen);
      if (entry.role !== undefined) node.role = normaliseRole(entry.role, node.role);
      if (entry.origin !== undefined) node.origin = entry.origin;
    }
    const byEdgeId = new Map();
    for (const edge of edges) byEdgeId.set(edge.docId, edge);
    for (const entry of Array.isArray(provenance.edges) ? provenance.edges : []) {
      const edge = byEdgeId.get(String(entry.id));
      if (!edge) continue;
      if (entry.plastic !== undefined) edge.plastic = boolOr(entry.plastic, edge.plastic);
      if (entry.frozen !== undefined) edge.frozen = boolOr(entry.frozen, edge.frozen);
      if (entry.learnable !== undefined) {
        edge.learnable = boolOr(entry.learnable, edge.learnable);
      } else {
        edge.learnable = edge.plastic && !edge.frozen;
      }
      if (entry.origin !== undefined) edge.origin = String(entry.origin);
    }
  } else {
    /* Always reported, never silent.  A V1 file (whether it came from
     * ``functions.export_network_to_json`` or from a viewer adapter that was not
     * asked for provenance) has no way to say which synapses a rule may touch, so
     * the honest reading is "all hand-wired" plus a note that says so. */
    issues.push(new ModelIssue(
      'warning',
      'this file carries no plasticity provenance: every synapse is marked '
        + 'hand-wired (never silently trainable). Re-export with '
        + '"biointegrator.viz.export_web" or the V2 schema to keep it.',
      'edges',
    ));
  }

  const trace = normaliseSpikeTrace(payload.spike_trace ?? metadata.spike_trace);
  const cost = metadata.cost && typeof metadata.cost === 'object'
    ? metadata.cost
    : (provenance && provenance.cost ? provenance.cost : null);
  const notes = Array.isArray(metadata.notes) ? metadata.notes.map(String) : [];
  return new NetworkDoc({
    nodes,
    edges,
    metadata,
    spikeTrace: trace && trace.shape === 'compact' ? trace : null,
    history: trace && trace.shape === 'history' ? trace : null,
    cost,
    task: metadata.task && typeof metadata.task === 'object' ? metadata.task : null,
    schemaVersion: SCHEMA_VERSION_V1,
    name: strOr(metadata.name, viewer ? V1_MODEL_NAME : 'V1 model'),
    notes,
    issues,
  });
}

/** The dialect a parsed payload is written in. */
export function detectSchema(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (!Array.isArray(payload.nodes) || !Array.isArray(payload.edges)) return null;
  if (payload.nodes.length === 0) {
    const version = num(payload.metadata?.schema_version);
    return version === SCHEMA_VERSION_V2 ? SCHEMA_VERSION_V2 : SCHEMA_VERSION_V1;
  }
  const first = payload.nodes[0];
  if (first && typeof first === 'object' && typeof first.id === 'number' && 'depth' in first) {
    return SCHEMA_VERSION_V2;
  }
  if (first && typeof first === 'object' && typeof first.id === 'string') {
    return num(payload.metadata?.schema_version) === SCHEMA_VERSION_V2
      ? SCHEMA_VERSION_V2
      : SCHEMA_VERSION_V1;
  }
  // A name-keyed V1 export has no ``layer`` field but does have string ids.
  return SCHEMA_VERSION_V1;
}

/**
 * Normalise any supported payload (or JSON text) into a {@link NetworkDoc}.
 *
 * @param {object|string} input parsed document or JSON text
 * @returns {NetworkDoc}
 * @throws {ModelError} when the document cannot be used at all
 */
export function readDocument(input) {
  let payload = input;
  if (typeof input === 'string') {
    try {
      payload = JSON.parse(input);
    } catch (error) {
      throw new ModelError(`not valid JSON: ${error.message}`);
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ModelError('a model document must be a JSON object');
  }
  const issues = [];
  const schema = detectSchema(payload);
  if (schema === null) {
    throw new ModelError('document has neither a nodes nor an edges array (unsupported format)');
  }
  const doc = schema === SCHEMA_VERSION_V2
    ? normaliseSchema2(payload, issues)
    : normaliseV1(payload, issues, { viewer: payload.metadata?.name === V1_MODEL_NAME });
  if (!doc.nodes.length) {
    issues.push(new ModelIssue('warning', 'document contains no neurons', 'nodes'));
  }
  return doc;
}

/**
 * Serialise a document as a schema-2 graph document.
 *
 * @param {NetworkDoc} doc
 * @param {object} [options]
 * @param {boolean} [options.includeTrace] include the compact spike trace
 * @returns {object} JSON-ready payload
 */
export function toSchema2(doc, options = {}) {
  const nodes = doc.nodes.map((node) => ({
    id: Number(node.id),
    label: node.label,
    depth: node.depth,
    index: node.index,
    role: node.role,
    type: node.type,
    excitatory: Boolean(node.excitatory),
    threshold: node.threshold,
    frozen: Boolean(node.frozen),
  }));
  const edges = doc.edges.map((edge) => ({
    id: Number(edge.id),
    source: Number(edge.source),
    target: Number(edge.target),
    weight: edge.weight,
    delay: edge.delay,
    sign: edge.sign,
    plastic: Boolean(edge.plastic),
    frozen: Boolean(edge.frozen),
    learnable: Boolean(edge.learnable),
    origin: edge.origin,
  }));
  const metadata = {
    ...doc.metadata,
    name: doc.name,
    schema_version: SCHEMA_VERSION_V2,
    nodes_count: nodes.length,
    synapses_count: edges.length,
    layers_count: doc.depths().length,
    learnable_synapses: doc.learnableSynapses,
    learnable_synapse_ratio: doc.learnableSynapseRatio,
    exported_by: 'biointegrator-v2 web viewer',
    exported_utc: new Date().toISOString(),
  };
  delete metadata.provenance;
  const payload = { metadata, nodes, edges, spike_trace: null };
  if (options.includeTrace && doc.spikeTrace) payload.spike_trace = doc.spikeTrace;
  return payload;
}

/**
 * Serialise a document in the legacy viewer / V1 coordinate format, so a file
 * can be re-opened in the old editor or fed back through
 * ``biointegrator.viz.adapter.from_viewer_dict``.
 *
 * Coordinate ids collide when two neurons share a depth and an index (which the
 * editor can produce by dragging), so colliding ids get a ``_<n>`` suffix; the
 * schema-2 export is the lossless one.
 */
export function toViewerV1(doc) {
  const used = new Set();
  const coordOf = new Map();
  for (const node of doc.nodes) {
    let coordinate = `L${node.depth}_${node.index}`;
    let suffix = 0;
    while (used.has(coordinate)) {
      suffix += 1;
      coordinate = `L${node.depth}_${node.index}_${suffix}`;
    }
    used.add(coordinate);
    coordOf.set(String(node.id), coordinate);
  }
  const nodes = doc.nodes.map((node) => ({
    id: coordOf.get(String(node.id)),
    label: node.label,
    layer: node.depth,
    index: node.index,
    type: node.type,
    excitatory: Boolean(node.excitatory),
    threshold: node.threshold,
  }));
  const edgeIds = new Set();
  const edges = doc.edges.map((edge) => {
    const source = coordOf.get(String(edge.source));
    const target = coordOf.get(String(edge.target));
    let id = `e_${source}_to_${target}`;
    if (edgeIds.has(id)) id = `${id}_${edge.id}`;
    edgeIds.add(id);
    return {
      id,
      source,
      target,
      weight: edge.weight,
      delay: edge.delay,
      sign: edge.sign,
    };
  });
  return {
    metadata: {
      name: V1_MODEL_NAME,
      layers_count: doc.depths().length,
      nodes_count: nodes.length,
      synapses_count: edges.length,
      schema_version: SCHEMA_VERSION_V1,
      source_schema_version: SCHEMA_VERSION_V2,
      provenance: {
        comment: 'plasticity provenance: ignored by the legacy viewer, read by the V2 viewer',
        nodes: doc.nodes.map((node) => ({
          id: coordOf.get(String(node.id)),
          role: node.role,
          frozen: Boolean(node.frozen),
          origin: node.origin,
        })),
        edges: doc.edges.map((edge) => ({
          id: `e_${coordOf.get(String(edge.source))}_to_${coordOf.get(String(edge.target))}`,
          plastic: Boolean(edge.plastic),
          frozen: Boolean(edge.frozen),
          learnable: Boolean(edge.learnable),
          origin: edge.origin,
        })),
      },
    },
    nodes,
    edges,
  };
}

/** Produce the per-tick history for a document (schema trace or legacy trace). */
export function spikeHistoryOf(doc) {
  if (doc.history) return doc.history;
  return traceToHistory(doc, doc.spikeTrace);
}

/** Unique node label, used when the editor adds a neuron. */
export function uniqueLabel(doc, base) {
  const taken = new Set(doc.nodes.map((node) => node.label));
  if (!taken.has(base)) return base;
  let index = 1;
  while (taken.has(`${base}_${index}`)) index += 1;
  return `${base}_${index}`;
}
