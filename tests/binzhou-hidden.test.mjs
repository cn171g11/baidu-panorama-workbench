import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { recentIntakes } from './helpers/intake-registry.mjs';
import { streamRows } from '../tools/stream_rows.mjs';
import { baiduPanoramaUrl, validateRows } from '../city-viewer/js/metadata.js';

test('Baidu hidden panorama hash URL uses supplied BD09MC and pose metadata',()=>{
 const url=baiduPanoramaUrl('09017800001408011004002175F',{x:13134201.35,y:4466415.4,heading:257.5,pitch:0,zoom:21});
 assert.equal(new URL(url).pathname,'/@13134201.35,4466415.4,19z');
 const hash=new URLSearchParams(new URL(url).hash.slice(1));assert.equal(hash.get('panoid'),'09017800001408011004002175F');assert.equal(hash.get('heading'),'257.5');assert.equal(hash.get('pid'),hash.get('panoid'));assert.equal(hash.get('shareurl'),'1');
 assert.match(url,/panotype=street/);assert.match(url,/newmap=1/);
});

test('Binzhou hidden audit records preserve sourceType, timeLine, verification and BD09MC',async()=>{
 const catalog=JSON.parse(await readFile('data/catalog.json','utf8')), city=catalog.collections.find(c=>c.id==='371600');
 const {releases}=JSON.parse(await readFile('config/release-notes.json','utf8'));
 const expectedAdded=releases.find(r=>r.version==='1.10.0').cityAdditions.find(c=>c.id===city.id).added;


  const batches={1130:'baidu-crawler-20261130',1202:'baidu-crawler-20261202',1204:'baidu-crawler-20261204'};
 const expected={1130:releases.find(r=>r.version==='1.12.0').cityAdditions.find(c=>c.id===city.id),
                 1202:releases.find(r=>r.version==='1.13.0').cityAdditions.find(c=>c.id===city.id),
                 1204:releases.find(r=>r.version==='1.14.0').cityAdditions.find(c=>c.id===city.id)};
 assert.deepEqual({added:expected[1202].added,merged:expected[1202].merged},{added:243,merged:242});
 assert.deepEqual({added:expected[1204].added,merged:expected[1204].merged},{added:560,merged:411});
 const check=row=>{const m=row[9],raw=m.extra.originalRecord;assert.equal(raw.panoId,row[0]);assert.equal(raw.isHidden,true);assert.equal(m.originalMetadataOnly,true);assert.equal(m.cityAssignment.id,city.id);};
 // Only primary rows were reclassified by the audit; preserved observation variants keep their
 // historical labels, so the four-field assertion applies to the primary row alone.
 const checkPrimary=row=>{check(row);const m=row[9],a=m.extra.hiddenAudit;
   assert.equal(a?.policy,'sdata-four-field-2026-12-06');
   assert.equal(m.sourceType,a.result==='confirmed'?'hidden':a.result==='time-machine'?'time-machine':'unknown');
   assert.equal(m.isHidden===true,a.result==='confirmed');};
  let old=0,added1125=0,added1228=0,hidden=0,timeMachine=0,audited=0,timeline=0,hasOldObservation=false,first,intakeAdded17=0;
     const added={1130:0,1202:0,1204:0},merged={1130:0,1202:0,1204:0};
 const intake=await recentIntakes(city);
 for(const file of city.files)for await(const {row} of streamRows('data/'+file)){
    const {added:isNew,historicObservations}=intake.observe(row);if(isNew){if(row[9]?.extra?.sourceBatch==='baidu-crawler-20261217')intakeAdded17++;if(row[9]?.extra?.sourceBatch==='baidu-supplement-20261228')added1228++;continue;}
   const m=row[9];
   if(m?.extra?.sourceBatch==='baidu-crawler-20261217')continue;
    for(const observation of historicObservations)for(const k of [1130,1202,1204]){
     if(observation.variant?.[9]?.extra?.sourceBatch===batches[k]){assert.equal(observation.variant[0],row[0]);check(observation.variant);merged[k]++;}
   }
    const own=[1130,1202,1204].find(k=>m?.extra?.sourceBatch===batches[k]);
    if(own){checkPrimary(row);added[own]++;continue;}
   if(m?.extra?.sourceBatch==='baidu-crawler-20261125'){assert.equal(m.extra.originalRecord.panoId,row[0]);assert.equal(m.extra.originalRecord.isHidden,true);assert.equal(m.originalMetadataOnly,true);
     const a=m.extra.hiddenAudit;assert.equal(a?.policy,'sdata-four-field-2026-12-06');
     assert.equal(m.sourceType,a.result==='confirmed'?'hidden':a.result==='time-machine'?'time-machine':'unknown');
     assert.equal(m.isHidden===true,a.result==='confirmed');added1125++;continue;}
       if(['baidu-crawler-20261220-21','baidu-supplement-20261229-location-correction'].includes(m?.extra?.sourceBatch))continue;
    first??=m;old++;hidden+=Number(m?.isHidden===true);timeMachine+=Number(m?.sourceType==='time-machine');audited+=Number(!!m?.extra?.mobilityAudit);timeline+=Number(m?.extra?.mobilityAudit?.evidence==='timeline-only');
   assert.notEqual(m?.extra?.mobilityAudit?.evidence,'direct-links');if(historicObservations.some(o=>o?.variant))hasOldObservation=true;
 }
 // Hidden/time-machine counts now come from the four-field audit, so only the population and
 // preserved evidence are asserted here.
   assert.equal(intakeAdded17,884);
   assert.deepEqual([old,added1125,audited,timeline,hasOldObservation],[57530,expectedAdded,7439,427,true]);
 assert(hidden>0&&timeMachine>0);
 for(const k of [1130,1202,1204])assert.deepEqual([added[k],merged[k]],[expected[k].added,expected[k].merged]);
     assert.equal(added1228,95);assert.equal(city.count,old+added1125+added[1130]+added[1202]+added[1204]+intake.finish()+39);assert(first.verification);assert(Array.isArray(first.timeLine));assert(Number.isFinite(first.x));assert.equal(first.source,'baidu');
});

test('hidden audit precedence does not collapse time-machine records into hidden',()=>{
 const hidden=['id',117,37,'','',null,false,true,'baidu',{source:'baidu',sourceType:'hidden',isHidden:true,timeLine:[],verification:{imageLoaded:true},x:1,y:2}];
 const tm=['tm',117,37,'','',null,false,true,'baidu',{source:'baidu',sourceType:'time-machine',isHidden:false,timeLine:['tm','old'],verification:{},x:1,y:2}];
 const rows=validateRows([hidden,tm]);assert.equal(rows[0][9].isHidden,true);assert.equal(rows[1][9].sourceType,'time-machine');assert.equal(rows[1][9].isHidden,false);
});
