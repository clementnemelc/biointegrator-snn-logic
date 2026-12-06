/**
 * Tiny DOM helpers.
 *
 * The viewer is deliberately dependency-free: no framework, no build step, no
 * CDN.  A rendered page has to keep working from a local checkout years later
 * (the point of shipping a *viewer* next to a research codebase), and a bundler
 * toolchain is the first thing to rot.
 */

/** Local-storage keys (namespaced so they cannot collide with the old editor). */
export const STORAGE = {
  autosave: 'biointegrator_v2_autosave',
  language: 'biointegrator_v2_language',
  theme: 'biointegrator_v2_theme',
  suppressDelete: 'biointegrator_v2_suppress_delete',
  budget: 'biointegrator_v2_budget',
  layout: 'biointegrator_v2_layout',
  hints: 'biointegrator_v2_hints',
  tags: 'biointegrator_v2_tags',
};

/**
 * Create an element.
 *
 * @param {string} tag tag name, optionally with ``.class`` and ``#id`` suffixes
 *   (``div.row.grow``, ``span#tick``)
 * @param {object} [props] attributes; ``text``, ``dataset``, ``style``
 *   and ``on*`` keys are handled specially, everything else becomes an attribute
 * @param {Array<Node|string|null|false|undefined>} [children]
 * @returns {HTMLElement}
 */
export function el(tag, props = {}, children = []) {
  const [name, ...rest] = String(tag).split(/(?=[.#])/);
  const node = document.createElement(name || 'div');
  for (const token of rest) {
    if (token.startsWith('.')) node.classList.add(token.slice(1));
    else if (token.startsWith('#')) node.id = token.slice(1);
  }
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style') Object.assign(node.style, value);
    else if (key === 'value') node.value = value;
    else if (key === 'checked') node.checked = Boolean(value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Remove every child of ``node``. */
export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/** Replace the children of ``node`` with ``children``. */
export function replace(node, children) {
  clear(node);
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Format a number for display, with a fixed number of significant decimals. */
export function fmt(value, digits = 3) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  if (typeof value !== 'number') return String(value);
  if (Number.isInteger(value) && Math.abs(value) < 1e6) return String(value);
  if (Math.abs(value) >= 1e5 || (Math.abs(value) < 1e-4 && value !== 0)) return value.toExponential(2);
  return value.toFixed(digits).replace(/\.?0+$/, '') || '0';
}

/** Format a fraction as a percentage. */
export function pct(value, digits = 1) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

/**
 * Parse a user-typed number, returning ``null`` when it is not one.
 *
 * The old editor only checked ``isNaN``, which let negative thresholds and
 * delays through and produced neurons that could never fire.  The caller decides
 * the range; this function only decides "is this a number".
 */
export function parseNumber(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null;
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Copy text to the clipboard, resolving to whether it worked. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Save ``text`` as ``filename``, in a way that also works from ``file://``.
 *
 * The obvious implementation - ``URL.createObjectURL(blob)`` plus a download
 * anchor - is what this used to do, and it fails in exactly the case this viewer
 * most needs to support: a page opened from disk.  A ``blob:`` URL inherits the
 * page's origin, and under ``file://`` that origin is *opaque*, so the browser
 * refuses the navigation with "Unsafe attempt to load URL ... 'file:' URLs are
 * treated as unique security origins" - an error the user sees and cannot act on.
 *
 * So two other routes are tried first:
 *
 * 1. the File System Access API (``showSaveFilePicker``), which is a real save
 *    dialog and works from ``file://``;
 * 2. a ``data:`` URL, which has no origin at all and therefore no such problem
 *    (fine up to a couple of megabytes, which is far more than a model file).
 *
 * Returns a short human-readable note when the download was *not* performed, so
 * the caller can tell the user what to do instead of failing silently.
 *
 * @param {string} filename suggested file name
 * @param {string} text file content
 * @param {string} [type] MIME type
 * @returns {Promise<string|null>} ``null`` on success, else an explanation
 */
export async function download(filename, text, type = 'application/json') {
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename });
      const writable = await handle.createWritable();
      await writable.write(new Blob([text], { type: `${type};charset=utf-8` }));
      await writable.close();
      return null;
    } catch (error) {
      /* Aborting the dialog is not a failure worth reporting; anything else falls
       * through to the data-URL route. */
      if (error && error.name === 'AbortError') return 'cancelled';
    }
  }

  const anchor = el('a', { download: filename });
  if (text.length < MAX_DATA_URL_CHARS) {
    anchor.href = `data:${type};charset=utf-8,${encodeURIComponent(text)}`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    return null;
  }

  return (
    `this file is too large to save from a file:// page (${Math.round(text.length / 1024)} KB); `
    + 'start the viewer with "python serve.py" and export again'
  );
}

/** Longest text exported through a ``data:`` URL (browsers cap these per link). */
const MAX_DATA_URL_CHARS = 1_500_000;

/** Read a ``File`` as text. */
export function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('file read failed'));
    reader.readAsText(file);
  });
}
