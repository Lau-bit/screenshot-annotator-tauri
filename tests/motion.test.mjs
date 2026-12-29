// The effects of src/marks.js (copy shutter, settling shapes, undo flash, size ring,
// save check): they show, they go away by themselves, and nothing of them reaches the
// canvases or what is copied.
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

const toastNow = () => cdp.eval("return toast.classList.contains('show') ? toast.textContent : null;");
const hover = async (x, y) => {
  const b = await cdp.eval('const r = editors[0].canvas.getBoundingClientRect(); return [r.left, r.top, r.width, r.height];');
  const at = [b[0] + b[2] * x, b[1] + b[3] * y];
  await cdp.mouse('mouseMoved', ...at, 'none');
  return at;
};
const ringNow = () => cdp.eval(`const n = document.querySelector('.size-ring'); if (!n || n.hidden) return null;
  const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: r.width };`);
// The box around everything drawn, in image pixels.
const drawnBox = `(() => { const c = editors[0].canvas, d = editors[0].ctx.getImageData(0, 0, c.width, c.height).data;
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; for (let i = 3, p = 0; i < d.length; i += 4, p++) if (d[i]) { const x = p % c.width, y = (p / c.width) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  return [x0, y0, x1, y1]; })()`;
const flashBox = `(() => { const s = document.querySelector('.flash-mark').style, pad = 5 / editors[0].zoom, n = parseFloat;
  return [n(s.left) + pad, n(s.top) + pad, n(s.left) + n(s.width) - pad, n(s.top) + n(s.height) - pad]; })()`;
const near = (a, b, by, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= by, `${what}: ${a} against ${b}`));

test('undo and redo light up exactly what they changed, without a message', async () => {
  await reset(); await dragShape();
  const drawn = await cdp.eval(`return ${drawnBox};`);
  for (const step of ['undo', 'redo']) {
    await cdp.eval(`${step}();`);
    assert.equal(await count('.flash-mark'), 1, step);
    near(await cdp.eval(`return ${flashBox};`), drawn, 0.05, step);
    assert.equal(await toastNow(), null, step);
    await freeze(100); await shot(`annotator-${step}`); await resume();
  }
  await sleep(1000);
  assert.equal(await count('.flash-mark'), 0);
});

test('with two shapes, undo lights up only the one it took away', async () => {
  await reset(); await dragShape();
  const first = await cdp.eval(`return ${drawnBox};`);
  await cdp.eval('pushVersionUndo(editors[0]); editors[0].ctx.fillRect(20, 30, 40, 50); markVersionChanged(editors[0]); undo();');
  near(await cdp.eval(`return ${flashBox};`), [20, 30, 60, 80], 0.05, 'second shape');
  await cdp.eval('undo();');
  assert.equal(await count('.flash-mark'), 1);
  near(await cdp.eval(`return ${flashBox};`), first, 0.05, 'first shape');
});

test('undoing a turn lights up the whole picture', async () => {
  await reset();
  await cdp.eval('pushVersionUndo(editors[0]); state.versions[0].rotation = 90; applyTransform(editors[0]); undo();');
  near(await cdp.eval(`return ${flashBox};`), [0, 0, 1200, 700], 0.05, 'turn');
});

test('undo uses words when the change is out of view, changed nothing, or the flash is off', async () => {
  await reset(); await dragShape();
  await cdp.eval('const e = editors[0]; e.zoom = 6; e.panX = 0; e.panY = 0; applyTransform(e); undo();');
  assert.equal(await count('.flash-mark'), 0);
  assert.equal(await toastNow(), 'Undo');
  await reset();
  await cdp.eval('pushVersionUndo(editors[0]); undo();');
  assert.equal(await count('.flash-mark'), 0);
  assert.equal(await toastNow(), 'Undo');
  await reset(); await dragShape();
  await cdp.eval("localStorage.setItem('annotator:anim:undo', '0'); undo();");
  assert.equal(await count('.flash-mark'), 0);
  assert.equal(await toastNow(), 'Undo');
});

