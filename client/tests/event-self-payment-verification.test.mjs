import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canSelfPayEvent,
  canDirectVerifyEventIncome,
  canVerifyEventIncome,
  getEventPaymentMethodAvailability,
  canViewPaymentVerification,
} from '../src/services/dataHelpers.js';
import {
  parseIncomeVerificationStatus,
  isEventIncomeCountedInFinance,
  buildEventHouseSummary,
  buildHouseIncomeReceiptMap,
} from '../src/services/eventFinanceHelpers.js';
import {
  createDemoEvent,
  createDemoIncome,
  createDemoEventQrisOrder,
  verifyDemoEventQrisOrder,
  cancelDemoEventQrisOrder,
  approveDemoIncome,
  rejectDemoIncome,
  listDemoIncomes,
  getDemoEventReport,
  getPendingDemoEventIncomes,
} from '../src/services/eventMockData.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

// ── 1. Permission & Method Availability Matrix ───────────────────────────────

const openActiveEvent = { id: 'e1', status: 'active', is_finance_viewable_by_warga: true, deleted_at: null };
const privateActiveEvent = { id: 'e2', status: 'active', is_finance_viewable_by_warga: false, deleted_at: null };
const completedOpenEvent = { id: 'e3', status: 'completed', is_finance_viewable_by_warga: true, deleted_at: null };
const draftOpenEvent = { id: 'e4', status: 'draft', is_finance_viewable_by_warga: true, deleted_at: null };

// Every active event is automatically open to warga/pengurus/bendahara/admin regardless of is_finance_viewable_by_warga
assert.equal(canSelfPayEvent('warga', openActiveEvent), true);
assert.equal(canSelfPayEvent('warga', privateActiveEvent), true);
assert.equal(canSelfPayEvent('pengurus', privateActiveEvent), true);
assert.equal(canSelfPayEvent('warga', completedOpenEvent), false);
assert.equal(canSelfPayEvent('warga', draftOpenEvent), false);

// Committee member / Bendahara / Admin can pay on active events
assert.equal(canSelfPayEvent('warga', privateActiveEvent, { assignmentRole: 'coordinator_member' }), true);
assert.equal(canSelfPayEvent('bendahara', privateActiveEvent), true);
assert.equal(canSelfPayEvent('admin', privateActiveEvent), true);
assert.equal(canSelfPayEvent('admin_viewer', openActiveEvent, { isReadOnly: true, qrisEnabled: true }), true);
assert.equal(canSelfPayEvent('admin_viewer', openActiveEvent, { isReadOnly: true, qrisEnabled: false }), false);

// Who can auto-verify manual reports AND verify incoming warga transfers/cash?
// Rule: ONLY Bendahara Event (of that event), Bendahara Perumahan, and Admin!
assert.equal(canVerifyEventIncome('warga', null), false);
assert.equal(canVerifyEventIncome('warga', 'event_leader'), false);
assert.equal(canVerifyEventIncome('warga', 'coordinator_member'), false);
assert.equal(canVerifyEventIncome('pengurus', null), false);
assert.equal(canVerifyEventIncome('pengurus', 'event_leader'), false);
assert.equal(canVerifyEventIncome('warga', 'event_treasurer'), true);
assert.equal(canVerifyEventIncome('pengurus', 'event_treasurer'), true);
assert.equal(canVerifyEventIncome('bendahara', null), true);
assert.equal(canVerifyEventIncome('admin', null), true);
assert.equal(canVerifyEventIncome('admin_viewer', 'event_treasurer'), false);
assert.equal(canDirectVerifyEventIncome('admin', null, { isReadOnly: true }), false);

// Payment method availability: both warga & pengurus have Transfer Bank, QRIS, and Tunai (proof required -> pending_verification)
assert.deepEqual(
  getEventPaymentMethodAvailability('warga', null, { qrisEnabled: true }),
  { canCash: true, canTransfer: true, canQris: true, isAutoVerifiedManual: false }
);
assert.deepEqual(
  getEventPaymentMethodAvailability('pengurus', 'event_leader', { qrisEnabled: true }),
  { canCash: true, canTransfer: true, canQris: true, isAutoVerifiedManual: false }
);
assert.deepEqual(
  getEventPaymentMethodAvailability('warga', 'event_treasurer', { qrisEnabled: true }),
  { canCash: true, canTransfer: true, canQris: true, isAutoVerifiedManual: true }
);
assert.deepEqual(
  getEventPaymentMethodAvailability('bendahara', null, { qrisEnabled: true }),
  { canCash: true, canTransfer: true, canQris: true, isAutoVerifiedManual: true }
);
assert.deepEqual(
  getEventPaymentMethodAvailability('admin_viewer', null, { qrisEnabled: true, isReadOnly: true }),
  { canCash: false, canTransfer: false, canQris: true, isAutoVerifiedManual: false }
);

