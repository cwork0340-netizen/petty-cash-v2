/**
 * 零用金管理｜新版正式後端候選
 *
 * This file is a release-candidate source only. Deploy it only to a new
 * Apps Script project whose FORMAL_SPREADSHEET_ID points to the new workbook.
 * The legacy Apps Script and legacy tabs remain untouched.
 */

var FORMAL_API_VERSION = 'formal-v2-2026-08-12';
var FORMAL_SPREADSHEET_PROPERTY = 'FORMAL_SPREADSHEET_ID';
var FORMAL_API_KEY_PROPERTY = 'FORMAL_API_KEY';
var FORMAL_CUTOFF_AT = '2026-08-12T17:00:00+08:00';
/* Legacy localized titles retained only for migration reference:
var FORMAL_SHEETS = {
  opening: 'V2_開帳',
  twbio: 'V2_全瑩_交易',
  changying: 'V2_長瑩_交易',
  counts: 'V2_盤點差異',
  audit: 'V2_稽核軌跡',
  historical: 'V2_歷史待整理'
};
*/
// Keep operational tab names ASCII-only so the backend is stable across
// different browser, operating-system, and Google Workspace language settings.
FORMAL_SHEETS = {
  opening: '開帳資料',
  twbio: '全瑩交易',
  changying: '長瑩交易',
  counts: '現金盤點',
  audit: '稽核紀錄',
  handlers: '經辦人名單',
  historical: '歷史待整理'
};

var FORMAL_COMPANIES = {
  twbio: { name: '全瑩', openingCash: 15943 },
  changying: { name: '長瑩', openingCash: 2071 }
};
var FORMAL_TX_HEADERS = ['id', 'companyId', 'transactionDate', 'transactionType', 'amount', 'purpose', 'handlerId', 'cashStatus', 'actualExpense', 'returnedCash', 'receiptStatus', 'receiptReference', 'settledAt', 'settledBy', 'requestId', 'revision', 'periodStatus', 'originalId', 'correctionReason', 'direction', 'createdAt', 'createdBy', 'updatedAt'];
var FORMAL_COUNT_HEADERS = ['id', 'companyId', 'countedAt', 'countedBy', 'ledgerCash', 'actualCash', 'difference', 'reason', 'status', 'createdAt', 'requestId', 'denominations'];
var FORMAL_AUDIT_HEADERS = ['id', 'companyId', 'entityType', 'entityId', 'action', 'before', 'after', 'reason', 'actorId', 'createdAt'];
var FORMAL_HANDLER_HEADERS = ['name', 'status'];
// 程式內部仍使用上方的固定欄位代號，這裡只決定 Google Sheet 顯示給同仁看的中文欄名。
var FORMAL_TX_LABELS = ['編號', '公司代號', '交易日期', '交易類型', '金額', '用途／事由', '經手人', '現金狀態', '實際支出', '找回現金', '收據狀態', '收據編號', '結清時間', '結清人', '請求編號', '版本', '期間狀態', '原始交易編號', '更正原因', '現金方向', '建立時間', '建立人', '更新時間'];
var FORMAL_COUNT_LABELS = ['編號', '公司代號', '盤點時間', '盤點人', '帳面現金', '實際現金', '差額', '原因／備註', '狀態', '建立時間', '請求編號', '面額明細'];
var FORMAL_AUDIT_LABELS = ['編號', '公司代號', '資料類型', '資料編號', '操作', '異動前', '異動後', '原因', '操作人', '建立時間'];
var FORMAL_OPENING_LABELS = ['開帳時間', '公司代號', '公司名稱', '開帳現金', '資料來源', '列入收入', '列入支出', '建立時間'];
var FORMAL_HISTORICAL_LABELS = ['編號', '公司代號', '原始交易編號', '原始日期', '原始類型', '原始金額', '狀態', '登錄人', '建立時間', '備註', '請求編號'];

// 會改動資料的動作只接受 POST：用網址（GET）就能寫入，等於「點一個連結就能改帳」。
var FORMAL_READ_ACTIONS = ['getHomeData', 'getRecords', 'getAudit', 'getHandlers'];
function doGet(e) {
  var params = e.parameter || {};
  if (FORMAL_READ_ACTIONS.indexOf(String(params.action || '')) === -1) return json_(failure_(coded_('method_not_allowed', '此動作不接受 GET 請求')));
  return json_(dispatch_(String(params.action || ''), params));
}
function doPost(e) {
  try { return json_(dispatch_('', JSON.parse(e.postData.contents || '{}'))); }
  catch (error) { return json_(failure_(error)); }
}

