'use strict';
/**
 * When two ledger rows share the same id, an update only reaches the first row and the other one
 * keeps its old state (e.g. a "pending receipt" that can never be cleared).  The backend must refuse
 * to change such records, and the front end must flag them.  Runs in memory; no network.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

function loadGas(file, props, setup) {
  const sheets = {};
  class Sheet {
    constructor(name) { this.name = name; this.rows = []; }
    getLastRow() { return this.rows.length; }
    getMaxRows() { return this.rows.length + 100; }
    getRange(r, c, nr, nc) {
      const self = this;
      return {
        getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = self.rows[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); } return out; },
        setValues(v) { v.forEach((row, i) => { const t = (self.rows[r - 1 + i] = self.rows[r - 1 + i] || []); row.forEach((val, j) => { t[c - 1 + j] = val; }); }); },
        setNumberFormat() {},
      };
    }
    getDataRange() { const self = this; return { getValues() { return self.rows.map((x) => x.slice()); } }; }
    appendRow(arr) { this.rows.push(arr.slice()); }
    getProtections() { return []; }
    protect() { return { setDescription() {}, setWarningOnly() {} }; }
  }
  const sandbox = {
    console,
    SpreadsheetApp: { ProtectionType: { SHEET: 'SHEET' }, openById: () => ({ getSheetByName: (n) => (sheets[n] = sheets[n] || new Sheet(n)) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props[k] === undefined ? null : props[k]) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Taipei' },
    Utilities: { getUuid: () => crypto.randomUUID(), formatDate: () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date()) },
    ContentService: { MimeType: { JSON: 'JSON' }, createTextOutput: (s) => ({ getContent() { return s; }, setMimeType() { return this; } }) },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(__dirname + '/' + file, 'utf8'), sandbox);
  if (setup) setup(sandbox);
  return { sandbox, sheets, call: (p) => JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify(p) } }).getContent()) };
}
const formal = () => loadGas('FormalCode.gs', { FORMAL_API_KEY: 'K', FORMAL_SPREADSHEET_ID: 'FAKE' });
const base = (o = {}) => Object.assign({ formalApiKey: 'K', companyId: 'twbio', actorId: 'formal-user', requestId: 'r-' + crypto.randomUUID() }, o);
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
const txSheet = (g) => g.sheets[g.sandbox.FORMAL_SHEETS.twbio];
const countSheet = (g) => g.sheets[g.sandbox.FORMAL_SHEETS.counts];
function duplicateLastRow(sheet, headers, purposeCol, purpose) { const copy = sheet.rows[sheet.rows.length - 1].slice(); if (purposeCol >= 0) copy[purposeCol] = purpose; sheet.rows.push(copy); }

test('formal backend: a record whose id appears twice cannot be edited, voided or settled', () => {
  const g = formal();
  const e = g.call(base({ action: 'addDirectExpense', amount: 374, purpose: 'Lalamove', handlerId: 'Joan', receiptStatus: 'pending', transactionDate: today() }));
  const a = g.call(base({ action: 'addAdvance', amount: 100, purpose: '預支', handlerId: 'Joan', transactionDate: today() }));
  const H = g.sandbox.FORMAL_TX_HEADERS, pi = H.indexOf('purpose'), sh = txSheet(g);
  const expenseRow = sh.rows.find((r, i) => i > 0 && r[H.indexOf('id')] === e.transaction.id); sh.rows.push(expenseRow.slice().map((v, i) => (i === pi ? 'Lalamove（第二列）' : v)));
  const advanceRow = sh.rows.find((r, i) => i > 0 && r[H.indexOf('id')] === a.transaction.id); sh.rows.push(advanceRow.slice());
  const before = JSON.stringify(sh.rows);
  const edit = g.call(base({ action: 'editTransaction', id: e.transaction.id, receiptStatus: 'submitted' }));
  const voided = g.call(base({ action: 'voidTransaction', id: e.transaction.id, reason: '測試' }));
  const settle = g.call(base({ action: 'settleAdvance', id: a.transaction.id, actualExpense: 100, returnedCash: 0, revision: 1 }));
  for (const r of [edit, voided, settle]) { assert.equal(r.success, false); assert.equal(r.error.code, 'duplicate_id'); assert.match(r.error.message, /相同的編號/); }
  assert.equal(JSON.stringify(sh.rows), before, 'a refused request must not change any row');
});

test('formal backend: duplicate cash-count ids are refused too, other counts still work', () => {
  const g = formal();
  const c1 = g.call(base({ action: 'addCount', actualCash: 100, handlerId: 'Joan', reason: '差額', denominations: { 100: 1 } }));
  const c2 = g.call(base({ action: 'addCount', actualCash: 200, handlerId: 'Joan', reason: '另一次', denominations: { 100: 2 } }));
  assert.equal(c1.success, true); assert.equal(c2.success, true);
  const sh = countSheet(g); sh.rows.push(sh.rows[1].slice());
  for (const action of ['editCount', 'voidCount', 'resolveCount']) {
    const r = g.call(base({ action, id: c1.cashCount.id, actualCash: 50, reason: '處理', editReason: 'x' }));
    assert.equal(r.success, false, action); assert.equal(r.error.code, 'duplicate_id', action);
  }
  const ok = g.call(base({ action: 'resolveCount', id: c2.cashCount.id, reason: '已處理' }));
  assert.equal(ok.success, true, 'a unique count must still be processable');
});

test('formal backend: unique ids keep working exactly as before', () => {
  const g = formal();
  const e = g.call(base({ action: 'addDirectExpense', amount: 50, purpose: '文具', handlerId: 'Joan', receiptStatus: 'pending', transactionDate: today() }));
  const edit = g.call(base({ action: 'editTransaction', id: e.transaction.id, receiptStatus: 'submitted' }));
  assert.equal(edit.success, true); assert.equal(edit.transaction.receiptStatus, 'submitted');
  assert.equal(g.call(base({ action: 'voidTransaction', id: e.transaction.id, reason: '誤記' })).success, true);
  assert.equal(g.call(base({ action: 'editTransaction', id: 'TX-not-there' })).error.code, 'not_found');
});

test('formal backend: a correction against a duplicated original is refused', () => {
  const g = formal();
  const e = g.call(base({ action: 'addDirectExpense', amount: 50, purpose: '文具', handlerId: 'Joan', transactionDate: today() }));
  const H = g.sandbox.FORMAL_TX_HEADERS, sh = txSheet(g); sh.rows.push(sh.rows[sh.rows.length - 1].slice());
  const r = g.call(base({ action: 'createCorrection', originalId: e.transaction.id, reason: '更正', amount: 1 }));
  assert.equal(r.success, false); assert.equal(r.error.code, 'duplicate_id');
});

test('test backend: findById_ refuses duplicate ids', () => {
  const g = loadGas('Code.gs', { V2_TEST_API_KEY: 'K' }, (sb) => { sb.V2_TEST_SPREADSHEET_ID = 'FAKE'; });
  assert.throws(() => g.sandbox.findById_([{ id: 'a' }, { id: 'a' }], 'a'), /same id/);
  assert.deepEqual(g.sandbox.findById_([{ id: 'a' }, { id: 'b' }], 'b'), { id: 'b' });
  assert.equal(g.sandbox.findById_([{ id: 'a' }], 'z'), null);
});

test('front end flags duplicate ids and does not offer actions on them', () => {
  const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
  assert.match(html, /function dupIds\(\)/);
  assert.match(html, /編號重複/);
  for (const handler of ['goEdit', 'goSettle', 'goResolveCount', 'confirmVoid']) assert.match(html, new RegExp(`window\\.${handler}=(function)?\\(?(id)\\)?(=>)?\\{if\\(!requireLocalWrite\\(\\)\\)return;if\\(isDup\\(id\\)\\)\\{alert\\(DUP_MSG\\);return\\}`), handler + ' must refuse duplicates');
  assert.match(html, /if\(!compact&&!dupRow\)/, 'no action buttons on duplicate rows');
});
