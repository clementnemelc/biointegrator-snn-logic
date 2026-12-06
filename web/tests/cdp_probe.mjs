/**
 * Ask a running Chrome (started with --remote-debugging-port) what the viewer is
 * doing: panel geometry, canvas size, whether anything was drawn, and any boot
 * error.  A blank canvas gives no information by itself; this does.
 *
 * Usage: CDP_PORT=9224 node web/tests/cdp_probe.mjs <url-substring> [--shot out.png]
 */

import { writeFileSync } from 'node:fs';
import process from 'node:process';

const DEBUG_PORT = process.env.CDP_PORT ?? '9222';
const target = process.argv[2] ?? 'index.html';
const shotIndex = process.argv.indexOf('--shot');
const shotPath = shotIndex >= 0 ? process.argv[shotIndex + 1] : null;

/** Send CDP commands over one page's websocket. */
function connect(webSocketDebuggerUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    let nextId = 1;
    const pending = new Map();
    socket.addEventListener('open', () => resolve({
      send(method, params = {}) {
        const id = nextId++;
        socket.send(JSON.stringify({ id, method, params }));
        return new Promise((res, rej) => pending.set(id, { res, rej }));
      },
      close() {
        socket.close();
      },
    }));
    socket.addEventListener('error', reject);
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { res, rej } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) rej(new Error(JSON.stringify(message.error)));
        else res(message.result);
      }
    });
  });
}

const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
const page = list.find((entry) => entry.type === 'page' && entry.url.includes(target))
  ?? list.find((entry) => entry.type === 'page');
if (!page) {
  process.stderr.write(`no page target matching ${target}\n`);
  process.exit(2);
}
process.stdout.write(`probing ${page.url}\n`);

const client = await connect(page.webSocketDebuggerUrl);
await client.send('Runtime.enable');

const probe = `(() => {
  const box = (node) => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      w: Math.round(r.width), h: Math.round(r.height),
      display: style.display, grid: style.gridTemplateColumns,
      hidden: node.hidden === true,
    };
  };
  const app = window.__biointegratorViewer;
  const canvas = app ? app.canvas : document.querySelector('canvas');
  const context = canvas ? canvas.getContext('2d') : null;
  const minimap = document.querySelector('.minimap');
  const minimapBox = minimap ? minimap.getBoundingClientRect() : null;
  let painted = null;
  if (context && canvas.width > 4 && canvas.height > 4) {
    const data = context.getImageData(0, 0, Math.min(600, canvas.width), Math.min(300, canvas.height)).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 40 || data[i + 1] > 40 || data[i + 2] > 50) count += 1;
    }
    painted = count;
  }
  return {
    boot: app ? 'ok' : String(window.__biointegratorBootError || 'no app, no error'),
    viewport: [window.innerWidth, window.innerHeight],
    overlays: {
      hintBubble: Boolean(document.querySelector('.overlay-hint')),
      hintToggle: Boolean(document.querySelector('.overlay-toggle')),
      statusRowHidden: document.querySelector('.overlay-row') ? document.querySelector('.overlay-row').hidden : null,
      pills: [...document.querySelectorAll('.pill')].map((node) => node.textContent),
      cards: document.querySelectorAll('.overlay-card').length,
      minimap: minimapBox
        ? {
          rect: [Math.round(minimapBox.left), Math.round(minimapBox.top), Math.round(minimapBox.width), Math.round(minimapBox.height)],
          display: getComputedStyle(minimap).display,
          visibility: getComputedStyle(minimap).visibility,
          cssWidth: getComputedStyle(minimap).width,
          cssHeight: getComputedStyle(minimap).height,
          cssPosition: getComputedStyle(minimap).position,
          cssRight: getComputedStyle(minimap).right,
          cssBottom: getComputedStyle(minimap).bottom,
          tagName: minimap.tagName,
          outer: minimap.outerHTML.slice(0, 90),
        }
        : null,
      showTags: app ? app.showTags : null,
      tagsOnClass: document.querySelector('.stage') ? document.querySelector('.stage').classList.contains('tags-on') : null,
    },
    html: box(document.documentElement),
    appDiv: box(document.querySelector('.app')),
    body: box(document.querySelector('.body')),
    left: box(document.querySelector('.sidebar.left')),
    right: box(document.querySelector('.sidebar.right')),
    stage: box(document.querySelector('.stage')),
    canvasCss: box(canvas),
    canvasAttr: canvas ? [canvas.width, canvas.height] : null,
    paintedPixels: painted,
    doc: app ? [app.doc.name, app.doc.nodes.length] : null,
    zoom: app ? Number(app.view.zoom.toFixed(3)) : null,
  };
})()`;

const evaluated = await client.send('Runtime.evaluate', {
  expression: probe,
  returnByValue: true,
});
process.stdout.write(`${JSON.stringify(evaluated.result.value, null, 2)}\n`);

if (shotPath) {
  const shot = await client.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  process.stdout.write(`wrote ${shotPath}\n`);
}
client.close();
