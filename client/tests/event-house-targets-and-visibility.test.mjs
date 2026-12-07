import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isValidDisplayUnit,
  compareUnitsByBlockAndNumber,
  formatHouseLabel,
  pickUnitOccupantName,
  buildNormalizedUnits,
  parseIncomeVerificationStatus,
  stripStatusTags,
  resolveIncomeUnitId,
  buildUnitTargetOverview,
  dedupeRecordsById,
  buildEventHouseSummary,
  buildHouseIncomeReceiptMap,
  getAccessibleUnitIdsForUser,
  canDownloadHouseEventReceipt,
} from '../src/services/eventFinanceHelpers.js';
import {
  buildEventReceiptNo,
  buildEventReceiptFilename,
  buildEventReceiptHtml,
} from '../src/utils/eventReceiptGenerator.js';
import {
  extractGoogleDriveFileId,
  isImagePaymentProof,
  getPaymentProofPreviewUrl,
  getPaymentProofFallbackThumbnailUrl,
  getPaymentProofDirectUrl,
} from '../src/utils/paymentProofUrl.js';
import {
  canViewEvents,
  canManageMasterEvent,
  canManageEventFinance,
  canDownloadAllEventReceipts,
} from '../src/services/dataHelpers.js';
import {
  listDemoEvents,
  getDemoAccess,
  getDemoEventReport,
  createDemoEvent,
  upsertDemoEventUnitTargets,
  getDemoEvent,
} from '../src/services/eventMockData.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

// ── 1. Unit Helper Tests: Sorting, Label & Safe Unit Matching ────────────────

const sampleUnits = [
  { id: 10, block: 'A', unit_number: '10', is_occupied: false },
  { id: 2, block: 'A', unit_number: '2', is_occupied: true },
  { id: 1, block: 'A', unit_number: '1', is_occupied: true },
  { id: 5, block: 'A', unit_number: '05', is_occupied: true }, // id=5 excluded in portal
  { id: 99, block: 'Z_DEMO', unit_number: '99', is_occupied: true },
  { id: 98, block: 'B', unit_number: 'DEMO_HIDDEN_1', is_occupied: true },
  { id: 11, block: 'CB1', unit_number: '10', is_occupied: true },
  { id: 12, block: 'CB1', unit_number: '1', is_occupied: true },
  { id: 13, block: 'CB1', unit_number: '2', is_occupied: true },
  { id: 14, block: 'B', unit_number: '1', is_occupied: true },
];

const sampleResidents = [
  { id: 'r1', unit_id: 1, full_name: 'Pak Andi', is_active: true, approval_status: 'approved' },
  { id: 'r2', unit_id: 2, full_name: 'Ibu Budi', is_active: true, approval_status: 'approved' },
  { id: 'r3', unit_id: 12, full_name: 'Pak Candra', is_active: true, approval_status: 'approved' },
];

const filteredSorted = [...sampleUnits]
  .filter(isValidDisplayUnit)
  .sort(compareUnitsByBlockAndNumber);

assert.deepEqual(
  filteredSorted.map(formatHouseLabel),
  ['A no 1', 'A no 2', 'A no 10', 'B no 1', 'CB1 no 1', 'CB1 no 2', 'CB1 no 10'],
  'Units must exclude hidden/demo rows and sort naturally by block then numeric unit_number'
);

const normalized = buildNormalizedUnits(sampleUnits, sampleResidents);
assert.equal(
  resolveIncomeUnitId({ unit_id: 2, source_name: 'Kas RT' }, normalized),
  2,
  'Explicit unit_id should take precedence over source_name'
);
assert.equal(
  resolveIncomeUnitId({ unit_id: null, source_name: 'Pak Candra - CB1 no 1' }, normalized),
  12,
  'Fallback suffix matching must match CB1 no 1 cleanly without colliding with CB1 no 10'
);
assert.equal(
  resolveIncomeUnitId({ unit_id: null, source_name: 'CB1-1' }, normalized),
  12,
  'Fallback dash format CB1-1 should resolve to unit 12'
);
assert.equal(
  resolveIncomeUnitId({ unit_id: null, source_name: 'Sponsor Toko Bangunan' }, normalized),
  null,
  'Non-house income must return null instead of forcing a unit_id'
);

assert.equal(
  parseIncomeVerificationStatus({ description: '[STATUS:pending_verification] Bukti' }),
  'pending_verification'
);
assert.equal(
  parseIncomeVerificationStatus({ description: '[STATUS:rejected] Salah nominal' }),
  'rejected'
);
assert.equal(
  stripStatusTags('[STATUS:rejected] [REASON:Salah] Catatan asli'),
  'Catatan asli'
);

