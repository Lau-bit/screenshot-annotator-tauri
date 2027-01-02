// The sign that an image is already in the clipboard: it is on exactly as long as that is true.
//   COPIED_SHOTS=<folder> also writes what each look of it looks like.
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

const paste = (color = '#3366cc') => cdp.eval(`
  window.__mock.clipboardImage = (() => { ${makeImageJS(1200, 700, color)} })(); await pasteFromClipboard();`);
const reset = async () => {
  await cdp.eval(`localStorage.clear(); if (state.splitMode) setSplitMode(false); clearWorkspace(false); await autosaveQueue;
    appSettings.autoSaveEnabled = false; appSettings.autoCropToZoom = true; window.__mock.reset(); selectTool('rect');`);
  await paste();
};
const copy = () => cdp.eval('await copyImage();');
// Every tab, then the button and the mark on the picture of the pane in front.
const signs = () => cdp.eval(`return [[...tabBar.querySelectorAll('.tab:not(.tab-blank)')].map((t) => t.dataset.copied || '-').join(' '),
  btnCopyImage.dataset.copied || '-', activeEditor().copiedMark.hidden ? '-' : 'mark'].join(' | ');`);
const elsewhere = () => cdp.eval('window.__mock.clipboardNumber += 3; await checkClipboard();');
async function drag(from = [0.55, 0.3], to = [0.8, 0.7]) {
  const b = await cdp.eval('const r = activeEditor().canvas.getBoundingClientRect(); return [r.left, r.top, r.width, r.height];');
  const at = ([x, y]) => [b[0] + b[2] * x, b[1] + b[3] * y];
  await cdp.mouse('mousePressed', ...at(from));
  await cdp.mouse('mouseMoved', ...at(to));
  await cdp.mouse('mouseReleased', ...at(to));
}

test('copying puts it on; a picture that was only pasted has none', async () => {
  await reset();
  assert.equal(await signs(), '- | - | -');
  await copy();
  assert.equal(await signs(), 'now | now | mark');
});

test('a failed copy puts nothing on, and leaves what is true', async () => {
  await reset();
  await cdp.eval("window.__mock.setHandler('write_clipboard_image', () => null); await copyImage();");
  assert.equal(await signs(), '- | - | -');
  await cdp.eval('window.__mock.handlers = {}; await copyImage();');
  await cdp.eval("window.__mock.setHandler('write_clipboard_image', () => null); await copyImage();");
  assert.equal(await signs(), 'now | now | mark');
});

test('an edit takes it off, undo back to what was copied puts it on again', async () => {
  await reset();
  await drag();
  await copy();
  assert.equal(await signs(), 'now | now | mark');
  await drag([0.1, 0.6], [0.3, 0.9]);
  assert.equal(await signs(), '- | - | -');
  await cdp.eval('undo();');
  assert.equal(await signs(), 'now | now | mark');
  await cdp.eval('undo();');
  assert.equal(await signs(), '- | - | -');
  await cdp.eval('redo();');
  assert.equal(await signs(), 'now | now | mark');
  // Another way on from the same place is another picture.
  await cdp.eval('undo();');
  await drag([0.2, 0.6], [0.4, 0.9]);
  assert.equal(await signs(), '- | - | -');
});

test('turning it or changing its brightness is an edit too', async () => {
  for (const [does, takesBack] of [["btnRotateCW.click();", 'undo();'],
    ["brightnessSlider.dispatchEvent(new Event('pointerdown')); brightnessSlider.value = 140; brightnessSlider.dispatchEvent(new Event('input')); brightnessSlider.dispatchEvent(new Event('change'));", 'undo();']]) {
    await reset();
    await copy();
    await cdp.eval(does);
    assert.equal(await signs(), '- | - | -', does);
    await cdp.eval(takesBack);
    assert.equal(await signs(), 'now | now | mark', does);
  }
});

test('something copied elsewhere: copied before, no longer in the clipboard', async () => {
  await reset();
  await copy();
  await elsewhere();
  assert.equal(await signs(), 'before | before | -');
  await copy();
  assert.equal(await signs(), 'now | now | mark');
});

