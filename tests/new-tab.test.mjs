// The + in the tab bar (Ctrl+T): an empty pane while the images stay in their tabs.
// NEW_TAB_SHOTS=<folder> also writes screenshots.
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

const paste = (color = '#3366cc') => cdp.eval(`window.__mock.clipboardImage = (() => { ${makeImageJS(400, 300, color)} })(); await pasteFromClipboard();`);
const reset = async (images = 2) => {
  await cdp.eval(`if (state.splitMode) setSplitMode(false); clearWorkspace(false); await autosaveQueue; window.__mock.reset();
    localStorage.setItem('annotator:anim:settle', '0');
    appSettings = normalizeAppSettings({ autoSaveFolder: 'C:/mock/auto' }); applyAppSettingsInputs(); selectTool('rect');`);
  for (let i = 0; i < images; i++) await paste();
};
const press = async (selector) => {
  const p = await cdp.eval(`const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];`);
  await cdp.mouse('mousePressed', ...p); await cdp.mouse('mouseReleased', ...p);
};
const drag = async (...points) => {
  const [x, y] = await cdp.eval('const r = activeEditor().pane.getBoundingClientRect(); return [r.x, r.y];');
  await cdp.mouse('mousePressed', x + points[0][0], y + points[0][1]);
  for (const p of points.slice(1)) await cdp.mouse('mouseMoved', x + p[0], y + p[1]);
  await cdp.mouse('mouseReleased', x + points.at(-1)[0], y + points.at(-1)[1]);
};
const look = () => cdp.eval(`const e = activeEditor(); return {
  tabs: [...document.querySelectorAll('.tab')].map((t) => t.firstChild.textContent + (t.classList.contains('active') ? '*' : '')).join(' '),
  empty: e.pane.classList.contains('empty') && e.emptyHint.style.display === '' && !e.canvas.width, images: state.versions.length };`);
async function shot(name) {
  if (!process.env.NEW_TAB_SHOTS) return;
  await cdp.eval("toast.classList.remove('show');");
  await new Promise((r) => setTimeout(r, 300));
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.NEW_TAB_SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
}

test('+ gives an empty pane, and the edited image is as it was when its tab is chosen', async () => {
  await reset();
  await drag([500, 300], [560, 340], [640, 400]);
  await cdp.eval("brightnessSlider.value = 150; brightnessSlider.dispatchEvent(new Event('input')); brightnessSlider.dispatchEvent(new Event('change'));");
  const ink = 'const d = state.versions[1].annotationData.data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i] > 0; return [n, state.versions[1].undoStack.length, state.versions[1].brightness];';
  const was = await cdp.eval(ink);
  assert.ok(was[0] > 0);
  await shot('before');
  await press('#btn-new-tab');
  assert.deepEqual(await look(), { tabs: '1 2 New*', empty: true, images: 2 });
  assert.equal(await cdp.eval('return brightnessSlider.value;'), '100');
  await shot('new');
  await press('#btn-new-tab'); // already empty
  assert.equal((await look()).tabs, '1 2 New*');
  await press('.tab:nth-of-type(2) > span'); // its number: the middle of the tab is its ×
  assert.deepEqual(await look(), { tabs: '1 2*', empty: false, images: 2 });
  assert.deepEqual(await cdp.eval(ink), was);
  assert.equal(await cdp.eval('return brightnessSlider.value;'), '150');
  await cdp.eval('undo(); undo();');
  assert.equal((await cdp.eval(ink))[0], 0);
});

test('what was drawn is still autosaved when the empty tab comes right after it', async () => {
  await reset(1);
  await drag([500, 300], [560, 340], [640, 400]);
  await cdp.key('t', { ctrl: true });
  assert.equal((await look()).tabs, '1 New*');
  await cdp.eval('flushAutosave(); await autosaveQueue;');
  const red = await cdp.eval(`const files = Object.values(window.__mock.files); const img = new Image(); img.src = files[0]; await img.decode(); return [files.length, img.width, img.height];`);
  assert.deepEqual(red, [1, 400, 300]);
});

