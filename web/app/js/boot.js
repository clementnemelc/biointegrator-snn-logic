/**
 * Boot the viewer.
 *
 * This module both defines and starts the viewer when the browser loads it (see
 * the module script in ``app/index.html``), and exports {@link boot} so the
 * offline bundle - which has no ES modules and therefore cannot rely on this
 * being an entry point - can call it explicitly.
 *
 * A load failure must produce a readable message instead of a blank page.  The
 * failure that matters most is opening ``index.html`` straight from disk, where
 * the browser's origin rules block an ES-module ``import`` and nothing at all
 * renders; that is exactly why the offline bundle exists, and why the message
 * names it.
 */

import { boot as start } from './app.js';

/**
 * Start the viewer in ``root``, reporting a load failure in the page.
 *
 * @param {HTMLElement|null} root element to mount into
 * @returns {object|null} the application, or ``null`` when it failed to start
 */
export function boot(root) {
  try {
    const app = start(root);
    return app;
  } catch (error) {
    /* Recorded as well as displayed: a headless check (or a user reading the
     * console) needs the original error object, not only the rendered message. */
    try {
      window.__biointegratorBootError = error;
    } catch {
      /* A read-only global must not turn one failure into two. */
    }
    reportFailure(error);
    return null;
  }
}

/** Show a human-readable explanation of a failed start. */
export function reportFailure(error) {
  const message = String(error && error.message ? error.message : error);
  /* No placeholder to write into (a trimmed or embedded page): make one.  This
   * deliberately does not recurse - the first version called itself after creating
   * the box, so a page without ``#boot-error`` produced an infinite recursion
   * ("Maximum call stack size exceeded") instead of an error message, which is the
   * worst possible outcome for the one function whose job is to explain failures. */
  let box = document.getElementById ? document.getElementById('boot-error') : null;
  if (!box) {
    box = document.createElement('div');
    box.id = 'boot-error';
    if (document.body) document.body.append(box);
  }
  box.hidden = false;
  box.style.cssText = [
    'position:fixed', 'inset:0', 'display:flex', 'align-items:center',
    'justify-content:center', 'padding:32px', 'background:#0b0f16',
    'color:#e2e8f0', 'font-family:system-ui,sans-serif', 'line-height:1.6',
    'white-space:pre-wrap', 'z-index:100',
  ].join(';');
  box.textContent = [
    'The viewer could not start.',
    '',
    message,
    '',
    'If you opened app/index.html directly from disk, the browser blocks its ES',
    'modules. Two ways forward:',
    '',
    '  1. open biointegrator-viewer.html instead - it is the same viewer bundled',
    '     into one file, with the sample models embedded, and needs no server;',
    '  2. serve the directory:  python serve.py --port 8765',
    '     then open http://127.0.0.1:8765/app/index.html',
  ].join('\n');
}
