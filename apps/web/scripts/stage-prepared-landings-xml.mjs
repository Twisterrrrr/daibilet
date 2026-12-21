import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  checkLandingsXml, LANDINGS_AUTHORITY_LIMIT, LANDINGS_XML_LIMIT,
  readLandingsFile, readLandingsReceipt, sha256,
} from '../src/lib/prepared-landings-xml.mjs';

async function main() {
  const [dir, scope, stockXml, receiptPath, independentlyAcceptedReceiptSha, aliasXml, chunk = 'landings'] = process.argv.slice(2);
  assert(process.env.DAIBILET_LANDINGS_OFFLINE_PREPARE === '1' &&
    [dir, stockXml, receiptPath, aliasXml].every(p => isAbsolute(p ?? '')),
  'Explicit offline opt-in and absolute directory, XML, receipt and alias paths required');
  const receiptBytes = await readLandingsFile(receiptPath, LANDINGS_AUTHORITY_LIMIT);
  assert.equal(sha256(receiptBytes), independentlyAcceptedReceiptSha, 'Receipt digest did not match independent approval');
  const receipt = readLandingsReceipt(receiptBytes, scope, chunk);
  const checkLease = () => {
    const now = Date.now();
    assert(receipt.validFrom <= now && now < receipt.validUntil, 'Receipt outside accepted interval');
  };
  checkLease();
  const bytes = await readLandingsFile(stockXml, LANDINGS_XML_LIMIT);
  checkLandingsXml(bytes, receipt);
  assert(bytes.equals(await readLandingsFile(aliasXml, LANDINGS_XML_LIMIT)), 'Alias capture differs from canonical XML');
  assert(receiptBytes.equals(await readLandingsFile(receiptPath, LANDINGS_AUTHORITY_LIMIT)), 'Receipt changed while preparing');
  checkLease();
  const out = join(dir, receipt.xmlSha256 + '.xml');
  try {
    const file = await open(out, 'wx', 0o640);
    try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    assert(bytes.equals(await readLandingsFile(out, LANDINGS_XML_LIMIT)), 'Existing immutable digest path differs');
  }
  checkLease();
  console.log(JSON.stringify({ staged: true, chunk, sequence: receipt.sequence, xmlSha256: receipt.xmlSha256,
    xmlBytes: receipt.xmlBytes, locations: receipt.locations, lastmods: receipt.lastmods,
    activated: false }));
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });