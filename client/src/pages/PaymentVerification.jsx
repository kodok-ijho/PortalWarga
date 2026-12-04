import { useState, useMemo, useEffect, useRef } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import {
  fetchPayments,
  fetchBillMatrix,
  fetchUnits,
  fetchResidents,
  fetchSettings,
  fetchMyEventAccess,
  fetchEvents,
  fetchNonIplIncomes,
  approveManualPayment,
  rejectManualPayment,
  approveNonIplIncome,
  rejectNonIplIncome,
  updatePayment,
  IS_DEMO,
} from '../services/dataService';
import {
  formatRupiah,
  formatDate,
  formatPeriod,
  isBendaharaOrAbove,
  canModifyData,
  normalizePaymentStatus,
  isPendingVerificationStatus,
  getQrisProviderLabel,
} from '../services/dataHelpers';
import { parseIncomeVerificationStatus, stripStatusTags } from '../services/eventFinanceHelpers';
import {
  getUnitById,
  getProfileById,
  mockIPLBills,
  getPendingPayments,
  verifyPayment,
  rejectPayment,
  mockPayments,
  mockSettings,
  downloadDigitalReceipt,
  sendEmailReceipt,
} from '../services/mockData';
import { AiOutlineCheck, AiOutlineClose, AiOutlineEye, AiOutlineClockCircle, AiOutlineEdit, AiOutlineReload } from 'react-icons/ai';
import { useToast } from '../hooks/useToast';

const TABS = [
  { key: 'pending', label: 'Menunggu' },
  { key: 'verified', label: 'Terverifikasi' },
  { key: 'rejected', label: 'Ditolak' },
];

function isImageReceipt(payment) {
  const mimeType = String(payment?.proof_file_mime_type || payment?.receipt_file_mime_type || '').toLowerCase();
  const fileName = String(payment?.proof_file_name || payment?.receipt_file_name || payment?.receipt_file || '').toLowerCase();
  const url = String(payment?.proof_file_url || payment?.receipt_file_url || '').toLowerCase();
  return (
    mimeType.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif)(\?.*)?$/.test(fileName) ||
    url.startsWith('blob:') ||
    url.startsWith('data:image/') ||
    /drive\.google\.com\/|images\.unsplash\.com/i.test(url)
  );
}

function getReceiptPreviewUrl(payment) {
  const sourceUrl = payment?.proof_file_url || payment?.receipt_file_url;
  if (!sourceUrl) return null;

  const driveMatch = String(sourceUrl).match(/drive\.google\.com\/file\/d\/([^/]+)/i);
  if (driveMatch?.[1] && driveMatch[1] !== 'undefined') {
    return `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveMatch[1])}&sz=w1200`;
  }

  return sourceUrl;
}

function currentBillingYear() {
  const now = new Date();
  return now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
}

function pendingPaymentsFromMatrix(matrixRows) {
  if (!Array.isArray(matrixRows)) return [];

  return matrixRows.flatMap((row) =>
    (Array.isArray(row?.cells) ? row.cells : []).flatMap((cell) => {
      const bill = cell?.bill;
      if (!bill) return [];

      const source = cell.payment || {};
      const paymentStatus = normalizePaymentStatus(source.status, {
        method: source.method || source.payment_method,
        hasProof: Boolean(source.proof_file_url || source.proof_file_name || source.receipt_file),
      });
      const cellStatus = cell.status || bill.status;
      // If cell or payment is explicitly completed/verified/paid, never treat as pending verification
      if (
        cellStatus === 'paid' ||
        cellStatus === 'completed' ||
        cellStatus === 'verified' ||
        paymentStatus === 'verified' ||
        source.status === 'completed'
      ) {
        return [];
      }
      if (!isPendingVerificationStatus(cellStatus) && !isPendingVerificationStatus(paymentStatus)) {
        return [];
      }

      const paymentId = source.id || source.payment_id || cell.payment_id || bill.payment_id;
      if (!paymentId) return [];

      return [{
        ...source,
        id: paymentId,
        ipl_bill_id: source.ipl_bill_id || bill.id,
        unit_id: source.unit_id || bill.unit_id || row?.unit?.id,
        resident_id: source.resident_id || row?.resident?.id || '',
        amount: source.amount ?? bill.amount,
        period: source.period || bill.period,
        status: 'pending_verification',
        _bill: source._bill || bill,
        _profile: source._profile || row?.resident,
        _unit: source._unit || row?.unit,
      }];
    })
  );
}

function mergePaymentSources(payments, matrixRows) {
  const merged = Array.isArray(payments) ? [...payments] : [];
  const indexByKey = new Map();

  merged.forEach((payment, index) => {
    const key = payment?.id
      ? `payment:${payment.id}`
      : payment?.ipl_bill_id
        ? `bill:${payment.ipl_bill_id}`
        : null;
    if (key) indexByKey.set(String(key), index);
  });

  pendingPaymentsFromMatrix(matrixRows).forEach((matrixPayment) => {
    const paymentKey = `payment:${matrixPayment.id}`;
    const billKey = `bill:${matrixPayment.ipl_bill_id}`;
    const existingIndex = indexByKey.get(paymentKey) ?? indexByKey.get(billKey);
    if (existingIndex === undefined) {
      const normStatus = normalizePaymentStatus(matrixPayment?.status);
      if (normStatus === 'verified' || normStatus === 'rejected' || matrixPayment?.status === 'completed') {
        return;
      }
      indexByKey.set(paymentKey, merged.length);
      indexByKey.set(billKey, merged.length);
      merged.push(matrixPayment);
      return;
    }

    const currentExisting = merged[existingIndex];
    const existingNorm = normalizePaymentStatus(currentExisting?.status);
    // If the database record is already completed, verified, or rejected, NEVER revert it to pending_verification!
    if (existingNorm === 'verified' || existingNorm === 'rejected' || currentExisting?.status === 'completed') {
      return;
    }

    merged[existingIndex] = {
      ...matrixPayment,
      ...currentExisting,
      status: currentExisting?.status || 'pending_verification',
      _bill: currentExisting._bill || matrixPayment._bill,
      _profile: currentExisting._profile || matrixPayment._profile,
    };
  });

  return merged;
}