// 會寫入 Sheet 的動作：同一時間只能有一個人在執行，避免兩個請求同時 append 同一張表，
// 造成其中一筆資料被另一筆蓋掉（稽核軌跡有記錄、但交易明細分頁卻少一列）。
var FORMAL_WRITE_ACTIONS = ['initializeFormalDatabase', 'addOpening', 'closePeriod', 'addAdvance', 'addDirectExpense', 'addReplenishment', 'settleAdvance', 'confirmSync', 'addCount', 'resolveCount', 'createCorrection', 'editTransaction', 'editCount', 'addAdjustment', 'voidTransaction', 'voidCount'];

function dispatch_(unusedAction, payload) {
  try {
    requireFormalApiKey_(payload);
    var action = String(payload.action || '');
    var lock = null;
    if (FORMAL_WRITE_ACTIONS.indexOf(action) !== -1) {
      lock = LockService.getScriptLock();
      try { lock.waitLock(20000); } catch (lockError) { throw coded_('lock_timeout', '系統忙碌中，請稍後再試'); }
    }
    try {
      if (action === 'getHomeData') return success_({ home: getHome_(payload) });
      if (action === 'getRecords') return success_({ records: records_(payload) });
      if (action === 'getAudit') return success_({ audit: getAudit_(payload) });
      if (action === 'getHandlers') return success_({ handlers: handlers_() });
      if (action === 'initializeFormalDatabase') return initializeFormalDatabase_(payload);
      if (action === 'addOpening') return addOpening_(payload);
      if (action === 'closePeriod') return closePeriod_(payload);
      if (action === 'addAdvance') return create_(payload, 'advance');
      if (action === 'addDirectExpense') return create_(payload, 'direct_expense');
      if (action === 'addReplenishment') return create_(payload, 'replenishment');
      if (action === 'settleAdvance') return settle_(payload);
      if (action === 'confirmSync') return confirmSync_(payload);
      if (action === 'addCount') return count_(payload);
      if (action === 'resolveCount') return resolveCount_(payload);
      if (action === 'createCorrection') return correction_(payload);
      if (action === 'editTransaction') return editTransaction_(payload);
      if (action === 'editCount') return editCount_(payload);
      if (action === 'addAdjustment') return adjustment_(payload);
      if (action === 'voidTransaction') return voidTransaction_(payload);
      if (action === 'voidCount') return voidCount_(payload);
      throw coded_('invalid_action', 'Unsupported formal backend action');
    } finally {
      if (lock) lock.releaseLock();
    }
  } catch (error) { return failure_(error); }
}

function initializeFormalDatabase_(payload) {
  header_(sheet_(FORMAL_SHEETS.opening, ['cutoverAt', 'companyId', 'companyName', 'openingCash', 'source', 'includeInIncome', 'includeInExpense', 'createdAt']), FORMAL_OPENING_LABELS);
  header_(sheet_(FORMAL_SHEETS.twbio, FORMAL_TX_HEADERS), FORMAL_TX_LABELS);
  header_(sheet_(FORMAL_SHEETS.changying, FORMAL_TX_HEADERS), FORMAL_TX_LABELS);
  header_(sheet_(FORMAL_SHEETS.counts, FORMAL_COUNT_HEADERS), FORMAL_COUNT_LABELS);
  header_(sheet_(FORMAL_SHEETS.audit, FORMAL_AUDIT_HEADERS), FORMAL_AUDIT_LABELS);
  header_(sheet_(FORMAL_SHEETS.handlers, FORMAL_HANDLER_HEADERS), ['姓名', '啟用狀態']);
  header_(sheet_(FORMAL_SHEETS.historical, ['id', 'companyId', 'originalId', 'originalDate', 'originalType', 'originalAmount', 'status', 'enteredBy', 'createdAt', 'note', 'requestId']), FORMAL_HISTORICAL_LABELS);
  protectWarnOnly_(sheet_(FORMAL_SHEETS.twbio, FORMAL_TX_HEADERS));
  protectWarnOnly_(sheet_(FORMAL_SHEETS.changying, FORMAL_TX_HEADERS));
  protectWarnOnly_(countsSheet_());
  return success_({ initialized: true, apiVersion: FORMAL_API_VERSION });
}

function protectWarnOnly_(sheet) {
  var existing = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  var protection = existing.length ? existing[0] : sheet.protect();
  protection.setDescription('正式帳本保護：請透過 App 操作；如需手動修改請先確認再繼續');
  protection.setWarningOnly(true);
}

