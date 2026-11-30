import { useEffect, useState } from 'react';
import { AiOutlineExport, AiOutlineEye, AiOutlinePaperClip } from 'react-icons/ai';
import Modal from './Modal';
import { formatDate, formatRupiah } from '../services/dataHelpers';
import { stripStatusTags } from '../services/eventFinanceHelpers';
import {
  getPaymentProofDirectUrl,
  getPaymentProofFallbackThumbnailUrl,
  getPaymentProofPreviewUrl,
  isImagePaymentProof,
} from '../utils/paymentProofUrl';

/**
 * Modal preview bukti pembayaran/pengeluaran event.
 * Memuat preview gambar terlebih dahulu; opsi "Buka di Halaman Baru" tersedia di area preview
 * ketika preview gagal dimuat, berformat non-gambar, lambat, atau masih kurang jelas.
 */
export default function ProofPreviewModal({ open, onClose, item, kind = 'income' }) {
  const isIncome = kind === 'income';
  const title = isIncome ? 'Preview Bukti Pembayaran' : 'Preview Bukti Pengeluaran';

  const primaryUrl = item ? getPaymentProofPreviewUrl(item) : null;
  const fallbackThumbUrl = item ? getPaymentProofFallbackThumbnailUrl(item) : null;
  const directUrl = item ? getPaymentProofDirectUrl(item) : '';
  const canPreviewImage = Boolean(item && primaryUrl && isImagePaymentProof(item));
  const hasExternalUrl = Boolean(directUrl && /^https?:\/\//i.test(directUrl));
  const fileName = item?.receipt_file_name || item?.proof_file_name || item?.receipt_file || '';
  const cleanDesc = stripStatusTags(item?.description);
  const itemDate = isIncome ? item?.income_date : (item?.expense_date || item?.date);

  const [previewStage, setPreviewStage] = useState('primary'); // 'primary' | 'fallback'
  const [imgStatus, setImgStatus] = useState('loading'); // 'loading' | 'loaded' | 'error' | 'unavailable'
  const [showSlowFallback, setShowSlowFallback] = useState(false);

  useEffect(() => {
    if (!open || !item) return;
    setPreviewStage('primary');
    setImgStatus(canPreviewImage ? 'loading' : 'unavailable');
    setShowSlowFallback(false);
  }, [open, item, canPreviewImage]);

  useEffect(() => {
    if (!open || imgStatus !== 'loading') return undefined;
    const timer = setTimeout(() => setShowSlowFallback(true), 3500);
    return () => clearTimeout(timer);
  }, [open, imgStatus, previewStage]);

  if (!open || !item) return null;

  const activePreviewUrl =
    previewStage === 'fallback' && fallbackThumbUrl
      ? fallbackThumbUrl
      : primaryUrl;

  const handleImageError = () => {
    if (previewStage === 'primary' && fallbackThumbUrl && fallbackThumbUrl !== primaryUrl) {
      setPreviewStage('fallback');
      setImgStatus('loading');
      return;
    }
    setImgStatus('error');
  };

  const previewFailedOrUnavailable = imgStatus === 'error' || imgStatus === 'unavailable';
  const showOpenNewTabInFooter =
    hasExternalUrl && (imgStatus === 'loaded' || showSlowFallback);

  return (
    <Modal open={open} onClose={onClose} title={title} size="lg">
      <div className="space-y-4">
        <div className="rounded-lg border border-forest-100 bg-forest-50/70 p-3.5 text-sm space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-forest-900">{item.category || '-'}</span>
              <span className="text-forest-500"> &bull; {formatDate(itemDate)}</span>
            </div>
            <span className={`font-mono font-bold ${isIncome ? 'text-emerald-700' : 'text-red-600'}`}>
              {formatRupiah(item.amount)}
            </span>
          </div>
          {isIncome && item.source_name && (
            <p className="text-xs text-forest-600 font-medium">{item.source_name}</p>
          )}
          {cleanDesc && (
            <p className="text-xs text-forest-500">{cleanDesc}</p>
          )}
        </div>

        <div className="rounded-xl border border-forest-200 bg-forest-50 overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-forest-200 bg-white px-4 py-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <AiOutlineEye className="text-forest-600 shrink-0" />
              <span className="text-xs font-semibold text-forest-800 truncate">
                {fileName || 'Lampiran Bukti'}
              </span>
            </div>
          </div>

          {!previewFailedOrUnavailable && activePreviewUrl ? (
            <>
              <div className="relative flex min-h-56 items-center justify-center bg-forest-100/70 p-3">
                {imgStatus === 'loading' && (
                  <p className="absolute text-xs font-medium text-forest-600 bg-white/90 border border-forest-200 rounded-full px-3 py-1.5 shadow-sm">
                    Memuat preview bukti...
                  </p>
                )}
                <img
                  key={activePreviewUrl}
                  src={activePreviewUrl}
                  alt={fileName || title}
                  referrerPolicy="no-referrer"
                  className="max-h-[62vh] w-full rounded-md object-contain shadow-sm bg-white"
                  onLoad={() => setImgStatus('loaded')}
                  onError={handleImageError}
                />
              </div>

              {showOpenNewTabInFooter && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-forest-200 bg-white px-4 py-2.5 text-xs">
                  <span className="text-forest-500">
                    Masih belum kelihatan atau gambar kurang jelas?
                  </span>
                  <a
                    href={directUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 font-semibold text-forest-800 hover:text-forest-950 bg-forest-50 hover:bg-forest-100 border border-forest-200 px-3 py-1.5 rounded-lg transition-colors"
                  >
                    <AiOutlineExport className="shrink-0" />
                    <span>Buka di Halaman Baru</span>
                  </a>
                </div>
              )}
            </>
          ) : (
            <div className="p-6 text-center space-y-3 bg-white">
              <AiOutlinePaperClip size={32} className="mx-auto text-forest-500" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-forest-900">
                  Preview belum dapat ditampilkan di sini
                </p>
                <p className="text-xs text-forest-500 max-w-md mx-auto">
                  {imgStatus === 'error'
                    ? 'Gambar gagal dimuat langsung atau dibatasi oleh penyedia file. Silakan buka file asli di halaman baru.'
                    : 'Format lampiran ini tidak mendukung preview gambar langsung.'}
                </p>
              </div>
              {hasExternalUrl ? (
                <a
                  href={directUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-forest-800 px-4 py-2 text-xs font-semibold text-white hover:bg-forest-700 transition-colors shadow-sm"
                >
                  <AiOutlineExport className="shrink-0" />
                  <span>Buka di Halaman Baru</span>
                </a>
              ) : (
                <p className="text-[11px] text-forest-400">
                  Link eksternal tidak tersedia ({fileName || 'mode demo'}).
                </p>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="pv-btn-ghost text-xs">
            Tutup
          </button>
        </div>
      </div>
    </Modal>
  );
}
