/**
 * eventFinanceHelpers.js
 *
 * Pure, mode-agnostic helper functions for Event Finance:
 * - Natural house sorting (block -> numeric unit_number)
 * - Safe unit matching from income.unit_id or legacy source_name
 * - Per-house target, paid, remaining, and status aggregation
 */

import { canDownloadAllEventReceipts } from './dataHelpers.js';

/**
 * Official event/patungan bank transfer destination (distinct from the IPL account).
 */
export const EVENT_BANK_TRANSFER_ACCOUNT = Object.freeze({
  bankName: 'Bank BCA',
  shortBankName: 'BCA',
  accountNumber: '1673206291',
  accountHolder: 'Dhani Yudhiantoro',
});

const unitCollator = new Intl.Collator('id-ID', {
  numeric: true,
  sensitivity: 'base',
});

export function isValidDisplayUnit(unit) {
  if (!unit) return false;
  if (Number(unit.id) === 5) return false;
  if (unit.block === 'Z_DEMO') return false;
  if (String(unit.unit_number || '').includes('DEMO_HIDDEN')) return false;
  return true;
}

export function compareUnitsByBlockAndNumber(a, b) {
  const blockCompare = unitCollator.compare(
    String(a?.block || '').trim(),
    String(b?.block || '').trim()
  );
  if (blockCompare !== 0) return blockCompare;

  const numberCompare = unitCollator.compare(
    String(a?.unit_number || '').trim(),
    String(b?.unit_number || '').trim()
  );
  if (numberCompare !== 0) return numberCompare;

  return Number(a?.unit_id ?? a?.id ?? 0) - Number(b?.unit_id ?? b?.id ?? 0);
}

export function formatHouseLabel(unit) {
  const block = String(unit?.block || '').trim();
  const unitNumber = String(unit?.unit_number || '').trim();
  if (block && unitNumber) return `${block} no ${unitNumber}`;
  return block || unitNumber || `Unit ${unit?.unit_id ?? unit?.id ?? ''}`.trim();
}

const TEST_NAME_RE = /test|uji coba/i;

function pickPreferredProfile(candidates = []) {
  const valid = (candidates || []).filter((p) => p && p.full_name && String(p.full_name).trim());
  if (valid.length === 0) return null;

  return (
    valid.find((r) => r.is_active && r.approval_status === 'approved' && !TEST_NAME_RE.test(r.full_name || '')) ||
    valid.find((r) => r.is_active && !TEST_NAME_RE.test(r.full_name || '')) ||
    valid.find((r) => !TEST_NAME_RE.test(r.full_name || '')) ||
    valid[0]
  );
}

/**
 * Mengembalikan nama tampil untuk sebuah unit rumah dengan format "nama penghuni / nama pemilik".
 * Jika penghuni dan pemilik adalah orang yang sama (atau hanya salah satu yang terdata), cukup tampilkan satu nama.
 */
export function pickUnitOccupantName(unit, residents = []) {
  const unitId = String(unit?.unit_id ?? unit?.id ?? '');
  const allResidents = (residents || []).filter((r) => r && r.full_name);
  const unitResidents = allResidents.filter((r) => String(r.unit_id) === unitId);

  const occupantCandidates = unitResidents.filter((r) => {
    const st = String(r.occupancy_status || '').trim();
    if (st === 'owner_vacant' || st === 'owner_rented') return false;
    return r.is_active !== false;
  });
  const tenantCandidates = occupantCandidates.filter(
    (r) => String(r.occupancy_status || '').trim() === 'tenant'
  );
  const chosenOccupant =
    pickPreferredProfile(tenantCandidates) ||
    pickPreferredProfile(occupantCandidates);

  const ownerFromUnitId =
    unit?.owner_id !== undefined && unit?.owner_id !== null && unit?.owner_id !== ''
      ? allResidents.find(
          (r) =>
            String(r.id) === String(unit.owner_id) ||
            String(r.profile_id || '') === String(unit.owner_id)
        )
      : null;
  const ownerStatusCandidates = unitResidents.filter((r) =>
    String(r.occupancy_status || '').trim().startsWith('owner_')
  );
  const chosenOwner = ownerFromUnitId || pickPreferredProfile(ownerStatusCandidates);

  const unitOccupantFallback =
    unit?._occupant?.full_name && !String(unit?._occupant?.occupancy_status || '').startsWith('owner_')
      ? String(unit._occupant.full_name).trim()
      : '';
  const unitAnyOccupantFallback = unit?._occupant?.full_name ? String(unit._occupant.full_name).trim() : '';

  const occName = (chosenOccupant?.full_name || unitOccupantFallback || '').trim();
  const ownName = (chosenOwner?.full_name || unit?.owner?.full_name || '').trim();

  if (occName && ownName) {
    return occName.toLowerCase() === ownName.toLowerCase() ? occName : `${occName} / ${ownName}`;
  }
  if (occName) return occName;
  if (ownName) return ownName;

  return pickPreferredProfile(unitResidents)?.full_name?.trim() || unitAnyOccupantFallback || '';
}