// ── 2. Aggregation Tests: Target Mode vs Non-Target Mode ─────────────────────

const targetEvent = {
  id: 'evt-target',
  has_house_target: true,
  house_target_amount: 150000,
};

const targetOverrides = [
  { unit_id: 1, target_amount: 200000, notes: 'Panitia inti' },
  { unit_id: 10, target_amount: 0, notes: 'Rumah kosong dikecualikan' },
];

const targetOverview = buildUnitTargetOverview({
  event: targetEvent,
  units: sampleUnits,
  residents: sampleResidents,
  unitTargets: targetOverrides,
});

const ovUnit1 = targetOverview.find((u) => u.unit_id === 1);
const ovUnit2 = targetOverview.find((u) => u.unit_id === 2);
const ovUnit10 = targetOverview.find((u) => u.unit_id === 10);
assert.equal(ovUnit1.target_amount, 200000);
assert.equal(ovUnit1.has_custom_target, true);
assert.equal(ovUnit1.notes, 'Panitia inti');
assert.equal(ovUnit2.target_amount, 150000);
assert.equal(ovUnit2.has_custom_target, false);
assert.equal(ovUnit10.target_amount, 0);
assert.equal(ovUnit10.has_custom_target, true);

const testIncomes = [
  { id: 'i1', unit_id: 1, source_name: 'Pak Andi - A no 1', amount: 200000, income_date: '2026-08-01', status: 'verified' },
  { id: 'i2', unit_id: 2, source_name: 'Ibu Budi - A no 2', amount: 100000, income_date: '2026-08-02', status: 'verified' },
  { id: 'i3', unit_id: 12, source_name: 'Pak Candra - CB1 no 1', amount: 180000, income_date: '2026-08-03', status: 'verified' },
  { id: 'i4', unit_id: 13, source_name: 'CB1 no 2', amount: 50000, income_date: '2026-08-04', description: '[STATUS:pending_verification] Transfer' },
  { id: 'i5', unit_id: 14, source_name: 'B no 1', amount: 90000, income_date: '2026-08-04', description: '[STATUS:rejected] Batal' },
  { id: 'i6', unit_id: 14, source_name: 'B no 1', amount: 150000, income_date: '2026-08-04', deleted_at: '2026-08-05T00:00:00Z' },
  { id: 'i7', unit_id: null, source_name: 'Kas Umum RT', amount: 300000, income_date: '2026-08-05', status: 'verified' },
];

const targetSummary = buildEventHouseSummary({
  event: targetEvent,
  units: sampleUnits,
  residents: sampleResidents,
  unitTargets: targetOverrides,
  incomes: testIncomes,
});

assert.equal(targetSummary.has_house_target, true);
assert.equal(targetSummary.default_target_amount, 150000);
assert.equal(targetSummary.total_house_paid, 480000);
assert.equal(targetSummary.total_other_income, 300000);
assert.equal(targetSummary.paid_house_count, 3);
assert.equal(targetSummary.targeted_house_count, 6); // 7 displayable units minus unit 10 (target 0, paid 0)
assert.equal(targetSummary.fully_paid_count, 2); // unit 1 (paid) + unit 12 (overpaid)
assert.equal(targetSummary.partial_count, 1); // unit 2 (100k of 150k)
assert.equal(targetSummary.unpaid_count, 3); // unit 14, unit 13 (pending only), unit 11
assert.equal(
  targetSummary.rows.some((r) => r.unit_id === 10),
  false,
  'Excluded house with target 0 and paid 0 must not appear in rows'
);

const rowA1 = targetSummary.rows.find((r) => r.unit_id === 1);
const rowA2 = targetSummary.rows.find((r) => r.unit_id === 2);
const rowCB1_1 = targetSummary.rows.find((r) => r.unit_id === 12);
const rowCB1_2 = targetSummary.rows.find((r) => r.unit_id === 13);
const rowB1 = targetSummary.rows.find((r) => r.unit_id === 14);

assert.equal(rowA1.status, 'paid');
assert.equal(rowA1.remaining_amount, 0);
assert.equal(rowA2.status, 'partial');
assert.equal(rowA2.remaining_amount, 50000);
assert.equal(rowCB1_1.status, 'overpaid');
assert.equal(rowCB1_1.remaining_amount, 0);
assert.equal(rowCB1_1.excess_amount, 30000);
assert.equal(rowCB1_2.paid_amount, 0);
assert.equal(rowCB1_2.pending_amount, 50000);
assert.equal(rowCB1_2.remaining_amount, 150000);
assert.equal(rowB1.paid_amount, 0, 'Rejected and soft-deleted incomes must not count');

