// The Color tool: click a pixel or drag an area, read its colours in the panel.
//
//   node --test tests/color-pick.test.mjs      (part of: npm test)
//
// Gestures go through CDP mouse input, so the hit-testing, the pointer-to-pixel
// mapping and the panel are all exercised as shipped.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { startServer, launchBrowser, waitReady } from './harness.mjs';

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

// 400x300 of #1e1e1e, right quarter #252526, a red 40x40 block at 20,20 and one
// odd pixel at 200,150.
const load = () => cdp.eval(`
  document.querySelector('[data-tool="rect"]').click();
  clearWorkspace(false);
  const c = document.createElement('canvas');
  c.width = 400; c.height = 300;
  const x = c.getContext('2d');
  x.fillStyle = '#1e1e1e'; x.fillRect(0, 0, 400, 300);
  x.fillStyle = '#252526'; x.fillRect(300, 0, 100, 300);
  x.fillStyle = '#ff0000'; x.fillRect(20, 20, 40, 40);
  x.fillStyle = '#89abcd'; x.fillRect(200, 150, 1, 1);
  await addImageFromDataURL(c.toDataURL('image/png'));
  document.querySelector('[data-tool="pick"]').click();
`);

// Screen position of the centre of an image pixel, rotation included.
const at = (px, py) => cdp.eval(`
  const m = new DOMMatrix(getComputedStyle(editors[0].canvasWrapper).transform);
  const p = m.transformPoint(new DOMPoint(${px} + 0.5, ${py} + 0.5));
  const r = editors[0].pane.getBoundingClientRect();
  return [r.left + p.x, r.top + p.y];
`);

async function drag(from, to = from) {
  const a = await at(...from);
  const b = await at(...to);
  await cdp.mouse('mousePressed', ...a);
  if (to !== from) await cdp.mouse('mouseMoved', ...b);
  await cdp.mouse('mouseReleased', ...b);
  await cdp.eval('await new Promise((r) => setTimeout(r, 120))');
}

const panel = () => cdp.eval(`
  return {
    rect: pickSelection && pickSelection.rect,
    copies: [...document.querySelectorAll('.pick-row')].map((el) => el.dataset.copy),
    colors: [...document.querySelectorAll('.pick-color')].map((el) =>
      [el.dataset.copy, el.querySelector('.pick-share').textContent]),
    text: pickResult.innerText,
    undo: activeVersion()?.undoStack.length,
  };
`);

describe('color analysis maths', () => {
  const run = (js) => cdp.eval(`
    const px = (list) => new Uint8ClampedArray(list.flatMap(([n, ...c]) => Array(n).fill(c).flat()));
    ${js}`);

  test('average, range and shares are exact; close UI greys stay apart', async () => {
    const r = await run('return analyzePixels(px([[60, 30, 30, 30, 255], [40, 37, 37, 38, 255]]));');
    assert.deepEqual(r.avg, [33, 33, 33]);
    assert.deepEqual(r.min, [30, 30, 30]);
    assert.deepEqual(r.max, [37, 37, 38]);
    assert.deepEqual(r.colors.map((c) => [c.r, c.g, c.b, c.exact, c.share]),
      [[30, 30, 30, true, 0.6], [37, 37, 38, true, 0.4]]);
  });

  test('transparent pixels are reported, never averaged in', async () => {
    const r = await run(`return [analyzePixels(px([[3, 200, 100, 50, 255], [1, 0, 0, 0, 0]])),
                                 analyzePixels(px([[4, 0, 0, 0, 0]]))];`);
    assert.deepEqual(r[0].avg, [200, 100, 50]);
    assert.equal(r[0].transparent, 0.25);
    assert.equal(r[1].avg, null);
  });

  test('a smooth gradient is grouped, and shares still add up to 1', async () => {
    const r = await run(`
      const list = [];
      for (let i = 0; i < 256; i++) list.push([4, i, 0, 255 - i, 255]);
      return analyzePixels(px(list));`);
    assert.ok(r.colors.length > 1 && r.colors.length <= 8);
    assert.ok(r.colors.every((c) => !c.exact));
    const sum = r.colors.reduce((s, c) => s + c.share, r.otherShare);
    assert.ok(Math.abs(sum - 1) < 1e-9, `shares sum to ${sum}`);
  });

  test('a rare but single color is exact, not marked as a grouped average', async () => {
    const r = await run('return analyzePixels(px([[999, 30, 30, 30, 255], [1, 137, 171, 205, 255]])).colors;');
    assert.deepEqual(r[1], { r: 137, g: 171, b: 205, exact: true, share: 0.001 });
  });

  test('HSL matches known values', async () => {
    const r = await run('return [[255,0,0],[0,119,255],[128,128,128],[255,0,128]].map((c) => Object.values(rgbToHsl(...c)));');
    assert.deepEqual(r, [[0, 100, 50], [212, 100, 50], [0, 0, 50], [330, 100, 50]]);
  });
});

