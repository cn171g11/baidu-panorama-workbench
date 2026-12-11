#!/usr/bin/env node
// Immutable source pins: the caller never chooses which old archive or private evidence is trusted.
import {runIntake} from './intakes/four_field_crawler.mjs';

await runIntake({
  batch:'baidu-crawler-20261211',code:'1211',zipName:'12.11.zip',zipBytes:4833805,memberCount:18,inputCount:74313,expectedMerges:1,
  memberPattern:/^baidu-090-0012-(4[BCE]|5[AQRSTXYZ]|6[ABCDGIL])-crawler-results\.json$/,
  zipSha:'c1115ac4c059b0766caa28e2d498f36d4987958a3631a82c3a14f4b7e12abda1',idSha:'b46d5c5b3f05c19ee0f377c1e0f7090949eb8d857bbf84222c7eeac8c5cf2d3a',
  catalogSha:'dcde1dd71cb078243acc49b05e3c74b0d5cd53006737bfb2824c0e9fbe84b64d',baseSignature:'ad06731c6b1918a6b49178674efd4347e5f4df40e16b7f743aa23391bfc4458d',baseCount:21613822,
  priorEvidence:{root:'dist/1211-evidence',manifestSha:'e61d1212b57160c0edd3ad31e8b6b8a8b2e373f8f01a8490d170a0acb7bef2da',decisionsSha:'e30d17cafe71d7eaf207dd8615fe5afb3fb68d1960d86a425ab59335728d3008',verified:63596,pending:10717},
  evidenceRoot:'dist/1211-evidence/supplement',manifestSha:'9f8e3b9e6286b08c5fddcb4f78954fc21963c6a867cd8e82964fc0e451646668',decisionsSha:'792dded38b492a98cc03f64fbd95129b379ba2962e97f9c3905ae16ea3a711cc',
  rawRoots:['dist/1211-evidence/supplement/raw','dist/1211-evidence/raw','dist/1209-evidence/raw','dist/1206-hidden/audit/raw'],oldPendingCodes:['1208','1209']
});
