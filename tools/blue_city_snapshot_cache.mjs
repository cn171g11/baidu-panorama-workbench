// Local, opt-in reuse of the previous complete read-back-verified blue-city publication.
// Never trusts a self-reported digest from the cache. Default pages/CI builds still generate it.
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { validateBlueCityManifest } from '../city-viewer/js/blue-city-data.js';
import { fileFingerprint } from './stream_rows.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// Independently compared against the deployed HTTPS city-manifest.json (SHA-256
// c3d10b06c3989d4a5bfdbe05beb1539ec8c1b8b56e8f22c33d1e4a45b033bc72).
// The only difference is platform-specific gzip hashes. All plaintext hashes, sizes,
// row counts, city scopes and 2,382 source descriptors match. Pin the exact local gzip set.
export const PREVIOUS_BLUE_SNAPSHOT = Object.freeze({
  manifestSha256:'1388d640c5175bf32c3991e2ee5494b9b83efd328cbb7d0b50e682379106c97e',
  // Existing blue generation calls validateRows on one dense row at a time. The local import
  // refactor keeps those checks: the legacy exempt field names all satisfy the same key regex.
  implementationSha256:'63b136af381df914999d03f97b074d959a4b23ad04fbd20c7da1d4b0be905cb9',
});
export async function blueDerivationFingerprint() {
  const hash = createHash('sha256');
  for (const name of ['tools/blue-dots/city-publication.mjs','tools/stream_rows.mjs','city-viewer/js/metadata.js','city-viewer/js/coordinates.js','city-viewer/js/panoid-time.js']) {
    const text=await readFile(new URL('../'+name,import.meta.url),'utf8');
    hash.update(name+'\0').update(text.replaceAll('\r\n','\n')).update('\0');
  }
  return hash.digest('hex');
}
const below=(parent,file)=>{const rel=path.relative(parent,file);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
async function safeFile(file) {
  const st=await lstat(file);
  if (!st.isFile() || st.nlink!==1 || await realpath(file)!==file) throw Error('Unsafe blue snapshot file: '+file);
  return st;
}
async function boundedJSON(file) {
  const st=await safeFile(file);
  if(st.size>16*1024*1024)throw Error('Blue manifest exceeds limit');
  const bytes=await readFile(file);
  return {bytes,doc:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))};
}
// Check both current manifests AND every raw input member, not just stat times or a cached manifest.
async function verifySources(root, manifest) {
  const sources=new Map(manifest.sources.map(src=>[src.file,src]));
  if(sources.size!==manifest.sources.length)throw Error('Duplicate blue snapshot source');
  function consume(file,kind,count,bytes,sha256) {
    const src=sources.get(file);
    if(!src || src.kind!==kind || src.count!==count || src.bytes!==bytes || src.sha256!==sha256)throw Error('Blue source fingerprint or count differs: '+file);
    sources.delete(file);
  }
  for(const [kind,dir,index] of [['base','blue-dots','parts-manifest.json'],['osm','blue-dots-osm','county-matched-manifest.json']]) {
    const prefix='data/'+dir+'/',name=prefix+index;
    const {bytes,doc}=await boundedJSON(path.join(root,name));
    consume(name,kind+'-manifest',doc.total,bytes.length,sha(bytes));
    if(doc.schemaVersion!==1||doc.provider!=='baidu'||doc.coordinateSystem!==manifest.coordinateSystem||!Array.isArray(doc.parts)||doc.total!==manifest.provenance[kind+'Rows'])throw Error('Invalid blue input index: '+name);
    let rows=0;
    for(const part of doc.parts) {
      if(typeof part.file!=='string'||/[/\\:\x00-\x1f]/.test(part.file)||!part.file||part.file==='.'||part.file==='..')throw Error('Unsafe blue input member');
      const file=prefix+part.file,absolute=path.join(root,file);
      consume(file,kind,part.rows,part.bytes,part.sha256);
      if((await safeFile(absolute)).size!==part.bytes)throw Error('Blue source size differs: '+file);
      const fp=await fileFingerprint(absolute);
      if(fp.bytes!==part.bytes||fp.sha256!==part.sha256)throw Error('Blue source fingerprint differs: '+file);
      rows+=part.rows;
    }
    if(rows!==doc.total)throw Error('Blue input index counts differ');
  }
  if(sources.size)throw Error('Unexpected blue snapshot source');
}
async function verifyStoredAsset(file, asset) {
  let compressed=0,plain=0;const ch=createHash('sha256'),ph=createHash('sha256');
  await pipeline(createReadStream(file),new Transform({transform(chunk,enc,done){compressed+=chunk.length;ch.update(chunk);done(compressed>asset.compressedBytes?Error('Blue gzip size limit'):null,chunk);}}),createGunzip(),new Writable({write(chunk,enc,done){plain+=chunk.length;ph.update(chunk);done(plain>asset.bytes?Error('Blue plain size limit'):null);}}));
  if(compressed!==asset.compressedBytes||ch.digest('hex')!==asset.compressedSha256||plain!==asset.bytes||ph.digest('hex')!==asset.sha256)throw Error('Blue stored gzip/plain fingerprint differs: '+asset.url);
}
// expected is a caller-owned trusted receipt, not an option parsed from any file in the cache.
// The Pages CLI exposes only the pinned production receipt, never an arbitrary digest override.
export async function reuseBlueCitySnapshot({root,cache,output,expected=PREVIOUS_BLUE_SNAPSHOT}) {
  root=await realpath(path.resolve(root));const dist=path.join(root,'dist');
  cache=path.resolve(root,cache);output=path.resolve(root,output);
  if(!below(dist,cache)||!below(dist,output)||[cache,output].some(d=>path.basename(d)!=='blue-dots-cities')||cache===output||below(cache,output)||below(output,cache))throw Error('Blue cache and fresh output must be distinct blue-dots-cities directories under dist');
  if(await realpath(cache)!==cache || await realpath(path.dirname(output))!==path.dirname(output))throw Error('Unsafe blue cache or output parent');
  if(await blueDerivationFingerprint()!==expected.implementationSha256)throw Error('Blue derivation implementation changed; rebuild instead of reusing snapshot');
  const {bytes,doc}=await boundedJSON(path.join(cache,'city-manifest.json'));
  if(sha(bytes)!==expected.manifestSha256)throw Error('Untrusted/incomplete blue snapshot manifest; rebuild instead of reusing snapshot');
  const manifest=validateBlueCityManifest(doc);
  await verifySources(root,manifest);
  await mkdir(output); // fresh only, never overwrite an existing artifact
  try {
    let compressedDataBytes=0;
    for(const city of manifest.collections){
      await mkdir(path.join(output,city.key));
      for(const file of city.files){
        const asset=manifest.assets[file],source=path.join(cache,file),target=path.join(output,file);
        if((await safeFile(source)).size!==asset.compressedBytes)throw Error('Blue cached gzip size differs: '+file);
        await copyFile(source,target,constants.COPYFILE_EXCL);await verifyStoredAsset(target,asset);
        compressedDataBytes+=asset.compressedBytes;
      }
    }
    if(compressedDataBytes!==manifest.compressedDataBytes)throw Error('Blue compressed bytes differ from manifest');
    const target=path.join(output,'city-manifest.json');await writeFile(target,bytes,{flag:'wx'});
    if(!(await readFile(target)).equals(bytes))throw Error('Blue manifest copy differs');
    return {total:manifest.total,collections:manifest.collections.length,files:Object.keys(manifest.assets).length,compressedDataBytes,publishedBytes:bytes.length+compressedDataBytes};
  } catch(error) {if(await realpath(output)!==output)throw Error('Unsafe blue cache cleanup');await rm(output,{recursive:true});throw error;}
}