describe('picking', () => {
  test('a click reads exactly the pixel under the pointer and draws nothing', async () => {
    await load();
    await drag([200, 150]);
    const r = await panel();
    assert.deepEqual(r.rect, { x: 200, y: 150, w: 1, h: 1 });
    assert.deepEqual(r.copies, ['#89abcd', 'rgb(137, 171, 205)', 'hsl(210, 40%, 67%)']);
    assert.match(r.text, /Red\s*137 54%/);
    assert.equal(r.undo, 0, 'picking must not enter the undo history');
  });

  test('a drag reads the area, in either direction and past the image edge', async () => {
    await load();
    await drag([399, 299], [200, 200]);
    let r = await panel();
    assert.deepEqual(r.rect, { x: 200, y: 200, w: 200, h: 100 });
    assert.deepEqual(r.colors, [['#1e1e1e', '50.0%'], ['#252526', '50.0%']]);
    await drag([20, 20], [-30, -30]);
    r = await panel();
    assert.deepEqual(r.rect, { x: 0, y: 0, w: 21, h: 21 });
  });

  test('a pick lands on the right pixel in a rotated, zoomed view', async () => {
    await load();
    await cdp.eval(`
      const ed = editors[0];
      state.versions[ed.versionIndex].rotation = 30;
      ed.zoom *= 2; ed.panX -= 380; ed.panY -= 300; ed.viewAdjusted = true;
      applyTransform(ed);`);
    await drag([200, 150]);
    assert.equal((await panel()).copies[0], '#89abcd');
  });

  test('colors are read as shown: annotations and brightness included', async () => {
    await load();
    await cdp.eval(`
      const ed = editors[0];
      ed.ctx.fillStyle = '#00cc44'; ed.ctx.fillRect(100, 100, 50, 50);
      markVersionChanged(ed);`);
    await drag([120, 120]);
    assert.equal((await panel()).copies[0], '#00cc44');

    await drag([10, 200]);
    assert.equal((await panel()).copies[0], '#1e1e1e');
    // The open readout follows a later change without a new pick.
    const after = await cdp.eval(`
      const s = document.getElementById('brightness-slider');
      s.value = 200;
      s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 250));
      return document.querySelector('.pick-row').dataset.copy;`);
    assert.equal(after, '#3c3c3c');
  });

  test('hovering shows the pixel under the cursor before any click', async () => {
    await load();
    await cdp.mouse('mouseMoved', ...await at(30, 30), 'none');
    const r = await cdp.eval(`
      await new Promise((r) => setTimeout(r, 50));
      const mid = pickLoupe.getContext('2d').getImageData(49, 49, 1, 1).data;
      return { hex: pickLiveHex.textContent, pos: pickLivePos.textContent, mid: [...mid] };`);
    assert.deepEqual(r, { hex: '#ff0000', pos: 'x 30, y 30', mid: [255, 0, 0, 255] });
  });

  test('a large area is sampled and says so', async () => {
    await cdp.eval(`
      document.querySelector('[data-tool="rect"]').click();
      clearWorkspace(false);
      const c = document.createElement('canvas');
      c.width = 4000; c.height = 3000;
      const x = c.getContext('2d');
      x.fillStyle = '#102030'; x.fillRect(0, 0, 4000, 3000);
      x.fillStyle = '#f0e0d0'; x.fillRect(0, 0, 1000, 3000);
      await addImageFromDataURL(c.toDataURL('image/png'));
      document.querySelector('[data-tool="pick"]').click();`);
    await drag([0, 0], [3999, 2999]);
    const r = await panel();
    assert.deepEqual(r.colors, [['#102030', '75.0%'], ['#f0e0d0', '25.0%']]);
    assert.match(r.text, /1 pixel in 9/);
  });
});

