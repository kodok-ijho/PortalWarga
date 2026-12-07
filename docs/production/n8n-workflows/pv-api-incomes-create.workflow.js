import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const jsonHeaders = {
  entries: [
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
    { name: 'Cache-Control', value: 'no-store' },
  ],
};

const incomesCreateWebhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'POST /portal-v1/incomes/create',
    position: [180, 220],
    parameters: {
      httpMethod: 'POST',
      path: 'portal-v1/incomes/create',
      authentication: 'none',
      responseMode: 'responseNode',
      options: {
        allowedOrigins: 'https://portal-warga.vercel.app,http://localhost:5173,http://127.0.0.1:5173',
        ignoreBots: true,
      },
    },
  },
  output: [{ headers: {}, query: {}, body: {} }],
});

const extractBearerToken = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Extract Bearer Token',
    position: [460, 220],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode:
        "const item = $input.first();\n" +
        "const source = item?.json ?? {};\n" +
        "const body = source.body ?? {};\n" +
        "const query = source.query ?? {};\n" +
        "const headers = source.headers ?? {};\n" +
        "const binary = item?.binary ?? null;\n" +
        "const hasBinaryFile = Boolean(binary && (binary.file || binary.data));\n" +
        "const now = new Date().toISOString();\n" +
        "const requestId = headers['x-request-id'] || headers['X-Request-Id'] || body.request_id || query.request_id || 'incomes_create_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);\n" +
        "const authHeader = headers['x-portal-authorization'] || headers['X-Portal-Authorization'] || headers.authorization || headers.Authorization || '';\n" +
        "const match = String(authHeader).match(/^Bearer\\s+(.+)$/i);\n" +
        "function failure(statusCode, code, message, details = {}) {\n" +
        "  return { statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };\n" +
        "}\n" +
        "if (!match || !match[1]) {\n" +
        "  return [{ json: { tokenPresent: false, request_id: requestId, timestamp: now, ...failure(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan. Silakan login.', {}) } }];\n" +
        "}\n" +
        "return [{ json: { tokenPresent: true, token: match[1].trim(), request_id: requestId, timestamp: now, payload: body, hasBinaryFile }, ...(binary ? { binary } : {}) }];",
    },
  },
  output: [{ tokenPresent: true, token: 'jwt', request_id: 'sample', timestamp: '2026-08-01T00:00:00.000Z', payload: {}, hasBinaryFile: false }],
});

const tokenPresent = ifElse({
  version: 2.3,
  config: {
    name: 'Token Present?',
    position: [720, 220],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.tokenPresent }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
  output: [{ tokenPresent: true }],
});

const verifyAppJwt = node({
  type: 'n8n-nodes-base.jwt',
  version: 1,
  config: {
    name: 'Verify App JWT',
    position: [1000, 100],
    onError: 'continueRegularOutput',
    parameters: {
      operation: 'verify',
      token: expr('{{ $json.token }}'),
      options: {
        complete: false,
        ignoreExpiration: false,
        ignoreNotBefore: false,
        clockTolerance: 30,
        algorithm: 'HS256',
      },
    },
    credentials: { jwtAuth: newCredential('PV App JWT') },
  },
  output: [{ sub: '00000000-0000-4000-8000-000000000001', iss: 'portal-palm-village', aud: 'portal-palm-village-web' }],
});

const validateAppClaims = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Validate App Claims',
    position: [1280, 100],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode:
        "const input = $input.first()?.json ?? {};\n" +
        "const payload = input.payload && typeof input.payload === 'object' ? input.payload : input;\n" +
        "const now = new Date().toISOString();\n" +
        "let requestId = null;\n" +
        "try { requestId = $items('Extract Bearer Token', 0, 0)?.[0]?.json?.request_id || null; } catch (error) {}\n" +
        "requestId = requestId || 'incomes_create_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);\n" +
        "const expectedIssuer = 'portal-palm-village';\n" +
        "const expectedAudience = 'portal-palm-village-web';\n" +
        "function failure(statusCode, code, message, details = {}) {\n" +
        "  return { claimsValid: false, request_id: requestId, timestamp: now, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };\n" +
        "}\n" +
        "const aud = payload.aud;\n" +
        "const audienceOk = Array.isArray(aud) ? aud.includes(expectedAudience) : aud === expectedAudience;\n" +
        "if (payload.iss !== expectedIssuer || !audienceOk || !payload.sub) {\n" +
        "  return [{ json: failure(401, 'INVALID_TOKEN', 'Sesi tidak valid. Silakan login ulang.', {}) }];\n" +
        "}\n" +
        "return [{ json: { claimsValid: true, request_id: requestId, timestamp: now, sub: payload.sub, email: payload.email ?? null, role: payload.role ?? null, unit_id: payload.unit_id ?? null, approval_status: payload.approval_status ?? null } }];",
    },
  },
  output: [{ claimsValid: true, request_id: 'sample', sub: '00000000-0000-4000-8000-000000000001' }],
});

