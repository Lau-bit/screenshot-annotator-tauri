// Editing bugs that lost work or put it in the wrong place. As in
// regression.test.mjs, every case failed before its fix; the comment says what
// the user would have seen.
//
//   node --test tests/stability.test.mjs      (part of: npm test)
import { test, before, after, describe } from 'node:test';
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

// One fresh image as the only version, with the given tool selected.
const reset = async (w = 400, h = 300, tool = 'rect') => {
  await cdp.eval(`
    clearWorkspace(false);
    await autosaveQueue;
    window.__mock.reset();
    state.saveFolder = 'C:/mock/saved';
    appSettings = normalizeAppSettings({ autoSaveFolder: 'C:/mock/auto' });
    applyAppSettingsInputs();
    document.querySelector('[data-tool="${tool}"]').click();`);
  await paste(w, h);
};

// Screen position of an image point, whatever the zoom, pan and rotation.
const at = (x, y) => cdp.eval(`
  const m = new DOMMatrix(getComputedStyle(editors[0].canvasWrapper).transform);
  const p = m.transformPoint(new DOMPoint(${x}, ${y}));
  const r = editors[0].pane.getBoundingClientRect();
  return [r.left + p.x, r.top + p.y];`);

const drag = async (...points) => {
  await cdp.mouse('mousePressed', ...points[0]);
  for (const p of points.slice(1)) await cdp.mouse('mouseMoved', ...p);
  await cdp.mouse('mouseReleased', ...points.at(-1));
};
const settle = () => cdp.eval('await new Promise((r) => setTimeout(r, 400)); await autosaveQueue;');

describe('undo history', () => {
  // Was: a slider dragged and returned to its start fires no `change`, so its
  // snapshot stayed behind and the NEXT drag committed it. Undoing that threw
  // away everything drawn in between.
  test('a slider put back where it started leaves nothing behind', async () => {
    await reset();
    const r = await cdp.eval(`
      const ed = editors[0], v = activeVersion();
      const press = () => brightnessSlider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      const release = () => brightnessSlider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      const move = (n) => { brightnessSlider.value = n; brightnessSlider.dispatchEvent(new Event('input')); };
      press(); move(150); move(100); release();
      await new Promise((r) => setTimeout(r, 20));
      pushVersionUndo(ed);
      ed.ctx.fillStyle = '#f00'; ed.ctx.fillRect(10, 10, 50, 50);
      markVersionChanged(ed);
      press(); move(150); brightnessSlider.dispatchEvent(new Event('change')); release();
      undo();
      return { brightness: v.brightness, ink: ed.ctx.getImageData(20, 20, 1, 1).data[3] };`);
    assert.deepEqual(r, { brightness: 100, ink: 255 });
  });

  // Was: every Ctrl+click recorded a rotation that never happened, which also
  // emptied the redo stack.
  test('a Ctrl+click without a drag keeps the redo stack', async () => {
    await reset();
    const [x, y] = await at(200, 150);
    const r = await cdp.eval(`
      const v = activeVersion();
      pushVersionUndo(); markVersionChanged(editors[0]); undo();
      const fire = (type, dx) => editors[0].canvas.dispatchEvent(new MouseEvent(type,
        { bubbles: true, button: 0, buttons: type === 'mouseup' ? 0 : 1, ctrlKey: true, clientX: ${x} + 80 + dx, clientY: ${y} + dx }));
      fire('mousedown', 0); fire('mouseup', 0);
      const click = [v.undoStack.length, v.redoStack.length];
      fire('mousedown', 0); fire('mousemove', 40); fire('mousemove', 60); fire('mouseup', 60);
      return { click, drag: v.undoStack.length, turned: v.rotation !== 0 };`);
    assert.deepEqual(r, { click: [0, 1], drag: 1, turned: true });
  });

  // Was: 50 full-size snapshots per image, 1.6 GB for one 4K screenshot.
  test('history is limited by memory, not only by count', async () => {
    await reset(3840, 2160);
    const r = await cdp.eval(`
      const v = activeVersion(), entry = { image: v.annotationData, rotation: 0, brightness: 100, contrast: 100 };
      for (let i = 0; i < 50; i++) pushUndo(editors[0], { ...entry, n: i });
      return { bytes: v.undoStack.length * entry.image.data.length, steps: v.undoStack.length, last: v.undoStack.at(-1).n };`);
    assert.ok(r.bytes <= 768 * 1024 * 1024, `${Math.round(r.bytes / 1048576)} MB of history`);
    assert.ok(r.steps >= 10, `only ${r.steps} steps`);
    assert.equal(r.last, 49);
  });
});