test('pasting or drawing in it makes the next tab', async () => {
  await reset(1);
  await cdp.key('t', { ctrl: true });
  await paste();
  assert.deepEqual(await look(), { tabs: '1 2*', empty: false, images: 2 });
  await cdp.key('t', { ctrl: true });
  await drag([100, 100], [150, 150], [220, 220]);
  assert.deepEqual(await look(), { tabs: '1 2 3*', empty: false, images: 3 });
});

test('its × goes back to the tab it was opened from', async () => {
  await reset(3);
  await cdp.eval('switchFocusedEditorToVersion(1);');
  await press('#btn-new-tab');
  await press('.tab-blank .tab-close');
  assert.equal((await look()).tabs, '1 2* 3');
  // That tab was closed meanwhile: the last one instead.
  await press('#btn-new-tab');
  await cdp.eval('closeVersion(1);');
  assert.equal((await look()).tabs, '1 2 New*');
  await press('.tab-blank .tab-close');
  assert.equal((await look()).tabs, '1 2*');
});

test('the color panel and the measuring guides go too', async () => {
  await reset(1);
  await cdp.eval("selectTool('circle'); selectTool('compare'); btnMeasure.click();");
  assert.equal(await cdp.eval('return pickPanel.hidden;'), false);
  await press('#btn-new-tab');
  assert.deepEqual(await cdp.eval('return [pickPanel.hidden, state.tool, editors[0].measureLayer.childElementCount];'), [true, 'circle', 0]);
  await cdp.eval('btnMeasure.click();');
});

test('split view: only the pane in use is emptied, and the other image is not offered twice', async () => {
  await reset(1);
  await cdp.eval('setSplitMode(true); focusEditor(editors[0]);');
  await press('#btn-new-tab');
  assert.equal((await look()).tabs, '1 New*');
  await cdp.eval('setSplitMode(false);');
  await reset(2);
  await cdp.eval('switchFocusedEditorToVersion(0); setSplitMode(true); focusEditor(editors[1]);');
  await press('#btn-new-tab');
  assert.deepEqual(await cdp.eval('return editors.map((e) => e.versionIndex);'), [0, -1]);
  await press('.tab-blank .tab-close');
  assert.deepEqual(await cdp.eval('return editors.map((e) => e.versionIndex);'), [0, 1]);
  await press('#btn-new-tab');
  await cdp.eval('setSplitMode(false);');
  assert.deepEqual(await look(), { tabs: '1* 2', empty: false, images: 2 });
});

test('nothing open: + changes nothing. Many open: + and the empty tab stay in view', async () => {
  await reset(0);
  await press('#btn-new-tab');
  assert.deepEqual(await look(), { tabs: '', empty: true, images: 0 });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 400, deviceScaleFactor: 1, mobile: false });
  await reset(20);
  await press('#btn-new-tab');
  const r = await cdp.eval(`const [plus, tab, clear] = ['#btn-new-tab', '.tab-blank', '#btn-clear-workspace'].map((s) => document.querySelector(s).getBoundingClientRect());
    return [tab.left >= 0, tab.right <= plus.left + 1, plus.right <= clear.left + 1];`);
  assert.deepEqual(r, [true, true, true]);
  await shot('many');
  // Measuring, scrolled to the first tab: + must not lie on the measuring controls.
  await cdp.eval("btnMeasure.click(); tabBar.scrollLeft = 0;");
  assert.equal(await cdp.eval(`return [...measureControls.querySelectorAll('button')].every((b) => { const r = b.getBoundingClientRect(); return r.left < 0 || b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });`), true);
  await cdp.eval('btnMeasure.click();');
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  assert.deepEqual(cdp.logs.filter((l) => l.startsWith('EXCEPTION')), []);
});