const claimsValid = ifElse({
  version: 2.3,
  config: {
    name: 'Claims Valid?',
    position: [1540, 100],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.claimsValid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
  output: [{ claimsValid: true }],
});

const fetchActorProfile = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Actor Profile',
    position: [1820, -20],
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
  output: [{ id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.invalid', full_name: 'Admin', role: 'admin', unit_id: 1, approval_status: 'approved', is_active: true }],
});

const authorizeActor = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Authorize Actor',
    position: [2100, -20],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode:
        "const profile = $input.first()?.json ?? {};\n" +
        "const now = new Date().toISOString();\n" +
        "let requestId = null;\n" +
        "try { requestId = $items('Validate App Claims', 0, 0)?.[0]?.json?.request_id || null; } catch (error) {}\n" +
        "requestId = requestId || 'incomes_create_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);\n" +
        "function failure(statusCode, code, message, details = {}) {\n" +
        "  return { authorized: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };\n" +
        "}\n" +
        "if (!profile.id) { return [{ json: failure(401, 'INVALID_TOKEN', 'Sesi tidak valid. Silakan login ulang.', {}) }]; }\n" +
        "if (profile.is_active !== true) { return [{ json: failure(403, 'SUSPENDED_USER', 'Akun tidak aktif. Hubungi pengurus.', {}) }]; }\n" +
        "if (profile.approval_status !== 'approved') { return [{ json: failure(403, 'FORBIDDEN', 'Akun belum dapat mengakses endpoint ini.', { approval_status: profile.approval_status ?? null }) }]; }\n" +
        "return [{ json: { authorized: true, request_id: requestId, timestamp: now, actor: { id: profile.id, email: profile.email, full_name: profile.full_name, role: profile.role, unit_id: profile.unit_id ?? null } } }];",
    },
  },
  output: [{ authorized: true, request_id: 'sample', actor: { id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.invalid', full_name: 'Admin', role: 'admin', unit_id: 1 } }],
});

const actorAuthorized = ifElse({
  version: 2.3,
  config: {
    name: 'Actor Authorized?',
    position: [2380, -20],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.authorized }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
  output: [{ authorized: true }],
});

const fetchEventData = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Event Data',
    position: [2660, -20],
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'events',
      returnAll: true,
      filterType: 'none',
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
  output: [{ id: '00000000-0000-4000-8000-000000000010', status: 'active', is_finance_viewable_by_warga: true }],
});

const fetchAssignments = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Assignments',
    position: [2660, 140],
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'event_members',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: {
        conditions: [
          { keyName: 'profile_id', condition: 'eq', keyValue: expr('{{ $items("Authorize Actor", 0, 0)[0].json.actor.id }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
  output: [{ id: '00000000-0000-4000-8000-000000000100', event_id: '00000000-0000-4000-8000-000000000010', assignment_role: 'event_treasurer', revoked_at: null }],
});

const fetchUnits = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Units',
    position: [2660, 260],
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'units',
      returnAll: true,
      filterType: 'none',
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
  output: [{ id: 1, block: 'A', unit_number: '01', owner_id: null }],
});

const fetchApprovedProfiles = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Approved Profiles',
    position: [2660, 380],
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'profiles',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: {
        conditions: [
          { keyName: 'approval_status', condition: 'eq', keyValue: 'approved' },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
  output: [{ id: '00000000-0000-4000-8000-000000000001', email: 'warga@example.invalid', unit_id: 1, occupancy_status: 'owner_occupied', is_active: true, approval_status: 'approved' }],
});

