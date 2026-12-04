import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const responseHeaders = {
  entries: [
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
    { name: 'Cache-Control', value: 'no-store' },
  ],
};

const webhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'POST /portal-v1/payments/qris/doku/webhook',
    position: [180, 300],
    parameters: {
      authentication: 'none',
      httpMethod: 'POST',
      path: 'portal-v1/payments/qris/doku/webhook',
      responseMode: 'responseNode',
      options: {
        ignoreBots: true,
      },
    },
  },
});

const parseWebhook = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse DOKU Webhook Payload',
    position: [440, 300],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const source = $input.first()?.json ?? {};
const body = source.body ?? {};
const headers = source.headers ?? {};
const now = new Date().toISOString();
const requestId = headers['x-request-id'] || headers['X-Request-Id'] || body.request_id || 'qris_doku_webhook_' + Date.now();
const reference = String(body.originalPartnerReferenceNo || body.partnerReferenceNo || body.originalReferenceNo || body.order_id || '').trim();
if (!reference) {
  return [{ json: { valid: false, statusCode: 400, response: { ok: false, data: null, error: { code: 'BAD_REQUEST', message: 'Payload webhook DOKU tidak memiliki reference transaksi.' }, meta: { request_id: requestId, timestamp: now } } } }];
}
const statusCodeRaw = String(body.latestTransactionStatus || body.transactionStatusDesc || body.transaction?.status || body.status || '').trim().toUpperCase();
const isSettled = ['00', 'SUCCESS', 'SETTLED', 'SETTLEMENT', 'PAID'].includes(statusCodeRaw);
const isFailed = ['05', '06', 'CANCELLED', 'CANCEL', 'EXPIRED', 'FAILED'].includes(statusCodeRaw);
const isEventOrder = reference.startsWith('EVT-QRIS-');
return [{ json: { valid: true, reference, isEventOrder, isSettled, isFailed, statusCodeRaw, body, request_id: requestId, timestamp: now } }];`,
    },
  },
});

const payloadValid = ifElse({
  version: 2.3,
  config: {
    name: 'Webhook Valid?',
    position: [700, 300],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.valid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const routeEventOrder = ifElse({
  version: 2.3,
  config: {
    name: 'Is Event QRIS Order Settled?',
    position: [960, 200],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [
          { leftValue: expr('{{ $json.isEventOrder }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true },
          { leftValue: expr('{{ $json.isSettled }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true },
        ],
        combinator: 'and',
      },
    },
  },
});

const verifyEventIncome = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Auto-Verify Event Income QRIS',
    position: [1240, 80],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      tableId: 'non_ipl_incomes',
      filterType: 'manual',
      matchType: 'allFilters',
      filters: {
        conditions: [
          { keyName: 'qris_order_id', condition: 'eq', keyValue: expr('{{ $json.reference }}') },
          { keyName: 'status', condition: 'eq', keyValue: 'pending_qris' },
        ],
      },
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'status', fieldValue: 'verified' },
          { fieldId: 'verified_by', fieldValue: null },
          { fieldId: 'verified_at', fieldValue: expr('{{ $json.timestamp }}') },
          { fieldId: 'paid_at', fieldValue: expr('{{ $json.timestamp }}') },
          { fieldId: 'verification_note', fieldValue: 'Terverifikasi otomatis oleh sistem (QRIS DOKU)' },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const auditEventQris = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Audit Event QRIS Verified',
    position: [1520, 80],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'create',
      tableId: 'audit_logs',
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'action', fieldValue: 'income.qris_verified' },
          { fieldId: 'entity_type', fieldValue: 'non_ipl_incomes' },
          { fieldId: 'entity_id', fieldValue: expr('{{ $json.id || $items("Parse DOKU Webhook Payload", 0, 0)[0].json.reference }}') },
          { fieldId: 'metadata', fieldValue: expr('{{ JSON.stringify({ qris_order_id: $items("Parse DOKU Webhook Payload", 0, 0)[0].json.reference, auto_verified_by: "system", provider: "doku" }) }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildSuccessResponse = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build DOKU Webhook Response',
    position: [1780, 200],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const parsed = $items('Parse DOKU Webhook Payload', 0, 0)?.[0]?.json ?? {};
const now = new Date().toISOString();
return [{ json: { statusCode: 202, response: { ok: true, data: { accepted: true, provider: 'doku', order_type: parsed.isEventOrder ? 'event_income' : 'ipl_bill', reference: parsed.reference }, error: null, meta: { request_id: parsed.request_id, timestamp: now } } } }];`,
    },
  },
});

const respond = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond DOKU Webhook',
    position: [2040, 300],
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

export default workflow('pv-api-payments-qris-doku-webhook', 'PV API - Payments QRIS DOKU Webhook')
  .add(webhook)
  .to(parseWebhook)
  .to(payloadValid
    .onTrue(routeEventOrder
      .onTrue(verifyEventIncome.to(auditEventQris).to(buildSuccessResponse).to(respond))
      .onFalse(buildSuccessResponse))
    .onFalse(respond));
