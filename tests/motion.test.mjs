// The copy shutter and settling shapes (src/marks.js): they show, they go away by
// themselves, and nothing of them reaches the canvases or what is copied.
//   MOTION_SHOTS=<folder> also writes what they look like halfway.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { startServer, launchBrowser, waitReady, makeImageJS } from './harness.mjs';

let server, cdp, closeBrowser;
before(async () => {
  const started = await startServer();
  server = started.server;
  ({ cdp, close: closeBrowser } = await launchBrowser({ url: `http://127.0.0.1:${started.port}/` }));
  await waitReady(cdp);
});
after(async () => { await closeBrowser?.(); server?.close(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reset = () => cdp.eval(`
  localStorage.clear(); clearWorkspace(false); await autosaveQueue;
  appSettings.autoSaveEnabled = false; window.__mock.reset();
  window.__mock.clipboardImage = (() => { ${makeImageJS(1200, 700)} })();
  await pasteFromClipboard(); toast.classList.remove('show'); selectTool('rect');`);
const freeze = (ms) => cdp.eval(`for (const a of document.getAnimations()) { a.pause(); a.currentTime = ${ms}; }`);
const resume = () => cdp.eval('document.getAnimations().forEach((a) => a.play());');
async function shot(name) {
  if (!process.env.MOTION_SHOTS) return;
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.MOTION_SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
}
const count = (sel) => cdp.eval(`return document.querySelectorAll('${sel}').length;`);
async function dragShape() {
  const b = await cdp.eval('const r = editors[0].canvas.getBoundingClientRect(); return [r.left, r.top, r.width, r.height];');
  const at = (x, y) => [b[0] + b[2] * x, b[1] + b[3] * y];
  await cdp.mouse('mousePressed', ...at(0.55, 0.3));
  await cdp.mouse('mouseMoved', ...at(0.7, 0.5));
  await cdp.mouse('mouseReleased', ...at(0.8, 0.7));
}
const pixels = `(() => { const c = editors[0].canvas; const d = editors[0].ctx.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n = (n * 31 + d[i]) >>> 0; return n; })()`;

test('copying closes a shutter over the picture, says nothing, and leaves nothing', async () => {
  await reset();
  await cdp.eval('await copyImage();');
  assert.equal(await count('.shutter-mark'), 1);
  assert.equal(await cdp.eval("return toast.classList.contains('show');"), false);
  await freeze(130); await shot('annotator-shutter'); await resume();
  await sleep(1200);
  assert.equal(await count('.shutter-mark'), 0);
});

test('the shutter lies on the copied area when zoomed in', async () => {
  await reset();
  const r = await cdp.eval(`const e = editors[0]; e.zoom = 2; e.panX = -300; e.panY = -200; applyTransform(e); await copyImage();
    const m = document.querySelector('.shutter-mark').getBoundingClientRect(), p = e.pane.getBoundingClientRect();
    return [m.left - p.left, m.top - p.top, m.right - p.right, m.bottom - p.bottom];`);
  for (const off of r) assert.ok(Math.abs(off) <= 3, String(r));
  assert.match(await cdp.eval('return toast.textContent;'), /visible area/);
});

test('a failed copy shows no shutter', async () => {
  await reset();
  await cdp.eval("marks.clear(); window.__mock.setHandler('write_clipboard_image', () => false); await copyImage();");
  assert.equal(await count('.shutter-mark'), 0);
  assert.equal(await cdp.eval('return toast.textContent;'), 'Copy failed');
});

test('a finished shape settles, and the drawing is the same with and without it', async () => {
  for (const tool of ['rect', 'circle', 'line']) {
    await reset();
    await cdp.eval(`selectTool('${tool}');`);
    await dragShape();
    await freeze(0);
    assert.equal(await count('.settle-mark'), 1, tool);
    await shot(`annotator-settle-${tool}`);
    // At its final width the overlay is where the drawn shape is.
    const off = await cdp.eval(`const s = document.querySelector('.settle-mark').firstChild.getBBox(), c = editors[0].canvas, d = editors[0].ctx.getImageData(0, 0, c.width, c.height).data;
      let x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0; for (let i = 3, p = 0; i < d.length; i += 4, p++) if (d[i] > 127) { const x = p % c.width, y = (p / c.width) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
      const h = appSettings.strokeWidth / 2; return [s.x - h - x0, s.y - h - y0, s.x + s.width + h - x1, s.y + s.height + h - y1];`);
    for (const o of off) assert.ok(Math.abs(o) <= 1.6, `${tool} ${off}`);
    await resume(); await sleep(300);
    assert.equal(await count('.settle-mark'), 0);
    const withIt = await cdp.eval(`return ${pixels};`);
    await reset();
    await cdp.eval(`localStorage.setItem('annotator:anim:settle', '0'); selectTool('${tool}');`);
    await dragShape();
    assert.equal(await count('.settle-mark'), 0);
    assert.equal(await cdp.eval(`return ${pixels};`), withIt, tool);
  }
});

test('undo takes a settling shape away at once', async () => {
  await reset(); await dragShape(); await freeze(0);
  await cdp.eval('undo();');
  assert.equal(await count('.settle-mark'), 0);
});

test('switched off, copying says so in words again', async () => {
  await reset();
  await cdp.eval("marks.clear(); localStorage.setItem('annotator:anim:shutter', '0'); await copyImage();");
  assert.equal(await count('.shutter-mark'), 0);
  assert.equal(await cdp.eval('return toast.textContent;'), 'Copied to clipboard');
});