function confirmSync_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var actor = text_(payload.actorId, 'actorId'); var rows = readTx_(companyId); var tx = rows.filter(function(r) { return r.requestId === payload.requestId; })[0];
  if (!tx) throw coded_('not_found', '找不到待確認同步的交易');
  if (tx.cashStatus !== 'pending_sync') return success_({ transaction: tx, idempotent: true, ledgerCash: ledger_(companyId, rows) });
  tx.cashStatus = tx.transactionType === 'advance' ? 'open' : 'settled'; tx.settledAt = tx.transactionType === 'advance' ? null : now_(); tx.settledBy = tx.transactionType === 'advance' ? null : actor; tx.updatedAt = now_(); tx.revision = Number(tx.revision || 1) + 1;
  update_(sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS), FORMAL_TX_HEADERS, tx); audit_(companyId, 'transaction', tx.id, 'confirm_sync', { cashStatus: 'pending_sync' }, tx, null, actor); return success_({ transaction: tx, ledgerCash: ledger_(companyId, readTx_(companyId)) });
}

function getHome_(payload) {
  var company = company_(payload.companyId);
  var rows = readTx_(payload.companyId);
  var ledger = ledger_(payload.companyId, rows);
  return { apiVersion: FORMAL_API_VERSION, company: company, ledgerCash: ledger,
    openAdvances: rows.filter(function(r) { return r.transactionType === 'advance' && r.cashStatus === 'open'; }),
    pendingReceipts: rows.filter(function(r) { return r.receiptStatus === 'pending' && r.cashStatus === 'settled'; }),
    recent: rows.sort(function(a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); }).slice(0, 10) };
}

function addOpening_(payload) {
  var companyId = requireCompanyId_(payload.companyId);
  var config = company_(companyId);
  var rows = readOpening_();
  var existing = rows.filter(function(r) { return r.companyId === companyId && r.cutoverAt === FORMAL_CUTOFF_AT; })[0];
  if (existing) {
    if (Number(existing.openingCash) !== config.openingCash) throw coded_('opening_conflict', 'Opening balance already exists with a different amount');
    return success_({ opening: existing, idempotent: true });
  }
  if (Number(payload.openingCash) !== config.openingCash) throw coded_('opening_conflict', 'Opening amount does not match approved physical count');
  var opening = { cutoverAt: FORMAL_CUTOFF_AT, companyId: companyId, companyName: config.name, openingCash: config.openingCash, source: 'physical_cash_count', includeInIncome: false, includeInExpense: false, createdAt: now_() };
  var sheet = sheet_(FORMAL_SHEETS.opening, ['cutoverAt', 'companyId', 'companyName', 'openingCash', 'source', 'includeInIncome', 'includeInExpense', 'createdAt']);
  sheet.appendRow(['2026-08-12T17:00:00+08:00', companyId, config.name, config.openingCash, opening.source, false, false, opening.createdAt]);
  audit_(companyId, 'opening', companyId, 'create', null, opening, 'physical_cash_count', text_(payload.actorId, 'actorId'));
  return success_({ opening: opening, idempotent: false });
}

function create_(payload, type) {
  var companyId = requireCompanyId_(payload.companyId); var actor = text_(payload.actorId, 'actorId'); var requestId = text_(payload.requestId, 'requestId');
  var createdAt = now_(); var txDate = payload.transactionDate ? dateInput_(payload.transactionDate, 'transactionDate') : null;
  if (txDate && new Date(txDate).getTime() < new Date(FORMAL_CUTOFF_AT).getTime()) {
    var historicalHeaders = ['id', 'companyId', 'originalId', 'originalDate', 'originalType', 'originalAmount', 'status', 'enteredBy', 'createdAt', 'note', 'requestId']; var historicalSheet = sheet_(FORMAL_SHEETS.historical, historicalHeaders); var historicalRows = objects_(historicalSheet, historicalHeaders); var historicalDuplicate = historicalRows.filter(function(r) { return r.requestId === requestId; })[0]; if (historicalDuplicate) return success_({ historicalPending: historicalDuplicate, posted: false, idempotent: true, requestId: requestId });
    var historical = { id: 'HIST-' + Utilities.getUuid(), companyId: companyId, originalId: optText_(payload.originalId, 'originalId', 100), originalDate: txDate, originalType: type, originalAmount: amount_(payload.amount), status: 'pending', enteredBy: actor, createdAt: createdAt, note: '切換前交易，保留於歷史待整理，不列入新版帳面', requestId: requestId };
    append_(historicalSheet, historicalHeaders, historical);
    audit_(companyId, 'historical_pending', historical.id, 'create', null, historical, 'before_cutover', actor);
    return success_({ historicalPending: historical, posted: false, requestId: requestId });
  }
  var rows = readTx_(companyId); var duplicate = rows.filter(function(r) { return r.requestId === requestId; })[0];
  if (duplicate) return success_({ transaction: duplicate, ledgerCash: ledger_(companyId, rows), idempotent: true, requestId: requestId });
  var amount = amount_(payload.amount); var pending = payload.syncStatus === 'pending_sync'; var tx = { id: 'TX-' + Utilities.getUuid(), companyId: companyId, transactionDate: txDate || createdAt, transactionType: type, amount: amount, purpose: text_(payload.purpose, 'purpose', 300), handlerId: text_(payload.handlerId || actor, 'handlerId', 50), cashStatus: pending ? 'pending_sync' : (type === 'advance' ? 'open' : 'settled'), actualExpense: null, returnedCash: null, receiptStatus: receiptStatus_(payload.receiptStatus) || (type === 'replenishment' ? 'not_required' : 'pending'), receiptReference: optText_(payload.receiptReference, 'receiptReference', 100), settledAt: pending ? null : (type === 'advance' ? null : createdAt), settledBy: pending ? null : (type === 'advance' ? null : actor), requestId: requestId, revision: 1, periodStatus: 'open', originalId: optText_(payload.originalId, 'originalId', 100), correctionReason: optText_(payload.correctionReason, 'correctionReason', 500), createdAt: createdAt, createdBy: actor, updatedAt: createdAt };
  append_(sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS), FORMAL_TX_HEADERS, tx); verifyWritten_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS, tx.id); audit_(companyId, 'transaction', tx.id, 'create', null, tx, null, actor);
  return success_({ transaction: tx, ledgerCash: ledger_(companyId, rows.concat([tx])), requestId: requestId });
}