const nonTargetSummary = buildEventHouseSummary({
  event: { id: 'evt-open', has_house_target: false, house_target_amount: null },
  units: sampleUnits,
  residents: sampleResidents,
  unitTargets: targetOverrides,
  incomes: testIncomes,
});

assert.equal(nonTargetSummary.has_house_target, false);
assert.equal(nonTargetSummary.default_target_amount, null);
assert.equal(nonTargetSummary.total_house_paid, 480000);
assert.equal(nonTargetSummary.total_other_income, 300000);
assert.deepEqual(
  nonTargetSummary.rows.map((r) => r.house_label),
  ['A no 1', 'A no 2', 'CB1 no 1', 'CB1 no 2'],
  'Non-target mode must only show houses with paid or pending payments in sorted block+unit order'
);
assert.equal(nonTargetSummary.rows[0].target_amount, null);
assert.equal(nonTargetSummary.rows[0].remaining_amount, null);

const duplicatedSummary = buildEventHouseSummary({
  event: { id: 'evt-dup', has_house_target: false, house_target_amount: null },
  units: sampleUnits,
  residents: sampleResidents,
  unitTargets: [],
  incomes: [...testIncomes, { ...testIncomes[0] }, { ...testIncomes[1] }],
});
assert.equal(dedupeRecordsById([{ id: 'x', a: 1 }, { id: 'x', a: 2 }]).length, 1);
assert.equal(duplicatedSummary.total_house_paid, 480000, 'Duplicate income IDs must not double-count');
assert.equal(duplicatedSummary.rows[0].payment_count, 1);

// ── 3. Role Permission & Demo Mode Fixture Tests ─────────────────────────────

for (const role of ['warga', 'pengurus', 'bendahara', 'admin', 'admin_viewer']) {
  assert.equal(canViewEvents(role), true, `canViewEvents must allow ${role}`);
}
assert.equal(canViewEvents(null), false);

assert.equal(canManageMasterEvent('admin', false), true);
assert.equal(canManageMasterEvent('bendahara', false), true);
assert.equal(canManageMasterEvent('pengurus', false), false);
assert.equal(canManageMasterEvent('warga', false), false);
assert.equal(canManageMasterEvent('admin_viewer', false), false);
assert.equal(canManageMasterEvent('admin', true), false);

// Event finance create/edit/delete: only bendahara, admin, and event_treasurer (not pengurus/warga)
assert.equal(canManageEventFinance('admin', null, false), true);
assert.equal(canManageEventFinance('bendahara', null, false), true);
assert.equal(canManageEventFinance('pengurus', null, false), false);
assert.equal(canManageEventFinance('pengurus', 'event_leader', false), false);
assert.equal(canManageEventFinance('pengurus', 'coordinator_member', false), false);
assert.equal(canManageEventFinance('warga', null, false), false);
assert.equal(canManageEventFinance('warga', 'event_leader', false), false);
assert.equal(canManageEventFinance('warga', 'event_treasurer', false), true);
assert.equal(canManageEventFinance('pengurus', 'event_treasurer', false), true);
assert.equal(canManageEventFinance('admin_viewer', 'event_treasurer', false), false);
assert.equal(canManageEventFinance('admin', null, true), false);

const wargaEvents = listDemoEvents({ role: 'warga', profileId: 'demo-warga' });
assert.deepEqual(
  wargaEvents.map((e) => e.id).sort(),
  ['demo-event-a', 'demo-event-b'],
  'Warga must see active events and not private completed demo-event-c'
);

const wargaAccess = getDemoAccess({ role: 'warga', profileId: 'demo-warga' });
assert.equal(wargaAccess.global.has_public_finance_events, true);
assert.equal(wargaAccess.global.can_manage_event, false);
assert.deepEqual(
  wargaAccess.events.map((e) => e.event_id).sort(),
  ['demo-event-a', 'demo-event-b']
);
assert.equal(wargaAccess.events.every((e) => e.can_view && !e.can_manage_finance && e.is_public_finance), true);

