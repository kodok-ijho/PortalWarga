/**
 * dataHelpers.js
 *
 * Mode-agnostic utility functions for formatting, labels, and role checks.
 * These are safe to import in both demo and production modes because they
 * contain no mock data — only pure helper logic.
 *
 * Components should import helpers from here instead of from mockData.js
 * when they only need formatting/label utilities.
 */

// ── STATUS PENGHUNI ──────────────────────────────────────────────
export const OCCUPANCY_STATUS = {
  owner_occupied: 'Tetap / Owner - Dihuni',
  owner_vacant: 'Tetap / Owner - Tidak Dihuni',
  owner_rented: 'Tetap / Owner - Dikontrakkan',
  tenant: 'Kontrak',
};

// ── FORMATTING ───────────────────────────────────────────────────
export function formatRupiah(amount) {
  if (amount == null || isNaN(amount)) return 'Rp 0';
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatShort(amount) {
  if (amount == null || isNaN(amount)) return 'Rp 0';
  if (amount >= 1_000_000) return `Rp ${(amount / 1_000_000).toFixed(1)}jt`;
  if (amount >= 1_000) return `Rp ${(amount / 1_000).toFixed(0)}rb`;
  return formatRupiah(amount);
}

export function formatPeriod(period) {
  if (!period) return '-';
  const [y, m] = period.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${months[parseInt(m, 10) - 1] || m} ${y}`;
}

export function formatPeriodShort(period) {
  if (!period || typeof period !== 'string' || !period.includes('-')) return String(period || '-');
  const [y, m] = period.split('-');
  const monthsLong = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];
  const monthName = monthsLong[parseInt(m, 10) - 1] || m;
  return `${monthName} ${y}`;
}

export function formatDate(dateStr) {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d)) return dateStr;
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(dateStr) {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d)) return dateStr;
  const datePart = d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  const timePart = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  return `${datePart} ${timePart}`;
}


// ── BILL STATUS ──────────────────────────────────────────────────
// Status 'overdue' (merah / terlambat) disimpan sementara, saat ini ditampilkan sebagai 'Belum Bayar'.
// Ubah ENABLE_OVERDUE_RED_STATUS = true jika sewaktu-waktu ingin mengaktifkan kembali status merah / Terlambat.
export const ENABLE_OVERDUE_RED_STATUS = false;

export function billStatusLabel(status) {
  const map = {
    pending: 'Belum Bayar',
    paid: 'Lunas',
    overdue: ENABLE_OVERDUE_RED_STATUS ? 'Terlambat' : 'Belum Bayar',
    partial: 'Sebagian',
    waiting_verification: 'Menunggu Verifikasi',
    pending_verification: 'Menunggu Verifikasi',
    rejected: 'Ditolak',
    cancelled: 'Dibatalkan',
    failed: 'Gagal',
    expired: 'Kedaluwarsa',
  };
  return map[status] || status;
}

export function billStatusColor(status) {
  const map = {
    pending: 'bg-amber-100 text-amber-700',
    paid: 'bg-emerald-100 text-emerald-700',
    overdue: ENABLE_OVERDUE_RED_STATUS ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700',
    partial: 'bg-blue-100 text-blue-700',
    waiting_verification: 'bg-purple-100 text-purple-700',
    pending_verification: 'bg-orange-100 text-orange-700',
    rejected: 'bg-red-100 text-red-700',
    cancelled: 'bg-gray-100 text-gray-500',
    failed: 'bg-red-100 text-red-700',
    expired: 'bg-gray-100 text-gray-500',
  };
  return map[status] || 'bg-gray-100 text-gray-700';
}

// ── ROLE HELPERS ─────────────────────────────────────────────────
// Keep payment status values consistent across API response shapes.
export function normalizePaymentStatus(status, { method = '', hasProof = false } = {}) {
  const value = String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['completed', 'success', 'successful', 'paid', 'verified'].includes(value)) {
    return 'verified';
  }
  if (
    [
      'pending_verification',
      'waiting_verification',
      'awaiting_verification',
      'submitted',
      'menunggu_verifikasi',
    ].includes(value)
  ) {
    return 'pending_verification';
  }
  if (['rejected', 'declined', 'denied'].includes(value)) {
    return 'rejected';
  }
  // Older transfer records can remain `pending` after proof upload.
  if (value === 'pending' && String(method).toLowerCase() === 'bank_transfer' && hasProof) {
    return 'pending_verification';
  }
  return status || '';
}

export function isPendingVerificationStatus(status, options) {
  return normalizePaymentStatus(status, options) === 'pending_verification';
}

// `admin_viewer` is a local/demo read-only overlay, not a database role. Keep
// the production hierarchy limited to the four canonical Supabase roles.
const ROLE_HIERARCHY = ['warga', 'pengurus', 'bendahara', 'admin'];
const READ_ONLY_ROLES = new Set(['admin_viewer']);

export function hasMinRole(userRole, minRole) {
  const minimumIndex = ROLE_HIERARCHY.indexOf(minRole);
  if (minimumIndex < 0) return false;
  if (userRole === 'admin_viewer') return true;
  const userIndex = ROLE_HIERARCHY.indexOf(userRole);
  return userIndex >= minimumIndex;
}

export function canModifyData(role) {
  return ROLE_HIERARCHY.includes(role) && !READ_ONLY_ROLES.has(role);
}

export function isStaffRole(role) {
  return hasMinRole(role, 'pengurus');
}

export function isBendaharaOrAbove(role) {
  return hasMinRole(role, 'bendahara');
}

export function canViewFinancialReports(role) {
  return ['pengurus', 'bendahara', 'admin', 'admin_viewer'].includes(role);
}

export function isAdminRole(role) {
  return role === 'admin';
}

export function isAdminViewerRole(role) {
  return role === 'admin_viewer';
}

export function canViewResidents(role) {
  return ROLE_HIERARCHY.includes(role) || isAdminViewerRole(role);
}

export function canManageResidents(role, isReadOnly = false) {
  return hasMinRole(role, 'pengurus') && !isReadOnly && role !== 'admin_viewer';
}

export function canViewHouses(role) {
  return ROLE_HIERARCHY.includes(role) || isAdminViewerRole(role);
}

export function canManageHouses(role, isReadOnly = false) {
  return hasMinRole(role, 'bendahara') && !isReadOnly && role !== 'admin_viewer';
}

export function canViewEvents(role) {
  return ROLE_HIERARCHY.includes(role) || isAdminViewerRole(role);
}

export function canManageMasterEvent(role, isReadOnly = false) {
  return (role === 'admin' || role === 'bendahara') && !isReadOnly && role !== 'admin_viewer';
}

export function canManageEventFinance(role, assignmentRole = null, isReadOnly = false) {
  if (isReadOnly || role === 'admin_viewer') return false;
  if (role === 'admin' || role === 'bendahara') return true;
  return assignmentRole === 'event_treasurer';
}

export function canDirectVerifyEventIncome(role, assignmentRole = null, { isReadOnly = false } = {}) {
  return canManageEventFinance(role, assignmentRole, isReadOnly);
}

export function canVerifyEventIncome(role, assignmentRole = null, options = {}) {
  return canDirectVerifyEventIncome(role, assignmentRole, options);
}

/**
 * True when an event is open to residents (`warga`) for viewing & finance transparency:
 * every active non-deleted event opens automatically, while completed events follow
 * `is_finance_viewable_by_warga`. Draft/cancelled/archived events stay hidden.
 */
export function isEventOpenToWarga(event) {
  if (!event || event.deleted_at) return false;
  const status = String(event.status || 'active').toLowerCase();
  if (status === 'active') return true;
  return status === 'completed' && Boolean(event.is_finance_viewable_by_warga);
}

export function canSelfPayEvent(role, event, { assignmentRole = null, isReadOnly = false, qrisEnabled = true } = {}) {
  if (!event || event.deleted_at || event.status !== 'active') return false;
  if (isReadOnly || role === 'admin_viewer') {
    return (role === 'admin' || role === 'admin_viewer') && Boolean(qrisEnabled);
  }
  return Boolean(assignmentRole) || PAYMENT_ROLES.includes(role);
}

export function getEventPaymentMethodAvailability(
  role,
  assignmentRole = null,
  { qrisEnabled = false, isReadOnly = false } = {}
) {
  const isVerifier = canVerifyEventIncome(role, assignmentRole, { isReadOnly });
  const canSubmitManual = !isReadOnly && role !== 'admin_viewer' && PAYMENT_ROLES.includes(role);
  return {
    canCash: canSubmitManual,
    canTransfer: canSubmitManual,
    canQris: canUseQrisPayment(role, { qrisEnabled, isReadOnly }),
    isAutoVerifiedManual: isVerifier,
  };
}

export function canDownloadAllEventReceipts(role, assignmentRole = null) {
  if (hasMinRole(role, 'pengurus')) return true;
  return ['event_leader', 'event_treasurer', 'coordinator_member'].includes(assignmentRole);
}

export function canViewIncomes(role) {
  return hasMinRole(role, 'pengurus');
}

export function canViewUsers(role) {
  return hasMinRole(role, 'pengurus');
}

export function canViewUserApproval(role) {
  return hasMinRole(role, 'pengurus');
}

export function canManageUsers(role, isReadOnly = false) {
  return role === 'admin' && !isReadOnly;
}

export function canViewPaymentVerification(role, eventAccess = null) {
  if (hasMinRole(role, 'bendahara')) return true;
  if (Array.isArray(eventAccess?.events)) {
    return eventAccess.events.some(
      (item) => item && (item.assignment_role === 'event_treasurer' || item.can_manage_finance)
    );
  }
  return false;
}

export function canViewSettings(role) {
  return hasMinRole(role, 'pengurus');
}

export function canManageSettings(role, isReadOnly = false) {
  return role === 'admin' && !isReadOnly;
}

export function canManagePaymentSchemas(role, isReadOnly = false) {
  return hasMinRole(role, 'bendahara') && !isReadOnly;
}

const PAYMENT_ROLES = ['warga', 'pengurus', 'bendahara', 'admin'];

export function getQrisProviderLabel(provider) {
  const value = String(provider || 'doku').trim().toLowerCase();
  const map = {
    midtrans: 'Midtrans',
    doku: 'DOKU',
  };
  return map[value] || 'DOKU';
}

export function canUseQrisPayment(role, { qrisEnabled = false, isReadOnly = false } = {}) {
  if (!qrisEnabled) return false;
  if (isReadOnly) {
    return role === 'admin' || role === 'admin_viewer';
  }
  return PAYMENT_ROLES.includes(role);
}

export function getPaymentMethodAvailability(role, { qrisEnabled = false, isReadOnly = false } = {}) {
  return {
    canTransfer: !isReadOnly && PAYMENT_ROLES.includes(role),
    canCash: !isReadOnly && ['bendahara', 'admin'].includes(role),
    canQris: canUseQrisPayment(role, { qrisEnabled, isReadOnly }),
  };
}

export function canViewExpenses(role) {
  return hasMinRole(role, 'pengurus');
}

export function canManageGeneralExpenses(role, isReadOnly = false) {
  return hasMinRole(role, 'bendahara') && !isReadOnly;
}

export function canViewLogs(role) {
  return hasMinRole(role, 'admin');
}

export function roleLabel(role) {
  const map = { warga: 'Warga', pengurus: 'Koordinator Palm Village', bendahara: 'Bendahara', admin: 'Admin', admin_viewer: 'Admin Viewer' };
  return map[role] || role || '-';
}

export function roleColor(role) {
  const map = {
    admin: 'bg-purple-100 text-purple-700 border-purple-200',
    admin_viewer: 'bg-slate-100 text-slate-700 border-slate-200',
    bendahara: 'bg-teal-100 text-teal-700 border-teal-200',
    pengurus: 'bg-blue-100 text-blue-700 border-blue-200',
    warga: 'bg-forest-100 text-forest-700 border-forest-200',
  };
  return map[role] || 'bg-gray-100 text-gray-500 border-gray-200';
}

// ── OCCUPANCY STATUS ─────────────────────────────────────────────
export function occupancyStatusLabel(status) {
  return OCCUPANCY_STATUS[status] || status || '-';
}

export function occupancyStatusColor(status) {
  const map = {
    owner_occupied: 'bg-emerald-100 text-emerald-700',
    owner_vacant: 'bg-amber-100 text-amber-700',
    owner_rented: 'bg-blue-100 text-blue-700',
    tenant: 'bg-indigo-100 text-indigo-700',
  };
  return map[status] || 'bg-gray-100 text-gray-500';
}

// ── IPL SCHEMA HELPERS ───────────────────────────────────────────
export const DEFAULT_IPL_SCHEMAS = [
  {
    id: 'schema-komplit',
    name: 'IPL Komplit (Rumah Ditempati)',
    description: 'Wajib dibayar untuk seluruh rumah yang ditempati oleh pemilik atau penyewa.',
    components: [
      { name: 'Keamanan', amount: 80000 },
      { name: 'Kebersihan', amount: 30000 },
      { name: 'DDC (Dana Duka Cita)', amount: 7000 },
      { name: 'Kas', amount: 23000 },
    ],
  },
  {
    id: 'schema-basic',
    name: 'IPL Basic (Rumah Kosong)',
    description: 'Dibebankan kepada pemilik untuk rumah yang tidak dihuni / kosong.',
    components: [
      { name: 'Keamanan', amount: 80000 },
      { name: 'Kebersihan', amount: 30000 },
    ],
  },
];

export function computeSchemaAmount(schema) {
  if (!schema || !schema.components) return 0;
  return schema.components.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
}

export function getSchemaById(schemas, schemaId) {
  const list = (schemas && schemas.length > 0) ? schemas : DEFAULT_IPL_SCHEMAS;
  return list.find((s) => s.id === schemaId) || list[0];
}

// ── MONTH CONSTANTS ──────────────────────────────────────────────
export const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des',
];

export const MONTHS_LONG = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

// ── DOCUMENT MANAGEMENT HELPERS ──────────────────────────────────
export const DOCUMENT_CATEGORIES = {
  resident: {
    key: 'resident',
    label: 'Dokumen Warga',
    description: 'KTP, KK, dan berkas identitas kependudukan warga per rumah.',
    gdriveFolderId: '1XW94zFg559-Ub746KoPQbUmMURp0wGR2',
  },
  event: {
    key: 'event',
    label: 'Dokumen Event',
    description: 'Proposal, laporan pertanggungjawaban, dan keuangan kegiatan warga.',
    gdriveFolderId: '1z66DYIGCcZUWlMhi8cLHsoH9yZGA85EV',
  },
  estate_general: {
    key: 'estate_general',
    label: 'Perumahan: Umum',
    description: 'AD/ART, peraturan tata tertib, dan surat edaran perumahan.',
    gdriveFolderId: '1I7splyZnenvypQGX50O_6Ce03mzJwhF9',
  },
  estate_finance: {
    key: 'estate_finance',
    label: 'Perumahan: Laporan Keuangan',
    description: 'Laporan arus kas bulanan dan neraca tahunan (format PDF).',
    gdriveFolderId: '1yuw_CjFWmvK-uLxC0OA6oRRarVtnCbzo',
  },
};

export const DOCUMENT_TYPES = {
  // resident
  ktp: { label: 'KTP', color: 'bg-blue-50 text-blue-700 border-blue-200' },
  kk: { label: 'Kartu Keluarga (KK)', color: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  sim: { label: 'SIM', color: 'bg-sky-50 text-sky-700 border-sky-200' },
  bukti_kepemilikan: { label: 'Bukti Kepemilikan', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  // event
  proposal: { label: 'Proposal', color: 'bg-purple-50 text-purple-700 border-purple-200' },
  laporan_keuangan: { label: 'Laporan Keuangan', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  laporan_kegiatan: { label: 'Laporan Kegiatan', color: 'bg-amber-50 text-amber-700 border-amber-200' },
  lpj: { label: 'LPJ', color: 'bg-teal-50 text-teal-700 border-teal-200' },
  // estate_general
  ad_art: { label: 'AD/ART', color: 'bg-forest-50 text-forest-800 border-forest-200' },
  peraturan: { label: 'Peraturan', color: 'bg-orange-50 text-orange-700 border-orange-200' },
  surat_edaran: { label: 'Surat Edaran', color: 'bg-rose-50 text-rose-700 border-rose-200' },
  // estate_finance
  bulanan: { label: 'Laporan Bulanan', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  tahunan: { label: 'Laporan Tahunan', color: 'bg-gold-50 text-gold-700 border-gold-200' },
  neraca: { label: 'Neraca', color: 'bg-blue-50 text-blue-700 border-blue-200' },
  // fallback
  lainnya: { label: 'Lainnya', color: 'bg-gray-100 text-gray-700 border-gray-200' },
};

export function documentTypeLabel(type) {
  return DOCUMENT_TYPES[type]?.label || type || 'Dokumen';
}

export function documentTypeColor(type) {
  return DOCUMENT_TYPES[type]?.color || 'bg-gray-100 text-gray-700 border-gray-200';
}

export function canUploadResidentDoc(role, userUnitId, targetUnitId, isReadOnly = false) {
  if (isReadOnly || role === 'admin_viewer') return false;
  if (hasMinRole(role, 'pengurus')) return true;
  return role === 'warga' && userUnitId && String(userUnitId) === String(targetUnitId);
}

export function canDeleteResidentDoc(role, isReadOnly = false) {
  if (isReadOnly || role === 'admin_viewer') return false;
  return hasMinRole(role, 'pengurus');
}

export function canManageEventDoc(role, isEventCommittee = false, isReadOnly = false) {
  if (isReadOnly || role === 'admin_viewer') return false;
  if (hasMinRole(role, 'pengurus')) return true;
  return isEventCommittee;
}

export function canManageEstateGeneralDoc(role, isReadOnly = false) {
  if (isReadOnly || role === 'admin_viewer') return false;
  return hasMinRole(role, 'pengurus');
}

export function canManageEstateFinanceDoc(role, isReadOnly = false) {
  if (isReadOnly || role === 'admin_viewer') return false;
  return hasMinRole(role, 'bendahara');
}

export function canViewEstateFinanceDoc(role, isViewableByWarga = false) {
  if (hasMinRole(role, 'pengurus')) return true;
  return Boolean(isViewableByWarga);
}

export function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}
