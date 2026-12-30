// The edges of an action: a turned picture, the crop frame, text still being typed when
// something else is clicked, an interrupted drag, closing. As in stability.test.mjs, every
// case failed before its fix, and the comment says what the user would have seen.
//
//   node --test tests/edges.test.mjs      (part of: npm test)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, waitReady, makeImageJS } from './harness.mjs';

let server, cdp, closeBrowser;

before(async () => {
  const started = await startServer();
  server = started.server;
  const browser = await launchBrowser({ url: `http://127.0.0.1:${started.port}/`, dpr: 1 });
  cdp = browser.cdp;
  closeBrowser = browser.close;
  await waitReady(cdp);
});

after(async () => {
  await closeBrowser?.();
  server?.close();
});

const paste = (w, h) => cdp.eval(`
  window.__mock.clipboardImage = (() => { ${makeImageJS(w, h)} })();
  await pasteFromClipboard();`);

const reset = async (w = 400, h = 300, tool = 'rect') => {
  await cdp.eval(`
    if (state.splitMode) setSplitMode(false);
    clearWorkspace(false);
    await autosaveQueue;
    window.__mock.reset();
    state.saveFolder = 'C:/mock/saved';
    appSettings = normalizeAppSettings({ autoSaveFolder: 'C:/mock/auto' });
    applyAppSettingsInputs();
    document.activeElement?.blur();
    document.querySelector('[data-tool="${tool}"]').click();`);
  await paste(w, h);
};

// Screen position of an image point, whatever the zoom, pan and rotation.
const at = (x, y) => cdp.eval(`
  const m = new DOMMatrix(getComputedStyle(editors[0].canvasWrapper).transform);
  const p = m.transformPoint(new DOMPoint(${x}, ${y}));
  const r = editors[0].pane.getBoundingClientRect();
  return [r.left + p.x, r.top + p.y];`);
const centerOf = (selector) => cdp.eval(`
  const r = document.querySelector('${selector}').getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];`);

const mouse = (type, [x, y], options = {}) =>
  cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'none', buttons: 0, ...options });
const LEFT = { button: 'left', buttons: 1, clickCount: 1 };
const RIGHT = { button: 'right', buttons: 2 };
const drag = async (...points) => {
  await mouse('mousePressed', points[0], LEFT);
  for (const p of points.slice(1)) await mouse('mouseMoved', p, LEFT);
  await mouse('mouseReleased', points.at(-1), { button: 'left', clickCount: 1 });
};
const click = (point) => drag(point, point);
const wheel = async (point, deltaX, deltaY, options) => {
  await mouse('mouseWheel', point, { deltaX, deltaY, ...options });
  await cdp.eval('await new Promise((r) => setTimeout(r, 60));');
};
const type = async (text) => {
  await click(await at(50, 100));
  await cdp.send('Input.insertText', { text });
};
const undoSteps = () => cdp.eval('return state.versions.map((v) => v.undoStack.length);');
// The picture's edges on screen, from the pane's top left.
const shownBox = () => cdp.eval(`
  const c = editors[0].canvas.getBoundingClientRect(), r = editors[0].pane.getBoundingClientRect();
  return { left: c.left - r.left, top: c.top - r.top, right: c.right - r.right, bottom: c.bottom - r.bottom };`);
const allInView = (box) => box.left > -1 && box.top > -1 && box.right < 1 && box.bottom < 1;

// Was: the pane was fitted to the picture as it lay before the turn. A wide screenshot on
// its side stuck out at both ends, and neither zooming out nor panning could reach them.
test('a turned picture is shown whole, and again when the turn is undone', async () => {
  await reset(1920, 1080);
  const zoom = await cdp.eval('return editors[0].zoom;');
  for (const [turn, turned] of [["btnRotateCW.click();", 90], ['undo();', 0], ['redo();', 90], ['btnResetRotation.click();', 0]]) {
    await cdp.eval(turn);
    assert.equal(await cdp.eval('return state.versions[0].rotation;'), turned);
    assert.ok(allInView(await shownBox()), `${turn}: ${JSON.stringify(await shownBox())}`);
  }
  assert.equal(await cdp.eval('return editors[0].zoom;'), zoom);
});

test('a turned picture that is zoomed in can be panned to both its ends', async () => {
  await reset(1920, 1080);
  await cdp.eval('btnRotateCW.click();');
  const middle = await centerOf('#editor-left');
  for (let i = 0; i < 10; i++) await wheel(middle, 0, -120);
  for (const [dy, edge] of [[2000, 'top'], [-4000, 'bottom']]) {
    await mouse('mousePressed', middle, RIGHT);
    await mouse('mouseMoved', [middle[0], middle[1] + dy], RIGHT);
    await mouse('mouseReleased', middle, { button: 'right' });
    const box = await shownBox();
    assert.ok(edge === 'top' ? box.top > 0 : box.bottom < 0, `${edge}: ${JSON.stringify(box)}`);
  }
  // A closer look stays as close through a turn.
  const zoom = await cdp.eval('return editors[0].zoom;');
  await cdp.eval('btnRotateCCW.click(); btnRotateCW.click();');
  assert.equal(await cdp.eval('return editors[0].zoom;'), zoom);
});

