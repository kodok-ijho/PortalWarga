import { useEffect, useMemo, useState } from 'react';
import {
  AiOutlinePaperClip,
  AiOutlineCheckCircle,
  AiOutlineClockCircle,
  AiOutlineCopy,
} from 'react-icons/ai';
import Modal from './Modal';
import { useToast } from '../hooks/useToast';
import {
  formatRupiah,
  getEventPaymentMethodAvailability,
  getQrisProviderLabel,
} from '../services/dataHelpers';
import {
  createNonIplIncome,
  createNonIplQrisPayment,
  QRIS_FEE_RATE,
} from '../services/dataService';
import { EVENT_BANK_TRANSFER_ACCOUNT } from '../services/eventFinanceHelpers';
import { compressImage } from '../utils/imageCompressor';

const ACCEPTED_TYPES = ['image/jpeg', 'image/jpg', 'image/png'];
const MAX_RAW_SIZE = 15 * 1024 * 1024;
const MAX_COMPRESSED_SIZE = 2 * 1024 * 1024;
const QUICK_CATEGORIES = ['Iuran Event', 'Patungan', 'Donasi', 'Konsumsi'];

export default function EventPaymentModal({
  open,
  onClose,
  event,
  houseSummary = null,
  residentOptions = [],
  accessibleUnitIds = new Set(),
  role,
  assignmentRole = null,
  isReadOnly = false,
  profile = null,
  token = '',
  qrisEnabled = true,
  qrisProvider = 'doku',
  initialData = null,
  onSuccess,
  onStartQris,
}) {
  const toast = useToast();

  const availability = useMemo(
    () =>
      getEventPaymentMethodAvailability(role, assignmentRole, {
        qrisEnabled,
        isReadOnly,
      }),
    [role, assignmentRole, qrisEnabled, isReadOnly]
  );

  const isGlobalStaff = role === 'admin' || role === 'bendahara';
  const canPickAnyHouse = isGlobalStaff || Boolean(assignmentRole);

  const myUnitOptions = useMemo(() => {
    if (!accessibleUnitIds || accessibleUnitIds.size === 0) return [];
    return residentOptions.filter((opt) => accessibleUnitIds.has(Number(opt.id)));
  }, [residentOptions, accessibleUnitIds]);

  const selectableUnits = canPickAnyHouse ? residentOptions : myUnitOptions;

  const defaultMethod = useMemo(() => {
    if (initialData?.payment_method) {
      if (initialData.payment_method === 'qris' && availability.canQris) return 'qris';
      if (initialData.payment_method === 'bank_transfer' && availability.canTransfer) return 'bank_transfer';
      if (initialData.payment_method === 'cash' && availability.canCash) return 'cash';
    }
    if (availability.canTransfer) return 'bank_transfer';
    if (availability.canQris) return 'qris';
    if (availability.canCash) return 'cash';
    return 'bank_transfer';
  }, [initialData?.payment_method, availability]);

  const [method, setMethod] = useState(defaultMethod);
  const [selectedUnitId, setSelectedUnitId] = useState('');
  const [customSource, setCustomSource] = useState('');
  const [incomeDate, setIncomeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [category, setCategory] = useState(
    event?.has_house_target ? 'Iuran Event' : 'Patungan'
  );
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [isCompressing, setIsCompressing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Sync defaults when modal opens
  useEffect(() => {
    if (!open) return;
    setMethod(defaultMethod);
    setIncomeDate(new Date().toISOString().slice(0, 10));
    setCategory(
      initialData?.category || (event?.has_house_target ? 'Iuran Event' : 'Patungan')
    );
    setDescription(initialData?.description || '');
    setReceiptFile(null);
    setReceiptPreviewUrl('');
    setUploadError('');

    let initialUnit = '';
    if (initialData?.unit_id != null && initialData.unit_id !== '') {
      initialUnit = String(initialData.unit_id);
    } else if (myUnitOptions.length > 0) {
      initialUnit = String(myUnitOptions[0].id);
    } else if (canPickAnyHouse && residentOptions.length > 0) {
      initialUnit = String(residentOptions[0].id);
    }
    setSelectedUnitId(initialUnit);
    setCustomSource('');

    if (initialData?.amount != null && Number(initialData.amount) > 0) {
      setAmount(String(initialData.amount));
    } else if (initialUnit && houseSummary?.has_house_target) {
      const row = (houseSummary.rows || []).find((r) => String(r.unit_id) === initialUnit);
      const suggested = row && row.remaining_amount > 0 ? row.remaining_amount : Number(event?.house_target_amount || 0);
      setAmount(suggested > 0 ? String(suggested) : '');
    } else if (event?.has_house_target && Number(event?.house_target_amount || 0) > 0) {
      setAmount(String(event.house_target_amount));
    } else {
      setAmount('');
    }
  }, [open, defaultMethod, initialData, event, myUnitOptions, canPickAnyHouse, residentOptions, houseSummary]);

  // Revoke object URL on unmount/change
  useEffect(() => {
    return () => {
      if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
    };
  }, [receiptPreviewUrl]);

  const selectedHouseOption = useMemo(
    () => selectableUnits.find((u) => String(u.id) === String(selectedUnitId)) || null,
    [selectableUnits, selectedUnitId]
  );

  const selectedHouseRow = useMemo(() => {
    if (!selectedUnitId || selectedUnitId === '__OTHER__') return null;
    return (houseSummary?.rows || []).find((r) => String(r.unit_id) === String(selectedUnitId)) || null;
  }, [houseSummary?.rows, selectedUnitId]);

  const numericAmount = Number(amount || 0);
  const qrisFee = numericAmount > 0 ? Math.ceil(numericAmount * QRIS_FEE_RATE) : 0;
  const qrisTotal = numericAmount + qrisFee;

  const isProofRequired =
    ['bank_transfer', 'cash'].includes(method) && !availability.isAutoVerifiedManual;

  const handleCopyAccountNumber = async () => {
    try {
      await navigator.clipboard?.writeText(EVENT_BANK_TRANSFER_ACCOUNT.accountNumber);
      toast.success('Nomor rekening event berhasil disalin.');
    } catch {
      toast.info(`No. Rekening: ${EVENT_BANK_TRANSFER_ACCOUNT.accountNumber}`);
    }
  };

  const handleFileChange = async (e) => {
    setUploadError('');
    const file = e.target.files?.[0];
    if (!file) {
      setReceiptFile(null);
      setReceiptPreviewUrl('');
      return;
    }
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setUploadError('Format tidak didukung. Gunakan file gambar JPG atau PNG.');
      setReceiptFile(null);
      setReceiptPreviewUrl('');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_RAW_SIZE) {
      setUploadError('Ukuran foto melebihi batas maksimal 15 MB.');
      setReceiptFile(null);
      setReceiptPreviewUrl('');
      e.target.value = '';
      return;
    }

    setIsCompressing(true);
    try {
      const compressed = await compressImage(file);
      const finalFile = compressed?.file || file;
      if (finalFile.size > MAX_COMPRESSED_SIZE) {
        setUploadError('Ukuran file setelah kompresi masih melebihi 2 MB.');
        setReceiptFile(null);
        setReceiptPreviewUrl('');
        e.target.value = '';
        return;
      }
      setReceiptFile(finalFile);
      setReceiptPreviewUrl(URL.createObjectURL(finalFile));
    } catch {
      if (file.size > MAX_COMPRESSED_SIZE) {
        setUploadError('Ukuran file melebihi batas 2 MB.');
        setReceiptFile(null);
        setReceiptPreviewUrl('');
        e.target.value = '';
        return;
      }
      setReceiptFile(file);
      setReceiptPreviewUrl(URL.createObjectURL(file));
    } finally {
      setIsCompressing(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting || isCompressing) return;

    if (!canPickAnyHouse && myUnitOptions.length === 0) {
      toast.error('Akun Anda belum terhubung ke unit rumah. Hubungi pengurus terlebih dahulu.');
      return;
    }

    const isOtherSource = canPickAnyHouse && selectedUnitId === '__OTHER__';
    const resolvedUnitId = isOtherSource ? null : Number(selectedUnitId || 0) || null;
    if (!isOtherSource && !resolvedUnitId) {
      toast.error('Pilih nomor rumah terlebih dahulu.');
      return;
    }

    const resolvedSourceName = isOtherSource
      ? customSource.trim()
      : selectedHouseOption?.value ||
        `${profile?.full_name || 'Warga'}${selectedHouseOption?.houseLabel ? ` - ${selectedHouseOption.houseLabel}` : ''}`;

    if (!resolvedSourceName) {
      toast.error('Nama pembayar / sumber wajib diisi.');
      return;
    }
    if (!category.trim()) {
      toast.error('Kategori pembayaran wajib diisi.');
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      toast.error('Nominal pembayaran harus lebih dari Rp 0.');
      return;
    }
    if (isProofRequired && !receiptFile) {
      setUploadError(
        method === 'cash'
          ? 'Bukti penyerahan uang tunai (foto JPG/PNG) wajib diunggah.'
          : 'Bukti transfer (foto JPG/PNG) wajib diunggah.'
      );
      return;
    }

    const finalDesc =
      description.trim() ||
      `${category.trim()} ${event?.title || 'Event'}${selectedHouseOption?.houseLabel ? ` (${selectedHouseOption.houseLabel})` : ''}`;

    setIsSubmitting(true);
    try {
      if (method === 'qris') {
        const qrisData = await createNonIplQrisPayment(token, {
          scope: 'event',
          event_id: event.id,
          unit_id: resolvedUnitId,
          income_date: incomeDate,
          source_name: resolvedSourceName,
          amount: numericAmount,
          base_amount: numericAmount,
          qris_fee_amount: qrisFee,
          category: category.trim(),
          description: finalDesc,
          provider: qrisProvider || 'doku',
          recorded_by: profile?.id || null,
        });

        onClose?.();
        onStartQris?.({
          ...qrisData,
          category: category.trim(),
          description: finalDesc,
          event_id: event.id,
          unit_id: resolvedUnitId,
          source_name: resolvedSourceName,
        });
        toast.success(`QRIS ${getQrisProviderLabel(qrisData.provider)} siap dipindai.`);
        return;
      }

      const created = await createNonIplIncome(token, {
        income_date: incomeDate,
        scope: 'event',
        event_id: event.id,
        unit_id: resolvedUnitId,
        category: category.trim(),
        source_name: resolvedSourceName,
        amount: numericAmount,
        payment_method: method,
        description: finalDesc,
        file: receiptFile,
        role,
        assignment_role: assignmentRole,
        recorded_by: profile?.id || null,
      });

      const createdStatus = String(created?.status || '').toLowerCase();
      if (createdStatus === 'verified' || availability.isAutoVerifiedManual) {
        toast.success('Pembayaran event berhasil dicatat dan langsung terverifikasi.');
      } else {
        toast.success(
          method === 'cash'
            ? 'Laporan pembayaran tunai berhasil dikirim! Menunggu verifikasi Bendahara Event, Bendahara Perumahan, atau Admin.'
            : 'Bukti transfer berhasil dikirim! Menunggu verifikasi Bendahara Event, Bendahara Perumahan, atau Admin.'
        );
      }
      onClose?.();
      await onSuccess?.();
    } catch (err) {
      toast.error(err?.message || 'Gagal memproses pembayaran event.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!open || !event) return null;

  const availableMethodButtons = [
    availability.canQris && { key: 'qris', label: '📱 QRIS (+0,75%)' },
    availability.canTransfer && { key: 'bank_transfer', label: '🏦 Transfer Bank' },
    availability.canCash && { key: 'cash', label: '💵 Tunai / Cash' },
  ].filter(Boolean);

  return (
    <Modal open={open} onClose={onClose} title={`Bayar / Lapor Pembayaran Event`} size="md">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Ringkasan Event */}
        <div className="rounded-xl bg-forest-50 border border-forest-100 p-3.5 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-gold-700">
                {event.event_code || 'EVENT'}
              </p>
              <h4 className="text-sm font-bold text-forest-900">{event.title}</h4>
            </div>
            {houseSummary?.has_house_target && (
              <span className="shrink-0 rounded-full bg-gold-100 text-gold-900 px-2.5 py-0.5 text-[11px] font-semibold">
                Target: {formatRupiah(selectedHouseRow?.target_amount ?? houseSummary.default_target_amount ?? 0)}
              </span>
            )}
          </div>

          {selectedHouseRow && houseSummary?.has_house_target && (
            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-forest-200/70 text-xs">
              <div>
                <span className="text-[10px] text-forest-500 block">Terverifikasi</span>
                <span className="font-mono font-semibold text-emerald-700">
                  {formatRupiah(selectedHouseRow.paid_amount)}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-forest-500 block">Pending</span>
                <span className="font-mono font-semibold text-amber-700">
                  {formatRupiah(selectedHouseRow.pending_amount || 0)}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-forest-500 block">Sisa Kurang</span>
                <span className={`font-mono font-bold ${selectedHouseRow.remaining_amount > 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                  {formatRupiah(selectedHouseRow.remaining_amount || 0)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Pilihan Rumah */}
        <div>
          <label className="block text-xs font-semibold text-forest-700 mb-1">
            Rumah / Pembayar *
          </label>
          {!canPickAnyHouse && myUnitOptions.length === 0 ? (
            <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-700">
              Akun Anda belum terhubung ke unit rumah. Silakan hubungi pengurus untuk menautkan unit Anda.
            </div>
          ) : !canPickAnyHouse && myUnitOptions.length === 1 ? (
            <div className="rounded-lg bg-forest-50 border border-forest-200 px-3 py-2 text-sm font-semibold text-forest-900 flex items-center justify-between">
              <span>🏠 {myUnitOptions[0].houseLabel}</span>
              <span className="text-xs font-normal text-forest-600">{myUnitOptions[0].name || profile?.full_name}</span>
            </div>
          ) : (
            <select
              className="pv-input w-full text-sm"
              value={selectedUnitId}
              onChange={(e) => setSelectedUnitId(e.target.value)}
              required
            >
              <option value="">-- Pilih Rumah --</option>
              {selectableUnits.map((opt) => (
                <option key={opt.id} value={String(opt.id)}>
                  {opt.label}
                </option>
              ))}
              {canPickAnyHouse && (
                <option value="__OTHER__">➕ Lainnya (Input Sumber Manual)</option>
              )}
            </select>
          )}

          {canPickAnyHouse && selectedUnitId === '__OTHER__' && (
            <input
              type="text"
              className="pv-input w-full mt-2 text-sm"
              placeholder="Nama pembayar / sponsor (contoh: Donatur Luar)"
              value={customSource}
              onChange={(e) => setCustomSource(e.target.value)}
              required
            />
          )}
        </div>

        {/* Metode Pembayaran */}
        <div>
          <label className="block text-xs font-semibold text-forest-700 mb-1.5">
            Metode Pembayaran *
          </label>
          <div className={`grid gap-2 ${availableMethodButtons.length >= 3 ? 'grid-cols-3' : availableMethodButtons.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {availableMethodButtons.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setMethod(opt.key);
                  setUploadError('');
                }}
                className={`py-2.5 px-2 rounded-lg text-xs font-semibold border transition-colors ${
                  method === opt.key
                    ? 'bg-forest-800 text-gold-400 border-forest-800 shadow-xs'
                    : 'bg-white text-forest-700 border-forest-200 hover:bg-forest-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Nominal & Tanggal */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-forest-700">
                Nominal Masuk Event (Rp) *
              </label>
              {selectedHouseRow?.remaining_amount > 0 && (
                <button
                  type="button"
                  onClick={() => setAmount(String(selectedHouseRow.remaining_amount))}
                  className="text-[11px] font-semibold text-gold-700 hover:text-gold-800 underline"
                >
                  Isi Sisa ({formatRupiah(selectedHouseRow.remaining_amount)})
                </button>
              )}
            </div>
            <input
              type="number"
              min="1"
              step="1"
              className="pv-input w-full font-mono"
              placeholder="Contoh: 150000"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-forest-700 mb-1">
              Tanggal Bayar *
            </label>
            <input
              type="date"
              className="pv-input w-full"
              value={incomeDate}
              onChange={(e) => setIncomeDate(e.target.value)}
              required
            />
          </div>
        </div>

        {/* Kategori */}
        <div>
          <label className="block text-xs font-semibold text-forest-700 mb-1">
            Kategori *
          </label>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {QUICK_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                  category === cat
                    ? 'bg-forest-700 text-white border-forest-700'
                    : 'bg-white text-forest-600 border-forest-200 hover:bg-forest-50'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="pv-input w-full text-sm"
            placeholder="Contoh: Iuran Event, Patungan, Donasi"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            required
          />
        </div>

        {/* Rekening Tujuan Transfer Event */}
        {method === 'bank_transfer' && (
          <div className="rounded-xl border border-blue-200 bg-blue-50/80 p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-blue-950">🏦 Rekening Patungan / Event</span>
              <span className="text-[11px] font-semibold bg-white px-2 py-0.5 rounded border border-blue-200 text-blue-800">
                {EVENT_BANK_TRANSFER_ACCOUNT.bankName}
              </span>
            </div>
            <div className="rounded-lg bg-white border border-blue-200 p-2.5 flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-[11px] text-forest-500">Nomor Rekening</p>
                <p className="text-sm font-mono font-bold text-forest-900 tracking-wide">
                  {EVENT_BANK_TRANSFER_ACCOUNT.accountNumber}
                </p>
                <p className="text-xs font-medium text-forest-700">
                  a/n {EVENT_BANK_TRANSFER_ACCOUNT.accountHolder}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopyAccountNumber}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1.5 text-[11px] font-semibold shrink-0 transition-colors"
              >
                <AiOutlineCopy size={14} />
                <span>Salin</span>
              </button>
            </div>
            <p className="text-[11px] text-blue-900 leading-relaxed">
              Rekening ini khusus untuk pembayaran event / patungan (berbeda dengan rekening IPL).
            </p>
          </div>
        )}

        {/* Detail QRIS + Biaya 0.75% */}
        {method === 'qris' && (
          <div className="rounded-xl border border-amber-300 bg-amber-50/90 p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between font-bold text-amber-950">
              <span>⚡ Verifikasi Otomatis oleh Sistem (QRIS)</span>
              <span className="text-[11px] font-semibold bg-white px-2 py-0.5 rounded border border-amber-200">
                {getQrisProviderLabel(qrisProvider)}
              </span>
            </div>
            {numericAmount > 0 && (
              <div className="rounded-lg bg-white border border-amber-200 p-2.5 space-y-1">
                <div className="flex justify-between text-forest-700">
                  <span>Nominal Masuk Kas Event:</span>
                  <span className="font-mono font-medium">{formatRupiah(numericAmount)}</span>
                </div>
                <div className="flex justify-between text-amber-800">
                  <span>Biaya Layanan QRIS (0,75%):</span>
                  <span className="font-mono font-semibold">+ {formatRupiah(qrisFee)}</span>
                </div>
                <div className="flex justify-between pt-1 border-t border-amber-100 font-bold text-forest-900">
                  <span>Total Bayar QRIS:</span>
                  <span className="font-mono text-emerald-800">{formatRupiah(qrisTotal)}</span>
                </div>
              </div>
            )}
            <p className="text-[11px] text-amber-900 leading-relaxed">
              Pembayaran via QRIS dikenakan biaya administrasi <strong>0,75%</strong> yang ditanggung pembayar. Setelah QRIS berhasil dibayar di aplikasi bank/e-wallet, status transaksi akan <strong>terverifikasi otomatis oleh sistem</strong>.
            </p>
          </div>
        )}

        {/* Upload Bukti Pembayaran (untuk Transfer Bank & Tunai) */}
        {method !== 'qris' && (
          <div className="space-y-2">
            <div
              className={`rounded-lg border p-3 text-xs flex items-start gap-2 ${
                availability.isAutoVerifiedManual
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-blue-50 border-blue-200 text-blue-800'
              }`}
            >
              {availability.isAutoVerifiedManual ? (
                <>
                  <AiOutlineCheckCircle className="text-base shrink-0 mt-0.5" />
                  <p>
                    <strong>Otomatis Terverifikasi:</strong> Karena Anda adalah Bendahara Event / Bendahara Perumahan / Admin, pembayaran ini akan langsung berstatus <strong>Terverifikasi</strong>.
                  </p>
                </>
              ) : (
                <>
                  <AiOutlineClockCircle className="text-base shrink-0 mt-0.5" />
                  <p>
                    {method === 'cash' ? (
                      <>
                        <strong>Perlu Verifikasi (Tunai):</strong> Unggah foto bukti penyerahan uang tunai / tanda terima ke pengurus atau panitia. Laporan akan diperiksa oleh <strong>Bendahara Event</strong>, <strong>Bendahara Perumahan</strong>, atau <strong>Admin</strong> sebelum masuk ke rekap lunas.
                      </>
                    ) : (
                      <>
                        <strong>Perlu Verifikasi (Transfer Bank):</strong> Setelah transfer ke {EVENT_BANK_TRANSFER_ACCOUNT.shortBankName} {EVENT_BANK_TRANSFER_ACCOUNT.accountNumber} a/n {EVENT_BANK_TRANSFER_ACCOUNT.accountHolder}, unggah bukti transfer untuk diperiksa oleh <strong>Bendahara Event</strong>, <strong>Bendahara Perumahan</strong>, atau <strong>Admin</strong>.
                      </>
                    )}
                  </p>
                </>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-forest-700 mb-1">
                {method === 'bank_transfer' ? 'Bukti Transfer' : 'Bukti Penyerahan Uang Tunai'}{' '}
                {isProofRequired ? (
                  <span className="text-red-600">* (wajib JPG/PNG)</span>
                ) : (
                  <span className="text-forest-400 font-normal">(opsional, JPG/PNG, maks 2 MB)</span>
                )}
              </label>
              <label
                className={`flex items-center gap-3 p-3 border-2 border-dashed rounded-lg transition-colors ${
                  uploadError ? 'border-red-300 bg-red-50/40' : 'border-forest-200 hover:border-gold-400 hover:bg-forest-50/50'
                } ${isSubmitting || isCompressing ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                <AiOutlinePaperClip size={18} className="text-forest-400 shrink-0" />
                <span className="text-xs text-forest-700 flex-1 truncate">
                  {isCompressing
                    ? 'Mengompresi gambar bukti pembayaran...'
                    : receiptFile
                    ? `📎 ${receiptFile.name} (${(receiptFile.size / 1024).toFixed(0)} KB)`
                    : method === 'cash'
                    ? 'Pilih foto bukti penyerahan tunai (JPG/PNG)'
                    : 'Pilih foto / screenshot bukti transfer (JPG/PNG)'}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png"
                  className="hidden"
                  onChange={handleFileChange}
                  disabled={isSubmitting || isCompressing}
                />
              </label>
              {uploadError && <p className="text-[11px] text-red-600 mt-1">⚠️ {uploadError}</p>}
              {receiptPreviewUrl && (
                <div className="mt-2 rounded-lg border border-forest-200 bg-forest-50 p-2 flex items-center gap-3">
                  <img
                    src={receiptPreviewUrl}
                    alt="Preview bukti"
                    className="h-14 w-14 rounded object-cover border border-forest-200 bg-white"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-forest-800 truncate">{receiptFile?.name}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setReceiptFile(null);
                        setReceiptPreviewUrl('');
                      }}
                      className="text-[11px] text-red-600 hover:underline mt-0.5"
                    >
                      Hapus file
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Catatan */}
        <div>
          <label className="block text-xs font-semibold text-forest-700 mb-1">
            Catatan <span className="text-forest-400 font-normal">(opsional)</span>
          </label>
          <textarea
            rows={2}
            className="pv-input w-full text-sm"
            placeholder={
              method === 'cash'
                ? 'Contoh: Tunai diserahkan kepada pengurus/panitia a/n ...'
                : 'Contoh: Transfer dari rekening BCA a/n ...'
            }
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        {/* Actions */}
        <div className="flex flex-col sm:flex-row gap-2 pt-2">
          <button
            type="submit"
            disabled={isSubmitting || isCompressing || (!canPickAnyHouse && myUnitOptions.length === 0)}
            className="pv-btn-primary flex-1 py-2.5 text-sm font-semibold disabled:opacity-50"
          >
            {isSubmitting
              ? 'Memproses...'
              : method === 'qris'
              ? `💳 Bayar QRIS (${numericAmount > 0 ? formatRupiah(qrisTotal) : 'Rp 0'})`
              : availability.isAutoVerifiedManual
              ? 'Simpan & Verifikasi Otomatis'
              : method === 'cash'
              ? 'Kirim Bukti Tunai'
              : 'Kirim Bukti Transfer'}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="pv-btn-ghost py-2.5 px-4 text-sm"
          >
            Batal
          </button>
        </div>
      </form>
    </Modal>
  );
}
