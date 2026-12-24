// The Compare colors tool: two picked pixels shown next to each other, kept per image.
//
//   node --test tests/compare.test.mjs      (part of: npm test)
import { test, before, beforeEach, after, describe } from 'node:test';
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

// 400x300: left half `left`, right half `right`, a transparent 40x40 block at 0,0.
const addImage = (left, right) => cdp.eval(`
  const c = document.createElement('canvas');
  c.width = 400; c.height = 300;
  const x = c.getContext('2d');
  x.fillStyle = '${left}'; x.fillRect(0, 0, 200, 300);
  x.fillStyle = '${right}'; x.fillRect(200, 0, 200, 300);
  x.clearRect(0, 0, 40, 40);
  await addImageFromDataURL(c.toDataURL('image/png'));
  await new Promise((r) => setTimeout(r, 120));`);

const tool = (name) => cdp.eval(`document.querySelector('[data-tool="${name}"]').click();`);
const settle = () => cdp.eval('await new Promise((r) => setTimeout(r, 120))');

const at = (px, py, pane = 0) => cdp.eval(`
  const ed = editors[${pane}];
  const m = new DOMMatrix(getComputedStyle(ed.canvasWrapper).transform);
  const p = m.transformPoint(new DOMPoint(${px} + 0.5, ${py} + 0.5));
  const r = ed.pane.getBoundingClientRect();
  return [r.left + p.x, r.top + p.y];`);

async function click(px, py, pane = 0) {
  const p = await at(px, py, pane);
  await cdp.mouse('mousePressed', ...p);
  await cdp.mouse('mouseReleased', ...p);
}

// What the panel and the image actually show.
const view = () => cdp.eval(`
  const letters = (ed) => ed.compareMarkers.filter((m) => getComputedStyle(m).display !== 'none').map((m) => m.dataset.letter).join('');
  return {
    open: getComputedStyle(pickPanel).display !== 'none' && getComputedStyle(compareView).display !== 'none',
    hex: compareValues.map((row) => row.querySelector('button').textContent),
    swatches: compareSwatches.map((s) => s.style.background),
    active: compareSwatches.findIndex((s) => s.getAttribute('aria-pressed') === 'true'),
    diff: compareDiff.hidden ? null : compareDiff.textContent,
    markers: editors.map(letters),
  };`);

beforeEach(async () => {
  await cdp.eval(`
    if (state.splitMode) setSplitMode(false);
    document.querySelector('[data-tool="rect"]').click();
    clearWorkspace(false);`);
  await addImage('#1e1e1e', '#252526');
  await tool('compare');
});

describe('picking', () => {
  test('two clicks fill A and B, touching, with the difference; nothing is drawn', async () => {
    await click(100, 100);
    assert.deepEqual((await view()).hex, ['#1e1e1e', '–']);
    await click(300, 100);
    assert.deepEqual(await view(), {
      open: true,
      hex: ['#1e1e1e', '#252526'],
      swatches: ['rgb(30, 30, 30)', 'rgb(37, 37, 38)'],
      active: 1,
      diff: 'Difference: R +7, G +7, B +8',
      markers: ['AB', ''],
    });
    const r = await cdp.eval(`
      const [a, b] = compareSwatches.map((s) => s.getBoundingClientRect());
      return { gap: b.left - a.right, undo: activeVersion().undoStack.length, modified: activeVersion().modified };`);
    assert.deepEqual(r, { gap: 0, undo: 0, modified: false });
  });

  test('later clicks change the chosen color only; a swatch click chooses', async () => {
    await click(100, 100);
    await click(300, 100);
    await click(100, 200);
    assert.deepEqual((await view()).hex, ['#1e1e1e', '#1e1e1e']);
    assert.equal((await view()).diff, 'Same color');
    await cdp.eval('compareSwatches[0].click()');
    await click(300, 200);
    const r = await view();
    assert.deepEqual([r.hex, r.active], [['#252526', '#1e1e1e'], 0]);
    assert.equal(r.diff, 'Difference: R −7, G −7, B −8');
  });

  test('the color follows a drag until release', async () => {
    await cdp.mouse('mousePressed', ...await at(100, 100));
    await cdp.mouse('mouseMoved', ...await at(300, 100));
    assert.deepEqual((await view()).hex, ['#252526', '–']);
    await cdp.mouse('mouseReleased', ...await at(300, 100));
    await cdp.mouse('mouseMoved', ...await at(100, 100), 'none');
    const r = await view();
    assert.deepEqual([r.hex, r.active], [['#252526', '–'], 1]);
  });

  test('a transparent pixel sets nothing and says so', async () => {
    await click(10, 10);
    assert.deepEqual((await view()).hex, ['–', '–']);
    assert.match(await cdp.eval('return toast.textContent'), /transparent/);
  });

  test('on an empty pane a drag starts no canvas', async () => {
    await cdp.eval('clearWorkspace(false)');
    await cdp.mouse('mousePressed', 300, 300);
    await cdp.mouse('mouseMoved', 400, 400);
    await cdp.mouse('mouseReleased', 400, 400);
    assert.equal(await cdp.eval('return state.versions.length'), 0);
  });
});

