import { workflow, node, trigger, ifElse, expr, newCredential } from '@n8n/workflow-sdk';

const jsonHeaders = {
  entries: [
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
    { name: 'Cache-Control', value: 'no-store' },
  ],
};

const reportWebhook = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'POST /portal-v1/reports/event-finance',
    position: [180, 220],
    parameters: {
      httpMethod: 'POST',
      path: 'portal-v1/reports/event-finance',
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
        "const source = $input.first()?.json ?? {};\n" +
        "const body = source.body ?? {};\n" +
        "const query = source.query ?? {};\n" +
        "const headers = source.headers ?? {};\n" +
        "const now = new Date().toISOString();\n" +
        "const requestId = headers['x-request-id'] || headers['X-Request-Id'] || body.request_id || query.request_id || 'reports_event_finance_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);\n" +
        "const authHeader = headers['x-portal-authorization'] || headers['X-Portal-Authorization'] || headers.authorization || headers.Authorization || '';\n" +
        "const match = String(authHeader).match(/^Bearer\\s+(.+)$/i);\n" +
        "function failure(statusCode, code, message, details = {}) {\n" +
        "  return { statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };\n" +
        "}\n" +
        "if (!match || !match[1]) {\n" +
        "  return [{ json: { tokenPresent: false, request_id: requestId, timestamp: now, ...failure(401, 'UNAUTHORIZED', 'Sesi tidak ditemukan. Silakan login.', {}) } }];\n" +
        "}\n" +
        "return [{ json: { tokenPresent: true, token: match[1].trim(), request_id: requestId, timestamp: now, payload: body } }];",
    },
  },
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
      options: { complete: false, ignoreExpiration: false, ignoreNotBefore: false, clockTolerance: 30, algorithm: 'HS256' },
    },
    credentials: { jwtAuth: newCredential('PV App JWT') },
  },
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
        "requestId = requestId || 'reports_event_finance_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);\n" +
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
        "requestId = requestId || 'reports_event_finance_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);\n" +
        "const payload = $items('Extract Bearer Token', 0, 0)?.[0]?.json?.payload ?? {};\n" +
        "function failure(statusCode, code, message, details = {}) {\n" +
        "  return { authorized: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };\n" +
        "}\n" +
        "if (!profile.id) { return [{ json: failure(401, 'INVALID_TOKEN', 'Sesi tidak valid. Silakan login ulang.', {}) }]; }\n" +
        "if (profile.is_active !== true) { return [{ json: failure(403, 'SUSPENDED_USER', 'Akun tidak aktif. Hubungi pengurus.', {}) }]; }\n" +
        "if (profile.approval_status !== 'approved') { return [{ json: failure(403, 'FORBIDDEN', 'Akun belum dapat mengakses endpoint ini.', { approval_status: profile.approval_status ?? null }) }]; }\n" +
        "if (!payload.event_id) { return [{ json: failure(400, 'VALIDATION_ERROR', 'Event ID wajib diisi.', {}) }]; }\n" +
        "return [{ json: { authorized: true, request_id: requestId, timestamp: now, actor: { id: profile.id, email: profile.email, role: profile.role }, eventId: payload.event_id, payload } }];",
    },
  },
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
});