test('the ring is as wide as what the eraser and highlighter cover, at any zoom', async () => {
  await reset();
  await hover(0.5, 0.5);
  assert.equal(await ringNow(), null, 'Rect needs none');
  for (const [id, px] of [['small', 14], ['medium', 30], ['large', 80]]) {
    await cdp.eval(`appSettings.toolVariations.erase = '${id}'; selectTool('erase');`);
    const at = await hover(0.4, 0.6);
    const r = await ringNow();
    near([r.x, r.y], at, 1, id); // mouse events come in whole pixels
    near([r.size], [px * await cdp.eval('return editors[0].zoom;')], 0.1, id);
    if (id === 'large') await shot('annotator-ring-eraser');
  }
  // Zooming with the mouse still: the ring grows with the picture.
  const { size } = await ringNow();
  await cdp.eval('const e = editors[0]; e.zoom *= 2; applyTransform(e);');
  near([(await ringNow()).size], [size * 2], 0.6, 'zoomed');
  await cdp.eval("fitToArea(editors[0]); appSettings.toolVariations.draw = 'highlighter'; appSettings.strokeWidth = 8; selectTool('draw');");
  await hover(0.6, 0.3);
  near([(await ringNow()).size], [24 * await cdp.eval('return editors[0].zoom;')], 0.6, 'highlighter');
  await shot('annotator-ring-highlighter');
  await cdp.eval("appSettings.toolVariations.draw = 'pen'; appSettings.strokeWidth = 6; selectTool('draw');");
  assert.equal(await ringNow(), null, 'the pen needs none');
});

test('the ring is where the eraser erases, also on a turned picture', async () => {
  await reset();
  await cdp.eval(`const e = editors[0]; e.ctx.fillStyle = '#f00'; e.ctx.fillRect(0, 0, 1200, 700); state.versions[0].rotation = 30; applyTransform(e);
    appSettings.toolVariations.erase = 'large'; selectTool('erase');`);
  const p = await cdp.eval('const r = editors[0].canvas.getBoundingClientRect(); return [r.left + r.width / 2 + 60, r.top + r.height / 2 + 20];');
  await cdp.mouse('mouseMoved', ...p, 'none');
  const r = await ringNow();
  await cdp.mouse('mousePressed', ...p); await cdp.mouse('mouseReleased', ...p);
  const alpha = (f) => cdp.eval(`const at = getCanvasPos(editors[0], { clientX: ${r.x} + ${r.size / 2 * f}, clientY: ${r.y} });
    return editors[0].ctx.getImageData(Math.round(at.x), Math.round(at.y), 1, 1).data[3];`);
  assert.equal(await alpha(0.93), 0, 'just inside is erased');
  assert.equal(await alpha(1.08), 255, 'just outside is not');
});

test('the ring goes when the mouse leaves, on an empty tab, and when switched off', async () => {
  await reset(); await cdp.eval("selectTool('erase');");
  await hover(0.5, 0.5); assert.ok(await ringNow());
  await cdp.mouse('mouseMoved', 300, 5, 'none'); assert.equal(await ringNow(), null, 'left');
  await hover(0.5, 0.5); assert.ok(await ringNow());
  await cdp.eval('openBlankTab();'); assert.equal(await ringNow(), null, 'empty tab');
  await reset(); await cdp.eval("localStorage.setItem('annotator:anim:ring', '0'); selectTool('erase');");
  await hover(0.5, 0.5); assert.equal(await ringNow(), null, 'switched off');
});

// How many checks each tab has.
const checks = () => cdp.eval("return [...document.querySelectorAll('.tab')].map((t) => t.querySelectorAll('.save-mark').length).join('');");

test('saving puts a check on the tab, and its tooltip says where', async () => {
  await reset();
  const wide = "return document.querySelector('.tab').getBoundingClientRect().width;";
  const before = await cdp.eval(wide);
  await cdp.eval('await save();');
  assert.equal(await checks(), '1');
  assert.equal(await toastNow(), null);
  assert.match(await cdp.eval("return document.querySelector('.tab').title;"), /^C:\\mock\\saved\\screenshot_.*_1\.png$/);
  assert.equal(await cdp.eval(wide), before, 'the tab keeps its width');
  await sleep(250); await shot('annotator-save');
  // Drawing the tabs anew (a new image, a tab switch) does not cut it short or start it over.
  await cdp.eval('await pasteFromClipboard();');
  assert.equal(await checks(), '10');
  assert.ok(await cdp.eval("return document.querySelector('.save-mark').getAnimations().some((a) => a.currentTime > 200);"));
  await sleep(1500);
  assert.equal(await checks(), '00');
  assert.equal(await cdp.eval('return state.versions[0].saveMark;'), null);
});

