#!/usr/bin/env node
// Immutable source pins for the user-provided 2026-12-17 crawler batch.
import { runIntake } from './intakes/four_field_crawler.mjs';

await runIntake({
  batch: 'baidu-crawler-20261217',
  code: '1217',
  zipName: '12.17.zip',
  zipBytes: 2741137,
  memberCount: 14,
  memberMaxBytes: 8 * 1024 ** 2,
  inputCount: 40823,
  expectedMerges: 461,
  memberPattern: /^baidu-090-0012-([A-Z0-9]{2})-crawler-results\.json$/,
  zipSha: '9ed74c78a84e262d45a4366794e51c382ac23b811bd561bc3f6d11fbdf14b5ab',
  idSha: 'ffc229d72091fff743ac615a8799458444be787cf8aaf40f7245264071bc7bbd',
  catalogSha: 'a61d0b9f0314d5239df918f98c7d0a6a23dfb6eb2f8737e2f84b131695ba2122',
  baseSignature: '5ed024ade83291c4341c9e65392d195d1e7831182f9ce00e071024ef3cca3891',
  baseCount: 22279749,
  manifestSha: '94bfa3d6045b68894a6a27f4aaeb743e48ded736a42aeb38be08492f82024cad',
  decisionsSha: 'c13d3997857849d650b1de6ad3678dc7577eafd58749f457703bfa6dcf0681e0',
  evidenceRoot: 'dist/1217-evidence',
  rawRoots: ['dist/1217-audit/raw'],
  oldPendingCodes: ['1208','1209','1211','1213','1214','1216','1217'],
});
