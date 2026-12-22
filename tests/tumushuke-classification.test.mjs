import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Tumushuke user-confirmed regular correction preserves supplement provenance', async () => {
  const rows = JSON.parse(await readFile('data/baidu/659003/points-001.json', 'utf8')).filter(row => row[9]?.extra?.sourceBatch !== 'baidu-crawler-20261220-21');
  const regular = rows.filter(row => row[9]?.sourceType === 'regular' && row[9]?.extra?.classificationBasis === 'user-confirmed-regular');
  const timeMachine = rows.filter(row => row[9]?.sourceType === 'time-machine');
  const hidden = rows.filter(row => row[9]?.sourceType === 'hidden');
  const unknown = rows.filter(row => row[9]?.sourceType === 'unknown');
  const inherited = rows.filter(row => row[9]?.extra?.inheritedCoordinate);
  const linked = rows.filter(row => Array.isArray(row[9]?.links) && row[9].links.length > 0);
  assert.equal(regular.length, 11796);
  assert.equal(timeMachine.length, 0);
  assert.equal(hidden.length, 87);
  assert.equal(unknown.length, 3);
  assert.equal(hidden.filter(row => row[9]?.extra?.sourceBatch === 'baidu-crawler-20261205').length, 4);
  assert.equal(hidden.filter(row => row[9]?.extra?.sourceBatch === 'baidu-crawler-20261216').length, 83);
  assert(hidden.every(row => ['baidu-crawler-20261205', 'baidu-crawler-20261216'].includes(row[9]?.extra?.sourceBatch) && row[9]?.originalMetadataOnly === true && row[9]?.isHidden === true));
  assert(unknown.every(row => row[9]?.extra?.sourceBatch === 'baidu-crawler-20261216' && row[9]?.originalMetadataOnly === true && row[9]?.isHidden === false));
  assert.equal(regular.length + hidden.length + timeMachine.length + unknown.length, rows.length);
  assert.equal(inherited.length, 1461);
  assert.equal(linked.length, 1592);
  assert(regular.every(row => row[9]?.isHidden !== true));
  assert(regular.every(row => row[9]?.extra?.sourceBatch === 'baidu-supplement-20261123'));
  assert(regular.every(row => row[9]?.extra?.classificationReviewedAt === '2026-11-25'));
  assert(regular.every(row => row[9]?.links === undefined || Array.isArray(row[9]?.links)));
  assert(regular.every(row => row[9]?.extra?.classificationBasis === 'user-confirmed-regular'));
});
