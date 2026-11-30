import { mockUnits, mockProfiles } from './mockData.js';
import { buildEventHouseSummary } from './eventFinanceHelpers.js';

// Small, isolated event-finance fixture used only by demo mode.
// Keeping it outside mockData.js avoids changing the existing IPL/expense
// fixtures and makes event-scoped behavior testable without a backend.

const events = [
  {
    id: 'demo-event-a',
    event_code: 'EVT-DEMO-A',
    title: 'Kerja Bakti & Syukuran Taman',
    description: 'Kegiatan kebersihan bersama warga Palm Village dengan target iuran per rumah.',
    event_date: '2026-08-09T07:00:00+07:00',
    end_date: '2026-08-09T12:00:00+07:00',
    location: 'Lapangan Palm Village',
    status: 'active',
    documentation_url: 'https://drive.google.com/drive/folders/demo-kerja-bakti',
    has_house_target: true,
    house_target_amount: 150000,
    is_finance_viewable_by_warga: true,
    deleted_at: null,
  },
  {
    id: 'demo-event-b',
    event_code: 'EVT-DEMO-B',
    title: 'Perayaan HUT Kemerdekaan',
    description: 'Patungan sukarela warga untuk acara 17 Agustus (tanpa target nominal per rumah).',
    event_date: '2026-08-17T15:00:00+07:00',
    end_date: null,
    location: 'Balai Warga',
    status: 'active',
    documentation_url: '',
    has_house_target: false,
    house_target_amount: null,
    is_finance_viewable_by_warga: true,
    deleted_at: null,
  },
  {
    id: 'demo-event-c',
    event_code: 'EVT-DEMO-C',
    title: 'Rapat Internal Panitia (Privat)',
    description: 'Event internal panitia yang laporan keuangannya belum dibuka untuk warga.',
    event_date: '2026-09-01T19:00:00+07:00',
    end_date: null,
    location: 'Club House',
    status: 'active',
    documentation_url: '',
    has_house_target: false,
    house_target_amount: null,
    is_finance_viewable_by_warga: false,
    deleted_at: null,
  },
];

const unitTargets = [
  {
    id: 'demo-target-1',
    event_id: 'demo-event-a',
    unit_id: 1,
    target_amount: 200000,
    notes: 'Kontribusi koordinator',
  },
  {
    id: 'demo-target-2',
    event_id: 'demo-event-a',
    unit_id: 10,
    target_amount: 0,
    notes: 'Rumah kosong dikecualikan',
  },
];

const members = [
  {
    id: 'demo-member-a1',
    event_id: 'demo-event-a',
    profile_id: 'demo-admin',
    profile_name: 'Pak Hendra (Admin)',
    assignment_role: 'event_treasurer',
    custom_role_title: 'Bendahara Event',
    revoked_at: null,
  },
  {
    id: 'demo-member-a2',
    event_id: 'demo-event-a',
    profile_id: 'demo-pengurus',
    profile_name: 'Ibu Ratna (Koordinator Palm Village)',
    assignment_role: 'event_leader',
    custom_role_title: 'Ketua Pelaksana',
    revoked_at: null,
  },
];

