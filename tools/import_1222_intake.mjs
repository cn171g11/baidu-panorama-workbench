#!/usr/bin/env node
// Immutable source pins for the user-provided 2026-12-22 090-HD crawler batch.
import { runIntake } from './intakes/four_field_crawler.mjs';

await runIntake({
  batch: 'baidu-crawler-20261222',
  code: '1222',
  zipName: 'baidu-090-0012-HD-crawler-results.zip',
  zipBytes: 443167,
  memberCount: 1,
  memberMaxBytes: 8 * 1024 ** 2,
  inputCount: 7098,
  expectedMerges: 58,
  memberPattern: /^baidu-090-0012-([A-Z0-9]{2})-crawler-results\.json$/,
  zipSha: 'a9a413619fa4ac42d85b924ed9f934c21a01ab44e526375341a13771f6826aed',
  idSha: '4d50fd168a529f137c84af6dc79aa3f906ed61bb3ea562ff0f71f17639c51175',
  catalogSha: '14e685a63a94c9822707e676c8cb31d58ad74c655efa050f0329c51b95859c06',
  baseSignature: '308fded59b12b1e1e35734c7a908ad68340e5fd9c213c5c6323b940086be0132',
  baseCount: 22573098,
  manifestSha: 'e0eb40bd369f25f620643e203db2b0186fd4f72c9fb1b43d74a6a4546704a894',
  decisionsSha: '541ed995f3a71a2c4eb369921d6d245a888482afd4f656b8d0168f2261599ba4',
  evidenceRoot: 'dist/1222-evidence',
  rawRoots: ['dist/1222-audit/raw'],
  oldPendingCodes: ['1208', '1209', '1211', '1213', '1214', '1216', '1217', '1220-1221'],
});