const fetchEvent = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Event',
    position: [2660, -120],
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'events',
      returnAll: false,
      limit: 1,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'id', condition: 'eq', keyValue: expr('{{ $json.eventId }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchAssignments = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Assignments',
    position: [2660, 40],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'event_members',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'event_id', condition: 'eq', keyValue: expr('{{ $items("Authorize Actor", 0, 0)[0].json.eventId }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchIncomes = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Incomes',
    position: [2660, 200],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'non_ipl_incomes',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'event_id', condition: 'eq', keyValue: expr('{{ $items("Authorize Actor", 0, 0)[0].json.eventId }}') }, { keyName: 'scope', condition: 'eq', keyValue: 'event' }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchExpenses = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Expenses',
    position: [2660, 360],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'expenses',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'event_id', condition: 'eq', keyValue: expr('{{ $items("Authorize Actor", 0, 0)[0].json.eventId }}') }, { keyName: 'scope', condition: 'eq', keyValue: 'event' }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchUnits = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Units',
    position: [2940, -120],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: { resource: 'row', operation: 'getAll', tableId: 'units', returnAll: true, filterType: 'none' },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchProfiles = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Approved Profiles',
    position: [2940, 80],
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'profiles',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'approval_status', condition: 'eq', keyValue: 'approved' }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const fetchUnitTargets = node({
  type: 'n8n-nodes-base.supabase',
  version: 1,
  config: {
    name: 'Fetch Event Unit Targets',
    position: [2940, 260],
    executeOnce: true,
    alwaysOutputData: true,
    continueOnFail: true,
    parameters: {
      resource: 'row',
      operation: 'getAll',
      tableId: 'event_unit_targets',
      returnAll: true,
      filterType: 'manual',
      matchType: 'allFilters',
      filters: { conditions: [{ keyName: 'event_id', condition: 'eq', keyValue: expr('{{ $items("Authorize Actor", 0, 0)[0].json.eventId }}') }] },
    },
    credentials: { supabaseApi: newCredential('PV Supabase Service Role') },
  },
});

const buildReportResponse = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Report Response',
    position: [3240, -20],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const actor = $items('Authorize Actor', 0, 0)?.[0]?.json?.actor ?? {};
const payload = $items('Authorize Actor', 0, 0)?.[0]?.json?.payload ?? {};
const requestId = $items('Authorize Actor', 0, 0)?.[0]?.json?.request_id || 'reports_event_finance_' + Date.now();
const now = new Date().toISOString();
const event = $items('Fetch Event', 0, 0)?.[0]?.json ?? null;
const dedupeById = (arr) => Array.from(new Map(arr.filter(item => item && item.id).map(item => [item.id, item])).values());
const allAssignments = dedupeById($items('Fetch Assignments', 0, 0).map(i => i.json || {})).filter(a => !a.revoked_at);
const myAssignments = allAssignments.filter(a => a.profile_id === actor.id);

function failure(statusCode, code, message, details = {}) {
  return { ok: false, statusCode, response: { ok: false, data: null, error: { code, message, details }, meta: { request_id: requestId, timestamp: now } } };
}
if (!event || !event.id || event.deleted_at) {
  return [{ json: failure(404, 'NOT_FOUND', 'Event tidak ditemukan.') }];
}
const canManageGeneral = actor.role === 'admin' || actor.role === 'bendahara';
const eventStatus = String(event.status || 'active');
const isHiddenDraftForWarga = actor.role === 'warga' && eventStatus === 'draft';
const isAssigned = myAssignments.some(a => ['event_leader', 'event_treasurer', 'coordinator_member'].includes(a.assignment_role));
const isPublicFinance = eventStatus === 'active' || (eventStatus === 'completed' && Boolean(event.is_finance_viewable_by_warga));
if (isHiddenDraftForWarga || (!canManageGeneral && !isAssigned && !isPublicFinance)) {
  return [{ json: failure(403, 'FORBIDDEN', 'Anda tidak berhak melihat laporan keuangan event ini.') }];
}

function parseStatus(income) {
  const explicit = String(income?.status || '').trim().toLowerCase();
  if (['pending_qris', 'pending_verification', 'verified', 'rejected', 'cancelled', 'expired', 'failed'].includes(explicit)) {
    return explicit;
  }
  const desc = String(income?.description || '');
  if (desc.includes('[STATUS:rejected]')) return 'rejected';
  if (desc.includes('[STATUS:pending_verification]')) return 'pending_verification';
  return 'verified';
}

