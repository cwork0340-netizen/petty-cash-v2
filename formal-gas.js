/**
 * Formal V2 Apps Script proxy.
 *
 * The browser never receives the Apps Script credential.  This function is
 * deployed only in the separate formal Vercel project.
 */
'use strict';

const API_VERSION = 'formal-v2-2026-08-12';
const ALLOWED_ACTIONS = new Set(['initializeFormalDatabase', 'getHomeData', 'getRecords', 'getAudit', 'getHandlers', 'addOpening', 'closePeriod', 'addAdvance', 'settleAdvance', 'addDirectExpense', 'addReplenishment', 'addCount', 'resolveCount', 'confirmSync', 'createCorrection', 'editTransaction', 'editCount', 'addAdjustment', 'voidTransaction', 'voidCount']);

module.exports = async function formalGasProxy(req, res) {
  if (process.env.V2_FORMAL_ACCESS_ENABLED !== 'true') return reply(res, 503, { error: error('formal_access_not_enabled', 'Formal access is not enabled yet') });
  if (req.method !== 'GET' && req.method !== 'POST') return reply(res, 405, { error: error('method_not_allowed', 'Only GET and POST are supported') });
  const blockedRequest = guardRequest(req);
  if (blockedRequest) return reply(res, blockedRequest.status, { error: blockedRequest.error });
  const target = process.env.V2_FORMAL_GAS_URL;
  const formalApiKey = process.env.V2_FORMAL_GAS_KEY;
  if (!target || !formalApiKey) return reply(res, 503, { error: error('formal_backend_not_configured', 'Formal backend has not been configured') });
  let payload;
  try { payload = Object.assign(readPayload(req), { formalApiKey: formalApiKey }); }
  catch (parseError) { return reply(res, 400, { error: error('invalid_json', parseError.message) }); }
  if (!ALLOWED_ACTIONS.has(typeof payload.action === 'string' ? payload.action : '')) return reply(res, 400, { error: error('invalid_action', 'Unsupported formal API action') });
  let upstream;
  try {
    const url = new URL(target);
    if (req.method === 'GET') Object.keys(payload).forEach((key) => { if (payload[key] != null) url.searchParams.set(key, String(payload[key])); });
    upstream = await fetch(url, { method: req.method, headers: { Accept: 'application/json', ...(req.method === 'POST' ? { 'Content-Type': 'application/json' } : {}) }, body: req.method === 'POST' ? JSON.stringify(payload) : undefined, signal: AbortSignal.timeout(25000) });
  } catch (networkError) { return reply(res, 502, { error: error('formal_backend_unavailable', 'The formal backend could not be reached') }); }
  let data;
  try { data = await upstream.json(); }
  catch (parseError) { return reply(res, 502, { error: error('formal_backend_invalid_response', 'The formal backend did not return JSON') }); }
  if (!data || typeof data !== 'object' || typeof data.success !== 'boolean') return reply(res, 502, { error: error('formal_backend_invalid_response', 'The formal backend returned an invalid response contract') });
  return reply(res, upstream.ok ? 200 : 502, Object.assign({}, data, { success: data.success, apiVersion: API_VERSION }));
};
// 防止「跨站偽造請求」：來自別的網站的請求、用網址（GET）寫入、或非 JSON 格式的寫入，一律拒絕。
const READ_ACTIONS = new Set(['getHomeData', 'getRecords', 'getAudit', 'getHandlers']);
function guardRequest(req) {
  const h = req.headers || {};
  const blocked = (status, code, message) => ({ status: status, error: error(code, message) });
  const site = String(h['sec-fetch-site'] || '');
  if (site && site !== 'same-origin' && site !== 'none') return blocked(403, 'cross_site_request_blocked', 'Cross-site requests are not allowed');
  if (h.origin) {
    const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim().toLowerCase();
    let originHost = '';
    try { originHost = new URL(String(h.origin)).host.toLowerCase(); } catch (_) { originHost = ''; }
    if (!host || originHost !== host) return blocked(403, 'cross_site_request_blocked', 'Cross-site requests are not allowed');
  }
  if (req.method === 'GET') {
    if (!READ_ACTIONS.has(String((req.query || {}).action || ''))) return blocked(405, 'method_not_allowed', 'This action requires POST');
  } else if (!/^application\/json\b/i.test(String(h['content-type'] || ''))) {
    return blocked(415, 'unsupported_media_type', 'Requests must be application/json');
  }
  return null;
}

function readPayload(req) { if (req.method === 'GET') return Object.assign({}, req.query || {}); if (typeof req.body === 'string') return JSON.parse(req.body); return req.body && typeof req.body === 'object' ? req.body : {}; }
function error(code, message) { return { code: code, message: message }; }
function reply(res, status, data) { return res.status(status).json(Object.assign({ success: false, apiVersion: API_VERSION }, data, { apiVersion: API_VERSION })); }
