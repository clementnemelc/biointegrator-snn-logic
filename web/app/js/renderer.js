/**
 * Canvas renderer for the network view.
 *
 * The visual language follows the old SNN Editor, because that is what its users
 * already read fluently:
 *
 * ==================  ==================================================
 * element             appearance
 * ==================  ==================================================
 * input neuron        sky circle, ``#38bdf8``
 * output neuron       violet circle, ``#a78bfa``
 * excitatory hidden   emerald circle, ``#34d399``
 * inhibitory hidden   red circle, ``#f87171``
 * excitatory synapse  solid emerald line
 * inhibitory synapse  dashed red line
 * firing neuron       pale yellow fill (output: pale blue) plus an expanding ring
 * selection           amber ``#fbbf24`` rings; focused node orange ``#fb923c``
 * ==================  ==================================================
 *
 * Three things the old canvas did not have and this one does, all of them
 * consequences of the V2 schema:
 *
 * 1. **Plasticity is visible.**  A learnable synapse is drawn solid and opaque, a
 *    hand-wired one is drawn thin and desaturated, and a frozen one is drawn with
 *    a lock tick, because "how much of this circuit did a local rule actually
 *    acquire" is the project's headline metric and it should be visible in the
 *    picture rather than only in a table.
 * 2. **Nodes can be dragged** and the position is kept (the V1 canvas recomputed
 *    every position on every render, so moving a node was impossible).
 * 3. **Membrane potential is drawn**, as a fill level inside the node, so the
 *    dynamics that decide a spike are visible before it happens.
 *
 * The renderer owns no state: it is handed a scene description and paints it.
 */

/** Node radius in world units (V1 used 26). */
export const NODE_RADIUS = 26;

/** Nodes whose role gets this silhouette.  Everything is a circle, as in V1. */
const ROLE_FILL = {
  input: '#38bdf8',
  output: '#a78bfa',
  hiddenExc: '#34d399',
  hiddenInh: '#f87171',
  readout: '#fbbf24',
};

const ROLE_FILL_DARK = {
  input: '#0c4a6e',
  output: '#3b0764',
  hiddenExc: '#064e3b',
  hiddenInh: '#450a0a',
  readout: '#451a03',
};

const SPIKE_FILL = '#fffde0';
const SPIKE_FILL_OUTPUT = '#e0e0ff';
const SELECT_COLOR = '#fbbf24';
const FOCUS_COLOR = '#fb923c';
const UPSTREAM_COLOR = '#c084fc';
const DOWNSTREAM_COLOR = '#fbbf24';
const EDGE_EXC = '#34d399';
const EDGE_INH = '#f87171';
const TEXT_MUTED = 'rgba(214, 222, 235, 0.55)';
const LABEL_COLOR = 'rgba(233, 238, 247, 0.92)';

/** Colour of a node's disc, given its role and sign. */
export function nodeColor(node) {
  if (node.role === 'input') return ROLE_FILL.input;
  if (node.role === 'output') return ROLE_FILL.output;
  if (node.role === 'readout') return ROLE_FILL.readout;
  return node.excitatory ? ROLE_FILL.hiddenExc : ROLE_FILL.hiddenInh;
}

/** The dark disc colour a node sits on before it fires. */
export function nodeDarkColor(node) {
  if (node.role === 'input') return ROLE_FILL_DARK.input;
  if (node.role === 'output') return ROLE_FILL_DARK.output;
  if (node.role === 'readout') return ROLE_FILL_DARK.readout;
  return node.excitatory ? ROLE_FILL_DARK.hiddenExc : ROLE_FILL_DARK.hiddenInh;
}

/** The two/three letters shown inside a node (V1 used IN / OUT / EXC / INH). */
export function nodeBadge(node) {
  if (node.role === 'input') return 'IN';
  if (node.role === 'output') return 'OUT';
  if (node.role === 'readout') return 'RD';
  return node.excitatory ? 'EXC' : 'INH';
}

