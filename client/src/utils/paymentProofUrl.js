function getSupabaseBaseUrl() {
  const configured =
    (typeof import.meta !== 'undefined' && import.meta?.env?.VITE_SUPABASE_URL) ||
    'https://mzjgliclzihrdjaqzmqg.supabase.co';
  return String(configured).replace(/\/+$/, '');
}

function resolveProofSourceUrl(payment) {
  return (
    (typeof payment === 'string' ? payment : null) ||
    payment?.proof_file_url ||
    payment?.receipt_file_url ||
    payment?.proof_url ||
    payment?.receipt_url ||
    payment?.file_url ||
    payment?.proof_file_path ||
    payment?.receipt_file_path ||
    payment?.receipt_file ||
    payment?.metadata?.proof_file_url ||
    payment?.metadata?.drive_url ||
    payment?.metadata?.file_url ||
    ''
  );
}

/**
 * Extracts a Google Drive file ID from common Drive share/view/open URLs or raw file IDs.
 */
export function extractGoogleDriveFileId(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  const fileMatch = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (fileMatch?.[1]) return fileMatch[1];
  const directMatch = trimmed.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/i);
  if (directMatch?.[1]) return directMatch[1];
  const idMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/i);
  if (idMatch?.[1]) return idMatch[1];
  if (/^[a-zA-Z0-9_-]{25,60}$/.test(trimmed)) return trimmed;
  return null;
}

/**
 * Returns true when a payment/income/expense attachment appears to be previewable as an image.
 */
export function isImagePaymentProof(payment) {
  const sourceUrl = resolveProofSourceUrl(payment);
  const driveId =
    payment?.proof_file_id ||
    payment?.receipt_file_id ||
    payment?.metadata?.proof_file_id ||
    extractGoogleDriveFileId(sourceUrl);

  const mimeType = String(
    payment?.proof_file_mime_type || payment?.receipt_file_mime_type || ''
  ).toLowerCase();
  const fileName = String(
    payment?.proof_file_name ||
      payment?.receipt_file_name ||
      payment?.receipt_file ||
      payment?.receiptFile ||
      ''
  ).toLowerCase();
  const fileUrl = String(sourceUrl).toLowerCase();

  if (mimeType === 'application/pdf' || /\.pdf(\?.*)?$/i.test(fileName) || /\.pdf(\?.*)?$/i.test(fileUrl)) {
    return false;
  }

  if (driveId || payment?.proof_file_provider === 'google_drive') {
    return true;
  }

  return (
    mimeType.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(fileName) ||
    /\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(fileUrl) ||
    /googleusercontent\.com/i.test(fileUrl) ||
    (/^https?:\/\//i.test(fileUrl) && !fileUrl.endsWith('.pdf'))
  );
}

/**
 * Returns the primary inline image URL for previewing a payment/receipt proof.
 */
export function getPaymentProofPreviewUrl(payment) {
  const rawSource = resolveProofSourceUrl(payment);
  const driveId =
    payment?.proof_file_id ||
    payment?.receipt_file_id ||
    payment?.metadata?.proof_file_id ||
    extractGoogleDriveFileId(rawSource);

  if (driveId) {
    return `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w1200`;
  }

  if (!rawSource) return null;
  const sourceUrl = String(rawSource).trim();

  if (sourceUrl.startsWith('http://') || sourceUrl.startsWith('https://')) {
    return sourceUrl;
  }

  const cleanPath = sourceUrl.replace(/^payments\//, '');
  return `${getSupabaseBaseUrl()}/storage/v1/object/public/payments/${encodeURIComponent(cleanPath)}`;
}

/**
 * Returns a secondary Google Drive thumbnail URL used if lh3 fails to load in the browser.
 */
export function getPaymentProofFallbackThumbnailUrl(payment) {
  const rawSource = resolveProofSourceUrl(payment);
  const driveId =
    payment?.proof_file_id ||
    payment?.receipt_file_id ||
    payment?.metadata?.proof_file_id ||
    extractGoogleDriveFileId(rawSource);

  if (!driveId) return null;
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1200`;
}

/**
 * Returns the canonical URL for opening the proof in a new browser tab.
 */
export function getPaymentProofDirectUrl(payment) {
  const rawSource = resolveProofSourceUrl(payment);
  const driveId =
    payment?.proof_file_id ||
    payment?.receipt_file_id ||
    payment?.metadata?.proof_file_id ||
    extractGoogleDriveFileId(rawSource);

  if (driveId) {
    return `https://drive.google.com/file/d/${driveId}/view`;
  }

  if (!rawSource) return '';
  const sourceUrl = String(rawSource).trim();

  if (sourceUrl.startsWith('http://') || sourceUrl.startsWith('https://')) {
    return sourceUrl;
  }

  const cleanPath = sourceUrl.replace(/^payments\//, '');
  return `${getSupabaseBaseUrl()}/storage/v1/object/public/payments/${encodeURIComponent(cleanPath)}`;
}