test('it notices that by itself, and asks only while there is something to lose', async () => {
  await reset();
  await copy();
  await cdp.eval('window.__mock.clipboardNumber += 1; await new Promise((r) => setTimeout(r, 1400));');
  assert.equal(await signs(), 'before | before | -');
  const asked = () => cdp.eval("return window.__mock.callsTo('clipboard_number').length;");
  const then = await asked();
  await new Promise((r) => setTimeout(r, 1400));
  assert.equal(await asked(), then);
});

test('an answer from before the copy does not take it off', async () => {
  await reset();
  await cdp.eval(`let answer; const old = window.__mock.clipboardNumber;
    window.__mock.setHandler('clipboard_number', () => new Promise((r) => { answer = () => r(old); }));
    const asking = checkClipboard(); await copyImage(); answer(); await asking;`);
  assert.equal(await signs(), 'now | now | mark');
});

test('each tab has its own', async () => {
  await reset();
  await copy();
  await paste('#cc3333');
  assert.equal(await signs(), 'now - | - | -');
  await copy();
  assert.equal(await signs(), 'before now | now | mark');
  await cdp.eval('switchFocusedEditorToVersion(0);');
  assert.equal(await signs(), 'before now | before | -');
  await cdp.eval('switchFocusedEditorToVersion(1); closeVersion(1);');
  assert.equal(await signs(), 'before | before | -');
});

test('a tab changed while its copy is under way is not marked', async () => {
  await reset();
  await cdp.eval(`window.__mock.setHandler('write_clipboard_image', () => new Promise((r) => setTimeout(() => r(++window.__mock.clipboardNumber), 150)));
    const copying = copyImage(); btnRotateCW.click(); await copying;`);
  assert.equal(await signs(), '- | - | -');
  await cdp.eval('undo();');
  assert.equal(await signs(), 'now | now | mark');
});

test('a zoomed-in copy: another part in view is not copied yet, the tab keeps its sign', async () => {
  await reset();
  const view = (zoom, x, y) => cdp.eval(`const e = activeEditor(); e.zoom = ${zoom}; e.panX = ${x}; e.panY = ${y}; e.viewAdjusted = true; applyTransform(e);`);
  await view(3, -300, -200);
  await copy();
  assert.equal(await signs(), 'now | now | mark');
  await view(3, -304, -202); // hardly moved
  assert.equal(await signs(), 'now | now | mark');
  await view(3, -1500, -900);
  assert.equal(await signs(), 'now | - | mark');
  await view(4, -600, -400); // closer, inside what was copied
  assert.equal(await signs(), 'now | now | mark');
  // All of it copied: every part of it is in there.
  await cdp.eval('fitToArea(activeEditor());');
  await copy();
  await view(3, -1500, -900);
  assert.equal(await signs(), 'now | now | mark');
});

test('the mark lies round what was copied', async () => {
  await reset();
  await cdp.eval("document.documentElement.dataset.copiedLook = 'corners';");
  const off = await cdp.eval(`await copyImage(); const m = activeEditor().copiedMark.getBoundingClientRect(), c = activeEditor().canvas.getBoundingClientRect();
    return [m.left - c.left, m.top - c.top, m.right - c.right, m.bottom - c.bottom];`);
  for (const o of off) assert.ok(Math.abs(o) < 1, String(off));
});