test('a copy of a picture turned by hand is still the whole picture', async () => {
  await reset(1920, 1080);
  const [from, to] = [await at(1700, 540), await at(1700, 700)];
  await mouse('mousePressed', from, { ...LEFT, modifiers: 2 });
  await mouse('mouseMoved', to, { ...LEFT, modifiers: 2 });
  await mouse('mouseReleased', to, { button: 'left', modifiers: 2 });
  const r = await cdp.eval('return { turned: state.versions[0].rotation, crops: autoCropActive(editors[0]) };');
  assert.ok(r.turned > 5, `turned ${r.turned}`);
  assert.equal(r.crops, false);
  assert.ok(allInView(await shownBox()));
});

// Was: -0.3 degrees read as "360°".
test('a turn just short of a full one reads 0°', async () => {
  await reset();
  assert.equal(await cdp.eval('turnVersion(0, -0.3); updateActiveControls(); return rotationDisplay.textContent;'), '0°');
});

// Was: baked guides were turned along with the picture and landed across the ones shown.
test('guides are baked into a turned picture where they are shown', async () => {
  await reset(800, 800);
  const ink = await cdp.eval(`
    btnRotateCW.click();
    setMeasureOn(true);
    Object.assign(state.measure, { ref: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, refSet: true, hMarks: [0.3] });
    renderMeasure();
    const guide = document.querySelector('.m-mark-h').getBoundingClientRect();
    bakeMeasure();
    document.getElementById('btn-measure-reset').click();
    setMeasureOn(false);
    const p = getCanvasPos(editors[0], { clientX: guide.left + guide.width / 2, clientY: guide.top + guide.height * 0.6 });
    return editors[0].ctx.getImageData(Math.round(p.x) - 3, Math.round(p.y) - 3, 6, 6).data.some(Boolean);`);
  assert.ok(ink);
});

// Was: the lines across came out black and thicker; only those down had the color.
test('baked guides have the drawing color both ways', async () => {
  await reset(800, 800);
  const seen = await cdp.eval(`
    setMeasureOn(true);
    Object.assign(state.measure, { ref: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, refSet: true, hMarks: [0.5], vMarks: [0.5] });
    bakeMeasure();
    document.getElementById('btn-measure-reset').click();
    setMeasureOn(false);
    const at = (x, y) => rgbToHex(...editors[0].ctx.getImageData(x, y, 1, 1).data);
    return { color: state.color, down: at(400, 500), across: at(500, 400) };`);
  assert.deepEqual([seen.down, seen.across], [seen.color, seen.color]);
});

// Was: the frame lay between two pixels, and every crop came out slightly blurred.
test('a cropped picture is as sharp as the original', async () => {
  await reset(1920, 1080);
  const corner = await at(0, 0);
  await drag(corner, [corner[0] + 37, corner[1] + 41]);
  const r = await cdp.eval(`
    const v = state.versions[0], d = v.baseImageData.data;
    for (let i = 0; i < d.length; i += 4) d.fill(((i / 4) % 1920 + Math.floor(i / 7680)) % 2 * 255, i, i + 3);
    const { canvas } = renderOutput(editors[0]);
    const out = canvas.getContext('2d').getImageData(50, 50, 100, 100).data;
    return { crop: v.cropFrame, blurred: out.some((n) => n > 0 && n < 255) };`);
  assert.ok(Object.values(r.crop).every(Number.isInteger) && r.crop.x > 0, JSON.stringify(r.crop));
  assert.equal(r.blurred, false);
});

// Was: a handle pulled past the opposite side sprang back to where the drag began.
test('the crop frame stops at its smallest size', async () => {
  await reset(400, 300);
  await cdp.eval('editors[0].viewAdjusted = true; editors[0].zoom = 1; applyTransform(editors[0]);');
  await drag(await at(200, 298), await at(200, 100), await at(200, -40));
  assert.deepEqual(await cdp.eval('return editors[0].cropFrame;'), { x: 0, y: 0, w: 400, h: 10 });
});

// Was: a stroke ended at the first crop handle or guide in its way.
test('a pen stroke goes on across a crop handle', async () => {
  await reset(400, 300, 'draw');
  await cdp.eval(`
    state.versions[0].cropFrame = { x: 50, y: 50, w: 300, h: 200 };
    initCropFrame(editors[0]);`);
  const points = [];
  for (let x = 20; x <= 120; x += 4) points.push(await at(x, 150));
  await drag(...points);
  assert.ok(await cdp.eval('return editors[0].ctx.getImageData(100, 150, 1, 1).data[3] > 0;'));
  assert.deepEqual(await undoSteps(), [1]);
});

