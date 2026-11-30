import { formatDate, formatRupiah } from '../services/dataHelpers.js';
import { stripStatusTags } from '../services/eventFinanceHelpers.js';

/**
 * Escapes HTML special characters to prevent markup injection inside generated receipt documents.
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Maps internal payment method codes to readable Indonesian labels.
 */
export function formatPaymentMethodLabel(method) {
  if (method === 'bank_transfer') return 'Transfer Bank';
  if (method === 'qris') return 'QRIS';
  if (method === 'cash') return 'Tunai';
  return method ? String(method) : '-';
}

function sanitizeToken(value, fallback = 'ITEM') {
  const cleaned = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

/**
 * Builds a deterministic receipt reference number per event, house, and payment sequence.
 */
export function buildEventReceiptNo({ event, income, receiptMeta } = {}) {
  const eventCode = sanitizeToken(event?.code || event?.id || 'EVT', 'EVT').toUpperCase();
  const houseToken = sanitizeToken(receiptMeta?.house_label || 'RUMAH', 'RUMAH')
    .replace(/-no-/gi, '-')
    .toUpperCase();
  const seq = Number(receiptMeta?.payment_sequence || 1);
  const rawId = String(income?.id ?? '0').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const shortId = rawId.slice(-6) || '0';
  return `PV/EVT/${eventCode}/${houseToken}/KE-${seq}/${shortId}`;
}

/**
 * Builds a filesystem-safe receipt HTML filename.
 */
export function buildEventReceiptFilename({ event, receiptMeta, income } = {}) {
  const eventToken = sanitizeToken(event?.code || event?.title || 'Event', 'Event');
  const houseToken = sanitizeToken(receiptMeta?.house_label || income?.source_name || 'Rumah', 'Rumah');
  const seq = Number(receiptMeta?.payment_sequence || 1);
  return `Kuitansi-${eventToken}-${houseToken}-Ke${seq}.html`;
}

/**
 * Renders the standalone HTML document for a verified house-linked event payment receipt.
 */
export function buildEventReceiptHtml({ event, income, receiptMeta, committee = {} } = {}) {
  const receiptNo = buildEventReceiptNo({ event, income, receiptMeta });
  const eventTitle = event?.title || event?.name || 'Kegiatan Warga';
  const eventCode = event?.code || '';
  const eventDateText = event?.event_date ? formatDate(event.event_date) : '';
  const eventLocation = event?.location || '';
  const incomeDateText = formatDate(income?.income_date || income?.created_at);
  const houseLabel = receiptMeta?.house_label || '-';
  const occupantName = receiptMeta?.occupant_name && receiptMeta.occupant_name !== '-'
    ? receiptMeta.occupant_name
    : '';
  const payerDisplay = income?.source_name || (occupantName ? `${occupantName} (${houseLabel})` : houseLabel);
  const cleanDescription = stripStatusTags(income?.description) || '-';
  const categoryLabel = income?.category || 'Patungan Event';
  const methodLabel = formatPaymentMethodLabel(income?.payment_method);

  const seq = Number(receiptMeta?.payment_sequence || 1);
  const totalCount = Number(receiptMeta?.house_payment_count || seq);
  const sequenceLabel =
    totalCount > 1
      ? `Pembayaran ke-${seq} (dari ${totalCount}x setoran rumah ini)`
      : `Pembayaran ke-${seq}`;

  const amount = Number(income?.amount || 0);
  const totalHousePaid = Number(receiptMeta?.total_house_paid ?? amount);
  const cumulativePaid = Number(receiptMeta?.cumulative_paid_up_to_this ?? amount);
  const showCumulativeRow = totalCount > 1 && cumulativePaid !== totalHousePaid;

  const hasHouseTarget = Boolean(receiptMeta?.has_house_target) && receiptMeta?.target_amount !== null;
  const targetAmount = hasHouseTarget ? Number(receiptMeta.target_amount || 0) : null;
  const remainingAmount = hasHouseTarget ? Number(receiptMeta.remaining_amount ?? 0) : null;
  const excessAmount = hasHouseTarget ? Number(receiptMeta.excess_amount ?? 0) : 0;

  let targetStatusText = '';
  let targetStatusColor = '#166534';
  if (hasHouseTarget) {
    if (targetAmount === 0) {
      targetStatusText = 'Dikecualikan (Target Rp 0)';
      targetStatusColor = '#4b5563';
    } else if (excessAmount > 0) {
      targetStatusText = `Lunas (Lebih Bayar ${formatRupiah(excessAmount)})`;
      targetStatusColor = '#166534';
    } else if ((remainingAmount || 0) <= 0) {
      targetStatusText = 'Lunas';
      targetStatusColor = '#166534';
    } else {
      targetStatusText = `Kurang ${formatRupiah(remainingAmount)}`;
      targetStatusColor = '#b45309';
    }
  }

  const treasurerNames = Array.isArray(committee?.treasurer_names)
    ? committee.treasurer_names.filter(Boolean)
    : [];
  const treasurerText = treasurerNames.length > 0 ? treasurerNames.join(', ') : 'Panitia / Bendahara Event';
  const leaderName = committee?.leader_name || '';

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Kuitansi Event - ${escapeHtml(receiptNo)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #f0f4f1;
      padding: 28px 16px;
      margin: 0;
      color: #1a3323;
    }
    .toolbar {
      max-width: 680px;
      margin: 0 auto 14px auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .print-btn {
      background: #1a3d2e;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 9px 16px;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
    }
    .print-btn:hover { background: #142f23; }
    .print-hint { font-size: 12px; color: #4a6354; }
    .receipt {
      max-width: 680px;
      margin: 0 auto;
      background: #ffffff;
      border: 2px solid #1a3d2e;
      border-radius: 14px;
      padding: 28px 32px;
      box-shadow: 0 12px 28px rgba(26, 61, 46, 0.08);
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 2px dashed #c2d1c7;
      padding-bottom: 18px;
      margin-bottom: 18px;
      flex-wrap: wrap;
    }
    .logo-text {
      font-size: 22px;
      font-weight: 800;
      color: #1a3d2e;
      letter-spacing: -0.4px;
    }
    .logo-sub {
      font-size: 12px;
      color: #5c7664;
      margin-top: 4px;
    }
    .badge {
      background: #e8f5e9;
      color: #166534;
      border: 1px solid #86efac;
      padding: 6px 14px;
      border-radius: 999px;
      font-weight: 700;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      white-space: nowrap;
    }
    .doc-title {
      font-size: 16px;
      font-weight: 800;
      color: #4a6354;
      text-transform: uppercase;
      letter-spacing: 1px;
      margin-bottom: 12px;
    }
    .event-banner {
      background: #f4f8f5;
      border: 1px solid #d7e4dc;
      border-left: 4px solid #d4af37;
      border-radius: 8px;
      padding: 12px 16px;
      margin-bottom: 20px;
    }
    .event-name {
      font-size: 16px;
      font-weight: 800;
      color: #1a3d2e;
    }
    .event-meta {
      font-size: 12px;
      color: #5c7664;
      margin-top: 4px;
    }
    .rows { margin-bottom: 20px; }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 11px;
      font-size: 14px;
      border-bottom: 1px solid #f0f4f1;
      padding-bottom: 8px;
    }
    .label {
      color: #5c7664;
      font-weight: 500;
      flex: 0 0 190px;
    }
    .val {
      font-weight: 700;
      color: #1a3323;
      text-align: right;
      word-break: break-word;
    }
    .seq-pill {
      display: inline-block;
      background: #fef9c3;
      color: #854d0e;
      border: 1px solid #fde047;
      border-radius: 6px;
      padding: 2px 9px;
      font-size: 13px;
      font-weight: 800;
    }
    .nominal-box {
      background: #1a3d2e;
      color: #d4af37;
      padding: 16px 22px;
      border-radius: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 16px;
      font-size: 18px;
      font-weight: 800;
    }
    .summary-box {
      background: #f8fbf9;
      border: 1px solid #cfe0d5;
      border-radius: 10px;
      padding: 14px 18px;
      margin-bottom: 22px;
    }
    .summary-title {
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.6px;
      color: #3f5c4a;
      margin-bottom: 10px;
    }
    .summary-row {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      font-size: 13px;
      padding: 5px 0;
    }
    .summary-row strong { color: #1a3323; }
    .committee-box {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      font-size: 12px;
      color: #4a6354;
      padding-top: 14px;
      border-top: 1px dashed #d7e4dc;
      flex-wrap: wrap;
    }
    .footer {
      margin-top: 18px;
      text-align: center;
      font-size: 11px;
      color: #6b8474;
      border-top: 1px solid #e5ede8;
      padding-top: 14px;
      line-height: 1.5;
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .toolbar { display: none; }
      .receipt {
        border: 1.5px solid #1a3d2e;
        box-shadow: none;
        max-width: 100%;
        border-radius: 8px;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <button type="button" class="print-btn" onclick="window.print()">Cetak / Simpan PDF</button>
    <span class="print-hint">Simpan dokumen HTML ini atau gunakan Cetak -&gt; Save as PDF.</span>
  </div>
  <div class="receipt">
    <div class="header">
      <div>
        <div class="logo-text">PALM VILLAGE</div>
        <div class="logo-sub">Portal Warga &bull; Laporan Keuangan Event</div>
      </div>
      <div class="badge">&#10004; TERVERIFIKASI</div>
    </div>

    <div class="doc-title">Kuitansi Pembayaran Event</div>

    <div class="event-banner">
      <div class="event-name">${escapeHtml(eventTitle)}${eventCode ? ` (${escapeHtml(eventCode)})` : ''}</div>
      ${(eventDateText || eventLocation)
        ? `<div class="event-meta">${escapeHtml([eventDateText, eventLocation].filter(Boolean).join(' • '))}</div>`
        : ''}
    </div>

    <div class="rows">
      <div class="row">
        <span class="label">No. Kuitansi</span>
        <span class="val">${escapeHtml(receiptNo)}</span>
      </div>
      <div class="row">
        <span class="label">Tanggal Pembayaran</span>
        <span class="val">${escapeHtml(incomeDateText)}</span>
      </div>
      <div class="row">
        <span class="label">Diterima Dari</span>
        <span class="val">${escapeHtml(payerDisplay)}</span>
      </div>
      <div class="row">
        <span class="label">Rumah / Unit</span>
        <span class="val">${escapeHtml(houseLabel)}${occupantName ? ` (${escapeHtml(occupantName)})` : ''}</span>
      </div>
      <div class="row">
        <span class="label">Pembayaran Ke</span>
        <span class="val"><span class="seq-pill">${escapeHtml(sequenceLabel)}</span></span>
      </div>
      <div class="row">
        <span class="label">Kategori</span>
        <span class="val">${escapeHtml(categoryLabel)}</span>
      </div>
      <div class="row">
        <span class="label">Metode Pembayaran</span>
        <span class="val">${escapeHtml(methodLabel)}</span>
      </div>
      <div class="row">
        <span class="label">Keterangan</span>
        <span class="val">${escapeHtml(cleanDescription)}</span>
      </div>
    </div>

    <div class="nominal-box">
      <span>NOMINAL PEMBAYARAN INI</span>
      <span>${escapeHtml(formatRupiah(amount))}</span>
    </div>

    <div class="summary-box">
      <div class="summary-title">Ringkasan Pembayaran Rumah untuk Event Ini</div>
      ${showCumulativeRow ? `
      <div class="summary-row">
        <span>Akumulasi s/d Pembayaran ke-${seq}</span>
        <strong>${escapeHtml(formatRupiah(cumulativePaid))}</strong>
      </div>` : ''}
      <div class="summary-row">
        <span>Total Sudah Dibayarkan (${totalCount}x setoran)</span>
        <strong>${escapeHtml(formatRupiah(totalHousePaid))}</strong>
      </div>
      ${hasHouseTarget ? `
      <div class="summary-row">
        <span>Target Iuran Rumah</span>
        <strong>${escapeHtml(formatRupiah(targetAmount))}</strong>
      </div>
      <div class="summary-row">
        <span>Status Pembayaran Rumah</span>
        <strong style="color: ${targetStatusColor};">${escapeHtml(targetStatusText)}</strong>
      </div>` : ''}
    </div>

    <div class="committee-box">
      <div><strong>Bendahara Event:</strong> ${escapeHtml(treasurerText)}</div>
      ${leaderName ? `<div><strong>Ketua Event:</strong> ${escapeHtml(leaderName)}</div>` : ''}
    </div>

    <div class="footer">
      Kuitansi ini diterbitkan secara otomatis oleh Sistem Portal Warga Palm Village sebagai bukti pembayaran sah untuk kegiatan warga tanpa tanda tangan basah.
    </div>
  </div>
</body>
</html>`;
}

/**
 * Triggers a browser file download containing the formatted event payment receipt HTML.
 */
export function downloadEventReceipt({ event, income, receiptMeta, committee = {} } = {}) {
  const htmlContent = buildEventReceiptHtml({ event, income, receiptMeta, committee });
  const filename = buildEventReceiptFilename({ event, receiptMeta, income });
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