const isEventTreasurer = myAssignments.some(a => a.assignment_role === 'event_treasurer');
const canVerifyIncomes = canManageGeneral || isEventTreasurer;
const canSelfPay = eventStatus === 'active' && (canManageGeneral || isAssigned || isPublicFinance);

const units = $items('Fetch Units', 0, 0).map(i => i.json || {}).filter(u => u.id && u.id !== 5 && u.block !== 'Z_DEMO' && !String(u.unit_number || '').includes('DEMO_HIDDEN'));
const profiles = $items('Fetch Approved Profiles', 0, 0).map(i => i.json || {}).filter(p => p.id);
const targetRows = $items('Fetch Event Unit Targets', 0, 0).map(i => i.json || {}).filter(t => t.id && t.unit_id != null);

let actorProfile = {};
try { actorProfile = $items('Fetch Actor Profile', 0, 0)?.[0]?.json ?? {}; } catch (e) {}
const actorId = actorProfile.id || actor.id || null;
const actorEmail = String(actorProfile.email || actor.email || '').trim().toLowerCase();
const accessibleUnitIdSet = new Set();
if (actorProfile.unit_id != null && actorProfile.unit_id !== '') {
  const uid = Number(actorProfile.unit_id);
  if (Number.isFinite(uid)) accessibleUnitIdSet.add(uid);
}
for (const u of units) {
  if (!u || !u.id) continue;
  if (actorId && u.owner_id && String(u.owner_id) === String(actorId)) {
    accessibleUnitIdSet.add(Number(u.id));
  }
}
for (const p of profiles) {
  if (!p || p.unit_id == null || p.unit_id === '') continue;
  if (p.approval_status === 'rejected') continue;
  const isActiveResident = p.is_active !== false;
  const isOwnerRole = String(p.occupancy_status || '').startsWith('owner_');
  if (!isActiveResident && !isOwnerRole) continue;
  const pEmail = String(p.email || '').trim().toLowerCase();
  if ((actorId && String(p.id) === String(actorId)) || (actorEmail && pEmail === actorEmail)) {
    const uid = Number(p.unit_id);
    if (Number.isFinite(uid)) accessibleUnitIdSet.add(uid);
  }
}
const accessibleUnitIds = Array.from(accessibleUnitIdSet);

const incomesRaw = dedupeById($items('Fetch Incomes', 0, 0).map(i => i.json || {})).filter(i => !i.deleted_at);
const incomes = incomesRaw
  .map(i => {
    const st = parseStatus(i);
    const matchReason = String(i.description || '').match(/\\[REASON:([^\\]]+)\\]/);
    return { ...i, status: st, rejection_reason: i.rejection_reason || (matchReason ? matchReason[1] : null) };
  })
  .filter(i => {
    const isOwn = i.recorded_by && String(i.recorded_by) === String(actor.id);
    const isOwnUnit = i.unit_id != null && accessibleUnitIdSet.has(Number(i.unit_id));
    if (['cancelled', 'expired', 'failed'].includes(i.status)) {
      return false;
    }
    if (i.status === 'pending_qris') {
      return isOwn || isOwnUnit;
    }
    if (i.status === 'rejected') {
      return isOwn || isOwnUnit || canVerifyIncomes || isAssigned;
    }
    return true;
  });
const expenses = dedupeById($items('Fetch Expenses', 0, 0).map(i => i.json || {})).filter(e => !e.deleted_at);

const profileMap = new Map(profiles.map(p => [p.id, p]));
const leaderAssign = allAssignments.find(a => a.assignment_role === 'event_leader');
const treasurerAssigns = allAssignments.filter(a => a.assignment_role === 'event_treasurer');
const committee = {
  leader_name: leaderAssign ? (profileMap.get(leaderAssign.profile_id)?.full_name || 'Terdaftar') : null,
  treasurer_names: treasurerAssigns.map(t => profileMap.get(t.profile_id)?.full_name || 'Terdaftar'),
};