const incomes = [
  {
    id: 'demo-income-1',
    income_date: '2026-08-10',
    scope: 'general',
    event_id: null,
    unit_id: null,
    category: 'Donasi Kebersihan',
    source_name: 'Pak Hendra (Warga Blok A-01)',
    amount: 150000,
    payment_method: 'bank_transfer',
    reference_number: 'TRX-DON-881',
    description: 'Donasi sukarela pengadaan tempat sampah taman.',
    receipt_file_url: 'https://images.unsplash.com/photo-1554224155-8d04cb21cd6c?auto=format&fit=crop&q=80&w=800',
    receipt_file_name: 'bukti_transfer_donasi_taman.jpg',
    status: 'verified',
    verified_by: 'demo-admin',
    verified_at: '2026-08-10T10:30:00.000Z',
    rejection_reason: null,
    created_at: '2026-08-10T09:00:00.000Z',
    updated_at: '2026-08-10T10:30:00.000Z',
    deleted_at: null,
  },
  {
    id: 'demo-income-2',
    income_date: '2026-08-05',
    scope: 'event',
    event_id: 'demo-event-a',
    unit_id: 2,
    category: 'Iuran Event',
    source_name: 'Siti Rahayu - A no 02',
    amount: 75000,
    payment_method: 'bank_transfer',
    reference_number: 'TRX-EVT-A02',
    description: 'Cicilan tahap 1 kerja bakti',
    receipt_file_url: 'https://images.unsplash.com/photo-1554224154-26032ffc0d07?auto=format&fit=crop&q=80&w=800',
    receipt_file_name: 'bukti_transfer_a02.png',
    status: 'verified',
    verified_by: 'demo-admin',
    verified_at: '2026-08-05T14:20:00.000Z',
    rejection_reason: null,
    created_at: '2026-08-05T14:20:00.000Z',
    updated_at: '2026-08-05T14:20:00.000Z',
    deleted_at: null,
  },
  {
    id: 'demo-income-3',
    income_date: '2026-08-06',
    scope: 'event',
    event_id: 'demo-event-a',
    unit_id: 1,
    category: 'Iuran Event',
    source_name: 'Budi Santoso (Bendahara) - A no 01',
    amount: 200000,
    payment_method: 'cash',
    reference_number: null,
    description: 'Lunas kontribusi koordinator',
    receipt_file_url: null,
    receipt_file_name: null,
    status: 'verified',
    verified_by: 'demo-admin',
    verified_at: '2026-08-06T11:00:00.000Z',
    rejection_reason: null,
    created_at: '2026-08-06T11:00:00.000Z',
    updated_at: '2026-08-06T11:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'demo-income-4',
    income_date: '2026-08-07',
    scope: 'event',
    event_id: 'demo-event-a',
    unit_id: null,
    category: 'Kas RT',
    source_name: 'Subsidi Kas Umum RT',
    amount: 250000,
    payment_method: 'bank_transfer',
    reference_number: 'KAS-001',
    description: 'Tambahan kas untuk konsumsi warga',
    receipt_file_url: null,
    receipt_file_name: null,
    status: 'verified',
    verified_by: 'demo-admin',
    verified_at: '2026-08-07T09:00:00.000Z',
    rejection_reason: null,
    created_at: '2026-08-07T09:00:00.000Z',
    updated_at: '2026-08-07T09:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'demo-income-5',
    income_date: '2026-08-12',
    scope: 'event',
    event_id: 'demo-event-b',
    unit_id: 2,
    category: 'Patungan HUT RI',
    source_name: 'Siti Rahayu - A no 02',
    amount: 100000,
    payment_method: 'qris',
    reference_number: 'QR-HUT-02',
    description: 'Partisipasi lomba anak & konsumsi',
    receipt_file_url: 'https://images.unsplash.com/photo-1563986768609-322da13575f3?auto=format&fit=crop&q=80&w=800',
    receipt_file_name: 'qris_hut_a02.jpg',
    status: 'verified',
    verified_by: 'demo-admin',
    verified_at: '2026-08-12T10:00:00.000Z',
    rejection_reason: null,
    created_at: '2026-08-12T10:00:00.000Z',
    updated_at: '2026-08-12T10:00:00.000Z',
    deleted_at: null,
  },
];

