#!/usr/bin/env node
// Immutable source pins for the 12.14 metadata-only crawler batch.
// The source's hidden flags remain provenance only until same-target sdata evidence exists.
import { runIntake } from './intakes/four_field_crawler.mjs';

await runIntake({
  batch: 'baidu-crawler-20261214',
  code: '1214',
  zipName: '12.14.zip',
  zipBytes: 4464923,
  memberCount: 21,
  memberMaxBytes: 8 * 1024 ** 2,
  inputCount: 72543,
  expectedMerges: 0,
  memberPattern: /^baidu-090-0012-([A-Z0-9]{2})-crawler-results\.json$/,
  zipSha: '610070aa1567972ce58445daf982740e0a7a4890ed3c4abd5011e7aa72e0a16d',
  idSha: '2761ba8268852fd7915e9149c08453908cd614261964a135b37b91da631d94b8',
  catalogSha: 'a7f08085e3639f823a1eddfe400eb4fa98aa053691fc4a97fd7ec8ab2c23ab6f',
  baseSignature: '57c1da8dc96f6592f968ecc9434326830464e3f3a566b95701c6ecbb58d65093',
  baseCount: 21814946,
  manifestSha: 'cb839760c8b7531ef02f8cf404ac67a44c63f8445d7ecd5b4d3726442392e731',
  decisionsSha: 'f278d739278ec55edde3ac3d4e8ff91a09b522aceaad6deeabbd960c77fb47fc',
  evidenceRoot: 'dist/1214-evidence',
  rawRoots: ['dist/1214-evidence/raw'],
  oldPendingCodes: ['1208', '1209', '1211', '1213'],
});