const reportA = getDemoEventReport('demo-event-a');
assert.equal(reportA.houseSummary.has_house_target, true);
assert.equal(reportA.houseSummary.default_target_amount, 150000);
assert.equal(reportA.houseSummary.total_house_paid, 275000);
assert.equal(reportA.houseSummary.total_other_income, 250000);
assert.equal(reportA.houseSummary.fully_paid_count, 1);
assert.equal(reportA.houseSummary.partial_count, 1);
assert.equal(reportA.houseSummary.unpaid_count, 64);
assert.equal(reportA.houseSummary.rows.length, 66); // 68 mockUnits - id:5 - excluded id:10
assert.equal(reportA.houseSummary.rows[0].house_label, 'A no 01');
assert.equal(reportA.houseSummary.rows.at(-1).house_label, 'H no 10');
assert.ok(reportA.expenses.length >= 1 && Boolean(reportA.expenses[0].receipt_file_url));

const reportB = getDemoEventReport('demo-event-b');
assert.equal(reportB.houseSummary.has_house_target, false);
assert.equal(reportB.houseSummary.rows.length, 1);
assert.equal(reportB.houseSummary.rows[0].house_label, 'A no 02');
assert.equal(reportB.houseSummary.rows[0].paid_amount, 100000);
assert.ok(reportB.expenses.length >= 1 && Boolean(reportB.expenses[0].receipt_file_url));

const created = createDemoEvent({
  title: 'Event Test Sementara',
  event_code: 'EVT-TEST',
  status: 'active',
  has_house_target: true,
  house_target_amount: 125000,
  is_finance_viewable_by_warga: true,
});
assert.equal(getDemoEvent(created.id).has_house_target, true);
assert.equal(getDemoEvent(created.id).house_target_amount, 125000);
const savedTargets = upsertDemoEventUnitTargets(created.id, [
  { unit_id: 2, target_amount: 0, notes: 'Pengecualian uji' },
]);
assert.equal(savedTargets.length, 1);
assert.equal(savedTargets[0].target_amount, 0);

// ── 4. SQL Migration & UI Source Contract Checks ─────────────────────────────

const migrationSql = await readFile(
  path.join(repoRoot, 'supabase/migrations/202611290001_event_house_targets_and_warga_visibility.sql'),
  'utf8'
);
for (const expected of [
  'add column if not exists has_house_target boolean not null default false',
  'add column if not exists house_target_amount numeric(12,2)',
  'add column if not exists is_finance_viewable_by_warga boolean not null default false',
  'create table if not exists public.event_unit_targets',
  'add column if not exists unit_id bigint references public.units(id)',
  'create or replace function public.can_view_event_finance',
  'e.is_finance_viewable_by_warga = true',
  'create policy event_unit_targets_select_scoped',
]) {
  assert.ok(migrationSql.includes(expected), `Migration must include: ${expected}`);
}

const [headerJsx, homeJsx, eventsJsx, eventFinanceJsx, dataServiceJs] = await Promise.all([
  readFile(path.join(repoRoot, 'client/src/components/Header.jsx'), 'utf8'),
  readFile(path.join(repoRoot, 'client/src/pages/Home.jsx'), 'utf8'),
  readFile(path.join(repoRoot, 'client/src/pages/Events.jsx'), 'utf8'),
  readFile(path.join(repoRoot, 'client/src/pages/EventFinance.jsx'), 'utf8'),
  readFile(path.join(repoRoot, 'client/src/services/dataService.js'), 'utf8'),
]);

assert.ok(headerJsx.includes('fetchMyEventAccess') && headerJsx.includes("'Keuangan Event'"));
assert.ok(homeJsx.includes('fetchMyEventAccess') && homeJsx.includes("'Keuangan Event'"));
assert.ok(
  eventsJsx.includes('is_finance_viewable_by_warga')
  && eventsJsx.includes('has_house_target')
  && eventsJsx.includes('EventUnitTargetsModal')
  && eventsJsx.includes('isPengurusOrAbove')
);
assert.ok(
  eventFinanceJsx.includes('Rekap Pembayaran per Rumah')
  && eventFinanceJsx.includes('Sudah Mulai Bayar')
  && eventFinanceJsx.includes('Semua Ber-target')
  && eventFinanceJsx.includes('Masih Kurang / Belum Bayar')
  && eventFinanceJsx.includes('EventUnitTargetsModal')
  && eventFinanceJsx.includes('canManageEventFinance')
  && eventFinanceJsx.includes('buildHouseIncomeReceiptMap')
  && eventFinanceJsx.includes('downloadEventReceipt')
  && eventFinanceJsx.includes('handleDownloadReceipt')
);
assert.ok(dataServiceJs.includes('export async function upsertEventUnitTargets'));

// ── 5. House Income Receipt Sequence & Receipt HTML Generator ────────────────

