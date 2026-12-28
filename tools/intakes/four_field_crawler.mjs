#!/usr/bin/env node
// Source-specific offline import. `prepare` makes no archive writes; `stage` accepts only
// a complete fingerprinted evidence handoff. No fallback to the original hidden label.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline';
import { streamRows, fileFingerprint } from '../stream_rows.mjs';
import { mcToBd09 } from '../crawler_bd09mc.mjs';
import { validateRows } from '../../city-viewer/js/metadata.js';
import { convertCoordinate } from '../../city-viewer/js/coordinates.js';
import { panoidCaptured } from '../../city-viewer/js/panoid-time.js';
import { mergeObservation,primaryState,sourceFingerprint } from './source_observation.mjs';
import { protectedDecision } from '../hidden_review_protections.mjs';
import { binzhouSourceIds } from '../audit_uploaded_streetview.mjs';
import { categoryFor } from '../../city-viewer/js/classification.js';
import { prepareCountyMatcher } from '../counties/geometry.mjs';
import { loadVerifiedParentComponent } from '../counties/verified-parent-component.mjs';

export async function runIntake(spec,args=process.argv.slice(2)) {
const {batch,zipName,zipSha,idSha,catalogSha,baseSignature,code,inputCount,memberCount,memberPattern}=spec;
const work='dist/'+code+'-intake',geo='dist/1130-import/geo',archive='data',evidenceRoot=spec.evidenceRoot??('dist/'+code+'-evidence');
const receiptRel='imports/intake-'+code+'.json',pendingRel='imports/intake-'+code+'-pending.json',policy='sdata-four-field-2026-12-06';
const boundarySha='dc7fc43bc831068cd309d1e850a9c0f5e35c94451ca70df718c30e6a2ccf4cac';
const maxBytes=90*1024**2, maxRows=180000;
const memberMaxBytes=spec.memberMaxBytes??12*1024**2;
assert(Number.isSafeInteger(memberMaxBytes)&&memberMaxBytes>=1&&memberMaxBytes<=16*1024**2,'Invalid ZIP member byte limit');
const hash=b=>createHash('sha256').update(b).digest('hex');
const idDigest=ids=>hash([...ids].sort().map(id=>id+'\n').join(''));
const add=(o,k,n=1)=>{o[k]=(o[k]??0)+n;};
const types=()=>({hidden:0,'time-machine':0,unknown:0});
function load(f,h){const b=fs.readFileSync(f);if(h)assert.equal(hash(b),h,f);return JSON.parse(b);}
function save(f,v){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n',{flag:'wx'});}
function runPath(r){r=path.resolve(r);assert.equal(path.dirname(r),path.resolve(work));assert.match(path.basename(r),/^run-[A-Za-z0-9]+$/);assert.equal(fs.realpathSync(r),r);return r;}
function safeRel(r){assert(/^baidu\/\d{6}\/points-\d{3}\.json$/.test(r)||[receiptRel,pendingRel,'catalog.json','imports/source-summary.json'].includes(r));return r;}
function readDb(f){const db=new DatabaseSync(f,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-4096');return db;}
function joinBox(a,b){return !a?b:!b?a:[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];}
const pointBox=(x,y)=>[x,y,x,y];
function baseState(){
  const cat=load('data/catalog.json',catalogSha), cache='dist/validation-cache/'+hash(fs.realpathSync(archive)).slice(0,20);
  const validation=load(cache+'/validation.json');assert.equal(validation.signature,baseSignature);
  assert.equal(hash(JSON.stringify([catalogSha,validation.files.map(f=>[f.path,f.bytes,f.sha256])])),baseSignature);
  assert.equal(cat.total,spec.baseCount);assert.equal(validation.total,cat.total);
  assert.deepEqual(load('data/imports/source-summary.json'),{schemaVersion:1,provider:'baidu',...cat.importSummary});
  return {catalog:cat,validation,cache};
}
function* entries(zipFile){
  const bytes=fs.readFileSync(zipFile);assert.equal(bytes.length,spec.zipBytes);assert.equal(hash(bytes),zipSha);
  if(spec.sourceKind==='json-file'){
    const records=JSON.parse(bytes.toString('utf8'));assert(Array.isArray(records),'Direct JSON intake must contain a top-level record array');
    yield {name:zipName,bytes:bytes.length,sha256:hash(bytes),records};return;
  }
  const e=bytes.lastIndexOf(Buffer.from('504b0506','hex'));assert(e>=0);assert.equal(bytes.readUInt16LE(e+10),memberCount);
  let p=bytes.readUInt32LE(e+16);const names=new Set();
  for(let i=0;i<memberCount;i++){
    assert.equal(bytes.readUInt32LE(p),0x02014b50);const n=bytes.readUInt16LE(p+28),size=bytes.readUInt32LE(p+20),len=bytes.readUInt32LE(p+24);
    const l=bytes.readUInt32LE(p+42),m=bytes.readUInt16LE(p+10),name=bytes.toString('utf8',p+46,p+46+n);p+=46+n+bytes.readUInt16LE(p+30)+bytes.readUInt16LE(p+32);
    assert.match(name,memberPattern);assert(!names.has(name));names.add(name);
    assert.equal(bytes.readUInt32LE(l),0x04034b50);assert.equal(bytes.readUInt16LE(l+8),m);assert([0,8].includes(m)&&len<=memberMaxBytes);
    const start=l+30+bytes.readUInt16LE(l+26)+bytes.readUInt16LE(l+28),compressed=bytes.subarray(start,start+size);
    const data=m===0?compressed:inflateRawSync(compressed,{maxOutputLength:len});assert.equal(data.length,len);
    yield {name,bytes:len,sha256:hash(data),records:JSON.parse(data)};
  }
}
// 0 outside, 1 strict interior, 2 boundary. Zero-length repeated vertices cannot manufacture a match.
function ringPosition([x,y],ring){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [a,b]=ring[j],[c,d]=ring[i],dx=c-a,dy=d-b,eps=1e-10;
    if(x>=Math.min(a,c)-eps&&x<=Math.max(a,c)+eps&&y>=Math.min(b,d)-eps&&y<=Math.max(b,d)+eps&&Math.abs(dx*(y-b)-dy*(x-a))<=eps*(Math.abs(dx)+Math.abs(dy)))return 2;
    if((b>y)!==(d>y)&&x<a+dx*(y-b)/dy)inside=!inside;
  }
  return inside?1:0;
}
function polygon(g){
  assert(['Polygon','MultiPolygon'].includes(g.type));const polygons=g.type==='Polygon'?[g.coordinates]:g.coordinates;
  return polygons.map(rings=>{let b=null;for(const p of rings[0])b=joinBox(b,pointBox(...p));return {b,rings};});
}
function contains(geo,p){
  let edge=false;
  for(const {b,rings}of geo){if(p[0]<b[0]-1e-10||p[0]>b[2]+1e-10||p[1]<b[1]-1e-10||p[1]>b[3]+1e-10)continue;
    const outer=ringPosition(p,rings[0]);if(outer===2){edge=true;continue;}if(!outer)continue;
    const holes=rings.slice(1).map(r=>ringPosition(p,r));if(holes.includes(2)){edge=true;continue;}if(!holes.includes(1))return 1;
  }return edge?2:0;
}
async function locate(db){
  const manifest=load(geo+'/boundary-manifest.json',boundarySha),places=new Map(),allIds=new Set();
  const points=db.prepare('SELECT id,lng,lat,owner FROM input ORDER BY seq').all().map(t=>({id:t.id,owner:t.owner,bd09:[t.lng,t.lat],p:convertCoordinate(t.lng,t.lat,'BD-09','GCJ-02'),hits:[],edges:[]}));
  for(const src of manifest.sources.filter(s=>!s.use.startsWith('province roster'))){
    const doc=load(geo+'/_private/'+src.file,src.sha256);
    for(const f of doc.features){const id=String(f.properties.adcode);if(!/^\d{6}$/.test(id))continue;assert(!allIds.has(id));allIds.add(id);
      const place={id,name:f.properties.name,province:src.province,method:'inside-polygon-datav',boundaryFile:src.file,boundarySha256:src.sha256};places.set(id,place);
      const area=polygon(f.geometry),b=area.reduce((u,p)=>joinBox(u,p.b),null);
      for(const t of points){const p=t.p;if(p[0]<b[0]-1e-10||p[0]>b[2]+1e-10||p[1]<b[1]-1e-10||p[1]>b[3]+1e-10)continue;const state=contains(area,p);if(state)t[state===2?'edges':'hits'].push(id);}
    }
  }
  assert.equal(allIds.size,manifest.areas);
  // Only unresolved objects need a second, independent geometry source; do not use nearest or prefix.
  const unresolved=points.filter(t=>t.hits.length!==1||t.edges.length);for(const t of unresolved){t.wgs=convertCoordinate(...t.bd09,'BD-09','WGS84');t.osm=new Map();}
  const cityById=new Map(load('data/catalog.json',catalogSha).collections.map(c=>[c.id,c]));
  // Hong Kong's DataV city polygon is incomplete. Respect the project's one reviewed
  // native-parent component capability, then require a strict match to an individual
  // OSM district. This reuses the already pinned, narrowly scoped receipt, not a guess.
  let hkFence=null,hkMatcher=null;
  if(unresolved.length){
    const metadataBytes=fs.readFileSync('config/osm-counties/810000.json'),geometryBytes=fs.readFileSync('config/osm-counties/810000.geojson');
    const boundaryInfo=JSON.parse(metadataBytes);hkFence=await loadVerifiedParentComponent({root:process.cwd(),cityId:'810000',boundaryInfo,geometryBytes,metadataBytes});
    if(hkFence)hkMatcher=prepareCountyMatcher(JSON.parse(geometryBytes));
  }
  if(unresolved.length)for(const name of fs.readdirSync('config/osm-counties').filter(n=>/^\d{6}\.json$/.test(n))){
    const side=load('config/osm-counties/'+name),id=side.cityId,city=cityById.get(id);if(!city||!side.parentUsable||!side.parentSha256)continue;
    assert.equal(side.coordinateSystem,'WGS84');const file=id+'.parent.geojson',g=load('config/osm-counties/'+file,side.parentSha256);
    const features=g.type==='FeatureCollection'?g.features:[g];const areas=features.flatMap(f=>polygon(f.geometry??f));
    for(const t of unresolved)if(contains(areas,t.wgs)===1)t.osm.set(id,{id,name:city.name,province:city.province,method:'inside-osm-parent',boundaryFile:file,boundarySha256:side.parentSha256});
  }
  if(hkFence&&unresolved.length){
    const side=load('config/osm-counties/810000.json'),file='810000.geojson',features=JSON.parse(fs.readFileSync('config/osm-counties/'+file));
    for(const t of unresolved){
      const candidate=hkMatcher.assign(...t.wgs).county?.id;
      if(candidate&&hkFence.allows(t.wgs[0],t.wgs[1],candidate)){
        const cf=features.features.find(f=>f.properties.id===candidate),city=cityById.get('810000');
        if(cf)t.osm.set('810000',{id:'810000',name:city.name,province:city.province,method:'inside-hk-reviewed-component',boundaryFile:file,boundarySha256:side.sha256,boundaryDate:side.timestamp,countyId:candidate,countyName:cf.properties.name,hkRelationId:cf.properties.osmRelationId});
      }
    }
  }
  const put=db.prepare('UPDATE input SET city=?,assignment=? WHERE id=?'),byCity={},methods={};const count=points.length;let pending=0;
  db.exec('BEGIN');for(const t of points){let a;
    if(t.hits.length===1&&!t.edges.length)a=places.get(t.hits[0]);
    else if(t.osm?.size===1){const o=[...t.osm.values()][0],candidates=[...t.hits,...t.edges];if(o.method==='inside-hk-reviewed-component'||!candidates.length||candidates.includes(o.id))a=o;}
    if(t.owner){const c=cityById.get(t.owner);assert(c);a={id:c.id,name:c.name,province:c.province,method:'existing-owner',geo:a??null,archiveSignature:baseSignature};}
    if(!a){a={id:null,method:'unassigned',datavInside:t.hits,datavBoundary:t.edges,osmInside:[...(t.osm?.keys()??[])]};pending++;}
    put.run(a.id,JSON.stringify(a),t.id);add(methods,a.method);if(a.id)add(byCity,a.id);
  }db.exec('COMMIT');return {count,methods,byCity,pending,datavAreas:allIds.size};
}
async function prepare(zipFile){
  const {cache}=baseState();fs.mkdirSync(work,{recursive:true});const run=fs.mkdtempSync(work+'/run-');console.log('Private run:',run);
  const owners=readDb(cache+'/owners.sqlite');assert.equal(owners.prepare('SELECT value FROM metadata WHERE key=?').get('signature').value,baseSignature);const owner=owners.prepare('SELECT city FROM owners WHERE panoid=?');
  const oldPending=new Set(spec.oldPendingCodes.flatMap(k=>load(`data/imports/intake-${k}-pending.json`).records.map(r=>r.panoid)));let merged=0;
  const db=new DatabaseSync(run+'/input.sqlite');db.exec(`PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;PRAGMA cache_size=-4096;
    CREATE TABLE input(id TEXT PRIMARY KEY,seq INTEGER UNIQUE,name TEXT,idx INTEGER,lng REAL,lat REAL,raw TEXT,owner TEXT,city TEXT,assignment TEXT,e TEXT,newrow TEXT);`);
  let sourceIndexes=null;
  if(spec.sourceIndicesFile){assert.equal((await fileFingerprint(spec.sourceIndicesFile)).sha256,spec.sourceIndicesSha256);sourceIndexes=new Map();for(const line of fs.readFileSync(spec.sourceIndicesFile,'utf8').split('\n'))if(line){const item=JSON.parse(line);assert(/^[\x21-\x7e]{1,256}$/.test(item.panoid)&&Number.isSafeInteger(item.sourceRecordIndex)&&item.sourceRecordIndex>0&&!sourceIndexes.has(item.panoid));sourceIndexes.set(item.panoid,item.sourceRecordIndex);}}
  const insert=db.prepare('INSERT INTO input(id,seq,name,idx,lng,lat,raw,owner) VALUES(?,?,?,?,?,?,?,?)');const members=[],ids=[];let seq=0,earliest=null,latest=null;
  for(const f of entries(zipFile)){db.exec('BEGIN');for(const [i,r]of f.records.entries()){
    assert.match(r.id,/^\d{25}[A-Za-z0-9]{2}$/);assert.equal(r.id,r.sid);assert.equal(r.id,r.panoId);assert.equal(r.source,'baidu');assert.equal(r.isHidden,true);assert.equal(r.sourceType,'hidden');
    assert.equal(r.capture,r.id.slice(10,25));const d=panoidCaptured(r.id);assert(d);if(earliest===null||d<earliest)earliest=d;if(latest===null||d>latest)latest=d;
    assert.deepEqual(mcToBd09(r.x,r.y),[r.lng,r.lat],r.id);const old=owner.get(r.id)?.city??null;if(old)merged++;assert(!oldPending.has(r.id));
     const sourceIndex=sourceIndexes?.get(r.id)??i+1;insert.run(r.id,++seq,f.name,sourceIndex,r.lng,r.lat,JSON.stringify(r),old);ids.push(r.id);
  }db.exec('COMMIT');members.push({name:f.name,bytes:f.bytes,sha256:f.sha256,inputRecords:f.records.length,...(spec.sourceOrigin?{sourceOriginName:spec.sourceOrigin.name,sourceOriginSha256:spec.sourceOrigin.sha256}:{})});}
   owners.close();assert.equal(seq,inputCount);if(sourceIndexes)assert.equal(sourceIndexes.size,seq,'Source-index sidecar count differs');assert.equal(merged,spec.expectedMerges);assert.equal(idDigest(ids),idSha);const mapping=await locate(db);db.close();
   save(run+'/prepared.json',{zip:{name:zipName,sha256:zipSha,bytes:spec.zipBytes,kind:spec.sourceKind??'zip',...(spec.sourceOrigin?{sourceOrigin:spec.sourceOrigin}:{}),...(spec.sourceIndicesSha256?{sourceIndicesSha256:spec.sourceIndicesSha256}:{})},catalogSha,baseSignature,members,inputRecords:seq,sourceIdsSha256:idSha,insideZipDuplicates:0,exactArchivePrimaryHits:merged,sourceCoordinateExactMatches:seq,sourceCaptureExactMatches:seq,encodedRangeWithoutTimezone:[earliest,latest],boundaryManifestSha256:boundarySha,mapping});
  console.log(JSON.stringify({run,records:seq,primaryHits:merged,cities:Object.keys(mapping.byCity).length,methods:mapping.methods,earliest,latest}));
}
function rawFile(d){
  assert.match(d.responseSha256,/^[a-f0-9]{64}$/);const rel=d.rawShard?.replaceAll('\\','/'),sha=d.responseSha256;
  assert(spec.rawRoots.some(root=>rel===`${root}/${sha.slice(0,2)}/${sha}.json`));
  const file=path.resolve(rel);assert.equal(fs.realpathSync(file),file);return file;
}
function rawVerdict(c,hasProvider){
  if(hasProvider&&c.Roads===0&&c.Links===0&&c.HasTopo===0&&c.TimeLine===1)return 'hidden';
  if(hasProvider&&c.Roads>0&&c.Links>0&&c.HasTopo===1&&c.TimeLine>1)return 'time-machine';
  return 'unknown';
}
async function verifyRevision(file){
  if(!spec.priorEvidence)return null;
  const prior=spec.priorEvidence,oldFile=prior.root+'/decisions.jsonl',oldManifest=load(prior.root+'/manifest.json',prior.manifestSha);
  assert.equal(oldManifest.decisionsSha256,prior.decisionsSha);assert.equal((await fileFingerprint(oldFile)).sha256,prior.decisionsSha);
  const readLines=f=>createInterface({input:fs.createReadStream(f,{encoding:'utf8'}),crlfDelay:Infinity})[Symbol.asyncIterator]();
  const previous=readLines(oldFile),next=readLines(file),h1=createHash('sha256'),h2=createHash('sha256');let alreadyVerified=0,previouslyPending=0,newlyVerified=0,stillPending=0;
  for(;;){const o=await previous.next(),n=await next.next();assert.equal(o.done,n.done);if(o.done)break;
    h1.update(o.value+'\n');h2.update(n.value+'\n');const before=JSON.parse(o.value),after=JSON.parse(n.value);assert.equal(before.panoid,after.panoid);
    if(before.status==='verified'){assert.equal(o.value,n.value,'Previously verified line changed: '+before.panoid);alreadyVerified++;}
    else{assert.equal(before.status,'pending');previouslyPending++;if(after.status==='verified')newlyVerified++;else{assert.equal(after.status,'pending');stillPending++;}}
  }
  assert.equal(h1.digest('hex'),prior.decisionsSha);assert.equal(h2.digest('hex'),spec.decisionsSha);assert.equal(alreadyVerified,prior.verified);assert.equal(previouslyPending,prior.pending);
  return {previousDecisionsSha256:prior.decisionsSha,previousManifestSha256:prior.manifestSha,previouslyVerifiedUnchanged:alreadyVerified,previouslyPending,newlyVerified,stillPending};
}
async function bindEvidence(db){
  assert(/^[a-f0-9]{64}$/.test(spec.manifestSha)&&/^[a-f0-9]{64}$/.test(spec.decisionsSha),'Evidence handoff not pinned');const root=evidenceRoot,file=root+'/decisions.jsonl',manifest=load(root+'/manifest.json',spec.manifestSha);assert.equal(manifest.archiveSha256,zipSha);assert.equal(manifest.targetIdsSha256,idSha);assert.equal(manifest.decisionsSha256,spec.decisionsSha);const info=await fileFingerprint(file);assert.equal(manifest.decisionsSha256,info.sha256,'Decision file hash');
  const store=db.prepare('UPDATE input SET e=? WHERE id=? AND e IS NULL'),getSourceIndex=db.prepare('SELECT idx FROM input WHERE id=?');db.exec('BEGIN');let count=0;
  for await(const line of createInterface({input:fs.createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity})){assert(line&&Buffer.byteLength(line)<32768);const d=JSON.parse(line);
     assert.match(d.panoid,/^\d{25}[A-Za-z0-9]{2}$/);assert(['verified','pending'].includes(d.status));const target=getSourceIndex.get(d.panoid);assert(target,'Evidence decision target is absent from the source roster');if(d.sourceRecordIndex!==undefined)assert.equal(target.idx,d.sourceRecordIndex,'Evidence decision source line mismatch '+d.panoid);
    if(d.status==='pending'){assert.equal(d.verdict,null);assert(typeof d.reason==='string'&&d.reason.length>0);}
    else{assert(['hidden','time-machine','unknown'].includes(d.verdict));assert(Number.isFinite(Date.parse(d.fetchedAt)));assert.equal(typeof d.providerPresent,'boolean');}
    if(d.rawShard!=null)rawFile(d);else assert.equal(d.status,'pending');
    assert.equal(store.run(JSON.stringify(d),d.panoid).changes,1,d.panoid);count++;
  }
  assert.equal(count,inputCount);assert.equal(db.prepare('SELECT COUNT(*) n FROM input WHERE e IS NULL').get().n,0);db.exec('COMMIT');
  let last=null,doc,content,rawFiles=0,verified=0,missing=0;
  for(const {e}of db.prepare("SELECT e FROM input ORDER BY json_extract(e,'$.responseSha256'),id").iterate()){
    const d=JSON.parse(e);if(d.rawShard&&d.responseSha256!==last){last=d.responseSha256;const b=fs.readFileSync(rawFile(d));assert.equal(hash(b),last);try{doc=JSON.parse(b);}catch{doc=null;}content=new Map();for(const item of (Array.isArray(doc?.content)?doc.content:[])){if(content.has(item.ID))content.set(item.ID,null);else content.set(item.ID,item);}rawFiles++;}
    const same=d.rawShard?content?.get(d.panoid):null;
    const complete=Boolean(d.rawShard&&(doc?.result?.error===0||doc?.result?.error==='0')&&same&&Object.hasOwn(same,'Provider')&&Array.isArray(same.Roads)&&Array.isArray(same.Links)&&Array.isArray(same.TimeLine)&&typeof same.HasTopo==='number'&&Number.isFinite(same.HasTopo));
    if(d.status==='pending'){missing++;assert(!complete,'Complete successful target mislabeled pending: '+d.panoid);continue;}verified++;assert(complete,d.panoid);const item=same;
    const c={Roads:item.Roads.length,Links:item.Links.length,HasTopo:item.HasTopo,TimeLine:item.TimeLine.length};
    assert.deepEqual(d.counts,c,d.panoid);assert.equal(d.providerPresent,Object.hasOwn(item,'Provider'));assert.deepEqual(d.provider,item.Provider??null);assert.equal(d.verdict,rawVerdict(c,d.providerPresent),d.panoid);
  }
  const revision=await verifyRevision(file);return {decisionsSha256:info.sha256,uniqueSourceIds:count,rawResponseFiles:rawFiles,verified,pending:missing,...(revision?{revision}: {})};
}
function canonical(t,s,d){
  const raw=JSON.parse(t.raw),a=JSON.parse(t.assignment),verified=d.status==='verified',category=verified?d.verdict:'unknown';
  const assignment=a.method==='existing-owner'?{id:a.id,adcode:a.id,name:a.name,province:a.province,method:a.method,distance:null,distanceUnit:'m',source:`archive-primary-key#${baseSignature}`,spatialCheck:a.geo}: a.method==='inside-hk-reviewed-component'?{id:a.id,adcode:a.id,name:a.name,province:a.province,method:a.method,distance:0,distanceUnit:'m',source:`${a.boundaryFile}#${a.boundarySha256}; BD09->WGS84; reviewed HK component; OSM county ${a.countyId}`,administrativeArea:{source:'OpenStreetMap',match:'matched',level:'county',cityId:a.id,countyId:a.countyId,countyName:a.countyName,osmRelationId:a.hkRelationId,boundaryDate:a.boundaryDate,partialParent:{mode:'partial-native-component',receiptId:'hk-r913110-component-11-v1',parentRelationId:'913110',componentIndex:11}}}:{id:a.id,adcode:a.id,name:a.name,province:a.province,method:a.method,distance:0,distanceUnit:'m',source:`${a.boundaryFile}#${a.boundarySha256}; ${a.method==='inside-osm-parent'?'BD09->WGS84; OSM':'BD09->GCJ02; DataV'}`};
  const sourceIdBinding=spec.sourceKind==='json-file'?{sourceFileSha256:zipSha}:{sourceZipSha256:zipSha};
  const vehicleId=spec.noVehicleId?null:'090-'+s.name.slice(15,17);
   const extra={originalRecord:raw,sourceBatch:batch,crawlerSource:s.name,...sourceIdBinding,...(spec.sourceOrigin?{sourceOrigin:{name:spec.sourceOrigin.name,sha256:spec.sourceOrigin.sha256}}:{}),sourceRecordIndex:t.idx,inputCoordinateSystem:'BD-09',...(vehicleId?{vehicleId}:{})};
  assert.match(s.name,memberPattern);if(spec.noVehicleId)assert(!Object.hasOwn(extra,'vehicleId'));else assert.equal(extra.vehicleId,'090-'+memberPattern.exec(s.name)[1]);
  if(verified){extra.hiddenAudit={policy,result:category==='hidden'?'confirmed':category==='time-machine'?'time-machine':'not-confirmed',auditedAt:d.fetchedAt,fields:d.counts,providerPresent:d.providerPresent,providerCode:d.provider};extra.sdataResponseSha256=d.responseSha256;}
  else{extra.classificationPending={policy,reason:d.reason,...(d.fetchedAt?{attemptedAt:d.fetchedAt}:{}),...(d.responseSha256?{responseSha256:d.responseSha256}:{}),...(!spec.historicalSchema?{requestCount:d.requestCount??null,lastAttemptAt:d.lastAttemptAt??null}:{})};}
  const m={source:'baidu',sourceType:category,isHidden:category==='hidden',sourceFile:s.name,sourceId:`${s.name}@${s.sha256}`,originalMetadataOnly:true,cityAssignment:assignment,links:[],extra,
    timeLine:raw.timeLine,movementCount:raw.movementCount,verification:{...raw.verification,...(verified?{sdataFourField:{...d.counts,policy}}:{})},gapId:raw.gapId,x:raw.x,y:raw.y,roadName:raw.roadName};
  const row=[raw.id,raw.lng,raw.lat,raw.roadName,raw.imageDate??'',raw.heading??null,false,true,'baidu',m];validateRows([row]);assert.equal(categoryFor(row),category);return row;
}
function counts(){return {hidden:0,'time-machine':0,'unknown-mixed':0,'pending-evidence':0};}
function newDiagnostics(){return {rows:0,metadataOnly:0,sourceHidden:0,timelineEmpty:0,timelineSingle:0,timelineMultiple:0,timelineMissing:0,movementZero:0,movementPositive:0,movementMissing:0,movementInvalid:0};}
function inspectSource(d,r){d.rows++;if(r.verification?.mode==='metadata-only')d.metadataOnly++;if(r.isHidden===true)d.sourceHidden++;if(!Array.isArray(r.timeLine))d.timelineMissing++;else if(!r.timeLine.length)d.timelineEmpty++;else if(r.timeLine.length===1)d.timelineSingle++;else d.timelineMultiple++;if(!Object.hasOwn(r,'movementCount'))d.movementMissing++;else if(!Number.isSafeInteger(r.movementCount)||r.movementCount<0)d.movementInvalid++;else if(r.movementCount===0)d.movementZero++;else d.movementPositive++;}
const keyFor=d=>d.status==='pending'?'pending-evidence':d.verdict==='unknown'?'unknown-mixed':d.verdict;
class ShardWriter{
  constructor(file){fs.mkdirSync(path.dirname(file),{recursive:true});this.fd=fs.openSync(file,'wx');this.bytes=0;this.count=0;this.bounds=null;this.buf='';this.size=0;this.h=createHash('sha256');this.push('[\n');}
  flush(){if(this.buf){const b=Buffer.from(this.buf);fs.writeFileSync(this.fd,b);this.h.update(b);this.bytes+=b.length;this.buf='';this.size=0;}}
  push(text){this.buf+=text;this.size+=Buffer.byteLength(text);if(this.size>=65536)this.flush();}
  row(text,lng,lat){assert(Buffer.byteLength(text)<1024**2);this.push((this.count?',\n':'')+text);this.count++;this.bounds=joinBox(this.bounds,pointBox(lng,lat));}
  finish(){this.push('\n]\n');this.flush();fs.closeSync(this.fd);assert(this.bytes<maxBytes&&this.count<=maxRows);return {bytes:this.bytes,sha256:this.h.digest('hex'),count:this.count,bounds:this.bounds};}
}
async function stage(r,reuseArg=null){
  const run=runPath(r),p=load(run+'/prepared.json');assert.equal(p.sourceIdsSha256,idSha);assert(!fs.existsSync(run+'/stage'));assert(!fs.existsSync(run+'/plan.json'));
  let reuse=null;
  if(reuseArg){const prior=runPath(reuseArg);assert(spec.priorEvidence&&prior!==run&&!fs.existsSync(prior+'/applied.json'));const plan=load(prior+'/plan.json'),checked=load(prior+'/verified-stage.json');assert.equal(plan.baseCatalogSha256,catalogSha);assert.equal(checked.planSha256,(await fileFingerprint(prior+'/plan.json')).sha256);assert(checked.verified&&!checked.applied);const receipt=load(prior+'/stage/'+receiptRel),cat=load(prior+'/stage/catalog.json');assert.equal(receipt.evidence.decisionsSha256,spec.priorEvidence.decisionsSha);reuse={prior,receipt,cities:new Map(cat.collections.map(c=>[c.id,c])),files:plan.files.filter(f=>f.rel.startsWith('baidu/'))};}
     const {catalog,validation}=baseState(),baseCount=catalog.total,descs=new Map(validation.files.map(f=>[f.path,f])),byId=new Map(catalog.collections.map(c=>[c.id,c]));
     const binzhouHiddenIds=spec.binzhouSource?new Set((await binzhouSourceIds(spec.binzhouSource)).ids):null;
  const db=new DatabaseSync(run+'/input.sqlite');db.exec('PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;PRAGMA cache_size=-16384;PRAGMA temp_store=FILE');
  if(spec.historicalSchema&&!db.prepare('PRAGMA table_info(input)').all().some(c=>c.name==='owner'))db.exec('ALTER TABLE input ADD COLUMN owner TEXT');const audit=await bindEvidence(db);console.log('Evidence reverified',audit);
  const src=new Map(p.members.map(s=>[s.name,{...s,sourceHidden:s.inputRecords,sourceDiagnostics:newDiagnostics(),archived:0,pendingOwner:0,verdicts:counts(),archivedVerdicts:counts(),confirmed:[],archivedConfirmed:[]}]));
  const byCity={},pending=[],totals=counts(),archived=counts(),addedCounts=counts(),mergedCounts=counts(),pendingClass=counts(),files=[],pendingReasons={};
  const addedHidden=[],addedTime=[],mergedCandidates=new Map(),mergedObservations=[],duplicates={exactDuplicates:0,differingDuplicates:0};
  for(const t of db.prepare('SELECT * FROM input ORDER BY seq').iterate()){
    const d=JSON.parse(t.e),s=src.get(t.name),key=keyFor(d);inspectSource(s.sourceDiagnostics,JSON.parse(t.raw));if(d.status==='pending')add(pendingReasons,d.reason);add(s.verdicts,key);add(totals,key);if(key==='hidden')s.confirmed.push(t.id);
    if(!t.city){s.pendingOwner++;add(pendingClass,key);pending.push({panoid:t.id,city:null,sourceFile:s.name,sourceSha256:s.sha256,sourceRecordIndex:t.idx,assignment:JSON.parse(t.assignment),originalRecord:JSON.parse(t.raw),sdata:{status:d.status,verdict:d.verdict,reason:d.reason??null,fields:d.counts,providerPresent:d.providerPresent,providerCode:d.provider,responseSha256:d.responseSha256,fetchedAt:d.fetchedAt??null}});continue;}
    assert(byId.has(t.city));const c=byCity[t.city]??={name:byId.get(t.city).name,added:0,merged:0,verdicts:counts(),typeCounts:types(),sources:new Set(),confirmed:[]};c.sources.add(s.name);add(archived,key);add(s.archivedVerdicts,key);s.archived++;
    if(!spec.historicalSchema){c.mergedVerdicts??=counts();c.mergedPrimaryBefore??=[];c.mergedPrimaryAfter??=[];c.timeMachine??=[];s.addedVerdicts??=counts();s.mergedVerdicts??=counts();}
    if(t.owner){assert.equal(t.city,t.owner);c.merged++;add(c.mergedVerdicts,key);add(s.mergedVerdicts,key);add(mergedCounts,key);}
    else{c.added++;add(c.verdicts,key);add(c.typeCounts,d.verdict??'unknown');add(addedCounts,key);if(s.addedVerdicts)add(s.addedVerdicts,key);if(key==='hidden'){c.confirmed.push(t.id);addedHidden.push(t.id);}else if(key==='time-machine'){c.timeMachine?.push(t.id);addedTime.push(t.id);}}
    if(key==='hidden')s.archivedConfirmed.push(t.id);if(t.owner){const variant=canonical(t,s,d);mergedCandidates.set(t.id,{t,variant,sourceSha:s.sha256});}
  }assert.equal(pending.length,p.mapping.pending);
  // Keep full old parts byte-for-byte. Only stream the partially filled last part, and only in a touched city.
  const rowsFor=db.prepare('SELECT * FROM input WHERE city=? AND owner IS NULL ORDER BY seq');db.exec('CREATE INDEX IF NOT EXISTS city_seq ON input(city,seq)');
  for(const [id,ct]of Object.entries(byCity)){
    const c=byId.get(id),originalFiles=c.files.slice(),oldCount=c.count;
    const unchanged=reuse?.receipt.byCity[id];
    if(unchanged&&unchanged.verdicts['pending-evidence']===0&&unchanged.mergedVerdicts['pending-evidence']===0){
      const after=reuse.cities.get(id),parts=reuse.files.filter(f=>f.rel.split('/')[1]===id);assert(parts.length>0);assert.equal(oldCount,unchanged.before);assert.equal(after.count,oldCount+ct.added);
      for(const f of parts){const rel=safeRel(f.rel),source=reuse.prior+'/stage/'+rel,target=run+'/stage/'+rel;assert.equal(f.before,descs.get(rel)?.sha256??null);assert.equal((await fileFingerprint(source)).sha256,f.after);fs.mkdirSync(path.dirname(target),{recursive:true});fs.linkSync(source,target);files.push({...f});}
      Object.assign(c,after);delete ct.sources;ct.before=oldCount;ct.after=c.count;ct.addedHiddenIdsSha256=idDigest(ct.confirmed);delete ct.confirmed;ct.addedTimeMachineIdsSha256=idDigest(ct.timeMachine);delete ct.timeMachine;
      for(const detail of reuse.receipt.mergedObservations.filter(o=>o.city===id)){assert(mergedCandidates.has(detail.panoid));const candidate=mergedCandidates.get(detail.panoid);assert.equal(candidate.variant[9].extra.sdataResponseSha256,detail.sourceResponseSha256);assert.equal(sourceFingerprint(candidate.variant[9].extra.originalRecord),detail.rawSha256);ct.mergedPrimaryBefore.push({panoid:detail.panoid,...detail.previous});ct.mergedPrimaryAfter.push({panoid:detail.panoid,...detail.current});add(duplicates,detail.duplicateKind);mergedObservations.push(detail);mergedCandidates.delete(detail.panoid);}
      assert.deepEqual(ct,unchanged,'Unchanged city no longer reconciles: '+id);continue;
    }
    let cap=c.shardMaxRows??maxRows;
    if(!c.shardMaxRows&&c.files.length===1&&c.count>=20000){cap=c.count;c.shardMaxRows=cap;}
    const last=descs.get(c.files.at(-1));assert(last&&last.count<=cap);
    const lastOpen=last.count<cap;
    let w=null,rel=null,index=0;
    function open(at){rel=at??`baidu/${id}/points-${String(index+1).padStart(3,'0')}.json`;w=new ShardWriter(`${run}/stage/${rel}`);}
    function seal(advance=false){if(!w)return;const q=w.finish(),before=descs.get(rel)?.sha256??null;if(before===null){assert(!fs.existsSync('data/'+rel));c.files.push(rel);}files.push({rel,before,after:q.sha256,bytes:q.bytes,count:q.count,bounds:q.bounds});if(advance)index++;w=null;}
    const inBounds=(b,lng,lat)=>Array.isArray(b)&&lng>=b[0]-0.05&&lng<=b[2]+0.05&&lat>=b[1]-0.05&&lat<=b[3]+0.05;
    const pendingHere=()=>[...mergedCandidates.values()].filter(v=>v.t.city===id);
     const mergeOne=(row,raw)=>{const candidate=mergedCandidates.get(row[0]);if(!candidate)return raw;const {t,variant,sourceSha}=candidate;assert.equal(t.owner,id);const protectedPrimary=Boolean(protectedDecision(row,id,binzhouHiddenIds));const {newRaw,detail}=mergeObservation(row,raw,variant,t,sourceSha,{protectedPrimary});validateRows([row]);add(duplicates,detail.duplicateKind);const cstat=byCity[id];cstat.mergedPrimaryBefore.push({panoid:t.id,...detail.previous});cstat.mergedPrimaryAfter.push({panoid:t.id,...detail.current});mergedObservations.push(detail);mergedCandidates.delete(row[0]);return newRaw;};
    let appended=false;
    function appendNew(){assert(!appended);appended=true;for(const t of rowsFor.iterate(id)){if(!w)open();const rowText=JSON.stringify(canonical(t,src.get(t.name),JSON.parse(t.e)));w.row(rowText,t.lng,t.lat);c.bounds=joinBox(c.bounds,pointBox(t.lng,t.lat));if(w.count===cap)seal(true);}}
    // A merge target may sit in any shard, not just the partially filled last one. Rewrite exactly
    // the shards whose bounds hold a pending target, keeping every other shard byte-identical.
    for(let i=0;i<originalFiles.length;i++){
      const filePath=originalFiles[i],desc=descs.get(filePath),isLast=i===originalFiles.length-1;
      if(isLast&&lastOpen)continue; // handled below with the append
      if(!pendingHere().some(v=>inBounds(desc.bounds,v.t.lng,v.t.lat)))continue;
      const beforePending=pendingHere().length;
      open(filePath);const hash=createHash('sha256');let oldN=0;
      for await(const {row,raw}of streamRows('data/'+filePath,{onChunk:b=>hash.update(b)})){w.row(mergeOne(row,raw),row[1],row[2]);oldN++;}
      assert.equal(hash.digest('hex'),desc.sha256);assert.equal(oldN,desc.count);
      if(pendingHere().length<beforePending)seal(false);
      else{w.finish();fs.unlinkSync(`${run}/stage/${rel}`);w=null;}
    }
    if(lastOpen&&(ct.added>0||pendingHere().length>0)){
      index=originalFiles.length-1;open(last.path);const hash=createHash('sha256');let oldN=0;
      for await(const {row,raw}of streamRows('data/'+rel,{onChunk:b=>hash.update(b)})){w.row(mergeOne(row,raw),row[1],row[2]);oldN++;}
      assert.equal(hash.digest('hex'),last.sha256);assert.equal(oldN,last.count);
      appendNew();seal(true);
    }
    index=originalFiles.length;if(!appended&&ct.added>0){appendNew();seal(true);}
    c.count+=ct.added;assert.equal(c.files.length,Math.ceil(c.count/cap));c.sources=[...new Set([...(c.sources??[]),...ct.sources])];delete ct.sources;ct.before=oldCount;ct.after=c.count;ct.addedHiddenIdsSha256=idDigest(ct.confirmed);delete ct.confirmed;if(!spec.historicalSchema){ct.addedTimeMachineIdsSha256=idDigest(ct.timeMachine);delete ct.timeMachine;}
  }
  assert.equal(mergedCandidates.size,0,'Expected registered owner was not found in affected last shards; refusing to add a competing primary');assert.equal(mergedObservations.length,p.exactArchivePrimaryHits);
  const recorded=p.inputRecords-pending.length,merged=mergedObservations.length,publishedTotal=recorded-merged;catalog.total+=publishedTotal;catalog.updatedAt=new Date().toISOString();assert.equal(catalog.total,catalog.collections.reduce((n,c)=>n+c.count,0));
    const sum=catalog.importSummary,sourceBinding={...(spec.sourceKind==='json-file'?{sourceFile:zipName,sourceFileSha256:zipSha}:{sourceZip:zipName,sourceZipSha256:zipSha}),...(spec.sourceOrigin?{sourceOrigin:spec.sourceOrigin}:{})};for(const s of src.values()){const matched=mergedObservations.filter(o=>o.sourceFile===s.name);const exact=matched.filter(o=>o.duplicateKind==='exactDuplicates').length;sum.files.push({name:s.name,bytes:s.bytes,sha256:s.sha256,sourceBatch:batch,inputCoordinateSystem:'BD-09',...sourceBinding,inputRecords:s.inputRecords,rawRecords:s.archived,uniquePanoids:s.archived-matched.length,exactDuplicates:exact,differingDuplicates:matched.length-exact,invalidRecords:0,existingIds:matched.length,pendingRecords:s.pendingOwner});if(!spec.historicalSchema){s.added=s.archived-matched.length;s.merged=matched.length;s.exactDuplicates=exact;s.differingDuplicates=matched.length-exact;}}
  sum.sourceFiles+=src.size;sum.uniquePanoids+=publishedTotal;sum.rawRecords+=recorded;sum.exactDuplicates+=duplicates.exactDuplicates;sum.differingDuplicates+=duplicates.differingDuplicates;assert.equal(catalog.total,sum.uniquePanoids);assert.equal(sum.rawRecords,sum.uniquePanoids+sum.exactDuplicates+sum.differingDuplicates+sum.invalidRecords);assert.equal(sum.files.length,sum.sourceFiles);
  const all=[],inside=[];for(const s of src.values()){all.push(...s.confirmed);inside.push(...s.archivedConfirmed);s.confirmedIdsSha256=idDigest(s.confirmed);s.archivedConfirmedIdsSha256=idDigest(s.archivedConfirmed);delete s.confirmed;delete s.archivedConfirmed;}
  fs.writeFileSync(run+'/confirmed-ids.txt',all.sort().map(id=>id+'\n').join(''),{flag:'wx'});fs.writeFileSync(run+'/added-hidden-ids.txt',addedHidden.sort().map(id=>id+'\n').join(''),{flag:'wx'});
  const hiddenRows=db.prepare("SELECT name,idx,id,city FROM input WHERE json_extract(e,'$.status')='verified' AND json_extract(e,'$.verdict')='hidden' ORDER BY name,idx").all();
  const hiddenTsv=makeHiddenTsv(hiddenRows);fs.writeFileSync(run+'/confirmed-hidden-by-member.tsv',hiddenTsv,{flag:'wx'});
    const receipt={schemaVersion:1,batch,source:{...p.zip,...(spec.sourceKind==='json-file'?{kind:'json-file'}:{kind:'zip'}),...(spec.sourceOrigin?{origin:spec.sourceOrigin}:{})},confirmedIndex:{encoding:'UTF-8 TSV: member, 1-based sourceRecordIndex, panoid, archive city or unassigned; ordered by member then index; LF, with header',records:hiddenRows.length,sha256:hash(hiddenTsv)},members:[...src.values()],original:p.inputRecords,archived:recorded,added:publishedTotal,merged,duplicateInInput:0,pendingCity:pending.length,
    inputIdsSha256:idSha,evidence:{...audit,policy,providerRule:'Provider field present; value unrestricted',pendingReasons,inputVerdicts:totals,archivedVerdicts:archived,outsideArchiveVerdicts:pendingClass},confirmedInputIdsSha256:idDigest(all),addedHiddenIdsSha256:idDigest(addedHidden),hiddenRemoved:mergedObservations.filter(o=>o.previous.category==='hidden'&&o.current.category!=='hidden').length,
    geographicalEvidence:{datavManifestSha256:boundarySha,methods:p.mapping.methods,strictInteriorOnly:true,prefixGuess:false},archive:{before:baseCount,after:catalog.total,collections:catalog.collections.length,shards:catalog.collections.reduce((n,c)=>n+c.files.length,0),writtenShards:files.map(f=>f.rel)},byCity};
  if(!spec.historicalSchema){Object.assign(receipt.evidence,{addedVerdicts:addedCounts,mergedVerdicts:mergedCounts});Object.assign(receipt,{...duplicates,archivedConfirmedIdsSha256:idDigest(inside),addedTimeMachineIdsSha256:idDigest(addedTime),mergedObservations,mergedExistingIdsSha256:idDigest(mergedObservations.map(o=>o.panoid)),existingPrimaryHiddenGained:mergedObservations.filter(o=>o.previous.category!=='hidden'&&o.current.category==='hidden').length,existingPrimaryTimeMachineGained:mergedObservations.filter(o=>o.previous.category!=='time-machine'&&o.current.category==='time-machine').length});}
   const metadata={[receiptRel]:receipt,[pendingRel]:{schemaVersion:1,...sourceBinding,reason:'No unique strict city polygon or exact archive key. Not included in any collection.',datavBoundaryManifestSha256:boundarySha,records:pending},'imports/source-summary.json':{schemaVersion:1,provider:'baidu',...sum},'catalog.json':catalog};
  for(const[rel,v]of Object.entries(metadata)){const dst=`${run}/stage/${rel}`;save(dst,v);const q=await fileFingerprint(dst);files.push({rel,before:fs.existsSync('data/'+rel)?(await fileFingerprint('data/'+rel)).sha256:null,after:q.sha256,bytes:q.bytes});}
  save(run+'/plan.json',{schemaVersion:1,baseCatalogSha256:catalogSha,baseSignature,files});db.close();console.log(JSON.stringify({run,added:publishedTotal,merged,ownerPending:pending.length,types:archived,shards:files.length-4,archive:receipt.archive}));
}
async function verify(r){
  const run=runPath(r),applied=fs.existsSync(run+'/applied.json'),root=applied?'data':run+'/stage';
  const prepared=load(run+'/prepared.json'),plan=load(run+'/plan.json');assert.equal(plan.baseCatalogSha256,catalogSha);
  const receipt=load(root+'/'+receiptRel),catalog=load(root+'/catalog.json'),summary=load(root+'/imports/source-summary.json');
  assert.deepEqual(summary,{schemaVersion:1,provider:'baidu',...catalog.importSummary});assert.equal(catalog.total,spec.baseCount+receipt.added);assert.equal(catalog.collections.length,receipt.archive.collections);
  const cities=new Map(catalog.collections.map(c=>[c.id,c])),src=new Map(summary.files.slice(-memberCount).map(s=>[s.name,s]));assert.equal(src.size,memberCount);
  const db=readDb(run+'/input.sqlite'),query=db.prepare('SELECT * FROM input WHERE id=?'),ids=new Set(db.prepare('SELECT id FROM input').all().map(v=>v.id)),seen=new Set(),hidden=[],time=[],allConfirmed=[],memberStats=new Map(),cityStats=new Map(),seenMerged=new Set(),details=new Map((receipt.mergedObservations??[]).map(o=>[o.panoid,o]));
  for(const s of prepared.members){const a=src.get(s.name);assert.equal(a.bytes,s.bytes);assert.equal(a.sha256,s.sha256);assert.equal(a.inputRecords,s.inputRecords);assert.equal(a.inputRecords,a.rawRecords+a.pendingRecords);memberStats.set(s.name,{all:counts(),in:counts(),added:counts(),merged:counts(),ids:[],inIds:[]});}
  const pending=load(root+'/'+pendingRel);let largest=0,oldShardRowsCompared=0,oldPrimariesCompared=0;
  for(const f of plan.files){safeRel(f.rel);const file=root+'/'+f.rel;if(!f.rel.startsWith('baidu/')){assert.equal((await fileFingerprint(file)).sha256,f.after);continue;}
    const cid=f.rel.split('/')[1],city=cities.get(cid);assert(city.files.includes(f.rel));const h=createHash('sha256');let bytes=0,lines=0,n=0,box=null;
    // Old non-target rows are compared verbatim, in order, with the exact source part (or its hardlink backup).
    const old=f.before!==null?streamRows((applied?run+'/backup':'data')+'/'+f.rel)[Symbol.asyncIterator]():null;
    for await(const {row,raw}of streamRows(file,{onChunk:b=>{h.update(b);bytes+=b.length;for(let i=b.indexOf(10);i>=0;i=b.indexOf(10,i+1))lines++;}})){
      n++;box=joinBox(box,pointBox(row[1],row[2]));if(!ids.has(row[0])){assert(old);const previous=await old.next();assert(!previous.done);assert.equal(raw,previous.value.raw);oldShardRowsCompared++;continue;}
      const t=query.get(row[0]),d=JSON.parse(t.e),original=JSON.parse(t.raw),s=src.get(t.name),a=JSON.parse(t.assignment);let m=row[9];
      if(t.owner){assert.equal(t.owner,cid);assert(old);const prior=await old.next();assert(!prior.done);const oldRow=prior.value.row,oldRecord=prior.value.raw,detail=details.get(t.id);assert(detail);assert.equal(oldRow[0],row[0]);assert.equal(hash(oldRecord),detail.primaryPreviousRowSha256);assert.equal(hash(raw),detail.primaryCurrentRowSha256);assert.deepEqual(primaryState(oldRow),detail.previous);assert.deepEqual(primaryState(row),detail.current);
        const oldM=oldRow[9],newM=row[9],oldObs=oldM.observations??[],currentObs=newM.observations;assert.equal(currentObs.length,oldObs.length+1);assert.deepEqual(currentObs.slice(0,-1),oldObs);const observation=currentObs.at(-1);
        assert.equal(observation.source,t.name);assert.equal(observation.sourceFile,t.name);assert.equal(observation.sourceId,s.name+'@'+s.sha256);assert.equal(observation.rawSha256,sourceFingerprint(original));assert.equal(observation.rawSha256,detail.rawSha256);assert.equal(sourceFingerprint(oldM.extra?.originalRecord??oldM.originalRecord??oldRow),detail.primaryOriginalRecordSha256);assert.equal(observation.variant[0],row[0]);m=observation.variant[9];
        const unwrapped=structuredClone(row);unwrapped[9].observations=unwrapped[9].observations.slice(0,-1);if(!Object.hasOwn(oldM,'observations'))delete unwrapped[9].observations;
        // Removing *only* the audit promotion and appended observation must recover the entire untouched prior row.
        for(const k of ['sourceType','isHidden']){if(Object.hasOwn(oldM,k))unwrapped[9][k]=oldM[k];else delete unwrapped[9][k];}
        for(const k of ['hiddenAudit','sdataResponseSha256']){if(Object.hasOwn(oldM.extra??{},k))unwrapped[9].extra[k]=oldM.extra[k];else delete unwrapped[9].extra[k];}
        assert.deepEqual(unwrapped,oldRow);if(d.status==='verified'&&(!detail.previous.audited||detail.previous.category!==d.verdict)){assert.equal(categoryFor(row),d.verdict);assert.deepEqual(newM.extra.hiddenAudit.fields,d.counts);assert.equal(newM.extra.sdataResponseSha256,d.responseSha256);assert.equal(newM.extra.hiddenAudit.providerPresent,d.providerPresent);assert.deepEqual(newM.extra.hiddenAudit.providerCode,d.provider);}else{assert.deepEqual(primaryState(row),primaryState(oldRow));assert.deepEqual(newM.extra?.hiddenAudit,oldM.extra?.hiddenAudit);assert.equal(newM.extra?.sdataResponseSha256,oldM.extra?.sdataResponseSha256);}seenMerged.add(t.id);oldPrimariesCompared++;
      }
      const sourceRow=t.owner?row[9].observations.at(-1).variant:row,x=m.extra;assert(!seen.has(row[0]));seen.add(row[0]);assert.equal(t.city,cid);assert.equal(a.id,cid);
      assert.deepEqual(sourceRow.slice(0,9),[original.id,original.lng,original.lat,original.roadName,original.imageDate??'',original.heading??null,false,true,'baidu']);assert.deepEqual([sourceRow[1],sourceRow[2]],mcToBd09(m.x,m.y));
       assert.deepEqual(x.originalRecord,original);assert.equal(original.isHidden,true);assert.equal(x.sourceBatch,batch);assert.equal(spec.sourceKind==='json-file'?x.sourceFileSha256:x.sourceZipSha256,zipSha);assert.equal(x.sourceRecordIndex,t.idx);if(spec.noVehicleId)assert(!Object.hasOwn(x,'vehicleId'));else assert.equal(x.vehicleId,'090-'+t.name.slice(15,17));assert.equal(m.sourceId,`${s.name}@${s.sha256}`);assert.equal(m.sourceFile,s.name);
      assert.equal(m.cityAssignment.adcode,cid);assert.equal(m.cityAssignment.method,a.method);assert(m.cityAssignment.source.includes(a.method==='existing-owner'?baseSignature:a.boundarySha256));if(a.method==='existing-owner')assert.deepEqual(m.cityAssignment.spatialCheck,a.geo);assert.deepEqual(m.timeLine,original.timeLine);assert.equal(m.movementCount,original.movementCount);assert.equal(m.gapId,original.gapId);
      assert.equal(categoryFor(sourceRow),d.verdict??'unknown');assert.equal(m.sourceType,d.verdict??'unknown');assert.equal(m.isHidden,d.verdict==='hidden');validateRows([row]);
      if(d.status==='verified'){assert.equal(x.hiddenAudit.policy,policy);assert.equal(x.hiddenAudit.result,d.verdict==='hidden'?'confirmed':d.verdict==='time-machine'?'time-machine':'not-confirmed');assert.deepEqual(x.hiddenAudit.fields,d.counts);assert.deepEqual(x.hiddenAudit.providerCode,d.provider);assert.equal(x.hiddenAudit.providerPresent,d.providerPresent);assert.equal(x.hiddenAudit.auditedAt,d.fetchedAt);assert.equal(x.sdataResponseSha256,d.responseSha256);assert.deepEqual(m.verification.sdataFourField,{...d.counts,policy});assert(!x.classificationPending);}
      else{assert(!x.hiddenAudit&&!m.verification.sdataFourField);assert.equal(x.classificationPending.reason,d.reason);if(!spec.historicalSchema){assert.equal(x.classificationPending.responseSha256??null,d.responseSha256??null);assert.equal(x.classificationPending.requestCount,d.requestCount??null);assert.equal(x.classificationPending.lastAttemptAt,d.lastAttemptAt??null);if(d.requestCount===0)assert(!x.classificationPending.responseSha256&&!x.classificationPending.attemptedAt);}}
      const member=memberStats.get(t.name),cs=cityStats.get(cid)??{types:counts(),merged:counts(),ids:[],tm:[]};cityStats.set(cid,cs);add(member.all,keyFor(d));add(member.in,keyFor(d));add(t.owner?member.merged:member.added,keyFor(d));add(t.owner?cs.merged:cs.types,keyFor(d));
      if(d.verdict==='hidden'){if(!t.owner){hidden.push(t.id);cs.ids.push(t.id);}allConfirmed.push(t.id);member.ids.push(t.id);member.inIds.push(t.id);}else if(d.verdict==='time-machine'&&!t.owner){time.push(t.id);cs.tm.push(t.id);}
    }
    if(old)assert((await old.next()).done);assert.equal(h.digest('hex'),f.after);assert.equal(n,f.count);assert.equal(lines,n+2);assert.equal(bytes,f.bytes);assert.deepEqual(box,f.bounds);assert(bytes<maxBytes);assert(n<=(city.shardMaxRows??maxRows));largest=Math.max(largest,bytes);
  }
  for(const r of pending.records){const t=query.get(r.panoid),d=JSON.parse(t.e);assert.equal(t.city,null);assert.equal(r.city,null);assert(!seen.has(t.id));seen.add(t.id);assert.deepEqual(r.originalRecord,JSON.parse(t.raw));assert.equal(r.sourceRecordIndex,t.idx);assert.equal(r.sourceSha256,src.get(t.name).sha256);assert.deepEqual(r.assignment,JSON.parse(t.assignment));assert.equal(r.sdata.status,d.status);assert.equal(r.sdata.verdict,d.verdict);assert.equal(r.sdata.responseSha256,d.responseSha256);add(memberStats.get(t.name).all,keyFor(d));if(d.verdict==='hidden'){allConfirmed.push(t.id);memberStats.get(t.name).ids.push(t.id);}}
  assert.equal(seen.size,prepared.inputRecords);assert.equal(idDigest(seen),idSha);assert.equal(pending.records.length,receipt.pendingCity);assert.equal(idDigest(allConfirmed),receipt.confirmedInputIdsSha256);assert.equal(idDigest(hidden),receipt.addedHiddenIdsSha256);
  assert.equal((await fileFingerprint(run+'/added-hidden-ids.txt')).sha256,receipt.addedHiddenIdsSha256);
  for(const s of receipt.members){const a=memberStats.get(s.name);assert.deepEqual(s.verdicts,a.all);assert.deepEqual(s.archivedVerdicts,a.in);assert.equal(idDigest(a.ids),s.confirmedIdsSha256);assert.equal(idDigest(a.inIds),s.archivedConfirmedIdsSha256);if(!spec.historicalSchema){assert(s.addedVerdicts||s.inputRecords===0);assert(s.mergedVerdicts||s.inputRecords===0);assert.deepEqual(a.added,s.addedVerdicts??counts());assert.deepEqual(a.merged,s.mergedVerdicts??counts());}}
  for(const[id,ct]of Object.entries(receipt.byCity)){assert.deepEqual(cityStats.get(id).types,ct.verdicts);assert.equal(ct.addedHiddenIdsSha256,idDigest(cityStats.get(id).ids));assert.equal(ct.after,cities.get(id).count);assert.equal(ct.added,ct.after-ct.before);assert.equal(ct.merged,Object.values(cityStats.get(id).merged).reduce((n,v)=>n+v,0));if(!spec.historicalSchema){assert.deepEqual(ct.mergedVerdicts,cityStats.get(id).merged);assert.equal(ct.addedTimeMachineIdsSha256,idDigest(cityStats.get(id).tm));}}
  assert.equal(seenMerged.size,receipt.merged);if(!spec.historicalSchema){assert.equal(receipt.addedTimeMachineIdsSha256,idDigest(time));assert.equal(receipt.mergedExistingIdsSha256,idDigest(seenMerged));}
  db.close();const result={verified:true,applied,ids:seen.size,added:receipt.added,merged:receipt.merged,pendingCity:pending.records.length,archivedVerdicts:receipt.evidence.archivedVerdicts,oldShardRowsCompared,...(spec.historicalSchema?{}:{oldPrimariesCompared}),outputShards:plan.files.length-4,largestShardBytes:largest,sourceZipSha256:zipSha,planSha256:(await fileFingerprint(run+'/plan.json')).sha256,fullCatalogValidation:false};
  const dest=run+'/verified-'+(applied?'data':'stage')+'.json';if(fs.existsSync(dest))assert.deepEqual(load(dest),result);else save(dest,result);console.log(JSON.stringify(result));
}
async function apply(r){
  const run=runPath(r),plan=load(run+'/plan.json'),verified=load(run+'/verified-stage.json');assert(verified.verified&&!verified.applied);assert.equal((await fileFingerprint(run+'/plan.json')).sha256,verified.planSha256);assert(!fs.existsSync(run+'/applied.json'));
  assert(/^[a-f0-9]{64}$/.test(spec.decisionsSha));assert.equal(load(run+'/stage/'+receiptRel).evidence.decisionsSha256,spec.decisionsSha,'A superseded or unpinned stage may not be applied');
  const list=[];for(const f of plan.files){const rel=safeRel(f.rel),d='data/'+rel,s=run+'/stage/'+rel,b=run+'/backup/'+rel;assert.equal(fs.realpathSync(path.dirname(d)),path.resolve(path.dirname(d)));assert.equal((await fileFingerprint(s)).sha256,f.after,rel);assert.equal(fs.existsSync(d)?(await fileFingerprint(d)).sha256:null,f.before,rel);list.push({d,s,b,f});}
  const changed=[];try{for(const a of list){if(a.f.before!==null){fs.mkdirSync(path.dirname(a.b),{recursive:true});fs.linkSync(a.d,a.b);}fs.renameSync(a.s,a.d);changed.push(a);}save(run+'/applied.json',{files:changed.length,at:new Date().toISOString()});}
  catch(e){for(const a of changed.reverse()){fs.renameSync(a.d,a.s);if(a.f.before!==null)fs.renameSync(a.b,a.d);}throw e;}
  console.log('Promoted verified changed paths:',changed.length);
}
function makeHiddenTsv(rows){return 'member\tsourceRecordIndex\tpanoid\tarchiveCity\n'+rows.map(r=>`${r.name}\t${r.idx}\t${r.id}\t${r.city??'unassigned'}\n`).join('');}
async function listHidden(zipFile){
  const receipt=load('data/'+receiptRel);assert.equal(receipt.source.sha256,zipSha);const index=new Map(),seen=new Set(),found=[];
  for(const f of entries(zipFile))for(const[i,r]of f.records.entries()){assert(!index.has(r.id));index.set(r.id,{name:f.name,idx:i+1});}
  const catalog=load('data/catalog.json'),touched=new Set(receipt.archive.writtenShards);for(const c of catalog.collections){if(!receipt.byCity[c.id])continue;for(const rel of c.files.filter(f=>touched.has(f)))for await(const{row}of streamRows('data/'+safeRel(rel))){
    const s=index.get(row[0]);if(!s)continue;assert(!seen.has(row[0]));seen.add(row[0]);let sourceRow=row;if(row[9]?.extra?.sourceBatch!==batch){const observations=(row[9]?.observations??[]).filter(o=>o?.variant?.[9]?.extra?.sourceBatch===batch);assert.equal(observations.length,1);sourceRow=observations[0].variant;}const m=sourceRow[9],x=m.extra,a=x.hiddenAudit;
    assert.equal(x.sourceBatch,batch);assert.equal(x.originalRecord.id,row[0]);assert.equal(m.sourceFile,s.name);assert.equal(x.sourceRecordIndex,s.idx);
    const confirmed=a?.result==='confirmed';assert.equal(categoryFor(sourceRow)==='hidden',confirmed);if(confirmed){assert.equal(a.policy,policy);assert.equal(a.providerPresent,true);assert.equal(rawVerdict(a.fields,true),'hidden');found.push({...s,id:row[0],city:c.id});}
  }}
  for(const r of load('data/'+pendingRel).records){const s=index.get(r.panoid);assert(s&&!seen.has(r.panoid));seen.add(r.panoid);assert.equal(s.name,r.sourceFile);assert.equal(s.idx,r.sourceRecordIndex);if(r.sdata.status==='verified'&&r.sdata.verdict==='hidden'){assert.equal(r.sdata.providerPresent,true);assert.equal(rawVerdict(r.sdata.fields,true),'hidden');found.push({...s,id:r.panoid,city:null});}}
  assert.equal(seen.size,index.size);found.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.idx-b.idx);const text=makeHiddenTsv(found);assert.equal(hash(text),receipt.confirmedIndex.sha256);assert.equal(found.length,receipt.confirmedIndex.records);process.stdout.write(text);
}
const [cmd,arg]=args;
if(cmd==='prepare')await prepare(arg);else if(cmd==='stage')await stage(arg,args[2]);else if(cmd==='verify')await verify(arg);else if(cmd==='apply')await apply(arg);else if(cmd==='list-hidden')await listHidden(arg);else throw Error('Usage: prepare ZIP | stage RUN | verify RUN | apply RUN | list-hidden ZIP');
}