const validatePayload = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Validate Payload',
    position: [2960, 60],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode:
        "const actor = $items('Authorize Actor', 0, 0)?.[0]?.json?.actor ?? {};\n" +
        "const requestId = $items('Authorize Actor', 0, 0)?.[0]?.json?.request_id || 'incomes_create_' + Date.now();\n" +
        "const now = new Date().toISOString();\n" +
        "const extractItem = $items('Extract Bearer Token', 0, 0)?.[0] ?? {};\n" +
        "const payload = extractItem.json?.payload ?? {};\n" +
        "const binary = extractItem.binary ?? null;\n" +
        "const uploadedBinary = binary?.file || binary?.data || null;\n" +
        "const hasBinaryFile = Boolean(uploadedBinary);\n" +
        "const events = $items('Fetch Event Data', 0, 0).map((item) => item.json || {}).filter(e => e.id);\n" +
        "const assignments = $items('Fetch Assignments', 0, 0).map((item) => item.json || {}).filter(a => a.id && !a.revoked_at);\n" +
        "const units = $items('Fetch Units', 0, 0).map((item) => item.json || {}).filter(u => u.id && u.id !== 5 && u.block !== 'Z_DEMO' && !String(u.unit_number || '').includes('DEMO_HIDDEN'));\n" +
        "const profiles = $items('Fetch Approved Profiles', 0, 0).map((item) => item.json || {}).filter(p => p.id);\n" +
        "function failure(statusCode, code, message, details = {}) {\n" +
        "  return { isValid: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };\n" +
        "}\n" +
        "const amount = Number(payload.amount);\n" +
        "const scope = String(payload.scope || '').trim();\n" +
        "const paymentMethod = String(payload.payment_method || '').trim().toLowerCase();\n" +
        "const category = String(payload.category || '').trim();\n" +
        "const description = String(payload.description || '').trim();\n" +
        "const incomeDate = String(payload.income_date || new Date().toISOString().slice(0, 10)).slice(0, 10);\n" +
        "if (paymentMethod === 'qris') {\n" +
        "  return [{ json: failure(400, 'USE_QRIS_CHECKOUT_ENDPOINT', 'Pembayaran QRIS harus diproses melalui endpoint checkout QRIS DOKU resmi agar terverifikasi otomatis oleh sistem.') }];\n" +
        "}\n" +
        "if (!['cash', 'bank_transfer', 'other'].includes(paymentMethod)) {\n" +
        "  return [{ json: failure(400, 'VALIDATION_ERROR', 'Metode pembayaran tidak valid.', { field: 'payment_method' }) }];\n" +
        "}\n" +
        "if (!scope || !category || !description || !Number.isFinite(amount) || amount <= 0) {\n" +
        "  return [{ json: failure(400, 'VALIDATION_ERROR', 'Scope, kategori, keterangan, dan nominal (> 0) wajib diisi.') }];\n" +
        "}\n" +
        "const isGlobalVerifier = actor.role === 'admin' || actor.role === 'bendahara';\n" +
        "let targetEvent = null;\n" +
        "let isEventTreasurer = false;\n" +
        "let isCommitteeMember = false;\n" +
        "if (scope === 'general') {\n" +
        "  if (!isGlobalVerifier) {\n" +
        "    return [{ json: failure(403, 'FORBIDDEN', 'Hanya Admin atau Bendahara Perumahan yang dapat mencatat pemasukan kas umum.') }];\n" +
        "  }\n" +
        "} else if (scope === 'event') {\n" +
        "  if (!payload.event_id) return [{ json: failure(400, 'VALIDATION_ERROR', 'Event ID wajib untuk scope event.') }];\n" +
        "  targetEvent = events.find(e => e.id === payload.event_id && !e.deleted_at);\n" +
        "  if (!targetEvent) return [{ json: failure(404, 'NOT_FOUND', 'Event tidak ditemukan atau sudah dihapus.') }];\n" +
        "  const myEventAssignment = assignments.find(a => a.event_id === payload.event_id);\n" +
        "  isCommitteeMember = Boolean(myEventAssignment);\n" +
        "  isEventTreasurer = myEventAssignment?.assignment_role === 'event_treasurer';\n" +
        "  if (isGlobalVerifier || isEventTreasurer) {\n" +
        "    if (targetEvent.status !== 'active' && targetEvent.status !== 'completed') {\n" +
        "      return [{ json: failure(400, 'INVALID_STATUS', 'Transaksi hanya dapat dicatat untuk event berstatus active atau completed.') }];\n" +
        "    }\n" +
        "  } else {\n" +
        "    if (targetEvent.status !== 'active') {\n" +
        "      return [{ json: failure(400, 'INVALID_STATUS', 'Pembayaran mandiri warga hanya dibuka untuk event berstatus active.') }];\n" +
        "    }\n" +
        "    if (!['bank_transfer', 'cash'].includes(paymentMethod)) {\n" +
        "      return [{ json: failure(403, 'FORBIDDEN', 'Pelaporan mandiri hanya mendukung metode Transfer Bank, Tunai (dengan bukti serah terima), atau QRIS.') }];\n" +
        "    }\n" +
        "  }\n" +
        "} else {\n" +
        "  return [{ json: failure(400, 'VALIDATION_ERROR', 'Scope tidak valid.') }];\n" +
        "}\n" +
        "const isDirectVerifier = isGlobalVerifier || (scope === 'event' && isEventTreasurer);\n" +
        "const rawUnitId = payload.unit_id;\n" +
        "let parsedUnitId = null;\n" +
        "if (rawUnitId !== undefined && rawUnitId !== null && rawUnitId !== '' && rawUnitId !== 'null' && rawUnitId !== 'undefined') {\n" +
        "  const n = Number(rawUnitId);\n" +
        "  if (!Number.isInteger(n) || n <= 0) return [{ json: failure(400, 'VALIDATION_ERROR', 'unit_id tidak valid.') }];\n" +
        "  parsedUnitId = n;\n" +
        "}\n" +
        "const actorEmail = String(actor.email || '').trim().toLowerCase();\n" +
        "const accessibleUnitIds = new Set();\n" +
        "if (actor.unit_id != null) accessibleUnitIds.add(Number(actor.unit_id));\n" +
        "for (const u of units) {\n" +
        "  if (u.owner_id && String(u.owner_id) === String(actor.id)) accessibleUnitIds.add(Number(u.id));\n" +
        "}\n" +
        "for (const p of profiles) {\n" +
        "  if (!p || p.unit_id == null || p.unit_id === '') continue;\n" +
        "  if (p.approval_status === 'rejected') continue;\n" +
        "  const isActiveResident = p.is_active !== false;\n" +
        "  const isOwnerRole = String(p.occupancy_status || '').startsWith('owner_');\n" +
        "  if (!isActiveResident && !isOwnerRole) continue;\n" +
        "  const pEmail = String(p.email || '').trim().toLowerCase();\n" +
        "  if ((actor.id && String(p.id) === String(actor.id)) || (actorEmail && pEmail === actorEmail)) {\n" +
        "    const uid = Number(p.unit_id);\n" +
        "    if (Number.isFinite(uid)) accessibleUnitIds.add(uid);\n" +
        "  }\n" +
        "}\n" +
        "let sourceName = String(payload.source_name || '').trim();\n" +
        "if (scope === 'event' && !isDirectVerifier && !isCommitteeMember) {\n" +
        "  if (parsedUnitId === null) {\n" +
        "    if (accessibleUnitIds.size === 1) parsedUnitId = Array.from(accessibleUnitIds)[0];\n" +
        "    else return [{ json: failure(400, 'VALIDATION_ERROR', 'Pilih unit rumah Anda terlebih dahulu.') }];\n" +
        "  }\n" +
        "  if (!accessibleUnitIds.has(parsedUnitId)) {\n" +
        "    return [{ json: failure(403, 'FORBIDDEN_UNIT', 'Warga hanya dapat melaporkan pembayaran untuk unit rumah miliknya sendiri.') }];\n" +
        "  }\n" +
        "  const unitRow = units.find(u => Number(u.id) === parsedUnitId);\n" +
        "  if (unitRow) {\n" +
        "    const houseLabel = `${unitRow.block} no ${unitRow.unit_number}`.trim();\n" +
        "    sourceName = `${actor.full_name || 'Warga'} - ${houseLabel}`;\n" +
        "  }\n" +
        "}\n" +
        "if (!sourceName) {\n" +
        "  return [{ json: failure(400, 'VALIDATION_ERROR', 'Sumber / nama pembayar wajib diisi.') }];\n" +
        "}\n" +
        "if (!isDirectVerifier && ['bank_transfer', 'cash'].includes(paymentMethod) && !hasBinaryFile && !payload.receipt_file_url && !payload.receipt_url) {\n" +
        "  return [{ json: failure(400, 'PROOF_REQUIRED', paymentMethod === 'cash' ? 'Bukti penyerahan uang tunai (foto JPG/PNG) wajib diunggah.' : 'Bukti transfer (foto JPG/PNG) wajib diunggah untuk pembayaran Transfer Bank.') }];\n" +
        "}\n" +
        "if (hasBinaryFile) {\n" +
        "  const mime = String(uploadedBinary.mimeType || '').toLowerCase();\n" +
        "  const fileSize = Number(uploadedBinary.fileSize || (uploadedBinary.data ? Buffer.byteLength(uploadedBinary.data, 'base64') : 0));\n" +
        "  if (!['image/jpeg', 'image/jpg', 'image/png'].includes(mime)) {\n" +
        "    return [{ json: failure(400, 'INVALID_FILE_TYPE', 'Format bukti harus JPG atau PNG.') }];\n" +
        "  }\n" +
        "  if (fileSize > 2 * 1024 * 1024) {\n" +
        "    return [{ json: failure(400, 'FILE_TOO_LARGE', 'Ukuran file bukti maksimal 2 MB.') }];\n" +
        "  }\n" +
        "}\n" +
        "const resolvedStatus = isDirectVerifier ? 'verified' : 'pending_verification';\n" +
        "const insertRow = {\n" +
        "  scope,\n" +
        "  event_id: scope === 'event' ? payload.event_id : null,\n" +
        "  unit_id: scope === 'event' ? parsedUnitId : null,\n" +
        "  income_date: incomeDate,\n" +
        "  category,\n" +
        "  source_name: sourceName,\n" +
        "  amount,\n" +
        "  payment_method: paymentMethod,\n" +
        "  description,\n" +
        "  reference_number: payload.reference_number || null,\n" +
        "  recorded_by: actor.id,\n" +
        "  status: resolvedStatus,\n" +
        "  verified_by: isDirectVerifier ? actor.id : null,\n" +
        "  verified_at: isDirectVerifier ? now : null,\n" +
        "  paid_at: isDirectVerifier ? now : null,\n" +
        "  verification_note: isDirectVerifier ? 'Auto-verified oleh Bendahara/Admin/Bendahara Event' : null,\n" +
        "  receipt_file_provider: payload.receipt_file_provider || 'google_drive',\n" +
        "  receipt_file_id: payload.receipt_file_id || null,\n" +
        "  receipt_file_url: payload.receipt_file_url || payload.receipt_url || null,\n" +
        "  receipt_file_name: payload.receipt_file_name || null,\n" +
        "  receipt_file_mime_type: payload.receipt_file_mime_type || null,\n" +
        "  receipt_file_size: payload.receipt_file_size ? Number(payload.receipt_file_size) : null,\n" +
        "};\n" +
        "return [{ json: { isValid: true, hasBinaryFile, request_id: requestId, timestamp: now, insertRow, actor }, ...(hasBinaryFile ? { binary: { data: uploadedBinary } } : {}) }];",
    },
  },
  output: [{ isValid: true, hasBinaryFile: false, request_id: 'sample', timestamp: '2026-08-01T00:00:00.000Z', insertRow: {}, actor: {} }],
});

