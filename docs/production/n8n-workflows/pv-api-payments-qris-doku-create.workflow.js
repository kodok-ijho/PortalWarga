import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const responseHeaders = {
  entries: [
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
    { name: 'Cache-Control', value: 'no-store' },
    { name: 'Access-Control-Allow-Origin', value: '*' },
    { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type' },
    { name: 'Access-Control-Allow-Methods', value: 'POST, OPTIONS' },
  ],
};

const webhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'POST /portal-v1/payments/qris/doku/create',
    position: [180, 300],
    parameters: {
      authentication: 'none',
      httpMethod: 'POST',
      path: 'portal-v1/payments/qris/doku/create',
      responseMode: 'responseNode',
      options: {
        allowedOrigins: 'https://portal-warga.vercel.app,http://localhost:5173,http://127.0.0.1:5173',
        ignoreBots: true,
      },
    },
  },
});

const extractToken = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Extract Bearer Token',
    position: [440, 300],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const source = $input.first()?.json ?? {};
const body = source.body ?? {};
const headers = source.headers ?? {};
const now = new Date().toISOString();
const requestId = headers['x-request-id'] || headers['X-Request-Id'] || body.request_id || 'qris_doku_create_' + Date.now();
const authHeader = headers['x-portal-authorization'] || headers['X-Portal-Authorization'] || headers.authorization || headers.Authorization || '';
const match = String(authHeader).match(/^Bearer\\s+(.+)$/i);
function fail(statusCode, code, message, details = {}) {
  return { tokenPresent: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };
}
if (!match?.[1]) {
  return [{ json: fail(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan. Silakan login.') }];
}
return [{ json: { tokenPresent: true, token: match[1].trim(), body, request_id: requestId, timestamp: now } }];`,
    },
  },
});

const tokenPresent = ifElse({
  version: 2.3,
  config: {
    name: 'Token Present?',
    position: [680, 300],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.tokenPresent }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const verifyJwt = node({
  type: 'n8n-nodes-base.jwt',
  version: 1,
  config: {
    name: 'Verify App JWT',
    position: [920, 200],
    onError: 'continueRegularOutput',
    parameters: {
      operation: 'verify',
      token: expr('{{ $json.token }}'),
      options: { complete: false, ignoreExpiration: false, ignoreNotBefore: false, clockTolerance: 30, algorithm: 'HS256' },
    },
    credentials: { jwtAuth: newCredential('PV App JWT') },
  },
});

const fetchActorProfile = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Actor Profile',
    position: [1180, 200],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'profiles',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ ($json.payload || $json).sub }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const validateRequest = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Validate DOKU Create Request',
    position: [1460, 200],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const profile = $input.first()?.json ?? {};
const req = $items('Extract Bearer Token', 0, 0)?.[0]?.json ?? {};
const jwtData = $items('Verify App JWT', 0, 0)?.[0]?.json ?? {};
const claims = jwtData.payload && typeof jwtData.payload === 'object' ? jwtData.payload : jwtData;
const body = req.body ?? {};
const now = new Date().toISOString();
const requestId = req.request_id || 'qris_doku_create_' + Date.now();
const QRIS_FEE_RATE = 0.0075;
function response(statusCode, code, message, details = {}) {
  return { valid: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };
}
const audienceOk = Array.isArray(claims.aud) ? claims.aud.includes('portal-palm-village-web') : claims.aud === 'portal-palm-village-web';
if (claims.iss !== 'portal-palm-village' || !audienceOk || !claims.sub) {
  return [{ json: response(401, 'INVALID_TOKEN', 'Sesi tidak valid. Silakan login ulang.') }];
}
if (!profile.id || profile.is_active !== true || profile.approval_status !== 'approved') {
  return [{ json: response(403, 'FORBIDDEN', 'Akun belum aktif/disetujui.') }];
}
const billIds = Array.isArray(body.bill_ids) ? body.bill_ids.map((id) => String(id).trim()).filter(Boolean) : [];
const scope = String(body.scope || '').trim();
const isEventOrNonIpl = billIds.length === 0 && (scope === 'event' || scope === 'general' || Number(body.base_amount || body.amount || 0) > 0);
if (!billIds.length && !isEventOrNonIpl) {
  return [{ json: response(400, 'BAD_REQUEST', 'Kolom bill_ids atau detail pembayaran event (scope, event_id, amount) wajib diisi untuk membuat QRIS DOKU.') }];
}
if (isEventOrNonIpl) {
  const baseAmount = Number(body.base_amount || body.amount || 0);
  if (!Number.isFinite(baseAmount) || baseAmount <= 0) {
    return [{ json: response(400, 'VALIDATION_ERROR', 'Nominal pembayaran QRIS harus lebih dari 0.') }];
  }
  if (scope === 'event' && !body.event_id) {
    return [{ json: response(400, 'VALIDATION_ERROR', 'event_id wajib diisi untuk pembayaran QRIS event.') }];
  }
  const qrisFeeAmount = Math.ceil(baseAmount * QRIS_FEE_RATE);
  const totalAmount = baseAmount + qrisFeeAmount;
  const parentOrderId = 'EVT-QRIS-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  const pendingIncomeDraft = {
    scope: scope === 'general' ? 'general' : 'event',
    event_id: scope === 'general' ? null : body.event_id,
    unit_id: body.unit_id ? Number(body.unit_id) : (profile.unit_id ?? null),
    income_date: String(body.income_date || now.slice(0, 10)).slice(0, 10),
    category: String(body.category || 'Iuran Event').trim(),
    source_name: String(body.source_name || profile.full_name || 'Warga').trim(),
    amount: baseAmount,
    payment_method: 'qris',
    reference_number: parentOrderId,
    description: String(body.description || body.category || 'Pembayaran Event via QRIS').trim(),
    recorded_by: profile.id,
    status: 'pending_qris',
    qris_order_id: parentOrderId,
    qris_provider: 'doku',
    qris_fee_amount: qrisFeeAmount,
    qris_total_amount: totalAmount,
  };
  return [{ json: response(503, 'DOKU_CONFIG_MISSING', 'Konfigurasi DOKU QRIS belum lengkap di workflow local scaffold. Gunakan workflow production aktif yang terhubung ke kredensial DOKU untuk menulis pending_qris dan menghasilkan QRIS.', { provider: 'doku', order_type: 'event_income', parent_order_id: parentOrderId, base_amount: baseAmount, qris_fee_amount: qrisFeeAmount, total_amount: totalAmount, pending_income_draft: pendingIncomeDraft }) }];
}
return [{ json: response(503, 'DOKU_CONFIG_MISSING', 'Konfigurasi DOKU QRIS sandbox belum lengkap. Tambahkan credential DOKU di n8n sebelum workflow menulis transaksi.', { provider: 'doku', environment: 'sandbox', order_type: 'ipl_bill' }) }];`,
    },
  },
});

const requestAccepted = ifElse({
  version: 2.3,
  config: {
    name: 'Request Accepted?',
    position: [1740, 200],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.valid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const respond = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond DOKU Create',
    position: [2000, 320],
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ $json.response }}'),
      options: {
        responseCode: expr('{{ $json.statusCode }}'),
        responseHeaders,
      },
    },
  },
});

export default workflow('pv-api-payments-qris-doku-create', 'PV API - Payments QRIS Create DOKU Sandbox')
  .add(webhook)
  .to(extractToken)
  .to(tokenPresent
    .onTrue(verifyJwt.to(fetchActorProfile).to(validateRequest).to(requestAccepted
      .onTrue(respond)
      .onFalse(respond)))
    .onFalse(respond));
