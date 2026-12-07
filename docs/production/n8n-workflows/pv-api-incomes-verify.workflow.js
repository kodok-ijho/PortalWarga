import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const jsonHeaders = {
  entries: [
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
    { name: 'Cache-Control', value: 'no-store' },
  ],
};

const webhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'POST /portal-v1/incomes/verify',
    position: [180, 220],
    parameters: {
      httpMethod: 'POST',
      path: 'portal-v1/incomes/verify',
      authentication: 'none',
      responseMode: 'responseNode',
      options: {
        allowedOrigins: 'https://portal-warga.vercel.app,http://localhost:5173,http://127.0.0.1:5173',
        ignoreBots: true,
      },
    },
  },
});

const extract = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Extract App Token',
    position: [460, 220],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const x = $input.first()?.json ?? {};
const b = x.body ?? {};
const h = x.headers ?? {};
const now = new Date().toISOString();
const request_id = h['x-request-id'] || h['X-Request-Id'] || b.request_id || 'incomes_verify_' + Date.now();
const m = String(h['x-portal-authorization'] || h['X-Portal-Authorization'] || h.authorization || h.Authorization || '').match(/^Bearer\\s+(.+)$/i);
const fail = (statusCode, code, message, details = {}) => ({ statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id, timestamp: now } } });
if (!m?.[1]) return [{ json: { valid: false, ...fail(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan.') } }];
return [{ json: { valid: true, token: m[1].trim(), body: b, request_id } }];`,
    },
  },
});

const tokenOk = ifElse({
  version: 2.3,
  config: {
    name: 'Token Present?',
    position: [720, 220],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.valid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const jwt = node({
  type: 'n8n-nodes-base.jwt',
  version: 1,
  config: {
    name: 'Verify App JWT',
    position: [1000, 100],
    onError: 'continueRegularOutput',
    parameters: {
      operation: 'verify',
      token: expr('{{ $json.token }}'),
      options: { complete: false, ignoreExpiration: false, ignoreNotBefore: false, clockTolerance: 30, algorithm: 'HS256' },
    },
    credentials: { jwtAuth: newCredential('PV App JWT') },
  },
});

const profileNode = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Actor Profile',
    position: [1280, 100],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'profiles',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.sub }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const validate = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Validate Token and Request',
    position: [1560, 100],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const p = $input.first()?.json ?? {};
const r = $items('Extract App Token', 0, 0)?.[0]?.json ?? {};
const j = $items('Verify App JWT', 0, 0)?.[0]?.json ?? {};
const q = j.payload && typeof j.payload === 'object' ? j.payload : j;
const now = new Date().toISOString();
const id = r.request_id || 'incomes_verify_' + Date.now();
const fail = (statusCode, code, message, details = {}) => ({ allowed: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: id, timestamp: now } } });
if (q.iss !== 'portal-palm-village' || !(Array.isArray(q.aud) ? q.aud.includes('portal-palm-village-web') : q.aud === 'portal-palm-village-web') || !q.sub) {
  return [{ json: fail(401, 'INVALID_TOKEN', 'Sesi tidak valid.') }];
}
if (!p.id || p.is_active !== true || p.approval_status !== 'approved') {
  return [{ json: fail(403, 'FORBIDDEN', 'Akun belum dapat mengakses endpoint ini.') }];
}
const b = r.body ?? {};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const income_id = String(b.income_id || b.id || '').trim();
if (!uuid.test(income_id)) {
  return [{ json: fail(400, 'VALIDATION_ERROR', 'income_id harus berupa UUID valid.', { field: 'income_id' }) }];
}
const decision = String(b.decision || '').trim().toLowerCase();
if (!['approve', 'reject'].includes(decision)) {
  return [{ json: fail(400, 'VALIDATION_ERROR', 'decision harus approve atau reject.', { field: 'decision' }) }];
}
const note = String(b.note || b.verification_note || '').trim();
const reason = String(b.reason || b.rejection_reason || '').trim();
if (decision === 'reject' && !reason) {
  return [{ json: fail(400, 'VALIDATION_ERROR', 'Alasan penolakan wajib diisi.', { field: 'reason' }) }];
}
return [{ json: { allowed: true, income_id, decision, note, reason, actor: { id: p.id, email: p.email, full_name: p.full_name, role: p.role }, request_id: id } }];`,
    },
  },
});