const receiptUnits = [
  { id: 101, block: 'CB1', unit_number: '6', occupancy_status: 'owner_occupied' },
  { id: 102, block: 'CB2', unit_number: '11', occupancy_status: 'owner_occupied' },
];
const receiptResidents = [
  { id: 'r1', unit_id: 101, full_name: 'Ula H. iswara', occupancy_role: 'owner' },
  { id: 'r2', unit_id: 102, full_name: 'Ardinata setiawan', occupancy_role: 'owner' },
];
const receiptEvent = {
  id: 'evt-pagar',
  code: 'PAGAR2026',
  title: 'Pembangunan Pagar Depan & Taman <Baru>',
  event_date: '2026-11-02',
  location: 'Pagar depan Perumahan Palm Village',
  has_house_target: true,
  house_target_amount: 750000,
};
// Supplied newest-first like API report.incomes
const receiptIncomes = [
  {
    id: 'inc-non-house',
    income_date: '2026-11-26',
    unit_id: null,
    category: 'Kas RT',
    source_name: 'Kas RT Palm Village',
    description: 'Subsidi kas RT',
    amount: 500000,
    payment_method: 'bank_transfer',
  },
  {
    id: 'inc-pending',
    income_date: '2026-11-25',
    unit_id: 102,
    category: 'Patungan',
    source_name: 'Ardinata setiawan - CB2 no 11',
    description: '[STATUS:pending_verification] Cicilan 2',
    amount: 200000,
    payment_method: 'qris',
  },
  {
    id: 'inc-cb2-2',
    income_date: '2026-11-24',
    created_at: '2026-11-24T10:00:00Z',
    unit_id: 102,
    category: 'Patungan',
    source_name: 'Ardinata setiawan - CB2 no 11',
    description: 'CB2 no 11 - Cicilan tahap 2',
    amount: 250000,
    payment_method: 'bank_transfer',
  },
  {
    id: 'inc-cb2-1',
    income_date: '2026-11-17',
    created_at: '2026-11-17T08:00:00Z',
    unit_id: 102,
    category: 'Patungan',
    source_name: 'Ardinata setiawan - CB2 no 11',
    description: 'CB2 no 11 - pembayaran 1',
    amount: 150000,
    payment_method: 'bank_transfer',
  },
  {
    id: 'inc-cb1-1',
    income_date: '2026-11-11',
    created_at: '2026-11-11T09:00:00Z',
    unit_id: 101,
    category: 'Patungan',
    source_name: 'Ula H. iswara - CB1 no 6',
    description: 'CB1 no 6 - Pembayaran 1 - Lunas',
    amount: 750000,
    payment_method: 'bank_transfer',
  },
  {
    id: 'inc-rejected',
    income_date: '2026-11-10',
    unit_id: 101,
    category: 'Patungan',
    source_name: 'Ula H. iswara - CB1 no 6',
    description: '[STATUS:rejected] Duplikat input',
    amount: 750000,
    payment_method: 'cash',
  },
];

const receiptSummary = buildEventHouseSummary({
  event: receiptEvent,
  units: receiptUnits,
  residents: receiptResidents,
  unitTargets: [],
  incomes: receiptIncomes,
});
const receiptMap = buildHouseIncomeReceiptMap({
  incomes: receiptIncomes,
  units: receiptUnits,
  residents: receiptResidents,
  houseSummary: receiptSummary,
  event: receiptEvent,
});

assert.equal(receiptMap.has('inc-non-house'), false, 'Non-house income should not produce house receipt');
assert.equal(receiptMap.has('inc-pending'), false, 'Pending income should not produce receipt');
assert.equal(receiptMap.has('inc-rejected'), false, 'Rejected income should not produce receipt');

const metaCb2First = receiptMap.get('inc-cb2-1');
assert.equal(metaCb2First.payment_sequence, 1);
assert.equal(metaCb2First.house_payment_count, 2);
assert.equal(metaCb2First.cumulative_paid_up_to_this, 150000);
assert.equal(metaCb2First.total_house_paid, 400000);
assert.equal(metaCb2First.target_amount, 750000);
assert.equal(metaCb2First.remaining_amount, 350000);
assert.equal(metaCb2First.house_status, 'partial');

const metaCb2Second = receiptMap.get('inc-cb2-2');
assert.equal(metaCb2Second.payment_sequence, 2);
assert.equal(metaCb2Second.house_payment_count, 2);
assert.equal(metaCb2Second.cumulative_paid_up_to_this, 400000);
assert.equal(metaCb2Second.total_house_paid, 400000);