describe('closing and coming back', () => {
  const pair = { hex: ['#1e1e1e', '#252526'], markers: ['AB', ''] };
  const seen = async () => { const { hex, markers } = await view(); return { hex, markers }; };

  test('the button, X and Esc each close it, restore the tool, and keep the pair', async () => {
    await click(100, 100);
    await click(300, 100);
    for (const close of [
      `document.querySelector('[data-tool="compare"]').click()`,
      `document.getElementById('btn-compare-close').click()`,
      `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`,
    ]) {
      await cdp.eval(close);
      const closed = await view();
      assert.deepEqual([closed.open, closed.markers, await cdp.eval('return state.tool')], [false, ['', ''], 'rect']);
      await tool('compare');
      assert.deepEqual(await seen(), pair);
    }
  });

  test('values stay as picked when the image is drawn on in between', async () => {
    await click(100, 100);
    await click(300, 100);
    await tool('rect');
    await cdp.eval(`
      const ed = editors[0];
      ed.ctx.fillStyle = '#00cc44'; ed.ctx.fillRect(0, 0, 400, 300);
      markVersionChanged(ed);`);
    await tool('compare');
    assert.deepEqual(await seen(), pair);
  });

  test('each image has its own pair, also after a tab before it closes', async () => {
    await click(100, 100);
    await click(300, 100);
    await addImage('#ff0000', '#00ff00');
    assert.deepEqual(await seen(), { hex: ['–', '–'], markers: ['', ''] });
    await addImage('#0000ff', '#ffffff');
    await click(100, 100);
    await click(300, 100);
    await cdp.eval('switchFocusedEditorToVersion(0)');
    await settle();
    assert.deepEqual(await seen(), pair);
    await cdp.eval('closeVersion(1); switchFocusedEditorToVersion(1)');
    await settle();
    assert.deepEqual(await seen(), { hex: ['#0000ff', '#ffffff'], markers: ['AB', ''] });
  });

  test('split view compares two images', async () => {
    await addImage('#ff0000', '#00ff00');
    await cdp.eval('switchFocusedEditorToVersion(0); setSplitMode(true);');
    await settle();
    await click(100, 100, 0);
    await click(100, 100, 1);
    assert.deepEqual(await seen(), { hex: ['#1e1e1e', '#ff0000'], markers: ['A', 'B'] });
    await cdp.eval('setSplitMode(false)');
    await settle();
    assert.deepEqual((await seen()).hex, ['#1e1e1e', '#ff0000']);
  });

  test('a color goes with its image; clearing the workspace empties both', async () => {
    await click(100, 100);
    await click(300, 100);
    await tool('compare');
    await cdp.eval('clearWorkspace(false)');
    await tool('compare');
    assert.deepEqual(await seen(), { hex: ['–', '–'], markers: ['', ''] });
  });

  test('switching to the Color tool and back keeps both tools and the way out', async () => {
    await click(100, 100);
    await click(300, 100);
    await tool('pick');
    const color = await cdp.eval(`
      return [getComputedStyle(pickResult).display, getComputedStyle(compareView).display, editors[0].compareMarkers.every((m) => m.hidden)];`);
    assert.deepEqual(color, ['block', 'none', true]);
    await tool('compare');
    assert.deepEqual(await seen(), pair);
    await tool('compare');
    assert.equal(await cdp.eval('return state.tool'), 'rect');
  });
});

describe('panel', () => {
  test('the layout button stacks the swatches, still touching, and is remembered', async () => {
    const r = await cdp.eval(`
      btnCompareLayout.click();
      const [a, b] = compareSwatches.map((s) => s.getBoundingClientRect());
      const out = { gap: b.top - a.bottom, sameLeft: a.left === b.left, stored: localStorage.getItem('compareStacked') };
      btnCompareLayout.click();
      return { ...out, after: localStorage.getItem('compareStacked') };`);
    assert.deepEqual(r, { gap: 0, sameLeft: true, stored: '1', after: '' });
  });

  test('a value click copies it', async () => {
    await click(100, 100);
    const r = await cdp.eval(`
      let copied = null;
      document.execCommand = () => { copied = document.activeElement.value; return true; };
      compareValues[0].querySelectorAll('button')[1].click();
      delete document.execCommand;
      return copied;`);
    assert.equal(r, 'rgb(30, 30, 30)');
  });

  test('nothing is cut off: longest values, and the toolbar at the smallest window', async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 400, deviceScaleFactor: 1, mobile: false });
    await cdp.eval(`comparePair.slots = [0, 1].map(() => ({ versionId: activeVersion().id, x: 1, y: 1, rgb: [255, 255, 255] })); renderCompare();`);
    await settle();
    const r = await cdp.eval(`
      return { swatches: Math.max(0, document.getElementById('compare-swatches').getBoundingClientRect().bottom - pickPanel.getBoundingClientRect().bottom),
               panel: pickPanel.scrollWidth - pickPanel.clientWidth,
               toolbar: Math.max(0, btnCustomColor.getBoundingClientRect().right - document.documentElement.clientWidth) };`);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    assert.deepEqual(r, { swatches: 0, panel: 0, toolbar: 0 });
  });

  test('no page errors were raised by any of this', () => {
    assert.deepEqual(cdp.logs.filter((l) => l.startsWith('EXCEPTION')), []);
  });
});

// Set COMPARE_SHOT=<path prefix> to also write PNGs for a look.
test('screenshots', { skip: !process.env.COMPARE_SHOT }, async () => {
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(`${process.env.COMPARE_SHOT}-${name}.png`, Buffer.from(data, 'base64'));
  };
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 750, deviceScaleFactor: 1, mobile: false });
  await settle();
  await shot('empty');
  await click(100, 100);
  await click(300, 100);
  await shot('side');
  await cdp.eval('btnCompareLayout.click()');
  await shot('stacked');
  await cdp.eval('btnCompareLayout.click()');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 400, deviceScaleFactor: 1, mobile: false });
  await settle();
  await shot('small');
});
