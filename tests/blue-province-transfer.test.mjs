import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { publishProvinceTransfer } from '../tools/blue-dots/province-transfer.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('province transfers keep URLs, preserve plain bytes, accept prior gzip and reject a stale source digest', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'baidu-province-gzip-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'src'), output = path.join(root, 'public');
  await mkdir(source);
  const plain = Buffer.from('[\n["百度",1,2]\n]\n');
  const parts = [];
  for (const [index, input] of [plain, gzipSync(plain)].entries()) {
    const file = `part-${index}.json.gz`;
    await writeFile(path.join(source, file), input);
    parts.push({ file, rows: 1, province: '山东省', bytes: input.length, sha256: hash(input) });
  }
  const manifest = { schemaVersion: 1, provider: 'baidu', total: 2, parts };
  const manifestPath = path.join(source, 'parts-manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest));
  await publishProvinceTransfer(source, output);
  const published = JSON.parse(await readFile(path.join(output, 'parts-manifest.json')));
  assert.deepEqual(JSON.parse(await readFile(manifestPath)), manifest);
  for (const [index, part] of published.parts.entries()) {
    const bytes = await readFile(path.join(output, part.file));
    assert.deepEqual(part, { ...parts[index], sha256: hash(bytes), bytes: bytes.length, plainBytes: plain.length, plainSha256: hash(plain) });
    assert.deepEqual(gunzipSync(bytes), plain);
    if (index === 1) assert.deepEqual(bytes, await readFile(path.join(source, part.file)));
  }
  manifest.parts[0].sha256 = '0'.repeat(64);
  await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(publishProvinceTransfer(source, path.join(root, 'bad')), /fingerprint mismatch/);
});
