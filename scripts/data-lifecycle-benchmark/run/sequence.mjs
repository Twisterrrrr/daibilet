#!/usr/bin/env node
const [blocksArg = '5', runId = 'dlbench'] = process.argv.slice(2);
const blocks = Number(blocksArg);
if (!Number.isInteger(blocks) || blocks < 1 || blocks > 10) throw new Error('blocks must be between 1 and 10');
const variantsByBlock = Array.from({ length: blocks }, (_, index) => index % 2 === 0 ? 'ABBA' : 'BAAB');
const schedule = [];
let ordinal = 0;
for (let block = 0; block < variantsByBlock.length; block++) {
  for (const variant of variantsByBlock[block]) {
    schedule.push({ runId: `${runId}-${String(++ordinal).padStart(2, '0')}`, block: block + 1, order: variantsByBlock[block], variant: variant === 'A' ? 'baseline' : 'optimized' });
  }
}
console.log(JSON.stringify({ protocolVersion: 1, blocks, blockOrders: variantsByBlock, runs: schedule }, null, 2));
