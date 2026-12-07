import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AiOutlineDownload, AiOutlinePaperClip, AiOutlineCheck, AiOutlineClose, AiOutlineCreditCard } from 'react-icons/ai';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import EventUnitTargetsModal from '../components/EventUnitTargetsModal';
import EventPaymentModal from '../components/EventPaymentModal';
import QrisCheckoutModal from '../components/QrisCheckoutModal';
import ProofPreviewModal from '../components/ProofPreviewModal';
import Modal from '../components/Modal';
import {
  fetchEventDetail,
  fetchEventFinanceReport,
  fetchMyEventAccess,
  fetchEventMembers,
  fetchQrisSettings,
  createNonIplIncome,
  updateNonIplIncome,
  deleteNonIplIncome,
  approveNonIplIncome,
  rejectNonIplIncome,
  createNonIplQrisPayment,
  verifyQrisPayment,
  cancelEventQrisPayment,
  createExpense,
  updateExpense,
  deleteExpense,
  fetchUnits,
  fetchResidents,
  IS_DEMO,
} from '../services/dataService';
import {
  canDownloadAllEventReceipts,
  canManageEventFinance,
  canManageMasterEvent,
  canSelfPayEvent,
  canVerifyEventIncome,
  formatDate,
  formatRupiah,
  getQrisProviderLabel,
  isEventOpenToWarga,
} from '../services/dataHelpers';
import {
  buildEventHouseSummary,
  buildHouseIncomeReceiptMap,
  buildNormalizedUnits,
  dedupeRecordsById,
  EVENT_BANK_TRANSFER_ACCOUNT,
  getAccessibleUnitIdsForUser,
  parseIncomeVerificationStatus,
  stripStatusTags,
} from '../services/eventFinanceHelpers';
import { downloadEventReceipt } from '../utils/eventReceiptGenerator';
import { compressImage } from '../utils/imageCompressor';

const EMPTY_INCOME_FORM = {
  income_date: new Date().toISOString().slice(0, 10),
  category: '',
  source_name: '',
  amount: '',
  payment_method: 'cash',
  description: '',
};

const EMPTY_EXPENSE_FORM = {
  expense_date: new Date().toISOString().slice(0, 10),
  category: '',
  amount: '',
  description: '',
};

const ACCEPTED_FILE_TYPES = ['image/jpeg', 'image/png'];
const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2 MB

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsv(filename, rows) {
  const csvContent = '\uFEFF' + rows.map((row) => row.map(escapeCsvCell).join(',')).join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function getHouseStatusBadge(row) {
  switch (row.status) {
    case 'overpaid':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
          Lunas (+Lebih)
        </span>
      );
    case 'paid':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
          Lunas
        </span>
      );
    case 'partial':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
          Kurang
        </span>
      );
    case 'unpaid':
    default:
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-100 text-red-700 border border-red-200">
          Belum Bayar
        </span>
      );
  }
}

