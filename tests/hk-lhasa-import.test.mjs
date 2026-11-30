import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { streamRows } from '../tools/stream_rows.mjs';
import { normalizeCitySource } from '../tools/imports/baidu-city-source.mjs';
const specs = [
  { id:'540100',count:133284,added:332,newBatch:25,localOnly:982,overlap:99018,sourceCount:132302,sha:'44de0f0472b27fb4dc9e25619a16a2b79d6b0c89ff0d02199223f3776ccd4106',shards:2 },
  { id:'810000',count:3,added:0,newBatch:506,localOnly:3,overlap:0,sourceCount:0,sha:'ad26cef76caf823eef2d2b51166155478ee6f812f10d1e3d97e38cdaa8a16514',shards:1 },
];
for(const spec of specs)test('Published-source archive '+spec.id+' supplements local panoids without losing source fields',async()=>{
  const catalog=JSON.parse(await readFile('data/catalog.json','utf8')),city=catalog.collections.find(c=>c.id===spec.id);
  const {releases}=JSON.parse(await readFile('config/release-notes.json','utf8'));
  const added=releases.find(r=>r.version==='1.10.0')?.cityAdditions?.find(c=>c.id===spec.id)?.added??0;
  const batch='baidu-crawler-20261130',current=releases.find(r=>r.version==='1.12.0').cityAdditions.find(c=>c.id===spec.id);
  assert.equal(city.count,spec.count+spec.added+spec.newBatch+added+current.added);assert.equal(city.shardMaxRows,75000);assert.equal(city.files.length,spec.shards);
  let count=0,local=0,observed=0,source=0,newBatch=0,crawler1125=0,crawler1130=0,merged1130=0,previousId=null;
  const check1130=(r,id)=>{const m=r[9];assert.equal(r[0],id);assert.equal(m.extra.originalRecord.panoId,id);assert.equal(m.extra.originalRecord.isHidden,true);assert.equal(m.isHidden,true);assert.equal(m.sourceType,'hidden');assert.equal(m.originalMetadataOnly,true);assert.equal(m.cityAssignment.id,spec.id);};
  for(const file of city.files){let n=0;for await(const {row}of streamRows('data/'+file)){
    n++;
    if(row[9]?.extra?.sourceBatch===batch){check1130(row,row[0]);crawler1130++;continue;}
    const allObservations=row[9]?.observations??[],recent=allObservations.filter(o=>o.variant?.[9]?.extra?.sourceBatch===batch);
    for(const o of recent){check1130(o.variant,row[0]);merged1130++;}
    // Retain the older observations when verifying byte-for-byte provenance. A later observation must not replace the old source.
    const priorObservations=allObservations.filter(o=>!recent.includes(o));
    if(row[9]?.extra?.sourceBatch==='baidu-crawler-20261125'){assert.equal(row[9].extra.originalRecord.panoId,row[0]);assert.equal(row[9].extra.originalRecord.isHidden,true);assert.equal(row[9].sourceType,'hidden');assert.equal(row[9].isHidden,true);assert.equal(row[9].originalMetadataOnly,true);crawler1125++;continue;}
    const crawler = row[9]?.extra?.vehicleId;
    const prior = crawler ? priorObservations.at(-1) : null;
    if (crawler && !prior) { if (row[9].extra.sourceBatch==='baidu-11.24') newBatch++; continue; }
    const archived = Array.isArray(prior) ? prior : prior?.variant;
    const earlierObservations = archived ? priorObservations.slice(0, -1) : [];
    const original = archived && earlierObservations.length ? [...archived.slice(0,9), {...archived[9], observations: earlierObservations}] : archived ?? row;
    assert(previousId===null||previousId<original[0],'Original panoid order');previousId=original[0];count++;
    if(original[9]?.extra?.sourceFile==='data_'+spec.id+'.js'){
      source++;assert.equal(original[9].extra.sourceSha256,spec.sha);assert.equal(original[9].extra.sourceCoordinateSystem,'BD-09');
      const raw=original[9].extra.originalRecord,observation=row[9].observations?.find(o=>o.role==='local-panoid-supplement');
      if(observation)observed++;
      const normalized=normalizeCitySource(raw,{sourceFile:'data_'+spec.id+'.js',sourceSha256:spec.sha,coordinateSystem:'BD-09',previous:observation?.variant||null,previousSourceFile:observation?.sourceFile||null});
      if (!archived && recent.length) {
        // The supplied record remains authoritative for all source fields. The five later boolean flags update only the classification.
        assert.equal(spec.id,'540100');assert.equal(recent.length,1);assert.equal(normalized[9].sourceType,'regular');
        const expectedMeta={...normalized[9],sourceType:'hidden',isHidden:true,observations:[...(normalized[9].observations??[]),...recent]};
        assert.deepEqual(original,[...normalized.slice(0,9),expectedMeta],'Only the source-backed classification and observation may differ');
      } else assert.deepEqual(original,normalized,'Imported source + local supplement fields must be exactly retained');
    }else local++;
  }assert(n<=75000);}
  assert.equal(count,spec.count);assert.equal(local,spec.localOnly);assert.equal(observed,spec.overlap);assert.equal(source,spec.sourceCount);assert.equal(newBatch,spec.newBatch);assert.equal(crawler1125,added);
  assert.deepEqual([crawler1130,merged1130],[current.added,current.merged]);
});
test('Hong Kong unusable native parent is fail-closed while Lhasa county boundaries are valid',async()=>{
 const hk=JSON.parse(await readFile('config/osm-counties/810000.json','utf8')),lh=JSON.parse(await readFile('config/osm-counties/540100.json','utf8'));
 assert.equal(hk.parentRelationId,'913110');assert.equal(hk.parentAdminLevel,3);assert.equal(hk.parentUsable,false);assert.equal(hk.countyRelations.length,18);
 assert.equal(lh.parentRelationId,'2745046');assert.equal(lh.parentUsable,true);assert.equal(lh.countyRelations.length,8);
});
