import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const headers = { entries: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }] };
const webhook = trigger({ type: 'n8n-nodes-base.webhook', version: 2.1, config: { name: 'POST /portal-v1/events/create', position: [180, 220], parameters: { httpMethod: 'POST', path: 'portal-v1/events/create', authentication: 'none', responseMode: 'responseNode', options: { allowedOrigins: 'https://portal-warga.vercel.app,http://localhost:5173,http://127.0.0.1:5173', ignoreBots: true } } } });
const extract = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Extract App Token and Payload', position: [460, 220], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `
const input = $input.first()?.json ?? {}; const body = input.body ?? {}; const h = input.headers ?? {}; const now = new Date().toISOString(); const requestId = h['x-request-id'] || h['X-Request-Id'] || body.request_id || 'events_create_' + Date.now(); const m = String(h['x-portal-authorization'] || h['X-Portal-Authorization'] || h.authorization || h.Authorization || '').match(/^Bearer\\s+(.+)$/i); const fail = (statusCode, code, message, details = {}) => ({ statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } });
if (!m?.[1]) return [{ json: { valid: false, ...fail(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan.') } }]; return [{ json: { valid: true, token: m[1].trim(), body, request_id: requestId, timestamp: now } }];` } }, output: [{ valid: true, token: 'jwt', request_id: 'events_create_sample' }] });
const tokenOk = ifElse({ version: 2.3, config: { name: 'Token Present?', position: [720, 220], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ leftValue: expr('{{ $json.valid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }], combinator: 'and' } } }, output: [{ valid: true }] });
const jwt = node({ type: 'n8n-nodes-base.jwt', version: 1, config: { name: 'Verify App JWT', position: [1000, 100], onError: 'continueRegularOutput', parameters: { operation: 'verify', token: expr('{{ $json.token }}'), options: { complete: false, ignoreExpiration: false, ignoreNotBefore: false, clockTolerance: 30, algorithm: 'HS256' } }, credentials: { jwtAuth: newCredential('PV App JWT') } } });
const profile = node({ type: 'n8n-nodes-base.supabase', version: 1, config: { name: 'Fetch Actor Profile', position: [1280, 100], alwaysOutputData: true, parameters: { resource: 'row', operation: 'getAll', tableId: 'profiles', returnAll: false, limit: 1, filterType: 'manual', matchType: 'allFilters', filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.payload ? $json.payload.sub : $json.sub }}') }] } }, credentials: { supabaseApi: newCredential('PV Supabase Service Role') } } });
const authorize = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Authorize Admin and Validate Event', position: [1560, 100], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `
const p = $input.first()?.json ?? {};
const req = $items('Extract App Token and Payload', 0, 0)?.[0]?.json ?? {};
const jwt = $items('Verify App JWT', 0, 0)?.[0]?.json ?? {};
const payload = jwt.payload && typeof jwt.payload === 'object' ? jwt.payload : jwt;
const now = new Date().toISOString();
const id = req.request_id || 'events_create_' + Date.now();
const fail = (statusCode, code, message, details = {}) => ({ authorized: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: id, timestamp: now } } });
const b = req.body || {};
const required = ['event_code', 'title', 'event_date'];
const missing = required.filter((k) => typeof b[k] !== 'string' || !b[k].trim());
if (payload.iss !== 'portal-palm-village' || payload.aud !== 'portal-palm-village-web' || !payload.sub) return [{ json: fail(401, 'INVALID_TOKEN', 'Sesi tidak valid.') }];
if (!p.id || p.is_active !== true || p.approval_status !== 'approved') return [{ json: fail(403, 'FORBIDDEN', 'Akun belum dapat mengakses endpoint ini.') }];
if (p.role !== 'admin' && p.role !== 'bendahara') return [{ json: fail(403, 'FORBIDDEN_ROLE', 'Hanya Admin atau Bendahara yang dapat mengelola master event.') }];
if (missing.length) return [{ json: fail(400, 'VALIDATION_ERROR', 'event_code, title, dan event_date wajib diisi.', { fields: missing }) }];
const start = Date.parse(b.event_date);
const end = b.end_date ? Date.parse(b.end_date) : null;
if (Number.isNaN(start) || (end !== null && Number.isNaN(end)) || (end !== null && end < start)) return [{ json: fail(400, 'VALIDATION_ERROR', 'Tanggal event tidak valid.') }];
const hasHouseTarget = Boolean(b.has_house_target);
let houseTargetAmount = null;
if (hasHouseTarget) {
  const rawAmt = b.house_target_amount;
  const parsedAmt = (rawAmt === undefined || rawAmt === null || String(rawAmt).trim() === '') ? 0 : Number(rawAmt);
  if (!Number.isFinite(parsedAmt) || parsedAmt < 0) return [{ json: fail(400, 'VALIDATION_ERROR', 'Nominal target per rumah tidak valid.', { field: 'house_target_amount' }) }];
  houseTargetAmount = parsedAmt;
}
const isFinanceViewableByWarga = Boolean(b.is_finance_viewable_by_warga);
const docUrl = typeof b.documentation_url === 'string' && b.documentation_url.trim() ? b.documentation_url.trim() : null;
return [{ json: { authorized: true, request_id: id, actor: { id: p.id, email: p.email ?? null }, body: { event_code: b.event_code.trim(), title: b.title.trim(), description: b.description ?? null, event_date: b.event_date, end_date: b.end_date ?? null, location: b.location ?? null, documentation_url: docUrl, status: b.status || 'active', has_house_target: hasHouseTarget, house_target_amount: houseTargetAmount, is_finance_viewable_by_warga: isFinanceViewableByWarga } } }];` } }, output: [{ authorized: true, request_id: 'events_create_sample', actor: { id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.com' }, body: { event_code: 'EVT-SAMPLE', title: 'Sample', event_date: '2026-08-01T00:00:00.000Z', status: 'active', has_house_target: false, house_target_amount: null, is_finance_viewable_by_warga: false } }] });
const allowed = ifElse({ version: 2.3, config: { name: 'Admin Authorized?', position: [1840, 100], parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ leftValue: expr('{{ $json.authorized }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }], combinator: 'and' } } }, output: [{ authorized: true }] });
const create = node({ type: 'n8n-nodes-base.supabase', version: 1, config: { name: 'Create Event', position: [2120, 20], onError: 'continueErrorOutput', parameters: { resource: 'row', operation: 'create', tableId: 'events', dataToSend: 'defineBelow', fieldsUi: { fieldValues: [{ fieldId: 'event_code', fieldValue: expr("{{ $json.body.event_code }}") }, { fieldId: 'title', fieldValue: expr("{{ $json.body.title }}") }, { fieldId: 'description', fieldValue: expr("{{ $json.body.description }}") }, { fieldId: 'event_date', fieldValue: expr("{{ $json.body.event_date }}") }, { fieldId: 'end_date', fieldValue: expr("{{ $json.body.end_date }}") }, { fieldId: 'location', fieldValue: expr("{{ $json.body.location }}") }, { fieldId: 'documentation_url', fieldValue: expr("{{ $json.body.documentation_url }}") }, { fieldId: 'status', fieldValue: expr("{{ $json.body.status }}") }, { fieldId: 'has_house_target', fieldValue: expr("{{ $json.body.has_house_target }}") }, { fieldId: 'house_target_amount', fieldValue: expr("{{ $json.body.house_target_amount }}") }, { fieldId: 'is_finance_viewable_by_warga', fieldValue: expr("{{ $json.body.is_finance_viewable_by_warga }}") }, { fieldId: 'created_by', fieldValue: expr("{{ $json.actor.id }}") }] } }, credentials: { supabaseApi: newCredential('PV Supabase Service Role') } } });
const createFailed = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Build Create Event Error', position: [2400, 240], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `const err=$input.first()?.json?.error ?? $input.first()?.json ?? {}; const ctx=$items('Authorize Admin and Validate Event',0,0)?.[0]?.json ?? {}; const raw=String(err.message ?? err.description ?? err.error ?? 'Event gagal dibuat.'); const duplicate=/duplicate|unique|idx_events_event_code/i.test(raw); const statusCode=duplicate?409:400; return[{json:{statusCode,response:{ok:false,data:null,error:{code:duplicate?'DUPLICATE_EVENT_CODE':'EVENT_CREATE_FAILED',message:duplicate?'Kode event sudah digunakan.':raw,details:err},meta:{request_id:ctx.request_id ?? 'events_create_'+Date.now(),timestamp:new Date().toISOString()}}}}];` } } });
const buildAudit = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Build Event Create Audit', position: [2400, 20], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `const event = $input.first()?.json ?? {}; const ctx = $items('Authorize Admin and Validate Event', 0, 0)?.[0]?.json ?? {}; return [{ json: { created_event: event, request_id: ctx.request_id, audit: { actor_id: ctx.actor?.id ?? null, actor_email: ctx.actor?.email ?? null, action: 'event.create', entity_type: 'event', entity_id: event.id, metadata: { event_code: event.event_code, title: event.title, has_house_target: event.has_house_target, house_target_amount: event.house_target_amount, is_finance_viewable_by_warga: event.is_finance_viewable_by_warga } } } }];` } } });
const audit = node({
  type: 'n8n-nodes-base.supabase', version: 1,
  config: {
    name: 'Audit Event Create', position: [2680, 20], onError: 'continueRegularOutput',
    parameters: {
      resource: 'row', operation: 'create', tableId: 'audit_logs', dataToSend: 'defineBelow',
      fieldsUi: { fieldValues: [
        { fieldId: 'actor_id', fieldValue: expr('{{ $json.audit.actor_id }}') },
        { fieldId: 'actor_email', fieldValue: expr('{{ $json.audit.actor_email }}') },
        { fieldId: 'action', fieldValue: 'event.create' },
        { fieldId: 'entity_type', fieldValue: 'event' },
        { fieldId: 'entity_id', fieldValue: expr('{{ $json.audit.entity_id }}') },
        { fieldId: 'metadata', fieldValue: expr('{{ $json.audit.metadata }}') },
      ] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});
const response = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Build Create Response', position: [2960, 20], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `const audit = $input.first()?.json ?? {}; const ctx = $items('Build Event Create Audit', 0, 0)?.[0]?.json ?? {}; return [{ json: { statusCode: 201, response: { ok: true, data: { event: ctx.created_event, audit_id: audit.id ?? null }, error: null, meta: { request_id: ctx.request_id, timestamp: new Date().toISOString() } } } }];` } } });
const respond = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.5, config: { name: 'Respond Create Event', position: [3240, 20], parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: headers } } } });
const respondError = node({ type: 'n8n-nodes-base.respondToWebhook', version: 1.5, config: { name: 'Respond Create Error', position: [2120, 240], parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: headers } } } });

export default workflow('pv-api-events-create', 'PV API - Events Create').add(webhook).to(extract).to(tokenOk.onTrue(jwt.to(profile).to(authorize).to(allowed.onTrue(create.to(buildAudit).to(audit).to(response).to(respond).onError(createFailed.to(respondError))).onFalse(respondError))).onFalse(respondError));