const expenses = [
  {
    id: 'demo-event-expense-1',
    expense_date: '2026-08-08',
    date: '2026-08-08',
    scope: 'event',
    event_id: 'demo-event-a',
    category: 'Konsumsi',
    amount: 185000,
    description: 'Snack & air mineral kerja bakti',
    receipt_file_url: 'https://images.unsplash.com/photo-1554224155-6726b3ff858f?auto=format&fit=crop&q=80&w=800',
    receipt_file_name: 'nota_konsumsi_kerja_bakti.jpg',
    created_at: '2026-08-08T12:00:00.000Z',
    deleted_at: null,
  },
  {
    id: 'demo-event-expense-2',
    expense_date: '2026-08-13',
    date: '2026-08-13',
    scope: 'event',
    event_id: 'demo-event-b',
    category: 'Perlengkapan Lomba',
    amount: 75000,
    description: 'Pembelian bendera & hadiah lomba anak',
    receipt_file_url: 'https://images.unsplash.com/photo-1554224155-6726b3ff858f?auto=format&fit=crop&q=80&w=800',
    receipt_file_name: 'nota_lomba_hut.jpg',
    created_at: '2026-08-13T12:00:00.000Z',
    deleted_at: null,
  },
];

function activeEvent(event) {
  return !event.deleted_at;
}

function isOpenToWarga(event) {
  return (
    activeEvent(event)
    && Boolean(event.is_finance_viewable_by_warga)
    && (event.status === 'active' || event.status === 'completed')
  );
}

export function listDemoEvents({ role, profileId, includeDeleted = false } = {}) {
  const visible = includeDeleted ? events : events.filter(activeEvent);
  if (role === 'admin' || role === 'bendahara' || role === 'admin_viewer') {
    return visible.map((event) => ({
      ...event,
      is_public_finance: isOpenToWarga(event),
    }));
  }
  const assignedIds = new Set(
    profileId
      ? members.filter((member) => member.profile_id === profileId && !member.revoked_at).map((member) => member.event_id)
      : []
  );
  return visible
    .filter((event) => {
      if (role === 'warga' && String(event.status || 'active') === 'draft') return false;
      return assignedIds.has(event.id) || isOpenToWarga(event);
    })
    .map((event) => ({
      ...event,
      is_assigned: assignedIds.has(event.id),
      is_public_finance: isOpenToWarga(event),
    }));
}

export function getDemoEvent(eventId) {
  const event = events.find((item) => item.id === eventId && activeEvent(item));
  return event ? { ...event, is_public_finance: isOpenToWarga(event) } : null;
}

export function createDemoEvent(payload) {
  const created = {
    id: `demo-event-${Date.now()}`,
    ...payload,
    has_house_target: Boolean(payload.has_house_target),
    house_target_amount: payload.has_house_target ? Number(payload.house_target_amount || 0) : null,
    is_finance_viewable_by_warga: Boolean(payload.is_finance_viewable_by_warga),
    deleted_at: null,
  };
  events.unshift(created);
  return { ...created };
}

export function updateDemoEvent(eventId, payload) {
  const idx = events.findIndex((e) => e.id === eventId && activeEvent(e));
  if (idx < 0) return null;
  const hasHouseTarget = payload.has_house_target !== undefined
    ? Boolean(payload.has_house_target)
    : Boolean(events[idx].has_house_target);
  events[idx] = {
    ...events[idx],
    ...payload,
    has_house_target: hasHouseTarget,
    house_target_amount: hasHouseTarget
      ? Number(payload.house_target_amount !== undefined ? payload.house_target_amount : (events[idx].house_target_amount || 0))
      : null,
    is_finance_viewable_by_warga: payload.is_finance_viewable_by_warga !== undefined
      ? Boolean(payload.is_finance_viewable_by_warga)
      : Boolean(events[idx].is_finance_viewable_by_warga),
  };
  return { ...events[idx] };
}