export function buildNormalizedUnits(units = [], residents = []) {
  const seenHouseKeys = new Set();
  const sortedUnits = [...(units || [])]
    .filter(isValidDisplayUnit)
    .sort(compareUnitsByBlockAndNumber);

  const normalized = [];
  for (const unit of sortedUnits) {
    const block = String(unit.block || '').trim();
    const unitNumber = String(unit.unit_number || '').trim();
    const houseKey = `${block.toUpperCase()}_${unitNumber.toUpperCase()}`;
    if (seenHouseKeys.has(houseKey)) continue;
    seenHouseKeys.add(houseKey);

    const houseLabel = formatHouseLabel(unit);
    const occupantName = pickUnitOccupantName(unit, residents);
    normalized.push({
      unit_id: Number(unit.id),
      block,
      unit_number: unitNumber,
      is_occupied: unit.is_occupied !== false,
      house_label: houseLabel,
      occupant_name: occupantName,
      label_no: `${block} no ${unitNumber}`.trim().toLowerCase(),
      label_dash: `${block}-${unitNumber}`.trim().toLowerCase(),
    });
  }
  return normalized;
}

const KNOWN_INCOME_STATUSES = new Set([
  'pending_qris',
  'pending_verification',
  'verified',
  'rejected',
  'cancelled',
  'expired',
  'failed',
]);

export function parseIncomeVerificationStatus(income) {
  const explicit = String(income?.status || '').trim().toLowerCase();
  if (KNOWN_INCOME_STATUSES.has(explicit)) {
    return explicit;
  }
  const desc = String(income?.description || '');
  if (desc.includes('[STATUS:rejected]')) {
    return 'rejected';
  }
  if (desc.includes('[STATUS:pending_verification]')) {
    return 'pending_verification';
  }
  return 'verified';
}

export function isEventIncomeCountedInFinance(income) {
  return parseIncomeVerificationStatus(income) === 'verified';
}

export function stripStatusTags(description) {
  return String(description || '')
    .replace(/\[STATUS:[^\]]+\]\s*/g, '')
    .replace(/\[REASON:[^\]]+\]\s*/g, '')
    .trim();
}

export function resolveIncomeUnitId(income, normalizedUnits = []) {
  if (income?.unit_id !== undefined && income?.unit_id !== null && income?.unit_id !== '') {
    const explicitId = Number(income.unit_id);
    if (normalizedUnits.some((u) => u.unit_id === explicitId)) {
      return explicitId;
    }
  }

  const src = String(income?.source_name || '').trim().toLowerCase();
  if (!src) return null;

  const matches = normalizedUnits.filter(
    (u) =>
      src === u.label_no
      || src === u.label_dash
      || src.endsWith(` - ${u.label_no}`)
      || src.endsWith(` - ${u.label_dash}`)
  );

  return matches.length === 1 ? matches[0].unit_id : null;
}

export function buildUnitTargetOverview({
  event,
  units = [],
  residents = [],
  unitTargets = [],
}) {
  const hasHouseTarget = Boolean(event?.has_house_target);
  const defaultTarget = hasHouseTarget ? Number(event?.house_target_amount || 0) : 0;
  const normalizedUnits = buildNormalizedUnits(units, residents);
  const overrideMap = new Map(
    (unitTargets || [])
      .filter((t) => t && t.unit_id != null)
      .map((t) => [Number(t.unit_id), t])
  );

  return normalizedUnits.map((u) => {
    const ov = overrideMap.get(u.unit_id) || null;
    return {
      unit_id: u.unit_id,
      block: u.block,
      unit_number: u.unit_number,
      house_label: u.house_label,
      occupant_name: u.occupant_name,
      is_occupied: u.is_occupied,
      default_target: defaultTarget,
      target_amount: ov ? Number(ov.target_amount || 0) : defaultTarget,
      has_custom_target: Boolean(ov),
      notes: ov?.notes ?? '',
    };
  });
}

/**
 * Deduplicate records by non-null `id` while preserving array order.
 */
