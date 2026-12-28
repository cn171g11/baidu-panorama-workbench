// Separate later source memberships from the historical population. A batch label alone
// never exempts a row: its registered member, original payload, evidence and city receipt
// must all agree. The private import databases are not needed to run these regressions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { categoryFor } from '../../city-viewer/js/classification.js';
import { mcToBd09 } from '../../tools/crawler_bd09mc.mjs';

const ZIP8='baidu-crawler-20261208', TXT8='baidu-sdata-list-20261208', ZIP9='baidu-crawler-20261209', ZIP11='baidu-crawler-20261211';
const ZIP13='baidu-crawler-20261213', ZIP14='baidu-crawler-20261214', ZIP16='baidu-crawler-20261216', ZIP17='baidu-crawler-20261217', ZIP20='baidu-crawler-20261220-21',ZIP22='baidu-supplement-20261228',ZIP29='baidu-supplement-20261229-location-correction';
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
  ['440400:'+ZIP11+':added']:'617a435d695fd19b7c45d1a66bdfc552280efd6ebd1032cdb319777ba719dec8',
  ['540100:'+ZIP11+':added']:'899077c5e4fae4c221c98c9eeff106aa4763d1c67e8b8d36eb6d1b70aad73a10',
  ['540100:'+ZIP11+':merged']:'90ec46c78d517fe8ab929a32d48479c2338cf0d748d0bd21aae77af047c2ca9b',
};