// Verification queue visibility
assert.equal(canViewPaymentVerification('warga'), false);
assert.equal(canViewPaymentVerification('pengurus'), false);
assert.equal(canViewPaymentVerification('bendahara'), true);
assert.equal(canViewPaymentVerification('admin'), true);
assert.equal(
  canViewPaymentVerification('warga', { events: [{ event_id: 'e1', assignment_role: 'event_treasurer' }] }),
  true
);
assert.equal(
  canViewPaymentVerification('warga', { events: [{ event_id: 'e1', assignment_role: 'event_leader' }] }),
  false
);

// ── 2. Status Parsing & House Summary Integrity ──────────────────────────────

assert.equal(parseIncomeVerificationStatus({ status: 'pending_qris' }), 'pending_qris');
assert.equal(parseIncomeVerificationStatus({ status: 'pending_verification' }), 'pending_verification');
assert.equal(parseIncomeVerificationStatus({ status: 'verified' }), 'verified');
assert.equal(parseIncomeVerificationStatus({ status: 'rejected' }), 'rejected');
assert.equal(parseIncomeVerificationStatus({ status: 'cancelled' }), 'cancelled');
assert.equal(parseIncomeVerificationStatus({ description: '[STATUS:pending_verification] transfer' }), 'pending_verification');
assert.equal(parseIncomeVerificationStatus({ description: '[STATUS:rejected] [REASON:Buram]' }), 'rejected');

assert.equal(isEventIncomeCountedInFinance({ status: 'verified' }), true);
assert.equal(isEventIncomeCountedInFinance({ status: 'pending_verification' }), false);
assert.equal(isEventIncomeCountedInFinance({ status: 'pending_qris' }), false);
assert.equal(isEventIncomeCountedInFinance({ status: 'rejected' }), false);
assert.equal(isEventIncomeCountedInFinance({ status: 'cancelled' }), false);

const testUnits = [
  { id: 1, block: 'A', unit_number: '01', is_occupied: true },
  { id: 2, block: 'A', unit_number: '02', is_occupied: true },
];
const testResidents = [
  { id: 'u1', unit_id: 1, full_name: 'Andi', is_active: true, approval_status: 'approved' },
  { id: 'u2', unit_id: 2, full_name: 'Budi', is_active: true, approval_status: 'approved' },
];
const testIncomes = [
  { id: 'inc-v', unit_id: 1, amount: 100000, status: 'verified', income_date: '2026-08-10' },
  { id: 'inc-pv', unit_id: 1, amount: 50000, status: 'pending_verification', income_date: '2026-08-11' },
  { id: 'inc-pq', unit_id: 2, amount: 150000, status: 'pending_qris', income_date: '2026-08-11' },
  { id: 'inc-rej', unit_id: 2, amount: 150000, status: 'rejected', income_date: '2026-08-11' },
  { id: 'inc-can', unit_id: 2, amount: 150000, status: 'cancelled', income_date: '2026-08-11' },
];
const summary = buildEventHouseSummary({
  event: { has_house_target: true, house_target_amount: 150000 },
  units: testUnits,
  residents: testResidents,
  incomes: testIncomes,
});
assert.equal(summary.total_house_paid, 100000, 'Only verified incomes count toward paid total');
assert.equal(summary.rows[0].paid_amount, 100000);
assert.equal(summary.rows[0].pending_amount, 50000);
assert.equal(summary.rows[0].remaining_amount, 50000);
assert.equal(summary.rows[1].paid_amount, 0, 'pending_qris/rejected/cancelled must not count as paid');
assert.equal(summary.rows[1].pending_amount, 0, 'pending_qris/rejected/cancelled must not count as pending verification');

const receiptMap = buildHouseIncomeReceiptMap({
  incomes: testIncomes,
  units: testUnits,
  residents: testResidents,
  houseSummary: summary,
});
assert.equal(receiptMap.has('inc-v'), true);
assert.equal(receiptMap.has('inc-pv'), false);
assert.equal(receiptMap.has('inc-pq'), false);
assert.equal(receiptMap.has('inc-rej'), false);