var EDITABLE_TX_FIELDS = ['purpose', 'amount', 'handlerId', 'receiptStatus', 'receiptReference', 'transactionDate'];
function editTransaction_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var id = text_(payload.id, 'id'); var actor = text_(payload.actorId, 'actorId');
  var sheet = sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS);
  var tx = uniqueById_(objects_(sheet, FORMAL_TX_HEADERS), id);
  if (!tx) throw coded_('not_found', '找不到這筆交易紀錄');
  if (tx.periodStatus === 'closed') throw coded_('period_closed', '已關帳的紀錄無法修改，請改用更正紀錄處理');
  var before = Object.assign({}, tx);
  if (payload.purpose != null) tx.purpose = text_(payload.purpose, 'purpose', 300);
  if (payload.amount != null) tx.amount = amount_(payload.amount);
  if (payload.handlerId != null) tx.handlerId = text_(payload.handlerId, 'handlerId', 50);
  if (payload.receiptStatus != null) tx.receiptStatus = receiptStatus_(payload.receiptStatus) || tx.receiptStatus;
  if (payload.receiptReference != null) tx.receiptReference = optText_(payload.receiptReference, 'receiptReference', 100) || '';
  if (payload.transactionDate != null) tx.transactionDate = dateInput_(payload.transactionDate, 'transactionDate');
  tx.revision = Number(tx.revision || 1) + 1; tx.updatedAt = now_();
  update_(sheet, FORMAL_TX_HEADERS, tx);
  audit_(companyId, 'transaction', tx.id, 'edit', before, tx, (optText_(payload.reason, 'reason', 500) || '手動編輯'), actor);
  return success_({ transaction: tx, ledgerCash: ledger_(companyId, readTx_(companyId)) });
}

function voidTransaction_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var id = text_(payload.id, 'id'); var actor = text_(payload.actorId, 'actorId'); var reason = text_(payload.reason, 'reason');
  var sheet = sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS);
  var tx = uniqueById_(objects_(sheet, FORMAL_TX_HEADERS), id);
  if (!tx) throw coded_('not_found', '找不到這筆交易紀錄');
  if (tx.periodStatus === 'closed') throw coded_('period_closed', '已關帳的紀錄無法修改，請改用更正紀錄處理');
  if (tx.cashStatus === 'voided') return success_({ transaction: tx, ledgerCash: ledger_(companyId, readTx_(companyId)), idempotent: true });
  var before = Object.assign({}, tx);
  tx.cashStatus = 'voided'; tx.correctionReason = reason; tx.revision = Number(tx.revision || 1) + 1; tx.updatedAt = now_();
  update_(sheet, FORMAL_TX_HEADERS, tx);
  audit_(companyId, 'transaction', tx.id, 'void', before, tx, reason, actor);
  return success_({ transaction: tx, ledgerCash: ledger_(companyId, readTx_(companyId)) });
}

