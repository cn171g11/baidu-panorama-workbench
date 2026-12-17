#!/usr/bin/env node
// Immutable source pins for the 2026-12-16 crawler batch: the 43 ZIP members plus the
// separately supplied 090-0012-7G member, combined into one content-addressed container.
import { runIntake } from './intakes/four_field_crawler.mjs';

await runIntake({
  batch: 'baidu-crawler-20261216',
  code: '1216',
  zipName: '12.16.zip',
  zipBytes: 12333018,
  memberCount: 44,
  memberMaxBytes: 8 * 1024 ** 2,
  inputCount: 197943,
  expectedMerges: 47,
  memberPattern: /^baidu-090-0012-([A-Z0-9]{2})-crawler-results\.json$/,
  zipSha: '8e76151a2f35c3a4be56b3a99e1f4bac36202eeb78b6c3a3441ab797b495e19f',
  idSha: '98a939486239bd53a73559e82b6a0ecb7779084f927d1cd97d8278fd7f013914',
  catalogSha: 'a504eaf675e7ba7fe7014127a8286b683c5459df45a7b314f308ec1dae9dbd3a',
  baseSignature: 'b15474f80ae1aa24eb703f8937e9e80b5d256afa84c621bccdba34508d87a581',
  baseCount: 21887489,
  manifestSha: 'd7553ff1f7a8b05fb5eec71d68bf56f0bc2efaaf20404e98111c7efc7d11429a',
  decisionsSha: 'dce187d974b5b0dfe3f2b5d9894079801807cb3a7a047a6e3b354469f3a6e3ef',
  evidenceRoot: 'dist/1216-evidence',
  rawRoots: ['dist/1216-audit/raw'],
  oldPendingCodes: ['1208', '1209', '1211', '1213', '1214'],
});

