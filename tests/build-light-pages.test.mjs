import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSite } from '../tools/build_site.mjs';
import { fileURLToPath } from 'node:url';

test('Pages publishes a light index while pinning metadata reads to GitHub Raw', async t => {
  const expectedCommit = 'b'.repeat(40);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const output = await mkdtemp(path.join(root, 'dist', 'pages-test-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const result = await buildSite({ root, output, commit: expectedCommit });
  const build = await readFile(path.join(result.output, 'build.json'), 'utf8');
  const manifest = JSON.parse(await readFile(path.join(result.output, 'city-viewer/data/asset-manifest.json'), 'utf8'));
  const info = JSON.parse(build);
  const source = JSON.parse(await readFile(path.join(root, 'data/catalog.json'), 'utf8'));
  const {isArchiveOnlyCollection}=await import('../city-viewer/js/archive-only-collections.js');
  const domestic=source.collections.filter(c=>!isArchiveOnlyCollection(c));
  const expectedRows=domestic.reduce((n,c)=>n+c.count,0);
  assert.equal(info.provider, 'baidu'); assert.equal(info.total, expectedRows); assert.equal(info.collections, domestic.length);
  const publicCatalog=JSON.parse(await readFile(path.join(result.output,'city-viewer/data/catalog.json'),'utf8'));
  assert.deepEqual(publicCatalog.collections.map(c=>c.id),domestic.map(c=>c.id));
  assert(!publicCatalog.collections.some(isArchiveOnlyCollection));
  assert(!Object.hasOwn(publicCatalog.importSummary,'files'),'Avoid duplicating the provenance registry in the startup index');
  const provenance=JSON.parse(await readFile(path.join(result.output,'city-viewer/data/imports/source-summary.json'),'utf8'));
  const expected=source.importSummary.files.filter(f=>!isArchiveOnlyCollection({id:f.city}));
  assert.deepEqual(provenance.files.map(f=>[f.name,f.sha256]),expected.map(f=>[f.name,f.sha256]));
  assert.equal(provenance.sourceFiles,expected.length);assert.equal(provenance.uniquePanoids,expectedRows);
  for(const key of ['rawRecords','uniquePanoids','exactDuplicates','differingDuplicates','invalidRecords']){
    assert.equal(provenance[key],expected.reduce((n,f)=>n+(f[key]??0),0));assert.equal(publicCatalog.importSummary[key],provenance[key]);
  }
  assert.equal(info.inputRecords,provenance.rawRecords);
  const audit=await readFile(path.join(result.output,'config/streetview-audit.json'));
  assert.deepEqual(audit,await readFile(path.join(root,'config/streetview-audit.json')));
  assert.equal(JSON.parse(audit).catalog.rows,source.total);
  assert.equal(info.commit, expectedCommit);
  assert.equal(info.publishedDataSource, 'github-raw');
  let artifactBytes=0;
  for (const relative of ['build.json','index.html','favicon.svg','city-viewer/data/catalog.json','city-viewer/data/asset-manifest.json']) artifactBytes += (await readFile(path.join(result.output,relative))).length;
  assert(artifactBytes < 2_000_000, 'Pages must publish only the lightweight site index, not the point corpus');
  assert.equal(manifest.codec, 'identity'); assert.equal(manifest.source, 'github-raw'); assert.equal(manifest.revision, info.commit);
  assert.equal(Object.keys(manifest.assets).length, domestic.reduce((total, city) => total + city.files.length, 0));
  assert(Object.keys(manifest.assets).every(file=>!isArchiveOnlyCollection({id:file.split('/')[1]})));
  const first = Object.entries(manifest.assets)[0];
  assert(first); assert.equal(first[1].url, `https://raw.githubusercontent.com/cn171g11/baidu-panorama-workbench/${info.commit}/data/${first[0]}`);
  assert.equal(first[1].storage, 'github-raw'); assert.match(first[1].sha256, /^[a-f0-9]{64}$/);
});