const payloadValid = ifElse({
  version: 2.3,
  config: {
    name: 'Payload Valid?',
    position: [3220, 60],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.isValid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
  output: [{ isValid: true }],
});

const hasUploadFile = ifElse({
  version: 2.3,
  config: {
    name: 'Has Proof Binary?',
    position: [3480, -20],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.hasBinaryFile }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
  output: [{ hasBinaryFile: true }],
});

const uploadReceiptToDrive = node({
  type: 'n8n-nodes-base.googleDrive',
  version: 3,
  config: {
    name: 'Upload Event Proof to Drive',
    position: [3740, -140],
    onError: 'continueRegularOutput',
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 1000,
    parameters: {
      resource: 'file',
      operation: 'upload',
      inputDataFieldName: 'data',
      name: expr('{{ "evt-proof-" + Date.now() + "-" + ($binary.data.fileName || "bukti.jpg") }}'),
      folderId: { __rl: true, mode: 'id', value: '1nmpwQ-zN5AKDmyIOFI48FSXvji_aSKC4' },
      options: { simplifyOutput: false },
    },
    credentials: { googleDriveOAuth2Api: newCredential('Palm Village Google Drive account') },
  },
  output: [{ id: 'drive-file-id', name: 'bukti.jpg', webViewLink: 'https://drive.google.com/file/d/drive-file-id/view', mimeType: 'image/jpeg', size: 12345 }],
});

const shareReceiptPublic = node({
  type: 'n8n-nodes-base.googleDrive',
  version: 3,
  config: {
    name: 'Share Event Proof Public',
    position: [4000, -140],
    onError: 'continueRegularOutput',
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 1000,
    parameters: {
      resource: 'file',
      operation: 'share',
      fileId: { __rl: true, mode: 'id', value: expr('{{ $json.id }}') },
      permissionsUi: { permissionsValues: { role: 'reader', type: 'anyone', allowFileDiscovery: false } },
      options: { sendNotificationEmail: false },
    },
    credentials: { googleDriveOAuth2Api: newCredential('Palm Village Google Drive account') },
  },
  output: [{ id: 'permission-id' }],
});

const mergeUploadMetadata = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Merge Uploaded Proof Metadata',
    position: [4260, -140],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode:
        "const ctx = $items('Validate Payload', 0, 0)?.[0] ?? {};\n" +
        "const base = ctx.json ?? {};\n" +
        "const now = new Date().toISOString();\n" +
        "const drive = $items('Upload Event Proof to Drive', 0, 0)?.[0]?.json ?? {};\n" +
        "const bin = ctx.binary?.data ?? {};\n" +
        "const fileId = drive.id || null;\n" +
        "if (base.hasBinaryFile && !fileId) {\n" +
        "  return [{ json: { isValid: false, statusCode: 502, response: { ok: false, data: null, error: { code: 'DRIVE_UPLOAD_FAILED', message: 'Gagal mengunggah bukti pembayaran ke Google Drive. Silakan coba beberapa saat lagi.', details: {} }, meta: { request_id: base.request_id, timestamp: now } } } }];\n" +
        "}\n" +
        "const fileUrl = drive.webViewLink || (fileId ? `https://drive.google.com/file/d/${fileId}/view` : base.insertRow.receipt_file_url);\n" +
        "const insertRow = {\n" +
        "  ...base.insertRow,\n" +
        "  receipt_file_provider: 'google_drive',\n" +
        "  receipt_file_id: fileId,\n" +
        "  receipt_file_url: fileUrl,\n" +
        "  receipt_file_name: drive.name || bin.fileName || base.insertRow.receipt_file_name,\n" +
        "  receipt_file_mime_type: drive.mimeType || bin.mimeType || base.insertRow.receipt_file_mime_type,\n" +
        "  receipt_file_size: Number(drive.size || bin.fileSize || base.insertRow.receipt_file_size || 0) || null,\n" +
        "};\n" +
        "return [{ json: { ...base, isValid: true, insertRow } }];",
    },
  },
});

