// A page of a drawer app in headless Chrome: serves `src`, puts `head` first in the page, and hands back run / shot / close.
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

export const wait = ms => new Promise(ok => setTimeout(ok, ms));
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png' };

// `odd` answers anything a stub was not told about.
export const ODD = "const odd=()=>new Proxy(function(){},{get:(t,k)=>k==='then'?undefined:k===Symbol.toPrimitive?()=>'':odd(),apply:()=>Promise.resolve(null)});";

export async function openPage({ src, head = '', size: [width, height], settle = 1500 }) {
  const server = createServer((q, r) => {
    const path = decodeURIComponent(q.url.split('?')[0]);
    const file = join(src, path === '/' ? 'index.html' : path);
    if (!existsSync(file)) { r.writeHead(404); return r.end(); }
    let body = readFileSync(file);
    if (file.endsWith('index.html')) body = String(body).replace('<head>', () => `<head><script>${head}</script>`);
    r.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    r.end(body);
  }).listen(0);
  await new Promise(ok => server.on('listening', ok));
  const dir = mkdtempSync(join(tmpdir(), 'page-'));
  spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=0',
    `--user-data-dir=${dir}`, '--no-first-run', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 80 && !port; i++) { await wait(150); try { port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not yet */ } }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
  const page = await connect(target.webSocketDebuggerUrl);
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await page.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await wait(settle);
  return { ...page, close: async () => { page.send('Browser.close'); await wait(200); server.close(); } };
}

export async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise(ok => { ws.onopen = ok; });
  let n = 0;
  const open = new Map(), errors = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { open.get(d.id)?.(d.result ?? d); open.delete(d.id); }
    else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description?.slice(0, 260));
  };
  const send = (method, params = {}) => new Promise(ok => { open.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable');
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.slice(0, 400));
    return r.result?.value;
  };
  const box = (sel, pad = 4) => run(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:Math.max(0,b.x-${pad}),y:Math.max(0,b.y-${pad}),width:b.width+${2 * pad},height:b.height+${2 * pad}}})()`);
  const shot = async (file, sel, scale = 2) => {
    const clip = sel && { ...(await box(sel)), scale };
    writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png', ...(clip && { clip }) })).data, 'base64'));
  };
  return { send, run, shot, errors, end: () => ws.close() };
}

// Holds every slide at `ms`, says what moves, and names any scroller that is wider than itself just then.
export const HOLD = ms => `(()=>{const a=document.getAnimations().filter(a=>a.constructor.name==='Animation'&&a.effect.getTiming().duration<=300);
  a.forEach(x=>{x.pause();x.currentTime=${ms}});
  const wide=[...document.querySelectorAll('*')].filter(e=>/auto|scroll/.test(getComputedStyle(e).overflowX)&&e.clientWidth&&e.scrollWidth>e.clientWidth+1)
    .map(e=>(e.id||e.className||e.tagName)+' +'+(e.scrollWidth-e.clientWidth));
  return JSON.stringify({moving:a.map(x=>(x.effect.target.id||x.effect.target.className||x.effect.target.textContent.trim())+(x.effect.pseudoElement||'')),wide})})()`;
export const LET_GO = `document.getAnimations().forEach(x=>{if(x.constructor.name==='Animation')try{x.finish()}catch{x.cancel()}})`;