describe('a stroke interrupted by something else', () => {
  // Was: the half-drawn stroke's snapshot of the OLD image was put on the new
  // one, and undo then replaced the new image's annotations with it.
  test('pasting mid-stroke leaves both images intact', async () => {
    await reset(400, 300);
    await cdp.mouse('mousePressed', ...await at(50, 50));
    await cdp.mouse('mouseMoved', ...await at(200, 200));
    await paste(200, 100);
    await cdp.mouse('mouseMoved', ...await at(100, 50));
    await cdp.mouse('mouseReleased', ...await at(100, 50));
    const r = await cdp.eval(`
      const [a, b] = state.versions, ink = (v) => v.annotationData.data.some((n) => n > 0);
      saveVisibleEditorsToVersions();
      return { first: [ink(a), a.undoStack.length], second: [ink(b), b.undoStack.length] };`);
    assert.deepEqual(r, { first: [true, 1], second: [false, 0] });
  });

  test('undo mid-stroke takes back that stroke and nothing else', async () => {
    await reset(400, 300);
    await drag(await at(20, 20), await at(60, 60));
    await cdp.mouse('mousePressed', ...await at(100, 100));
    await cdp.mouse('mouseMoved', ...await at(200, 200));
    await cdp.eval('undo();');
    await cdp.mouse('mouseReleased', ...await at(210, 210));
    const r = await cdp.eval(`
      const d = editors[0].ctx, v = activeVersion(), ink = (x, y) => d.getImageData(x, y, 1, 1).data[3] > 0;
      return { first: ink(20, 40), second: ink(100, 150), undo: v.undoStack.length };`);
    assert.deepEqual(r, { first: true, second: false, undo: 1 });
  });
});

describe('crop frame', () => {
  // Was: the frame followed the raw mouse movement, so on an image turned 90°
  // dragging a handle inwards moved a different edge, or the wrong way.
  test('a handle follows the cursor on a rotated image', async () => {
    await reset(400, 300);
    await cdp.eval('btnRotateCW.click();');
    await drag(await at(200, 0), await at(200, 100));
    const f = await cdp.eval('return editors[0].cropFrame;');
    assert.ok(Math.abs(f.y - 100) < 2 && Math.abs(f.h - 200) < 2, JSON.stringify(f));
    assert.deepEqual([f.x, f.w], [0, 400]);
  });

  // Was: handles scaled with the image, 2 px at 4K and huge on a small picture.
  test('its handles are the same size on screen at any zoom', async () => {
    for (const [w, h] of [[60, 40], [3840, 2160]]) {
      await reset(w, h);
      const r = await cdp.eval(`
        const box = document.querySelector('.crop-handle[data-dir="n"]').getBoundingClientRect();
        const image = editors[0].canvas.getBoundingClientRect();
        return { size: Math.round(box.width), off: Math.abs(box.top + box.height / 2 - image.top) };`);
      assert.equal(r.size, 10, `${w}x${h}`);
      assert.ok(r.off <= 2.5, `${w}x${h}: ${r.off}px off the edge`);
    }
  });

  // Was: switching tabs, or closing any other tab, reset the crop.
  test('it survives a tab switch and another tab closing', async () => {
    await reset(400, 300);
    await drag(await at(200, 0), await at(200, 100));
    await paste(200, 100);
    await paste(200, 100);
    const r = await cdp.eval(`
      const height = () => Math.round(editors[0].cropFrame.h);
      const other = height();
      switchFocusedEditorToVersion(0);
      const back = height();
      const ed = editors[0]; ed.zoom *= 2; ed.viewAdjusted = true; applyTransform(ed);
      const zoom = ed.zoom;
      closeVersion(2);
      return { other, back, closed: height(), zoomKept: ed.zoom === zoom };`);
    assert.deepEqual(r, { other: 100, back: 200, closed: 200, zoomKept: true });
  });
});

