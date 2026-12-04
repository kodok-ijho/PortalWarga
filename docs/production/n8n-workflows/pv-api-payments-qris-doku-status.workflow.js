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
    name: 'POST /portal-v1/payments/qris/doku/inquiry',
    position: [180, 300],
    parameters: {
      authentication: 'none',
      httpMethod: 'POST',
      path: 'portal-v1/payments/qris/doku/inquiry',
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
const requestId = headers['x-request-id'] || headers['X-Request-Id'] || body.request_id || 'qris_doku_inquiry_' + Date.now();
const authHeader = headers['x-portal-authorization'] || headers['X-Portal-Authorization'] || headers.authorization || headers.Authorization || '';
const match = String(authHeader).match(/^Bearer\\s+(.+)$/i);
function fail(statusCode, code, message, details = {}) {
  return { tokenPresent: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };
}
if (!match?.[1]) {
  return [{ json: fail(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan. Silakan login.') }];
}
const parentOrderId = String(body.parent_order_id || body.order_id || '').trim();
if (!parentOrderId) {
  return [{ json: fail(400, 'BAD_REQUEST', 'parent_order_id atau order_id wajib diisi.') }];
}
return [{ json: { tokenPresent: true, token: match[1].trim(), parentOrderId, body, request_id: requestId, timestamp: now } }];`,
    },
  },
});

const tokenPresent = ifElse({
  version: 2.3,
  config: {
    name: 'Token Present & Valid?',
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

const fetchEventIncomeByOrder = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Event Income By QRIS Order',
    position: [1180, 200],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'non_ipl_incomes',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'qris_order_id', condition: 'eq', keyValue: expr('{{ $items("Extract Bearer Token", 0, 0)[0].json.parentOrderId }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildResponse = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build DOKU Status Response',
    position: [1460, 200],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const income = $input.first()?.json ?? {};
const req = $items('Extract Bearer Token', 0, 0)?.[0]?.json ?? {};
const jwtData = $items('Verify App JWT', 0, 0)?.[0]?.json ?? {};
const claims = jwtData.payload && typeof jwtData.payload === 'object' ? jwtData.payload : jwtData;
const now = new Date().toISOString();
const requestId = req.request_id || 'qris_doku_inquiry_' + Date.now();
const parentOrderId = req.parentOrderId;
const audienceOk = Array.isArray(claims.aud) ? claims.aud.includes('portal-palm-village-web') : claims.aud === 'portal-palm-village-web';
if (claims.iss !== 'portal-palm-village' || !audienceOk || !claims.sub) {
  return [{ json: { statusCode: 401, response: { ok: false, data: null, error: { code: 'INVALID_TOKEN', message: 'Sesi tidak valid. Silakan login ulang.' }, meta: { request_id: requestId, timestamp: now } } } }];
}
// If webhook already auto-verified this event income in Supabase, return settlement immediately
if (income.id && income.status === 'verified') {
  return [{ json: { statusCode: 200, response: { ok: true, data: { parent_order_id: parentOrderId, order_type: 'event_income', income_id: income.id, transaction_status: 'settlement', fraud_status: 'accept', payment_type: 'qris', provider: 'doku' }, error: null, meta: { request_id: requestId, timestamp: now } } } }];
}
if (income.id && ['cancelled', 'expired', 'failed'].includes(income.status)) {
  const mappedStatus = income.status === 'cancelled' ? 'cancel' : income.status === 'expired' ? 'expire' : 'failure';
  return [{ json: { statusCode: 200, response: { ok: true, data: { parent_order_id: parentOrderId, order_type: 'event_income', income_id: income.id, transaction_status: mappedStatus, payment_type: 'qris', provider: 'doku' }, error: null, meta: { request_id: requestId, timestamp: now } } } }];
}
return [{ json: { statusCode: 503, response: { ok: false, data: null, error: { code: 'DOKU_CONFIG_MISSING', message: 'Konfigurasi DOKU QRIS belum lengkap di workflow local scaffold. Production workflow memanggil DOKU Inquiry API dan secara otomatis mengubah non_ipl_incomes.status dari pending_qris menjadi verified (verified_by = null).', details: { provider: 'doku', parent_order_id: parentOrderId, order_type: income.id || String(parentOrderId).startsWith('EVT-QRIS-') ? 'event_income' : 'ipl_bill' } }, meta: { request_id: requestId, timestamp: now } } } }];`,
    },
  },
});

const respond = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond DOKU Status',
    position: [1740, 300],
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

export default workflow('pv-api-payments-qris-doku-status', 'PV API - Payments QRIS Status DOKU Sandbox')
  .add(webhook)
  .to(extractToken)
  .to(tokenPresent
    .onTrue(verifyJwt.to(fetchEventIncomeByOrder).to(buildResponse).to(respond))
    .onFalse(respond));