export function upsertDemoEventUnitTargets(eventId, targets = []) {
  for (const row of targets) {
    const unitId = Number(row.unit_id);
    const existingIdx = unitTargets.findIndex(
      (t) => t.event_id === eventId && Number(t.unit_id) === unitId
    );
    if (row.target_amount === null || row.target_amount === undefined || row.target_amount === '') {
      if (existingIdx >= 0) unitTargets.splice(existingIdx, 1);
    } else if (existingIdx >= 0) {
      unitTargets[existingIdx] = {
        ...unitTargets[existingIdx],
        target_amount: Number(row.target_amount),
        notes: row.notes || null,
      };
    } else {
      unitTargets.push({
        id: `demo-target-${Date.now()}-${unitId}`,
        event_id: eventId,
        unit_id: unitId,
        target_amount: Number(row.target_amount),
        notes: row.notes || null,
      });
    }
  }
  return unitTargets.filter((t) => t.event_id === eventId).map((t) => ({ ...t }));
}

export function getDemoMembers(eventId) {
  return members.filter((member) => member.event_id === eventId).map((member) => ({ ...member }));
}

export function getDemoAccess({ role, profileId } = {}) {
  const isGlobalViewer = role === 'admin' || role === 'bendahara' || role === 'admin_viewer';
  const assignedMap = new Map(
    members
      .filter((member) => member.profile_id === profileId && !member.revoked_at)
      .map((member) => [member.event_id, member])
  );

  const eventAccessList = events
    .filter(activeEvent)
    .map((event) => {
      const assignment = assignedMap.get(event.id) || null;
      const publicFinance = isOpenToWarga(event);
      const isHiddenDraftForWarga = role === 'warga' && String(event.status || 'active') === 'draft';
      const canView = !isHiddenDraftForWarga && (isGlobalViewer || Boolean(assignment) || publicFinance);
      return {
        event_id: event.id,
        assignment_role: assignment?.assignment_role || null,
        is_assigned: Boolean(assignment),
        is_public_finance: publicFinance,
        can_view: canView,
        can_manage_finance: role === 'admin' || role === 'bendahara' || assignment?.assignment_role === 'event_treasurer',
        can_manage_event: role === 'admin' || role === 'bendahara',
      };
    })
    .filter((item) => item.can_view);

  return {
    global: {
      can_view_all_events: isGlobalViewer,
      can_manage_event: role === 'admin' || role === 'bendahara',
      can_manage_general_finance: role === 'admin' || role === 'bendahara',
      has_public_finance_events: eventAccessList.some((item) => item.is_public_finance),
      can_access_events_menu: isGlobalViewer || role === 'pengurus' || eventAccessList.length > 0,
    },
    events: eventAccessList,
  };
}

export function listDemoIncomes({ eventId, scope, status } = {}) {
  return incomes
    .filter((income) => !income.deleted_at)
    .filter((income) => !scope || income.scope === scope)
    .filter((income) => !eventId || income.event_id === eventId)
    .filter((income) => !status || income.status === status)
    .map((income) => ({ ...income }));
}

export function createDemoIncome(payload) {
  const isWarga = payload.is_warga === true || payload.role === 'warga';
  const defaultStatus = isWarga ? 'pending_verification' : (payload.status || 'verified');
  const income = {
    id: `demo-income-${Date.now()}`,
    ...payload,
    unit_id: payload.unit_id != null && payload.unit_id !== '' ? Number(payload.unit_id) : null,
    amount: Number(payload.amount),
    status: defaultStatus,
    verified_by: defaultStatus === 'verified' ? (payload.recorded_by || 'demo-admin') : null,
    verified_at: defaultStatus === 'verified' ? new Date().toISOString() : null,
    rejection_reason: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    deleted_at: null,
  };
  incomes.unshift(income);
  return { ...income };
}

export function updateDemoIncome(id, payload) {
  const index = incomes.findIndex((income) => income.id === id && !income.deleted_at);
  if (index < 0) return null;
  incomes[index] = {
    ...incomes[index],
    ...payload,
    unit_id: payload.unit_id !== undefined
      ? (payload.unit_id != null && payload.unit_id !== '' ? Number(payload.unit_id) : null)
      : incomes[index].unit_id,
    amount: Number(payload.amount !== undefined ? payload.amount : incomes[index].amount),
    updated_at: new Date().toISOString(),
  };
  return { ...incomes[index] };
}

