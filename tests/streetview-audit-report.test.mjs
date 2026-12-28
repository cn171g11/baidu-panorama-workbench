import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { validatePublicAudit } from '../city-viewer/js/streetview-audit.js';

function fixture() {
  const group = {rows:3,files:1,bySource:{hidden:2,missing:1},byCategory:{hidden:1,'time-machine':1,unknown:1},
    byStatus:{'time-machine-manual-confirmed':1,'source-isHidden-true':1,unknown:1},
    byBasis:{'user-directed-time-machine':1,'source-isHidden-true':1,'insufficient-evidence':1},
    sourceByStatus:{hidden:{'time-machine-manual-confirmed':1,'source-isHidden-true':1},missing:{unknown:1}}};
  return {schemaVersion:3,scope:'canonical-and-input-rows-separate',catalog:{...structuredClone(group),collections:1},uploads:{...structuredClone(group),timelineEmpty:0,timelineSingle:0,timelineMultiple:0,timelineMissing:3,movementZero:0,movementPositive:3,movementMissing:0,movementInvalid:0,metadataOnly:3}};
}
test('public audit distinguishes literal source flags from manual decisions',()=>{
  const s=fixture();validatePublicAudit(s,3);
  assert.equal(s.catalog.byStatus['source-isHidden-true'],1);
  assert.equal(s.catalog.byStatus['time-machine-manual-confirmed'],1);
  for(const mutate of [x=>x.path='file:///private',x=>x.uploads.byBasis.xyz=0,x=>x.catalog.sourceByStatus.hidden.unknown++,x=>x.uploads.timelineSingle++,x=>x.catalog.rows++,x=>x.uploads.byStatus['hidden-candidate']=0,x=>x.uploads.byStatus['time-machine-source-labeled']=0]){
    const forged=structuredClone(s);mutate(forged);assert.throws(()=>validatePublicAudit(forged,3));
  }
});
test('checked-in public counters reconcile; old release semantics are historical only',async()=>{
  const s=JSON.parse(await readFile('config/streetview-audit.json','utf8'));
  const catalog=JSON.parse(await readFile('data/catalog.json','utf8'));
  validatePublicAudit(s,catalog.total);
  assert.equal(s.catalog.collections,catalog.collections.length);
  assert.equal(s.catalog.files,catalog.collections.reduce((sum,city)=>sum+city.files.length,0));
  const notes=JSON.parse(await readFile('config/release-notes.json','utf8'));
  const release=notes.releases.find(r=>r.version===notes.current.version);
  // The current snapshot follows the sdata four-field audit; the receipt and the archive must agree.
  const audit=JSON.parse(await readFile('config/reviews/hidden-four-field-audit.json','utf8'));
  assert.equal(audit.policy,'sdata-four-field-2026-12-06');
  assert.equal(s.policy,'sdata-four-field-2026-12-06');
  assert.equal(release.hiddenPolicy.policy,'sdata-four-field-2026-12-06');
  assert.equal(release.hiddenPolicy.hiddenCount,audit.hiddenCount);
  assert.equal(release.hiddenPolicy.idsSha256,audit.idsSha256);
  // The receipt's aggregate buckets must cover every archived row, so a new import
  // cannot leave the audit summary behind while the catalog total moves on.
  assert.equal(Object.values(audit.verdicts).reduce((sum,n)=>sum+n,0),catalog.total);
  assert.equal(audit.auditedTargets,catalog.total-audit.verdicts['no-audit']);
  assert.equal(audit.hiddenCount,audit.verdicts.confirmed);
  const latestInput=JSON.parse(await readFile('data/imports/intake-1229.json','utf8'));
  const auditedPrimaryHidden=audit.hiddenCount;
  assert.equal(s.catalog.byStatus['source-isHidden-true'],auditedPrimaryHidden);
  assert.equal(s.catalog.byCategory.hidden,auditedPrimaryHidden);
  assert.equal(s.catalog.byBasis['sdata-four-field-confirmed'],auditedPrimaryHidden);
  assert.equal(s.catalog.byStatus['time-machine-manual-confirmed'],s.catalog.byBasis['sdata-four-field-time-machine']);
  assert.equal(s.catalog.byCategory.regular,s.catalog.byStatus['regular-confirmed']);
  const inputPath=release.intakeReceipt?.path;
  assert.match(inputPath,/^data\/imports\/intake-\d{4}(?:-\d{4})?\.json(?:\.gz)?$/);
  const bytes=await readFile(inputPath);
  const content=inputPath.endsWith('.json.gz')?(await import('node:zlib')).gunzipSync(bytes):bytes;
  assert.equal(createHash('sha256').update(content).digest('hex'),release.intakeReceipt.sha256);
  const currentInput=JSON.parse(content);
  assert.equal(s.uploads.rows,currentInput.original);
  assert.equal(s.uploads.files,currentInput.members.length);
  // Custom-coordinate exports have no input classification. Do not mistake the verified result for a source label.
  if(currentInput.evidence?.inputSourceTypes||currentInput.source?.inputCoordinateSystem){
    if(currentInput.evidence?.inputSourceTypes)assert.deepEqual(s.uploads.bySource,currentInput.evidence.inputSourceTypes);
    else assert.deepEqual(s.uploads.bySource,{missing:currentInput.original});
    assert.equal(currentInput.original,s.uploads.bySource.missing);
  }else assert.equal(s.uploads.bySource.hidden,currentInput.original);
  assert.equal(s.uploads.byCategory.hidden??0,currentInput.evidence.inputVerdicts.hidden);
  assert.equal(s.uploads.byCategory['time-machine']??0,currentInput.evidence.inputVerdicts['time-machine']);
  assert.equal(s.uploads.byCategory.unknown??0,currentInput.evidence.inputVerdicts['unknown-mixed']+currentInput.evidence.pending);
  assert.equal(currentInput.original-currentInput.archived,currentInput.pendingCity);
});