test('Save As marks the image that was saved, also when another tab is in front by then', async () => {
  await reset();
  await cdp.eval(`let answer; window.__mock.dialogResult = new Promise((r) => { answer = r; });
    const saving = saveAs(); await pasteFromClipboard(); answer('D:/x/y.png'); await saving;`);
  assert.equal(await cdp.eval('return state.versions[0].filePath;'), 'D:/x/y.png');
  assert.equal(await checks(), '10');
  assert.equal(await toastNow(), null);
});

test('saving uses words when the tab is out of sight, on failure, and with the check off', async () => {
  await reset();
  await cdp.eval("tabBar.style.visibility = 'hidden'; await save(); tabBar.style.visibility = '';");
  assert.equal(await checks(), '0');
  assert.match(await toastNow(), /^Saved: screenshot_/);
  await reset();
  await cdp.eval("window.__mock.setHandler('save_file', () => false); await save();");
  assert.equal(await checks(), '0');
  assert.equal(await toastNow(), 'Save failed');
  await reset();
  await cdp.eval("localStorage.setItem('annotator:anim:saved', '0'); await save(); await save();");
  assert.equal(await checks(), '0');
  assert.equal(await toastNow(), 'Saved');
});

// The mark of the tab in front: where it is now against where its tab is, and what moves.
const mark = (at) => cdp.eval(`
  const bar = document.getElementById('tab-bar');
  const moving = document.getAnimations().filter((a) => a.effect?.target === bar && a.effect.pseudoElement === '::before');
  if (!moving.length) return { moving: 0 };
  moving.forEach((a) => { a.pause(); a.currentTime = ${at}; });
  const s = getComputedStyle(bar, '::before'), tab = bar.querySelector('.tab.active').getBoundingClientRect();
  const left = bar.getBoundingClientRect().left + parseFloat(s.left) - bar.scrollLeft;
  const off = { left: left - tab.left, right: left + parseFloat(s.width) - tab.right };
  moving.forEach((a) => a.finish());
  return { moving: moving.length, off: Math.max(Math.abs(off.left), Math.abs(off.right)) };`);
const settled = () => cdp.eval("for (const a of document.getAnimations()) if (a.constructor.name === 'Animation') { try { a.finish(); } catch { a.cancel(); } }");

test('the mark slides to the tab you open and lands on it exactly, also in a scrolled bar', async () => {
  await cdp.eval("localStorage.removeItem('annotator:anim:selectors');");
  await cdp.eval(`window.__mock.clipboardImage = (() => { ${makeImageJS(60, 40)} })(); for (let i = 0; i < 45; i++) await pasteFromClipboard();`);
  await settled();
  const last = await cdp.eval('return state.versions.length - 1;');
  await cdp.eval(`switchFocusedEditorToVersion(${last - 1}); document.getElementById('tab-bar').scrollLeft = 1e6;`);
  await settled();
  assert.ok(await cdp.eval("return document.getElementById('tab-bar').scrollLeft;") > 0, 'the bar is scrolled');
  await cdp.eval(`switchFocusedEditorToVersion(${last - 6});`);
  const early = await mark(10);
  assert.ok(early.off > 20, `on its way: ${JSON.stringify(early)}`);
  await cdp.eval(`switchFocusedEditorToVersion(${last});`);
  const landed = await mark(299.99);
  assert.ok(landed.moving && landed.off < 0.05, `there: ${JSON.stringify(landed)}`);
});

test('tabs that are only drawn anew do not move, and neither does + over them', async () => {
  await settled();
  await cdp.eval('renderTabs();');
  assert.equal((await mark(100)).moving, 0);
  await cdp.eval('openBlankTab();');
  assert.equal(await cdp.eval("return btnNewTab.getAnimations().length;"), 0);
  await settled();
  await cdp.eval("localStorage.setItem('annotator:anim:selectors', '0'); switchFocusedEditorToVersion(0);");
  assert.equal((await mark(100)).moving, 0, 'switched off');
  await cdp.eval("localStorage.removeItem('annotator:anim:selectors');");
});