describe('panel lifetime', () => {
  test('it takes room from the pane and gives it back', async () => {
    await load();
    const r = await cdp.eval(`
      const w = () => editors[0].pane.clientWidth;
      const open = w();
      document.querySelector('[data-tool="rect"]').click();
      const ed = editors[0];
      return { gained: w() - open, display: getComputedStyle(pickPanel).display,
               fits: Math.abs(ed.zoom - fitZoomFor(ed)) < 1e-9 };`);
    assert.deepEqual(r, { gained: 264, display: 'none', fits: true });
  });

  test('a second click on the Color button closes it and restores the previous tool', async () => {
    await load();
    const r = await cdp.eval(`
      const pick = document.querySelector('[data-tool="pick"]');
      const snap = () => [state.tool, pickPanel.hidden, document.body.classList.contains('picking'),
        [...document.querySelectorAll('.tool-btn.active')].map((b) => b.dataset.tool).join()];
      document.querySelector('[data-tool="circle"]').click();
      const seen = [];
      for (let i = 0; i < 4; i++) { pick.click(); seen.push(snap()); }
      return seen;`);
    const open = ['pick', false, true, 'pick'];
    const closed = ['circle', true, false, 'circle'];
    assert.deepEqual(r, [open, closed, open, closed]);
  });

  test('clearing the workspace drops the selection and its marker', async () => {
    await load();
    await drag([200, 150]);
    const r = await cdp.eval(`
      const before = editors[0].pickMarker.hidden;
      clearWorkspace(false);
      await new Promise((r) => setTimeout(r, 200));
      return { before, after: editors[0].pickMarker.hidden, sel: pickSelection, text: pickResult.innerText };`);
    assert.equal(r.before, false);
    assert.equal(r.after, true);
    assert.equal(r.sel, null);
    assert.match(r.text, /Click a pixel/);
  });

  // Click a copy control and return what would be copied, leaving the real
  // clipboard alone.
  const clickCopy = (selector) => cdp.eval(`
    let copied = null;
    document.execCommand = (cmd) => { copied = [cmd, document.activeElement.value]; return true; };
    document.querySelector('${selector}').click();
    delete document.execCommand;
    return { copied, toast: toast.textContent };`);

  test('a single value copies as shown', async () => {
    await load();
    await drag([200, 150]);
    assert.deepEqual(await clickCopy('.pick-row'), { copied: ['copy', '#89abcd'], toast: 'Copied #89abcd' });
  });

  test('Copy all on a pixel gives every value as text', async () => {
    await load();
    await drag([200, 150]);
    assert.deepEqual(await clickCopy('[data-copy-report="info"]'), {
      copied: ['copy', [
        'Pixel at x 200, y 150',
        'HEX: #89abcd', 'RGB: rgb(137, 171, 205)', 'HSL: hsl(210, 40%, 67%)', '',
        'Red: 137 (54%)', 'Green: 171 (67%)', 'Blue: 205 (80%)',
      ].join('\n')],
      toast: 'Copied color information',
    });
  });

  test('Copy all and Copy list on an area include ranges and shares', async () => {
    await load();
    await drag([200, 200], [399, 299]);
    const list = ['#1e1e1e  rgb(30, 30, 30)  50.0%', '#252526  rgb(37, 37, 38)  50.0%'];
    const all = await clickCopy('[data-copy-report="info"]');
    assert.equal(all.copied[1], [
      'Area 200 × 100 px at x 200, y 200', '', 'Average color',
      'HEX: #222222', 'RGB: rgb(34, 34, 34)', 'HSL: hsl(0, 0%, 13%)', '',
      'Red: 34 (13%), range 30–37', 'Green: 34 (13%), range 30–37', 'Blue: 34 (13%), range 30–38', '',
      'Main colors', ...list,
    ].join('\n'));
    assert.deepEqual(await clickCopy('[data-copy-report="palette"]'),
      { copied: ['copy', list.join('\n')], toast: 'Copied main colors' });
  });

  test('the longest values fit the panel, scrollbar included', async () => {
    await load();
    const r = await cdp.eval(`
      const a = analyzePixels(new Uint8ClampedArray([0, 119, 255, 255]));
      a.colors = Array(8).fill(a.colors[0]); a.avg = [255, 119, 119]; // hsl(0, 100%, 73%)
      pickResult.innerHTML = buildPickResultHTML({ x: 1000, y: 1000, w: 1000, h: 1000 }, 1, a);
      const row = document.querySelectorAll('.pick-row')[2];
      row.querySelector('.pick-mono').textContent = 'hsl(212, 100%, 50%)';
      return { scrolls: pickPanel.scrollHeight > pickPanel.clientHeight,
               over: [...pickPanel.querySelectorAll('.pick-row, .pick-color, .pick-head')].filter((el) => el.scrollWidth > el.clientWidth).length
                     + (pickPanel.scrollWidth > pickPanel.clientWidth) };`);
    assert.deepEqual(r, { scrolls: true, over: 0 });
  });

  test('no page errors were raised by any of this', async () => {
    assert.deepEqual(cdp.logs.filter((l) => l.startsWith('EXCEPTION')), []);
  });
});

test('a second click on the custom color square closes its popup', async () => {
  const at = await cdp.eval(`
    const r = colorPickerInput.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];`);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    await cdp.mouse('mousePressed', ...at);
    await cdp.mouse('mouseReleased', ...at);
    seen.push(await cdp.eval(`
      await new Promise((r) => setTimeout(r, 200));
      return colorPickerInput.matches(':open');`));
  }
  assert.deepEqual(seen, [true, false, true, false]);
});

// Set PICK_SHOT=<path prefix> to also write PNGs of the panel for a look.
test('screenshots', { skip: !process.env.PICK_SHOT }, async () => {
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(`${process.env.PICK_SHOT}-${name}.png`, Buffer.from(data, 'base64'));
  };
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 750, deviceScaleFactor: 1, mobile: false });
  await load();
  await drag([10, 10], [340, 180]);
  await cdp.mouse('mouseMoved', ...await at(58, 58), 'none');
  await shot('area');
  await drag([200, 150]);
  await shot('pixel');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 400, deviceScaleFactor: 1, mobile: false });
  await cdp.eval('await new Promise((r) => setTimeout(r, 200))');
  await shot('small');
});
