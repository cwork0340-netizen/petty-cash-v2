'use strict';
/**
 * The home page must not depend on the (large, ever-growing) audit log, and the proxies must wait
 * long enough for a slow Google backend.  Static checks; the behaviour is covered by the browser run.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const read = (f) => fs.readFileSync(__dirname + '/' + f, 'utf8');

test('home page loads only home data, records and handlers (never the audit log)', () => {
  assert.match(html, /const actions=formalMode\?\['getHomeData','getRecords','getHandlers'\]:\['getHomeData','getRecords'\]/);
  const loader = html.slice(html.indexOf('async function loadBackendReadOnly'), html.indexOf('async function loadAudit'));
  assert.doesNotMatch(loader, /getAudit|auditData|rawAudit/, 'the home loader must not touch the audit log');
});

test('the audit log is fetched on demand, with loading and failure states that do not affect the rest of the app', () => {
  assert.match(html, /async function loadAudit\(\)/);
  assert.match(html, /action=getAudit&companyId=/);
  assert.match(html, /window\.openAudit=\(\)=>\{state\.step='audit';if\(testMode==='backend'\)backend\.auditState='loading';render\(\);loadAudit\(\)\}/);
  assert.match(html, /function auditBody\(\)/);
  assert.match(html, /載入稽核紀錄中/);
  assert.match(html, /稽核紀錄讀取失敗/);
  assert.match(html, /首頁與紀錄不受影響/);
  // a failed audit read must never flip the whole app into the "backend failed" state
  const audit = html.slice(html.indexOf('async function loadAudit'), html.indexOf('function ledger()'));
  assert.doesNotMatch(audit, /backend\.status\s*=/);
});

test('both proxies wait up to 25 seconds, and the function time limit is longer than that', () => {
  for (const f of ['formal-gas.js', 'test-gas.js']) {
    assert.match(read(f), /AbortSignal\.timeout\(25000\)/, f);
    assert.doesNotMatch(read(f), /AbortSignal\.timeout\(10000\)/, f);
  }
  const cfg = JSON.parse(read('vercel.json'));
  const limit = cfg.functions && cfg.functions['api/*.js'] && cfg.functions['api/*.js'].maxDuration;
  assert.ok(limit > 25, 'maxDuration must exceed the proxy wait, otherwise Vercel cuts the request first');
  assert.ok(limit <= 60, 'stay within the Hobby plan limit');
  assert.ok(fs.existsSync(__dirname + '/api/formal-gas.js'), 'the functions pattern must match a real function');
});
