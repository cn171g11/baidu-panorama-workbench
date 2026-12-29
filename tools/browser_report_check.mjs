#!/usr/bin/env node
// Runtime gate for the report-only Pages artifact. No access to point shards or the external site is required.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { startServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTERNAL = 'https://cnexploring.cn/streetview?mode=baidu';
const delay = ms => new Promise(r => setTimeout(r, ms));
async function exists(f) { try { await access(f); return true; } catch { return false; } }
function readArgs() {
  const a = process.argv.slice(2), o = {};
  for (let i = 0; i < a.length; i += 2) { assert(['--site-root', '--url', '--result-dir', '--browser'].includes(a[i]) && a[i + 1], 'Unknown argument ' + a[i]); o[a[i]] = a[i + 1]; }
  assert(Boolean(o['--site-root']) !== Boolean(o['--url']), 'Choose exactly one of --site-root or --url');
  assert(o['--result-dir'], 'Pass --result-dir dist/<fresh-dir>');
  return o;
}
async function chooseBrowser(o) {
  if (o['--browser'] || process.env.BROWSER_PATH) return o['--browser'] || process.env.BROWSER_PATH;
  for (const f of ['/usr/bin/google-chrome', '/usr/bin/chromium', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe']) if (await exists(f)) return f;
  throw Error('No test browser available; pass --browser PATH');
}
const report = { passed: false, checks: {} };
let server, browser, socket, nextId = 1;
const pending = new Map(), errors = [], requests = [], responses = [], intercepted = [];
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; const t = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 90000); pending.set(id, { resolve, reject, t }); socket.send(JSON.stringify({ id, method, params })); });
async function evaluate(expression) { const r = await send('Runtime.evaluate', { expression: `(()=>(${expression}))()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; }
async function until(fn, timeout = 45000, label = 'state') { const start = Date.now(); while (Date.now() - start < timeout) { if (await fn()) return; await delay(200); } throw Error('Timed out waiting for ' + label); }
async function pressKey(key, code, windowsVirtualKeyCode, text) {
  const params = { key, code, windowsVirtualKeyCode };
  await send('Input.dispatchKeyEvent', text ? { type: 'keyDown', text, unmodifiedText: text, ...params } : { type: 'rawKeyDown', ...params });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
}
let results;
try {
  const o = readArgs();
  const resultDir = path.resolve(ROOT, o['--result-dir']);
  const rel = path.relative(path.join(ROOT, 'dist'), resultDir);
  assert(rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel), 'Result directory must be inside project/dist');
  assert(!(await exists(resultDir)), 'Use a fresh result directory');
  await mkdir(path.dirname(resultDir), { recursive: true });
  await mkdir(resultDir);
  results = resultDir;
  const profile = await mkdtemp(path.join(results, 'profile-'));
  if (o['--site-root']) server = await startServer({ root: path.resolve(ROOT, o['--site-root']), port: 0, base: '/baidu-panorama-workbench/' });
  const siteRoot = new URL(server?.url ?? o['--url']);
  assert(/^https?:$/.test(siteRoot.protocol) && !siteRoot.username && !siteRoot.password && siteRoot.pathname.endsWith('/') && !siteRoot.search && !siteRoot.hash, 'Use an HTTP(S) site base ending in /');
  const url = new URL('city-viewer/report.html', siteRoot).href;
  report.url = url;
  browser = spawn(await chooseBrowser(o), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  await until(() => exists(portFile), 45000, 'browser port');
  const port = (await readFile(portFile, 'utf8')).split(/\r?\n/)[0];
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const target = targets.find(t => t.type === 'page'); assert(target, 'No page target');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { socket.addEventListener('open', res, { once: true }); socket.addEventListener('error', rej, { once: true }); });
  socket.addEventListener('message', e => {
    const v = JSON.parse(e.data);
    if (v.id) {
      const p = pending.get(v.id); if (!p) return;
      clearTimeout(p.t); pending.delete(v.id);
      v.error ? p.reject(Error(v.error.message)) : p.resolve(v.result || {});
    } else if (v.method === 'Runtime.exceptionThrown') errors.push(v.params.exceptionDetails.exception?.description || v.params.exceptionDetails.text);
    else if (v.method === 'Network.requestWillBeSent') requests.push(v.params.request.url);
    else if (v.method === 'Network.responseReceived') responses.push({ url: v.params.response.url, status: v.params.response.status, type: v.params.type });
    else if (v.method === 'Fetch.requestPaused') {
      const { request, requestId } = v.params;
      if (new URL(request.url).origin === siteRoot.origin) {
        void send('Fetch.continueRequest', { requestId }).catch(error => errors.push(error.message));
      } else {
        // Let Chromium follow the migration page, but never contact the third-party server.
        intercepted.push(request.url);
        void send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{name:'Content-Type', value:'text/html; charset=utf-8'}], body: Buffer.from('<title>Report gate redirect probe</title><link rel="icon" href="data:,">').toString('base64') }).catch(error => errors.push(error.message));
      }
    }
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Fetch.enable', { patterns: [{ resourceType:'Document' }, { urlPattern:'https://cnexploring.cn/*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: siteRoot.href });
  await until(() => evaluate(`location.href===${JSON.stringify(url)} && Boolean(window.__BAIDU_WORKBENCH__?.ready)`), 45000, 'root redirect and report ready');
  await until(() => evaluate(`document.getElementById('report-version')?.dataset.ready==='true'`), 30000, 'version banner');
  const banner = await evaluate(`document.getElementById('report-version').textContent`);
  const releases = await evaluate(`[...document.querySelectorAll('#release-list .release-item')].map(li=>({version:li.querySelector('.release-version')?.textContent,date:li.querySelector('.release-date')?.textContent,title:li.querySelector('.release-title')?.textContent,changes:[...li.querySelectorAll('.release-changes li')].length,commit:li.querySelector('.release-commit')?.textContent||null}))`);
  const read = async relative => { const response = await fetch(new URL(relative, url)); assert(response.ok, relative); return response.json(); };
  const dataFiles = ['data/catalog.json', '../config/release-notes.json', 'data/blue-dots-cities/city-manifest.json', '../build.json'];
  const [catalog, notes, blueCities, build] = await Promise.all(dataFiles.map(read));
  assert.equal(catalog.reportOnly, true, 'Browser catalog must explicitly be the report-only projection');
  assert.equal(catalog.importSummary, undefined, 'Report catalog must omit the full archive import summary');
  assert(catalog.collections.every(city => !city.files && city.displayCounts?.total === city.count), 'Report catalog must contain summaries only, never point shard paths');
  assert.equal(blueCities.reportOnly, true, 'Blue-dot summary must explicitly be report-only');
  assert.equal(blueCities.assets, undefined, 'Blue-dot summary must not contain point assets');
  assert(blueCities.collections.every(city => !city.files), 'Blue-dot summaries must not reference point shards');
  const number = value => Number(value).toLocaleString('zh-CN');
  const snapshot = await evaluate(`({summary:Object.fromEntries(['report-total','summary-total','summary-hidden','summary-regular','summary-time-machine','summary-unknown','summary-blue'].map(id=>[id,document.getElementById(id).textContent])),state:window.__BAIDU_WORKBENCH__,rows:[...document.querySelectorAll('#province-groups tr[data-city]')].map(row=>({id:row.dataset.city,values:[...row.cells].map(cell=>cell.textContent.trim())})),compact:!!document.querySelector('#summary-cards + #overall-bar + .report-controls + .report-fold-controls + #province-groups')&&!document.querySelector('#report-coverage,#report-time-summary,#report-county-summary,#blue-dot-osm,#entry-audit'),releaseText:document.getElementById('release-list').textContent})`);
  const {summary,state,rows,compact,releaseText} = snapshot;
  assert(compact,'Point-count filters and province list must follow the summary without explanatory panels');
  const published = catalog.collections.filter(item => item.count > 0);
  const expectedTotalLabel=blueCities.total?`归档汇总 ${number(catalog.total+blueCities.total)}（街景 ${number(catalog.total)} 条 + 小蓝点 ${number(blueCities.total)} 个）`:`归档街景 ${number(catalog.total)} 条`;
  assert.equal(summary['report-total'], expectedTotalLabel);
  assert.equal(state.total,catalog.total+blueCities.total);
  assert.equal(state.streetTotal,catalog.total);
  assert.equal(state.blueTotal,blueCities.total);
  assert.equal(summary['summary-blue'],number(blueCities.total));
  for (const [key,id] of Object.entries({hidden:'hidden',regular:'regular',timeMachine:'time-machine',unknown:'unknown'})) {
    const expected=published.reduce((sum,item)=>sum+(item.displayCounts?.[key]??(key==='regular'?item.count:0)),0);
    assert.equal(summary['summary-'+id],number(expected));assert.equal(state.counts[key],expected);
  }
  assert.equal(summary['summary-total'],number(catalog.total+blueCities.total));
  for(const city of published)assert(rows.some(row=>row.id===city.id),'Missing published city '+city.id);
  assert(rows.some(row=>row.id.startsWith('blue:')),'Missing blue-only city');
  if (catalog.captureSummary) assert.deepEqual(state.captureSummary,catalog.captureSummary,'Capture coverage must be published-only');
  assert(banner.includes(`v${notes.current.version}`));
  if (build.commit) assert(banner.includes(`部署 ${build.commit.slice(0, 7)}`), 'Version banner must show the built commit');
  if (process.env.GITHUB_SHA && o['--site-root']) assert.equal(build.commit, process.env.GITHUB_SHA, 'Artifact must belong to this CI run');
  assert(releases.length >= 2 && releases.every(r=>r.changes>0&&r.title));
  assert.equal(releases[0].version,`v${notes.current.version}`);
  assert(Array.isArray(notes.releases[0].cityAdditions),'Current release needs explicit city additions');
  const cta=await evaluate(`(()=>{const b=document.getElementById('external-streetview-button');if(!b)return null;const s=getComputedStyle(b),r=b.getBoundingClientRect();return {tag:b.tagName,type:b.type,disabled:b.disabled,label:b.getAttribute('aria-label'),url:b.dataset.url,background:s.backgroundColor,color:s.color,borderRadius:s.borderRadius,cursor:s.cursor,width:r.width,height:r.height,x:(r.left+r.right)/2,y:(r.top+r.bottom)/2};})()`);
  assert.equal(cta?.tag,'BUTTON','External CTA must be a real button element');
  assert.equal(cta.type,'button');assert.equal(cta.disabled,false);assert.equal(cta.url,EXTERNAL);
  assert.match(cta.label,/打开街景站点.*新标签页/);
  assert.equal(cta.background,'rgb(198, 61, 73)');assert.equal(cta.color,'rgb(255, 255, 255)');assert.equal(cta.borderRadius,'5px');assert.equal(cta.cursor,'pointer');
  assert(cta.width>=44&&cta.height>=44,'CTA must provide a visible 44px touch target');
  // Capture window.open, not the click. CDP sends real keyboard and mouse events so
  // broken focus, overlays or unbound handlers fail here without visiting the external site.
  await evaluate(`(()=>{const b=document.getElementById('external-streetview-button');window.__reportGate={opens:[],trustedClicks:[]};b.addEventListener('click',e=>window.__reportGate.trustedClicks.push(e.isTrusted));window.open=(...args)=>{window.__reportGate.opens.push(args);return null;};})()`);
  await pressKey('Tab', 'Tab', 9);
  const focus=await evaluate(`(()=>{const b=document.getElementById('external-streetview-button'),s=getComputedStyle(b);return {active:document.activeElement===b,visible:b.matches(':focus-visible'),outline:s.outlineStyle,width:s.outlineWidth};})()`);
  assert(focus.active&&focus.visible&&focus.outline!=='none'&&parseFloat(focus.width)>0,'Tab must reach the CTA with a visible focus ring');
  await pressKey('Enter', 'Enter', 13, '\r');
  const openArgs = [EXTERNAL, '_blank', 'noopener,noreferrer'];
  assert.deepEqual(await evaluate('window.__reportGate'), { opens: [openArgs], trustedClicks: [true] }, 'Keyboard must activate the button safely');
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: cta.x, y: cta.y, button: 'left', clickCount: 1 });
  const activation=await evaluate('window.__reportGate');
  assert.deepEqual(activation, { opens: [openArgs, openArgs], trustedClicks: [true, true] }, 'Pointer must activate the button safely');
  assert.equal(await evaluate('location.href'), url, 'CTA must not navigate away from the report tab');
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:740,deviceScaleFactor:1,mobile:true});
  const mobile=await evaluate(`(()=>{const b=document.getElementById('external-streetview-button'),r=b.getBoundingClientRect();return {innerWidth,scrollWidth:document.documentElement.scrollWidth,rect:{left:r.left,right:r.right,width:r.width,height:r.height}};})()`);
  assert.equal(mobile.innerWidth,320);
  assert(mobile.scrollWidth<=mobile.innerWidth&&mobile.rect.left>=0&&mobile.rect.right<=320&&mobile.rect.width>=44&&mobile.rect.height>=44,'CTA must stay within a 320px viewport: '+JSON.stringify(mobile));
  const mobileShot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(results, 'report-mobile.png'), Buffer.from(mobileShot.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  const cityAdditions = await evaluate(`(()=>{const detail=document.querySelector('#release-list .release-item')?.querySelector('.release-city-additions');detail?.querySelector('summary').click();return {open:detail?.open??false,rows:[...(detail?.querySelectorAll('[data-release-city]')??[])].map(row=>({id:row.dataset.releaseCity,name:row.querySelector('th').textContent,added:row.cells[1].textContent,merged:row.cells[2].textContent}))};})()`);
  const expectedAdditions = notes.releases[0].cityAdditions.map(({id,name,added,merged})=>({id,name,added:number(added),merged:number(merged)}));
  assert.equal(cityAdditions.open,expectedAdditions.length>0);
  assert.deepEqual(cityAdditions.rows.sort((a,b)=>a.id.localeCompare(b.id)),expectedAdditions.sort((a,b)=>a.id.localeCompare(b.id)));
  assert.doesNotMatch(releaseText,/1,899万|18,363,409/);
  const expectedData = dataFiles.map(relative => new URL(relative, url).href);
  const fetchedData = [...new Set(requests.filter(value => /\/(?:data|config)\/|\.(?:json|gz)(?:[?#]|$)/.test(value)))];
  assert.deepEqual(fetchedData.sort(), expectedData.sort(), 'Browser must request exactly the report summaries, build and release metadata');
  for (const required of [url, ...expectedData]) assert(responses.some(r=>r.url===required&&r.status===200), 'Chromium did not load '+required);
  assert.deepEqual(responses.filter(r=>r.status>=400), [], 'Browser loaded a missing or erroneous report resource');
  assert.deepEqual(intercepted, [], 'The retained report and its root entry must not navigate externally');
  const routes = { root: { from: siteRoot.href, to: url } };
  report.checks = { buildCommit: build.commit, banner, releases, summary, compact, publishedCollections: rows.length, cta, focus, activation, mobile, routes, fetchedData, archiveOrPointRequests: 0, errors };
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(results, 'report-version.png'), Buffer.from(shot.data, 'base64'));

  for (const [name, relative, status] of [
    ['legacyMap', 'city-viewer/?city=371600', 200],
    ['notFound', server ? '404.html' : 'retired-workbench-probe/', server ? 200 : 404],
  ]) {
    const from = new URL(relative, siteRoot).href;
    const start = intercepted.length;
    await send('Page.navigate', { url: from });
    await until(() => intercepted.length > start, 10000, name+' browser redirect');
    assert.equal(intercepted[start], EXTERNAL, name+' must redirect to the exact external URL');
    await until(async () => (await send('Page.getFrameTree')).frameTree.frame.url === EXTERNAL, 10000, name+' redirect commit');
    assert(responses.some(r=>r.url===from&&r.status===status), name+' source status did not match '+status);
    routes[name] = { from, status, to: EXTERNAL, externalRequestIntercepted: true };
  }
  assert.equal(errors.length, 0, 'Browser exceptions: ' + JSON.stringify(errors));
  report.passed = true;
  await writeFile(path.join(results, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: true, url, buildCommit: build.commit, banner, summary, routes, cta: { width: cta.width, height: cta.height, keyboard: true, pointer: true }, mobile, archiveOrPointRequests: 0, errors }));
} catch (error) {
  report.error = error.message;
  report.diagnostics = { errors, requests, responses, intercepted };
  if (results) await writeFile(path.join(results, 'report.json'), JSON.stringify(report, null, 2) + '\n').catch(() => {});
  console.error(error.message); process.exitCode = 1;
} finally {
  for (const { t } of pending.values()) clearTimeout(t);
  pending.clear();
  if (socket) socket.close();
  if (browser) browser.kill();
  if (server) await server.close();
}