function truncated(text, limit = 14) {
  if (typeof text !== 'string') return '';
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** Smallest on-screen size, in CSS pixels, any text is allowed to shrink to. */
const MIN_TEXT_PX = 9;

/**
 * Draw the identifier label of a canvas element when tagging is on.
 *
 * The viewer's floating elements are of two kinds: DOM overlays (tagged with a CSS
 * ``::after`` label) and things drawn *into* the canvas - the pending-wire badge,
 * the ``FIRED!`` badge, the edge weight pills.  This gives the second kind the same
 * vocabulary, so "the thing covering my canvas" can be named instead of described.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text identifier, e.g. ``pending-wire``
 * @param {number} x world x of the label's left edge
 * @param {number} y world y of the label's baseline
 * @param {{font: string, scale: number}} style
 */
function drawTag(ctx, text, x, y, style) {
  const label = `[${text}]`;
  ctx.save();
  ctx.font = style.font;
  const width = ctx.measureText(label).width + 8;
  const height = 14;
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(251, 191, 36, 0.92)';
  ctx.beginPath();
  ctx.roundRect(x, y - height, width, height, 3);
  ctx.fill();
  ctx.fillStyle = '#24190a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + 4, y - height / 2);
  ctx.restore();
}

/**
 * Renderer for one canvas element.
 *
 * The caller sets {@link Viewer#scene} and {@link Viewer#view} and then calls
 * {@link Viewer#draw}; the renderer never mutates the document.
 */
export class Viewer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} [options]
   * @param {(name: string) => string} [options.t] translation function
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    /** @type {(name: string, vars?: object) => string} */
    this.t = options.t ?? ((name) => name);
    /** @type {object|null} */
    this.scene = null;
    this.colors = {
      background: '#0b0f16',
      grid: 'rgba(255,255,255,0.06)',
      edge: EDGE_EXC,
      edgeInhibitory: EDGE_INH,
      text: LABEL_COLOR,
      muted: TEXT_MUTED,
      flow: '#ffffff',
    };
  }

  /**
   * Compute the world -> screen transform for a canvas size.
   *
   * @param {{width: number, height: number}} size CSS pixel size of the canvas
   * @returns {{zoom: number, panX: number, panY: number}}
   */
  transform(size) {
    const view = this.view ?? { zoom: 1, panX: 0, panY: 0 };
    return {
      zoom: view.zoom,
      panX: view.panX + size.width / 2,
      panY: view.panY + size.height / 2,
    };
  }

  /** Convert a screen point to world coordinates. */
  toWorld(point, size) {
    const { zoom, panX, panY } = this.transform(size);
    return { x: (point.x - panX) / zoom, y: (point.y - panY) / zoom };
  }

  /**
   * Canvas font for text that is drawn inside the world transform.
   *
   * Text is drawn after ``ctx.scale(zoom)``, so a font size in world units becomes
   * ``size * zoom`` pixels on screen: at a fit zoom of 0.4 a 9px label renders as
   * 3.6px and is unreadable, while at 2.4 it is 22px and shouts.  Dividing the
   * *requested world size* by the zoom instead pins the on-screen size to ``size``
   * pixels, with a floor so labels stay legible when zoomed out - which is the
   * whole point of a viewer.
   *
   * (An earlier version divided the *floored* size, which inverted the effect:
   * zooming in made text smaller.  It looked plausible and was wrong, which is why
   * the zoom/font relation is asserted in ``web/tests/run_viewer_smoke.mjs``.)
   */
  font(weight, size, family) {
    const { zoom } = this.transform({ width: 0, height: 0 });
    const pixels = Math.max(MIN_TEXT_PX, size) / Math.max(0.05, zoom);
    return `${weight} ${pixels.toFixed(2)}px ${family}`;
  }

  /** Shorthand for the monospace family used by numeric labels. */
  monoFont(weight, size) {
    return this.font(weight, size, '"JetBrains Mono", ui-monospace, monospace');
  }

  /** Shorthand for the UI family used by names. */
  sansFont(weight, size) {
    return this.font(weight, size, '"Inter", system-ui, sans-serif');
  }

  /** Convert a world point to screen coordinates. */
  toScreen(point, size) {
    const { zoom, panX, panY } = this.transform(size);
    return { x: point.x * zoom + panX, y: point.y * zoom + panY };
  }

  /** Draw one frame. */
  draw() {
    const { ctx, canvas } = this;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = this.colors.background;
    ctx.fillRect(0, 0, width, height);

    const size = { width, height };
    this._drawGrid(size);
    if (!this.scene) return;
    const { zoom, panX, panY } = this.transform(size);
    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(zoom, zoom);

    this._drawColumnLabels();
    this._drawEdges();
    this._drawNodes();
    if (this.scene.pendingSource) this._drawPendingEdge();

    ctx.restore();
  }

  _drawGrid(size) {
    const { ctx } = this;
    const { zoom, panX, panY } = this.transform(size);
    const step = 30 * zoom;
    if (step < 6) return;
    const startX = ((panX % step) + step) % step;
    const startY = ((panY % step) + step) % step;
    ctx.fillStyle = this.colors.grid;
    for (let x = startX; x < size.width; x += step) {
      for (let y = startY; y < size.height; y += step) {
        ctx.fillRect(x - 0.8, y - 0.8, 1.6, 1.6); // tens of thousands per frame when zoomed out
      }
    }
  }

  _drawColumnLabels() {
    const { ctx, scene } = this;
    ctx.save();
    ctx.font = this.sansFont('600', 13);
    ctx.fillStyle = this.colors.muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    for (const column of scene.columns) {
      /* Just above the topmost node of the column, never above the drawing. */
      const top = Math.max(NODE_RADIUS + 14, column.top - NODE_RADIUS - 10);
      ctx.fillText(`L${column.depth}`, column.x - NODE_RADIUS, top);
    }
    ctx.restore();
  }

  /** Path of one edge between two node positions, bowed by depth distance. */
  _edgePath(edge, from, to) {
    const { ctx } = this;
    const dy = to.y - from.y;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    if (Math.abs(dy) < 10) {
      const lift = Math.min(60, Math.abs(to.x - from.x) * 0.35);
      ctx.quadraticCurveTo((from.x + to.x) / 2, from.y - lift, to.x, to.y);
    } else {
      const midX = (from.x + to.x) / 2;
      ctx.bezierCurveTo(midX, from.y, midX, to.y, to.x, to.y);
    }
  }

  _drawEdges() {
    const { ctx, scene } = this;
    const { positions, dim } = scene;
    /* Reset per frame, so the tag lands on the first edge label of *this* drawing
     * rather than counting up across frames and stopping after the first. */
    this._taggedEdgeLabels = 0;
    for (const edge of scene.doc.edges) {
      const from = positions.get(String(edge.source));
      const to = positions.get(String(edge.target));
      if (!from || !to) continue;
      const faded = dim && !scene.highlightEdges.has(String(edge.id));
      const focused = scene.focusedEdgeId !== null && String(scene.focusedEdgeId) === String(edge.id);
      const sourceFocused = scene.focusedNodeId !== null
        && String(scene.focusedNodeId) === String(edge.source);
      const targetFocused = scene.focusedNodeId !== null
        && String(scene.focusedNodeId) === String(edge.target);
      const selected = scene.selectedEdges.has(String(edge.id));

      const base = edge.sign < 0 ? this.colors.edgeInhibitory : this.colors.edge;
      let stroke = base;
      let alpha = 1;
      let width = 1.6 + Math.min(2.4, edge.weight * 1.8);
      if (!edge.learnable) {
        /* Hand-wired: a little thinner and quieter, so the acquired part of the
         * circuit stands out - but still clearly drawn, because on a hand-wired
         * reference circuit (the V1 artifacts) *everything* is hand-wired, and a
         * picture of nearly invisible lines is a picture of nothing. */
        width *= 0.85;
        alpha *= 0.72;
      }
      if (edge.frozen) alpha *= 0.8;
      if (faded) alpha *= 0.14;
      else if (scene.focusedNodeId !== null) {
        if (sourceFocused) { stroke = SELECT_COLOR; alpha = Math.max(alpha, 0.95); }
        else if (targetFocused) { stroke = UPSTREAM_COLOR; alpha = Math.max(alpha, 0.75); }
        else alpha *= 0.3;
      }
      if (focused || selected) { stroke = SELECT_COLOR; alpha = 1; width += 0.8; }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      if (edge.sign < 0) ctx.setLineDash(edge.frozen ? [2, 2] : [5, 3]);
      else if (edge.frozen) ctx.setLineDash([1, 3]);
      else ctx.setLineDash([]);
      this._edgePath(edge, from, to);
      ctx.stroke();
      if (scene.showFlow && !faded) {
        const intensity = scene.flows.get(String(edge.id)) ?? 0;
        if (intensity > 0) {
          ctx.globalAlpha = Math.min(1, 0.35 + intensity * 0.65);
          ctx.strokeStyle = this.colors.flow;
          ctx.lineWidth = width + 1.2;
          ctx.setLineDash([]);
          ctx.shadowColor = this.colors.flow;
          ctx.shadowBlur = 8;
          this._edgePath(edge, from, to);
          ctx.stroke();
        }
      }
      ctx.restore();

      if (scene.showEdgeLabels && !faded && scene.zoom > 0.55) {
        this._drawEdgeLabel(edge, from, to);
      }
    }
  }

  _drawEdgeLabel(edge, from, to) {
    const { ctx } = this;
    const midX = (from.x + to.x) / 2;
    const midY = (from.y + to.y) / 2;
    const text = `${edge.sign < 0 ? '−' : ''}${edge.weight.toFixed(2)}/${edge.delay}`;
    ctx.save();
    ctx.font = this.monoFont('500', 10);
    const width = ctx.measureText(text).width + 8;
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = 'rgba(11, 15, 22, 0.86)';
    ctx.beginPath();
    ctx.roundRect(midX - width / 2, midY - 8, width, 16, 4);
    ctx.fill();
    ctx.fillStyle = edge.sign < 0 ? EDGE_INH : EDGE_EXC;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, midX, midY + 0.5);
    ctx.globalAlpha = 1;
    if (this.scene.showTags) {
      /* Only the first one is labelled: every edge pill is the same element, and a
       * tag per edge would bury the graph in labels rather than identify it. */
      this._taggedEdgeLabels = (this._taggedEdgeLabels ?? 0) + 1;
      if (this._taggedEdgeLabels === 1) {
        drawTag(ctx, 'edge-weight-pill', midX + width / 2 + 2, midY + 8, {
          font: this.monoFont('500', 9),
          scale: 1,
        });
      }
    }
    ctx.restore();
  }

  _drawNodes() {
    const { ctx, scene } = this;
    for (const node of scene.doc.nodes) {
      const position = scene.positions.get(String(node.id));
      if (!position) continue;
      const faded = scene.dim && !scene.highlightNodes.has(String(node.id));
      const selected = scene.selectedNodes.has(String(node.id));
      const focused = scene.focusedNodeId !== null && String(scene.focusedNodeId) === String(node.id);
      const spiking = scene.spikes.has(String(node.id));
      const level = scene.potentials.get(String(node.id)) ?? 0;
      const base = nodeColor(node);
      const dark = nodeDarkColor(node);
      const radius = NODE_RADIUS;

      ctx.save();
      ctx.globalAlpha = faded ? 0.18 : 1;

      if (spiking) {
        /* Expanding ring, the V1 "glow" cue, kept because it reads at a glance. */
        ctx.beginPath();
        ctx.arc(position.x, position.y, radius + 10, 0, Math.PI * 2);
        ctx.strokeStyle = node.role === 'output' ? '#e0e0ff' : '#fde68a';
        ctx.lineWidth = 2.5;
        ctx.globalAlpha = faded ? 0.1 : 0.75;
        ctx.stroke();
        ctx.globalAlpha = faded ? 0.18 : 1;
      }

      ctx.beginPath();
      ctx.arc(position.x, position.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = spiking ? (node.role === 'output' ? SPIKE_FILL_OUTPUT : SPIKE_FILL) : dark;
      ctx.fill();

      /* Membrane potential as a fill level: the quantity that decides the spike. */
      if (!spiking && scene.showPotential && level !== 0) {
        const threshold = Math.max(1e-6, Math.abs(node.threshold));
        const fraction = Math.max(-1, Math.min(1, level / threshold));
        ctx.save();
        ctx.beginPath();
        ctx.arc(position.x, position.y, radius - 1.5, 0, Math.PI * 2);
        ctx.clip();
        const fillHeight = (radius - 1.5) * Math.abs(fraction);
        ctx.fillStyle = fraction > 0 ? 'rgba(56, 189, 248, 0.55)' : 'rgba(248, 113, 113, 0.45)';
        if (fraction > 0) {
          ctx.fillRect(position.x - radius, position.y + (radius - 1.5) - fillHeight, radius * 2, fillHeight);
        } else {
          ctx.fillRect(position.x - radius, position.y - (radius - 1.5), radius * 2, fillHeight);
        }
        ctx.restore();
      }

      ctx.lineWidth = 2;
      ctx.strokeStyle = spiking ? (node.role === 'output' ? '#ffffff' : '#fde68a') : base;
      if (node.frozen) {
        ctx.setLineDash([2, 2]);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      if (selected || focused) {
        ctx.beginPath();
        ctx.arc(position.x, position.y, radius + 6, 0, Math.PI * 2);
        ctx.strokeStyle = focused ? FOCUS_COLOR : SELECT_COLOR;
        ctx.lineWidth = focused ? 2 : 1.6;
        ctx.setLineDash(focused ? [4, 3] : []);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      this._drawNodeText(node, position, radius, spiking);
      ctx.restore();
    }
  }

  _drawNodeText(node, position, radius, spiking) {
    const { ctx } = this;
    /* A firing node has a pale fill, so its text has to turn dark. */
    const ink = spiking ? '11,15,22' : '255,255,255';
    ctx.textAlign = 'center';
    ctx.font = this.monoFont('600', 10);
    ctx.fillStyle = `rgba(${ink},0.88)`;
    ctx.textBaseline = 'middle';
    ctx.fillText(nodeBadge(node), position.x, position.y - 9);

    ctx.font = this.sansFont('400', 9);
    ctx.fillStyle = `rgba(${ink},0.95)`;
    ctx.fillText(truncated(node.label, 12), position.x, position.y + 3);

    ctx.font = this.monoFont('400', 8);
    ctx.fillStyle = `rgba(${ink},${spiking ? 0.65 : 0.4})`;
    ctx.fillText(`θ=${node.threshold}`, position.x, position.y + 15);

    if (spiking && node.role === 'output') {
      ctx.font = this.sansFont('700', 9);
      const text = 'FIRED!';
      const width = ctx.measureText(text).width + 10;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.beginPath();
      ctx.roundRect(position.x - width / 2, position.y - radius - 18, width, 13, 6);
      ctx.fill();
      ctx.fillStyle = '#0b0f16';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, position.x, position.y - radius - 11);
      if (this.scene.showTags) {
        drawTag(ctx, 'fired-badge', position.x + width / 2 + 2, position.y - radius - 5, {
          font: this.monoFont('500', 9),
          scale: 1,
        });
      }
    }

    if (this.scene.pendingSource && String(this.scene.pendingSource) === String(node.id)) {
      ctx.font = this.sansFont('700', 9);
      const text = this.t('canvas.pendingSource');
      const width = ctx.measureText(text).width + 10;
      ctx.fillStyle = FOCUS_COLOR;
      ctx.beginPath();
      ctx.roundRect(position.x - width / 2, position.y - radius - 18, width, 13, 6);
      ctx.fill();
      ctx.fillStyle = '#0b0f16';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, position.x, position.y - radius - 11);
      if (this.scene.showTags) {
        drawTag(ctx, 'pending-wire', position.x + width / 2 + 2, position.y - radius - 5, {
          font: this.monoFont('500', 9),
          scale: 1,
        });
      }
    }
  }

  _drawPendingEdge() {
    const { ctx, scene } = this;
    const from = scene.positions.get(String(scene.pendingSource));
    if (!from || !scene.pointer) return;
    ctx.save();
    ctx.strokeStyle = FOCUS_COLOR;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(scene.pointer.x, scene.pointer.y);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Hit-test the node under a screen point.
   *
   * @param {{x: number, y: number}} point screen coordinates
   * @param {{width: number, height: number}} size
   * @returns {import('./model.js').ViewerNode|null}
   */
  hitNode(point, size) {
    if (!this.scene) return null;
    const world = this.toWorld(point, size);
    let best = null;
    let bestDistance = Infinity;
    for (const node of this.scene.doc.nodes) {
      const position = this.scene.positions.get(String(node.id));
      if (!position) continue;
      const distance = Math.hypot(position.x - world.x, position.y - world.y);
      if (distance <= NODE_RADIUS + 4 && distance < bestDistance) {
        best = node;
        bestDistance = distance;
      }
    }
    return best;
  }

  /**
   * Hit-test the edge nearest a screen point, within ``tolerance`` screen pixels.
   *
   * Sampling the Bezier rather than testing a bounding box is what makes a dense
   * graph clickable; the candidate list lets the caller offer a picker when
   * several edges are within reach.
   *
   * @param {{x: number, y: number}} point screen coordinates
   * @param {{width: number, height: number}} size
   * @param {number} [tolerance] screen pixels
   * @returns {Array<{edge: import('./model.js').ViewerEdge, distance: number}>}
   */
  hitEdges(point, size, tolerance = 10) {
    if (!this.scene) return [];
    const world = this.toWorld(point, size);
    const { zoom } = this.transform(size);
    const limit = tolerance / Math.max(1e-6, zoom);
    const hits = [];
    for (const edge of this.scene.doc.edges) {
      const from = this.scene.positions.get(String(edge.source));
      const to = this.scene.positions.get(String(edge.target));
      if (!from || !to) continue;
      const distance = this._distanceToEdge(edge, from, to, world);
      if (distance <= limit) hits.push({ edge, distance });
    }
    return hits.sort((a, b) => a.distance - b.distance);
  }

  _distanceToEdge(edge, from, to, point) {
    let best = Infinity;
    const steps = 24;
    let previous = from;
    for (let index = 1; index <= steps; index += 1) {
      const t = index / steps;
      const current = this._pointOnEdge(from, to, t);
      best = Math.min(best, this._distanceToSegment(point, previous, current));
      previous = current;
    }
    return best;
  }

  _pointOnEdge(from, to, t) {
    const dy = to.y - from.y;
    if (Math.abs(dy) < 10) {
      const lift = Math.min(60, Math.abs(to.x - from.x) * 0.35);
      const control = { x: (from.x + to.x) / 2, y: from.y - lift };
      const x = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * control.x + t ** 2 * to.x;
      const y = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * control.y + t ** 2 * to.y;
      return { x, y };
    }
    const midX = (from.x + to.x) / 2;
    const c1 = { x: midX, y: from.y };
    const c2 = { x: midX, y: to.y };
    const x = (1 - t) ** 3 * from.x + 3 * (1 - t) ** 2 * t * c1.x + 3 * (1 - t) * t ** 2 * c2.x + t ** 3 * to.x;
    const y = (1 - t) ** 3 * from.y + 3 * (1 - t) ** 2 * t * c1.y + 3 * (1 - t) * t ** 2 * c2.y + t ** 3 * to.y;
    return { x, y };
  }

  _distanceToSegment(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
    let t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
  }

  /**
   * Fit a drawing into ``size``, centred on the drawing itself.
   *
   * @param {{width: number, height: number}} size CSS pixel size of the canvas
   * @param {{minX: number, minY: number, width: number, height: number}} bounds
   *   drawn extent of the network, in world units
   * @param {number} [margin] screen pixels of breathing room
   * @returns {{zoom: number, panX: number, panY: number}}
   */
  fit(size, bounds, margin = 24) {
    const zoomX = (size.width - margin * 2) / Math.max(1, bounds.width);
    const zoomY = (size.height - margin * 2) / Math.max(1, bounds.height);
    const zoom = Math.max(0.15, Math.min(3, Math.min(zoomX, zoomY)));
    /* Centre on the middle of the *drawing*, not of the world origin.  A network
     * does not start at (0, 0) once a user has dragged a neuron, and the first
     * version silently assumed it did, which pinned the graph into a corner. */
    const minX = Number.isFinite(bounds.minX) ? bounds.minX : 0;
    const minY = Number.isFinite(bounds.minY) ? bounds.minY : 0;
    const centreX = minX + bounds.width / 2;
    const centreY = minY + bounds.height / 2;
    this.view = { zoom, panX: -centreX * zoom, panY: -centreY * zoom };
    return this.view;
  }

  /** Translate so a world point is centred in ``size``. */
  centreOn(point, size) {
    const zoom = this.view?.zoom ?? 1;
    this.view = { zoom, panX: -point.x * zoom, panY: -point.y * zoom };
    return this.view;
  }
}