export function dedupeRecordsById(records = []) {
  const seenIds = new Set();
  const deduped = [];
  for (const item of records || []) {
    if (!item) continue;
    if (item.id !== undefined && item.id !== null) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
    }
    deduped.push(item);
  }
  return deduped;
}

export function buildEventHouseSummary({
  event,
  units = [],
  residents = [],
  unitTargets = [],
  incomes = [],
}) {
  const normalizedUnits = buildNormalizedUnits(units, residents);
  const paidByUnit = new Map();
  const pendingByUnit = new Map();
  const countByUnit = new Map();
  const lastPaidByUnit = new Map();
  let totalOtherIncome = 0;

  for (const inc of dedupeRecordsById(incomes)) {
    if (!inc || inc.deleted_at) continue;
    const status = parseIncomeVerificationStatus(inc);

    const uid = resolveIncomeUnitId(inc, normalizedUnits);
    const amt = Number(inc.amount || 0);

    if (status === 'pending_verification') {
      if (uid !== null) {
        pendingByUnit.set(uid, (pendingByUnit.get(uid) || 0) + amt);
      }
      continue;
    }

    if (status !== 'verified') continue;

    if (uid === null) {
      totalOtherIncome += amt;
    } else {
      paidByUnit.set(uid, (paidByUnit.get(uid) || 0) + amt);
      countByUnit.set(uid, (countByUnit.get(uid) || 0) + 1);
      const prevDate = lastPaidByUnit.get(uid);
      if (!prevDate || String(inc.income_date || '') > String(prevDate)) {
        lastPaidByUnit.set(uid, inc.income_date || null);
      }
    }
  }

  const hasHouseTarget = Boolean(event?.has_house_target);
  const defaultTarget = hasHouseTarget ? Number(event?.house_target_amount || 0) : 0;
  const overrideMap = new Map(
    (unitTargets || [])
      .filter((t) => t && t.unit_id != null)
      .map((t) => [Number(t.unit_id), t])
  );

  const rows = [];
  let totalHousePaid = 0;
  let targetedHouseCount = 0;
  let paidHouseCount = 0;
  let fullyPaidCount = 0;
  let partialCount = 0;
  let unpaidCount = 0;

  for (const u of normalizedUnits) {
    const paidAmount = paidByUnit.get(u.unit_id) || 0;
    const pendingAmount = pendingByUnit.get(u.unit_id) || 0;
    const ov = overrideMap.get(u.unit_id) || null;
    const hasCustomTarget = Boolean(ov);
    const targetAmount = hasHouseTarget
      ? (ov ? Number(ov.target_amount || 0) : defaultTarget)
      : null;
    const remainingAmount = hasHouseTarget ? Math.max(0, targetAmount - paidAmount) : null;
    const excessAmount = hasHouseTarget ? Math.max(0, paidAmount - targetAmount) : 0;

    if (paidAmount > 0) {
      totalHousePaid += paidAmount;
      paidHouseCount += 1;
    }

    let status = 'paid';
    if (hasHouseTarget) {
      if (targetAmount === 0 && paidAmount === 0) {
        status = 'excluded';
      } else {
        if (targetAmount > 0) targetedHouseCount += 1;
        if (paidAmount >= targetAmount && targetAmount > 0) {
          status = excessAmount > 0 ? 'overpaid' : 'paid';
          fullyPaidCount += 1;
        } else if (paidAmount > 0) {
          status = 'partial';
          partialCount += 1;
        } else {
          status = 'unpaid';
          unpaidCount += 1;
        }
      }
    }

    const includeRow = hasHouseTarget
      ? (paidAmount > 0 || pendingAmount > 0 || (targetAmount !== null && targetAmount > 0))
      : (paidAmount > 0 || pendingAmount > 0);

    if (!includeRow) continue;

    rows.push({
      unit_id: u.unit_id,
      block: u.block,
      unit_number: u.unit_number,
      is_occupied: u.is_occupied,
      house_label: u.house_label,
      occupant_name: u.occupant_name,
      target_amount: targetAmount,
      has_custom_target: hasCustomTarget,
      target_notes: ov?.notes ?? null,
      paid_amount: paidAmount,
      pending_amount: pendingAmount,
      remaining_amount: remainingAmount,
      excess_amount: excessAmount,
      payment_count: countByUnit.get(u.unit_id) || 0,
      last_paid_at: lastPaidByUnit.get(u.unit_id) || null,
      status,
    });
  }

  return {
    has_house_target: hasHouseTarget,
    default_target_amount: hasHouseTarget ? defaultTarget : null,
    total_house_paid: totalHousePaid,
    total_other_income: totalOtherIncome,
    paid_house_count: paidHouseCount,
    targeted_house_count: targetedHouseCount,
    fully_paid_count: fullyPaidCount,
    partial_count: partialCount,
    unpaid_count: unpaidCount,
    rows,
  };
}