// ── 3. Demo Mode End-to-End Self-Pay & Verification Flows ────────────────────

const flowEvent = createDemoEvent({
  title: 'Event Self-Pay Flow Test',
  event_code: 'EVT-SELF-TEST',
  event_date: '2026-09-10T08:00:00+07:00',
  status: 'active',
  has_house_target: true,
  house_target_amount: 150000,
  is_finance_viewable_by_warga: true,
});

// 3a. Non-QRIS create rejects direct QRIS bypass
assert.throws(
  () =>
    createDemoIncome({
      scope: 'event',
      event_id: flowEvent.id,
      unit_id: 2,
      income_date: '2026-09-01',
      category: 'Iuran Event',
      source_name: 'Siti Rahayu - A no 02',
      amount: 150000,
      payment_method: 'qris',
      description: 'Bypass attempt',
      role: 'warga',
      recorded_by: 'demo-warga',
    }),
  /checkout QRIS/i
);

// 3b. Warga & Pengurus must attach proof for bank_transfer & cash, and enter pending_verification
assert.throws(
  () =>
    createDemoIncome({
      scope: 'event',
      event_id: flowEvent.id,
      unit_id: 2,
      income_date: '2026-09-01',
      category: 'Iuran Event',
      source_name: 'Siti Rahayu - A no 02',
      amount: 150000,
      payment_method: 'cash',
      description: 'Cash without proof',
      role: 'warga',
      recorded_by: 'demo-warga',
    }),
  /Bukti penyerahan uang tunai wajib/i
);
assert.throws(
  () =>
    createDemoIncome({
      scope: 'event',
      event_id: flowEvent.id,
      unit_id: 2,
      income_date: '2026-09-01',
      category: 'Iuran Event',
      source_name: 'Siti Rahayu - A no 02',
      amount: 150000,
      payment_method: 'bank_transfer',
      description: 'Transfer without proof',
      role: 'pengurus',
      recorded_by: 'demo-pengurus',
    }),
  /Bukti transfer bank wajib/i
);

const pengurusCashPending = createDemoIncome({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 2,
  income_date: '2026-09-01',
  category: 'Iuran Event',
  source_name: 'Siti Rahayu - A no 02',
  amount: 50000,
  payment_method: 'cash',
  description: 'Tunai diserahkan ke panitia',
  receipt_file_name: 'serah_terima_tunai.jpg',
  role: 'pengurus',
  recorded_by: 'demo-pengurus',
});
assert.equal(pengurusCashPending.status, 'pending_verification');
const cancelPendingCash = cancelDemoEventQrisOrder({ income_id: pengurusCashPending.id });
assert.equal(cancelPendingCash.status, 'cancelled');

// 3c. Warga bank_transfer -> pending_verification -> approve -> verified
const wargaPending = createDemoIncome({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 2,
  income_date: '2026-09-01',
  category: 'Iuran Event',
  source_name: 'Siti Rahayu - A no 02',
  amount: 75000,
  payment_method: 'bank_transfer',
  description: 'Transfer tahap 1',
  receipt_file_name: 'bukti1.jpg',
  role: 'warga',
  recorded_by: 'demo-warga',
});
assert.equal(wargaPending.status, 'pending_verification');
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 0);
assert.equal(getDemoEventReport(flowEvent.id).pendingIncome, 75000);

const approved = approveDemoIncome(wargaPending.id, { verifiedBy: 'Budi Santoso (Bendahara)' });
assert.equal(approved.status, 'verified');
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 75000);
assert.equal(getDemoEventReport(flowEvent.id).pendingIncome, 0);

// 3d. Warga bank_transfer -> reject with reason -> excluded from finance
const wargaRejectTarget = createDemoIncome({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 2,
  income_date: '2026-09-02',
  category: 'Iuran Event',
  source_name: 'Siti Rahayu - A no 02',
  amount: 75000,
  payment_method: 'bank_transfer',
  description: 'Transfer tahap 2',
  receipt_file_name: 'bukti_buram.jpg',
  role: 'warga',
  recorded_by: 'demo-warga',
});
const rejected = rejectDemoIncome(wargaRejectTarget.id, {
  rejectedBy: 'Pak Hendra (Admin)',
  reason: 'Foto bukti buram',
});
assert.equal(rejected.status, 'rejected');
assert.equal(rejected.rejection_reason, 'Foto bukti buram');
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 75000);