const driveUploadOk = ifElse({
  version: 2.3,
  config: {
    name: 'Drive Upload Ok?',
    position: [4400, -140],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.isValid }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
  output: [{ isValid: true }],
});

const insertIncome = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Insert Income',
    position: [4540, -20],
    parameters: {
      resource: 'row',
      operation: 'insert',
      tableId: 'non_ipl_incomes',
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'scope', fieldValue: expr('{{ $json.insertRow.scope }}') },
          { fieldId: 'event_id', fieldValue: expr('{{ $json.insertRow.event_id }}') },
          { fieldId: 'unit_id', fieldValue: expr('{{ $json.insertRow.unit_id }}') },
          { fieldId: 'income_date', fieldValue: expr('{{ $json.insertRow.income_date }}') },
          { fieldId: 'category', fieldValue: expr('{{ $json.insertRow.category }}') },
          { fieldId: 'source_name', fieldValue: expr('{{ $json.insertRow.source_name }}') },
          { fieldId: 'amount', fieldValue: expr('{{ $json.insertRow.amount }}') },
          { fieldId: 'payment_method', fieldValue: expr('{{ $json.insertRow.payment_method }}') },
          { fieldId: 'description', fieldValue: expr('{{ $json.insertRow.description }}') },
          { fieldId: 'reference_number', fieldValue: expr('{{ $json.insertRow.reference_number }}') },
          { fieldId: 'recorded_by', fieldValue: expr('{{ $json.insertRow.recorded_by }}') },
          { fieldId: 'status', fieldValue: expr('{{ $json.insertRow.status }}') },
          { fieldId: 'verified_by', fieldValue: expr('{{ $json.insertRow.verified_by }}') },
          { fieldId: 'verified_at', fieldValue: expr('{{ $json.insertRow.verified_at }}') },
          { fieldId: 'paid_at', fieldValue: expr('{{ $json.insertRow.paid_at }}') },
          { fieldId: 'verification_note', fieldValue: expr('{{ $json.insertRow.verification_note }}') },
          { fieldId: 'receipt_file_provider', fieldValue: expr('{{ $json.insertRow.receipt_file_provider }}') },
          { fieldId: 'receipt_file_id', fieldValue: expr('{{ $json.insertRow.receipt_file_id }}') },
          { fieldId: 'receipt_file_url', fieldValue: expr('{{ $json.insertRow.receipt_file_url }}') },
          { fieldId: 'receipt_file_name', fieldValue: expr('{{ $json.insertRow.receipt_file_name }}') },
          { fieldId: 'receipt_file_mime_type', fieldValue: expr('{{ $json.insertRow.receipt_file_mime_type }}') },
          { fieldId: 'receipt_file_size', fieldValue: expr('{{ $json.insertRow.receipt_file_size }}') },
        ],
      },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const auditLog = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Audit Log',
    position: [4820, -20],
    parameters: {
      resource: 'row',
      operation: 'insert',
      tableId: 'audit_logs',
      dataToSend: 'defineBelow',
      fieldsUi: {
        fieldValues: [
          { fieldId: 'actor_id', fieldValue: expr('{{ $items("Validate Payload", 0, 0)[0].json.actor.id }}') },
          { fieldId: 'actor_email', fieldValue: expr('{{ $items("Validate Payload", 0, 0)[0].json.actor.email }}') },
          { fieldId: 'action', fieldValue: 'income.create' },
          { fieldId: 'entity_type', fieldValue: 'non_ipl_incomes' },
          { fieldId: 'entity_id', fieldValue: expr('{{ $json.id }}') },
          { fieldId: 'metadata', fieldValue: expr('{{ JSON.stringify({ amount: $json.amount, scope: $json.scope, event_id: $json.event_id, unit_id: $json.unit_id, payment_method: $json.payment_method, status: $json.status }) }}') },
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
    name: 'Build Response',
    position: [5100, -20],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode:
        "const requestId = $items('Validate Payload', 0, 0)?.[0]?.json?.request_id;\n" +
        "const now = new Date().toISOString();\n" +
        "const income = $items('Insert Income', 0, 0)?.[0]?.json ?? {};\n" +
        "const response = {\n" +
        "  ok: true,\n" +
        "  data: { income },\n" +
        "  error: null,\n" +
        "  meta: { request_id: requestId, timestamp: now },\n" +
        "};\n" +
        "return [{ json: { statusCode: 200, response } }];",
    },
  },
});