function adjustment_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var actor = text_(payload.actorId, 'actorId'); var requestId = text_(payload.requestId, 'requestId');
  var reason = text_(payload.reason, 'reason'); var direction = payload.direction === 'debit' ? 'debit' : 'credit';
  var rows = readTx_(companyId); var duplicate = rows.filter(function(r) { return r.requestId === requestId; })[0];
  if (duplicate) return success_({ transaction: duplicate, ledgerCash: ledger_(companyId, rows), idempotent: true, requestId: requestId });
  var amount = amount_(payload.amount); var createdAt = now_();
  var tx = { id: 'TX-' + Utilities.getUuid(), companyId: companyId, transactionDate: createdAt, transactionType: 'adjustment', amount: amount, purpose: '調整：' + reason, handlerId: text_(payload.handlerId || actor, 'handlerId', 50), cashStatus: 'settled', actualExpense: null, returnedCash: null, receiptStatus: 'not_required', receiptReference: null, settledAt: createdAt, settledBy: actor, requestId: requestId, revision: 1, periodStatus: 'open', originalId: null, correctionReason: reason, direction: direction, createdAt: createdAt, createdBy: actor, updatedAt: createdAt };
  append_(sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS), FORMAL_TX_HEADERS, tx); verifyWritten_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS, tx.id); audit_(companyId, 'transaction', tx.id, 'create', null, tx, reason, actor);
  return success_({ transaction: tx, ledgerCash: ledger_(companyId, rows.concat([tx])), requestId: requestId });
}

function settle_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var rows = readTx_(companyId); var tx = uniqueById_(rows, payload.id);
  if (!tx || tx.transactionType !== 'advance') throw coded_('not_found', '找不到這筆預支紀錄');
  if (tx.periodStatus === 'closed') throw coded_('period_closed', '已關帳的紀錄無法修改，請改用更正紀錄處理');
  if (tx.cashStatus === 'settled') throw coded_('already_settled', '這筆已經結清過了，請重新整理頁面後再確認');
  if (payload.revision != null && Number(payload.revision) !== Number(tx.revision)) throw coded_('revision_conflict', '這筆資料已被更新，請重新整理頁面後再結清');
  var actual = amount_(payload.actualExpense), returned = amount_(payload.returnedCash); var difference = tx.amount - actual - returned;
  if (difference !== 0) throw coded_('settlement_difference', '結清金額須平衡：預支金額 = 實際支出 + 找零帶回');
  tx.actualExpense = actual; tx.returnedCash = returned; tx.cashStatus = 'settled'; tx.receiptStatus = receiptStatus_(payload.receiptStatus) || 'pending'; tx.settledAt = now_(); tx.settledBy = text_(payload.actorId, 'actorId'); tx.revision = Number(tx.revision || 1) + 1; tx.updatedAt = now_();
  update_(sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS), FORMAL_TX_HEADERS, tx); audit_(companyId, 'transaction', tx.id, 'settle', null, tx, null, tx.settledBy);
  return success_({ transaction: tx, ledgerCash: ledger_(companyId, readTx_(companyId)) });
}

function count_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var actor = text_(payload.actorId, 'actorId'); var requestId = text_(payload.requestId, 'requestId'); var existing = objects_(countsSheet_(), FORMAL_COUNT_HEADERS).filter(function(r) { return r.requestId === requestId; })[0]; if (existing) return success_({ cashCount: existing, ledgerCash: existing.ledgerCash, idempotent: true }); var actual = amount_(payload.actualCash); var rows = readTx_(companyId); var ledger = ledger_(companyId, rows); var difference = actual - ledger;
  if (difference !== 0 && !String(payload.reason || '').trim()) throw coded_('reason_required', '盤點有差額時必須填寫原因');
  var count = { id: 'COUNT-' + Utilities.getUuid(), companyId: companyId, countedAt: now_(), countedBy: text_(payload.handlerId || actor, 'handlerId', 50), ledgerCash: ledger, actualCash: actual, difference: difference, reason: optText_(payload.reason, 'reason', 500), status: difference === 0 ? 'resolved' : 'open', createdAt: now_(), requestId: requestId, denominations: denominations_(payload.denominations) };
  append_(countsSheet_(), FORMAL_COUNT_HEADERS, count); verifyWritten_(FORMAL_SHEETS.counts, FORMAL_COUNT_HEADERS, count.id); audit_(companyId, 'cash_count', count.id, 'create', null, count, count.reason, count.countedBy);
  return success_({ cashCount: count, ledgerCash: ledger });
}

function editCount_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var id = text_(payload.id, 'id'); var actor = text_(payload.actorId, 'actorId');
  var sheet = countsSheet_(); var count = uniqueById_(objects_(sheet, FORMAL_COUNT_HEADERS).filter(function(r) { return r.companyId === companyId; }), id);
  if (!count) throw coded_('not_found', '找不到這筆盤點紀錄');
  var before = Object.assign({}, count);
  if (payload.actualCash != null) { count.actualCash = amount_(payload.actualCash); count.difference = count.actualCash - Number(count.ledgerCash || 0); count.status = count.difference === 0 ? 'resolved' : count.status; }
  if (payload.reason != null) count.reason = optText_(payload.reason, 'reason', 500) || '';
  update_(sheet, FORMAL_COUNT_HEADERS, count);
  audit_(companyId, 'cash_count', count.id, 'edit', before, count, (optText_(payload.editReason, 'editReason', 500) || '手動編輯'), actor);
  return success_({ cashCount: count });
}