// 3e. Bendahara, Admin, and Event Treasurer reports auto-verify
const bendaharaReport = createDemoIncome({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 1,
  income_date: '2026-09-02',
  category: 'Iuran Event',
  source_name: 'Budi Santoso - A no 01',
  amount: 150000,
  payment_method: 'cash',
  description: 'Tunai langsung ke bendahara',
  role: 'bendahara',
  recorded_by: 'demo-bendahara',
});
assert.equal(bendaharaReport.status, 'verified');

const eventTreasurerReport = createDemoIncome({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 3,
  income_date: '2026-09-02',
  category: 'Iuran Event',
  source_name: 'Ahmad Hidayat - A no 03',
  amount: 150000,
  payment_method: 'bank_transfer',
  description: 'Transfer dicatat bendahara event',
  role: 'warga',
  assignment_role: 'event_treasurer',
  recorded_by: 'p-4',
});
assert.equal(eventTreasurerReport.status, 'verified');
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 375000);

// 3f. QRIS checkout -> starts as pending_qris (excluded from totals), auto-verifies via system inquiry
const qrisOrder = createDemoEventQrisOrder({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 2,
  income_date: '2026-09-03',
  category: 'Iuran Event',
  source_name: 'Siti Rahayu - A no 02',
  amount: 75000,
  description: 'Pelunasan via QRIS',
  recorded_by: 'demo-warga',
});
assert.equal(qrisOrder.base_amount, 75000);
assert.equal(qrisOrder.qris_fee_amount, Math.ceil(75000 * 0.0075));
assert.equal(qrisOrder.total_amount, 75000 + Math.ceil(75000 * 0.0075));
assert.equal(
  listDemoIncomes({ eventId: flowEvent.id }).some((i) => i.qris_order_id === qrisOrder.parent_order_id),
  false,
  'Unpaid pending_qris order must not appear in regular income list'
);
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 375000);

const qrisVerifyRes = verifyDemoEventQrisOrder(qrisOrder.parent_order_id);
assert.equal(qrisVerifyRes.transaction_status, 'settlement');
assert.equal(qrisVerifyRes.income.status, 'verified');
assert.equal(qrisVerifyRes.income.verified_by, null);
assert.match(qrisVerifyRes.income.verification_note, /otomatis oleh sistem/i);
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 450000);

// 3g. QRIS cancellation cleans up pending_qris
const cancelledOrder = createDemoEventQrisOrder({
  scope: 'event',
  event_id: flowEvent.id,
  unit_id: 4,
  amount: 150000,
  category: 'Iuran Event',
  source_name: 'Dewi Lestari - A no 04',
  recorded_by: 'p-5',
});
const cancelRes = cancelDemoEventQrisOrder({ parent_order_id: cancelledOrder.parent_order_id });
assert.equal(cancelRes.status, 'cancelled');
assert.equal(getDemoEventReport(flowEvent.id).totalIncome, 450000);

// 3h. Pending queue scoping for verifiers
assert.ok(getPendingDemoEventIncomes({ role: 'bendahara' }).some((i) => i.id === 'demo-income-pending-1'));
assert.ok(getPendingDemoEventIncomes({ role: 'admin', profileId: 'demo-admin' }).some((i) => i.id === 'demo-income-pending-1'));
assert.equal(getPendingDemoEventIncomes({ role: 'pengurus', profileId: 'demo-pengurus' }).length, 0);
assert.equal(getPendingDemoEventIncomes({ role: 'warga', profileId: 'demo-warga' }).length, 0);

// ── 4. Static SQL, Workflow & UI Contract Checks ─────────────────────────────

const migrationSql = await readFile(
  path.join(repoRoot, 'supabase/migrations/202612020001_event_self_payment_and_verification.sql'),
  'utf8'
);
for (const expected of [
  'create type public.income_verification_status as enum',
  "'pending_qris'",
  "'pending_verification'",
  'create or replace function public.user_owns_or_occupies_unit',
  'create or replace function public.validate_non_ipl_income_verification',
  'INCOME_QRIS_ORDER_REQUIRED',
  'INCOME_REJECTION_REASON_REQUIRED',
  'non_ipl_incomes_select_scoped',
  'non_ipl_incomes_insert_scoped',
  "payment_method in ('bank_transfer', 'cash')",
  "notify pgrst, 'reload schema'",
]) {
  assert.ok(migrationSql.includes(expected), `Migration must include: ${expected}`);
}

