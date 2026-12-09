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
import { streamRows, fileFingerprint } from './stream_rows.mjs';
import { mcToBd09 } from './crawler_bd09mc.mjs';
import { validateRows } from '../city-viewer/js/metadata.js';
import { convertCoordinate } from '../city-viewer/js/coordinates.js';
import { panoidCaptured } from '../city-viewer/js/panoid-time.js';
import { categoryFor } from '../city-viewer/js/classification.js';

const work='dist/1209-intake', geo='dist/1130-import/geo', archive='data';
const batch='baidu-crawler-20261209', zipName='12.9.zip', policy='sdata-four-field-2026-12-06';
const zipSha='72669e80a12064ddaae2e9013e6e5d377badf42311c5403115ee4398f844ff5e';
const idSha='7efecb8a9c06e3b23cd99babe24d3292ba6d3b7f1a6967dc3e64412fe4b9ef80';
const catalogSha='1f8d7df5363655d8bac98f8b28360391cd1784a11457788e88643f0356971bb3';
const baseSignature='49a94ec213c047a18557f79567a05692823d66d5da8bac3ae88c2da004cc3817';
const boundarySha='dc7fc43bc831068cd309d1e850a9c0f5e35c94451ca70df718c30e6a2ccf4cac';
const maxBytes=90*1024**2, maxRows=180000;
const hash=b=>createHash('sha256').update(b).digest('hex');
const idDigest=ids=>hash([...ids].sort().map(id=>id+'\n').join(''));
const add=(o,k,n=1)=>{o[k]=(o[k]??0)+n;};
const types=()=>({hidden:0,'time-machine':0,unknown:0});
function load(f,h){const b=fs.readFileSync(f);if(h)assert.equal(hash(b),h,f);return JSON.parse(b);}
function save(f,v){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n',{flag:'wx'});}
function runPath(r){r=path.resolve(r);assert.equal(path.dirname(r),path.resolve(work));assert.match(path.basename(r),/^run-[A-Za-z0-9]+$/);assert.equal(fs.realpathSync(r),r);return r;}
function safeRel(r){assert.match(r,/^(?:baidu\/\d{6}\/points-\d{3}\.json|imports\/(?:source-summary|intake-1209|intake-1209-pending)\.json|catalog\.json)$/);return r;}
function readDb(f){const db=new DatabaseSync(f,{readOnly:true});db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-4096');return db;}
function joinBox(a,b){return !a?b:!b?a:[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];}
const pointBox=(x,y)=>[x,y,x,y];
function baseState(){
  const cat=load('data/catalog.json',catalogSha), cache='dist/validation-cache/'+hash(fs.realpathSync(archive)).slice(0,20);
  const validation=load(cache+'/validation.json');assert.equal(validation.signature,baseSignature);
  assert.equal(hash(JSON.stringify([catalogSha,validation.files.map(f=>[f.path,f.bytes,f.sha256])])),baseSignature);
  assert.equal(cat.total,21554235);assert.equal(validation.total,cat.total);
  assert.deepEqual(load('data/imports/source-summary.json'),{schemaVersion:1,provider:'baidu',...cat.importSummary});
  return {catalog:cat,validation,cache};
}
function* entries(zipFile){
  const bytes=fs.readFileSync(zipFile);assert.equal(bytes.length,4088346);assert.equal(hash(bytes),zipSha);
  const e=bytes.lastIndexOf(Buffer.from('504b0506','hex'));assert(e>=0);assert.equal(bytes.readUInt16LE(e+10),8);
  let p=bytes.readUInt32LE(e+16);const names=new Set();
  for(let i=0;i<8;i++){
    assert.equal(bytes.readUInt32LE(p),0x02014b50);const n=bytes.readUInt16LE(p+28),size=bytes.readUInt32LE(p+20),len=bytes.readUInt32LE(p+24);
    const l=bytes.readUInt32LE(p+42),m=bytes.readUInt16LE(p+10),name=bytes.toString('utf8',p+46,p+46+n);p+=46+n+bytes.readUInt16LE(p+30)+bytes.readUInt16LE(p+32);
    assert.match(name,/^baidu-090-0012-(?:1Y|5[FGHKLNO])-crawler-results\.json$/);assert(!names.has(name));names.add(name);
    assert.equal(bytes.readUInt32LE(l),0x04034b50);assert.equal(bytes.readUInt16LE(l+8),m);assert([0,8].includes(m)&&len<12*1024**2);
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
function locate(db){
  const manifest=load(geo+'/boundary-manifest.json',boundarySha),places=new Map(),allIds=new Set();
  const points=db.prepare('SELECT id,lng,lat FROM input ORDER BY seq').all().map(t=>({id:t.id,bd09:[t.lng,t.lat],p:convertCoordinate(t.lng,t.lat,'BD-09','GCJ-02'),hits:[],edges:[]}));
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
  if(unresolved.length)for(const name of fs.readdirSync('config/osm-counties').filter(n=>/^\d{6}\.json$/.test(n))){
    const side=load('config/osm-counties/'+name),id=side.cityId,city=cityById.get(id);if(!city||!side.parentUsable||!side.parentSha256)continue;
    assert.equal(side.coordinateSystem,'WGS84');const file=id+'.parent.geojson',g=load('config/osm-counties/'+file,side.parentSha256);
    const features=g.type==='FeatureCollection'?g.features:[g];const areas=features.flatMap(f=>polygon(f.geometry??f));
    for(const t of unresolved)if(contains(areas,t.wgs)===1)t.osm.set(id,{id,name:city.name,province:city.province,method:'inside-osm-parent',boundaryFile:file,boundarySha256:side.parentSha256});
  }
  const put=db.prepare('UPDATE input SET city=?,assignment=? WHERE id=?'),byCity={},methods={};const count=points.length;let pending=0;
  db.exec('BEGIN');for(const t of points){let a;
    if(t.hits.length===1&&!t.edges.length)a=places.get(t.hits[0]);
    else if(t.osm?.size===1){const o=[...t.osm.values()][0],candidates=[...t.hits,...t.edges];if(!candidates.length||candidates.includes(o.id))a=o;}
    if(!a){a={id:null,method:'unassigned',datavInside:t.hits,datavBoundary:t.edges,osmInside:[...(t.osm?.keys()??[])]};pending++;}
    put.run(a.id,JSON.stringify(a),t.id);add(methods,a.method);if(a.id)add(byCity,a.id);
  }db.exec('COMMIT');return {count,methods,byCity,pending,datavAreas:allIds.size};
}
function prepare(zipFile){
  const {cache}=baseState();fs.mkdirSync(work,{recursive:true});const run=fs.mkdtempSync(work+'/run-');console.log('Private run:',run);
  const owners=readDb(cache+'/owners.sqlite');assert.equal(owners.prepare('SELECT value FROM metadata WHERE key=?').get('signature').value,baseSignature);const owner=owners.prepare('SELECT city FROM owners WHERE panoid=?');
  const oldPending=new Set(load('data/imports/intake-1208-pending.json').records.map(r=>r.panoid));
  const db=new DatabaseSync(run+'/input.sqlite');db.exec(`PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;PRAGMA cache_size=-4096;
    CREATE TABLE input(id TEXT PRIMARY KEY,seq INTEGER UNIQUE,name TEXT,idx INTEGER,lng REAL,lat REAL,raw TEXT,city TEXT,assignment TEXT,e TEXT,newrow TEXT) WITHOUT ROWID;`);
  const insert=db.prepare('INSERT INTO input(id,seq,name,idx,lng,lat,raw) VALUES(?,?,?,?,?,?,?)');const members=[],ids=[];let seq=0,earliest=null,latest=null;
  for(const f of entries(zipFile)){db.exec('BEGIN');for(const [i,r]of f.records.entries()){
    assert.match(r.id,/^\d{25}[A-Za-z0-9]{2}$/);assert.equal(r.id,r.sid);assert.equal(r.id,r.panoId);assert.equal(r.source,'baidu');assert.equal(r.isHidden,true);assert.equal(r.sourceType,'hidden');
    assert.equal(r.capture,r.id.slice(10,25));const d=panoidCaptured(r.id);assert(d);if(earliest===null||d<earliest)earliest=d;if(latest===null||d>latest)latest=d;
    assert.deepEqual(mcToBd09(r.x,r.y),[r.lng,r.lat],r.id);assert(!owner.get(r.id),'Snapshot has an existing key; this no-collision intake must not overwrite it: '+r.id);assert(!oldPending.has(r.id));
    insert.run(r.id,++seq,f.name,i+1,r.lng,r.lat,JSON.stringify(r));ids.push(r.id);
  }db.exec('COMMIT');members.push({name:f.name,bytes:f.bytes,sha256:f.sha256,inputRecords:f.records.length});}
  owners.close();assert.equal(seq,59589);assert.equal(idDigest(ids),idSha);const mapping=locate(db);db.close();
  save(run+'/prepared.json',{zip:{name:zipName,sha256:zipSha,bytes:4088346},catalogSha,baseSignature,members,inputRecords:seq,sourceIdsSha256:idSha,insideZipDuplicates:0,exactArchivePrimaryHits:0,sourceCoordinateExactMatches:seq,sourceCaptureExactMatches:seq,encodedRangeWithoutTimezone:[earliest,latest],boundaryManifestSha256:boundarySha,mapping});
  console.log(JSON.stringify({run,records:seq,primaryHits:0,cities:Object.keys(mapping.byCity).length,methods:mapping.methods,earliest,latest}));
}
function rawFile(d){
  assert.match(d.responseSha256,/^[a-f0-9]{64}$/);const rel=d.rawShard?.replaceAll('\\','/'),sha=d.responseSha256;
  assert([`dist/1209-evidence/raw/${sha.slice(0,2)}/${sha}.json`,`dist/1206-hidden/audit/raw/${sha.slice(0,2)}/${sha}.json`].includes(rel));
  const file=path.resolve(rel);assert.equal(fs.realpathSync(file),file);return file;
}
function rawVerdict(c,hasProvider){
  if(hasProvider&&c.Roads===0&&c.Links===0&&c.HasTopo===0&&c.TimeLine===1)return 'hidden';
  if(hasProvider&&c.Roads>0&&c.Links>0&&c.HasTopo===1&&c.TimeLine>1)return 'time-machine';
  return 'unknown';
}
async function bindEvidence(db){
  const root='dist/1209-evidence',file=root+'/decisions.jsonl',manifest=load(root+'/manifest.json','0cc2b4a0b16d259255083c19b3197fbb37f8abd7b0a090d57e5c0dd57cf81edf');assert.equal(manifest.archiveSha256,zipSha);assert.equal(manifest.targetIdsSha256,idSha);assert.equal(manifest.decisionsSha256,'b9eee382a8d757eca03a42bfa4a8c2717e9d7e6d0afcf06d5e96dcde337a492d');const info=await fileFingerprint(file);assert.equal(manifest.decisionsSha256,info.sha256,'Decision file hash');
  const store=db.prepare('UPDATE input SET e=? WHERE id=? AND e IS NULL');db.exec('BEGIN');let count=0;
  for await(const line of createInterface({input:fs.createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity})){assert(line&&Buffer.byteLength(line)<32768);const d=JSON.parse(line);
    assert.match(d.panoid,/^\d{25}[A-Za-z0-9]{2}$/);assert(['verified','pending'].includes(d.status));
    if(d.status==='pending'){assert.equal(d.verdict,null);assert(typeof d.reason==='string'&&d.reason.length>0);}
    else{assert(['hidden','time-machine','unknown'].includes(d.verdict));assert(Number.isFinite(Date.parse(d.fetchedAt)));assert.equal(typeof d.providerPresent,'boolean');}
    if(d.rawShard!=null)rawFile(d);else assert.equal(d.status,'pending');
    assert.equal(store.run(JSON.stringify(d),d.panoid).changes,1,d.panoid);count++;
  }
  assert.equal(count,59589);assert.equal(db.prepare('SELECT COUNT(*) n FROM input WHERE e IS NULL').get().n,0);db.exec('COMMIT');
  let last=null,doc,content,rawFiles=0,verified=0,missing=0;
  for(const {e}of db.prepare("SELECT e FROM input ORDER BY json_extract(e,'$.responseSha256'),id").iterate()){
    const d=JSON.parse(e);if(d.rawShard&&d.responseSha256!==last){last=d.responseSha256;const b=fs.readFileSync(rawFile(d));assert.equal(hash(b),last);try{doc=JSON.parse(b);}catch{doc=null;}content=new Map();for(const item of (Array.isArray(doc?.content)?doc.content:[])){if(content.has(item.ID))content.set(item.ID,null);else content.set(item.ID,item);}rawFiles++;}
    const same=d.rawShard?content?.get(d.panoid):null;
    const complete=Boolean(d.rawShard&&(doc?.result?.error===0||doc?.result?.error==='0')&&same&&Object.hasOwn(same,'Provider')&&Array.isArray(same.Roads)&&Array.isArray(same.Links)&&Array.isArray(same.TimeLine)&&typeof same.HasTopo==='number'&&Number.isFinite(same.HasTopo));
    if(d.status==='pending'){missing++;assert(!complete,'Complete successful target mislabeled pending: '+d.panoid);continue;}verified++;assert(complete,d.panoid);const item=same;
    const c={Roads:item.Roads.length,Links:item.Links.length,HasTopo:item.HasTopo,TimeLine:item.TimeLine.length};
    assert.deepEqual(d.counts,c,d.panoid);assert.equal(d.providerPresent,Object.hasOwn(item,'Provider'));assert.deepEqual(d.provider,item.Provider??null);assert.equal(d.verdict,rawVerdict(c,d.providerPresent),d.panoid);
  }
  return {decisionsSha256:info.sha256,uniqueSourceIds:count,rawResponseFiles:rawFiles,verified,pending:missing};
}
function canonical(t,s,d){
  const raw=JSON.parse(t.raw),a=JSON.parse(t.assignment),verified=d.status==='verified',category=verified?d.verdict:'unknown';
  const assignment={id:a.id,adcode:a.id,name:a.name,province:a.province,method:a.method,distance:0,distanceUnit:'m',source:`${a.boundaryFile}#${a.boundarySha256}; ${a.method==='inside-osm-parent'?'BD09->WGS84; OSM':'BD09->GCJ02; DataV'}`};
  const extra={originalRecord:raw,sourceBatch:batch,crawlerSource:s.name,sourceZipSha256:zipSha,sourceRecordIndex:t.idx,inputCoordinateSystem:'BD-09',vehicleId:'090-'+s.name.slice(15,17)};
  assert(/^090-(?:1Y|5[FGHKLNO])$/.test(extra.vehicleId));
  if(verified){extra.hiddenAudit={policy,result:category==='hidden'?'confirmed':category==='time-machine'?'time-machine':'not-confirmed',auditedAt:d.fetchedAt,fields:d.counts,providerPresent:d.providerPresent,providerCode:d.provider};extra.sdataResponseSha256=d.responseSha256;}
  else{extra.classificationPending={policy,reason:d.reason,...(d.fetchedAt?{attemptedAt:d.fetchedAt}:{}),...(d.responseSha256?{responseSha256:d.responseSha256}:{})};}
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
async function stage(r){
  const run=runPath(r),p=load(run+'/prepared.json');assert.equal(p.sourceIdsSha256,idSha);assert(!fs.existsSync(run+'/stage'));assert(!fs.existsSync(run+'/plan.json'));
  const {catalog,validation}=baseState(),baseCount=catalog.total,descs=new Map(validation.files.map(f=>[f.path,f])),byId=new Map(catalog.collections.map(c=>[c.id,c]));
  const db=new DatabaseSync(run+'/input.sqlite');db.exec('PRAGMA cache_size=-8192');const audit=await bindEvidence(db);console.log('Evidence reverified',audit);
  const src=new Map(p.members.map(s=>[s.name,{...s,sourceHidden:s.inputRecords,sourceDiagnostics:newDiagnostics(),archived:0,pendingOwner:0,verdicts:counts(),archivedVerdicts:counts(),confirmed:[],archivedConfirmed:[]}]));
  const byCity={},pending=[],totals=counts(),archived=counts(),pendingClass=counts(),files=[],pendingReasons={};const rowUpdate=db.prepare('UPDATE input SET newrow=? WHERE id=?');
  db.exec('BEGIN');for(const t of db.prepare('SELECT * FROM input ORDER BY seq').iterate()){
    const d=JSON.parse(t.e),s=src.get(t.name),key=keyFor(d);inspectSource(s.sourceDiagnostics,JSON.parse(t.raw));if(d.status==='pending')add(pendingReasons,d.reason);add(s.verdicts,key);add(totals,key);if(key==='hidden')s.confirmed.push(t.id);
    if(!t.city){s.pendingOwner++;add(pendingClass,key);pending.push({panoid:t.id,city:null,sourceFile:s.name,sourceSha256:s.sha256,sourceRecordIndex:t.idx,assignment:JSON.parse(t.assignment),originalRecord:JSON.parse(t.raw),sdata:{status:d.status,verdict:d.verdict,reason:d.reason??null,fields:d.counts,providerPresent:d.providerPresent,providerCode:d.provider,responseSha256:d.responseSha256,fetchedAt:d.fetchedAt??null}});continue;}
    assert(byId.has(t.city));const c=byCity[t.city]??={name:byId.get(t.city).name,added:0,merged:0,verdicts:counts(),typeCounts:types(),sources:new Set(),confirmed:[]};c.sources.add(s.name);c.added++;add(c.verdicts,key);add(c.typeCounts,d.verdict??'unknown');add(archived,key);add(s.archivedVerdicts,key);s.archived++;
    if(key==='hidden'){s.archivedConfirmed.push(t.id);c.confirmed.push(t.id);}rowUpdate.run(JSON.stringify(canonical(t,s,d)),t.id);
  }db.exec('COMMIT');assert.equal(pending.length,p.mapping.pending);
  // Keep full old parts byte-for-byte. Only stream the partially filled last part, and only in a touched city.
  const rowsFor=db.prepare('SELECT newrow,lng,lat FROM input WHERE city=? ORDER BY seq');db.exec('CREATE INDEX IF NOT EXISTS city_seq ON input(city,seq)');
  for(const [id,ct]of Object.entries(byCity)){
    const c=byId.get(id),originalFiles=c.files.slice(),oldCount=c.count;let cap=c.shardMaxRows??maxRows;
    if(!c.shardMaxRows&&c.files.length===1&&c.count>=20000){cap=c.count;c.shardMaxRows=cap;}
    const last=descs.get(c.files.at(-1));assert(last&&last.count<=cap);let index=last.count===cap?originalFiles.length:originalFiles.length-1;
    let w,rel;function open(){rel=`baidu/${id}/points-${String(index+1).padStart(3,'0')}.json`;w=new ShardWriter(`${run}/stage/${rel}`);}
    function seal(){if(!w)return;const q=w.finish(),before=descs.get(rel)?.sha256??null;if(before===null){assert(!fs.existsSync('data/'+rel));c.files.push(rel);}files.push({rel,before,after:q.sha256,bytes:q.bytes,count:q.count,bounds:q.bounds});index++;w=null;}
    if(last.count<cap){open();assert.equal(rel,last.path);const hash=createHash('sha256');let oldN=0;for await(const {row,raw}of streamRows('data/'+rel,{onChunk:b=>hash.update(b)})){w.row(raw,row[1],row[2]);oldN++;}assert.equal(hash.digest('hex'),last.sha256);assert.equal(oldN,last.count);}
    for(const t of rowsFor.iterate(id)){if(!w)open();w.row(t.newrow,t.lng,t.lat);c.bounds=joinBox(c.bounds,pointBox(t.lng,t.lat));if(w.count===cap)seal();}seal();
    c.count+=ct.added;assert.equal(c.files.length,Math.ceil(c.count/cap));c.sources=[...new Set([...(c.sources??[]),...ct.sources])];delete ct.sources;ct.before=oldCount;ct.after=c.count;ct.addedHiddenIdsSha256=idDigest(ct.confirmed);delete ct.confirmed;
  }
  const publishedTotal=p.inputRecords-pending.length;catalog.total+=publishedTotal;catalog.updatedAt=new Date().toISOString();assert.equal(catalog.total,catalog.collections.reduce((n,c)=>n+c.count,0));
  const sum=catalog.importSummary;for(const s of src.values())sum.files.push({name:s.name,bytes:s.bytes,sha256:s.sha256,sourceBatch:batch,inputCoordinateSystem:'BD-09',sourceZip:zipName,sourceZipSha256:zipSha,inputRecords:s.inputRecords,rawRecords:s.archived,uniquePanoids:s.archived,exactDuplicates:0,differingDuplicates:0,invalidRecords:0,existingIds:0,pendingRecords:s.pendingOwner});
  sum.sourceFiles+=src.size;sum.uniquePanoids+=publishedTotal;sum.rawRecords+=publishedTotal;assert.equal(catalog.total,sum.uniquePanoids);assert.equal(sum.rawRecords,sum.uniquePanoids+sum.exactDuplicates+sum.differingDuplicates+sum.invalidRecords);assert.equal(sum.files.length,sum.sourceFiles);
  const all=[],inside=[];for(const s of src.values()){all.push(...s.confirmed);inside.push(...s.archivedConfirmed);s.confirmedIdsSha256=idDigest(s.confirmed);s.archivedConfirmedIdsSha256=idDigest(s.archivedConfirmed);delete s.confirmed;delete s.archivedConfirmed;}
  fs.writeFileSync(run+'/confirmed-ids.txt',all.sort().map(id=>id+'\n').join(''),{flag:'wx'});fs.writeFileSync(run+'/added-hidden-ids.txt',inside.sort().map(id=>id+'\n').join(''),{flag:'wx'});
  const hiddenRows=db.prepare("SELECT name,idx,id,city FROM input WHERE json_extract(e,'$.status')='verified' AND json_extract(e,'$.verdict')='hidden' ORDER BY name,idx").all();
  const hiddenTsv=makeHiddenTsv(hiddenRows);fs.writeFileSync(run+'/confirmed-hidden-by-member.tsv',hiddenTsv,{flag:'wx'});
  const receipt={schemaVersion:1,batch,source:p.zip,confirmedIndex:{encoding:'UTF-8 TSV: member, 1-based sourceRecordIndex, panoid, archive city or unassigned; ordered by member then index; LF, with header',records:hiddenRows.length,sha256:hash(hiddenTsv)},members:[...src.values()],original:p.inputRecords,archived:publishedTotal,added:publishedTotal,merged:0,duplicateInInput:0,pendingCity:pending.length,
    inputIdsSha256:idSha,evidence:{...audit,policy,providerRule:'Provider field present; value unrestricted',pendingReasons,inputVerdicts:totals,archivedVerdicts:archived,outsideArchiveVerdicts:pendingClass},confirmedInputIdsSha256:idDigest(all),addedHiddenIdsSha256:idDigest(inside),hiddenRemoved:0,
    geographicalEvidence:{datavManifestSha256:boundarySha,methods:p.mapping.methods,strictInteriorOnly:true,prefixGuess:false},archive:{before:baseCount,after:catalog.total,collections:catalog.collections.length,shards:catalog.collections.reduce((n,c)=>n+c.files.length,0),writtenShards:files.map(f=>f.rel)},byCity};
  const metadata={'imports/intake-1209.json':receipt,'imports/intake-1209-pending.json':{schemaVersion:1,sourceZip:zipName,sourceZipSha256:zipSha,reason:'No unique strict city polygon or exact archive key. Not included in any collection.',datavBoundaryManifestSha256:boundarySha,records:pending},'imports/source-summary.json':{schemaVersion:1,provider:'baidu',...sum},'catalog.json':catalog};
  for(const[rel,v]of Object.entries(metadata)){const dst=`${run}/stage/${rel}`;save(dst,v);const q=await fileFingerprint(dst);files.push({rel,before:fs.existsSync('data/'+rel)?(await fileFingerprint('data/'+rel)).sha256:null,after:q.sha256,bytes:q.bytes});}
  save(run+'/plan.json',{schemaVersion:1,baseCatalogSha256:catalogSha,baseSignature,files});db.close();console.log(JSON.stringify({run,added:publishedTotal,merged:0,ownerPending:pending.length,types:archived,shards:files.length-4,archive:receipt.archive}));
}
async function verify(r){
  const run=runPath(r),applied=fs.existsSync(run+'/applied.json'),root=applied?'data':run+'/stage';
  const prepared=load(run+'/prepared.json'),plan=load(run+'/plan.json');assert.equal(plan.baseCatalogSha256,catalogSha);
  const receipt=load(root+'/imports/intake-1209.json'),catalog=load(root+'/catalog.json'),summary=load(root+'/imports/source-summary.json');
  assert.deepEqual(summary,{schemaVersion:1,provider:'baidu',...catalog.importSummary});assert.equal(catalog.total,21613822);assert.equal(catalog.collections.length,396);
  const cities=new Map(catalog.collections.map(c=>[c.id,c])),src=new Map(summary.files.slice(-8).map(s=>[s.name,s]));assert.equal(src.size,8);
  const db=readDb(run+'/input.sqlite'),query=db.prepare('SELECT * FROM input WHERE id=?'),ids=new Set(db.prepare('SELECT id FROM input').all().map(v=>v.id)),seen=new Set(),hidden=[],allConfirmed=[],memberStats=new Map(),cityStats=new Map();
  for(const s of prepared.members){const a=src.get(s.name);assert.equal(a.bytes,s.bytes);assert.equal(a.sha256,s.sha256);assert.equal(a.inputRecords,s.inputRecords);assert.equal(a.inputRecords,a.rawRecords+a.pendingRecords);memberStats.set(s.name,{all:counts(),in:counts(),ids:[],inIds:[]});}
  const pending=load(root+'/imports/intake-1209-pending.json');let largest=0,oldShardRowsCompared=0;
  for(const f of plan.files){safeRel(f.rel);const file=root+'/'+f.rel;if(!f.rel.startsWith('baidu/')){assert.equal((await fileFingerprint(file)).sha256,f.after);continue;}
    const cid=f.rel.split('/')[1],city=cities.get(cid);assert(city.files.includes(f.rel));const h=createHash('sha256');let bytes=0,lines=0,n=0,box=null;
    // Old non-target rows are compared verbatim, in order, with the exact source part (or its hardlink backup).
    const old=f.before!==null?streamRows((applied?run+'/backup':'data')+'/'+f.rel)[Symbol.asyncIterator]():null;
    for await(const {row,raw}of streamRows(file,{onChunk:b=>{h.update(b);bytes+=b.length;for(let i=b.indexOf(10);i>=0;i=b.indexOf(10,i+1))lines++;}})){
      n++;box=joinBox(box,pointBox(row[1],row[2]));if(!ids.has(row[0])){assert(old);const previous=await old.next();assert(!previous.done);assert.equal(raw,previous.value.raw);oldShardRowsCompared++;continue;}
      const t=query.get(row[0]),d=JSON.parse(t.e),original=JSON.parse(t.raw),s=src.get(t.name),m=row[9],x=m.extra,a=JSON.parse(t.assignment);assert(!seen.has(row[0]));seen.add(row[0]);assert.equal(t.city,cid);assert.equal(a.id,cid);
      assert.deepEqual(row.slice(0,9),[original.id,original.lng,original.lat,original.roadName,original.imageDate??'',original.heading??null,false,true,'baidu']);assert.deepEqual([row[1],row[2]],mcToBd09(m.x,m.y));
      assert.deepEqual(x.originalRecord,original);assert.equal(original.isHidden,true);assert.equal(x.sourceBatch,batch);assert.equal(x.sourceZipSha256,zipSha);assert.equal(x.sourceRecordIndex,t.idx);assert.equal(x.vehicleId,'090-'+t.name.slice(15,17));assert.equal(m.sourceId,`${s.name}@${s.sha256}`);assert.equal(m.sourceFile,s.name);
      assert.equal(m.cityAssignment.adcode,cid);assert.equal(m.cityAssignment.method,a.method);assert(m.cityAssignment.source.includes(a.boundarySha256));assert.deepEqual(m.timeLine,original.timeLine);assert.equal(m.movementCount,original.movementCount);assert.equal(m.gapId,original.gapId);
      assert.equal(categoryFor(row),d.verdict??'unknown');assert.equal(m.sourceType,d.verdict??'unknown');assert.equal(m.isHidden,d.verdict==='hidden');validateRows([row]);
      if(d.status==='verified'){assert.equal(x.hiddenAudit.policy,policy);assert.equal(x.hiddenAudit.result,d.verdict==='hidden'?'confirmed':d.verdict==='time-machine'?'time-machine':'not-confirmed');assert.deepEqual(x.hiddenAudit.fields,d.counts);assert.deepEqual(x.hiddenAudit.providerCode,d.provider);assert.equal(x.hiddenAudit.providerPresent,d.providerPresent);assert.equal(x.hiddenAudit.auditedAt,d.fetchedAt);assert.equal(x.sdataResponseSha256,d.responseSha256);assert.deepEqual(m.verification.sdataFourField,{...d.counts,policy});assert(!x.classificationPending);}
      else{assert(!x.hiddenAudit&&!m.verification.sdataFourField);assert.equal(x.classificationPending.reason,d.reason);}
      const member=memberStats.get(t.name),cs=cityStats.get(cid)??{types:counts(),ids:[]};cityStats.set(cid,cs);add(member.all,keyFor(d));add(member.in,keyFor(d));add(cs.types,keyFor(d));
      if(d.verdict==='hidden'){hidden.push(t.id);allConfirmed.push(t.id);member.ids.push(t.id);member.inIds.push(t.id);cs.ids.push(t.id);}
    }
    if(old)assert((await old.next()).done);assert.equal(h.digest('hex'),f.after);assert.equal(n,f.count);assert.equal(lines,n+2);assert.equal(bytes,f.bytes);assert.deepEqual(box,f.bounds);assert(bytes<maxBytes);assert(n<=(city.shardMaxRows??maxRows));largest=Math.max(largest,bytes);
  }
  for(const r of pending.records){const t=query.get(r.panoid),d=JSON.parse(t.e);assert.equal(t.city,null);assert.equal(r.city,null);assert(!seen.has(t.id));seen.add(t.id);assert.deepEqual(r.originalRecord,JSON.parse(t.raw));assert.equal(r.sourceRecordIndex,t.idx);assert.equal(r.sourceSha256,src.get(t.name).sha256);assert.deepEqual(r.assignment,JSON.parse(t.assignment));assert.equal(r.sdata.status,d.status);assert.equal(r.sdata.verdict,d.verdict);assert.equal(r.sdata.responseSha256,d.responseSha256);add(memberStats.get(t.name).all,keyFor(d));if(d.verdict==='hidden'){allConfirmed.push(t.id);memberStats.get(t.name).ids.push(t.id);}}
  assert.equal(seen.size,prepared.inputRecords);assert.equal(idDigest(seen),idSha);assert.equal(pending.records.length,receipt.pendingCity);assert.equal(idDigest(allConfirmed),receipt.confirmedInputIdsSha256);assert.equal(idDigest(hidden),receipt.addedHiddenIdsSha256);
  assert.equal((await fileFingerprint(run+'/added-hidden-ids.txt')).sha256,receipt.addedHiddenIdsSha256);
  for(const s of receipt.members){const a=memberStats.get(s.name);assert.deepEqual(s.verdicts,a.all);assert.deepEqual(s.archivedVerdicts,a.in);assert.equal(idDigest(a.ids),s.confirmedIdsSha256);assert.equal(idDigest(a.inIds),s.archivedConfirmedIdsSha256);}
  for(const[id,ct]of Object.entries(receipt.byCity)){assert.deepEqual(cityStats.get(id).types,ct.verdicts);assert.equal(ct.addedHiddenIdsSha256,idDigest(cityStats.get(id).ids));assert.equal(ct.after,cities.get(id).count);assert.equal(ct.added,ct.after-ct.before);assert.equal(ct.merged,0);}
  db.close();const result={verified:true,applied,ids:seen.size,added:receipt.added,merged:receipt.merged,pendingCity:pending.records.length,archivedVerdicts:receipt.evidence.archivedVerdicts,oldShardRowsCompared,outputShards:plan.files.length-4,largestShardBytes:largest,sourceZipSha256:zipSha,planSha256:(await fileFingerprint(run+'/plan.json')).sha256,fullCatalogValidation:false};
  const dest=run+'/verified-'+(applied?'data':'stage')+'.json';if(fs.existsSync(dest))assert.deepEqual(load(dest),result);else save(dest,result);console.log(JSON.stringify(result));
}
async function apply(r){
  const run=runPath(r),plan=load(run+'/plan.json'),verified=load(run+'/verified-stage.json');assert(verified.verified&&!verified.applied);assert.equal((await fileFingerprint(run+'/plan.json')).sha256,verified.planSha256);assert(!fs.existsSync(run+'/applied.json'));
  const list=[];for(const f of plan.files){const rel=safeRel(f.rel),d='data/'+rel,s=run+'/stage/'+rel,b=run+'/backup/'+rel;assert.equal(fs.realpathSync(path.dirname(d)),path.resolve(path.dirname(d)));assert.equal((await fileFingerprint(s)).sha256,f.after,rel);assert.equal(fs.existsSync(d)?(await fileFingerprint(d)).sha256:null,f.before,rel);list.push({d,s,b,f});}
  const changed=[];try{for(const a of list){if(a.f.before!==null){fs.mkdirSync(path.dirname(a.b),{recursive:true});fs.linkSync(a.d,a.b);}fs.renameSync(a.s,a.d);changed.push(a);}save(run+'/applied.json',{files:changed.length,at:new Date().toISOString()});}
  catch(e){for(const a of changed.reverse()){fs.renameSync(a.d,a.s);if(a.f.before!==null)fs.renameSync(a.b,a.d);}throw e;}
  console.log('Promoted verified changed paths:',changed.length);
}
function makeHiddenTsv(rows){return 'member\tsourceRecordIndex\tpanoid\tarchiveCity\n'+rows.map(r=>`${r.name}\t${r.idx}\t${r.id}\t${r.city??'unassigned'}\n`).join('');}
async function listHidden(zipFile){
  const receipt=load('data/imports/intake-1209.json');assert.equal(receipt.source.sha256,zipSha);const index=new Map(),seen=new Set(),found=[];
  for(const f of entries(zipFile))for(const[i,r]of f.records.entries()){assert(!index.has(r.id));index.set(r.id,{name:f.name,idx:i+1});}
  const catalog=load('data/catalog.json'),touched=new Set(receipt.archive.writtenShards);for(const c of catalog.collections){if(!receipt.byCity[c.id])continue;for(const rel of c.files.filter(f=>touched.has(f)))for await(const{row}of streamRows('data/'+safeRel(rel))){
    const s=index.get(row[0]);if(!s)continue;assert(!seen.has(row[0]));seen.add(row[0]);const m=row[9],x=m.extra,a=x.hiddenAudit;
    assert.equal(x.sourceBatch,batch);assert.equal(x.originalRecord.id,row[0]);assert.equal(m.sourceFile,s.name);assert.equal(x.sourceRecordIndex,s.idx);
    const confirmed=a?.result==='confirmed';assert.equal(categoryFor(row)==='hidden',confirmed);if(confirmed){assert.equal(a.policy,policy);assert.equal(a.providerPresent,true);assert.equal(rawVerdict(a.fields,true),'hidden');found.push({...s,id:row[0],city:c.id});}
  }}
  for(const r of load('data/imports/intake-1209-pending.json').records){const s=index.get(r.panoid);assert(s&&!seen.has(r.panoid));seen.add(r.panoid);assert.equal(s.name,r.sourceFile);assert.equal(s.idx,r.sourceRecordIndex);if(r.sdata.status==='verified'&&r.sdata.verdict==='hidden'){assert.equal(r.sdata.providerPresent,true);assert.equal(rawVerdict(r.sdata.fields,true),'hidden');found.push({...s,id:r.panoid,city:null});}}
  assert.equal(seen.size,index.size);found.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:a.idx-b.idx);const text=makeHiddenTsv(found);assert.equal(hash(text),receipt.confirmedIndex.sha256);assert.equal(found.length,receipt.confirmedIndex.records);process.stdout.write(text);
}
const [cmd,arg]=process.argv.slice(2);
if(cmd==='prepare')prepare(arg);else if(cmd==='stage')await stage(arg);else if(cmd==='verify')await verify(arg);else if(cmd==='apply')await apply(arg);else if(cmd==='list-hidden')await listHidden(arg);else throw Error('Usage: prepare ZIP | stage RUN | verify RUN | apply RUN | list-hidden ZIP');