function voidCount_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var id = text_(payload.id, 'id'); var actor = text_(payload.actorId, 'actorId'); var reason = text_(payload.reason, 'reason');
  var sheet = countsSheet_(); var count = uniqueById_(objects_(sheet, FORMAL_COUNT_HEADERS).filter(function(r) { return r.companyId === companyId; }), id);
  if (!count) throw coded_('not_found', '找不到這筆盤點紀錄');
  if (count.status === 'voided') return success_({ cashCount: count, idempotent: true });
  var before = Object.assign({}, count);
  var priorReason = safeReasonText_(count.reason);
  count.status = 'voided'; count.reason = priorReason + (priorReason ? '｜' : '') + '刪除原因：' + reason;
  update_(sheet, FORMAL_COUNT_HEADERS, count);
  audit_(companyId, 'cash_count', count.id, 'void', before, count, reason, actor);
  return success_({ cashCount: count });
}

function correction_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var originalId = text_(payload.originalId, 'originalId'); var reason = text_(payload.reason, 'reason');
  var original = uniqueById_(readTx_(companyId), originalId); if (!original) throw coded_('not_found', '找不到原始紀錄');
  if (original.periodStatus !== 'closed') throw coded_('period_not_closed', '只有月結後才能建立更正紀錄');
  var corrected = create_(Object.assign({}, payload, { purpose: '更正：' + original.purpose, amount: payload.amount, originalId: originalId, correctionReason: reason, transactionDate: now_(), direction: payload.direction || 'credit' }), 'adjustment');
  return corrected;
}

function closePeriod_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var actor = text_(payload.actorId, 'actorId'); var period = periodInput_(payload.period); var rows = readTx_(companyId); var changed = 0;
  rows.forEach(function(tx) { if (String(tx.transactionDate).slice(0, 7) === period && tx.periodStatus !== 'closed') { tx.periodStatus = 'closed'; tx.updatedAt = now_(); update_(sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS), FORMAL_TX_HEADERS, tx); audit_(companyId, 'period', period, 'close', { id: tx.id, periodStatus: 'open' }, { id: tx.id, periodStatus: 'closed' }, 'month_close', actor); changed += 1; } });
  return success_({ companyId: companyId, period: period, closedRecords: changed });
}

function ledger_(companyId, rows) { var total = company_(companyId).openingCash; rows.forEach(function(r) { if (r.cashStatus === 'voided' || r.cashStatus === 'pending_sync') return; if (r.transactionType === 'replenishment') total += r.amount; if (r.transactionType === 'direct_expense') total -= r.amount; if (r.transactionType === 'adjustment') total += (r.direction === 'debit' ? -1 : 1) * Number(r.amount || 0); if (r.transactionType === 'advance') { total -= r.amount; if (r.cashStatus === 'settled') total += Number(r.returnedCash || 0); } }); return total; }
function records_(payload) {
  var companyId = requireCompanyId_(payload.companyId);
  var transactions = readTx_(companyId);
  var counts = readCounts_(companyId).map(function(count) {
    return {
      id: count.id, companyId: companyId, transactionType: 'cash_count', transactionDate: count.countedAt,
      amount: Number(count.difference || 0), purpose: safeReasonText_(count.reason) || '現金盤點', handlerId: count.countedBy,
      cashStatus: count.status === 'resolved' ? 'settled' : count.status === 'voided' ? 'voided' : 'discrepancy_pending', actualCash: count.actualCash,
      ledgerCash: count.ledgerCash, createdAt: count.createdAt, updatedAt: count.createdAt
    };
  });
  return transactions.concat(counts).sort(function(a, b) { return String(b.updatedAt || b.createdAt || b.transactionDate).localeCompare(String(a.updatedAt || a.createdAt || a.transactionDate)); });
}

