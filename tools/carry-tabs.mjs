// Carries the open tabs of Screenshot Annotator over a restart, losslessly: base image, drawing layer, undo and redo steps.
//   node tools/carry-tabs.mjs export <port> <file>    reads the open app; only writes the canvas in front into its own tab, as a tab switch does
//   node tools/carry-tabs.mjs import <port> <file>    puts them into a freshly started one
//   node tools/carry-tabs.mjs try <file>              imports into a headless page of the current source instead
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from './page.mjs';

const [mode, a, b] = process.argv.slice(2);
const file = b ?? a;

const PACK = `
  const b64 = async (bytes) => { const url = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(new Blob([bytes])); }); return url.slice(url.indexOf(',') + 1); };
  const hash = async (d) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', d.data))].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
  const pack = async (d) => ({ w: d.width, h: d.height, hash: await hash(d), gz: await b64(await new Response(new Blob([d.data]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()) });
  const unpack = async (o) => new ImageData(new Uint8ClampedArray(await new Response(new Blob([Uint8Array.from(atob(o.gz), (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()), o.w, o.h);
  const step = async (s) => ({ ...s, image: await pack(s.image) });
  const unstep = async (s) => ({ ...s, image: await unpack(s.image) });
  const all = (list, f) => Promise.all(list.map(f));`;
const SUMS = `(async () => {${PACK} return JSON.stringify(await all(state.versions, async (v) => ({ name: v.name, base: await hash(v.baseImageData), annot: await hash(v.annotationData),
  undo: await all(v.undoStack, (s) => hash(s.image)), redo: await all(v.redoStack, (s) => hash(s.image)), look: [v.brightness, v.contrast, v.rotation, v.modified, v.autosaveName] }))); })()`;

async function live(port) {
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.title === 'Screenshot Annotator');
  return connect(target.webSocketDebuggerUrl);
}

async function put(run, saved) {
  await run('window.__carried = []; 0');
  for (const tab of saved.tabs) {
    await run(`(async () => {${PACK} const d = ${JSON.stringify(tab)};
      const v = makeVersion(await unpack(d.base), await unpack(d.annot), d.plain.filePath);
      Object.assign(v, d.plain, { undoStack: await all(d.undo, unstep), redoStack: await all(d.redo, unstep) });
      window.__carried.push(v); return 0; })()`);
  }
  await run(`(() => { state.versions.splice(0, state.versions.length, ...window.__carried); delete window.__carried;
    const editor = editors[0]; focusEditor(editor); editor.versionIndex = ${saved.active}; state.activeVersion = ${saved.active};
    loadVersionToEditor(editor, state.versions[${saved.active}], { fit: true }); renderTabs(); updateActiveControls(); checkClipboard(); return 0; })()`);
  const now = JSON.parse(await run(SUMS));
  const same = JSON.stringify(now) === JSON.stringify(saved.sums);
  console.log(same ? 'every pixel and undo step is the same' : 'DIFFERENT', '| tabs:', await run(`[...document.querySelectorAll('.tab')].map((t) => t.firstChild.textContent + (t.classList.contains('active') ? '*' : '')).join(' ')`));
  if (!same) console.log(JSON.stringify(saved.sums), '\n', JSON.stringify(now));
}

if (mode === 'export') {
  const page = await live(a);
  await page.run('saveVisibleEditorsToVersions(); 0');
  const count = await page.run('state.versions.length');
  const tabs = [];
  for (let i = 0; i < count; i++) {
    tabs.push(JSON.parse(await page.run(`(async () => {${PACK} const v = state.versions[${i}];
      const plain = Object.fromEntries(Object.entries(v).filter(([k, x]) => k !== 'id' && (x === null || typeof x !== 'object' || k === 'cropFrame' || k === 'copied')));
      return JSON.stringify({ plain, base: await pack(v.baseImageData), annot: await pack(v.annotationData), undo: await all(v.undoStack, step), redo: await all(v.redoStack, step) }); })()`)));
  }
  const saved = { active: await page.run('state.activeVersion'), sums: JSON.parse(await page.run(SUMS)), tabs };
  writeFileSync(file, JSON.stringify(saved));
  console.log(`${count} tabs, ${(JSON.stringify(saved).length / 1e6).toFixed(1)} MB, in front: ${saved.active + 1}`);
  console.log(tabs.map((t) => `${t.plain.name}: ${t.base.w}x${t.base.h}, ${t.undo.length} undo, ${t.plain.autosaveName}`).join('\n'));
} else if (mode === 'import') {
  const page = await live(a);
  await put(page.run, JSON.parse(readFileSync(file, 'utf8')));
} else {
  const H = await import('../tests/harness.mjs');
  const started = await H.startServer();
  const { cdp, close } = await H.launchBrowser({ url: `http://127.0.0.1:${started.port}/` });
  await H.waitReady(cdp);
  await put((expression) => cdp.eval(`return await (${expression.replace(/; 0$/, '').replace(/^window\.__carried = \[\]$/, '(window.__carried = [], 0)')})`), JSON.parse(readFileSync(file, 'utf8')));
  await cdp.eval('undo();');
  console.log('undo still works:', await cdp.eval('return state.versions[activeEditor().versionIndex].undoStack.length;'), 'steps left');
  await close(); started.server.close();
}
setTimeout(() => process.exit(0), 200);