const allowed = ifElse({
  version: 2.3,
  config: {
    name: 'Request Allowed?',
    position: [1840, 100],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.allowed }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const fetchIncome = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Target Income',
    position: [2120, 20],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'non_ipl_incomes',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.income_id }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchAssignments = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Actor Assignments',
    position: [2400, 20],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'event_members',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'profile_id', condition: 'eq', keyValue: expr('{{ $items("Validate Token and Request", 0, 0)[0].json.actor.id }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchEvent = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Event',
    position: [2680, 20],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'events',
      returnAll: true,
      filterType: 'none',
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const prepareVerify = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare Verification Update',
    position: [2960, 20],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ctx = $items('Validate Token and Request', 0, 0)?.[0]?.json ?? {};
const income = $items('Fetch Target Income', 0, 0)?.[0]?.json ?? {};
const assignments = $items('Fetch Actor Assignments', 0, 0).map(i => i.json || {}).filter(a => a.id && !a.revoked_at && a.assignment_role === 'event_treasurer');
const events = $items('Fetch Event', 0, 0).map(i => i.json || {}).filter(e => e.id);
const now = new Date().toISOString();
const fail = (statusCode, code, message, details = {}) => ({ ready: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: ctx.request_id, timestamp: now } } });
if (!income.id || income.deleted_at) {
  return [{ json: fail(404, 'NOT_FOUND', 'Transaksi pemasukan tidak ditemukan atau sudah dihapus.') }];
}
const isGlobalVerifier = ctx.actor?.role === 'admin' || ctx.actor?.role === 'bendahara';
const isEventTreasurer = income.scope === 'event' && assignments.some(a => a.event_id === income.event_id);
if (income.scope === 'general' && !isGlobalVerifier) {
  return [{ json: fail(403, 'FORBIDDEN', 'Hanya Bendahara Perumahan atau Admin yang dapat memverifikasi pemasukan kas umum.') }];
}
if (income.scope === 'event' && !isGlobalVerifier && !isEventTreasurer) {
  return [{ json: fail(403, 'FORBIDDEN', 'Hanya Bendahara Event acara tersebut, Bendahara Perumahan, atau Admin yang dapat memverifikasi pembayaran ini.') }];
}
if (income.scope === 'event') {
  const ev = events.find(e => e.id === income.event_id && !e.deleted_at);
  if (!ev || !['active', 'completed'].includes(ev.status)) {
    return [{ json: fail(400, 'INVALID_STATUS', 'Event tidak aktif/dibatalkan sehingga verifikasi tidak dapat dilakukan.') }];
  }
}
const currentStatus = income.status || (String(income.description || '').includes('[STATUS:pending_verification]') ? 'pending_verification' : 'verified');
if (currentStatus !== 'pending_verification') {
  return [{ json: fail(409, 'INVALID_STATUS', 'Status transaksi sedang tidak menunggu verifikasi.', { current_status: currentStatus }) }];
}
const isApprove = ctx.decision === 'approve';
const cleanDescription = String(income.description || '').replace(/\\[STATUS:[^\\]]+\\]\\s*/g, '').replace(/\\[REASON:[^\\]]+\\]\\s*/g, '').trim() || null;
const update = {
  status: isApprove ? 'verified' : 'rejected',
  verified_by: ctx.actor.id,
  verified_at: now,
  paid_at: isApprove ? (income.paid_at || now) : income.paid_at || null,
  verification_note: isApprove ? (ctx.note || 'Diverifikasi manual') : (ctx.note || null),
  rejection_reason: isApprove ? null : ctx.reason,
  description: cleanDescription,
};
return [{ json: { ready: true, income_id: income.id, decision: ctx.decision, update, actor: ctx.actor, request_id: ctx.request_id, before: income } }];`,
    },
  },
});

const verifyReady = ifElse({
  version: 2.3,
  config: {
    name: 'Verify Ready?',
    position: [3240, 20],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.ready }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const updateIncome = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Update Income Verification',
    position: [3520, -60],
    parameters: {
      resource: 'row',
      operation: 'update',
      tableId: 'non_ipl_incomes',
      filterType: 'manual',
      matchType: 'allFilters',
      filters: {
        conditions: [
          { keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.income_id }}') },
          { keyName: 'status', condition: 'eq', keyValue: 'pending_verification' },
        ],
      },
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'status', fieldValue: expr('{{ $json.update.status }}') },
          { fieldId: 'verified_by', fieldValue: expr('{{ $json.update.verified_by }}') },
          { fieldId: 'verified_at', fieldValue: expr('{{ $json.update.verified_at }}') },
          { fieldId: 'paid_at', fieldValue: expr('{{ $json.update.paid_at }}') },
          { fieldId: 'verification_note', fieldValue: expr('{{ $json.update.verification_note }}') },
          { fieldId: 'rejection_reason', fieldValue: expr('{{ $json.update.rejection_reason }}') },
          { fieldId: 'description', fieldValue: expr('{{ $json.update.description }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildAudit = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Verify Audit',
    position: [3800, -60],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const income = $input.first()?.json ?? {};
const ctx = $items('Prepare Verification Update', 0, 0)?.[0]?.json ?? {};
if (!income.id || income.status !== ctx.update?.status) {
  return [{ json: { conflict: true, statusCode: 409, response: { ok: false, data: null, error: { code: 'INVALID_STATUS', message: 'Status transaksi sudah berubah sebelum diproses.', details: {} }, meta: { request_id: ctx.request_id, timestamp: new Date().toISOString() } } } }];
}
const action = ctx.decision === 'approve' ? 'income.verify' : 'income.reject';
return [{ json: { conflict: false, income, request_id: ctx.request_id, audit: { actor_id: ctx.actor?.id ?? null, actor_email: ctx.actor?.email ?? null, action, entity_id: income.id, metadata: { decision: ctx.decision, event_id: income.event_id, unit_id: income.unit_id, amount: income.amount, rejection_reason: income.rejection_reason } } } }];`,
    },
  },
});

