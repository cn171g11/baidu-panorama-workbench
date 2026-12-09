import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, access, rm, readdir } from 'node:fs/promises';
import { publishBlueCities } from '../tools/blue-dots/city-publication.mjs';
import { blueDerivationFingerprint, reuseBlueCitySnapshot } from '../tools/blue_city_snapshot_cache.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'verified-blue-cache-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const cache=path.join(root,'dist/old/blue-dots-cities'),output=path.join(root,'dist/stage/blue-dots-cities');
  await mkdir(path.dirname(output),{recursive:true});
  for(const [dir,index,rows] of [['blue-dots','parts-manifest.json',[['abc',1,2,'甲省|乙市',110,30]]],['blue-dots-osm','county-matched-manifest.json',[]]]){
    const folder=path.join(root,'data',dir);await mkdir(folder,{recursive:true});
    const raw=Buffer.from(JSON.stringify(rows)), parts=rows.length?[{file:'part.json.gz',rows:rows.length,bytes:raw.length,sha256:sha(raw),province:'甲省'}]:[];
    if(parts.length)await writeFile(path.join(folder,parts[0].file),raw);
    await writeFile(path.join(folder,index),JSON.stringify({schemaVersion:1,provider:'baidu',coordinateSystem:'BD09MC / BD09LL',total:rows.length,parts}));
  }
  const built=await publishBlueCities({root,output:cache});
  const name='city-manifest.json',manifest=await readFile(path.join(cache,name)),expected={manifestSha256:sha(manifest),implementationSha256:await blueDerivationFingerprint()};
  return {root,cache,output,expected,built,manifest,name,source:path.join(root,'data/blue-dots/part.json.gz'),file:Object.keys(built.manifest.assets)[0]};
}
test('reuse copies only the trusted manifest and exact shards; compressed and plain bytes match the full build',async t=>{
  const f=await fixture(t);await writeFile(path.join(f.cache,'private.txt'),'not published');
  const out=await reuseBlueCitySnapshot(f);
  for(const k of ['total','collections','files','compressedDataBytes','publishedBytes'])assert.equal(out[k],f.built[k]);
  for(const name of [f.name,f.file])assert.deepEqual(await readFile(path.join(f.output,name)),await readFile(path.join(f.cache,name)));
  assert(!(await readdir(f.output)).includes('private.txt'));
  await assert.rejects(reuseBlueCitySnapshot(f),{code:'EEXIST'});
});
test('explicit reuse refuses changed current inputs, implementation, untrusted manifests and missing already-built shards',async t=>{
  const f=await fixture(t),tryReuse=patch=>reuseBlueCitySnapshot({...f,...patch});
  await assert.rejects(tryReuse({expected:{...f.expected,implementationSha256:'0'.repeat(64)}}),/implementation changed/);
  await assert.rejects(tryReuse({expected:{...f.expected,manifestSha256:'0'.repeat(64)}}),/Untrusted/);
  await assert.rejects(tryReuse({output:f.cache}),/distinct/);
  await assert.rejects(tryReuse({cache:path.join(f.root,'data/blue-dots-cities')}),/under dist/);
  const source=await readFile(f.source),corrupt=Buffer.from(source);corrupt[3]^=1;await writeFile(f.source,corrupt);
  await assert.rejects(tryReuse({}),/source fingerprint/i);await writeFile(f.source,source);
  const index=path.join(f.root,'data/blue-dots-osm/county-matched-manifest.json'),indexBytes=await readFile(index);
  await writeFile(index,Buffer.concat([indexBytes,Buffer.from(' ')]));await assert.rejects(tryReuse({}),/source fingerprint/i);await writeFile(index,indexBytes);
  const cachedFile=path.join(f.cache,f.file),stored=await readFile(cachedFile);const changed=Buffer.from(stored);changed[9]^=1;
  await writeFile(cachedFile,changed);await assert.rejects(tryReuse({}),/stored gzip\/plain fingerprint/);
  await assert.rejects(access(f.output),{code:'ENOENT'});await writeFile(cachedFile,stored);
  const bad=JSON.parse(f.manifest);bad.assets[f.file].sha256='0'.repeat(64);const badBytes=Buffer.from(JSON.stringify(bad));await writeFile(path.join(f.cache,f.name),badBytes);
  await assert.rejects(tryReuse({expected:{...f.expected,manifestSha256:sha(badBytes)}}),/stored gzip\/plain fingerprint/);
  await writeFile(path.join(f.cache,f.name),f.manifest);await rm(cachedFile);
  await assert.rejects(tryReuse({}),{code:'ENOENT'});await assert.rejects(access(f.output),{code:'ENOENT'});
});