// Was: tilting the wheel, or Shift with it, zoomed in, whichever way it went.
test('a sideways wheel does not zoom', async () => {
  await reset(2000, 1200);
  const zoom = await cdp.eval('return editors[0].zoom;');
  for (const deltaX of [100, -100]) await wheel(await at(1000, 600), deltaX, 0);
  assert.equal(await cdp.eval('return editors[0].zoom;'), zoom);
});

// Was: zooming during a pan made the picture jump at the next movement.
test('a pan goes on from where the wheel left the picture', async () => {
  await reset(1200, 900);
  const [x, y] = await at(600, 450);
  for (let i = 0; i < 5; i++) await wheel([x, y], 0, -120);
  await mouse('mousePressed', [x, y], RIGHT);
  await wheel([x, y], 0, -120, { buttons: 2 });
  const pan = await cdp.eval('return editors[0].panX;');
  await mouse('mouseMoved', [x + 3, y], RIGHT);
  const moved = await cdp.eval('return editors[0].panX;') - pan;
  await mouse('mouseReleased', [x + 3, y], { button: 'right' });
  assert.ok(Math.abs(moved - 3) < 0.01, `moved ${moved}`);
});

// Was: text typed before the size list was opened vanished at the next click on the
// picture, or was drawn on the picture of whichever tab was chosen next.
test('text is kept when the size list was opened and left as it was', async () => {
  await reset(400, 300, 'text');
  await paste(400, 300);
  await type('one');
  await cdp.eval('textSizeSelect.focus();');
  await click(await at(200, 200));
  assert.deepEqual(await undoSteps(), [0, 1]);

  await cdp.send('Input.insertText', { text: 'two' });
  await cdp.eval('textSizeSelect.focus();');
  await click(await centerOf('.tab'));
  assert.deepEqual(await undoSteps(), [0, 2]);
  assert.equal(await cdp.eval('return editors.some(isTyping);'), false);
});

// Was: Ctrl+S did nothing at all while typing.
test('Ctrl+S while typing saves the picture with the text', async () => {
  await reset(400, 300, 'text');
  await type('hello');
  await cdp.key('s', { ctrl: true });
  await cdp.eval('await new Promise((r) => setTimeout(r, 200));');
  assert.match(await cdp.eval("return window.__mock.callsTo('save_file')[0]?.args.filePath;"), /screenshot_/);
  assert.deepEqual(await undoSteps(), [1]);
});

// Was: opening the custom color ended the text in the old color; a swatch recolors it.
test('a custom color can be picked for text that is being typed', async () => {
  await reset(400, 300, 'text');
  await type('hello');
  await click(await centerOf('#color-picker-input'));
  const r = await cdp.eval(`
    colorPickerInput.value = '#12ab34';
    colorPickerInput.dispatchEvent(new Event('input'));
    colorPickerInput.dispatchEvent(new Event('change'));
    const { textInput } = editors[0];
    return [isTyping(editors[0]), textInput.value, textInput.style.color, document.activeElement === textInput];`);
  assert.deepEqual(r, [true, 'hello', 'rgb(18, 171, 52)', true]);
});

// Was: a look at another window ended the text halfway.
test('text stays open while another window is in front', async () => {
  await reset(400, 300, 'text');
  await type('hel');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  await cdp.send('Target.activateTarget', { targetId });
  await cdp.eval('for (let i = 0; i < 40 && document.hasFocus(); i++) await new Promise((r) => setTimeout(r, 50));');
  const r = await cdp.eval('return [document.hasFocus(), isTyping(editors[0]), editors[0].textInput.value];');
  await cdp.send('Target.closeTarget', { targetId });
  assert.deepEqual(r, [false, true, 'hel']);
});

// Was: no menu to paste from, although only there it is meant to show.
test('a right-click in the text box gives its menu and starts no pan', async () => {
  await reset(400, 300, 'text');
  await type('hello');
  const r = await cdp.eval(`
    const fire = (name) => editors[0].textInput.dispatchEvent(
      new MouseEvent(name, { bubbles: true, cancelable: true, button: 2, buttons: 2 }));
    fire('mousedown');
    return { menu: fire('contextmenu'), panning: editors[0].isPanning };`);
  assert.deepEqual(r, { menu: true, panning: false });
});