const notConflict = ifElse({
  version: 2.3,
  config: {
    name: 'No Status Conflict?',
    position: [4060, -60],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.conflict }}'), operator: { type: 'boolean', operation: 'false' }, rightValue: false }],
        combinator: 'and',
      },
    },
  },
});

const auditLog = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Audit Income Verify',
    position: [4340, -120],
    parameters: {
      resource: 'row',
      operation: 'create',
      tableId: 'audit_logs',
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'actor_id', fieldValue: expr('{{ $json.audit.actor_id }}') },
          { fieldId: 'actor_email', fieldValue: expr('{{ $json.audit.actor_email }}') },
          { fieldId: 'action', fieldValue: expr('{{ $json.audit.action }}') },
          { fieldId: 'entity_type', fieldValue: 'non_ipl_incomes' },
          { fieldId: 'entity_id', fieldValue: expr('{{ $json.audit.entity_id }}') },
          { fieldId: 'metadata', fieldValue: expr('{{ JSON.stringify($json.audit.metadata) }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildResponse = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Verify Response',
    position: [4620, -120],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const audit = $input.first()?.json ?? {};
const ctx = $items('Build Verify Audit', 0, 0)?.[0]?.json ?? {};
return [{ json: { statusCode: 200, response: { ok: true, data: { income: ctx.income, audit_id: audit.id ?? null }, error: null, meta: { request_id: ctx.request_id, timestamp: new Date().toISOString() } } } }];`,
    },
  },
});

const respondSuccess = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Verify Success',
    position: [4900, -120],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

const respondError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Verify Error',
    position: [2680, 260],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

export default workflow('pv-api-incomes-verify', 'PV API - Incomes Verify')
  .add(webhook)
  .to(extract)
  .to(tokenOk
    .onTrue(jwt.to(profileNode).to(validate).to(allowed
      .onTrue(fetchIncome.to(fetchAssignments).to(fetchEvent).to(prepareVerify).to(verifyReady
        .onTrue(updateIncome.to(buildAudit).to(notConflict
          .onTrue(auditLog.to(buildResponse).to(respondSuccess))
          .onFalse(respondError)))
        .onFalse(respondError)))
      .onFalse(respondError)))
    .onFalse(respondError));