function resolveCount_(payload) {
  var companyId = requireCompanyId_(payload.companyId); var id = text_(payload.id, 'id'); var resolution = text_(payload.reason, 'reason'); var actor = text_(payload.actorId, 'actorId');
  var sheet = countsSheet_(); var count = uniqueById_(objects_(sheet, FORMAL_COUNT_HEADERS).filter(function(r) { return r.companyId === companyId; }), id);
  if (!count) throw coded_('not_found', '找不到這筆盤點紀錄');
  if (count.status === 'resolved') return success_({ cashCount: count, idempotent: true });
  var before = Object.assign({}, count); count.status = 'resolved'; var priorReason = safeReasonText_(count.reason); count.reason = priorReason + (priorReason ? '｜' : '') + '處理結論：' + resolution;
  update_(sheet, FORMAL_COUNT_HEADERS, count); audit_(companyId, 'cash_count', count.id, 'resolve', before, count, resolution, actor);
  return success_({ cashCount: count });
}
function getAudit_(payload) { var companyId = requireCompanyId_(payload.companyId); return objects_(sheet_(FORMAL_SHEETS.audit, FORMAL_AUDIT_HEADERS), FORMAL_AUDIT_HEADERS).filter(function(r) { return r.companyId === companyId; }); }
function handlers_() { return objects_(sheet_(FORMAL_SHEETS.handlers, FORMAL_HANDLER_HEADERS), FORMAL_HANDLER_HEADERS).filter(function(r) { return safeReasonText_(r.name) && String(r.status || '').trim() !== '停用'; }).map(function(r) { return safeReasonText_(r.name); }); }
var FORMAL_TX_TEXT_FIELDS = ['purpose', 'handlerId', 'receiptReference', 'correctionReason', 'settledBy', 'createdBy'];
function readTx_(companyId) {
  return objects_(sheet_(FORMAL_SHEETS[companyId], FORMAL_TX_HEADERS), FORMAL_TX_HEADERS).filter(function(r) { return r.companyId === companyId; }).map(function(r) {
    FORMAL_TX_TEXT_FIELDS.forEach(function(field) { if (r[field] instanceof Date) r[field] = Utilities.formatDate(r[field], 'Asia/Taipei', 'yyyy/MM/dd'); });
    return r;
  });
}
function readCounts_(companyId) { return objects_(countsSheet_(), FORMAL_COUNT_HEADERS).filter(function(r) { return r.companyId === companyId; }).map(function(r) { if (r.reason instanceof Date) r.reason = Utilities.formatDate(r.reason, 'Asia/Taipei', 'yyyy/MM/dd'); return r; }); }
function countsSheet_() { var sheet = sheet_(FORMAL_SHEETS.counts, FORMAL_COUNT_HEADERS); var reasonCol = FORMAL_COUNT_HEADERS.indexOf('reason') + 1; sheet.getRange(1, reasonCol, Math.max(sheet.getMaxRows(), 2), 1).setNumberFormat('@'); return sheet; }
function verifyWritten_(sheetName, headers, id) { var sheet = sheet_(sheetName, headers); var found = objects_(sheet, headers).some(function(r) { return String(r.id) === String(id); }); if (!found) throw coded_('write_verification_failed', '寫入後找不到這筆紀錄，請重新操作或聯絡管理者'); }
function readOpening_() { return objects_(sheet_(FORMAL_SHEETS.opening, ['cutoverAt', 'companyId', 'companyName', 'openingCash', 'source', 'includeInIncome', 'includeInExpense', 'createdAt']), ['cutoverAt', 'companyId', 'companyName', 'openingCash', 'source', 'includeInIncome', 'includeInExpense', 'createdAt']); }
function company_(id) { return FORMAL_COMPANIES[requireCompanyId_(id)]; }
function requireCompanyId_(id) { if (!FORMAL_COMPANIES[id]) throw coded_('invalid_company', '找不到這間公司'); return id; }
function requireFormalApiKey_(payload) { var expected = PropertiesService.getScriptProperties().getProperty(FORMAL_API_KEY_PROPERTY); if (!expected) throw coded_('formal_api_key_not_configured', 'Set FORMAL_API_KEY in Script Properties'); if (!payload || String(payload.formalApiKey || '') !== expected) throw coded_('unauthorized_formal_request', 'Invalid formal backend credential'); }
function sheet_(name, headers) { var sheet = spreadsheet_().getSheetByName(name); if (!sheet) throw new Error('Missing V2 sheet: ' + name); if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, headers.length).setValues([headers]); return sheet; }
function header_(sheet, labels) { sheet.getRange(1, 1, 1, labels.length).setValues([labels]); }
function spreadsheet_() { var id = PropertiesService.getScriptProperties().getProperty(FORMAL_SPREADSHEET_PROPERTY); if (!id) throw coded_('not_configured', 'FORMAL_SPREADSHEET_ID is not configured'); return SpreadsheetApp.openById(id); }
function append_(sheet, headers, obj) { sheet.appendRow(headers.map(function(h) { return obj[h] == null ? '' : typeof obj[h] === 'object' ? JSON.stringify(obj[h]) : safeCell_(obj[h]); })); }
function update_(sheet, headers, obj) { var rows = sheet.getDataRange().getValues(); for (var i = 1; i < rows.length; i += 1) if (String(rows[i][0]) === String(obj.id)) { sheet.getRange(i + 1, 1, 1, headers.length).setValues([headers.map(function(h) { return obj[h] == null ? '' : safeCell_(obj[h]); })]); return; } throw new Error('Record disappeared'); }
function objects_(sheet, headers) { if (sheet.getLastRow() < 2) return []; return sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues().map(function(row) { var o = {}; headers.forEach(function(h, i) { o[h] = row[i]; }); return o; }); }
function audit_(companyId, type, entityId, action, before, after, reason, actor) { append_(sheet_(FORMAL_SHEETS.audit, FORMAL_AUDIT_HEADERS), FORMAL_AUDIT_HEADERS, { id: 'AUD-' + Utilities.getUuid(), companyId: companyId, entityType: type, entityId: entityId, action: action, before: before, after: after, reason: reason, actorId: actor, createdAt: now_() }); }
// 同一個編號出現在多列時，只更新其中一列會讓另一列留下殘影（例如「待補收據」永遠清不掉）。
// 遇到這種情況一律拒絕，請使用者先在試算表整理重複的紀錄。
function uniqueById_(rows, id) {
  var matches = rows.filter(function(r) { return String(r.id) === String(id); });
  if (matches.length > 1) throw coded_('duplicate_id', '帳本中有 ' + matches.length + ' 筆紀錄使用相同的編號，為避免只更新到其中一筆，請先到試算表整理重複的紀錄，再回來操作');
  return matches[0];
}
var FORMAL_MAX_AMOUNT = 9999999; // 與前端相同：後端不能比畫面寬鬆
function amount_(v) { if (v === null || v === undefined || v === '') throw coded_('validation_error', '金額為必填'); var n = Number(v); if (!Number.isInteger(n) || n < 0) throw coded_('validation_error', '金額必須是不小於 0 的整數'); if (n > FORMAL_MAX_AMOUNT) throw coded_('validation_error', '金額不可超過 ' + FORMAL_MAX_AMOUNT); return n; }