describe('tools', () => {
  // Was: one dab per mouse event, so a fast swipe left a dotted line.
  test('a fast erase leaves no gaps', async () => {
    await reset(400, 300, 'erase');
    await cdp.eval(`editors[0].ctx.fillStyle = '#f00'; editors[0].ctx.fillRect(0, 0, 400, 300);`);
    await drag(await at(50, 150), await at(350, 150));
    const left = await cdp.eval(`
      const d = editors[0].ctx.getImageData(50, 150, 300, 1).data;
      let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n;`);
    assert.equal(left, 0);
  });

  // Was: the box sat 7 px right of, and up to 50 px below, where the text landed.
  test('typed text lands where the box showed it', async () => {
    for (const size of ['14', '24', '64']) {
      await reset(800, 600, 'text');
      await cdp.eval(`textSizeSelect.value = '${size}'; textSizeSelect.dispatchEvent(new Event('change'));`);
      await drag(await at(300, 300));
      const r = await cdp.eval(`
        const ed = editors[0], input = ed.textInput, m = ed.zoom;
        const wrap = ed.canvas.getBoundingClientRect(), box = input.getBoundingClientRect();
        const cs = getComputedStyle(input);
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = cs.fontSize + ' "Segoe UI", system-ui, sans-serif';
        const tm = ctx.measureText('H');
        // The input centres its single line, so its baseline follows from the font's box.
        const inner = (box.height / m) - parseFloat(cs.borderTopWidth) * 2;
        const line = tm.fontBoundingBoxAscent + tm.fontBoundingBoxDescent;
        const shown = {
          x: (box.left - wrap.left) / m + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
          y: (box.top - wrap.top) / m + parseFloat(cs.borderTopWidth) + (inner - line) / 2 + tm.fontBoundingBoxAscent,
        };
        input.value = 'H'; commitText(ed);
        const d = ed.ctx.getImageData(0, 0, 800, 600).data;
        let x0 = 800, y1 = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 128) { const p = (i - 3) / 4; x0 = Math.min(x0, p % 800); y1 = Math.max(y1, (p / 800) | 0); }
        return { dx: x0 - shown.x, dy: y1 - shown.y };`);
      assert.ok(Math.abs(r.dx) < size / 6 + 2 && Math.abs(r.dy) < 3, `${size}: ${JSON.stringify(r)}`);
    }
    await cdp.eval(`textSizeSelect.value = '24'; textSizeSelect.dispatchEvent(new Event('change'));`);
  });

  test('the text box follows the cursor on a rotated image', async () => {
    await reset(400, 300, 'text');
    await cdp.eval('btnRotateCW.click();');
    await drag(await at(200, 150));
    const [x, y] = await cdp.eval(`
      const r = editors[0].textDragHandle.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];`);
    await drag([x, y], [x + 30, y], [x + 60, y]);
    const [nx, ny] = await cdp.eval(`
      const r = editors[0].textDragHandle.getBoundingClientRect(); editors[0].textInputWrapper.style.display = 'none';
      return [r.left + r.width / 2, r.top + r.height / 2];`);
    assert.ok(Math.abs(nx - x - 60) < 2 && Math.abs(ny - y) < 2, `moved ${nx - x}, ${ny - y}`);
  });

  test('the custom color popup opens at the current color', async () => {
    const html = await cdp.eval(`
      const page = new DOMParser().parseFromString(await (await fetch('/index.html')).text(), 'text/html');
      return [page.getElementById('color-picker-input').value, page.querySelector('.color-swatch.active').dataset.color];`);
    assert.equal(html[0], html[1]);
  });
});

describe('keyboard', () => {
  const press = (init) => cdp.eval(`
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...${JSON.stringify(init)} });
    document.body.dispatchEvent(e);
    await new Promise((r) => setTimeout(r, 60));
    return e.defaultPrevented;`);

  // Was: with Caps Lock on, Ctrl+C and Ctrl+S did nothing.
  test('Ctrl+C and Ctrl+S work with Caps Lock on', async () => {
    await reset();
    await press({ key: 'C', ctrlKey: true });
    await press({ key: 'S', ctrlKey: true });
    const cmds = await cdp.eval('return window.__mock.calls.map((c) => c.cmd);');
    assert.ok(cmds.includes('write_clipboard_image'), 'copy');
    assert.ok(cmds.includes('save_file'), 'save');
  });

  // Was: WebView2's own shortcuts were live, and a reload drops every tab.
  test('browser shortcuts cannot reload the page away', async () => {
    for (const init of [{ key: 'F5' }, { key: 'r', ctrlKey: true }, { key: 'R', ctrlKey: true, shiftKey: true }, { key: 'p', ctrlKey: true }]) {
      assert.equal(await press(init), true, JSON.stringify(init));
    }
    const typing = await cdp.eval(`
      const ed = editors[0]; ed.textInputWrapper.style.display = 'block'; ed.textInput.focus();
      const e = new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true });
      ed.textInput.dispatchEvent(e); ed.textInputWrapper.style.display = 'none';
      return e.defaultPrevented;`);
    assert.equal(typing, true, 'F5 while typing');
  });

  test('Escape closes an open menu', async () => {
    const open = await cdp.eval(`
      btnSettings.click();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return settingsMenu.classList.contains('open');`);
    assert.equal(open, false);
  });
});