const respondSuccess = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Success',
    position: [5380, -20],
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ $json.response }}'),
      options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders },
    },
  },
});

const respondValidationError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Validation Error',
    position: [3500, 180],
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ $json.response }}'),
      options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders },
    },
  },
});

const respondAuthError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Auth Error',
    position: [1000, 280],
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ $json.response }}'),
      options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders },
    },
  },
});

const respondClaimError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Claim Error',
    position: [1820, 200],
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ $json.response }}'),
      options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders },
    },
  },
});

const respondForbidden = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Forbidden',
    position: [2660, 440],
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ $json.response }}'),
      options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders },
    },
  },
});

export default workflow('pv-api-incomes-create', 'PV API - Incomes Create')
  .add(incomesCreateWebhook)
  .to(extractBearerToken)
  .to(tokenPresent
    .onTrue(verifyAppJwt.to(validateAppClaims).to(claimsValid.onTrue(fetchActorProfile.to(authorizeActor).to(actorAuthorized.onTrue(fetchEventData.to(fetchAssignments.to(fetchUnits.to(fetchApprovedProfiles.to(validatePayload.to(payloadValid.onTrue(hasUploadFile.onTrue(uploadReceiptToDrive.to(shareReceiptPublic).to(mergeUploadMetadata).to(driveUploadOk.onTrue(insertIncome).onFalse(respondValidationError))).onFalse(insertIncome)).onFalse(respondValidationError))))))).onFalse(respondForbidden))).onFalse(respondClaimError)))
    .onFalse(respondAuthError))
  .connect(insertIncome, auditLog)
  .connect(auditLog, buildResponse)
  .connect(buildResponse, respondSuccess);
