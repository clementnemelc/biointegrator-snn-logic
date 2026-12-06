/**
 * Depth-column layout for the network canvas.
 *
 * A spiking network in this project is a *layered* structure, so the layout is
 * not a force simulation: depth is the x axis and the order inside a depth is the
 * y axis.  That keeps the picture stable while a user edits weights (a force
 * layout re-arranges the whole graph on every edit, which makes "does this edge
 * go where I think it goes" unanswerable) and it matches the depth-major order
 * the engine actually visits neurons in.
 *
 * Vertical order inside a depth is chosen by a single top-down barycentre pass:
 * a neuron is placed near the mean position of the neurons that feed it.  That is
 * one cheap heuristic instead of a full Sugiyama sweep - enough to remove most
 * crossings in the 7-40 neuron circuits this viewer is used on, and predictable
 * enough that the same file always draws the same way.
 *
 * Nodes with a stored position (a user drag) keep it; {@link relayout} redisposes
 * everything and is what the toolbar's *Re-layout* button calls.
 */

/** Horizontal distance between two depth columns, in world units. */
export const COLUMN_WIDTH = 240;

/** Vertical distance between two nodes of the same depth. */
export const ROW_HEIGHT = 74;

/** Left/right margin of the drawing, in world units. */
export const PADDING_X = 120;

/** Top margin of the drawing, in world units. */
export const PADDING_Y = 70;

/**
 * Order the nodes of one depth by the mean vertical position of their
 * predecessors, falling back to a node's current order when it has none.
 *
 * @param {import('./model.js').ViewerNode[]} nodes nodes of a single depth
 * @param {Map<string, number>} placedY vertical position already assigned
 * @param {import('./model.js').NetworkDoc} doc
 * @returns {import('./model.js').ViewerNode[]} a new ordered array
 */
function orderByPredecessors(nodes, placedY, doc) {
  const key = (node) => String(node.id);
  const score = new Map();
  nodes.forEach((node, position) => {
    const incoming = doc.incoming(node.id);
    const known = incoming
      .map((edge) => placedY.get(String(edge.source)))
      .filter((value) => value !== undefined);
    const current = placedY.get(key(node)) ?? position * ROW_HEIGHT;
    score.set(
      key(node),
      known.length ? known.reduce((a, b) => a + b, 0) / known.length : current,
    );
  });
  return [...nodes].sort((a, b) => {
    const delta = score.get(key(a)) - score.get(key(b));
    if (delta !== 0) return delta;
    return a.index - b.index || String(a.id).localeCompare(String(b.id));
  });
}

/**
 * Assign a position to every node of ``doc``.
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @param {object} [options]
 * @param {Object<string, {x: number, y: number}>} [options.pinned] positions to keep (user drags)
 * @param {boolean} [options.honourPinned] keep pinned positions (default ``true``)
 * @returns {{width: number, height: number}} the extent of the drawing
 */
export function layoutNetwork(doc, options = {}) {
  const pinned = options.pinned ?? {};
  const honourPinned = options.honourPinned !== false;
  const depths = doc.depths();
  const placedY = new Map();
  const byId = new Map(doc.nodes.map((node) => [String(node.id), node]));
  let maxRows = 1;

  depths.forEach((depth, column) => {
    const nodes = doc.nodesAtDepth(depth);
    maxRows = Math.max(maxRows, nodes.length);
    const ordered = orderByPredecessors(nodes, placedY, doc);
    const height = (ordered.length - 1) * ROW_HEIGHT;
    ordered.forEach((node, row) => {
      const id = String(node.id);
      const pin = honourPinned ? pinned[id] : null;
      if (pin && Number.isFinite(pin.x) && Number.isFinite(pin.y)) {
        node.x = pin.x;
        node.y = pin.y;
      } else {
        node.x = PADDING_X + column * COLUMN_WIDTH;
        /* Centre each column on the tallest one so the graph reads as one block
         * rather than hanging from the top edge. */
        node.y = PADDING_Y + row * ROW_HEIGHT + (maxRows - ordered.length) * ROW_HEIGHT / 2;
      }
      placedY.set(id, node.y);
    });
  });

  /* Grow the pinned columns' extent so the reported size covers them too. */
  let maxX = 0;
  let maxY = 0;
  for (const node of doc.nodes) {
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  for (const node of doc.nodes) {
    if (!byId.has(String(node.id))) continue;
  }
  return { width: maxX + PADDING_X, height: maxY + PADDING_Y };
}

/**
 * Order one depth's nodes to minimise crossings, in place.
 *
 * @param {import('./model.js').NetworkDoc} doc
 */
export function relayout(doc) {
  for (const node of doc.nodes) {
    delete node.pinnedX;
    delete node.pinnedY;
  }
  return layoutNetwork(doc, { honourPinned: false });
}

/**
 * Read the pinned positions of a document (nodes a user has dragged).
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @returns {Object<string, {x: number, y: number}>}
 */
export function pinnedPositions(doc) {
  const pinned = {};
  for (const node of doc.nodes) {
    if (node.pinned) pinned[String(node.id)] = { x: node.x, y: node.y };
  }
  return pinned;
}

/**
 * Position a new node inside its depth without disturbing the rest.
 *
 * The new node is appended after its siblings, which is exactly what the engine
 * would do (creation order defines the intra-depth order).
 *
 * @param {import('./model.js').NetworkDoc} doc
 * @param {import('./model.js').ViewerNode} node
 */
export function placeNewNode(doc, node) {
  const siblings = doc.nodesAtDepth(node.depth).filter((other) => other !== node);
  node.index = siblings.length;
  if (siblings.length) {
    const last = siblings[siblings.length - 1];
    node.x = last.x;
    node.y = last.y + ROW_HEIGHT;
  } else {
    const depths = doc.depths();
    const column = depths.indexOf(node.depth);
    node.x = PADDING_X + Math.max(0, column) * COLUMN_WIDTH;
    node.y = PADDING_Y;
  }
  node.pinned = true;
}
