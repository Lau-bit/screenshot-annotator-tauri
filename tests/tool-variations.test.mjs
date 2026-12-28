// Right-click on a tool: the menu (src/tool-variations.js) and what each variation
// draws. VARIATION_SHOTS=<folder> also writes what they look like.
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

const reset = (settings = {}) => cdp.eval(`
  toolVariations.close(); clearWorkspace(false); await autosaveQueue; window.__mock.reset(); marks.clear();
  localStorage.setItem('annotator:anim:settle', '0');
  appSettings = normalizeAppSettings({ autoSaveEnabled: false, ...${JSON.stringify(settings)} }); applyAppSettingsInputs();
  window.__mock.clipboardImage = (() => { ${makeImageJS(400, 300, '#ffffff')} })();
  await pasteFromClipboard(); selectTool('rect'); document.querySelector('.color-swatch[title="Orange"]').click();`);
const middle = (selector) => cdp.eval(`const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];`);
const click = async (selector, button = 'left') => {
  const p = await middle(selector);
  await cdp.mouse('mousePressed', ...p, button);
  await cdp.mouse('mouseReleased', ...p, button);
};
// The way a user does it: right-click on the tool, click on the variation.
const choose = async (tool, variation) => {
  await click(`#toolbar [data-tool="${tool}"]`, 'right');
  await click(`#tool-menu [data-variation="${variation}"]`);
};
const drag = async (...points) => {
  const at = await cdp.eval(`const r = editors[0].canvas.getBoundingClientRect(), k = r.width / editors[0].canvas.width; return ${JSON.stringify(points)}.map(([x, y]) => [r.left + x * k, r.top + y * k]);`);
  await cdp.mouse('mousePressed', ...at[0]);
  for (const p of at.slice(1)) await cdp.mouse('mouseMoved', ...p);
  await cdp.mouse('mouseReleased', ...at.at(-1));
};
const alpha = (...points) => cdp.eval(`return ${JSON.stringify(points)}.map(([x, y]) => editors[0].ctx.getImageData(x, y, 1, 1).data[3]);`);
const undos = () => cdp.eval('return activeVersion().undoStack.length;');
async function shot(name) {
  if (!process.env.VARIATION_SHOTS) return;
  await new Promise((r) => setTimeout(r, 250));
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.VARIATION_SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
}

test('right-click lists the variations; a click picks one, selects the tool, shows its icon and is kept', async () => {
  await reset();
  await click('#toolbar [data-tool="circle"]', 'right');
  assert.deepEqual(await cdp.eval(`return [state.tool, toolVariations.isOpen(), [...document.querySelectorAll('#tool-menu span')].map((s) => s.textContent)];`),
    ['rect', true, ['Outline', 'Filled', 'Highlight']]);
  await click('#tool-menu [data-variation="filled"]');
  const r = await cdp.eval(`const b = document.querySelector('#toolbar [data-tool="circle"]');
    return { tool: state.tool, open: toolVariations.isOpen(), icon: b.querySelector('use').getAttribute('href'), name: b.getAttribute('aria-label'), kept: window.__mock.callsTo('set_settings').at(-1).args.data.toolVariations.circle };`);
  assert.deepEqual(r, { tool: 'circle', open: false, icon: '#tool-circle-filled', name: 'Circle: filled', kept: 'filled' });
  // As after a restart.
  await reset({ toolVariations: { circle: 'filled', rect: 'nonsense' } });
  assert.deepEqual(await cdp.eval("return [toolVariations.of('circle'), toolVariations.of('rect'), toolVariations.of('erase')];"), ['filled', 'outline', 'medium']);
});