const collator = new Intl.Collator('id-ID', { numeric: true, sensitivity: 'base' });
const seenHouseKeys = new Set();
const normalizedUnits = [];
const sortedUnits = [...units].sort((a, b) => {
  const bc = collator.compare(String(a.block || '').trim(), String(b.block || '').trim());
  if (bc !== 0) return bc;
  const uc = collator.compare(String(a.unit_number || '').trim(), String(b.unit_number || '').trim());
  if (uc !== 0) return uc;
  return Number(a.id) - Number(b.id);
});
const pickPreferredProfile = (cands) => {
  const valid = (cands || []).filter(p => p && p.full_name && String(p.full_name).trim());
  if (!valid.length) return null;
  return (
    valid.find(r => r.is_active && r.approval_status === 'approved' && !/test|uji coba/i.test(r.full_name || '')) ||
    valid.find(r => r.is_active && !/test|uji coba/i.test(r.full_name || '')) ||
    valid.find(r => !/test|uji coba/i.test(r.full_name || '')) ||
    valid[0]
  );
};
for (const u of sortedUnits) {
  const block = String(u.block || '').trim();
  const unitNumber = String(u.unit_number || '').trim();
  const key = block.toUpperCase() + '_' + unitNumber.toUpperCase();
  if (seenHouseKeys.has(key)) continue;
  seenHouseKeys.add(key);
  const unitProfiles = profiles.filter(p => String(p.unit_id) === String(u.id) && p.full_name);
  const occupantCandidates = unitProfiles.filter(r => {
    const st = String(r.occupancy_status || '').trim();
    if (st === 'owner_vacant' || st === 'owner_rented') return false;
    return r.is_active !== false;
  });
  const tenantCandidates = occupantCandidates.filter(r => String(r.occupancy_status || '').trim() === 'tenant');
  const chosenOccupant = pickPreferredProfile(tenantCandidates) || pickPreferredProfile(occupantCandidates);
  const chosenOwner = (u.owner_id ? profileMap.get(u.owner_id) : null) || pickPreferredProfile(unitProfiles.filter(r => String(r.occupancy_status || '').trim().startsWith('owner_')));
  const occName = (chosenOccupant?.full_name || '').trim();
  const ownName = (chosenOwner?.full_name || '').trim();
  const displayName = occName && ownName ? (occName.toLowerCase() === ownName.toLowerCase() ? occName : occName + ' / ' + ownName) : (occName || ownName || pickPreferredProfile(unitProfiles)?.full_name?.trim() || '');
  const houseLabel = block && unitNumber ? (block + ' no ' + unitNumber) : (block || unitNumber || ('Unit ' + u.id));
  normalizedUnits.push({
    unit_id: Number(u.id),
    block,
    unit_number: unitNumber,
    is_occupied: u.is_occupied !== false,
    house_label: houseLabel,
    occupant_name: displayName,
    label_no: (block + ' no ' + unitNumber).toLowerCase(),
    label_dash: (block + '-' + unitNumber).toLowerCase(),
  });
}

function resolveUnitId(income) {
  if (income.unit_id !== undefined && income.unit_id !== null && income.unit_id !== '') {
    const uid = Number(income.unit_id);
    if (normalizedUnits.some(u => u.unit_id === uid)) return uid;
  }
  const src = String(income.source_name || '').trim().toLowerCase();
  if (!src) return null;
  const matched = normalizedUnits.filter(u =>
    src === u.label_no || src === u.label_dash || src.endsWith(' - ' + u.label_no) || src.endsWith(' - ' + u.label_dash)
  );
  return matched.length === 1 ? matched[0].unit_id : null;
}

const paidByUnit = new Map();
const pendingByUnit = new Map();
const countByUnit = new Map();
const lastPaidByUnit = new Map();
let totalOtherIncome = 0;