const createWorkflow = await readFile(
  path.join(repoRoot, 'docs/production/n8n-workflows/pv-api-incomes-create.workflow.js'),
  'utf8'
);
for (const expected of [
  'USE_QRIS_CHECKOUT_ENDPOINT',
  "isEventTreasurer = myEventAssignment?.assignment_role === 'event_treasurer'",
  'FORBIDDEN_UNIT',
  'PROOF_REQUIRED',
  "['bank_transfer', 'cash'].includes(paymentMethod)",
  'DRIVE_UPLOAD_FAILED',
  "resolvedStatus = isDirectVerifier ? 'verified' : 'pending_verification'",
]) {
  assert.ok(createWorkflow.includes(expected), `incomes/create workflow must enforce: ${expected}`);
}

const reportWorkflow = await readFile(
  path.join(repoRoot, 'docs/production/n8n-workflows/pv-api-reports-event-finance.workflow.js'),
  'utf8'
);
assert.ok(
  reportWorkflow.includes("eventStatus === 'active'") && reportWorkflow.includes('accessibleUnitIdSet'),
  'reports/event-finance workflow must open active events automatically and scope pending_qris/rejected by accessibleUnitIdSet'
);

const verifyWorkflow = await readFile(
  path.join(repoRoot, 'docs/production/n8n-workflows/pv-api-incomes-verify.workflow.js'),
  'utf8'
);
for (const expected of [
  'portal-v1/incomes/verify',
  "assignments.some(a => a.event_id === income.event_id)",
  "currentStatus !== 'pending_verification'",
  'income.verify',
  'income.reject',
]) {
  assert.ok(verifyWorkflow.includes(expected), `incomes/verify workflow must enforce: ${expected}`);
}

const dokuWebhook = await readFile(
  path.join(repoRoot, 'docs/production/n8n-workflows/pv-api-payments-qris-doku-webhook.workflow.js'),
  'utf8'
);
assert.ok(dokuWebhook.includes('EVT-QRIS-') && dokuWebhook.includes('income.qris_verified'));

const [nonIplJsx, paymentModalJsx, eventFinanceJsx] = await Promise.all([
  readFile(path.join(repoRoot, 'client/src/pages/NonIplIncomes.jsx'), 'utf8'),
  readFile(path.join(repoRoot, 'client/src/components/EventPaymentModal.jsx'), 'utf8'),
  readFile(path.join(repoRoot, 'client/src/pages/EventFinance.jsx'), 'utf8'),
]);
assert.ok(
  nonIplJsx.includes('verifyQrisPayment') && nonIplJsx.includes('cancelEventQrisPayment'),
  'NonIplIncomes must verify QRIS via server inquiry rather than auto-inserting income'
);
assert.equal(
  nonIplJsx.includes('123-456-7890'),
  false,
  'NonIplIncomes must not display dummy 123-456-7890 bank account'
);
assert.ok(
  paymentModalJsx.includes('EVENT_BANK_TRANSFER_ACCOUNT')
    && eventFinanceJsx.includes('EVENT_BANK_TRANSFER_ACCOUNT')
    && nonIplJsx.includes('EVENT_BANK_TRANSFER_ACCOUNT'),
  'Event payment views must reference shared EVENT_BANK_TRANSFER_ACCOUNT (BCA 1673206291 a/n Dhani Yudhiantoro)'
);
assert.ok(
  eventFinanceJsx.includes('handleCancelIncome')
    && eventFinanceJsx.includes('handleCheckPendingQrisRow')
    && eventFinanceJsx.includes('fetchQrisSettings'),
  'EventFinance must use fetchQrisSettings and expose cancel & QRIS status actions'
);

const reportsJsx = await readFile(
  path.join(repoRoot, 'client/src/pages/Reports.jsx'),
  'utf8'
);
assert.ok(
  reportsJsx.includes('isEventIncomeCountedInFinance'),
  'Reports must filter non_ipl_incomes to verified items only'
);

const paymentVerificationJsx = await readFile(
  path.join(repoRoot, 'client/src/pages/PaymentVerification.jsx'),
  'utf8'
);
assert.ok(
  paymentVerificationJsx.includes('approveNonIplIncome')
    && paymentVerificationJsx.includes('rejectNonIplIncome')
    && paymentVerificationJsx.includes('treasurerEventIds'),
  'PaymentVerification must support Event transfer verification for Bendahara, Admin, and Event Treasurer'
);

console.log('PASS: event-self-payment-verification tests passed');
