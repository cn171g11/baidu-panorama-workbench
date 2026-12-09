// Exercise native IndexedDB transaction lifetimes. No npm emulator, app shell,
// build, published data or pre-existing browser profile is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

async function verifyTransactions() {
  const { loadLocalRows, saveLocalRows, clearLocalRows, LOCAL_STORAGE_PREFIX } = await import('/local-row-storage.js');
  const key = LOCAL_STORAGE_PREFIX + 'local';
  const row = id => [id, 120, 20, '', '', null, false, true, 'baidu'];
  const check = (yes, message) => { if (!yes) throw Error(message); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  async function rejects(work, matcher) {
    let failure;
    try { await work; } catch (error) { failure = error; }
    check(failure && matcher.test(`${failure.name}: ${failure.message}`), `Expected ${matcher}, got ${failure}`);
  }
  const old = [row('old')], many = Array.from({ length: 1300 }, (_, n) => row(String(n)));
  localStorage.setItem('unrelated', 'sentinel');
  localStorage.setItem(key, '{broken');
  await rejects(loadLocalRows('local'), /SyntaxError/);
  check(localStorage.getItem(key) === '{broken', 'Broken legacy cache vanished on read');
  localStorage.setItem(key, JSON.stringify(old));
  check(same(await loadLocalRows('local'), old), 'Failed to read legacy JSON');

  // Fire cancel *after* the engine has written a real chunk/deleted the real
  // key range, but while the transaction is still active. No timing guesses.
  async function interrupt(method, predicate, work) {
    const original = IDBObjectStore.prototype[method], cancel = new AbortController();
    let interrupted = false;
    IDBObjectStore.prototype[method] = function (...args) {
      const request = original.apply(this, args);
      if (!interrupted && predicate(args)) request.addEventListener('success', () => { interrupted = true; cancel.abort(); }, { once: true });
      return request;
    };
    try { await rejects(work(cancel.signal), /AbortError/); }
    finally { IDBObjectStore.prototype[method] = original; }
    check(interrupted, `Never reached active ${method} request`);
  }
  await interrupt('put', args => Array.isArray(args[0]), signal => saveLocalRows('local', many, { signal }));
  check(localStorage.getItem(key) === JSON.stringify(old) && same(await loadLocalRows('local'), old), 'Aborted import destroyed legacy data');
  await saveLocalRows('local', many);
  check(same(await loadLocalRows('local'), many), 'Multi-chunk reload lost or reordered records');
  check(localStorage.getItem(key).length < 100, 'Full row payload leaked back into localStorage');
  await saveLocalRows('320100', old);
  await rejects(saveLocalRows('local', [...many, many[0]]), /Duplicate/);
  await interrupt('put', args => Array.isArray(args[0]), signal => saveLocalRows('local', [row('new')], { signal }));
  await interrupt('delete', () => true, signal => clearLocalRows('local', { signal }));
  check(same(await loadLocalRows('local'), many), 'Interrupted replace/delete changed last committed rows');
  await saveLocalRows('local', []);
  check(same(await loadLocalRows('local'), []), 'Empty snapshot confused with missing snapshot');
  await clearLocalRows('local');
  check(await loadLocalRows('local') === null, 'Explicit clear did not remove snapshot');
  check(same(await loadLocalRows('320100'), old) && localStorage.getItem('unrelated') === 'sentinel', 'Touched other collection or unrelated cache');
  return { chunkedRows: many.length, canceledAfterWrite: true, canceledAfterDelete: true, legacyAndOtherKeysPreserved: true };
}

test('real IndexedDB: chunked save/reopen, atomic replacement/deletion and rollback after an active write', { timeout: 45_000 }, async t => {
  const browser = [process.env.BROWSER_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => p && existsSync(p));
  if (!browser) return t.skip('Install Chrome/Edge/Chromium or set BROWSER_PATH to exercise native IndexedDB');
  const modules = new Set(['local-row-storage.js', 'metadata.js', 'coordinates.js', 'panoid-time.js']);
  const result = Promise.withResolvers();
  const page = `<!doctype html><script type="module">(${verifyTransactions})().then(value => ({value}), error => ({error: String(error.stack || error)})).then(report => fetch('/result', {method:'POST',body:JSON.stringify(report)}));</script>`;
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }).end(page); return; }
      if (req.method === 'GET' && modules.has(req.url.slice(1))) {
        res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(await readFile(new URL('../city-viewer/js' + req.url, import.meta.url))); return;
      }
      if (req.method === 'POST' && req.url === '/result') {
        let body = ''; for await (const data of req) body += data;
        res.writeHead(204).end(); result.resolve(JSON.parse(body)); return;
      }
      res.writeHead(404).end();
    } catch (error) { res.destroy(); result.reject(error); }
  });
  const profile = await mkdtemp(path.join(tmpdir(), 'baidu-idb-test-'));
  let child, timer;
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    child = spawn(browser, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-extensions', `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
    child.once('error', result.reject);
    child.once('exit', code => result.reject(new Error(`Browser exited before reporting (${code})`)));
    timer = setTimeout(() => result.reject(new Error('Timed out waiting for native IndexedDB transaction assertions')), 30_000);
    const report = await result.promise;
    assert.ifError(report.error ? Error(report.error) : null);
    assert.deepEqual(report.value, { chunkedRows: 1300, canceledAfterWrite: true, canceledAfterDelete: true, legacyAndOtherKeysPreserved: true });
  } finally {
    clearTimeout(timer);
    if (child?.pid && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  }
});