for (const inc of incomes) {
  if (!['verified', 'pending_verification'].includes(inc.status)) continue;
  const uid = resolveUnitId(inc);
  const amt = Number(inc.amount || 0);
  if (inc.status === 'pending_verification') {
    if (uid !== null) pendingByUnit.set(uid, (pendingByUnit.get(uid) || 0) + amt);
    continue;
  }
  if (uid === null) {
    totalOtherIncome += amt;
  } else {
    paidByUnit.set(uid, (paidByUnit.get(uid) || 0) + amt);
    countByUnit.set(uid, (countByUnit.get(uid) || 0) + 1);
    const prevDate = lastPaidByUnit.get(uid);
    if (!prevDate || String(inc.income_date || '') > String(prevDate)) lastPaidByUnit.set(uid, inc.income_date || null);
  }
}

const hasHouseTarget = Boolean(event.has_house_target);
const defaultTarget = hasHouseTarget ? Number(event.house_target_amount || 0) : 0;
const overrideMap = new Map(targetRows.map(t => [Number(t.unit_id), t]));
const rows = [];
let totalHousePaid = 0;
let targetedHouseCount = 0;
let paidHouseCount = 0;
let fullyPaidCount = 0;
let partialCount = 0;
let unpaidCount = 0;

for (const u of normalizedUnits) {
  const paidAmount = paidByUnit.get(u.unit_id) || 0;
  const pendingAmount = pendingByUnit.get(u.unit_id) || 0;
  const ov = overrideMap.get(u.unit_id) || null;
  const hasCustomTarget = Boolean(ov);
  const targetAmount = hasHouseTarget ? (ov ? Number(ov.target_amount || 0) : defaultTarget) : null;
  const remainingAmount = hasHouseTarget ? Math.max(0, targetAmount - paidAmount) : null;
  const excessAmount = hasHouseTarget ? Math.max(0, paidAmount - targetAmount) : 0;
  if (paidAmount > 0) {
    totalHousePaid += paidAmount;
    paidHouseCount += 1;
  }
  let status = 'paid';
  if (hasHouseTarget) {
    if (targetAmount === 0 && paidAmount === 0) {
      status = 'excluded';
    } else {
      if (targetAmount > 0) targetedHouseCount += 1;
      if (paidAmount >= targetAmount && targetAmount > 0) {
        status = excessAmount > 0 ? 'overpaid' : 'paid';
        fullyPaidCount += 1;
      } else if (paidAmount > 0) {
        status = 'partial';
        partialCount += 1;
      } else {
        status = 'unpaid';
        unpaidCount += 1;
      }
    }
  }
  const includeRow = hasHouseTarget ? (paidAmount > 0 || pendingAmount > 0 || (targetAmount !== null && targetAmount > 0)) : (paidAmount > 0 || pendingAmount > 0);
  if (!includeRow) continue;
  rows.push({
    unit_id: u.unit_id,
    block: u.block,
    unit_number: u.unit_number,
    is_occupied: u.is_occupied,
    house_label: u.house_label,
    occupant_name: u.occupant_name,
    target_amount: targetAmount,
    has_custom_target: hasCustomTarget,
    target_notes: ov?.notes ?? null,
    paid_amount: paidAmount,
    pending_amount: pendingAmount,
    remaining_amount: remainingAmount,
    excess_amount: excessAmount,
    payment_count: countByUnit.get(u.unit_id) || 0,
    last_paid_at: lastPaidByUnit.get(u.unit_id) || null,
    status,
  });
}

const filterFrom = payload.from ? new Date(payload.from) : null;
const filterTo = payload.to ? new Date(payload.to) : null;
const filterCategory = payload.category;
const filteredIncomes = incomes.filter(i => {
  if (filterCategory && i.category !== filterCategory) return false;
  const d = new Date(i.income_date);
  if (filterFrom && d < filterFrom) return false;
  if (filterTo && d > filterTo) return false;
  return true;
});
const filteredExpenses = expenses.filter(e => {
  if (filterCategory && e.category !== filterCategory) return false;
  const d = new Date(e.expense_date);
  if (filterFrom && d < filterFrom) return false;
  if (filterTo && d > filterTo) return false;
  return true;
});

