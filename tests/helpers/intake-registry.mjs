// Separate later source memberships from the historical population. A batch label alone
// never exempts a row: its registered member, original payload, evidence and city receipt
// must all agree. The private import databases are not needed to run these regressions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { categoryFor } from '../../city-viewer/js/classification.js';
import { mcToBd09 } from '../../tools/crawler_bd09mc.mjs';

const ZIP8='baidu-crawler-20261208', TXT8='baidu-sdata-list-20261208', ZIP9='baidu-crawler-20261209';
const policy='sdata-four-field-2026-12-06', shaPattern=/^[a-f0-9]{64}$/;
const counts=()=>({hidden:0,'time-machine':0,unknown:0});
const json=async name=>JSON.parse(await readFile(new URL('../../data/imports/'+name+'.json',import.meta.url),'utf8'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const idHash=ids=>hash([...ids].sort().map(id=>id+'\n').join(''));
// Independently computed from the importer’s original ZIP rows + reviewed city assignments,
// NOT from the tested archive: digest (panoid NUL member NUL ordinal NUL canonical raw LF), sorted by panoid.
const originalSets={
  ['371600:'+ZIP8+':added']:'7e8678842454f4e68737c265a97cb5240125c542ef7ad9a03e4eb36e4c1dc82b',
  ['371600:'+ZIP8+':merged']:'0d94d9bbac9bacd87c991a4337ed908497f40e9c19c3443ad9a28d30632a986b',
  ['440400:'+ZIP8+':added']:'90bc5313dd13e4165c2f5bc66741a241836f74533fc344704806ba5f44d0d57f',
  ['371600:'+ZIP9+':added']:'9f5a6f347d8a35a2d47277d667e2e2d57dc4996645287cb40dcf09007d29de71',
  ['540100:'+ZIP9+':added']:'927d837300026e432e317195e7db336db4a9893a571e229225630fd620acb7ab',
};

export async function recentIntakes(city) {
  const [registry,r8,memberships]=await Promise.all(['source-summary','intake-1208','existing-ids'].map(json));
  const sources=new Map(), seen=new Map(), perBatch=new Map();
  for(const f of registry.files.filter(f=>[ZIP8,TXT8,ZIP9].includes(f.sourceBatch))){
    assert.match(f.sha256,shaPattern);const key=f.name+'@'+f.sha256;
    assert(!sources.has(key),'duplicate registered source: '+key);sources.set(key,f);
  }
  const has9=[...sources.values()].some(f=>f.sourceBatch===ZIP9);
  // A 1.17-only archive legitimately has neither. Once either is installed, require both.
  const r9=await json('intake-1209').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  assert.equal(Boolean(r9),has9,'12.9 city receipt and registered source members must appear together');
  const s8=r8.byCity[city.id],s9=r9?.byCity[city.id];
  assert.equal(r8.policy,policy);if(r9)assert.equal(r9.batch,ZIP9);
  const get=(batch,kind)=>{const key=batch+':'+kind;if(!perBatch.has(key))perBatch.set(key,new Map());return perBatch.get(key);};
  let added=0;
  function record(row,obs){
    const m=obs?(Array.isArray(obs.variant)?obs.variant[9]:null):row[9],x=m?.extra;
    const sourceId=obs?.sourceId??m?.sourceId, f=sources.get(sourceId);
    if(!f){assert(![ZIP8,TXT8,ZIP9].includes(x?.sourceBatch),'unregistered intake source: '+sourceId);return false;}
    const batch=f.sourceBatch,id=row[0],kind=obs?'merged':'added',rows=get(batch,kind);
    assert(!seen.has(id),'repeated recent intake membership: '+id);seen.set(id,batch);
    assert.equal(obs?.sourceFile??m?.sourceFile,f.name);
    if(obs&&batch===TXT8){
      assert.equal(obs.variant?.panoid,id);assert.equal(obs.variant.extra.originalRecord,id);assert.equal(obs.rawSha256,hash(id));
      assert(Number.isSafeInteger(obs.sourceLine)&&obs.sourceLine>=1&&obs.sourceLine<=f.inputRecords);assert.match(obs.sdataResponseSha256,shaPattern);
      rows.set(id,{type:categoryFor(row),source:f.name,raw:id});return true;
    }
    const variant=obs?.variant??row;
    assert.equal(variant[0],id);assert.equal(m.sourceId,sourceId);assert.equal(x.sourceBatch,batch);assert.equal(m.cityAssignment.id,city.id);
    assert.equal(m.originalMetadataOnly,true);assert.equal(variant[8],'baidu');const raw=x.originalRecord;
    if(batch===TXT8){
      assert.equal(raw,id);assert.equal(x.sourceSha256,r8.txt.sha256);assert.equal(f.sha256,r8.txt.sha256);
      assert(Number.isSafeInteger(x.sourceLine)&&x.sourceLine>=1&&x.sourceLine<=f.inputRecords);
      assert.deepEqual([m.x,m.y],[Number(x.sdataCoordinates.X)/100,Number(x.sdataCoordinates.Y)/100]);assert.deepEqual(variant.slice(1,3),mcToBd09(m.x,m.y));
    }else{
      assert.equal(x.sourceZipSha256,(batch===ZIP8?r8.zip:r9.source).sha256);assert.equal(f.sourceZipSha256,x.sourceZipSha256);
      assert(Number.isSafeInteger(x.sourceRecordIndex)&&x.sourceRecordIndex>=1&&x.sourceRecordIndex<=f.inputRecords);
      assert.equal(raw.id,id);assert.equal(raw.panoId,id);assert.equal(raw.sid,id);assert.equal(raw.source,'baidu');assert.equal(raw.isHidden,true);assert.equal(raw.sourceType,'hidden');
      assert.deepEqual(variant.slice(0,9),[id,raw.lng,raw.lat,raw.roadName??'',raw.imageDate??'',raw.heading??null,false,true,'baidu']);
      for(const k of ['x','y','gapId','timeLine','movementCount','roadName'])assert.deepEqual(m[k],raw[k],id+' '+k);
      if(obs)assert.equal(obs.rawSha256,hash(JSON.stringify(stable(raw))),id+' preserved observation');
    }
    const evidence=m.verification?.sdataFourField;
    let type='unknown';
    if(x.classificationPending){
      assert.equal(batch,ZIP9);assert.equal(x.classificationPending.policy,policy);assert(x.classificationPending.reason);assert(!x.hiddenAudit&&!evidence);
    }else{
      assert.match(x.sdataResponseSha256,shaPattern);assert.equal(evidence?.policy,policy);const {Roads,Links,HasTopo,TimeLine}=evidence;
      if(batch!==ZIP9||x.hiddenAudit?.providerPresent===true){
        if(Roads===0&&Links===0&&HasTopo===0&&TimeLine===1)type='hidden';
        if(Roads>0&&Links>0&&HasTopo===1&&TimeLine>1)type='time-machine';
      }
      if(!obs){assert.equal(x.hiddenAudit?.policy,policy);assert.deepEqual(x.hiddenAudit.fields,{Roads,Links,HasTopo,TimeLine});assert.equal(x.hiddenAudit.result,{'hidden':'confirmed','time-machine':'time-machine',unknown:'not-confirmed'}[type]);}
    }
    assert.equal(categoryFor(variant),type);assert.equal(m.sourceType,type);assert.equal(m.isHidden,type==='hidden');
    if(obs)assert.equal(categoryFor(row),type,'existing primary must reflect its own four-field verdict');else added++;
    rows.set(id,{type,source:f.name,index:x.sourceRecordIndex??x.sourceLine,raw});return true;
  }
  return {
    observe(row){
      const recent=new Set();for(const obs of row[9]?.observations??[])if(record(row,obs))recent.add(obs);
      return {added:record(row,null),historicObservations:(row[9]?.observations??[]).filter(o=>!recent.has(o))};
    },
    finish(){
      const z=get(ZIP8,'added'),t=get(TXT8,'added'),n=get(ZIP9,'added');
      assert.deepEqual([z.size,get(ZIP8,'merged').size,t.size,get(TXT8,'merged').size,n.size,get(ZIP9,'merged').size],
        [s8?.zipAdded??0,s8?.zipMerged??0,s8?.txtAdded??0,s8?.txtMerged??0,s9?.added??0,s9?.merged??0],city.id+' intake membership');
      for(const batch of [ZIP8,TXT8,...(r9?[ZIP9]:[])])for(const kind of ['added','merged']){
        const map=get(batch,kind),expected=originalSets[city.id+':'+batch+':'+kind];
        if(expected||map.size){
          const h=createHash('sha256');for(const id of [...map.keys()].sort()){const r=map.get(id);h.update([id,r.source,r.index,JSON.stringify(stable(r.raw))].join('\0')+'\n');}
          assert.equal(h.digest('hex'),expected,city.id+' '+batch+' '+kind+' exact original set');
        }
      }
      const types=maps=>{const sum=counts();for(const map of maps)for(const {type} of map.values())sum[type]++;return sum;};
      assert.deepEqual(types([z,t]),s8?.addedTypes??counts());assert.deepEqual(types([n]),s9?.typeCounts??counts());
      for(const spec of memberships.entries){
        const selected=[...get(spec.name===r8.txt.name?TXT8:ZIP8,'merged')].filter(([,r])=>r.source===spec.name).map(([id])=>id);
        assert.equal(selected.length,spec.byCity[city.id]??0);if(selected.length===spec.existingIds)assert.equal(idHash(selected),spec.sortedPanoidLfSha256);
      }
      if(s9){assert.equal(idHash([...n].filter(([,r])=>r.type==='hidden').map(([id])=>id)),s9.addedHiddenIdsSha256);assert.equal(s9.before+s9.added,s9.after);}
      if(s8){assert.equal(s8.previousArchive+s8.added,s8.archive);assert.equal(s8.archive+(s9?.added??0),city.count);}
      if(s9)assert.equal(s9.after,city.count);
      return added;
    }
  };
}
