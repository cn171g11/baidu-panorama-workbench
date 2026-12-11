#!/usr/bin/env node
// Reproduce the original 12.9 intake, not the current nationwide cumulative totals.
import {runIntake} from './intakes/four_field_crawler.mjs';

await runIntake({
  batch:'baidu-crawler-20261209',code:'1209',zipName:'12.9.zip',zipBytes:4088346,memberCount:8,inputCount:59589,expectedMerges:0,
  memberPattern:/^baidu-090-0012-(1Y|5[FGHKLNO])-crawler-results\.json$/,
  zipSha:'72669e80a12064ddaae2e9013e6e5d377badf42311c5403115ee4398f844ff5e',idSha:'7efecb8a9c06e3b23cd99babe24d3292ba6d3b7f1a6967dc3e64412fe4b9ef80',
  catalogSha:'1f8d7df5363655d8bac98f8b28360391cd1784a11457788e88643f0356971bb3',baseSignature:'49a94ec213c047a18557f79567a05692823d66d5da8bac3ae88c2da004cc3817',baseCount:21554235,
  manifestSha:'0cc2b4a0b16d259255083c19b3197fbb37f8abd7b0a090d57e5c0dd57cf81edf',decisionsSha:'b9eee382a8d757eca03a42bfa4a8c2717e9d7e6d0afcf06d5e96dcde337a492d',
  rawRoots:['dist/1209-evidence/raw','dist/1206-hidden/audit/raw'],oldPendingCodes:['1208'],historicalSchema:true
});