export default function PaymentVerification() {
  const { role, profile, session, isReadOnly } = useAuth();
  const toast = useToast();
  const canWrite = canModifyData(role) && !isReadOnly;
  const [reloadSignal, setReloadSignal] = useState(0);

  const handleManualRefresh = () => {
    matrixCacheRef.current = null;
    setReloadSignal((sig) => sig + 1);
  };
  const isGlobalVerifier = isBendaharaOrAbove(role);
  const [activeTab, setActiveTab] = useState('pending');
  const [typeFilter, setTypeFilter] = useState('all'); // all | ipl | event
  const [selectedPayment, setSelectedPayment] = useState(null);
  const [modalMode, setModalMode] = useState(null); // 'detail' | 'reject' | 'edit'
  const [rejectReason, setRejectReason] = useState('');
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    method: 'bank_transfer',
    paid_at: '',
    note: '',
    file: null,
  });
  const [activeActionId, setActiveActionId] = useState(null);
  const [receiptPreviewError, setReceiptPreviewError] = useState(false);

  const [payments, setPayments] = useState([]);
  const [eventIncomes, setEventIncomes] = useState([]);
  const [eventsList, setEventsList] = useState([]);
  const [eventAccess, setEventAccess] = useState(null);
  const [units, setUnits] = useState([]);
  const [residents, setResidents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [qrisEnabled, setQrisEnabled] = useState(true);
  const [qrisProvider, setQrisProvider] = useState('midtrans');

  // Cache matrix annual data to avoid re-fetching heavy matrix on subsequent updates
  const matrixCacheRef = useRef(null);

  const treasurerEventIds = useMemo(() => {
    return new Set(
      (eventAccess?.events || [])
        .filter((item) => item && (item.assignment_role === 'event_treasurer' || item.can_manage_finance))
        .map((item) => item.event_id)
    );
  }, [eventAccess?.events]);

  const hasVerificationAccess = isGlobalVerifier || treasurerEventIds.size > 0;

  const sortedUnits = useMemo(() => {
    return [...units].sort((a, b) => {
      const blockCompare = String(a.block || '').localeCompare(String(b.block || ''));
      if (blockCompare !== 0) return blockCompare;
      return String(a.unit_number || '').localeCompare(String(b.unit_number || ''), undefined, { numeric: true });
    });
  }, [units]);

  useEffect(() => {
    let active = true;
    const loadData = async () => {
      try {
        setIsLoading(true);
        const accessRes = await fetchMyEventAccess(session?.access_token, {
          role,
          profileId: profile?.id,
        }).catch(() => ({ events: [] }));

        const localTreasurerIds = new Set(
          (accessRes?.events || [])
            .filter((item) => item && (item.assignment_role === 'event_treasurer' || item.can_manage_finance))
            .map((item) => item.event_id)
        );
        const canAccessEventQueue = isGlobalVerifier || localTreasurerIds.size > 0;

        if (!canAccessEventQueue) {
          if (active) {
            setEventAccess(accessRes);
            setPayments([]);
            setEventIncomes([]);
          }
          return;
        }

        if (IS_DEMO) {
          if (isGlobalVerifier) {
            getPendingPayments(); // Keep mockData module loaded
          }
          const [evList, incList] = await Promise.all([
            fetchEvents(null, { role, profileId: profile?.id }).catch(() => []),
            fetchNonIplIncomes(null, isGlobalVerifier ? {} : { scope: 'event' }).catch(() => []),
          ]);
          if (active) {
            setEventAccess(accessRes);
            setPayments(isGlobalVerifier ? mockPayments : []);
            setEventsList(Array.isArray(evList) ? evList : []);
            setEventIncomes(
              (incList || []).filter((inc) => {
                if (isGlobalVerifier) return true;
                return inc.scope === 'event' && localTreasurerIds.has(inc.event_id);
              })
            );
            setUnits([]);
            setResidents([]);
            setQrisEnabled(mockSettings.qris_enabled ?? true);
            setQrisProvider(String(mockSettings.qris_provider || 'midtrans').toLowerCase());
          }
        } else {
          // Prod mode: fetch IPL only for Bendahara/Admin; fetch Event incomes for Bendahara/Admin/Event Treasurer
          const [payData, unitData, resData, matrixData, settingsData, evList, incList] = await Promise.all([
            isGlobalVerifier
              ? fetchPayments(session?.access_token).catch((err) => {
                  console.error('fetchPayments error:', err);
                  return [];
                })
              : Promise.resolve([]),
            isGlobalVerifier
              ? fetchUnits(session?.access_token).catch((err) => {
                  console.error('fetchUnits error:', err);
                  return [];
                })
              : Promise.resolve([]),
            isGlobalVerifier
              ? fetchResidents(session?.access_token).catch((err) => {
                  console.error('fetchResidents error:', err);
                  return [];
                })
              : Promise.resolve([]),
            isGlobalVerifier
              ? (matrixCacheRef.current
                  ? Promise.resolve(matrixCacheRef.current)
                  : fetchBillMatrix(session?.access_token, currentBillingYear())
                      .then((res) => {
                        matrixCacheRef.current = res;
                        return res;
                      })
                      .catch(() => []))
              : Promise.resolve([]),
            isGlobalVerifier ? fetchSettings(session?.access_token).catch(() => null) : Promise.resolve(null),
            fetchEvents(session?.access_token, { role, profileId: profile?.id }).catch(() => []),
            fetchNonIplIncomes(session?.access_token, isGlobalVerifier ? {} : { scope: 'event' }).catch(() => []),
          ]);
          if (active) {
            setEventAccess(accessRes);
            setPayments(isGlobalVerifier ? mergePaymentSources(payData, matrixData) : []);
            setEventsList(Array.isArray(evList) ? evList : []);
            setEventIncomes(
              (incList || []).filter((inc) => {
                if (isGlobalVerifier) return true;
                return inc.scope === 'event' && localTreasurerIds.has(inc.event_id);
              })
            );
            setUnits(unitData);
            setResidents(resData);
            if (settingsData) {
              setQrisEnabled(settingsData.qris_enabled ?? true);
              setQrisProvider(String(settingsData.qris_provider || 'midtrans').toLowerCase());
            }
          }
        }
      } catch (err) {
        toast.error('Gagal mengambil data verifikasi.');
      } finally {
        if (active) setIsLoading(false);
      }
    };
    loadData();
    return () => { active = false; };
  }, [reloadSignal, session?.access_token, role, profile?.id, isGlobalVerifier]);

  useEffect(() => {
    setReceiptPreviewError(false);
  }, [selectedPayment?.id]);

  const showQrisOption = qrisEnabled || paymentForm.method === 'qris';

  const getUnit = (unitId) => {
    return units.find(u => String(u.id) === String(unitId)) || getUnitById(unitId);
  };

  const getResident = (residentId) => {
    return residents.find(r => r.id === residentId) || getProfileById(residentId);
  };

  const eventNameById = useMemo(() => {
    const map = new Map();
    (eventsList || []).forEach((ev) => {
      if (ev?.id) map.set(ev.id, ev.title || ev.name || 'Event Kegiatan');
    });
    return map;
  }, [eventsList]);

  const normalizedIplItems = useMemo(
    () => (payments || []).map((p) => ({ ...p, _kind: 'ipl' })),
    [payments]
  );

  const normalizedEventItems = useMemo(() => {
    return (eventIncomes || [])
      .filter((inc) => !inc.deleted_at)
      .map((inc) => {
        const incStatus = parseIncomeVerificationStatus(inc);
        return {
          ...inc,
          _kind: 'event',
          status: incStatus,
          method: inc.payment_method,
          paid_at: inc.paid_at || inc.income_date,
          proof_file_url: inc.receipt_file_url,
          proof_file_name: inc.receipt_file_name,
          proof_file_mime_type: inc.receipt_file_mime_type,
          _eventTitle:
            inc.scope === 'event'
              ? eventNameById.get(inc.event_id) || 'Event Kegiatan'
              : 'Kas Umum Non-IPL',
          _cleanDesc: stripStatusTags(inc.description),
        };
      })
      .filter((inc) => ['pending_verification', 'verified', 'rejected'].includes(inc.status));
  }, [eventIncomes, eventNameById]);

  const effectiveTypeFilter = isGlobalVerifier ? typeFilter : 'event';

  const combinedItems = useMemo(() => {
    if (effectiveTypeFilter === 'ipl') return normalizedIplItems;
    if (effectiveTypeFilter === 'event') return normalizedEventItems;
    return [...normalizedIplItems, ...normalizedEventItems];
  }, [effectiveTypeFilter, normalizedIplItems, normalizedEventItems]);

  const pendingIplCount = useMemo(
    () => normalizedIplItems.filter((p) => isPendingVerificationStatus(p.status)).length,
    [normalizedIplItems]
  );
  const pendingEventCount = useMemo(
    () => normalizedEventItems.filter((p) => p.status === 'pending_verification').length,
    [normalizedEventItems]
  );

  const pendingPayments = useMemo(
    () => combinedItems.filter((p) => isPendingVerificationStatus(p.status)),
    [combinedItems]
  );

  const verifiedPayments = useMemo(
    () => combinedItems.filter((p) => p.status === 'verified'),
    [combinedItems]
  );

  const rejectedPayments = useMemo(
    () => combinedItems.filter((p) => p.status === 'rejected'),
    [combinedItems]
  );

  // Guard: Bendahara+ OR active Event Treasurer only (wait until loading completes)
  if (!isLoading && !hasVerificationAccess) {
    return <Navigate to="/" replace />;
  }

  const currentList =
    activeTab === 'pending'
      ? pendingPayments
      : activeTab === 'verified'
      ? verifiedPayments
      : rejectedPayments;

  // Optimistic UI update: instantly update payment status (<100ms) without full loading spinner
  const handleVerify = async (payment) => {
    const canVerifyThis =
      payment?._kind === 'event'
        ? (isGlobalVerifier && canWrite) || (treasurerEventIds.has(payment.event_id) && !isReadOnly)
        : canWrite;
    if (!canVerifyThis) {
      toast.error('Akun Anda tidak memiliki izin untuk memverifikasi pembayaran ini.');
      return;
    }
    if (!payment || activeActionId) return;

    const verifiedBy = profile?.full_name || 'Bendahara';
    const verifiedAt = new Date().toISOString();

    if (payment._kind === 'event') {
      const previousIncomes = eventIncomes;
      const previousSelected = selectedPayment;
      const previousMode = modalMode;

      setEventIncomes((prev) =>
        prev.map((inc) =>
          inc.id === payment.id
            ? { ...inc, status: 'verified', verified_by: verifiedBy, verified_at: verifiedAt }
            : inc
        )
      );
      if (modalMode === 'detail' && selectedPayment?.id === payment.id) {
        setSelectedPayment(null);
        setModalMode(null);
      }
      setActiveActionId(payment.id);
      try {
        await approveNonIplIncome(session?.access_token, {
          income_id: payment.id,
          verifiedBy,
        });
        toast.success('Pembayaran event berhasil diverifikasi.');
      } catch (err) {
        setEventIncomes(previousIncomes);
        setSelectedPayment(previousSelected);
        setModalMode(previousMode);
        toast.error(err.message || 'Gagal memverifikasi pembayaran event.');
      } finally {
        setActiveActionId(null);
      }
      return;
    }

    // Snapshot state for graceful rollback if API fails
    const previousPayments = payments;
    const previousSelectedPayment = selectedPayment;
    const previousModalMode = modalMode;

    // 1. Optimistic UI update (<100ms): immediately update local state
    setPayments((prev) =>
      prev.map((p) =>
        p.id === payment.id
          ? {
              ...p,
              status: 'verified',
              verified_by: verifiedBy,
              verified_at: verifiedAt,
            }
          : p
      )
    );

    if (modalMode === 'detail' && selectedPayment?.id === payment.id) {
      setSelectedPayment(null);
      setModalMode(null);
    }

    setActiveActionId(payment.id);
    try {
      if (IS_DEMO) {
        verifyPayment(payment.id, { verifiedBy });
      } else {
        await approveManualPayment(session?.access_token, { payment_id: payment.id });
      }
      matrixCacheRef.current = null;
      toast.success('Pembayaran berhasil diverifikasi.');
      // Over-fetching pruned: no setIsLoading(true) and no re-fetching 1-year matrix
    } catch (err) {
      const errorMsg = String(err?.message || '');
      const isAlreadyHandled =
        errorMsg.toLowerCase().includes('tidak menunggu verifikasi') ||
        errorMsg.toLowerCase().includes('already') ||
        errorMsg.toLowerCase().includes('invalid_status');

      if (isAlreadyHandled) {
        // Already processed on backend: keep it verified and clear matrix cache
        matrixCacheRef.current = null;
        setPayments((prev) =>
          prev.map((p) =>
            p.id === payment.id
              ? {
                  ...p,
                  status: 'verified',
                  verified_by: verifiedBy,
                  verified_at: verifiedAt,
                }
              : p
          )
        );
        toast.info('Status pembayaran sudah diproses di server (Lunas).');
      } else {
        // 2. Graceful rollback on actual unexpected failure
        setPayments(previousPayments);
        setSelectedPayment(previousSelectedPayment);
        setModalMode(previousModalMode);
        toast.error(err.message || 'Gagal memverifikasi pembayaran.');
      }
    } finally {
      matrixCacheRef.current = null;
      setActiveActionId(null);
    }
  };

  const openRejectModal = (payment) => {
    const canRejectThis =
      payment?._kind === 'event'
        ? (isGlobalVerifier && canWrite) || (treasurerEventIds.has(payment.event_id) && !isReadOnly)
        : canWrite;
    if (!canRejectThis) {
      toast.error('Akun Anda tidak dapat menolak pembayaran ini.');
      return;
    }
    setSelectedPayment(payment);
    setModalMode('reject');
    setRejectReason('');
  };

  // Optimistic reject with graceful rollback
  const handleReject = async () => {
    if (!selectedPayment || activeActionId) return;
    const canRejectThis =
      selectedPayment._kind === 'event'
        ? (isGlobalVerifier && canWrite) || (treasurerEventIds.has(selectedPayment.event_id) && !isReadOnly)
        : canWrite;
    if (!canRejectThis) return;
    if (!rejectReason.trim()) {
      toast.error('Silakan isi alasan penolakan.');
      return;
    }

    const paymentToReject = selectedPayment;
    const reason = rejectReason.trim();
    const rejectedBy = profile?.full_name || 'Bendahara';

    if (paymentToReject._kind === 'event') {
      const previousIncomes = eventIncomes;
      const previousSelected = selectedPayment;
      const previousMode = modalMode;

      setEventIncomes((prev) =>
        prev.map((inc) =>
          inc.id === paymentToReject.id
            ? { ...inc, status: 'rejected', rejection_reason: reason, verified_by: rejectedBy }
            : inc
        )
      );
      setSelectedPayment(null);
      setModalMode(null);
      setRejectReason('');
      setActiveActionId(paymentToReject.id);
      try {
        await rejectNonIplIncome(session?.access_token, {
          income_id: paymentToReject.id,
          reason,
          rejectedBy,
        });
        toast.warning('Pembayaran event ditolak.');
      } catch (err) {
        setEventIncomes(previousIncomes);
        setSelectedPayment(previousSelected);
        setModalMode(previousMode);
        toast.error(err.message || 'Gagal menolak pembayaran event.');
      } finally {
        setActiveActionId(null);
      }
      return;
    }

    const previousPayments = payments;
    const previousSelectedPayment = selectedPayment;
    const previousModalMode = modalMode;

    // 1. Optimistic UI update (<100ms)
    setPayments((prev) =>
      prev.map((p) =>
        p.id === paymentToReject.id
          ? {
              ...p,
              status: 'rejected',
              rejection_reason: reason,
              rejected_by: rejectedBy,
            }
          : p
      )
    );
    setSelectedPayment(null);
    setModalMode(null);
    setRejectReason('');

    setActiveActionId(paymentToReject.id);
    try {
      if (IS_DEMO) {
        rejectPayment(paymentToReject.id, {
          rejectedBy,
          reason,
        });
      } else {
        await rejectManualPayment(session?.access_token, { payment_id: paymentToReject.id, note: reason });
      }
      matrixCacheRef.current = null;
      toast.warning('Pembayaran ditolak.');
    } catch (err) {
      // 2. Graceful rollback
      setPayments(previousPayments);
      setSelectedPayment(previousSelectedPayment);
      setModalMode(previousModalMode);
      toast.error(err.message || 'Gagal menolak pembayaran.');
    } finally {
      setActiveActionId(null);
    }
  };

  const openDetail = (payment) => {
    setSelectedPayment(payment);
    setModalMode('detail');
  };

  const openEditModal = (payment) => {
    if (!canWrite) {
      toast.error('Akun read-only tidak dapat mengubah pembayaran.');
      return;
    }
    const currentUnitId = payment.unit_id || payment._unit?.id || payment._bill?.unit_id || payment.ipl_bills?.unit_id || '';
    setSelectedPayment(payment);
    setPaymentForm({
      unit_id: currentUnitId ? String(currentUnitId) : '',
      amount: payment.amount ?? '',
      method: payment.method || 'bank_transfer',
      paid_at: payment.paid_at ? String(payment.paid_at).slice(0, 10) : '',
      note: payment.metadata?.note || '',
      file: null,
    });
    setModalMode('edit');
  };

  const handleUpdatePayment = async (event) => {
    event.preventDefault();
    if (!canWrite || !selectedPayment || activeActionId) return;
    if (paymentForm.amount === '' || Number(paymentForm.amount) < 0) {
      toast.error('Nominal pembayaran tidak boleh bernilai negatif.');
      return;
    }
    if (!paymentForm.paid_at) {
      toast.error('Tanggal pembayaran wajib diisi.');
      return;
    }

    const updatedPaymentId = selectedPayment.id;
    setActiveActionId(updatedPaymentId);
    try {
      await updatePayment(session?.access_token, {
        payment_id: updatedPaymentId,
        ...paymentForm,
      });
      toast.success('Detail pembayaran berhasil diperbarui.');
      setPayments((prev) =>
        prev.map((p) =>
          p.id === updatedPaymentId
            ? {
                ...p,
                amount: Number(paymentForm.amount),
                method: paymentForm.method,
                paid_at: paymentForm.paid_at,
                metadata: { ...(p.metadata || {}), note: paymentForm.note },
              }
            : p
        )
      );
      setModalMode(null);
      setSelectedPayment(null);
    } catch (err) {
      toast.error(err.message || 'Gagal memperbarui pembayaran.');
    } finally {
      setActiveActionId(null);
    }
  };

  const closeModal = () => {
    setSelectedPayment(null);
    setModalMode(null);
  };

  function getBillPeriod(payment) {
    // Production: use joined _bill.period data from fetchPayments API response
    if (payment._bill?.period) return payment._bill.period;
    // Demo mode fallback: lookup from mockIPLBills
    if (IS_DEMO) {
      const bill = mockIPLBills.find((b) => b.id === payment.ipl_bill_id);
      return bill?.period || '';
    }
    return '';
  }

  const selectedReceiptPreviewUrl = getReceiptPreviewUrl(selectedPayment);
  const selectedUnit = selectedPayment
    ? selectedPayment._unit || getUnit(selectedPayment.unit_id || selectedPayment._bill?.unit_id)
    : null;

  const canVerifyItem = (payment) => {
    if (!payment || isReadOnly || role === 'admin_viewer') return false;
    if (payment._kind === 'event') {
      return isGlobalVerifier || treasurerEventIds.has(payment.event_id);
    }
    return isGlobalVerifier && canWrite;
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-lg font-bold text-forest-900 sm:text-xl">
            <AiOutlineCheck className="shrink-0 text-gold-600" /> Verifikasi Pembayaran
          </h1>
          <p className="mt-1 text-sm leading-5 text-forest-500">
            {isGlobalVerifier
              ? 'Verifikasi bukti transfer pembayaran IPL dan Event dari warga'
              : 'Verifikasi bukti transfer pembayaran Event yang Anda pegang'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {pendingPayments.length > 0 && (
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-orange-100 px-3 py-1.5 text-xs font-semibold text-orange-800 sm:text-sm">
              <AiOutlineClockCircle />
              {pendingPayments.length} Menunggu
            </span>
          )}
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-forest-200 bg-white px-3 py-1.5 text-xs font-medium text-forest-700 hover:bg-forest-50 transition-colors disabled:opacity-50"
            title="Muat Ulang Data"
          >
            <AiOutlineReload className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Type Filter (IPL vs Event) for Bendahara / Admin */}
      {isGlobalVerifier ? (
        <div className="flex flex-wrap items-center gap-2">
          {[
            { key: 'all', label: 'Semua', count: pendingIplCount + pendingEventCount },
            { key: 'ipl', label: 'Tagihan IPL', count: pendingIplCount },
            { key: 'event', label: 'Event / Non-IPL', count: pendingEventCount },
          ].map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setTypeFilter(opt.key)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold border transition-colors ${
                typeFilter === opt.key
                  ? 'bg-forest-800 text-gold-400 border-forest-800 shadow-xs'
                  : 'bg-white text-forest-700 border-forest-200 hover:bg-forest-50'
              }`}
            >
              <span>{opt.label}</span>
              {opt.count > 0 && (
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  typeFilter === opt.key ? 'bg-gold-500 text-forest-950' : 'bg-orange-100 text-orange-800'
                }`}>
                  {opt.count}
                </span>
              )}
            </button>
          ))}
        </div>
      ) : (
        <div className="rounded-lg bg-forest-50 border border-forest-200 px-3.5 py-2 text-xs text-forest-700">
          Menampilkan antrean verifikasi bukti transfer khusus untuk <strong>Event</strong> tempat Anda ditugaskan sebagai Bendahara Event.
        </div>
      )}

      {/* Tabs */}
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-forest-100 p-1">
        {TABS.map((tab) => {
          const TabIcon = tab.key === 'pending'
            ? AiOutlineClockCircle
            : tab.key === 'verified'
              ? AiOutlineCheck
              : AiOutlineClose;
          const count =
            tab.key === 'pending'
              ? pendingPayments.length
              : tab.key === 'verified'
              ? verifiedPayments.length
              : rejectedPayments.length;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`relative flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-2 text-[11px] transition-all sm:flex-row sm:gap-1.5 sm:py-2.5 sm:text-sm ${
                activeTab === tab.key
                  ? 'bg-forest-800 text-gold-400 font-semibold shadow-sm'
                  : 'text-forest-600 hover:text-forest-800'
              }`}
            >
              <TabIcon className="text-base sm:text-sm" aria-hidden="true" />
              <span className="truncate sm:hidden">{tab.key === 'verified' ? 'Selesai' : tab.label}</span>
              <span className="hidden truncate sm:inline">{tab.label}</span>
              {count > 0 && (
                <span className={`absolute right-1 top-1 min-w-4 rounded-full px-1 py-0.5 text-center text-[9px] font-bold sm:static sm:ml-1 sm:px-1.5 sm:text-[10px] ${
                  activeTab === tab.key ? 'bg-gold-500 text-forest-900' : 'bg-forest-200 text-forest-600'
                }`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Payment List */}
      {isLoading ? (
        <div className="flex flex-col items-center justify-center space-y-4 p-12 sm:p-20">
          <div className="h-10 w-10 border-4 border-forest-200 border-t-gold-500 rounded-full animate-spin" />
          <p className="text-sm text-forest-500">Memuat data verifikasi pembayaran...</p>
        </div>
      ) : currentList.length === 0 ? (
        <div className="pv-card p-8 text-center sm:p-12">
          <p className="text-sm text-forest-500">
            {activeTab === 'pending'
              ? 'Tidak ada pembayaran yang menunggu verifikasi.'
              : activeTab === 'verified'
              ? 'Belum ada pembayaran yang diverifikasi.'
              : 'Tidak ada pembayaran yang ditolak.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {currentList.map((payment) => {
            const isEvent = payment._kind === 'event';
            const unit = getUnit(payment.unit_id || payment._bill?.unit_id);
            const resident = payment._profile || getResident(payment.resident_id);
            const period = payment.period || payment._bill?.period || getBillPeriod(payment);
            const itemCanVerify = canVerifyItem(payment);
            const displayTitle = isEvent
              ? payment.source_name || resident?.full_name || 'Pembayar Event'
              : resident?.full_name || 'Tidak diketahui';
            const displaySub = isEvent
              ? `${payment._eventTitle}${payment.category ? ` · ${payment.category}` : ''}`
              : `${unit ? `Blok ${unit.block}/${unit.unit_number}` : '-'} · ${formatPeriod(period)}`;
            const StatusIcon = payment.status === 'pending_verification'
              ? AiOutlineClockCircle
              : payment.status === 'verified'
                ? AiOutlineCheck
                : AiOutlineClose;

            return (
              <div key={`${payment._kind || 'ipl'}-${payment.id}`} className="pv-card p-4">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className={`h-10 w-10 rounded-full flex items-center justify-center font-bold text-base flex-shrink-0 ${
                      payment.status === 'pending_verification'
                        ? 'bg-orange-100 text-orange-700'
                        : payment.status === 'verified'
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-red-100 text-red-700'
                    }`}>
                      <StatusIcon aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="break-words font-semibold text-forest-900">
                          {displayTitle}
                        </h3>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                          isEvent
                            ? 'bg-purple-50 text-purple-700 border-purple-200'
                            : 'bg-forest-50 text-forest-700 border-forest-200'
                        }`}>
                          {isEvent ? '🎪 Event' : '🏠 IPL'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs leading-5 text-forest-500">
                        {displaySub}
                      </p>
                      <p className="text-sm font-semibold text-forest-800">{formatRupiah(payment.amount)}</p>
                      <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-xs leading-5 text-forest-400 sm:flex sm:flex-wrap">
                        <span>
                          {payment.method === 'cash'
                            ? '💵 Tunai'
                            : payment.method === 'qris'
                            ? '📱 QRIS'
                            : '🏦 Transfer Bank'}
                        </span>
                        <span>📅 {formatDate(payment.paid_at)}</span>
                        {(payment.proof_file_url || payment.receipt_file) && (
                          <a
                            href={payment.proof_file_url || '#'}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              if (!payment.proof_file_url) {
                                e.preventDefault();
                                alert(`Mengunduh file: ${payment.receipt_file}`);
                              }
                            }}
                            className="col-span-2 flex min-w-0 items-center gap-1 text-gold-600 hover:underline"
                          >
                            <span className="truncate">📎 {payment.proof_file_name || payment.receipt_file || 'Bukti pembayaran'}</span>
                          </a>
                        )}
                      </div>
                      {(payment.metadata?.note || payment._cleanDesc) && (
                        <p className="mt-1 break-words text-xs leading-5 text-forest-400 italic">
                          "{payment.metadata?.note || payment._cleanDesc}"
                        </p>
                      )}
                      {payment.rejection_reason && (
                        <p className="text-xs text-red-500 mt-1">Alasan: {payment.rejection_reason}</p>
                      )}
                      {payment.status === 'verified' && payment.method === 'qris' && !payment.verified_by && (
                        <p className="text-xs text-purple-600 mt-1">⚡ Terverifikasi otomatis oleh sistem (QRIS)</p>
                      )}
                      {payment.verified_by && (
                        <p className="text-xs text-emerald-600 mt-1">Diverifikasi oleh: {payment.verified_by}</p>
                      )}
                    </div>
                  </div>

                  <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-shrink-0">
                    {payment.status === 'pending_verification' && (
                      <>
                        <button
                          onClick={() => handleVerify(payment)}
                          disabled={Boolean(activeActionId) || !itemCanVerify}
                          className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
                        >
                          {activeActionId === payment.id ? (
                            <>
                              <div className="h-3 w-3 border-2 border-white/60 border-t-white rounded-full animate-spin" />
                              <span>Memproses...</span>
                            </>
                          ) : (
                            <>
                              <AiOutlineCheck /> Verifikasi
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => openRejectModal(payment)}
                          disabled={Boolean(activeActionId) || !itemCanVerify}
                          className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-600 transition-colors hover:bg-red-100 disabled:opacity-60"
                        >
                          <AiOutlineClose /> Tolak
                        </button>
                      </>
                    )}
                    <button
                      disabled={Boolean(activeActionId)}
                      onClick={() => openDetail(payment)}
                      className="col-span-2 inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-forest-200 bg-forest-50 px-3 py-2 text-xs font-medium text-forest-600 transition-colors hover:bg-forest-100 disabled:opacity-60 sm:col-span-1"
                    >
                      <AiOutlineEye /> Detail
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Detail Modal */}
      {modalMode === 'detail' && selectedPayment && (
        <div className="pv-dialog-backdrop">
          <div className="pv-dialog-panel">
            <h2 className="text-lg font-bold text-forest-900 mb-4">
              {selectedPayment._kind === 'event' ? 'Detail Pembayaran Event' : 'Detail Pembayaran'}
            </h2>

            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                <span className="text-forest-500">
                  {selectedPayment._kind === 'event' ? 'Pembayar / Sumber' : 'Warga'}
                </span>
                <span className="min-w-0 break-words text-right font-medium text-forest-900">
                  {selectedPayment._kind === 'event'
                    ? selectedPayment.source_name || '-'
                    : (selectedPayment._profile || getResident(selectedPayment.resident_id))?.full_name || '-'}
                </span>
              </div>
              {selectedPayment._kind === 'event' ? (
                <>
                  <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                    <span className="text-forest-500">Event / Lingkup</span>
                    <span className="min-w-0 break-words text-right font-medium text-forest-900">
                      {selectedPayment._eventTitle}
                    </span>
                  </div>
                  <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                    <span className="text-forest-500">Kategori</span>
                    <span className="min-w-0 break-words text-right font-medium text-forest-900">
                      {selectedPayment.category || '-'}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                    <span className="text-forest-500">Nomor Unit</span>
                    <span className="min-w-0 break-words text-right font-medium text-forest-900">
                      {selectedUnit ? `Blok ${selectedUnit.block}/${selectedUnit.unit_number}` : '-'}
                    </span>
                  </div>
                  <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                    <span className="text-forest-500">Periode</span>
                    <span className="min-w-0 break-words text-right font-medium text-forest-900">
                      {formatPeriod(selectedPayment.period || selectedPayment._bill?.period || getBillPeriod(selectedPayment))}
                    </span>
                  </div>
                </>
              )}
              <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                <span className="text-forest-500">Jumlah</span>
                <span className="min-w-0 break-words text-right font-bold text-forest-900">{formatRupiah(selectedPayment.amount)}</span>
              </div>
              <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                <span className="text-forest-500">Metode</span>
                <span className="min-w-0 break-words text-right font-medium">
                  {selectedPayment.method === 'cash' ? '💵 Tunai' : selectedPayment.method === 'qris' ? '📱 QRIS' : '🏦 Transfer Bank'}
                </span>
              </div>
              <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                <span className="text-forest-500">Tanggal Bayar</span>
                <span className="min-w-0 break-words text-right font-medium">{formatDate(selectedPayment.paid_at)}</span>
              </div>
              <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3">
                <span className="text-forest-500">Status</span>
                <span className={`pv-badge min-w-0 justify-self-end text-right ${
                  selectedPayment.status === 'pending_verification'
                    ? 'bg-orange-50 text-orange-700 border-orange-200'
                    : selectedPayment.status === 'verified'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-red-50 text-red-700 border-red-200'
                }`}>
                  {selectedPayment.status === 'pending_verification'
                    ? '⏳ Menunggu Verifikasi'
                    : selectedPayment.status === 'verified'
                    ? '✅ Terverifikasi'
                    : '❌ Ditolak'}
                </span>
              </div>

              {/* Receipt preview link */}
              {selectedReceiptPreviewUrl && isImageReceipt(selectedPayment) && !receiptPreviewError && (
                <div className="mt-4 overflow-hidden rounded-lg border border-forest-200 bg-forest-50">
                  <p className="border-b border-forest-200 px-3 py-2 text-xs font-semibold text-forest-700">
                    Preview Bukti Transfer
                  </p>
                  <div className="flex min-h-40 items-center justify-center bg-forest-100 p-2 sm:min-h-52">
                    <img
                      src={selectedReceiptPreviewUrl}
                      alt={`Preview ${selectedPayment.proof_file_name || 'bukti transfer'}`}
                      className="max-h-64 w-full rounded-md object-contain sm:max-h-80"
                      onError={() => setReceiptPreviewError(true)}
                    />
                  </div>
                </div>
              )}
              {(selectedPayment.proof_file_url || selectedPayment.receipt_file) && (
                <div className="mt-4 p-3 rounded-lg bg-forest-50 border border-forest-200">
                  <p className="text-xs font-medium text-forest-700 mb-2">📎 Bukti Transfer</p>
                  <a
                    href={selectedPayment.proof_file_url || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      if (!selectedPayment.proof_file_url) {
                        e.preventDefault();
                        alert(`Mengunduh file: ${selectedPayment.receipt_file}`);
                      }
                    }}
                    className="block p-3 rounded-lg border border-forest-200 bg-white hover:bg-forest-50 transition-colors"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-lg">🖼️</span>
                        <span className="truncate text-xs font-medium text-forest-700">
                          {selectedPayment.proof_file_name || selectedPayment.receipt_file || 'Lihat Bukti Lampiran'}
                        </span>
                      </div>
                      <span className="text-xs font-semibold text-gold-600 sm:flex-shrink-0">Buka Lampiran</span>
                    </div>
                  </a>
                </div>
              )}

              {(selectedPayment.metadata?.note || selectedPayment._cleanDesc) && (
                <div className="mt-2 p-2 rounded bg-amber-50 border border-amber-100 text-xs text-amber-700">
                  💬 Catatan: {selectedPayment.metadata?.note || selectedPayment._cleanDesc}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 mt-6">
              {selectedPayment._kind !== 'event' && selectedPayment.status === 'verified' && IS_DEMO && (
                <div className="grid grid-cols-1 gap-2 border-b border-forest-100 pb-2 sm:grid-cols-2">
                  <button
                    onClick={() => {
                      const bill = mockIPLBills.find((b) => b.id === selectedPayment.bill_id) || { id: selectedPayment.bill_id, period: selectedPayment.period || '2026-01', amount: selectedPayment.amount };
                      const unit = getUnit(selectedPayment.unit_id || bill.unit_id);
                      downloadDigitalReceipt({ bill, unit });
                    }}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-forest-300 bg-white px-3 py-2 text-xs font-semibold text-forest-800 shadow-sm hover:bg-forest-50 transition-colors"
                  >
                    📥 Download Kuitansi
                  </button>
                  <button
                    onClick={async () => {
                      if (!canWrite) {
                        toast.error('Akun read-only tidak dapat mengirim kuitansi email.');
                        return;
                      }
                      const bill = mockIPLBills.find((b) => b.id === selectedPayment.bill_id) || { id: selectedPayment.bill_id, period: selectedPayment.period || '2026-01', amount: selectedPayment.amount };
                      const unit = getUnit(selectedPayment.unit_id || bill.unit_id);
                      toast.info('Mengirim kuitansi digital ke email...');
                      const res = await sendEmailReceipt({ bill, unit });
                      toast.success(res.message);
                    }}
                    disabled={!canWrite}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-gold-300 bg-gold-50 px-3 py-2 text-xs font-semibold text-gold-800 shadow-sm hover:bg-gold-100 transition-colors disabled:opacity-50"
                  >
                    📧 Kirim ke Email
                  </button>
                </div>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                {selectedPayment._kind !== 'event' && canWrite && (
                  <button
                    onClick={() => openEditModal(selectedPayment)}
                    disabled={Boolean(activeActionId)}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-gold-300 bg-gold-50 px-4 py-2.5 text-sm font-medium text-gold-800 hover:bg-gold-100 disabled:opacity-60"
                  >
                    <AiOutlineEdit /> Edit Pembayaran
                  </button>
                )}
                {selectedPayment.status === 'pending_verification' && (
                  <>
                    <button
                      onClick={() => handleVerify(selectedPayment)}
                      disabled={Boolean(activeActionId) || !canVerifyItem(selectedPayment)}
                      className="flex-1 pv-btn-primary py-2.5 rounded-lg text-sm"
                    >
                      {activeActionId === selectedPayment.id ? 'Memproses...' : '✅ Verifikasi'}
                    </button>
                    <button
                      onClick={() => { setModalMode('reject'); setRejectReason(''); }}
                      disabled={Boolean(activeActionId) || !canVerifyItem(selectedPayment)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-50 text-red-600 border border-red-200 py-2.5 text-sm font-medium hover:bg-red-100 transition-colors"
                    >
                      ❌ Tolak
                    </button>
                  </>
                )}
                <button onClick={closeModal} className="pv-btn-ghost min-h-11 flex-1 rounded-lg px-4 py-2.5 text-sm">
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Payment Modal */}
      {modalMode === 'edit' && selectedPayment && (
        <div className="pv-dialog-backdrop">
          <div className="pv-dialog-panel">
            <h2 className="text-lg font-bold text-forest-900 mb-1">Edit Detail Pembayaran</h2>
            <p className="mb-4 text-sm leading-5 text-forest-500">
              Perbarui transaksi warga. Upload bukti baru bersifat opsional.
            </p>
            <form onSubmit={handleUpdatePayment} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-forest-700 mb-1">
                  Unit Rumah Palm Village *
                </label>
                <select
                  value={paymentForm.unit_id}
                  onChange={(e) => setPaymentForm((prev) => ({ ...prev, unit_id: e.target.value }))}
                  className="w-full rounded-lg border border-forest-200 bg-white px-3 py-2.5 text-sm text-forest-900 outline-none focus:border-gold-500 font-medium"
                >
                  <option value="">-- Pilih Unit Rumah --</option>
                  {sortedUnits.map((u) => {
                    const resident = residents.find(r => String(r.unit_id) === String(u.id));
                    const residentName = resident?.full_name ? ` - ${resident.full_name}` : ' (Kosong / Belum terdata)';
                    return (
                      <option key={u.id} value={String(u.id)}>
                        Blok {u.block}/{u.unit_number}{residentName}
                      </option>
                    );
                  })}
                </select>
                <p className="mt-1 text-xs text-forest-500">
                  Gunakan pilihan ini jika pengurus keliru memilih unit rumah saat pencatatan IPL.
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-forest-700 mb-1">Nominal Pembayaran *</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={paymentForm.amount}
                  onChange={(e) => setPaymentForm((prev) => ({ ...prev, amount: e.target.value }))}
                  className="w-full rounded-lg border border-forest-200 bg-white px-3 py-2.5 text-sm text-forest-900 outline-none focus:border-gold-500 focus:ring-2 focus:ring-gold-500/20"
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-forest-700 mb-1">Metode Pembayaran *</label>
                  <select
                    value={paymentForm.method}
                    onChange={(e) => setPaymentForm((prev) => ({ ...prev, method: e.target.value }))}
                    className="w-full rounded-lg border border-forest-200 bg-white px-3 py-2.5 text-sm text-forest-900 outline-none focus:border-gold-500"
                  >
                    <option value="bank_transfer">Transfer Bank</option>
                    {showQrisOption && <option value="qris">QRIS</option>}
                    <option value="cash">Tunai</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-forest-700 mb-1">Tanggal Bayar *</label>
                  <input
                    type="date"
                    required
                    value={paymentForm.paid_at}
                    onChange={(e) => setPaymentForm((prev) => ({ ...prev, paid_at: e.target.value }))}
                    className="w-full rounded-lg border border-forest-200 bg-white px-3 py-2.5 text-sm text-forest-900 outline-none focus:border-gold-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-forest-700 mb-1">Catatan</label>
                <textarea
                  rows={3}
                  value={paymentForm.note}
                  onChange={(e) => setPaymentForm((prev) => ({ ...prev, note: e.target.value }))}
                  className="w-full rounded-lg border border-forest-200 bg-white px-3 py-2.5 text-sm text-forest-900 outline-none focus:border-gold-500"
                  placeholder="Catatan pembayaran..."
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-forest-700 mb-1">Upload Ulang Bukti Pembayaran</label>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  onChange={(e) => setPaymentForm((prev) => ({ ...prev, file: e.target.files?.[0] || null }))}
                  className="block w-full rounded-lg border border-forest-200 bg-white px-3 py-2 text-sm text-forest-700 file:mr-3 file:rounded file:border-0 file:bg-forest-100 file:px-2 file:py-1 file:text-xs file:font-medium"
                />
                {selectedPayment.proof_file_name && !paymentForm.file && (
                  <p className="mt-1 text-xs text-forest-400">Bukti saat ini: {selectedPayment.proof_file_name}</p>
                )}
              </div>
              <div className="mt-6 flex flex-col gap-2 sm:flex-row">
                <button
                  type="submit"
                  disabled={Boolean(activeActionId)}
                  className="pv-btn-primary flex-1 rounded-lg py-2.5 text-sm disabled:opacity-60"
                >
                  {activeActionId === selectedPayment.id ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
                <button
                  type="button"
                  onClick={() => setModalMode('detail')}
                  disabled={Boolean(activeActionId)}
                  className="pv-btn-ghost rounded-lg px-4 py-2.5 text-sm"
                >
                  Batal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {modalMode === 'reject' && selectedPayment && (
        <div className="pv-dialog-backdrop">
          <div className="pv-dialog-panel">
            <h2 className="text-lg font-bold text-red-700 mb-1">Tolak Pembayaran</h2>
            <p className="mb-4 break-words text-sm leading-5 text-forest-500">
              Tolak bukti transfer dari{' '}
              <strong>
                {selectedPayment._kind === 'event'
                  ? selectedPayment.source_name || 'Pembayar Event'
                  : (selectedPayment._profile || getResident(selectedPayment.resident_id))?.full_name}
              </strong>.
              Warga akan dapat mengirim ulang bukti baru atau membatalkan pembayaran.
            </p>

            <div>
              <label className="block text-sm font-medium text-forest-700 mb-1">Alasan Penolakan *</label>
              <textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                rows={3}
                className="w-full rounded-lg border border-forest-200 bg-white px-3 py-2.5 text-sm text-forest-900 placeholder:text-forest-400 focus:border-red-400 focus:ring-2 focus:ring-red-400/20 outline-none"
                placeholder="Contoh: Bukti transfer tidak jelas, nominal tidak sesuai..."
              />
            </div>

            <div className="mt-6 flex flex-col gap-2 sm:flex-row">
              <button
                onClick={handleReject}
                disabled={Boolean(activeActionId) || !canVerifyItem(selectedPayment)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 text-white py-2.5 text-sm font-medium hover:bg-red-700 transition-colors disabled:opacity-60"
              >
                {activeActionId === selectedPayment.id ? 'Memproses...' : '❌ Tolak Pembayaran'}
              </button>
              <button
                onClick={() => setModalMode('detail')}
                className="pv-btn-ghost w-full rounded-lg px-4 py-2.5 text-sm sm:w-auto"
              >
                Kembali
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