export default function EventFinance() {
  const { eventId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { role, profile, user, session, isReadOnly } = useAuth();
  const toast = useToast();
  const token = session?.access_token;

  const [event, setEvent] = useState(null);
  const [report, setReport] = useState(null);
  const [access, setAccess] = useState(null);
  const [members, setMembers] = useState([]);
  const [units, setUnits] = useState([]);
  const [residents, setResidents] = useState([]);
  const [qrisEnabled, setQrisEnabled] = useState(true);
  const [qrisProvider, setQrisProvider] = useState('doku');
  const [loading, setLoading] = useState(true);

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  // Rekap rumah filters
  const [houseSearch, setHouseSearch] = useState('');
  const [houseFilterMode, setHouseFilterMode] = useState('started'); // started | all | shortfall | paid
  const [showTargetsModal, setShowTargetsModal] = useState(false);
  const [showPayModal, setShowPayModal] = useState(false);
  const [payInitialData, setPayInitialData] = useState(null);
  const [qrisCheckoutData, setQrisCheckoutData] = useState(null);
  const [proofPreviewState, setProofPreviewState] = useState(null);
  const [rejectingIncome, setRejectingIncome] = useState(null);
  const [rejectReasonInput, setRejectReasonInput] = useState('');
  const [verifyingId, setVerifyingId] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);
  const [checkingQrisId, setCheckingQrisId] = useState(null);

  const [showIncomeForm, setShowIncomeForm] = useState(false);
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [incomeForm, setIncomeForm] = useState(EMPTY_INCOME_FORM);
  const [expenseForm, setExpenseForm] = useState(EMPTY_EXPENSE_FORM);

  // File upload state for Income
  const [selectedIncomeFile, setSelectedIncomeFile] = useState(null);
  const [incomeFileName, setIncomeFileName] = useState('');
  const [incomeUploadError, setIncomeUploadError] = useState('');
  const [existingIncomeReceipt, setExistingIncomeReceipt] = useState(null);

  // File upload state for Expense
  const [selectedExpenseFile, setSelectedExpenseFile] = useState(null);
  const [expenseFileName, setExpenseFileName] = useState('');
  const [expenseUploadError, setExpenseUploadError] = useState('');
  const [existingExpenseReceipt, setExistingExpenseReceipt] = useState(null);

  const [sourceSelection, setSourceSelection] = useState('');
  const [selectedUnitId, setSelectedUnitId] = useState(null);
  const [customSource, setCustomSource] = useState('');

  const [editingIncomeId, setEditingIncomeId] = useState(null);
  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const [submittingIncome, setSubmittingIncome] = useState(false);
  const [submittingExpense, setSubmittingExpense] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [eventData, reportData, accessData, unitsData, residentsData, settingsData] = await Promise.all([
        fetchEventDetail(token, eventId),
        fetchEventFinanceReport(token, { eventId }),
        fetchMyEventAccess(token, { role, profileId: profile?.id }),
        fetchUnits(token).catch(() => []),
        fetchResidents(token).catch(() => []),
        fetchQrisSettings(token).catch(() => null),
      ]);
      setEvent(eventData);
      setReport(reportData);
      setAccess(accessData);
      setUnits(Array.isArray(unitsData) ? unitsData : []);
      setResidents(Array.isArray(residentsData) ? residentsData : []);
      if (settingsData) {
        setQrisEnabled(settingsData.qris_enabled ?? true);
        setQrisProvider(String(settingsData.qris_provider || 'doku').toLowerCase());
      }

      const currentAssign = (accessData?.events || []).find((item) => item.event_id === eventId);
      const canFetchMembers =
        role === 'admin'
        || role === 'bendahara'
        || role === 'admin_viewer'
        || Boolean(currentAssign?.is_assigned || currentAssign?.assignment_role);

      if (canFetchMembers) {
        const membersData = await fetchEventMembers(token, eventId).catch(() => []);
        setMembers(Array.isArray(membersData) ? membersData.filter((m) => !m.revoked_at) : []);
      } else {
        setMembers([]);
      }
    } catch (error) {
      toast.error(error.message || 'Gagal mengambil laporan keuangan event.');
    } finally {
      setLoading(false);
    }
  }, [eventId, profile?.id, role, token, toast]);

  useEffect(() => { load(); }, [load]);

  const houseSummaryNameByUnitId = useMemo(() => {
    const map = new Map();
    for (const row of report?.houseSummary?.rows || []) {
      if (row && row.unit_id != null && row.occupant_name) {
        map.set(Number(row.unit_id), row.occupant_name);
      }
    }
    return map;
  }, [report?.houseSummary?.rows]);

  // Transform units and residents into distinct sorted dropdown options per house
  const residentOptions = useMemo(() => {
    return buildNormalizedUnits(units, residents).map((u) => {
      const displayName = houseSummaryNameByUnitId.get(u.unit_id) || u.occupant_name;
      return {
        id: u.unit_id,
        label: displayName
          ? `[${u.house_label}] ${displayName}`
          : `[${u.house_label}] (Kosong / Belum terdata)`,
        value: displayName ? `${displayName} - ${u.house_label}` : u.house_label,
        block: u.block,
        unit_number: u.unit_number,
        houseLabel: u.house_label,
        name: displayName,
      };
    });
  }, [residents, units, houseSummaryNameByUnitId]);

  const assignment = (access?.events || []).find((item) => item.event_id === eventId);
  const isPublicFinanceView = isEventOpenToWarga(event);
  const isHiddenDraftForWarga = role === 'warga' && String(event?.status || 'active') === 'draft';
  const canView =
    !isHiddenDraftForWarga && (
      role === 'admin'
      || role === 'bendahara'
      || role === 'admin_viewer'
      || Boolean(access?.global?.can_view_all_events)
      || Boolean(assignment?.can_view)
      || isPublicFinanceView
    );
  const canManageFinance = canManageEventFinance(role, assignment?.assignment_role, isReadOnly);
  const canVerifyIncomes =
    Boolean(report?.can_verify_incomes) && !isReadOnly && role !== 'admin_viewer'
      ? true
      : canVerifyEventIncome(role, assignment?.assignment_role, { isReadOnly });
  const canSelfPay = canSelfPayEvent(role, event, {
    assignmentRole: assignment?.assignment_role || null,
    isReadOnly,
    qrisEnabled,
  });
  const canManageTargets = canManageMasterEvent(role, isReadOnly);

  useEffect(() => {
    if (!loading && event && canSelfPay && searchParams.get('action') === 'pay') {
      setPayInitialData(null);
      setShowPayModal(true);
      const next = new URLSearchParams(searchParams);
      next.delete('action');
      setSearchParams(next, { replace: true });
    }
  }, [loading, event, canSelfPay, searchParams, setSearchParams]);

  const leaderFromMembers = members.find((m) => m.assignment_role === 'event_leader');
  const treasurersFromMembers = members.filter((m) => m.assignment_role === 'event_treasurer');
  const leaderName = report?.committee?.leader_name || leaderFromMembers?.profile_name || null;
  const treasurerNames =
    (report?.committee?.treasurer_names && report.committee.treasurer_names.length > 0)
      ? report.committee.treasurer_names
      : treasurersFromMembers.map((t) => t.profile_name || 'Terdaftar');

  // File change handlers
  const handleIncomeFile = async (e) => {
    setIncomeUploadError('');
    const file = e.target.files?.[0];
    if (!file) {
      setSelectedIncomeFile(null);
      setIncomeFileName(existingIncomeReceipt?.name || '');
      return;
    }
    if (!ACCEPTED_FILE_TYPES.includes(file.type)) {
      setIncomeUploadError('Format tidak didukung. Gunakan file gambar JPG atau PNG.');
      setSelectedIncomeFile(null);
      setIncomeFileName('');
      e.target.value = '';
      return;
    }
    try {
      const result = await compressImage(file);
      const compressedFile = result.file;
      if (compressedFile.size > MAX_FILE_SIZE) {
        setIncomeUploadError('Ukuran file melebihi 2 MB setelah kompresi.');
        setSelectedIncomeFile(null);
        setIncomeFileName('');
        e.target.value = '';
        return;
      }
      setIncomeFileName(compressedFile.name);
      setSelectedIncomeFile(compressedFile);
    } catch {
      if (file.size > MAX_FILE_SIZE) {
        setIncomeUploadError('Ukuran file melebihi batas 2 MB.');
        setSelectedIncomeFile(null);
        setIncomeFileName('');
        e.target.value = '';
        return;
      }
      setIncomeFileName(file.name);
      setSelectedIncomeFile(file);
    }
  };

  const handleRemoveIncomeFile = () => {
    setSelectedIncomeFile(null);
    setIncomeFileName('');
    setIncomeUploadError('');
    setExistingIncomeReceipt(null);
  };

  const handleExpenseFile = async (e) => {
    setExpenseUploadError('');
    const file = e.target.files?.[0];
    if (!file) {
      setSelectedExpenseFile(null);
      setExpenseFileName(existingExpenseReceipt?.name || '');
      return;
    }
    if (!ACCEPTED_FILE_TYPES.includes(file.type)) {
      setExpenseUploadError('Format tidak didukung. Gunakan file gambar JPG atau PNG.');
      setSelectedExpenseFile(null);
      setExpenseFileName('');
      e.target.value = '';
      return;
    }
    try {
      const result = await compressImage(file);
      const compressedFile = result.file;
      if (compressedFile.size > MAX_FILE_SIZE) {
        setExpenseUploadError('Ukuran file melebihi 2 MB setelah kompresi.');
        setSelectedExpenseFile(null);
        setExpenseFileName('');
        e.target.value = '';
        return;
      }
      setExpenseFileName(compressedFile.name);
      setSelectedExpenseFile(compressedFile);
    } catch {
      if (file.size > MAX_FILE_SIZE) {
        setExpenseUploadError('Ukuran file melebihi batas 2 MB.');
        setSelectedExpenseFile(null);
        setExpenseFileName('');
        e.target.value = '';
        return;
      }
      setExpenseFileName(file.name);
      setSelectedExpenseFile(file);
    }
  };

  const handleRemoveExpenseFile = () => {
    setSelectedExpenseFile(null);
    setExpenseFileName('');
    setExpenseUploadError('');
    setExistingExpenseReceipt(null);
  };

  const handleCancelIncomeForm = () => {
    setShowIncomeForm(false);
    setEditingIncomeId(null);
    setSourceSelection('');
    setSelectedUnitId(null);
    setCustomSource('');
    setIncomeForm(EMPTY_INCOME_FORM);
    setSelectedIncomeFile(null);
    setIncomeFileName('');
    setIncomeUploadError('');
    setExistingIncomeReceipt(null);
  };

  const handleCancelExpenseForm = () => {
    setShowExpenseForm(false);
    setEditingExpenseId(null);
    setExpenseForm(EMPTY_EXPENSE_FORM);
    setSelectedExpenseFile(null);
    setExpenseFileName('');
    setExpenseUploadError('');
    setExistingExpenseReceipt(null);
  };

  const handleStartEditIncome = (income) => {
    if (!canManageFinance) return;
    setEditingIncomeId(income.id);
    setSelectedIncomeFile(null);
    setIncomeUploadError('');

    const receiptUrl = income.receipt_file_url || income.receipt_file;
    setExistingIncomeReceipt(receiptUrl ? {
      url: receiptUrl,
      name: income.receipt_file_name || 'Bukti Pembayaran Tersimpan',
    } : null);
    setIncomeFileName(income.receipt_file_name || '');

    const existingSource = (income.source_name || '').trim();
    const cleanedDesc = stripStatusTags(income.description || '');

    let match = income.unit_id != null
      ? residentOptions.find((opt) => Number(opt.id) === Number(income.unit_id))
      : null;

    if (!match && existingSource) {
      match = residentOptions.find((opt) => {
        const srcLower = existingSource.toLowerCase();
        const valLower = (opt.value || '').toLowerCase();
        const nameLower = (opt.name || '').toLowerCase();
        const labelLower = (opt.label || '').toLowerCase();
        const houseLower = (opt.houseLabel || '').toLowerCase();

        if (valLower === srcLower || nameLower === srcLower || labelLower === srcLower || houseLower === srcLower) {
          return true;
        }
        if (houseLower && (srcLower.endsWith(` - ${houseLower}`) || srcLower === houseLower)) {
          return true;
        }
        if (nameLower && nameLower.length > 2 && (srcLower.includes(nameLower) || nameLower.includes(srcLower))) {
          return true;
        }
        return false;
      });
    }

    if (match) {
      setSourceSelection(match.value);
      setSelectedUnitId(match.id);
      setCustomSource('');
      setIncomeForm({
        income_date: income.income_date ? new Date(income.income_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        category: income.category || '',
        source_name: match.value,
        amount: String(income.amount || ''),
        payment_method: income.payment_method || 'cash',
        description: cleanedDesc,
      });
    } else if (existingSource) {
      setSourceSelection('__OTHER__');
      setSelectedUnitId(null);
      setCustomSource(existingSource);
      setIncomeForm({
        income_date: income.income_date ? new Date(income.income_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        category: income.category || '',
        source_name: existingSource,
        amount: String(income.amount || ''),
        payment_method: income.payment_method || 'cash',
        description: cleanedDesc,
      });
    } else {
      setSourceSelection('');
      setSelectedUnitId(null);
      setCustomSource('');
      setIncomeForm({
        income_date: income.income_date ? new Date(income.income_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        category: income.category || '',
        source_name: '',
        amount: String(income.amount || ''),
        payment_method: income.payment_method || 'cash',
        description: cleanedDesc,
      });
    }

    setShowIncomeForm(true);
    window.scrollTo({ top: 300, behavior: 'smooth' });
  };

  const handleStartEditExpense = (expense) => {
    if (!canManageFinance) return;
    setEditingExpenseId(expense.id);
    setSelectedExpenseFile(null);
    setExpenseUploadError('');

    const receiptUrl = expense.receipt_file_url || expense.receipt_file;
    setExistingExpenseReceipt(receiptUrl ? {
      url: receiptUrl,
      name: expense.receipt_file_name || 'Bukti Pengeluaran Tersimpan',
    } : null);
    setExpenseFileName(expense.receipt_file_name || '');

    setExpenseForm({
      expense_date: (expense.expense_date || expense.date) ? new Date(expense.expense_date || expense.date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
      category: expense.category || '',
      amount: String(expense.amount || ''),
      description: expense.description || '',
    });
    setShowExpenseForm(true);
    window.scrollTo({ top: 600, behavior: 'smooth' });
  };

  const submitIncome = async (e) => {
    e.preventDefault();
    if (!canManageFinance || submittingIncome) return;

    const finalSource = sourceSelection === '__OTHER__' ? customSource.trim() : (incomeForm.source_name || '').trim();
    if (!finalSource) {
      toast.error('Sumber / pembayar wajib dipilih atau diisi.');
      return;
    }

    setSubmittingIncome(true);
    try {
      if (!editingIncomeId && incomeForm.payment_method === 'qris') {
        const baseAmount = Number(incomeForm.amount);
        const qrisData = await createNonIplQrisPayment(token, {
          scope: 'event',
          event_id: eventId,
          unit_id: sourceSelection === '__OTHER__' ? null : selectedUnitId,
          income_date: incomeForm.income_date,
          source_name: finalSource,
          amount: baseAmount,
          base_amount: baseAmount,
          category: incomeForm.category,
          description: incomeForm.description || `${incomeForm.category} - ${finalSource}`,
          provider: qrisProvider,
          recorded_by: profile?.id || null,
        });
        handleCancelIncomeForm();
        setQrisCheckoutData({
          ...qrisData,
          category: incomeForm.category,
          description: incomeForm.description || `${incomeForm.category} - ${finalSource}`,
        });
        toast.success(`QRIS ${getQrisProviderLabel(qrisData.provider)} siap dipindai.`);
        return;
      }

      const payload = {
        ...incomeForm,
        source_name: finalSource,
        unit_id: sourceSelection === '__OTHER__' ? null : selectedUnitId,
        amount: Number(incomeForm.amount),
        scope: 'event',
        event_id: eventId,
        file: selectedIncomeFile,
        role,
        assignment_role: assignment?.assignment_role || null,
        recorded_by: profile?.id || null,
      };

      if (editingIncomeId) {
        await updateNonIplIncome(token, editingIncomeId, payload);
        toast.success('Pemasukan event berhasil diperbarui.');
      } else {
        await createNonIplIncome(token, payload);
        toast.success('Pemasukan event berhasil dicatat dan terverifikasi.');
      }

      handleCancelIncomeForm();
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal mencatat pemasukan.');
    } finally {
      setSubmittingIncome(false);
    }
  };

  const handleApproveIncome = async (income) => {
    if (!canVerifyIncomes || !income || verifyingId) return;
    if (!window.confirm(`Verifikasi dan terima pembayaran sebesar ${formatRupiah(income.amount)} dari ${income.source_name}?`)) return;
    setVerifyingId(income.id);
    try {
      await approveNonIplIncome(token, {
        income_id: income.id,
        verifiedBy: profile?.full_name || 'Verifier',
      });
      toast.success('Pembayaran event berhasil diverifikasi.');
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal memverifikasi pembayaran.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleRejectIncomeSubmit = async (e) => {
    e.preventDefault();
    if (!canVerifyIncomes || !rejectingIncome || verifyingId) return;
    if (!rejectReasonInput.trim()) {
      toast.error('Alasan penolakan wajib diisi.');
      return;
    }
    setVerifyingId(rejectingIncome.id);
    try {
      await rejectNonIplIncome(token, {
        income_id: rejectingIncome.id,
        reason: rejectReasonInput.trim(),
        rejectedBy: profile?.full_name || 'Verifier',
      });
      toast.warning('Pembayaran event ditolak.');
      setRejectingIncome(null);
      setRejectReasonInput('');
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal menolak pembayaran.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleConfirmQrisCheckout = async () => {
    if (!qrisCheckoutData) return;
    try {
      let verification = null;
      let transactionStatus = '';
      let fraudStatus = '';
      const checkoutProvider = qrisCheckoutData.provider || qrisProvider || 'doku';

      if (IS_DEMO || qrisCheckoutData.demo) {
        verification = await verifyQrisPayment(token, {
          parent_order_id: qrisCheckoutData.parent_order_id,
          provider: checkoutProvider,
        });
        transactionStatus = String(verification?.transaction_status || 'settlement').toLowerCase();
        fraudStatus = String(verification?.fraud_status || 'accept').toLowerCase();
      } else {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          verification = await verifyQrisPayment(token, {
            parent_order_id: qrisCheckoutData.parent_order_id,
            provider: checkoutProvider,
          });
          transactionStatus = String(verification?.transaction_status || '').toLowerCase();
          fraudStatus = String(verification?.fraud_status || '').toLowerCase();
          if (transactionStatus !== 'pending' || attempt === 5) break;
          await new Promise((resolve) => window.setTimeout(resolve, 3000));
        }
      }

      if (transactionStatus === 'settlement' || (transactionStatus === 'capture' && fraudStatus === 'accept')) {
        toast.success('Pembayaran QRIS terverifikasi otomatis oleh sistem!');
      } else if (transactionStatus === 'pending') {
        toast.info('Sistem belum menerima konfirmasi lunas. Status akan terverifikasi otomatis saat pembayaran selesai.');
      } else if (['expire', 'cancel', 'deny', 'failure'].includes(transactionStatus)) {
        toast.warning('Pembayaran QRIS tidak berhasil. Anda dapat mencoba membayar ulang.');
      } else {
        toast.info('Status pembayaran QRIS sedang diperiksa oleh sistem.');
      }
    } catch (err) {
      toast.info(err?.message || 'Status pembayaran QRIS belum dapat diperiksa.');
    } finally {
      setQrisCheckoutData(null);
      await load();
    }
  };

  const handleCancelQrisCheckout = async () => {
    const orderId = qrisCheckoutData?.parent_order_id;
    const incomeId = qrisCheckoutData?.income_id;
    setQrisCheckoutData(null);
    if (orderId || incomeId) {
      await cancelEventQrisPayment(token, { parent_order_id: orderId, income_id: incomeId }).catch(() => null);
    }
    toast.info('Pembayaran QRIS dibatalkan. Anda dapat memilih metode lain kapan saja.');
    await load();
  };

  const handleCancelIncome = async (income) => {
    if (!income?.id || cancellingId) return;
    const st = parseIncomeVerificationStatus(income);
    const confirmMsg =
      st === 'pending_qris'
        ? 'Batalkan tagihan QRIS yang sedang menunggu pembayaran ini?'
        : st === 'rejected'
        ? 'Hapus / batalkan pengajuan pembayaran yang ditolak ini dari daftar?'
        : 'Batalkan pengajuan pembayaran yang masih menunggu verifikasi ini?';
    if (!window.confirm(confirmMsg)) return;
    setCancellingId(income.id);
    try {
      await cancelEventQrisPayment(token, {
        parent_order_id: income.qris_order_id || null,
        income_id: income.id,
      });
      toast.success('Pengajuan pembayaran berhasil dibatalkan.');
      await load();
    } catch (error) {
      toast.error(error?.message || 'Gagal membatalkan pembayaran event.');
    } finally {
      setCancellingId(null);
    }
  };

  const handleCheckPendingQrisRow = async (income) => {
    const orderId = income?.qris_order_id || income?.reference_number;
    if (!orderId || checkingQrisId) return;
    setCheckingQrisId(income.id);
    try {
      const verification = await verifyQrisPayment(token, {
        parent_order_id: orderId,
        provider: income.qris_provider || qrisProvider || 'doku',
      });
      const txStatus = String(verification?.transaction_status || '').toLowerCase();
      const fraudStatus = String(verification?.fraud_status || '').toLowerCase();
      if (txStatus === 'settlement' || (txStatus === 'capture' && fraudStatus === 'accept')) {
        toast.success('Pembayaran QRIS terverifikasi otomatis oleh sistem!');
      } else if (txStatus === 'pending') {
        toast.info('Pembayaran QRIS masih menunggu penyelesaian.');
      } else if (['expire', 'cancel', 'deny', 'failure'].includes(txStatus)) {
        toast.warning('Transaksi QRIS sudah kedaluwarsa atau dibatalkan.');
      } else {
        toast.info('Status pembayaran QRIS sudah diperbarui.');
      }
      await load();
    } catch (error) {
      toast.error(error?.message || 'Gagal memeriksa status QRIS.');
    } finally {
      setCheckingQrisId(null);
    }
  };

  const handleDeleteIncome = async (id) => {
    if (!canManageFinance) return;
    if (!window.confirm('Hapus pemasukan event ini? Transaksi yang dihapus tidak akan dihitung dalam laporan keuangan.')) return;
    try {
      await deleteNonIplIncome(token, id);
      toast.success('Pemasukan event berhasil dihapus.');
      setReport((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          incomes: (prev.incomes || []).filter((item) => item.id !== id),
          houseSummary: null,
        };
      });
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal menghapus pemasukan.');
    }
  };

  const submitExpense = async (e) => {
    e.preventDefault();
    if (!canManageFinance || submittingExpense) return;
    setSubmittingExpense(true);
    try {
      const expensePayload = {
        date: expenseForm.expense_date,
        category: expenseForm.category,
        amount: Number(expenseForm.amount),
        description: expenseForm.description,
        scope: 'event',
        event_id: eventId,
        is_event_expense: true,
        file: selectedExpenseFile,
      };

      if (editingExpenseId) {
        await updateExpense(token, editingExpenseId, expensePayload);
        toast.success('Pengeluaran event berhasil diperbarui.');
      } else {
        await createExpense(token, expensePayload);
        toast.success('Pengeluaran event berhasil dicatat.');
      }

      handleCancelExpenseForm();
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal mencatat pengeluaran.');
    } finally {
      setSubmittingExpense(false);
    }
  };

  const handleDeleteExpense = async (id) => {
    if (!canManageFinance) return;
    if (!window.confirm('Hapus pengeluaran event ini? Transaksi yang dihapus tidak akan dihitung dalam laporan keuangan.')) return;
    try {
      await deleteExpense(token, id);
      toast.success('Pengeluaran event berhasil dihapus.');
      setReport((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          expenses: (prev.expenses || []).filter((item) => item.id !== id),
        };
      });
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal menghapus pengeluaran.');
    }
  };

  const accessibleUnitIds = useMemo(
    () =>
      getAccessibleUnitIdsForUser({
        profile,
        user,
        units,
        residents,
        report,
      }),
    [profile, user, units, residents, report]
  );

  // All visible non-deleted incomes (scoped defense-in-depth matching backend visibility)
  const allIncomes = useMemo(() => {
    const raw = dedupeRecordsById((report?.incomes || []).filter((i) => !i.deleted_at));
    const isCommitteeOrStaff =
      role === 'admin' ||
      role === 'bendahara' ||
      role === 'admin_viewer' ||
      Boolean(assignment?.is_assigned || assignment?.assignment_role);
    return raw.filter((inc) => {
      const st = parseIncomeVerificationStatus(inc);
      if (['cancelled', 'expired', 'failed'].includes(st)) return false;
      const isOwnOrUnit =
        (inc.recorded_by && profile?.id && String(inc.recorded_by) === String(profile.id)) ||
        (inc.unit_id != null && accessibleUnitIds.has(Number(inc.unit_id)));
      if (st === 'pending_qris') return isOwnOrUnit;
      if (st === 'rejected') return isOwnOrUnit || isCommitteeOrStaff;
      return true;
    });
  }, [report?.incomes, role, assignment?.is_assigned, assignment?.assignment_role, profile?.id, accessibleUnitIds]);

  const houseSummary = useMemo(() => {
    if (report?.houseSummary && Array.isArray(report.houseSummary.rows)) {
      return report.houseSummary;
    }
    return buildEventHouseSummary({
      event: report?.event || event,
      units,
      residents,
      unitTargets: report?.unitTargets || [],
      incomes: allIncomes,
    });
  }, [report, event, units, residents, allIncomes]);

  const houseReceiptMap = useMemo(
    () =>
      buildHouseIncomeReceiptMap({
        incomes: allIncomes,
        units,
        residents,
        houseSummary,
        event: report?.event || event,
      }),
    [allIncomes, units, residents, houseSummary, report?.event, event]
  );

  const canDownloadAllReceipts = useMemo(
    () =>
      Boolean(report?.can_download_all_receipts) ||
      canDownloadAllEventReceipts(
        role,
        assignment?.assignment_role || (assignment?.is_assigned ? 'coordinator_member' : null)
      ),
    [report?.can_download_all_receipts, role, assignment?.assignment_role, assignment?.is_assigned]
  );

  const handleDownloadReceipt = (income, receiptMeta) => {
    if (!receiptMeta) return;
    if (!canDownloadAllReceipts && !accessibleUnitIds.has(Number(receiptMeta.unit_id))) {
      toast.error('Kuitansi hanya dapat diunduh oleh pemilik/penghuni rumah terkait, panitia, pengurus, bendahara, atau admin.');
      return;
    }
    try {
      downloadEventReceipt({
        event: report?.event || event,
        income,
        receiptMeta,
        committee: {
          leader_name: leaderName,
          treasurer_names: treasurerNames,
        },
      });
      toast.success(
        `Kuitansi pembayaran ke-${receiptMeta.payment_sequence} (${receiptMeta.house_label}) diunduh.`
      );
    } catch (error) {
      toast.error(error?.message || 'Gagal membuat file kuitansi.');
    }
  };

  const displayedHouseRows = useMemo(() => {
    const q = houseSearch.trim().toLowerCase();
    return (houseSummary.rows || []).filter((row) => {
      if (houseSummary.has_house_target) {
        if (houseFilterMode === 'started' && row.paid_amount <= 0 && row.pending_amount <= 0) {
          return false;
        }
        if (houseFilterMode === 'shortfall' && !['partial', 'unpaid'].includes(row.status)) {
          return false;
        }
        if (houseFilterMode === 'paid' && !['paid', 'overpaid'].includes(row.status)) {
          return false;
        }
      } else if (row.paid_amount <= 0 && row.pending_amount <= 0) {
        return false;
      }

      if (q) {
        const matchLabel = String(row.house_label || '').toLowerCase().includes(q);
        const matchName = String(row.occupant_name || '').toLowerCase().includes(q);
        if (!matchLabel && !matchName) return false;
      }
      return true;
    });
  }, [houseSummary, houseFilterMode, houseSearch]);

  if (loading) return <div className="pv-card p-8 text-center text-sm text-forest-500">Memuat laporan event...</div>;
  if (!canView || !event) return <div className="pv-card p-8 text-center text-sm text-red-600">Event tidak ditemukan atau tidak dapat diakses.</div>;

  let incomes = allIncomes;
  let expenses = dedupeRecordsById((report?.expenses || []).filter((e) => !e.deleted_at));

  if (dateFrom) {
    incomes = incomes.filter((i) => i.income_date >= dateFrom);
    expenses = expenses.filter((e) => (e.expense_date || e.date) >= dateFrom);
  }
  if (dateTo) {
    incomes = incomes.filter((i) => i.income_date <= dateTo);
    expenses = expenses.filter((e) => (e.expense_date || e.date) <= dateTo);
  }
  if (categoryFilter) {
    incomes = incomes.filter((i) => (i.category || '').toLowerCase().includes(categoryFilter.toLowerCase()));
    expenses = expenses.filter((e) => (e.category || '').toLowerCase().includes(categoryFilter.toLowerCase()));
  }

  const verifiedIncomes = incomes.filter((i) => parseIncomeVerificationStatus(i) === 'verified');
  const pendingIncomes = incomes.filter((i) => parseIncomeVerificationStatus(i) === 'pending_verification');
  const filteredTotalIncome = verifiedIncomes.reduce((sum, i) => sum + Number(i.amount || 0), 0);
  const filteredPendingIncome = pendingIncomes.reduce((sum, i) => sum + Number(i.amount || 0), 0);
  const filteredTotalExpense = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const filteredNet = filteredTotalIncome - filteredTotalExpense;

  const myHouseRows = (houseSummary.rows || []).filter((r) => accessibleUnitIds.has(Number(r.unit_id)));
  const isOwnSubmittedOrUnitIncome = (inc) =>
    (inc.recorded_by && profile?.id && String(inc.recorded_by) === String(profile.id)) ||
    (inc.unit_id != null && accessibleUnitIds.has(Number(inc.unit_id)));
  const isOwnRejectedIncome = (inc) =>
    parseIncomeVerificationStatus(inc) === 'rejected' && isOwnSubmittedOrUnitIncome(inc);
  const canCancelIncome = (inc) => {
    if (isReadOnly || role === 'admin_viewer') return false;
    const st = parseIncomeVerificationStatus(inc);
    if (!['pending_qris', 'pending_verification', 'rejected'].includes(st)) return false;
    if (st === 'pending_qris') return isOwnSubmittedOrUnitIncome(inc) || canManageFinance;
    return isOwnSubmittedOrUnitIncome(inc);
  };
  const canCheckPendingQris = (inc) =>
    !isReadOnly &&
    role !== 'admin_viewer' &&
    parseIncomeVerificationStatus(inc) === 'pending_qris' &&
    Boolean(inc.qris_order_id || inc.reference_number) &&
    (isOwnSubmittedOrUnitIncome(inc) || canManageFinance);
  const hasActionColumn =
    canManageFinance ||
    canVerifyIncomes ||
    incomes.some((inc) => isOwnRejectedIncome(inc) || canCancelIncome(inc) || canCheckPendingQris(inc));

  const handleExportCSV = () => {
    const rows = [
      ['Tipe', 'Tanggal', 'Kategori', 'Sumber/Keterangan', 'Metode', 'Status', 'Nominal']
    ];
    incomes.forEach((i) => {
      rows.push([
        'Pemasukan',
        formatDate(i.income_date),
        i.category,
        i.source_name || stripStatusTags(i.description),
        i.payment_method || '-',
        parseIncomeVerificationStatus(i),
        i.amount,
      ]);
    });
    expenses.forEach((e) => {
      rows.push([
        'Pengeluaran',
        formatDate(e.expense_date || e.date),
        e.category,
        e.description,
        '-',
        'verified',
        e.amount,
      ]);
    });
    downloadCsv(`laporan_transaksi_event_${event.event_code || eventId}.csv`, rows);
  };

  const handleExportHouseCSV = () => {
    const rows = houseSummary.has_house_target
      ? [['Blok', 'No Rumah', 'Rumah', 'Penghuni / Pemilik', 'Target', 'Sudah Dibayar', 'Sisa / Kurang', 'Status']]
      : [['Blok', 'No Rumah', 'Rumah', 'Penghuni / Pemilik', 'Jumlah Setoran', 'Sudah Dibayar']];

    displayedHouseRows.forEach((row) => {
      if (houseSummary.has_house_target) {
        rows.push([
          row.block,
          row.unit_number,
          row.house_label,
          row.occupant_name || '-',
          row.target_amount ?? 0,
          row.paid_amount,
          row.remaining_amount ?? 0,
          row.status,
        ]);
      } else {
        rows.push([
          row.block,
          row.unit_number,
          row.house_label,
          row.occupant_name || '-',
          row.payment_count,
          row.paid_amount,
        ]);
      }
    });
    downloadCsv(`rekap_rumah_event_${event.event_code || eventId}.csv`, rows);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link className="text-sm text-forest-500 hover:text-forest-800" to="/events">← Kembali ke Daftar Event</Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-forest-900">{event.title}</h1>
            <span className="rounded-full bg-forest-100 px-3 py-1 text-xs font-semibold text-forest-700 uppercase">{event.status}</span>
            {houseSummary.has_house_target ? (
              <span className="rounded-full bg-gold-50 border border-gold-200 px-3 py-1 text-xs font-semibold text-gold-800">
                🎯 Target Default: {formatRupiah(houseSummary.default_target_amount || 0)}/rumah
              </span>
            ) : (
              <span className="rounded-full bg-sky-50 border border-sky-200 px-3 py-1 text-xs font-medium text-sky-700">
                📊 Tanpa Target per Rumah
              </span>
            )}
            {isPublicFinanceView && (
              <span className="rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-xs font-semibold text-emerald-700">
                🌐 Terbuka ke Warga
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-forest-500">
            📅 {formatDate(event.event_date)}{event.location ? ` · 📍 ${event.location}` : ''}
          </p>

          {/* Committee badges in detail header */}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1 text-amber-800 font-medium">
              👑 Ketua Event: {leaderName || 'Belum di-assign'}
            </span>
            <span className="rounded-md bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-emerald-800 font-medium">
              💰 Bendahara Event: {treasurerNames.length > 0 ? treasurerNames.join(', ') : 'Belum di-assign'}
            </span>
          </div>
        </div>

        {/* Header Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {canSelfPay && (
            <button
              type="button"
              onClick={() => {
                setPayInitialData(null);
                setShowPayModal(true);
              }}
              className="inline-flex items-center gap-2 bg-forest-800 hover:bg-forest-700 text-gold-400 text-xs font-bold px-4 py-2.5 rounded-lg shadow-sm transition-colors"
            >
              <AiOutlineCreditCard className="text-base" />
              <span>Bayar / Lapor Pembayaran Event</span>
            </button>
          )}
          {event.documentation_url && (
            <a
              href={event.documentation_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-3 py-2 rounded-lg shadow-sm transition-colors"
            >
              <span>📁</span> Buka Folder Dokumentasi Kegiatan
            </a>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 bg-white p-4 rounded-xl shadow-sm border border-forest-100">
        <label className="text-sm text-forest-700 flex flex-col">Dari Tanggal<input type="date" className="pv-input py-1 text-sm mt-1" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} /></label>
        <label className="text-sm text-forest-700 flex flex-col">Sampai Tanggal<input type="date" className="pv-input py-1 text-sm mt-1" value={dateTo} onChange={(e) => setDateTo(e.target.value)} /></label>
        <label className="text-sm text-forest-700 flex flex-col">Kategori<input type="text" className="pv-input py-1 text-sm mt-1" placeholder="Cari..." value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} /></label>
        <div className="flex-1 text-right mt-5">
          <button type="button" className="pv-btn-ghost py-1.5 text-sm" onClick={handleExportCSV}>Export Transaksi CSV</button>
        </div>
      </div>

      {!canManageFinance && (
        <div className="bg-blue-50 border border-blue-200 text-blue-800 px-4 py-2.5 rounded-lg text-xs sm:text-sm flex flex-wrap items-center justify-between gap-2">
          <span>
            {canSelfPay
              ? 'Transparansi & Pembayaran Event: Anda dapat memantau laporan keuangan berjalan sekaligus membayar atau mengirim bukti transfer event untuk rumah Anda sendiri.'
              : role === 'warga'
              ? 'Mode Read-Only Warga: Anda melihat laporan keuangan berjalan event ini untuk transparansi warga.'
              : 'Mode Read-Only: Anda hanya dapat memantau laporan keuangan event ini tanpa mengubah transaksi.'}
          </span>
        </div>
      )}

      {myHouseRows.length > 0 && canSelfPay && (
        <div className="pv-card border-gold-200 bg-gradient-to-r from-forest-50 via-white to-gold-50/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs font-bold uppercase tracking-wide text-forest-700">
                🏠 Status Kontribusi Rumah Anda
              </p>
              <div className="flex flex-wrap gap-3 text-xs">
                {myHouseRows.map((row) => (
                  <div key={row.unit_id} className="flex flex-wrap items-center gap-2 rounded-lg bg-white border border-forest-200 px-3 py-1.5 shadow-xs">
                    <span className="font-bold text-forest-900">{row.house_label}</span>
                    {houseSummary.has_house_target && getHouseStatusBadge(row)}
                    <span className="text-forest-600">
                      Terverifikasi: <strong className="text-emerald-700">{formatRupiah(row.paid_amount)}</strong>
                    </span>
                    {row.pending_amount > 0 && (
                      <span className="text-amber-700 font-medium">
                        (⏳ Pending: {formatRupiah(row.pending_amount)})
                      </span>
                    )}
                    {houseSummary.has_house_target && row.remaining_amount > 0 && (
                      <span className="text-red-600 font-semibold">
                        Kurang: {formatRupiah(row.remaining_amount)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setPayInitialData(null);
                setShowPayModal(true);
              }}
              className="pv-btn-primary text-xs py-2 px-3.5"
            >
              💳 Bayar Sekarang
            </button>
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="pv-card p-4">
          <p className="text-xs text-forest-500">Total Pemasukan</p>
          <p className="mt-1 text-xl font-bold font-mono text-emerald-700">{formatRupiah(filteredTotalIncome)}</p>
          {filteredPendingIncome > 0 && (
            <p className="text-[11px] text-amber-700 mt-1">+ {formatRupiah(filteredPendingIncome)} menunggu verifikasi</p>
          )}
        </div>
        <div className="pv-card p-4">
          <p className="text-xs text-forest-500">Total Pengeluaran</p>
          <p className="mt-1 text-xl font-bold font-mono text-red-600">{formatRupiah(filteredTotalExpense)}</p>
        </div>
        <div className="pv-card p-4">
          <p className="text-xs text-forest-500">Saldo / Net</p>
          <p className="mt-1 text-xl font-bold font-mono text-forest-900">{formatRupiah(filteredNet)}</p>
        </div>
      </div>

      {/* Rekap Pembayaran per Rumah */}
      <div className="pv-card overflow-hidden">
        <div className="border-b border-forest-100 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-forest-900">Rekap Pembayaran per Rumah</h2>
            <p className="text-xs text-forest-500 mt-0.5">
              {houseSummary.has_house_target
                ? 'Menampilkan nominal yang sudah dibayar, target rumah, dan sisa kekurangannya (diurutkan per blok & nomor rumah).'
                : 'Menampilkan total pembayaran masing-masing rumah yang sudah membayar (diurutkan per blok & nomor rumah).'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManageTargets && houseSummary.has_house_target && (
              <button
                type="button"
                onClick={() => setShowTargetsModal(true)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gold-50 hover:bg-gold-100 text-gold-800 border border-gold-200"
              >
                🎯 Atur Target per Rumah
              </button>
            )}
            <button
              type="button"
              onClick={handleExportHouseCSV}
              className="pv-btn-ghost py-1.5 px-3 text-xs border border-forest-200"
            >
              Export Rekap Rumah CSV
            </button>
          </div>
        </div>

        {/* Ringkasan Rumah & Non-Rumah */}
        <div className="px-5 py-3 bg-forest-50/70 border-b border-forest-100 flex flex-wrap items-center gap-3 text-xs">
          <span className="px-2.5 py-1 rounded-lg bg-white border border-forest-200 text-forest-800 font-medium">
            🏠 Rumah Sudah Bayar: <strong>{houseSummary.paid_house_count}</strong> ({formatRupiah(houseSummary.total_house_paid)})
          </span>
          {houseSummary.has_house_target && (
            <>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-medium">
                ✅ Lunas: <strong>{houseSummary.fully_paid_count}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 font-medium">
                ⏳ Kurang: <strong>{houseSummary.partial_count}</strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-red-50 border border-red-200 text-red-700 font-medium">
                ⭕ Belum Bayar: <strong>{houseSummary.unpaid_count}</strong>
              </span>
            </>
          )}
          {houseSummary.total_other_income > 0 && (
            <span className="px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 font-medium">
              ➕ Pemasukan Non-Rumah / Lainnya: <strong>{formatRupiah(houseSummary.total_other_income)}</strong>
            </span>
          )}
        </div>

        {/* Filter & Search Bar Rekap Rumah */}
        <div className="px-5 py-3 border-b border-forest-100 flex flex-wrap items-center justify-between gap-3">
          <input
            type="text"
            className="pv-input py-1.5 text-xs max-w-xs"
            placeholder="Cari blok, no rumah, atau nama..."
            value={houseSearch}
            onChange={(e) => setHouseSearch(e.target.value)}
          />
          {houseSummary.has_house_target && (
            <div className="flex flex-wrap gap-1.5">
              {[
                { key: 'started', label: 'Sudah Mulai Bayar' },
                { key: 'all', label: 'Semua Ber-target' },
                { key: 'shortfall', label: 'Masih Kurang / Belum Bayar' },
                { key: 'paid', label: 'Lunas' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setHouseFilterMode(opt.key)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                    houseFilterMode === opt.key
                      ? 'bg-forest-800 text-white border-forest-800'
                      : 'bg-white text-forest-700 border-forest-200 hover:bg-forest-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {displayedHouseRows.length === 0 ? (
          <div className="p-6 text-center text-sm text-forest-500">
            {houseSummary.has_house_target && houseFilterMode === 'started' && houseSummary.unpaid_count > 0
              ? 'Belum ada rumah yang mulai membayar. Klik filter "Semua Ber-target" untuk melihat daftar target rumah.'
              : 'Belum ada data pembayaran per rumah yang sesuai dengan filter.'}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-forest-50 text-xs uppercase text-forest-500 font-semibold">
                  <tr>
                    <th className="px-5 py-3">No. Rumah</th>
                    <th className="px-5 py-3">Penghuni / Pemilik</th>
                    {houseSummary.has_house_target ? (
                      <>
                        <th className="px-5 py-3 text-right">Target</th>
                        <th className="px-5 py-3 text-right">Sudah Bayar</th>
                        <th className="px-5 py-3 text-right">Sisa / Kurang</th>
                        <th className="px-5 py-3 text-center">Status</th>
                      </>
                    ) : (
                      <>
                        <th className="px-5 py-3 text-center">Setoran</th>
                        <th className="px-5 py-3 text-right">Sudah Dibayar</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-forest-100">
                  {displayedHouseRows.map((row) => (
                    <tr key={row.unit_id} className="hover:bg-forest-50/40">
                      <td className="px-5 py-3 font-bold text-forest-900 whitespace-nowrap">
                        {row.house_label}
                      </td>
                      <td className="px-5 py-3 text-xs text-forest-600">
                        <div>{row.occupant_name || '-'}</div>
                        {row.target_notes && (
                          <div className="text-[11px] text-forest-400">{row.target_notes}</div>
                        )}
                      </td>
                      {houseSummary.has_house_target ? (
                        <>
                          <td className="px-5 py-3 text-right font-mono text-forest-700 whitespace-nowrap">
                            {formatRupiah(row.target_amount)}
                            {row.has_custom_target && (
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-sans">
                                Custom
                              </span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">
                            {formatRupiah(row.paid_amount)}
                            {row.pending_amount > 0 && (
                              <div className="text-[10px] text-amber-600 font-normal">
                                (+{formatRupiah(row.pending_amount)} pending)
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right font-mono font-semibold whitespace-nowrap">
                            {row.remaining_amount > 0 ? (
                              <span className="text-red-600">{formatRupiah(row.remaining_amount)}</span>
                            ) : row.excess_amount > 0 ? (
                              <span className="text-emerald-700">Rp 0 (+{formatRupiah(row.excess_amount)})</span>
                            ) : (
                              <span className="text-emerald-700">Rp 0</span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-center whitespace-nowrap">
                            {getHouseStatusBadge(row)}
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-5 py-3 text-center text-xs text-forest-600 whitespace-nowrap">
                            {row.payment_count}x
                          </td>
                          <td className="px-5 py-3 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">
                            {formatRupiah(row.paid_amount)}
                            {row.pending_amount > 0 && (
                              <div className="text-[10px] text-amber-600 font-normal">
                                (+{formatRupiah(row.pending_amount)} pending)
                              </div>
                            )}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-forest-100">
              {displayedHouseRows.map((row) => (
                <div key={row.unit_id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-sm text-forest-900">{row.house_label}</p>
                      <p className="text-xs text-forest-500">{row.occupant_name || '-'}</p>
                    </div>
                    {houseSummary.has_house_target ? (
                      getHouseStatusBadge(row)
                    ) : (
                      <span className="text-xs font-semibold text-forest-600 bg-forest-50 px-2 py-0.5 rounded-full border border-forest-200">
                        {row.payment_count}x setor
                      </span>
                    )}
                  </div>
                  {houseSummary.has_house_target ? (
                    <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                      <div className="bg-forest-50 rounded-lg p-2">
                        <span className="text-[10px] text-forest-500 block">Target</span>
                        <span className="font-mono font-semibold text-forest-800">{formatRupiah(row.target_amount)}</span>
                      </div>
                      <div className="bg-emerald-50 rounded-lg p-2">
                        <span className="text-[10px] text-emerald-700 block">Sudah Bayar</span>
                        <span className="font-mono font-semibold text-emerald-800">{formatRupiah(row.paid_amount)}</span>
                      </div>
                      <div className={`${row.remaining_amount > 0 ? 'bg-red-50' : 'bg-emerald-50'} rounded-lg p-2`}>
                        <span className="text-[10px] text-forest-500 block">Kurang</span>
                        <span className={`font-mono font-semibold ${row.remaining_amount > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                          {formatRupiah(row.remaining_amount)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between pt-1 text-xs bg-emerald-50 rounded-lg px-3 py-2">
                      <span className="text-emerald-800 font-medium">Sudah Dibayar</span>
                      <span className="font-mono font-bold text-emerald-700">{formatRupiah(row.paid_amount)}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Rincian Pemasukan */}
      <div className="pv-card overflow-hidden">
        <div className="border-b border-forest-100 px-5 py-4 flex flex-wrap justify-between items-center gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-semibold text-forest-900">Rincian Pemasukan</h2>
            {canVerifyIncomes && pendingIncomes.length > 0 && (
              <span className="inline-flex items-center rounded-full bg-amber-100 border border-amber-300 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                ⏳ {pendingIncomes.length} Menunggu Verifikasi
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {canSelfPay && !canManageFinance && (
              <button
                type="button"
                className="pv-btn-primary py-1.5 px-3 text-xs"
                onClick={() => {
                  setPayInitialData(null);
                  setShowPayModal(true);
                }}
              >
                + Bayar / Upload Bukti
              </button>
            )}
            {canManageFinance && (
              <button
                className="pv-btn-primary py-1 px-3 text-xs"
                onClick={() => {
                  if (showIncomeForm) {
                    handleCancelIncomeForm();
                  } else {
                    setShowIncomeForm(true);
                  }
                }}
              >
                {showIncomeForm ? 'Batal' : '+ Pemasukan'}
              </button>
            )}
          </div>
        </div>

        {canVerifyIncomes && pendingIncomes.length > 0 && (
          <div className="bg-amber-50 border-b border-amber-200 px-5 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              ⏳ Terdapat <strong>{pendingIncomes.length} bukti transfer warga</strong> ({formatRupiah(filteredPendingIncome)}) menunggu verifikasi Bendahara Event / Bendahara Perumahan / Admin.
            </span>
          </div>
        )}

        {canManageFinance && showIncomeForm && (
          <form className="p-5 border-b border-forest-100 bg-forest-50 grid gap-3 md:grid-cols-2" onSubmit={submitIncome}>
            {editingIncomeId && (
              <div className="md:col-span-2 flex items-center justify-between rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-xs font-semibold text-blue-800">
                <span>✏️ Mengedit Pemasukan Event</span>
                <button
                  type="button"
                  onClick={handleCancelIncomeForm}
                  className="text-forest-600 hover:text-forest-900 underline font-normal"
                >
                  Batal Edit
                </button>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Tanggal *</label>
              <input
                className="pv-input w-full"
                type="date"
                value={incomeForm.income_date}
                onChange={(e) => setIncomeForm({ ...incomeForm, income_date: e.target.value })}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Kategori *</label>
              <input
                className="pv-input w-full"
                placeholder="Contoh: Patungan, Donasi"
                value={incomeForm.category}
                onChange={(e) => setIncomeForm({ ...incomeForm, category: e.target.value })}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Sumber / Pembayar *</label>
              <select
                className="pv-input w-full"
                value={sourceSelection}
                onChange={(e) => {
                  const val = e.target.value;
                  setSourceSelection(val);
                  if (val === '__OTHER__') {
                    setSelectedUnitId(null);
                    setIncomeForm((prev) => ({ ...prev, source_name: customSource }));
                  } else {
                    const matched = residentOptions.find((opt) => opt.value === val);
                    setSelectedUnitId(matched ? matched.id : null);
                    setIncomeForm((prev) => ({ ...prev, source_name: val }));
                  }
                }}
                required
              >
                <option value="">-- Pilih Warga (No Rumah &amp; Nama) --</option>
                <optgroup label="Daftar Warga Palm Village (Per Rumah)">
                  {residentOptions.map((opt) => (
                    <option key={opt.id} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Luar Warga / Lainnya">
                  <option value="__OTHER__">➕ Lainnya (Input Manual / Luar Warga)</option>
                </optgroup>
              </select>

              {sourceSelection === '__OTHER__' && (
                <input
                  type="text"
                  className="pv-input w-full mt-2 border-amber-400 focus:border-amber-600 bg-amber-50/60"
                  placeholder="Ketik sumber pembayaran manual (contoh: Kas RT, Sponsor, Donatur Luar)"
                  value={customSource}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomSource(val);
                    setIncomeForm((prev) => ({ ...prev, source_name: val }));
                  }}
                  required
                  autoFocus
                />
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Nominal (Rp) *</label>
              <input
                className="pv-input w-full"
                type="number"
                placeholder="Contoh: 750000"
                value={incomeForm.amount}
                onChange={(e) => setIncomeForm({ ...incomeForm, amount: e.target.value })}
                required
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-forest-700 mb-1">Metode Pembayaran</label>
              <select
                className="pv-input w-full"
                value={incomeForm.payment_method}
                onChange={(e) => setIncomeForm({ ...incomeForm, payment_method: e.target.value })}
              >
                <option value="cash">💵 Tunai / Cash</option>
                <option value="bank_transfer">🏦 Transfer Bank</option>
                {!editingIncomeId && qrisEnabled && <option value="qris">📱 QRIS (+0,75% Otomatis Sistem)</option>}
                <option value="other">Lainnya</option>
              </select>
            </div>

            {incomeForm.payment_method === 'bank_transfer' && (
              <div className="md:col-span-2 rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900">
                🏦 <strong>Rekening Tujuan Event:</strong> {EVENT_BANK_TRANSFER_ACCOUNT.bankName}{' '}
                <span className="font-mono font-bold">{EVENT_BANK_TRANSFER_ACCOUNT.accountNumber}</span>{' '}
                (a/n {EVENT_BANK_TRANSFER_ACCOUNT.accountHolder})
              </div>
            )}

            {incomeForm.payment_method === 'qris' && !editingIncomeId && (
              <div className="md:col-span-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                ⚡ <strong>Pembayaran QRIS Otomatis:</strong> Setelah klik tombol simpan, kode QRIS resmi (+0,75% biaya admin ditanggung pembayar) akan dibuat dan diverifikasi otomatis oleh sistem saat lunas.
              </div>
            )}

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-forest-700 mb-1">Deskripsi / Catatan</label>
              <textarea
                className="pv-input w-full"
                rows="2"
                placeholder="Keterangan tambahan (contoh: Pembayaran 1 - Lunas)"
                value={incomeForm.description}
                onChange={(e) => setIncomeForm({ ...incomeForm, description: e.target.value })}
              />
            </div>

            {/* Bukti Pemasukan File Upload */}
            {incomeForm.payment_method !== 'qris' && (
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-forest-700 mb-1">
                  Bukti Pemasukan / Transfer <span className="text-forest-400 font-normal">(opsional, JPG/PNG, maks 2 MB)</span>
                </label>
                <label
                  className={`flex items-center gap-3 p-3 border-2 border-dashed border-forest-200 rounded-lg transition-colors ${
                    submittingIncome ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:border-gold-400 hover:bg-forest-50/50'
                  }`}
                >
                  <AiOutlinePaperClip size={20} className="text-forest-400 shrink-0" />
                  <span className="text-xs text-forest-600 flex-1 truncate">
                    {selectedIncomeFile
                      ? `📎 ${selectedIncomeFile.name} (${(selectedIncomeFile.size / 1024).toFixed(0)} KB)`
                      : existingIncomeReceipt
                      ? `Tersimpan: ${existingIncomeReceipt.name}`
                      : incomeFileName || 'Pilih file bukti transfer / kwitansi (JPG/PNG)'}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png"
                    className="hidden"
                    onChange={handleIncomeFile}
                    disabled={submittingIncome}
                  />
                </label>
                {incomeUploadError && (
                  <p className="text-[11px] text-red-600 mt-1">⚠️ {incomeUploadError}</p>
                )}
                {(selectedIncomeFile || existingIncomeReceipt) && (
                  <div className="flex items-center justify-between mt-1 text-[11px]">
                    {existingIncomeReceipt?.url && !selectedIncomeFile && (
                      <a
                        href={existingIncomeReceipt.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-emerald-700 hover:text-emerald-900 underline font-medium"
                      >
                        Lihat bukti saat ini ↗
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={handleRemoveIncomeFile}
                      disabled={submittingIncome}
                      className={`ml-auto ${
                        submittingIncome ? 'text-forest-300 cursor-not-allowed' : 'text-red-500 hover:text-red-700'
                      }`}
                    >
                      Hapus file
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              className="pv-btn-primary md:col-span-2"
              disabled={submittingIncome}
            >
              {submittingIncome
                ? 'Menyimpan...'
                : editingIncomeId
                ? 'Simpan Perubahan Pemasukan'
                : incomeForm.payment_method === 'qris'
                ? '💳 Buat QRIS Event →'
                : 'Simpan & Verifikasi Otomatis'}
            </button>
          </form>
        )}

        {incomes.length === 0 ? <p className="p-5 text-sm text-forest-500">Belum ada pemasukan event.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-forest-50 text-xs uppercase text-forest-500 font-semibold">
                <tr>
                  <th className="px-5 py-3">Tanggal</th>
                  <th className="px-5 py-3">Kategori / Sumber</th>
                  <th className="px-5 py-3">Metode</th>
                  <th className="px-5 py-3 text-right">Nominal</th>
                  <th className="px-5 py-3 text-center">Bukti</th>
                  <th className="px-5 py-3 text-center">Kuitansi</th>
                  {hasActionColumn && <th className="px-5 py-3 text-center">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-forest-100">
                {incomes.map((income) => {
                  const receiptUrl = income.receipt_file_url || income.receipt_file;
                  const incStatus = parseIncomeVerificationStatus(income);
                  const cleanDesc = stripStatusTags(income.description);
                  const receiptMeta = houseReceiptMap.get(income.id);
                  const canDownloadReceipt = Boolean(
                    receiptMeta && (canDownloadAllReceipts || accessibleUnitIds.has(Number(receiptMeta.unit_id)))
                  );
                  const showResubmit = isOwnRejectedIncome(income) && canSelfPay;
                  return (
                    <tr key={income.id} className={incStatus === 'pending_verification' ? 'bg-amber-50/40' : ''}>
                      <td className="px-5 py-3 whitespace-nowrap">{formatDate(income.income_date)}</td>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-forest-900">{income.category}</span>
                          {receiptMeta && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                              Ke-{receiptMeta.payment_sequence}
                            </span>
                          )}
                          {incStatus === 'verified' && income.payment_method === 'qris' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 font-semibold">
                              ⚡ Otomatis (QRIS)
                            </span>
                          )}
                          {incStatus === 'pending_verification' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                              Menunggu Verifikasi
                            </span>
                          )}
                          {incStatus === 'pending_qris' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold">
                              Menunggu Pembayaran QRIS
                            </span>
                          )}
                          {incStatus === 'rejected' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-semibold">
                              Ditolak
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-forest-500">{income.source_name}</div>
                        {cleanDesc && (
                          <div className="text-xs text-forest-400 mt-0.5 line-clamp-1">{cleanDesc}</div>
                        )}
                        {incStatus === 'rejected' && income.rejection_reason && (
                          <div className="text-xs text-red-600 mt-1 font-medium">
                            Alasan ditolak: {income.rejection_reason}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3 text-xs font-medium text-forest-700 whitespace-nowrap">
                        {income.payment_method === 'bank_transfer'
                          ? '🏦 Transfer Bank'
                          : income.payment_method === 'qris'
                          ? '📱 QRIS'
                          : income.payment_method === 'cash'
                          ? '💵 Tunai'
                          : (income.payment_method || '-')}
                      </td>
                      <td className={`px-5 py-3 text-right font-mono font-semibold whitespace-nowrap ${
                        incStatus === 'rejected'
                          ? 'text-red-400 line-through'
                          : incStatus === 'pending_verification'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}>
                        {formatRupiah(income.amount)}
                      </td>
                      <td className="px-5 py-3 text-center whitespace-nowrap">
                        {receiptUrl ? (
                          <button
                            type="button"
                            onClick={() => setProofPreviewState({ item: income, kind: 'income' })}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-1 rounded transition-colors"
                            title={income.receipt_file_name || 'Lihat Preview Bukti Pembayaran'}
                          >
                            <AiOutlinePaperClip className="shrink-0" />
                            <span>Bukti</span>
                          </button>
                        ) : (
                          <span className="text-xs text-forest-300">-</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-center whitespace-nowrap">
                        {canDownloadReceipt ? (
                          <button
                            type="button"
                            onClick={() => handleDownloadReceipt(income, receiptMeta)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-forest-800 hover:text-forest-950 bg-forest-50 hover:bg-forest-100 border border-forest-200 px-2.5 py-1 rounded transition-colors"
                            title={`Unduh Kuitansi Pembayaran ke-${receiptMeta.payment_sequence} (Total terbayar: ${formatRupiah(receiptMeta.total_house_paid)})`}
                          >
                            <AiOutlineDownload className="shrink-0" />
                            <span>Kuitansi</span>
                          </button>
                        ) : (
                          <span
                            className="text-xs text-forest-300"
                            title={
                              incStatus === 'pending_verification'
                                ? 'Kuitansi tersedia setelah transaksi terverifikasi'
                                : incStatus === 'rejected'
                                ? 'Transaksi ditolak tidak memiliki kuitansi'
                                : receiptMeta
                                ? 'Kuitansi hanya dapat diunduh oleh pemilik/penghuni rumah terkait, panitia, pengurus, bendahara, atau admin'
                                : 'Kuitansi khusus pembayaran rumah yang terverifikasi'
                            }
                          >
                            -
                          </span>
                        )}
                      </td>
                      {hasActionColumn && (
                        <td className="px-5 py-3 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-2">
                            {incStatus === 'pending_verification' && canVerifyIncomes && (
                              <>
                                <button
                                  type="button"
                                  disabled={verifyingId === income.id}
                                  onClick={() => handleApproveIncome(income)}
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 hover:bg-emerald-700 px-2 py-1 text-xs font-semibold text-white disabled:opacity-50"
                                >
                                  <AiOutlineCheck /> Setujui
                                </button>
                                <button
                                  type="button"
                                  disabled={verifyingId === income.id}
                                  onClick={() => {
                                    setRejectingIncome(income);
                                    setRejectReasonInput('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded bg-red-600 hover:bg-red-700 px-2 py-1 text-xs font-semibold text-white disabled:opacity-50"
                                >
                                  <AiOutlineClose /> Tolak
                                </button>
                              </>
                            )}
                            {canCheckPendingQris(income) && (
                              <button
                                type="button"
                                disabled={checkingQrisId === income.id}
                                onClick={() => handleCheckPendingQrisRow(income)}
                                className="inline-flex items-center gap-1 rounded bg-sky-600 hover:bg-sky-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                              >
                                {checkingQrisId === income.id ? 'Mengecek...' : 'Cek Status'}
                              </button>
                            )}
                            {showResubmit && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPayInitialData({
                                    unit_id: income.unit_id,
                                    amount: income.amount,
                                    category: income.category,
                                    description: cleanDesc,
                                    payment_method: income.payment_method === 'cash' ? 'cash' : 'bank_transfer',
                                  });
                                  setShowPayModal(true);
                                }}
                                className="inline-flex items-center gap-1 rounded bg-forest-800 hover:bg-forest-700 px-2.5 py-1 text-xs font-semibold text-gold-400"
                              >
                                Kirim Ulang
                              </button>
                            )}
                            {canCancelIncome(income) && (
                              <button
                                type="button"
                                disabled={cancellingId === income.id}
                                onClick={() => handleCancelIncome(income)}
                                className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-700 disabled:opacity-50"
                              >
                                {cancellingId === income.id ? 'Membatalkan...' : 'Batalkan'}
                              </button>
                            )}
                            {canManageFinance && incStatus !== 'pending_qris' && (
                              <>
                                <button
                                  type="button"
                                  className="text-xs font-semibold text-blue-600 hover:text-blue-800 hover:underline"
                                  onClick={() => handleStartEditIncome(income)}
                                >
                                  Edit
                                </button>
                                <span className="text-forest-200">|</span>
                                <button
                                  type="button"
                                  className="text-xs font-semibold text-red-600 hover:text-red-800 hover:underline"
                                  onClick={() => handleDeleteIncome(income.id)}
                                >
                                  Hapus
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Rincian Pengeluaran */}
      <div className="pv-card overflow-hidden">
        <div className="border-b border-forest-100 px-5 py-4 flex justify-between items-center">
          <h2 className="font-semibold text-forest-900">Rincian Pengeluaran</h2>
          {canManageFinance && (
            <button
              className="pv-btn-primary py-1 px-3 text-xs"
              onClick={() => {
                if (showExpenseForm) {
                  handleCancelExpenseForm();
                } else {
                  setShowExpenseForm(true);
                }
              }}
            >
              {showExpenseForm ? 'Batal' : '+ Pengeluaran'}
            </button>
          )}
        </div>

        {canManageFinance && showExpenseForm && (
          <form className="p-5 border-b border-forest-100 bg-forest-50 grid gap-3 md:grid-cols-2" onSubmit={submitExpense}>
            {editingExpenseId && (
              <div className="md:col-span-2 flex items-center justify-between rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-xs font-semibold text-blue-800">
                <span>✏️ Mengedit Pengeluaran Event</span>
                <button
                  type="button"
                  onClick={handleCancelExpenseForm}
                  className="text-forest-600 hover:text-forest-900 underline font-normal"
                >
                  Batal Edit
                </button>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Tanggal *</label>
              <input className="pv-input w-full" type="date" value={expenseForm.expense_date} onChange={(e) => setExpenseForm({ ...expenseForm, expense_date: e.target.value })} required />
            </div>
            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Kategori *</label>
              <input className="pv-input w-full" placeholder="Kategori" value={expenseForm.category} onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })} required />
            </div>
            <div>
              <label className="block text-xs font-medium text-forest-700 mb-1">Nominal (Rp) *</label>
              <input className="pv-input w-full" type="number" placeholder="Nominal" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} required />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-forest-700 mb-1">Deskripsi / Catatan</label>
              <textarea className="pv-input w-full" rows="2" placeholder="Deskripsi" value={expenseForm.description} onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })} />
            </div>

            {/* Bukti Pengeluaran File Upload */}
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-forest-700 mb-1">
                Bukti Pengeluaran / Kwitansi <span className="text-forest-400 font-normal">(opsional, JPG/PNG, maks 2 MB)</span>
              </label>
              <label
                className={`flex items-center gap-3 p-3 border-2 border-dashed border-forest-200 rounded-lg transition-colors ${
                  submittingExpense ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:border-gold-400 hover:bg-forest-50/50'
                }`}
              >
                <AiOutlinePaperClip size={20} className="text-forest-400 shrink-0" />
                <span className="text-xs text-forest-600 flex-1 truncate">
                  {selectedExpenseFile
                    ? `📎 ${selectedExpenseFile.name} (${(selectedExpenseFile.size / 1024).toFixed(0)} KB)`
                    : existingExpenseReceipt
                    ? `Tersimpan: ${existingExpenseReceipt.name}`
                    : expenseFileName || 'Pilih file bukti kwitansi / nota (JPG/PNG)'}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png"
                  className="hidden"
                  onChange={handleExpenseFile}
                  disabled={submittingExpense}
                />
              </label>
              {expenseUploadError && (
                <p className="text-[11px] text-red-600 mt-1">⚠️ {expenseUploadError}</p>
              )}
              {(selectedExpenseFile || existingExpenseReceipt) && (
                <div className="flex items-center justify-between mt-1 text-[11px]">
                  {existingExpenseReceipt?.url && !selectedExpenseFile && (
                    <a
                      href={existingExpenseReceipt.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-red-700 hover:text-red-900 underline font-medium"
                    >
                      Lihat bukti saat ini ↗
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={handleRemoveExpenseFile}
                    disabled={submittingExpense}
                    className={`ml-auto ${
                      submittingExpense ? 'text-forest-300 cursor-not-allowed' : 'text-red-500 hover:text-red-700'
                    }`}
                  >
                    Hapus file
                  </button>
                </div>
              )}
            </div>

            <button
              type="submit"
              className="pv-btn-primary md:col-span-2"
              disabled={submittingExpense}
            >
              {submittingExpense
                ? 'Menyimpan...'
                : editingExpenseId
                ? 'Simpan Perubahan Pengeluaran'
                : 'Simpan Pengeluaran'}
            </button>
          </form>
        )}

        {expenses.length === 0 ? <p className="p-5 text-sm text-forest-500">Belum ada pengeluaran event.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-forest-50 text-xs uppercase text-forest-500 font-semibold">
                <tr>
                  <th className="px-5 py-3">Tanggal</th>
                  <th className="px-5 py-3">Kategori</th>
                  <th className="px-5 py-3">Deskripsi</th>
                  <th className="px-5 py-3 text-right">Nominal</th>
                  <th className="px-5 py-3 text-center">Bukti</th>
                  {canManageFinance && <th className="px-5 py-3 text-center">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-forest-100">
                {expenses.map((expense) => {
                  const receiptUrl = expense.receipt_file_url || expense.receipt_file || expense.receipt_file_path;
                  return (
                    <tr key={expense.id}>
                      <td className="px-5 py-3 whitespace-nowrap">{formatDate(expense.expense_date || expense.date)}</td>
                      <td className="px-5 py-3 font-semibold text-forest-900">{expense.category}</td>
                      <td className="px-5 py-3 text-xs text-forest-500">{expense.description || '-'}</td>
                      <td className="px-5 py-3 text-right font-mono font-semibold text-red-600 whitespace-nowrap">
                        {formatRupiah(expense.amount)}
                      </td>
                      <td className="px-5 py-3 text-center whitespace-nowrap">
                        {receiptUrl ? (
                          <button
                            type="button"
                            onClick={() => setProofPreviewState({ item: expense, kind: 'expense' })}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:text-red-900 bg-red-50 hover:bg-red-100 border border-red-200 px-2 py-1 rounded transition-colors"
                            title={expense.receipt_file_name || 'Lihat Preview Bukti Pengeluaran'}
                          >
                            <AiOutlinePaperClip className="shrink-0" />
                            <span>Bukti</span>
                          </button>
                        ) : (
                          <span className="text-xs text-forest-300">-</span>
                        )}
                      </td>
                      {canManageFinance && (
                        <td className="px-5 py-3 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              className="text-xs font-semibold text-blue-600 hover:text-blue-800 hover:underline"
                              onClick={() => handleStartEditExpense(expense)}
                            >
                              Edit
                            </button>
                            <span className="text-forest-200">|</span>
                            <button
                              type="button"
                              className="text-xs font-semibold text-red-600 hover:text-red-800 hover:underline"
                              onClick={() => handleDeleteExpense(expense.id)}
                            >
                              Hapus
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-xs text-forest-400">Data laporan mengikuti otorisasi backend/RLS; akses assignment tidak dapat dipakai untuk event lain.</p>

      <EventUnitTargetsModal
        open={showTargetsModal}
        onClose={() => setShowTargetsModal(false)}
        event={event}
        token={token}
        units={units}
        residents={residents}
        existingTargets={report?.unitTargets || []}
        onSaved={load}
      />

      <ProofPreviewModal
        open={Boolean(proofPreviewState?.item)}
        onClose={() => setProofPreviewState(null)}
        item={proofPreviewState?.item || null}
        kind={proofPreviewState?.kind || 'income'}
      />

      <EventPaymentModal
        open={showPayModal}
        onClose={() => {
          setShowPayModal(false);
          setPayInitialData(null);
        }}
        event={event}
        houseSummary={houseSummary}
        residentOptions={residentOptions}
        accessibleUnitIds={accessibleUnitIds}
        role={role}
        assignmentRole={assignment?.assignment_role || null}
        isReadOnly={isReadOnly}
        profile={profile}
        token={token}
        qrisEnabled={qrisEnabled}
        qrisProvider={qrisProvider}
        initialData={payInitialData}
        onSuccess={load}
        onStartQris={(qrisData) => setQrisCheckoutData(qrisData)}
      />

      {qrisCheckoutData && (
        <QrisCheckoutModal
          data={qrisCheckoutData}
          provider={qrisCheckoutData.provider || qrisProvider || 'doku'}
          title={qrisCheckoutData.category ? `QRIS ${qrisCheckoutData.category.toUpperCase()}` : 'PEMBAYARAN EVENT QRIS'}
          onConfirm={handleConfirmQrisCheckout}
          onCancel={handleCancelQrisCheckout}
          onClose={handleCancelQrisCheckout}
        />
      )}

      {rejectingIncome && (
        <Modal
          open
          onClose={() => {
            setRejectingIncome(null);
            setRejectReasonInput('');
          }}
          title="Tolak Bukti Pembayaran Event"
          size="sm"
        >
          <form onSubmit={handleRejectIncomeSubmit} className="space-y-4">
            <p className="text-xs text-forest-600 leading-relaxed">
              Tolak pembayaran sebesar <strong>{formatRupiah(rejectingIncome.amount)}</strong> dari{' '}
              <strong>{rejectingIncome.source_name}</strong>. Warga dapat melihat alasan ini dan mengirim ulang bukti transfer.
            </p>
            <div>
              <label className="block text-xs font-semibold text-forest-700 mb-1">
                Alasan Penolakan *
              </label>
              <textarea
                rows={3}
                className="pv-input w-full text-sm"
                placeholder="Contoh: Bukti transfer buram atau nominal tidak sesuai mutasi."
                value={rejectReasonInput}
                onChange={(e) => setRejectReasonInput(e.target.value)}
                required
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={Boolean(verifyingId)}
                className="flex-1 rounded-lg bg-red-600 hover:bg-red-700 text-white py-2 text-xs font-semibold disabled:opacity-50"
              >
                {verifyingId ? 'Memproses...' : 'Konfirmasi Tolak'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRejectingIncome(null);
                  setRejectReasonInput('');
                }}
                className="pv-btn-ghost py-2 px-4 text-xs"
              >
                Batal
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