const metaCb1Single = receiptMap.get('inc-cb1-1');
assert.equal(metaCb1Single.payment_sequence, 1);
assert.equal(metaCb1Single.house_payment_count, 1);
assert.equal(metaCb1Single.total_house_paid, 750000);
assert.equal(metaCb1Single.remaining_amount, 0);
assert.equal(metaCb1Single.house_status, 'paid');

const receiptNo = buildEventReceiptNo({
  event: receiptEvent,
  income: receiptIncomes[3],
  receiptMeta: metaCb2First,
});
assert.match(receiptNo, /^PV\/EVT\/PAGAR2026\/CB2-11\/KE-1\//);
assert.equal(
  buildEventReceiptFilename({ event: receiptEvent, receiptMeta: metaCb2First, income: receiptIncomes[3] }),
  'Kuitansi-PAGAR2026-CB2-no-11-Ke1.html'
);

const receiptHtml1 = buildEventReceiptHtml({
  event: receiptEvent,
  income: receiptIncomes[3],
  receiptMeta: metaCb2First,
  committee: { leader_name: 'Hardiansyah', treasurer_names: ['Dhani Yudhiantoro'] },
});
assert.ok(receiptHtml1.includes('Pembayaran ke-1 (dari 2x setoran rumah ini)'));
assert.ok(receiptHtml1.includes('Akumulasi s/d Pembayaran ke-1'));
assert.ok(receiptHtml1.includes('Total Sudah Dibayarkan (2x setoran)'));
assert.ok(receiptHtml1.includes('400.000'));
assert.ok(receiptHtml1.includes('150.000'));
assert.ok(receiptHtml1.includes('Kurang Rp'));
assert.ok(receiptHtml1.includes('350.000'));
assert.ok(receiptHtml1.includes('Dhani Yudhiantoro'));
assert.ok(receiptHtml1.includes('&lt;Baru&gt;'), 'Must HTML-escape special chars in event title');
assert.equal(receiptHtml1.includes('<Baru>'), false);

const receiptHtmlCb1 = buildEventReceiptHtml({
  event: receiptEvent,
  income: receiptIncomes[4],
  receiptMeta: metaCb1Single,
  committee: { leader_name: 'Hardiansyah', treasurer_names: ['Dhani Yudhiantoro'] },
});
assert.ok(receiptHtmlCb1.includes('Pembayaran ke-1'));
assert.ok(receiptHtmlCb1.includes('750.000'));
assert.ok(receiptHtmlCb1.includes('Lunas'));

// ── 6. Receipt Download Scoped to Owner & Occupying Resident Only ────────────

const scopedUnits = [
  { id: 101, block: 'CB1', unit_number: '6', owner_id: 'owner-cb1-6' },
  { id: 102, block: 'CB2', unit_number: '11', owner_id: 'owner-cb2-11' },
];
const scopedResidents = [
  {
    id: 'owner-cb1-6',
    unit_id: 101,
    email: 'owner.cb16@example.com',
    occupancy_status: 'owner_rented',
    is_active: true,
    approval_status: 'approved',
  },
  {
    id: 'tenant-cb1-6',
    unit_id: 101,
    email: 'tenant.cb16@example.com',
    occupancy_status: 'tenant',
    is_active: true,
    approval_status: 'approved',
  },
  {
    id: 'old-tenant-cb1-6',
    unit_id: 101,
    email: 'old.tenant@example.com',
    occupancy_status: 'tenant',
    is_active: false,
    approval_status: 'approved',
  },
  {
    id: 'treasurer-cb2-1',
    unit_id: 99,
    email: 'dhani@example.com',
    occupancy_status: 'owner_occupied',
    is_active: true,
    approval_status: 'approved',
  },
];

// Absent/renting owner can download receipt for owned house only
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    profile: { id: 'owner-cb1-6', role: 'warga', unit_id: null, email: 'owner.cb16@example.com' },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  true
);
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 102,
    profile: { id: 'owner-cb1-6', role: 'warga', unit_id: null, email: 'owner.cb16@example.com' },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  false
);

// Occupying tenant can download receipt for occupied house only
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    profile: { id: 'tenant-cb1-6', role: 'warga', unit_id: 101, occupancy_status: 'tenant' },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  true
);
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 102,
    profile: { id: 'tenant-cb1-6', role: 'warga', unit_id: 101, occupancy_status: 'tenant' },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  false
);

// Non-panitia neighbor (unrelated unit) CANNOT download other house's receipt
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    role: 'warga',
    profile: { id: 'neighbor-cb2-1', role: 'warga', unit_id: 99 },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  false
);

