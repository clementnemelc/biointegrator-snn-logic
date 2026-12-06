/** Pointer and keyboard input, selection, and wiring synapses. Installed onto ``App``; see app.js. */

import { ViewerEdge } from './model.js';
import { readFile } from './ui.js';

export class Interaction {
  _bindCanvas() {
    const canvas = this.canvas;
    let dragging = null;
    let panning = null;

    canvas.addEventListener('contextmenu', (event) => event.preventDefault());

    canvas.addEventListener('pointerdown', (event) => {
      canvas.setPointerCapture(event.pointerId);
      const size = this.canvasSize();
      const point = { x: event.offsetX, y: event.offsetY };
      if (event.button === 1 || event.button === 2) {
        panning = { x: event.clientX, y: event.clientY, panX: this.view.panX, panY: this.view.panY };
        this.stage.classList.add('panning');
        return;
      }
      const node = this.renderer.hitNode(point, size);
      if (node) {
        if (this.pendingSource !== null) {
          this.completeEdge(node);
          return;
        }
        if (this.linking) {
          this.pendingSource = String(node.id);
          this.toast(this.t('toast.sourceSet', { label: node.label }));
          this.requestDraw();
          return;
        }
        if (this.mode === 'edit' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          dragging = {
            node,
            start: this.renderer.toWorld(point, size),
            origin: { x: node.x, y: node.y },
            moved: false,
            before: this._snapshot(),
          };
        }
        this.selectNode(node, event.shiftKey || event.ctrlKey || event.metaKey);
        return;
      }
      const hits = this.renderer.hitEdges(point, size, 10);
      if (hits.length) {
        this.selectEdge(hits[0].edge, event.shiftKey || event.ctrlKey || event.metaKey);
        return;
      }
      this.selection.nodes.clear();
      this.selection.edges.clear();
      this.setTab('properties');
      this.requestDraw();
    });

    canvas.addEventListener('pointermove', (event) => {
      if (panning) {
        this.view.panX = panning.panX + (event.clientX - panning.x);
        this.view.panY = panning.panY + (event.clientY - panning.y);
        this.requestDraw();
        return;
      }
      const size = this.canvasSize();
      const point = { x: event.offsetX, y: event.offsetY };
      this.pointerWorld = this.renderer.toWorld(point, size);
      if (dragging) {
        const world = this.renderer.toWorld(point, size);
        const dx = world.x - dragging.start.x;
        const dy = world.y - dragging.start.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragging.moved = true;
        dragging.node.x = dragging.origin.x + dx;
        dragging.node.y = dragging.origin.y + dy;
        dragging.node.pinned = true;
        this.requestDraw();
        return;
      }
      if (this.pendingSource !== null) this.requestDraw();
    });

    canvas.addEventListener('pointerup', (event) => {
      if (panning) {
        panning = null;
        this.stage.classList.remove('panning');
      }
      if (dragging) {
        /* A drag is one undo step: the snapshot taken before the move is pushed
         * now, not on every pointermove, so undo returns the node to where it
         * started rather than nudging it back pixel by pixel. */
        if (dragging.moved) {
          this._pushUndo(dragging.before);
          this.autosave();
          this._buildHeader(); // the Undo button has just become available
        }
        dragging = null;
      }
    });

    canvas.addEventListener('dblclick', (event) => {
      const size = this.canvasSize();
      const node = this.renderer.hitNode({ x: event.offsetX, y: event.offsetY }, size);
      if (!node) return;
      this.focusedNodeId = this.focusedNodeId === String(node.id) ? null : String(node.id);
      this.requestDraw();
    });

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button === 2) {
        const size = this.canvasSize();
        const node = this.renderer.hitNode({ x: event.offsetX, y: event.offsetY }, size);
        if (node && this.mode === 'edit') {
          this.pendingSource = String(node.id);
          this.stage.classList.add('linking');
          this.toast(this.t('toast.sourceSet', { label: node.label }));
          this.requestDraw();
        }
      }
    });

    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      const size = this.canvasSize();
      const factor = event.deltaY > 0 ? 0.9 : 1.1;
      const zoom = Math.max(0.15, Math.min(3, this.view.zoom * factor));
      const before = this.renderer.toWorld({ x: event.offsetX, y: event.offsetY }, size);
      this.view.zoom = zoom;
      const after = this.renderer.toWorld({ x: event.offsetX, y: event.offsetY }, size);
      this.view.panX += (after.x - before.x) * zoom;
      this.view.panY += (after.y - before.y) * zoom;
      this.requestDraw();
    }, { passive: false });

    this.minimap.addEventListener('pointerdown', (event) => {
      const rect = this.minimap.getBoundingClientRect();
      const bounds = this._bounds();
      /* The minimap is drawn from the same bounds, so the click maps by offset,
       * not by assuming the drawing starts at the world origin. */
      const x = bounds.minX + ((event.clientX - rect.left) / rect.width) * bounds.width;
      const y = bounds.minY + ((event.clientY - rect.top) / rect.height) * bounds.height;
      this.view = this.renderer.centreOn({ x, y }, this.canvasSize());
      this.requestDraw();
    });

    this.fileInput.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      await this.importText(await readFile(file), file.name);
    });

    window.addEventListener('resize', () => this.requestDraw());
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (event) => {
      const tag = (event.target?.tagName ?? '').toLowerCase();
      /* Checked first: Ctrl+Z inside a field is the browser's text undo, not ours. */
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        this.redo();
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        this.confirmDeleteSelection();
      }
      if (event.key === 'Escape') {
        this.pendingSource = null;
        this.linking = false;
        this.stage.classList.remove('linking');
        this.closeOverlay();
        this.requestDraw();
      }
      if (event.key === ' ') {
        event.preventDefault();
        if (this.sim.playing) this.stopPlayback();
        else this.play();
      }
    });
  }

  selectNode(node, additive) {
    const id = String(node.id);
    if (additive) {
      if (this.selection.nodes.has(id)) this.selection.nodes.delete(id);
      else this.selection.nodes.add(id);
    } else {
      this.selection.nodes.clear();
      this.selection.nodes.add(id);
      this.selection.edges.clear();
    }
    this.setTab('properties');
    this.render();
  }

  selectEdge(edge, additive) {
    const id = String(edge.id);
    if (additive) {
      if (this.selection.edges.has(id)) this.selection.edges.delete(id);
      else this.selection.edges.add(id);
    } else {
      this.selection.edges.clear();
      this.selection.edges.add(id);
      this.selection.nodes.clear();
    }
    this.setTab('properties');
    this.render();
  }

  startEdge() {
    this.pendingSource = null;
    this.linking = true;
    this.stage.classList.add('linking');
    this.toast(this.t('palette.pendingFirst'));
  }

  completeEdge(target) {
    const sourceId = this.pendingSource;
    this.pendingSource = null;
    this.linking = false;
    this.stage.classList.remove('linking');
    if (sourceId === null) return;
    if (String(sourceId) === String(target.id)) {
      this.toast(this.t('toast.sameNode'), { kind: 'warn' });
      return;
    }
    const exists = this.doc.edges.some((edge) => String(edge.source) === String(sourceId) && String(edge.target) === String(target.id));
    if (exists) {
      this.toast(this.t('toast.edgeExists'), { kind: 'warn' });
      return;
    }
    const source = this._nodeById(sourceId);
    this.edit('add edge', () => {
      this.doc.edges.push(new ViewerEdge({
        id: this.doc.nextNumericEdgeId(),
        source: Number(sourceId),
        target: Number(target.id),
        weight: 1,
        delay: 1,
        sign: source?.excitatory === false ? -1 : 1,
        plastic: true,
        learnable: true,
        origin: 'edited',
      }));
    });
    this.toast(this.t('toast.edgeAdded', { source: source?.label ?? sourceId, target: target.label }));
    if (this._createsCycle(sourceId, target.id)) this.toast(this.t('toast.cycle'), { kind: 'warn', duration: 6000 });
  }

  _createsCycle(source, target) {
    const adjacency = new Map();
    for (const edge of this.doc.edges) {
      const key = String(edge.source);
      if (!adjacency.has(key)) adjacency.set(key, []);
      adjacency.get(key).push(String(edge.target));
    }
    const stack = [String(target)];
    const seen = new Set();
    while (stack.length) {
      const current = stack.pop();
      if (current === String(source)) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const next of adjacency.get(current) ?? []) stack.push(next);
    }
    return false;
  }
}