// Was: letting go after a turn opened a text box.
test('turning a picture with the text tool in hand opens no text box', async () => {
  await reset(400, 300, 'text');
  const [from, to] = [await at(300, 150), await at(300, 180)];
  await mouse('mousePressed', from, { ...LEFT, modifiers: 2 });
  await mouse('mouseMoved', to, { ...LEFT, modifiers: 2 });
  await mouse('mouseReleased', to, { button: 'left', clickCount: 1, modifiers: 2 });
  assert.deepEqual(await cdp.eval('return [state.versions[0].rotation !== 0, isTyping(editors[0])];'), [true, false]);
});

// Was: a right click ended the shape being drawn; and a release that went to another
// window left the shape following the mouse with no button held.
test('only letting go of the left button ends a shape', async () => {
  await reset(400, 300);
  const drawing = () => cdp.eval('return editors[0].isDrawing;');
  await mouse('mousePressed', await at(50, 50), LEFT);
  await mouse('mouseMoved', await at(100, 100), LEFT);
  await mouse('mousePressed', await at(100, 100), { button: 'right', buttons: 3 });
  await mouse('mouseReleased', await at(100, 100), { button: 'right', buttons: 1 });
  assert.equal(await drawing(), true);

  await mouse('mouseMoved', await at(300, 200)); // back, with nothing held
  assert.equal(await drawing(), false);
  assert.deepEqual(await undoSteps(), [1]);
  assert.equal(await cdp.eval('return editors[0].ctx.getImageData(300, 200, 1, 1).data[3];'), 0);
});

// Was: a click with the eraser on a clean picture made an undo step and an autosave.
test('erasing nothing changes nothing', async () => {
  await reset(400, 300, 'erase');
  await click(await at(200, 150));
  await cdp.eval('await new Promise((r) => setTimeout(r, 400)); await autosaveQueue;');
  assert.deepEqual(await undoSteps(), [0]);
  assert.equal(await cdp.eval("return window.__mock.callsTo('save_file').length;"), 0);
});

// Was: every repeat of a held Ctrl+C copied the whole picture again.
test('a held Ctrl+C copies once', async () => {
  await reset();
  for (let i = 0; i < 5; i++) {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2, autoRepeat: i > 0 });
  }
  await cdp.eval('await new Promise((r) => setTimeout(r, 200));');
  assert.equal(await cdp.eval("return window.__mock.callsTo('write_clipboard_image').length;"), 1);
});

// Was: closing a tab in the left pane moved the right pane's picture over there, and put
// another one in the right pane.
test('closing a tab in one pane leaves the other pane as it is', async () => {
  await reset(400, 300);
  await paste(410, 300);
  await paste(420, 300);
  const r = await cdp.eval(`
    focusEditor(editors[0]);
    switchFocusedEditorToVersion(1);
    setSplitMode(true);
    focusEditor(editors[1]);
    switchFocusedEditorToVersion(2);
    focusEditor(editors[0]);
    const widths = () => editors.map((editor) => editor.canvas.width);
    const seen = [widths()];
    closeVersion(1);
    seen.push(widths());
    closeVersion(1);
    seen.push(widths());
    setSplitMode(false);
    return seen;`);
  assert.deepEqual(r, [[410, 420], [400, 420], [400, 0]]);
});

// Was: two pictures autosaved within a second got one name, and the second took the place
// of the first; and a second Ctrl+S during a slow first one made a second file.
test('each picture has one file of its own', async () => {
  await reset();
  const edit = 'pushVersionUndo(); markVersionChanged(editors[0]); clearWorkspace(false);';
  await cdp.eval(edit);
  await paste(400, 300);
  await cdp.eval(edit);
  const autosaved = await cdp.eval("await autosaveQueue; return window.__mock.callsTo('save_file').map((c) => c.args.filePath);");
  assert.equal(new Set(autosaved).size, 2, autosaved.join());

  await reset();
  const saved = await cdp.eval(`
    window.__mock.setHandler('save_file', () => new Promise((done) => setTimeout(done, 1100, true)));
    const first = save();
    await new Promise((r) => setTimeout(r, 1050));
    await Promise.all([first, save()]);
    return window.__mock.callsTo('save_file').map((c) => c.args.filePath);`);
  assert.equal(saved.length, 2);
  assert.equal(saved[0], saved[1]);
});

// Was: only the ✕ in the window waited for the autosave. Alt+F4 and the taskbar did not.
test('however the window is closed, the last change is written first', async () => {
  await reset(400, 300, 'text');
  await type('hello');
  const calls = await cdp.eval(`
    await window.__TAURI__.window.getCurrentWindow().close(); // no click in the page
    return window.__mock.calls.map((c) => c.cmd).filter((c) => c === 'save_file' || c === 'window:close');`);
  assert.deepEqual(calls, ['save_file', 'window:close']);
  assert.deepEqual(await undoSteps(), [1]);
});

test('no page errors were raised by any of this', () => {
  assert.deepEqual(cdp.logs.filter((line) => line.startsWith('EXCEPTION')), []);
});