// Pengurus, panitia (committee), bendahara, and admin CAN download all residents' receipts
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    role: 'pengurus',
    profile: { id: 'pengurus-99', role: 'pengurus', unit_id: 99 },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  true
);
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    role: 'bendahara',
    profile: { id: 'treasurer-cb2-1', role: 'bendahara', unit_id: 99 },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  true
);
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    role: 'admin',
    profile: { id: 'admin-no-unit', role: 'admin', unit_id: null },
    units: scopedUnits,
    residents: scopedResidents,
  }),
  true
);
for (const committeeRole of ['event_leader', 'event_treasurer', 'coordinator_member']) {
  assert.equal(
    canDownloadHouseEventReceipt({
      unitId: 101,
      role: 'warga',
      assignmentRole: committeeRole,
      profile: { id: 'panitia-warga', role: 'warga', unit_id: 99 },
      units: scopedUnits,
      residents: scopedResidents,
    }),
    true,
    `Committee role ${committeeRole} must be allowed to download all receipts`
  );
}
assert.equal(canDownloadAllEventReceipts('warga', null), false);
assert.equal(canDownloadAllEventReceipts('warga', 'coordinator_member'), true);
assert.equal(canDownloadAllEventReceipts('pengurus', null), true);
assert.equal(canDownloadAllEventReceipts('bendahara', null), true);
assert.equal(canDownloadAllEventReceipts('admin', null), true);

// Inactive ex-tenant with no active unit_id CANNOT download
assert.equal(
  canDownloadHouseEventReceipt({
    unitId: 101,
    profile: { id: 'old-tenant-cb1-6', role: 'warga', unit_id: null, email: 'old.tenant@example.com' },
    units: [{ id: 101, block: 'CB1', unit_number: '6' }],
    residents: scopedResidents,
  }),
  false
);

// Server-side report.accessible_unit_ids handles production when /units/list omits owner_id
const accessibleViaServer = getAccessibleUnitIdsForUser({
  profile: { id: 'absent-owner', role: 'warga', unit_id: null },
  units: [{ id: 101, block: 'CB1', unit_number: '6' }],
  residents: [],
  report: { accessible_unit_ids: [101] },
});
assert.equal(accessibleViaServer.has(101), true);
assert.equal(accessibleViaServer.has(102), false);

// ── 7. Payment Proof Preview URL & Modal Contract ───────────────────────────

const driveReceipt = {
  receipt_file_url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/view?usp=sharing',
  receipt_file_name: 'bukti-transfer.jpg',
};
assert.equal(extractGoogleDriveFileId(driveReceipt.receipt_file_url), '1AbCdEfGhIjKlMnOpQrStUvWxYz123456');
assert.equal(isImagePaymentProof(driveReceipt), true);
assert.equal(
  getPaymentProofPreviewUrl(driveReceipt),
  'https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456=w1200'
);
assert.equal(
  getPaymentProofFallbackThumbnailUrl(driveReceipt),
  'https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrStUvWxYz123456&sz=w1200'
);
assert.equal(
  getPaymentProofDirectUrl(driveReceipt),
  'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/view'
);

const drivePdfReceipt = {
  receipt_file_url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/view',
  receipt_file_name: 'kuitansi.pdf',
  receipt_file_mime_type: 'application/pdf',
};
assert.equal(isImagePaymentProof(drivePdfReceipt), false);
assert.equal(
  getPaymentProofDirectUrl(drivePdfReceipt),
  'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/view'
);

const proofPreviewModalJsx = await readFile(
  path.join(repoRoot, 'client/src/components/ProofPreviewModal.jsx'),
  'utf8'
);
assert.ok(
  proofPreviewModalJsx.includes('Buka di Halaman Baru')
  && proofPreviewModalJsx.includes('Memuat preview bukti')
  && proofPreviewModalJsx.includes('onError={handleImageError}')
  && proofPreviewModalJsx.includes('Masih belum kelihatan')
);
assert.ok(
  eventFinanceJsx.includes('getAccessibleUnitIdsForUser')
  && eventFinanceJsx.includes('ProofPreviewModal')
  && eventFinanceJsx.includes('setProofPreviewState')
  && eventFinanceJsx.includes('canDownloadReceipt')
  && eventFinanceJsx.includes('isHiddenDraftForWarga')
);
assert.ok(eventsJsx.includes("String(e.status || 'active') === 'draft'"));

// ── 8. Draft Events Must Not Appear for Warga ───────────────────────────────