export async function recentIntakes(city) {
  const [registry,r8,memberships]=await Promise.all(['source-summary','intake-1208','existing-ids'].map(json));
  const sources=new Map(), seen=new Map(), perBatch=new Map();
  const batches=[ZIP8,TXT8,ZIP9,ZIP11,ZIP13,ZIP14,ZIP16,ZIP17,ZIP20,ZIP22,ZIP29];
  for(const f of registry.files.filter(f=>batches.includes(f.sourceBatch))){
    assert.match(f.sha256,shaPattern);const key=f.name+'@'+f.sha256;
    assert(!sources.has(key),'duplicate registered source: '+key);sources.set(key,f);
  }
  const has9=[...sources.values()].some(f=>f.sourceBatch===ZIP9);
  // A 1.17-only archive legitimately has neither. Once either is installed, require both.
  const r9=await json('intake-1209').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  assert.equal(Boolean(r9),has9,'12.9 city receipt and registered source members must appear together');
  const r11=await json('intake-1211').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const r13=await json('intake-1213').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const r14=await json('intake-1214').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const r16=await json('intake-1216').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const r17=await json('intake-1217').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const r20=await json('intake-1220-1221').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  assert.equal(Boolean(r11),[...sources.values()].some(f=>f.sourceBatch===ZIP11),'12.11 receipt and registered members must appear together');
  assert.equal(Boolean(r13),[...sources.values()].some(f=>f.sourceBatch===ZIP13),'12.13 receipt and registered members must appear together');
  assert.equal(Boolean(r14),[...sources.values()].some(f=>f.sourceBatch===ZIP14),'12.14 receipt and registered members must appear together');
  assert.equal(Boolean(r16),[...sources.values()].some(f=>f.sourceBatch===ZIP16),'12.16 receipt and registered members must appear together');
  assert.equal(Boolean(r17),[...sources.values()].some(f=>f.sourceBatch===ZIP17),'12.17 receipt and registered members must appear together');
  assert.equal(Boolean(r20),[...sources.values()].some(f=>f.sourceBatch===ZIP20),'12.20/21 receipt and registered members must appear together');
  const s8=r8.byCity[city.id],s9=r9?.byCity[city.id],s11=r11?.byCity[city.id],s13=r13?.byCity[city.id],s14=r14?.byCity[city.id],s16=r16?.byCity[city.id],s17=r17?.byCity[city.id],s20=r20?.byCity[city.id];let laterPrimaryAdded=0;
  const merged11=new Map((r11?.mergedObservations??[]).map(d=>[d.panoid,d]));
  const merged16=new Map((r16?.mergedObservations??[]).map(d=>[d.panoid,d]));
  if(r11){
    assert.equal(r11.batch,ZIP11);assert.equal(merged11.size,r11.merged);assert.equal(r11.merged,1);
    const d=merged11.get('09023700122107041630013105R');assert.equal(d?.city,'540100');assert.equal(d.previous.category,'regular');
    assert.equal(d.sourceRecordIndex,2812);assert.equal(d.sourceFile,'baidu-090-0012-5R-crawler-results.json');
    assert.equal(d.primaryPreviousRowSha256,'d956bdc4a00785b4e7c224472040c224426fef14ac41aa6d01a59dc59e29df34');
  }
  assert.equal(r8.policy,policy);if(r9)assert.equal(r9.batch,ZIP9);
  const get=(batch,kind)=>{const key=batch+':'+kind;if(!perBatch.has(key))perBatch.set(key,new Map());return perBatch.get(key);};
  let added=0;
  function record(row,obs){
    const m=obs?(Array.isArray(obs.variant)?obs.variant[9]:null):row[9],x=m?.extra;
    const sourceId=obs?.sourceId??m?.sourceId, f=sources.get(sourceId);
    if(!f){assert(!batches.includes(x?.sourceBatch),'unregistered intake source: '+sourceId);return false;}
    const batch=f.sourceBatch,id=row[0],kind=obs?'merged':'added',rows=get(batch,kind);
      if(batch===ZIP20||batch===ZIP22||batch===ZIP29)return false;
    const detail=batch===ZIP11?merged11.get(id):batch===ZIP16?merged16.get(id):null;
    if(batch===ZIP11||batch===ZIP16){assert.equal(!!detail,!!obs,id+' '+batch+' membership kind');if(detail){assert.equal(detail.city,city.id);assert.equal(detail.sourceId,sourceId);assert.equal(detail.sourceRecordIndex,x?.sourceRecordIndex);assert.equal(detail.rawSha256,obs.rawSha256);}}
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
     const zip=batch===ZIP8?r8.zip:batch===ZIP9?r9.source:batch===ZIP11?r11.source:batch===ZIP13?r13.source:batch===ZIP14?r14.source:batch===ZIP16?r16.source:r17.source;
      assert.equal(x.sourceZipSha256,zip.sha256);assert.equal(f.sourceZipSha256,x.sourceZipSha256);
      assert(Number.isSafeInteger(x.sourceRecordIndex)&&x.sourceRecordIndex>=1&&x.sourceRecordIndex<=f.inputRecords);
      assert.equal(raw.id,id);assert.equal(raw.panoId,id);assert.equal(raw.sid,id);assert.equal(raw.source,'baidu');assert.equal(raw.isHidden,true);assert.equal(raw.sourceType,'hidden');
      assert.deepEqual(variant.slice(0,9),[id,raw.lng,raw.lat,raw.roadName??'',raw.imageDate??'',raw.heading??null,false,true,'baidu']);
      for(const k of ['x','y','gapId','timeLine','movementCount','roadName'])assert.deepEqual(m[k],raw[k],id+' '+k);
      if(obs)assert.equal(obs.rawSha256,hash(JSON.stringify(stable(raw))),id+' preserved observation');
    }
    const evidence=m.verification?.sdataFourField;
    let type='unknown';
    if(x.classificationPending){
       assert(batch===ZIP9||batch===ZIP11||batch===ZIP13||batch===ZIP14||batch===ZIP16||batch===ZIP17);assert.equal(x.classificationPending.policy,policy);assert(x.classificationPending.reason);assert(!x.hiddenAudit&&!evidence);
    }else{
      assert.match(x.sdataResponseSha256,shaPattern);assert.equal(evidence?.policy,policy);const {Roads,Links,HasTopo,TimeLine}=evidence;
       if(batch===ZIP11||batch===ZIP13||batch===ZIP16||batch===ZIP17){assert.equal(x.hiddenAudit?.providerPresent,true);assert(Object.hasOwn(x.hiddenAudit,'providerCode'));assert([Roads,Links,TimeLine].every(n=>Number.isSafeInteger(n)&&n>=0)&&Number.isFinite(HasTopo));}
       if((batch!==ZIP9&&batch!==ZIP11&&batch!==ZIP13&&batch!==ZIP16&&batch!==ZIP17)||x.hiddenAudit?.providerPresent===true){
        if(Roads===0&&Links===0&&HasTopo===0&&TimeLine===1)type='hidden';
        if(Roads>0&&Links>0&&HasTopo===1&&TimeLine>1)type='time-machine';
      }
       if(!obs||batch===ZIP11||batch===ZIP13||batch===ZIP16||batch===ZIP17){assert.equal(x.hiddenAudit?.policy,policy);assert.deepEqual(x.hiddenAudit.fields,{Roads,Links,HasTopo,TimeLine});assert.equal(x.hiddenAudit.result,{'hidden':'confirmed','time-machine':'time-machine',unknown:'not-confirmed'}[type]);}
    }
    assert.equal(categoryFor(variant),type);assert.equal(m.sourceType,type);assert.equal(m.isHidden,type==='hidden');
    if(detail){assert.equal(categoryFor(row),detail.current.category);assert.equal(detail.sourceVerdict,x.classificationPending?null:type);assert.equal(x.sdataResponseSha256??null,detail.sourceResponseSha256);}
    else if(obs)assert.equal(categoryFor(row),type,'existing primary must reflect its own four-field verdict');
    if(!obs)added++;
    // The 12.14 population is already pinned by the independent decision/receipt hashes;
    // its original objects are large, so retain only membership metadata for readback tests.
     rows.set(id,{type,...(batch===ZIP13||batch===ZIP14||batch===ZIP16||batch===ZIP17?{receiptVerdict:x.classificationPending?'pending-evidence':type==='unknown'?'unknown-mixed':type}:{}),source:f.name,index:x.sourceRecordIndex??x.sourceLine,raw:(batch===ZIP14||batch===ZIP16||batch===ZIP17)?null:raw});return true;
  }
  return {
     observe(row){
       const recent=new Set();for(const obs of row[9]?.observations??[]){const variant=obs?.variant,meta=Array.isArray(variant)?variant[9]:variant;const latePrimary=[ZIP22,ZIP29].includes(meta?.extra?.sourceBatch);if(record(row,obs)||latePrimary)recent.add(obs);}
       const allObservations=row[9]?.observations??[],historicObservations=allObservations.filter(o=>!recent.has(o));
       let historicRow=row;if(historicObservations.length!==allObservations.length){historicRow=structuredClone(row);if(historicObservations.length)historicRow[9].observations=historicObservations;else delete historicRow[9].observations;}
       const detail=merged11.get(row[0])??merged16.get(row[0]);
      if(detail){
        assert.equal(detail.city,city.id);const o=row[9].observations.at(-1);assert(recent.has(o)&&o.sourceId===detail.sourceId);assert.equal(recent.size,1);
        const m=row[9],x=m.extra,v=o.variant[9].extra,p=detail.previous,c=detail.current;
        assert.equal(hash(JSON.stringify(row)),detail.primaryCurrentRowSha256);
        assert.equal(m.sourceType,c.sourceType);assert.equal(m.isHidden??null,c.isHidden);assert.equal(x.hiddenAudit?.result??null,c.hiddenAuditResult);
        historicRow=structuredClone(row);const previous=historicRow[9];previous.observations.pop();if(!previous.observations.length)delete previous.observations;
        if(p.audited===false&&v.hiddenAudit){
          assert.deepEqual(x.hiddenAudit,{...v.hiddenAudit,responseSha256:v.sdataResponseSha256});assert.equal(x.sdataResponseSha256,v.sdataResponseSha256);
          previous.sourceType=p.sourceType;if(p.isHidden===null)delete previous.isHidden;else previous.isHidden=p.isHidden;
          delete previous.extra.hiddenAudit;delete previous.extra.sdataResponseSha256;
        }
        const ownerSource=x?.originalRecord??m.originalRecord??historicRow;
        assert.equal(hash(JSON.stringify(stable(ownerSource))),detail.primaryOriginalRecordSha256);
        if(!p.audited)assert.equal(hash(JSON.stringify(historicRow)),detail.primaryPreviousRowSha256,'Historical primary changed beyond the allowed audit overlay');
      }
       const addedPrimary=record(row,null),latePrimary=[ZIP22,ZIP29].includes(row[9]?.extra?.sourceBatch);if(!addedPrimary&&latePrimary)laterPrimaryAdded++;return {added:addedPrimary||latePrimary,historicObservations,historicRow};
    },
    finish(){
       const z=get(ZIP8,'added'),t=get(TXT8,'added'),n=get(ZIP9,'added'),latest=get(ZIP11,'added'),newest=get(ZIP13,'added'),newest14=get(ZIP14,'added'),newest16=get(ZIP16,'added'),newest17=get(ZIP17,'added'),newest20=get(ZIP20,'added');
       assert.deepEqual([z.size,get(ZIP8,'merged').size,t.size,get(TXT8,'merged').size,n.size,get(ZIP9,'merged').size,latest.size,get(ZIP11,'merged').size,newest.size,get(ZIP13,'merged').size,newest14.size,get(ZIP14,'merged').size,newest16.size,get(ZIP16,'merged').size,newest17.size,get(ZIP17,'merged').size],
         [s8?.zipAdded??0,s8?.zipMerged??0,s8?.txtAdded??0,s8?.txtMerged??0,s9?.added??0,s9?.merged??0,s11?.added??0,s11?.merged??0,s13?.added??0,s13?.merged??0,s14?.added??0,s14?.merged??0,s16?.added??0,s16?.merged??0,s17?.added??0,s17?.merged??0],city.id+' intake membership');
       for(const batch of [ZIP8,TXT8,...(r9?[ZIP9]:[]),...(r11?[ZIP11]:[]),...(r13?[ZIP13]:[]),...(r14?[ZIP14]:[]),...(r16?[ZIP16]:[]),...(r17?[ZIP17]:[])])for(const kind of ['added','merged']){
        const map=get(batch,kind),expected=originalSets[city.id+':'+batch+':'+kind];if(batch===ZIP13||batch===ZIP14||batch===ZIP16||batch===ZIP17)continue;
        if(expected||map.size){
          const h=createHash('sha256');for(const id of [...map.keys()].sort()){const r=map.get(id);h.update([id,r.source,r.index,JSON.stringify(stable(r.raw))].join('\0')+'\n');}
          assert.equal(h.digest('hex'),expected,city.id+' '+batch+' '+kind+' exact original set');
        }
      }
      const types=maps=>{const sum=counts();for(const map of maps)for(const {type} of map.values())sum[type]++;return sum;};
      assert.deepEqual(types([z,t]),s8?.addedTypes??counts());assert.deepEqual(types([n]),s9?.typeCounts??counts());assert.deepEqual(types([latest]),s11?.typeCounts??counts());
        assert.deepEqual(types([newest]),{hidden:s13?.verdicts.hidden??0,'time-machine':s13?.verdicts['time-machine']??0,unknown:(s13?.verdicts['unknown-mixed']??0)+(s13?.verdicts['pending-evidence']??0)});
        assert.deepEqual(types([newest14]),s14?.typeCounts??counts());
       assert.deepEqual(types([newest16]),s16?.typeCounts??counts());assert.deepEqual(types([newest17]),s17?.typeCounts??counts());
        const verdicts13={hidden:0,'time-machine':0,'unknown-mixed':0,'pending-evidence':0};for(const r of newest.values())verdicts13[r.receiptVerdict]++;
        assert.deepEqual(verdicts13,s13?.verdicts??verdicts13);
        const verdicts14={hidden:0,'time-machine':0,'unknown-mixed':0,'pending-evidence':0};for(const r of newest14.values())verdicts14[r.receiptVerdict]++;
        assert.deepEqual(verdicts14,s14?.verdicts??verdicts14);
        const verdicts16={hidden:0,'time-machine':0,'unknown-mixed':0,'pending-evidence':0};for(const r of newest16.values())verdicts16[r.receiptVerdict]++;
       assert.deepEqual(verdicts16,s16?.verdicts??verdicts16);
       const verdicts17={hidden:0,'time-machine':0,'unknown-mixed':0,'pending-evidence':0};for(const r of newest17.values())verdicts17[r.receiptVerdict]++;
       assert.deepEqual(verdicts17,s17?.verdicts??verdicts17);
      for(const spec of memberships.entries){
        const selected=[...get(spec.name===r8.txt.name?TXT8:ZIP8,'merged')].filter(([,r])=>r.source===spec.name).map(([id])=>id);
        assert.equal(selected.length,spec.byCity[city.id]??0);if(selected.length===spec.existingIds)assert.equal(idHash(selected),spec.sortedPanoidLfSha256);
      }
      if(s9){assert.equal(idHash([...n].filter(([,r])=>r.type==='hidden').map(([id])=>id)),s9.addedHiddenIdsSha256);assert.equal(s9.before+s9.added,s9.after);}
      if(s11){
        for(const [type,k]of [['hidden','addedHiddenIdsSha256'],['time-machine','addedTimeMachineIdsSha256']])assert.equal(idHash([...latest].filter(([,r])=>r.type===type).map(([id])=>id)),s11[k]);
          assert.equal(s11.before+s11.added,s11.after);assert.equal(s11.after+(s13?.added??0)+(s14?.added??0)+(s16?.added??0)+(s17?.added??0)+laterPrimaryAdded,city.count-(s20?.added??0));
      }
        if(s8){assert.equal(s8.previousArchive+s8.added,s8.archive);assert.equal(s8.archive+(s9?.added??0)+(s11?.added??0)+(s13?.added??0)+(s14?.added??0)+(s16?.added??0)+(s17?.added??0)+laterPrimaryAdded,city.count-(s20?.added??0));}
        if(s9)assert.equal(s9.after+(s11?.added??0)+(s13?.added??0)+(s14?.added??0)+(s16?.added??0)+(s17?.added??0)+laterPrimaryAdded,city.count-(s20?.added??0));
         if(s13){assert.equal(s13.before+s13.added,s13.after);assert.equal(s13.after+(s14?.added??0)+(s16?.added??0)+(s17?.added??0)+laterPrimaryAdded,city.count-(s20?.added??0));}
         if(s14){assert.equal(s14.before+s14.added,s14.after);assert.equal(s14.after+(s16?.added??0)+(s17?.added??0)+laterPrimaryAdded,city.count-(s20?.added??0));}
         if(s16){assert.equal(s16.before+s16.added,s16.after);assert.equal(s16.after+(s17?.added??0)+laterPrimaryAdded,city.count-(s20?.added??0));}
          if(s17){assert.equal(s17.before+s17.added,s17.after);assert.equal(s17.after+(s20?.added??0)+laterPrimaryAdded,city.count);}
       return added+laterPrimaryAdded;
    }
  };
}