const canDownloadAllReceipts = ['pengurus', 'bendahara', 'admin', 'admin_viewer'].includes(actor.role) || isAssigned;

const verifiedIncomes = filteredIncomes.filter(i => i.status === 'verified');
const pendingIncome = filteredIncomes.filter(i => i.status === 'pending_verification').reduce((sum, i) => sum + Number(i.amount || 0), 0);
const totalIncome = verifiedIncomes.reduce((sum, i) => sum + Number(i.amount || 0), 0);
const totalExpense = filteredExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);

const response = {
  ok: true,
  data: {
    report: {
      event: {
        ...event,
        has_house_target: hasHouseTarget,
        house_target_amount: hasHouseTarget ? defaultTarget : null,
        is_finance_viewable_by_warga: Boolean(event.is_finance_viewable_by_warga),
      },
      committee,
      can_download_all_receipts: canDownloadAllReceipts,
      can_verify_incomes: canVerifyIncomes,
      can_self_pay: canSelfPay,
      accessible_unit_ids: accessibleUnitIds,
      unitTargets: targetRows,
      houseSummary: {
        has_house_target: hasHouseTarget,
        default_target_amount: hasHouseTarget ? defaultTarget : null,
        total_house_paid: totalHousePaid,
        total_other_income: totalOtherIncome,
        paid_house_count: paidHouseCount,
        targeted_house_count: targetedHouseCount,
        fully_paid_count: fullyPaidCount,
        partial_count: partialCount,
        unpaid_count: unpaidCount,
        rows,
      },
      totalIncome,
      pendingIncome,
      totalExpense,
      net: totalIncome - totalExpense,
      transactionCount: verifiedIncomes.length + filteredExpenses.length,
      incomes: filteredIncomes.sort((a, b) => new Date(b.income_date) - new Date(a.income_date)),
      expenses: filteredExpenses.sort((a, b) => new Date(b.expense_date) - new Date(a.expense_date)),
    },
  },
  error: null,
  meta: { request_id: requestId, timestamp: now },
};
return [{ json: { ok: true, statusCode: 200, response } }];`,
    },
  },
});

const reportValid = ifElse({
  version: 2.3,
  config: {
    name: 'Report Valid?',
    position: [3520, -20],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true' }, rightValue: true }],
        combinator: 'and',
      },
    },
  },
});

const respondReport = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Report',
    position: [3800, -20],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

const respondReportError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Report Error',
    position: [3800, 160],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

const respondAuthError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Auth Error',
    position: [1000, 280],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

const respondClaimError = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Claim Error',
    position: [1820, 200],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

const respondForbidden = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond Forbidden',
    position: [2660, 520],
    parameters: { respondWith: 'json', responseBody: expr('{{ $json.response }}'), options: { responseCode: expr('{{ $json.statusCode }}'), responseHeaders: jsonHeaders } },
  },
});

export default workflow('pv-api-reports-event-finance', 'PV API - Reports Event Finance')
  .add(reportWebhook)
  .to(extractBearerToken)
  .to(tokenPresent
    .onTrue(verifyAppJwt.to(validateAppClaims).to(claimsValid.onTrue(fetchActorProfile.to(authorizeActor).to(actorAuthorized.onTrue(fetchEvent.to(fetchAssignments.to(fetchIncomes.to(fetchExpenses.to(fetchUnits.to(fetchProfiles.to(fetchUnitTargets.to(buildReportResponse.to(reportValid.onTrue(respondReport).onFalse(respondReportError)))))))))).onFalse(respondForbidden))).onFalse(respondClaimError)))
    .onFalse(respondAuthError));