const draftEvent = createDemoEvent({
  title: 'Event Draft Internal',
  event_code: 'EVT-DRAFT',
  status: 'draft',
  has_house_target: false,
  is_finance_viewable_by_warga: true,
});
assert.equal(
  listDemoEvents({ role: 'admin', profileId: 'demo-admin' }).some((e) => e.id === draftEvent.id),
  true,
  'Admin must still see draft events'
);
assert.equal(
  listDemoEvents({ role: 'warga', profileId: 'demo-warga' }).some((e) => e.id === draftEvent.id),
  false,
  'Warga must never see draft events'
);
assert.equal(
  getDemoAccess({ role: 'warga', profileId: 'demo-warga' }).events.some((e) => e.event_id === draftEvent.id),
  false,
  'Warga access summary must exclude draft events'
);

const autoOpenedActiveEvent = createDemoEvent({
  title: 'Event Aktif Otomatis Terbuka',
  event_code: 'EVT-AUTO-ACTIVE',
  status: 'active',
  has_house_target: false,
  is_finance_viewable_by_warga: false,
});
assert.equal(
  listDemoEvents({ role: 'warga', profileId: 'demo-warga' }).some((e) => e.id === autoOpenedActiveEvent.id),
  true,
  'Every active event must automatically open to warga even without is_finance_viewable_by_warga'
);
assert.equal(
  getDemoAccess({ role: 'warga', profileId: 'demo-warga' }).events.some((e) => e.event_id === autoOpenedActiveEvent.id),
  true,
  'Warga access summary must automatically include active events'
);

for (const relWorkflowPath of [
  'docs/production/n8n-workflows/pv-api-events-list.workflow.js',
  'docs/production/n8n-workflows/pv-api-events-my-access.workflow.js',
  'docs/production/n8n-workflows/pv-api-events-detail.workflow.js',
  'docs/production/n8n-workflows/pv-api-reports-event-finance.workflow.js',
]) {
  const wfContent = await readFile(path.join(repoRoot, relWorkflowPath), 'utf8');
  assert.ok(wfContent.includes('isHiddenDraftForWarga'), `${relWorkflowPath} must block draft events for warga`);
}

// ── 9. House Display Name ("nama penghuni / nama pemilik") ───────────────────

const ownerOccupiedName = pickUnitOccupantName(
  { id: 2, block: 'A', unit_number: '02', owner_id: 'demo-warga' },
  [
    { id: 'demo-warga', unit_id: 2, full_name: 'Siti Rahayu', occupancy_status: 'owner_occupied', is_active: true, approval_status: 'approved' },
  ]
);
assert.equal(ownerOccupiedName, 'Siti Rahayu', 'Owner occupying own home must not duplicate name');

const rentedWithOwnerSameUnit = pickUnitOccupantName(
  { id: 3, block: 'A', unit_number: '03', owner_id: 'p-4' },
  [
    { id: 'p-4', unit_id: 3, full_name: 'Ahmad Hidayat', occupancy_status: 'owner_rented', is_active: true, approval_status: 'approved' },
    { id: 'p-4b', unit_id: 3, full_name: 'Eko Prasetyo', occupancy_status: 'tenant', is_active: true, approval_status: 'approved' },
  ]
);
assert.equal(rentedWithOwnerSameUnit, 'Eko Prasetyo / Ahmad Hidayat', 'Rented home must format as "penghuni / pemilik"');

const rentedWithAbsentOwner = pickUnitOccupantName(
  { id: 4, block: 'A', unit_number: '04', owner_id: 'owner-4' },
  [
    { id: 'owner-4', unit_id: null, full_name: 'Hendra Wijaya', occupancy_status: 'owner_rented', is_active: true, approval_status: 'approved' },
    { id: 'tenant-4', unit_id: 4, full_name: 'Rani Putri', occupancy_status: 'tenant', is_active: true, approval_status: 'approved' },
  ]
);
assert.equal(rentedWithAbsentOwner, 'Rani Putri / Hendra Wijaya', 'Must pair tenant with owner matched via unit.owner_id');

const vacantOwnerName = pickUnitOccupantName(
  { id: 10, block: 'A', unit_number: '10', owner_id: 'owner-10' },
  [
    { id: 'owner-10', unit_id: 10, full_name: 'Pak Dani', occupancy_status: 'owner_vacant', is_active: true, approval_status: 'approved' },
  ]
);
assert.equal(vacantOwnerName, 'Pak Dani', 'Vacant owned home falls back cleanly to owner name alone');

assert.ok(eventFinanceJsx.includes('Penghuni / Pemilik'));
assert.ok(
  eventFinanceJsx.includes('canDownloadAllEventReceipts')
  && eventFinanceJsx.includes('canDownloadAllReceipts')
);

console.log('PASS: event-house-targets-and-visibility tests passed');