test('the menu goes away on Esc, a press elsewhere, and by itself when another opens; arrows move in it', async () => {
  await reset();
  await click('#toolbar [data-tool="line"]', 'right');
  await cdp.key('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
  assert.equal(await cdp.eval('return document.activeElement.dataset.variation;'), 'arrow');
  await cdp.key('ArrowUp', { code: 'ArrowUp', keyCode: 38 });
  await cdp.key('ArrowUp', { code: 'ArrowUp', keyCode: 38 });
  assert.equal(await cdp.eval('return document.activeElement.dataset.variation;'), 'dashed');
  await cdp.key('Escape', { code: 'Escape', keyCode: 27 });
  assert.equal(await cdp.eval('return toolVariations.isOpen();'), false);
  await click('#toolbar [data-tool="line"]', 'right');
  await click('#toolbar [data-tool="text"]', 'right');
  assert.equal(await cdp.eval("return document.getElementById('tool-menu').getAttribute('aria-label');"), 'Text variations');
  await drag([50, 50], [90, 90]);
  assert.equal(await cdp.eval('return toolVariations.isOpen();'), false);
  await click('#toolbar [data-tool="pick"]', 'right');
  assert.equal(await cdp.eval('return toolVariations.isOpen();'), false);
});

test('rectangles: filled covers its box exactly, highlight is see-through, rounded has no corner', async () => {
  await reset();
  await drag([50, 50], [150, 150]);
  assert.deepEqual(await alpha([50, 50], [100, 100]), [255, 0]);
  await reset(); await choose('rect', 'filled');
  await drag([150, 150], [50, 50]);
  assert.deepEqual(await alpha([50, 50], [100, 100], [149, 149], [49, 100], [150, 100]), [255, 255, 255, 0, 0]);
  assert.equal(await undos(), 1);
  await reset(); await choose('rect', 'highlight');
  await drag([50, 50], [100, 80], [150, 150]);
  assert.deepEqual(await alpha([60, 60], [100, 100], [49, 100]), [102, 102, 0]);
  await reset(); await choose('rect', 'rounded');
  await drag([50, 50], [150, 150]);
  assert.deepEqual(await alpha([49, 49], [100, 50], [100, 100]), [0, 255, 0]);
});

test('circles: filled and highlight', async () => {
  await reset(); await choose('circle', 'filled');
  await drag([50, 50], [150, 150]);
  assert.deepEqual(await alpha([100, 100], [52, 52]), [255, 0]);
  await reset(); await choose('circle', 'highlight');
  await drag([50, 50], [150, 150]);
  assert.deepEqual(await alpha([100, 100]), [102]);
});

test('a click that fills nothing leaves no undo step', async () => {
  await reset(); await choose('rect', 'filled');
  await drag([50, 50]);
  await drag([50, 50], [50, 90]);
  assert.equal(await undos(), 0);
  assert.equal(await cdp.eval('return editors[0].isDrawing;'), false);
  await drag([50, 50], [90, 90]);
  assert.equal(await undos(), 1);
});

test('lines: the arrow points where the drag ended, dashes have gaps, Snap still holds', async () => {
  await reset(); await choose('line', 'arrow');
  await drag([50, 100], [200, 100]);
  // Head 24 long and 23 wide at 6 px: wide near its base, nothing past the point.
  assert.deepEqual((await alpha([182, 93], [193, 100], [203, 100], [60, 93], [100, 100])).map((a) => a > 200), [true, true, false, false, true]);
  await reset(); await choose('line', 'double');
  await drag([50, 100], [200, 100]);
  assert.deepEqual((await alpha([182, 93], [68, 93], [46, 100])).map((a) => a > 200), [true, true, false]);
  await reset(); await choose('line', 'dashed');
  await drag([50, 100], [350, 100]);
  const gaps = await cdp.eval('const d = editors[0].ctx.getImageData(50, 100, 300, 1).data; let n = 0; for (let i = 7; i < d.length; i += 4) if (d[i - 4] > 128 && d[i] <= 128) n++; return n;');
  assert.ok(gaps >= 9 && gaps <= 13, `${gaps} gaps`);
  await reset({ snapLines: true }); await choose('line', 'arrow');
  await drag([50, 100], [200, 110]);
  assert.deepEqual((await alpha([190, 100], [190, 110])).map((a) => a > 200), [true, false]);
});

test('a highlighter stroke is even where it crosses itself, and is one undo step', async () => {
  await reset(); await choose('draw', 'highlighter');
  await drag([50, 100], [200, 100], [200, 180], [120, 180], [120, 50]);
  assert.deepEqual(await alpha([80, 100], [120, 100], [200, 140], [80, 150]), [102, 102, 102, 0]);
  assert.equal(await undos(), 1);
  await cdp.eval('undo();');
  assert.deepEqual(await alpha([80, 100]), [0]);
  // The pen is as it was.
  await choose('draw', 'pen');
  await drag([50, 100], [200, 100]);
  assert.deepEqual(await alpha([100, 100]), [255]);
});

test('eraser sizes', async () => {
  for (const [size, radius] of [['small', 7], ['medium', 15], ['large', 40]]) {
    await reset(); await choose('rect', 'filled');
    await drag([20, 20], [380, 280]);
    await choose('erase', size);
    await drag([200, 150]);
    assert.deepEqual(await alpha([200 + radius - 2, 150], [200 + radius + 2, 150]), [0, 255], size);
  }
});

test('text: plain has no black edge, the box is filled and its text can be read', async () => {
  const write = async (variation, color = 'Orange') => {
    await reset(); await choose('text', variation);
    await cdp.eval(`document.querySelector('.color-swatch[title="${color}"]').click();
      const e = editors[0], r = e.canvas.getBoundingClientRect(), k = r.width / e.canvas.width;
      openTextInput(e, { clientX: r.left + 100 * k, clientY: r.top + 150 * k }); e.textInput.value = 'HHHH';
      window.typed = getComputedStyle(e.textInput).color; commitText(e);`);
    return cdp.eval(`const d = editors[0].ctx.getImageData(80, 110, 160, 60).data, seen = { black: 0, white: 0, solid: 0 };
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250) { seen.solid++; if (d[i] + d[i + 1] + d[i + 2] < 30) seen.black++; if (d[i] + d[i + 1] + d[i + 2] > 740) seen.white++; }
      return { ...seen, corner: editors[0].ctx.getImageData(98, 150, 1, 1).data[3], typed };`);
  };
  const [outlined, plain, orange, blue] = [await write('outlined'), await write('plain'), await write('box'), await write('box', 'Blue')];
  assert.ok(outlined.black > 0 && plain.black === 0 && plain.solid > 0, JSON.stringify([outlined, plain]));
  assert.ok(orange.corner === 255 && orange.black > 50 && orange.solid > plain.solid * 2, JSON.stringify(orange));
  assert.ok(blue.corner === 255 && blue.white + blue.black > 50, JSON.stringify(blue));
  assert.equal(orange.typed, 'rgb(0, 0, 0)');
});

test('every menu fits in the smallest window, and nothing raised an error', async () => {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 400, deviceScaleFactor: 1, mobile: false });
  await reset();
  const cut = await cdp.eval(`return Object.keys(toolVariations.ALL).filter((tool) => { toolVariations.open(tool); const r = document.getElementById('tool-menu').getBoundingClientRect(); toolVariations.close(); return r.left < 0 || r.right > innerWidth || r.bottom > innerHeight; });`);
  assert.deepEqual(cut, []);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  if (process.env.VARIATION_SHOTS) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 620, deviceScaleFactor: 1.25, mobile: false });
    await reset();
    await cdp.eval('strokeWidthSelect.value = "4"; appSettings.strokeWidth = 4;');
    let y = 20;
    for (const [tool, { list }] of Object.entries(await cdp.eval('return toolVariations.ALL;'))) {
      if (tool === 'erase' || tool === 'text') continue;
      let x = 15;
      for (const { id } of list) { await choose(tool, id); await drag([x, y], [x + 35, y + 20], [x + 70, y + 40]); x += 95; }
      y += 55;
    }
    let x = 15;
    for (const { id } of (await cdp.eval('return toolVariations.ALL;')).text.list) {
      await choose('text', id);
      await cdp.eval(`const e = editors[0]; e.textClickX = ${x}; e.textClickY = 270; e.textInput.value = 'Sample'; commitText(e);`); x += 110;
    }
    for (const tool of ['rect', 'line', 'draw', 'circle', 'text', 'erase']) { await click(`#toolbar [data-tool="${tool}"]`, 'right'); await shot(`menu-${tool}`); }
  }
  assert.deepEqual(cdp.logs.filter((l) => l.startsWith('EXCEPTION')), []);
});
