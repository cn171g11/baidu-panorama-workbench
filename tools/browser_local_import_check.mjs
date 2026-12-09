#!/usr/bin/env node
/** Real offline Chromium regression. No build, dependencies, network service or daily profile needed.
 * node tools/browser_local_import_check.mjs
 * node tools/browser_local_import_check.mjs --file path/to/export.json --expect-rows 37855
 * --baseline expects the original preview + unsupported customCoordinates error, not a fixed page.
 * --crs is the test UI choice, not a claim about an external file's actual coordinate system.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { startServer } from './serve.mjs';

const { values: opt } = parseArgs({ options: {
  file: { type: 'string' }, 'expect-rows': { type: 'string' }, count: { type: 'string' },
  'site-root': { type: 'string', default: fileURLToPath(new URL('../', import.meta.url)) }, browser: { type: 'string' },
  crs: { type: 'string', default: 'BD-09' }, baseline: { type: 'boolean' }, 'suppress-preview-layout': { type: 'boolean' }, report: { type: 'string' },
  'timeout-ms': { type: 'string', default: '90000' }, 'max-selection-gap-ms': { type: 'string', default: '250' }, help: { type: 'boolean', short: 'h' },
} });
if (opt.help) {
  console.log(`Usage: node tools/browser_local_import_check.mjs [--count 37855 | --file INPUT.json --expect-rows N]
  [--site-root DIR] [--crs BD-09|GCJ-02|WGS84] [--browser CHROMIUM] [--baseline [--suppress-preview-layout]]
  [--timeout-ms 90000] [--max-selection-gap-ms 250] [--report NEW_FILE.json]
Default: deterministic customCoordinates fixture, three-second selection probe, import/reload, invalid row, cancellation.
--baseline observes the old freeze; --suppress-preview-layout isolates its downstream parser error.
The HTTP root never contains the input, and a report path is created only if absent.`);
  process.exit(0);
}
const integer = (s, label) => { const n = Number(s); assert(Number.isSafeInteger(n) && n > 0, `Invalid ${label}`); return n; };
assert(!opt.file || (opt['expect-rows'] && !opt.count), '--file requires --expect-rows and cannot use --count');
assert(opt.file || !opt['expect-rows'], '--expect-rows is for external input');
assert(['BD-09', 'GCJ-02', 'WGS84'].includes(opt.crs), 'Invalid CRS');
const rows = integer(opt.file ? opt['expect-rows'] : opt.count ?? '37855', 'row count');
const deadline = Date.now() + integer(opt['timeout-ms'], 'time limit');
const remaining = (max = Infinity) => Math.max(1, Math.min(max, deadline - Date.now()));
const maxGap = integer(opt['max-selection-gap-ms'], 'selection time budget');
const report = { passed: false, mode: opt.baseline ? 'old-behavior' : 'regression', input: opt.file ? 'external' : 'synthetic customCoordinates', expectedRows: rows, crsSelection: opt.crs, http: { localReads: 0, nonReadRequests: 0 }, exceptions: [], dialogs: [], checks: {} };
const exists = f => access(f).then(() => true, () => false);
const hash = async f => createHash('sha256').update(await readFile(f)).digest('hex');
async function within(p, ms, reason) {
  let timer;
  try { return await Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(Error(reason)), ms); })]); }
  finally { clearTimeout(timer); }
}
async function until(probe, label, max = 20000) {
  const end = Date.now() + remaining(max);
  do { const value = await probe(); if (value) return value; await delay(60); } while (Date.now() < end);
  throw Error(`Timed out: ${label}`);
}
async function browserPath() {
  const explicit = opt.browser || process.env.BROWSER_PATH;
  if (explicit) { await access(explicit); return explicit; }
  for (const f of ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (await exists(f)) return f;
  throw Error('Set BROWSER_PATH to a Chromium/Edge/Chrome executable');
}

let temp, web, browser, exited, socket, sample, fileNode, lastUI, phase = 'setup';
let next = 0, acceptDialog = true;
const pending = new Map();
function send(method, params = {}, ms = remaining(15000)) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout at ${phase}: ${method} (${ms} ms)`)); }, ms);
    pending.set(id, { resolve, reject, timer });
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
const click = async id => assert(await evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.disabled)return false;e.click();return true;})()`), `Unavailable control: ${id}`);
const localCount = () => evaluate('window.__BAIDU_WORKBENCH__?.getState().localCount');
const status = () => evaluate(`(()=>{const e=document.getElementById('import-message');return {text:e.textContent,error:e.classList.contains('error'),success:e.classList.contains('success'),count:window.__BAIDU_WORKBENCH__.getState().localCount};})()`);
const settledPaint = () => evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,90))))');
async function attach() {
  const profile = path.join(temp, 'profile'); await mkdir(profile);
  // Dummy proxy + DNS denylist independently stop external Chromium traffic, including workers.
  browser = spawn(await browserPath(), ['--headless=new', '--enable-automation', '--disable-gpu', '--disable-extensions', '--disable-sync', '--disable-breakpad', '--disable-background-networking', '--no-first-run', '--no-default-browser-check', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
  let spawnError;
  browser.once('error', e => { spawnError = e; });
  exited = new Promise(resolve => browser.once('close', resolve));
  const port = await until(async () => {
    if (spawnError) throw spawnError;
    if (browser.exitCode !== null) throw Error(`Chromium startup exited (${browser.exitCode})`);
    try { return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).match(/^\d+/)?.[0]; } catch { return false; }
  }, 'isolated Chromium startup');
  const info = async route => (await fetch(`http://127.0.0.1:${port}/json/${route}`, { signal: AbortSignal.timeout(remaining(3000)) })).json();
  report.browser = (await info('version')).Browser;
  const tab = (await info('list')).find(t => t.type === 'page'); assert(tab, 'Test tab missing');
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await within(new Promise((ok, no) => { socket.addEventListener('open', ok, { once: true }); socket.addEventListener('error', no, { once: true }); }), remaining(5000), 'CDP socket unavailable');
  socket.addEventListener('close', () => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(Error('Isolated browser disconnected')); } pending.clear(); });
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const p = pending.get(m.id); if (!p) return;
      clearTimeout(p.timer); pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); return;
    }
    if (m.method === 'Runtime.exceptionThrown') report.exceptions.push(m.params.exceptionDetails.text);
    if (m.method === 'Runtime.bindingCalled' && m.params.name === '__importProbe') {
      lastUI = JSON.parse(m.params.payload);
      // Collected before the next paint: even a subsequently wedged tab yields DOM evidence.
      if (phase === 'selection' && lastUI.message && !report.checks.fileSelected) report.checks.fileSelected = lastUI;
    }
    if (m.method === 'Page.javascriptDialogOpening') {
      const accept = acceptDialog && m.params.type === 'confirm'; report.dialogs.push({ type: m.params.type, accept, phase });
      void send('Page.handleJavaScriptDialog', { accept }).catch(() => {});
    }
  });
  await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
  await send('Runtime.addBinding', { name: '__importProbe' });
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 850, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__BAIDU_BLUE_DOTS_DISABLED__=true; // unrelated national blue-dot downloads only
    let last=performance.now(), max=0, n=0, start=last, long=0;
    setInterval(()=>{const t=performance.now();max=Math.max(max,t-last);last=t;n++;},40);
    if(PerformanceObserver.supportedEntryTypes.includes('longtask'))new PerformanceObserver(list=>{for(const e of list.getEntries())if(e.startTime>=start)long=Math.max(long,e.duration);}).observe({entryTypes:['longtask']});
    window.__resetImportPulse=()=>{last=start=performance.now();max=n=long=0;};
    window.__getImportPulse=()=>({intervalMs:40,samples:n,maxGapMs:Math.round(Math.max(max,performance.now()-last)),longestTaskMs:Math.round(long),elapsedMs:Math.round(performance.now()-start)});
    addEventListener('DOMContentLoaded',()=>{const g=id=>document.getElementById(id),m=g('import-message');
      new MutationObserver(()=>window.__importProbe(JSON.stringify({message:m.textContent.slice(0,240),textareaChars:g('import-text').textLength,checked:g('confirm-baidu').checked,selectedBytes:g('import-file').files[0]?.size??null}))).observe(m,{childList:true,characterData:true,subtree:true});
    },{once:true});
  })();` });
}
async function closeBrowser() {
  if (!browser?.pid) return;
  if (socket?.readyState === WebSocket.OPEN) await send('Browser.close', {}, 1000).catch(() => {});
  if (!await Promise.race([exited.then(() => true), delay(1500, false)])) {
    // Only the new browser tree/group, never another session or a browser by name.
    if (process.platform === 'win32') {
      const k = spawn('taskkill.exe', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      await within(new Promise((ok, no) => { k.once('error', no); k.once('close', ok); }), 5000, 'Browser-tree cleanup timed out');
    } else { try { process.kill(-browser.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } }
    await within(exited, 5000, 'Isolated browser did not exit');
  }
  socket?.close();
}
async function setup() {
  temp = await mkdtemp(path.join(os.tmpdir(), 'baidu-local-import-e2e-'));
  const site = path.join(temp, 'site'), viewer = path.join(site, 'city-viewer'), source = path.resolve(opt['site-root'], 'city-viewer');
  await mkdir(path.join(viewer, 'data'), { recursive: true });
  // Copy only whitelisted app assets. The external input is never put under the server root.
  for (const name of ['index.html', 'js', 'css', 'vendor', 'assets']) await cp(path.join(source, name), path.join(viewer, name), { recursive: true, filter: p => !/\.tmp$/i.test(p) });
  report.appSha256 = {};
  for (const name of ['app.js', 'metadata.js', 'local-import-worker.js', 'local-row-storage.js']) {
    const f = path.join(viewer, 'js', name); if (await exists(f)) report.appSha256[name] = await hash(f);
  }
  await cp(path.resolve(opt['site-root'], 'favicon.svg'), path.join(site, 'favicon.svg'));
  await writeFile(path.join(viewer, 'data', 'catalog.json'), JSON.stringify({ schemaVersion: 1, provider: 'baidu', coordinateSystem: 'BD-09', updatedAt: null, total: 0, collections: [] }));
  if (opt.file) sample = path.resolve(opt.file);
  else {
    sample = path.join(temp, 'synthetic-streetview-points.json');
    const points = Array.from({ length: rows }, (_, i) => ({ panoId: 'synthetic-' + String(i).padStart(8, '0'), links: [], lng: 116.3 + (i % 401) / 4000, lat: 39.8 + Math.floor(i / 401) / 4000, heading: i === rows - 1 ? 360 : i % 360, pitch: -0.271, zoom: 0, source: 'baidu', date: '20210811' }));
    await writeFile(sample, JSON.stringify({ name: 'Synthetic only', customCoordinates: points }, null, 2), { flag: 'wx' });
  }
  assert((await stat(sample)).isFile()); report.inputBytes = (await stat(sample)).size; report.sha256 = await hash(sample);
  web = await startServer({ root: site, host: '127.0.0.1', port: 0, base: '/import-regression/' });
  web.server.prependListener('request', (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; worker-src 'self' blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'");
    if (['GET', 'HEAD'].includes(req.method)) report.http.localReads++; else report.http.nonReadRequests++;
  });
  await attach(); await send('Page.navigate', { url: new URL('city-viewer/', web.url).href });
  await until(() => evaluate('Boolean(window.__BAIDU_WORKBENCH__?.getState().ready)'), 'viewer ready');
  assert.equal(await localCount(), 0, 'Temporary profile must start empty');
  assert.equal(await evaluate("document.querySelector('#import-title').textContent"), '导入百度元数据');
  await evaluate("(()=>{const e=document.getElementById('basemap-select');e.value='none';e.dispatchEvent(new Event('change',{bubbles:true}));})()");
  const { root } = await send('DOM.getDocument');
  fileNode = (await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#import-file' })).nodeId;
  assert(fileNode, 'File input not found');
}
// A new navigation must really create a new document, not momentarily pass against the old state.
async function reloadCount(expected) {
  const old = await evaluate('performance.timeOrigin');
  await send('Page.reload', { ignoreCache: true });
  const n = await until(async () => {
    try { return await evaluate(`performance.timeOrigin!==${old} && window.__BAIDU_WORKBENCH__?.getState().ready && {n:window.__BAIDU_WORKBENCH__.getState().localCount}`); }
    catch (e) { if (/context|navigat/i.test(e.message)) return false; throw e; }
  }, 'new document and persisted records');
  assert.equal(n.n, expected, 'Unexpected persisted count in the new document');
  return n.n;
}
async function paste(points) {
  await click('open-import');
  await evaluate(`(()=>{const g=id=>document.getElementById(id),t=g('import-text');t.value=${JSON.stringify(JSON.stringify({ customCoordinates: points }))};t.dispatchEvent(new Event('input',{bubbles:true}));g('import-format').value='json';if(!g('confirm-baidu').checked)g('confirm-baidu').click();})()`);
}
const fixturePoint = (id, lng = 116.42) => ({ panoId: id, links: [], lng, lat: 39.91, heading: 150, pitch: 0, zoom: 0, source: 'baidu', date: '20210811' });

// Native read-only locks keep the application's real write transaction queued until cancellation.
// We only observe the native transaction constructor/result, without replacing the storage functions,
// fabricating an error, changing the imported file, or intercepting a request/commit.
async function holdImportStore() {
  await evaluate(`(async()=>{
    const list=await indexedDB.databases();if(!list.length)throw Error('No IndexedDB found after saving the large/valid import');
    const p=window.__saveProbe={records:[], dbs:[], blocking:true};
    const native=IDBDatabase.prototype.transaction;
    for(const {name} of list){
      const db=await new Promise((ok,no)=>{const r=indexedDB.open(name);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
      const stores=[...db.objectStoreNames];if(!stores.length){db.close();continue;}
      const tx=native.call(db,stores,'readonly'),store=tx.objectStore(stores[0]);p.dbs.push(db);
      const spin=()=>{if(p.blocking)store.count('__local_import_probe_never_writes__').onsuccess=spin;};spin();
    }
    if(!p.dbs.length)throw Error('No IndexedDB object stores found');
    IDBDatabase.prototype.transaction=function(...args){
      const tx=Reflect.apply(native,this,args);
      if(tx.mode==='readwrite'){
        const e={state:'pending'};p.records.push(e);
        tx.addEventListener('complete',()=>e.state='complete');tx.addEventListener('abort',()=>e.state='aborted');
      }
      return tx;
    };
    p.release=()=>{p.blocking=false;IDBDatabase.prototype.transaction=native;for(const db of p.dbs)db.close();};
  })()`);
}
// Verify sample contents via search/list/details after a real reload; never put coordinates/IDs in a report.
async function verifySamples() {
  if (report.inputBytes > 64 * 1024 * 1024) return; // don’t duplicate an arbitrary large file in the runner
  let points;
  try { points = JSON.parse(await readFile(sample, 'utf8')).customCoordinates; } catch { return; } // optional for CSV/JSONL
  if (!Array.isArray(points) || !points.length) return;
  const fixtures = [...new Set([points[0], points.at(-1), points.find(p => p.heading === 360)].filter(Boolean))];
  points = null;
  await click('toggle-list');
  let checked = 0, checked360 = 0;
  for (const p of fixtures) {
    if (typeof p.panoId !== 'string') continue;
    await evaluate(`(()=>{const q=document.getElementById('search-input');q.value=${JSON.stringify(p.panoId)};q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until(() => evaluate(`(()=>{const e=[...document.querySelectorAll('#record-rows .row-secondary')].find(e=>e.textContent===${JSON.stringify(p.panoId)});if(!e)return false;e.closest('button').click();return true;})()`), 'sample found in real list');
    const valid = await evaluate(`(()=>{const p=${JSON.stringify({ id: p.panoId, lng: p.lng, lat: p.lat, date: p.date, heading: p.heading, zoom: p.zoom, pitch: p.pitch })};
      const fields=Object.fromEntries([...document.querySelectorAll('#detail-panel .detail-line')].map(e=>[e.firstElementChild.textContent,e.lastElementChild.textContent]));
      const iso=typeof p.date==='string' && /^\\d{8}$/.test(p.date)?p.date.slice(0,4)+'-'+p.date.slice(4,6)+'-'+p.date.slice(6):null;
      return fields.panoid===p.id && (!iso || fields['采集日期']===iso && fields['日期来源']==='源文件明确日期') &&
        (${JSON.stringify(opt.crs)}!=='BD-09' || fields['坐标（BD-09）']===p.lng+', '+p.lat) &&
        (!Number.isFinite(p.heading) || Number(fields['方向'])===(p.heading===360?0:p.heading)) &&
        (!Number.isFinite(p.zoom) || Number(fields['缩放级别'])===p.zoom) && (!Number.isFinite(p.pitch) || Number(fields['俯仰角'])===p.pitch);
    })()`);
    assert(valid, 'Persisted sample detail differs from source fields/declared test CRS');
    checked++; if(p.heading===360)checked360++;
  }
  await evaluate("(()=>{const q=document.getElementById('search-input');q.value='';q.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await click('close-list'); report.checks.persistedSamples = { checked, included360: checked360 };
}
async function extraChecks() {
  // A whole-file replay must not inflate the dataset (whether policy skips it or visibly rejects it).
  phase = 'repeat'; await click('open-import');
  const { root } = await send('DOM.getDocument'), { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#import-file' });
  await send('DOM.setFileInputFiles', { files: [sample], nodeId });
  await evaluate(`(()=>{const g=id=>document.getElementById(id);g('coordinate-system').value=${JSON.stringify(opt.crs)};if(!g('confirm-baidu').checked)g('confirm-baidu').click();})()`);
  await click('confirm-import');
  const repeat = await until(async () => { const s=await status(); return (s.error || s.success) && s; }, 'repeat result', remaining());
  assert.equal(repeat.count, rows, 'Repeated import inflated local count');
  if(repeat.error) { assert.match(repeat.text, /重复|duplicate/i); await click('cancel-import'); }
  else await until(() => evaluate("!document.getElementById('import-dialog').open"), 'repeat success closes');
  // 重复整档必须如实报 0 新增，而不是把全量重复当作“本次新增”。
  if(!repeat.error) assert.match(repeat.text, /本次新增：0 条|都已存在/, 'Repeated import must report zero additions: ' + repeat.text);
  report.checks.repeat = { rows: repeat.count, result: repeat.error ? 'rejected duplicate' : 'no net increase', message: repeat.text };

  phase = 'malformed'; await paste([fixturePoint('e2e-valid-prefix'), fixturePoint('e2e-invalid-longitude', 999)]); await click('confirm-import');
  const invalid = await until(async () => { const s=await status(); return (s.error || s.success) && s; }, 'invalid second row');
  assert(invalid.error && /(?:row\s*2\b|第\s*2\s*(?:行|条))/i.test(invalid.text), 'Validation error must point to record 2: ' + invalid.text);
  assert.equal(invalid.count, rows, 'Valid prefix of a bad batch was saved');
  report.checks.invalidRow = { error: invalid.text, persisted: await reloadCount(rows) };

  phase = 'cancel-save'; await paste([fixturePoint('e2e-new-row-to-cancel')]); await holdImportStore();
  try {
    await click('confirm-import');
    await until(() => evaluate(`window.__saveProbe.records.some(r=>r.state==='pending')`), 'real save transaction starts before cancel', 12000);
    await click('cancel-import');
  } finally { await evaluate('window.__saveProbe.release()'); }
  const writes = await until(() => evaluate(`(()=>{const a=window.__saveProbe.records;return a.length && a.every(r=>r.state!=='pending') && a.map(r=>r.state);})()`), 'settle all observed native saves');
  await settledPaint(); assert.equal(await localCount(), rows, 'Canceled input still changed live rows');
  report.checks.cancelSave = { nativeWriteTransactions: writes, live: rows, persisted: await reloadCount(rows) };
  assert(writes.includes('aborted') && !writes.includes('complete'), 'Canceled write committed or was not aborted');
}
async function run() {
  await setup(); phase = 'selection'; await click('open-import');
  if (opt['suppress-preview-layout']) {
    assert(opt.baseline, '--suppress-preview-layout is only a diagnostic control for a broken baseline');
    await evaluate("document.getElementById('import-text').style.display='none'");
    report.layoutControl = 'Only textarea layout is hidden by test CSS; assignment, change, confirm, parser and persistence are unmodified';
  }
  assert.equal(await evaluate("document.getElementById('import-text').textLength"), 0);
  await settledPaint(); // Coordinate/basemap/dialog setup is outside the measurement.
  await evaluate(`(()=>{const c=document.getElementById('coordinate-system');c.value=${JSON.stringify(opt.crs)};c.dispatchEvent(new Event('change',{bubbles:true}));window.__resetImportPulse();})()`);
  await send('DOM.setFileInputFiles', { files: [sample], nodeId: fileNode });
  await until(() => lastUI?.message && lastUI.selectedBytes === report.inputBytes && lastUI, 'file selection feedback');
  assert.equal(report.checks.fileSelected.checked, false, 'Selecting a file cannot confirm source for the user');
  if (opt.baseline) assert(report.checks.fileSelected.textareaChars > 0, 'Old textarea behavior not reproduced');
  else assert.equal(report.checks.fileSelected.textareaChars, 0, 'File payload copied into paste textarea');
  const paintStart = performance.now();
  try { await settledPaint(); }
  catch(e) {
    const waitedMs = Math.round(performance.now()-paintStart);
    if (!opt.baseline || opt['suppress-preview-layout'] || !/CDP timeout/.test(e.message) || waitedMs < 3000) throw e;
    report.checks.selectionPaintTimeoutMs = waitedMs;
    report.checks.submit = { skipped: 'visible renderer did not paint before deadline; use --suppress-preview-layout to isolate validation' };
    return;
  }
  if (!opt.baseline) await evaluate('new Promise(resolve=>setTimeout(resolve,3000))');
  report.checks.selectionPulse = await evaluate('window.__getImportPulse()');
  assert.equal(await localCount(), 0, 'Merely selecting a file imported records');
  if (!opt.baseline) {
    assert.equal(await evaluate("document.getElementById('import-text').textLength"), 0, 'Late preview copied file contents');
    assert(report.checks.selectionPulse.elapsedMs >= 3000 && report.checks.selectionPulse.samples >= 10, 'Selection observation was too short');
    assert.equal(report.checks.selectionPulse.longestTaskMs, 0, 'Selection caused a main-thread task of at least 50 ms');
    assert(report.checks.selectionPulse.maxGapMs <= maxGap, `File selection stalled for ${report.checks.selectionPulse.maxGapMs} ms (budget ${maxGap})`);
  }
  await click('confirm-baidu'); phase = 'submit';
  await evaluate('window.__resetImportPulse()'); await click('confirm-import');
  const result = await until(async () => { const s = await status(); return (s.error || s.success || s.count === rows) && s; }, 'validation/persistence result', remaining());
  await settledPaint(); report.checks.submitPulse = await evaluate('window.__getImportPulse()'); report.checks.submit = result;
  if (opt.baseline) {
    assert(result.error && /rows, points, or panoramas/.test(result.text), 'Expected original unsupported-wrapper error'); assert.equal(result.count, 0);
  } else {
    assert(!result.error, `Import failed: ${result.text}`); assert.equal(result.count, rows, 'Input rows lost');
    if (rows > 10000) assert(report.dialogs.some(d => d.type === 'confirm' && d.accept && d.phase === 'submit'), 'Missing large-batch confirmation');
    await until(() => evaluate("!document.getElementById('import-dialog').open"), 'successful import closes');
    report.checks.rendered = await until(() => evaluate(`(()=>{const s=window.__BAIDU_WORKBENCH__.getState();return s.visibleCount===${rows} && s.mapRenderedCount>0 && {visible:s.visibleCount,drawn:s.mapRenderedCount};})()`), 'map draw');
    phase = 'reload'; report.checks.reloadedRows = await reloadCount(rows);
    phase = 'sample'; await verifySamples();
    await extraChecks();
  }
  assert.equal(report.http.nonReadRequests, 0, 'Unexpected upload/write request'); assert.deepEqual(report.exceptions, [], 'Uncaught page exception');
}
try { await run(); report.passed = true; }
catch (err) { report.error = `${phase}: ${err.message}`; if (lastUI) report.lastUI = lastUI; process.exitCode = 1; }
finally {
  try { await closeBrowser(); } catch (e) { report.cleanupError = e.message; }
  if (web) { web.server.closeAllConnections(); await web.close(); }
  if (sample && report.sha256) report.sourceUnchanged = await hash(sample) === report.sha256;
  if (temp) try { await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); } catch (e) { report.cleanupError = `Temporary directory cleanup: ${e.code}`; }
  if (report.cleanupError || report.sourceUnchanged === false) { report.passed = false; process.exitCode = 1; }
  const json = JSON.stringify(report, null, 2) + '\n'; console.log(json.trimEnd());
  if (opt.report) await writeFile(opt.report, json, { flag: 'wx' });
}