export function approveDemoIncome(id, { verifiedBy = 'Demo Admin', note = '' } = {}) {
  const index = incomes.findIndex((income) => income.id === id && !income.deleted_at);
  if (index < 0) return null;
  incomes[index] = {
    ...incomes[index],
    status: 'verified',
    verified_by: verifiedBy,
    verified_at: new Date().toISOString(),
    rejection_reason: null,
    verification_note: note,
    updated_at: new Date().toISOString(),
  };
  return { ...incomes[index] };
}

export function rejectDemoIncome(id, { rejectedBy = 'Demo Admin', reason = '' } = {}) {
  const index = incomes.findIndex((income) => income.id === id && !income.deleted_at);
  if (index < 0) return null;
  incomes[index] = {
    ...incomes[index],
    status: 'rejected',
    verified_by: rejectedBy,
    verified_at: new Date().toISOString(),
    rejection_reason: reason,
    updated_at: new Date().toISOString(),
  };
  return { ...incomes[index] };
}

export function deleteDemoIncome(id) {
  const income = incomes.find((item) => item.id === id && !item.deleted_at);
  if (!income) return null;
  income.deleted_at = new Date().toISOString();
  return { ...income };
}

export function getDemoEventReport(eventId) {
  const event = getDemoEvent(eventId);
  const rows = listDemoIncomes({ eventId });
  const expenseRows = listDemoExpenses({ eventId });
  const eventTargets = unitTargets.filter((t) => t.event_id === eventId);
  const eventMembers = members.filter((m) => m.event_id === eventId && !m.revoked_at);
  const leader = eventMembers.find((m) => m.assignment_role === 'event_leader');
  const treasurers = eventMembers.filter((m) => m.assignment_role === 'event_treasurer');

  const verifiedRows = rows.filter((r) => (r.status || 'verified') === 'verified');
  const pendingRows = rows.filter((r) => r.status === 'pending_verification');
  const totalIncome = verifiedRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const pendingIncome = pendingRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const totalExpense = expenseRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);

  const houseSummary = buildEventHouseSummary({
    event,
    units: mockUnits,
    residents: mockProfiles,
    unitTargets: eventTargets,
    incomes: rows,
  });

  return {
    event,
    committee: {
      leader_name: leader?.profile_name || null,
      treasurer_names: treasurers.map((t) => t.profile_name),
    },
    unitTargets: eventTargets,
    houseSummary,
    totalIncome,
    pendingIncome,
    totalExpense,
    net: totalIncome - totalExpense,
    transactionCount: verifiedRows.length + expenseRows.length,
    incomes: rows,
    expenses: expenseRows,
  };
}

export function listDemoExpenses({ eventId } = {}) {
  return expenses
    .filter((expense) => !expense.deleted_at && (!eventId || expense.event_id === eventId))
    .map((expense) => ({ ...expense }));
}

export function createDemoExpense(payload) {
  const expense = {
    id: `demo-event-expense-${Date.now()}`,
    ...payload,
    amount: Number(payload.amount),
    date: payload.date || payload.expense_date,
    created_at: new Date().toISOString(),
    deleted_at: null,
  };
  expenses.push(expense);
  return { ...expense };
}

export function updateDemoExpense(id, payload) {
  const index = expenses.findIndex((expense) => expense.id === id && !expense.deleted_at);
  if (index < 0) return null;
  expenses[index] = {
    ...expenses[index],
    ...payload,
    amount: Number(payload.amount),
    updated_at: new Date().toISOString(),
  };
  return { ...expenses[index] };
}

export function deleteDemoExpense(id) {
  const expense = expenses.find((item) => item.id === id && !item.deleted_at);
  if (!expense) return null;
  expense.deleted_at = new Date().toISOString();
  return { ...expense };
}