describe('saving', () => {
  // Was: the path was given to whichever tab was in front when the dialog
  // closed, so that tab's next Save overwrote this image's file.
  test('Save As belongs to the image it was started on', async () => {
    await reset(400, 300);
    await paste(200, 100);
    const r = await cdp.eval(`
      let answer; window.__TAURI__.dialog.save = () => new Promise((r) => { answer = r; });
      const saving = saveAs();
      await new Promise((r) => setTimeout(r, 20));
      switchFocusedEditorToVersion(0);
      answer('C:/mock/second.png');
      await saving;
      window.__TAURI__.dialog.save = async () => window.__mock.dialogResult;
      return state.versions.map((v) => v.filePath);`);
    assert.deepEqual(r, [null, 'C:/mock/second.png']);
  });

  test('an annotated screenshot is autosaved whole; an untouched one is not', async () => {
    await reset(400, 300);
    await settle();
    assert.equal(await cdp.eval(`return window.__mock.callsTo('save_file').length;`), 0);
    await drag(await at(200, 0), await at(200, 100)); // crop: must not trim the autosave
    await drag(await at(50, 150), await at(300, 250));
    await settle();
    const r = await cdp.eval(`
      const [[path, url]] = Object.entries(window.__mock.files);
      const img = new Image(); img.src = url; await img.decode();
      return { path, size: [img.width, img.height] };`);
    assert.match(r.path, /^C:\/mock\/auto\/autosave_\d{8}_\d{6}_1\.png$/);
    assert.deepEqual(r.size, [400, 300]);
  });

  test('an opened file is never written to', async () => {
    await cdp.eval(`clearWorkspace(false); await autosaveQueue; window.__mock.reset();
      window.__mock.files['C:/pics/original.png'] = (() => { ${makeImageJS(300, 200)} })();
      window.__mock.dialogResult = ['C:/pics/original.png'];
      btnOpenFolder.click();
      await new Promise((r) => setTimeout(r, 200));`);
    await drag(await at(50, 50), await at(200, 150));
    await settle();
    const paths = await cdp.eval(`return window.__mock.callsTo('save_file').map((c) => c.args.filePath);`);
    assert.equal(paths.length, 1);
    assert.match(paths[0], /autosave_/);
  });

  // A dead network folder must not make the × button look broken.
  test('a stuck autosave cannot keep the window open', async () => {
    await reset(400, 300);
    await cdp.eval(`window.__mock.setHandler('save_file', () => new Promise(() => {}));`);
    await drag(await at(50, 50), await at(200, 150));
    const closed = await cdp.eval(`
      document.getElementById('titlebar-close').click();
      await new Promise((r) => setTimeout(r, 3500));
      return window.__mock.callsTo('window:close').length;`);
    assert.equal(closed, 1);
    await cdp.eval('window.__mock.reset(); autosaveQueue = Promise.resolve();');
  });

  // A held chord: one press, then the key repeats the OS sends.
  const holdCtrl = async (letter, repeats, { shift = false } = {}) => {
    const key = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: shift ? 10 : 2 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
    for (let i = 0; i < repeats; i++) await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', autoRepeat: true, ...key });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await settle();
  };

  // The key repeats used to get past the guard as native paste events: a held
  // Ctrl+V filled the tab strip.
  test('a held Ctrl+V pastes once', async () => {
    await reset(400, 300);
    await holdCtrl('v', 5);
    assert.equal(await cdp.eval('return state.versions.length;'), 2);
  });

  test('Ctrl+Shift+V pastes nothing', async () => {
    await reset(400, 300);
    await holdCtrl('v', 0, { shift: true });
    assert.equal(await cdp.eval('return state.versions.length;'), 1);
  });

  test('a held Ctrl+S saves once', async () => {
    await reset(400, 300);
    await holdCtrl('s', 5);
    assert.equal(await cdp.eval(`return window.__mock.callsTo('save_file').length;`), 1);
  });

  test('no page errors were raised by any of this', () => {
    assert.deepEqual(cdp.logs.filter((l) => l.startsWith('EXCEPTION')), []);
  });
});