function compareIncomeChronological(a, b) {
  const dayA = String(a?.income_date || '').slice(0, 10);
  const dayB = String(b?.income_date || '').slice(0, 10);
  if (dayA !== dayB) return dayA.localeCompare(dayB);

  const dateA = String(a?.income_date || '');
  const dateB = String(b?.income_date || '');
  if (dateA !== dateB) return dateA.localeCompare(dateB);

  const createdA = String(a?.created_at || '');
  const createdB = String(b?.created_at || '');
  if (createdA !== createdB) return createdA.localeCompare(createdB);

  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

/**
 * Membangun peta metadata kuitansi per income ID khusus pemasukan terverifikasi
 * yang terhubung ke rumah warga (urutan pembayaran ke-X kronologis + total terbayar per rumah).
 */
export function buildHouseIncomeReceiptMap({
  incomes = [],
  units = [],
  residents = [],
  houseSummary = null,
  event = null,
} = {}) {
  const normalizedUnits = buildNormalizedUnits(units, residents);
  const unitMap = new Map(normalizedUnits.map((u) => [u.unit_id, u]));
  const summaryRowMap = new Map(
    (houseSummary?.rows || [])
      .filter((row) => row && row.unit_id != null)
      .map((row) => [Number(row.unit_id), row])
  );

  const buckets = new Map();
  for (const inc of dedupeRecordsById(incomes || [])) {
    if (!inc || inc.id == null || inc.deleted_at) continue;
    const status = parseIncomeVerificationStatus(inc);
    if (status !== 'verified') continue;

    const uid = resolveIncomeUnitId(inc, normalizedUnits);
    if (uid === null) continue;

    if (!buckets.has(uid)) buckets.set(uid, []);
    buckets.get(uid).push(inc);
  }

  const hasHouseTarget = houseSummary
    ? Boolean(houseSummary.has_house_target)
    : Boolean(event?.has_house_target);

  const receiptMap = new Map();
  for (const [uid, items] of buckets.entries()) {
    const sorted = [...items].sort(compareIncomeChronological);
    const unitInfo = unitMap.get(uid) || null;
    const summaryRow = summaryRowMap.get(uid) || null;

    const bucketTotalPaid = sorted.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const totalHousePaid =
      summaryRow?.paid_amount != null ? Number(summaryRow.paid_amount) : bucketTotalPaid;
    const totalCount = Math.max(sorted.length, Number(summaryRow?.payment_count || 0));

    const targetAmount =
      summaryRow?.target_amount != null
        ? Number(summaryRow.target_amount)
        : hasHouseTarget
        ? Number(event?.house_target_amount || 0)
        : null;
    const remainingAmount =
      summaryRow?.remaining_amount != null
        ? Number(summaryRow.remaining_amount)
        : hasHouseTarget && targetAmount !== null
        ? Math.max(0, targetAmount - totalHousePaid)
        : null;
    const excessAmount =
      summaryRow?.excess_amount != null
        ? Number(summaryRow.excess_amount)
        : hasHouseTarget && targetAmount !== null
        ? Math.max(0, totalHousePaid - targetAmount)
        : 0;

    let houseStatus = summaryRow?.status || 'paid';
    if (!summaryRow?.status && hasHouseTarget && targetAmount !== null) {
      if (targetAmount === 0 && totalHousePaid === 0) {
        houseStatus = 'excluded';
      } else if (targetAmount > 0 && totalHousePaid >= targetAmount) {
        houseStatus = excessAmount > 0 ? 'overpaid' : 'paid';
      } else if (totalHousePaid > 0) {
        houseStatus = 'partial';
      }
    }

    let runningPaid = 0;
    sorted.forEach((inc, idx) => {
      runningPaid += Number(inc.amount || 0);
      receiptMap.set(inc.id, {
        income_id: inc.id,
        unit_id: uid,
        house_label: unitInfo?.house_label || summaryRow?.house_label || '-',
        occupant_name: summaryRow?.occupant_name || unitInfo?.occupant_name || '-',
        payment_sequence: idx + 1,
        house_payment_count: totalCount,
        cumulative_paid_up_to_this: runningPaid,
        total_house_paid: totalHousePaid,
        has_house_target: hasHouseTarget,
        target_amount: targetAmount,
        remaining_amount: remainingAmount,
        excess_amount: excessAmount,
        house_status: houseStatus,
      });
    });
  }

  return receiptMap;
}

/**
 * Mengembalikan himpunan unit_id rumah yang dimiliki atau ditempati oleh user yang sedang login.
 * Dipakai untuk membatasi unduhan kuitansi agar hanya dapat diakses pemilik/penghuni rumah terkait.
 */
export function getAccessibleUnitIdsForUser({
  profile = null,
  user = null,
  units = [],
  residents = [],
  report = null,
} = {}) {
  const accessible = new Set();

  if (Array.isArray(report?.accessible_unit_ids)) {
    for (const rawId of report.accessible_unit_ids) {
      if (rawId === undefined || rawId === null || rawId === '') continue;
      const numericId = Number(rawId);
      if (Number.isFinite(numericId)) accessible.add(numericId);
    }
  }

  const profileId = profile?.id ? String(profile.id) : (user?.id ? String(user.id) : null);
  const emails = new Set(
    [profile?.email, user?.email]
      .map((e) => String(e || '').trim().toLowerCase())
      .filter(Boolean)
  );

  for (const candidateUnitId of [profile?.unit_id, profile?.unitId, profile?.unit?.id]) {
    if (candidateUnitId === undefined || candidateUnitId === null || candidateUnitId === '') continue;
    const numericId = Number(candidateUnitId);
    if (Number.isFinite(numericId)) accessible.add(numericId);
  }

  const profileBlock = String(profile?.unit?.block || profile?.block || '').trim().toLowerCase();
  const profileUnitNumber = String(profile?.unit?.unit_number || profile?.unit_number || '').trim().toLowerCase();

  for (const unit of units || []) {
    if (!unit) continue;
    const rawUnitId = unit.unit_id ?? unit.id;
    if (rawUnitId === undefined || rawUnitId === null || rawUnitId === '') continue;
    const unitId = Number(rawUnitId);
    if (!Number.isFinite(unitId)) continue;

    if (profileId && unit.owner_id && String(unit.owner_id) === profileId) {
      accessible.add(unitId);
      continue;
    }

    const occEmail = String(unit._occupant?.email || unit.resident?.email || '').trim().toLowerCase();
    if (
      (profileId && unit.occupant_id && String(unit.occupant_id) === profileId) ||
      (profileId && unit._occupant?.id && String(unit._occupant.id) === profileId) ||
      (profileId && unit.resident?.id && String(unit.resident.id) === profileId) ||
      (occEmail && emails.has(occEmail))
    ) {
      accessible.add(unitId);
      continue;
    }

    if (
      profileBlock &&
      profileUnitNumber &&
      String(unit.block || '').trim().toLowerCase() === profileBlock &&
      String(unit.unit_number || '').trim().toLowerCase() === profileUnitNumber
    ) {
      accessible.add(unitId);
    }
  }

  for (const resident of residents || []) {
    if (!resident || resident.unit_id === undefined || resident.unit_id === null || resident.unit_id === '') continue;
    if (resident.approval_status === 'rejected') continue;
    const isActiveResident = resident.is_active !== false;
    const isOwnerRole = String(resident.occupancy_status || '').startsWith('owner_');
    if (!isActiveResident && !isOwnerRole) continue;

    const resEmail = String(resident.email || '').trim().toLowerCase();
    const matchesProfile =
      (profileId && resident.id && String(resident.id) === profileId) ||
      (profileId && resident.profile_id && String(resident.profile_id) === profileId) ||
      (resEmail && emails.has(resEmail));

    if (matchesProfile) {
      const unitId = Number(resident.unit_id);
      if (Number.isFinite(unitId)) accessible.add(unitId);
    }
  }

  return accessible;
}

/**
 * Memastikan kuitansi rumah tertentu dapat diunduh oleh pemilik atau penghuni rumah terkait,
 * maupun oleh pengurus, panitia event, bendahara, dan admin untuk seluruh warga.
 */
export function canDownloadHouseEventReceipt({
  unitId,
  role = null,
  assignmentRole = null,
  isCommitteeMember = false,
  profile = null,
  user = null,
  units = [],
  residents = [],
  report = null,
} = {}) {
  if (unitId === undefined || unitId === null || unitId === '') return false;
  const numericUnitId = Number(unitId);
  if (!Number.isFinite(numericUnitId)) return false;

  const effectiveRole = role ?? profile?.role ?? null;
  if (
    Boolean(report?.can_download_all_receipts) ||
    isCommitteeMember ||
    canDownloadAllEventReceipts(effectiveRole, assignmentRole)
  ) {
    return true;
  }

  return getAccessibleUnitIdsForUser({ profile, user, units, residents, report }).has(numericUnitId);
}