test('the border is solid orange while it is in the clipboard, zoomed in the frame round the view too', async () => {
  const ORANGE = 'rgb(255, 138, 31)';
  const borders = () => cdp.eval(`const e = activeEditor();
    return [getComputedStyle(e.cropOverlay).borderTopColor, getComputedStyle(e.pane, '::after').borderTopColor];`);
  await reset();
  const [plain] = await borders();
  assert.notEqual(plain, ORANGE);
  await copy();
  assert.equal((await borders())[0], ORANGE);
  await drag();
  assert.equal((await borders())[0], plain);
  await cdp.eval('undo();');
  assert.equal((await borders())[0], ORANGE);
  await elsewhere();
  assert.equal((await borders())[0], plain);

  await cdp.eval("const e = activeEditor(); e.zoom = 3; e.panX = -300; e.panY = -200; e.viewAdjusted = true; applyTransform(e);");
  const [, green] = await borders();
  assert.notEqual(green, ORANGE);
  await copy();
  assert.deepEqual(await borders(), [ORANGE, ORANGE]);
  // Dashed is how both look when not copied; the orange never is.
  assert.deepEqual(await cdp.eval(`const e = activeEditor();
    return [getComputedStyle(e.cropOverlay).borderStyle, getComputedStyle(e.pane, '::after').borderStyle];`), ['solid', 'solid']);
  await cdp.eval('activeEditor().panX = -1500; applyTransform(activeEditor());');
  assert.deepEqual(await borders(), [plain, green]);
});

test('another crop frame is not copied yet', async () => {
  await reset();
  await copy();
  const at = await cdp.eval("const r = activeEditor().cropOverlay.querySelector('[data-dir=\"e\"]').getBoundingClientRect(); return [r.left + 5, r.top + 5];");
  await cdp.mouse('mousePressed', ...at);
  await cdp.mouse('mouseMoved', at[0] - 200, at[1]);
  await cdp.mouse('mouseReleased', at[0] - 200, at[1]);
  assert.equal(await signs(), '- | - | -');
  await copy();
  assert.equal(await signs(), 'now | now | mark');
});

test('split view: each pane its own, the button follows the one in front', async () => {
  await reset();
  await paste('#cc3333');
  await copy();
  await cdp.eval('setSplitMode(true);');
  const panes = () => cdp.eval("return editors.map((e) => e.pane.dataset.copied || '-').join(' ');");
  assert.equal(await panes(), 'now -');
  assert.equal(await signs(), '- now | now | mark');
  await cdp.eval('focusEditor(editors[1]);');
  assert.equal(await signs(), '- now | - | -');
});

test('an empty tab and a cleared workspace have none', async () => {
  await reset();
  await copy();
  await cdp.eval('openBlankTab();');
  assert.equal(await signs(), 'now | - | -');
  await cdp.eval('clearWorkspace(false);');
  assert.equal(await signs(), ' | - | -');
});

test('the button keeps its width, and nothing raised an error', async () => {
  await reset();
  const widths = await cdp.eval(`const out = []; document.documentElement.dataset.copiedLook = 'button';
    for (const s of ['', 'now', 'before']) { btnCopyImage.dataset.copied = s; out.push(btnCopyImage.offsetWidth); } return out;`);
  assert.equal(new Set(widths).size, 1, String(widths));
  assert.deepEqual(cdp.logs.filter((l) => /EXCEPTION|error/i.test(l)), []);
});

test('looks', { skip: !process.env.COPIED_SHOTS }, async () => {
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${process.env.COPIED_SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
  };
  await reset();
  await drag();
  await copy();
  await paste('#d8d4c8');
  await drag([0.1, 0.6], [0.3, 0.9]);
  await paste('#22262c');
  await cdp.eval('switchFocusedEditorToVersion(1); await copyImage(); await new Promise((r) => setTimeout(r, 1200)); toast.classList.remove("show");');
  for (const look of ['button', 'tab', 'corners', 'label', 'button corners', 'button tab', '']) {
    await cdp.eval(`document.documentElement.dataset.copiedLook = '${look}'; await new Promise((r) => setTimeout(r, 200));`);
    await shot(`look-${look.replace(' ', '-') || 'before'}`);
  }
  await cdp.eval("const e = activeEditor(); e.zoom = 2.2; e.panX = -300; e.panY = -200; e.viewAdjusted = true; applyTransform(e); await copyImage(); await new Promise((r) => setTimeout(r, 1200)); toast.classList.remove('show');");
  await shot('look-zoomed');
  await elsewhere();
  await cdp.eval("document.documentElement.dataset.copiedLook = 'button tab'; await new Promise((r) => setTimeout(r, 200));");
  await shot('look-elsewhere');
});