// 試算表會把開頭是 = + - @（或定位字元、換行）的文字當成公式執行。在前面加一個單引號，讓它維持純文字。
function safeCell_(v) { return typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v; }
var FORMAL_RECEIPT_STATUSES = ['not_required', 'pending', 'submitted', 'verified', 'rejected'];
function receiptStatus_(v) { if (v == null || v === '') return null; if (FORMAL_RECEIPT_STATUSES.indexOf(String(v)) === -1) throw coded_('validation_error', '收據狀態不正確'); return String(v); }
// 日期必須是 YYYY-MM-DD（或完整的 ISO 時間），而且不能晚於台北時間的今天。
function dateInput_(v, name) {
  var s = String(v == null ? '' : v).trim();
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(s) || isNaN(new Date(s).getTime())) throw coded_('validation_error', '日期格式不正確，請使用 YYYY-MM-DD');
  if (s.slice(0, 10) > Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd')) throw coded_('validation_error', '日期不可晚於今天');
  return s;
}
function periodInput_(v) { var s = String(v == null ? '' : v).trim(); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw coded_('validation_error', '月份格式不正確，請使用 YYYY-MM'); return s; }
// 選填的自由文字：沒填回傳 null；填了就限制長度。
function optText_(v, name, max) { if (v == null || String(v).trim() === '') return null; var s = String(v).trim(); if (s.length > (max || 500)) throw coded_('validation_error', name + ' 過長（上限 ' + (max || 500) + ' 字）'); return s; }
// 盤點面額明細：只收「面額 → 數量」，數量是 0 到 100000 的整數，最多 20 種面額。
function denominations_(v) {
  if (v == null || v === '') return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw coded_('validation_error', '面額明細格式不正確');
  var keys = Object.keys(v); if (keys.length > 20) throw coded_('validation_error', '面額明細過多');
  var out = {}; keys.forEach(function(k) { var n = Number(v[k]); if (!/^\d{1,5}$/.test(k) || !Number.isInteger(n) || n < 0 || n > 100000) throw coded_('validation_error', '面額明細內容不正確'); out[k] = n; });
  return out;
}
// Sheets silently reinterprets a text cell as a date if it ever looked date-like, so
// getValues() can hand back a Date object where a plain reason string was written.
// Treat that as "no reason on file" instead of leaking Date#toString() into the UI.
function safeReasonText_(v) { return v instanceof Date ? '' : String(v || '').trim(); }
function text_(v, name, max) { if (!String(v || '').trim()) throw coded_('validation_error', name + ' is required'); var s = String(v).trim(); if (s.length > (max || 500)) throw coded_('validation_error', name + ' 過長（上限 ' + (max || 500) + ' 字）'); return s; }
function now_() { return new Date().toISOString(); }
function coded_(code, message) { var e = new Error(message); e.code = code; return e; }
function success_(data) { data.success = true; data.apiVersion = FORMAL_API_VERSION; return data; }
function failure_(e) { return { success: false, apiVersion: FORMAL_API_VERSION, error: { code: e.code || 'server_error', message: e.message || String(e) } }; }
function json_(data) { return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON); }
