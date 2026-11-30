import { useEffect, useMemo, useState } from 'react';
import Modal from './Modal';
import { useToast } from '../hooks/useToast';
import { formatRupiah } from '../services/dataHelpers';
import { upsertEventUnitTargets } from '../services/dataService';
import { buildUnitTargetOverview } from '../services/eventFinanceHelpers';

export default function EventUnitTargetsModal({
  open,
  onClose,
  event,
  token,
  units = [],
  residents = [],
  existingTargets = [],
  onSaved,
}) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState(false);

  const overview = useMemo(
    () => buildUnitTargetOverview({ event, units, residents, unitTargets: existingTargets }),
    [event, units, residents, existingTargets]
  );

  useEffect(() => {
    if (!open) return;
    const initial = {};
    overview.forEach((row) => {
      initial[row.unit_id] = {
        amount: row.has_custom_target ? String(row.target_amount) : '',
        notes: row.notes || '',
      };
    });
    setDrafts(initial);
    setSearch('');
  }, [open, overview]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return overview;
    return overview.filter(
      (row) =>
        row.house_label.toLowerCase().includes(q)
        || row.occupant_name.toLowerCase().includes(q)
        || row.block.toLowerCase().includes(q)
    );
  }, [overview, search]);

  const defaultTarget = Number(event?.house_target_amount || 0);

  const setUnitDraft = (unitId, patch) => {
    setDrafts((prev) => ({
      ...prev,
      [unitId]: { ...(prev[unitId] || { amount: '', notes: '' }), ...patch },
    }));
  };

  const handleExcludeVacant = () => {
    setDrafts((prev) => {
      const next = { ...prev };
      overview.forEach((row) => {
        if (!row.is_occupied) {
          next[row.unit_id] = {
            amount: '0',
            notes: next[row.unit_id]?.notes || 'Rumah kosong',
          };
        }
      });
      return next;
    });
    toast.info('Semua rumah kosong ditandai Rp 0 pada draft. Klik Simpan untuk menerapkan.');
  };

  const handleResetAll = () => {
    const next = {};
    overview.forEach((row) => {
      next[row.unit_id] = { amount: '', notes: '' };
    });
    setDrafts(next);
    toast.info('Seluruh rumah dikembalikan ke nominal default pada draft. Klik Simpan untuk menerapkan.');
  };

  const handleSave = async () => {
    if (!event?.id || saving) return;

    const changes = [];
    for (const row of overview) {
      const draft = drafts[row.unit_id] || { amount: '', notes: '' };
      const rawAmt = String(draft.amount ?? '').trim();
      const draftNotes = String(draft.notes ?? '').trim();

      if (rawAmt === '') {
        if (row.has_custom_target) {
          changes.push({ unit_id: row.unit_id, target_amount: null, notes: null });
        }
        continue;
      }

      const parsedAmt = Number(rawAmt);
      if (!Number.isFinite(parsedAmt) || parsedAmt < 0) {
        toast.error(`Nominal target untuk ${row.house_label} tidak valid.`);
        return;
      }

      const prevAmt = row.has_custom_target ? Number(row.target_amount) : null;
      const prevNotes = String(row.notes || '').trim();
      if (prevAmt !== parsedAmt || prevNotes !== draftNotes) {
        changes.push({
          unit_id: row.unit_id,
          target_amount: parsedAmt,
          notes: draftNotes || null,
        });
      }
    }

    if (changes.length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      await upsertEventUnitTargets(token, { eventId: event.id, targets: changes });
      toast.success(`Target per rumah berhasil diperbarui (${changes.length} perubahan).`);
      if (onSaved) await onSaved();
      onClose();
    } catch (error) {
      toast.error(error.message || 'Gagal menyimpan target per rumah.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !saving && onClose()}
      title={`Atur Target per Rumah — ${event?.title || ''}`}
      maxWidth="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="rounded-xl bg-forest-50 border border-forest-200 p-3 text-xs text-forest-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold">Nominal Default Event:</span>{' '}
            <span className="font-mono font-bold text-forest-900">{formatRupiah(defaultTarget)}</span>
            <p className="text-[11px] text-forest-500 mt-0.5">
              Kosongkan kolom untuk mengikuti default, isi nominal berbeda untuk custom, atau isi <strong>0</strong> untuk mengecualikan rumah.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handleExcludeVacant}
              className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-semibold text-[11px]"
            >
              Rumah Kosong = Rp 0
            </button>
            <button
              type="button"
              onClick={handleResetAll}
              className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-forest-100 text-forest-700 border border-forest-200 font-semibold text-[11px]"
            >
              Reset Semua ke Default
            </button>
          </div>
        </div>

        <input
          type="text"
          className="pv-input text-xs"
          placeholder="Cari blok, nomor rumah, atau nama penghuni..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="max-h-[52vh] overflow-y-auto border border-forest-100 rounded-xl divide-y divide-forest-100">
          {filteredRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-forest-400">
              Tidak ada rumah yang cocok dengan pencarian.
            </div>
          ) : (
            filteredRows.map((row) => {
              const draft = drafts[row.unit_id] || { amount: '', notes: '' };
              const rawAmt = String(draft.amount ?? '').trim();
              const isCustom = rawAmt !== '';
              const effectiveAmt = isCustom ? Number(rawAmt || 0) : defaultTarget;
              const isExcluded = isCustom && Number(rawAmt) === 0;

              return (
                <div
                  key={row.unit_id}
                  className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-forest-50/40"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-forest-900">{row.house_label}</span>
                      {!row.is_occupied && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-stone-100 text-stone-600 border border-stone-200">
                          Kosong
                        </span>
                      )}
                      {isExcluded ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-100 text-amber-800 font-semibold">
                          Dikecualikan (Rp 0)
                        </span>
                      ) : isCustom ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-blue-100 text-blue-800 font-semibold">
                          Custom ({formatRupiah(effectiveAmt)})
                        </span>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-forest-100 text-forest-700">
                          Default ({formatRupiah(defaultTarget)})
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-forest-500 truncate mt-0.5">
                      {row.occupant_name || '(Belum terdata / kosong)'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap sm:flex-nowrap">
                    <input
                      type="number"
                      min="0"
                      step="1000"
                      className="pv-input py-1.5 text-xs w-32 font-mono"
                      placeholder={`Default (${defaultTarget})`}
                      value={draft.amount}
                      onChange={(e) => setUnitDraft(row.unit_id, { amount: e.target.value })}
                    />
                    <input
                      type="text"
                      className="pv-input py-1.5 text-xs w-36"
                      placeholder="Catatan (opsional)"
                      value={draft.notes}
                      onChange={(e) => setUnitDraft(row.unit_id, { notes: e.target.value })}
                    />
                    <button
                      type="button"
                      onClick={() => setUnitDraft(row.unit_id, { amount: '0', notes: draft.notes || 'Dikecualikan' })}
                      className="px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200"
                      title="Kecualikan rumah ini (Rp 0)"
                    >
                      Rp 0
                    </button>
                    {isCustom && (
                      <button
                        type="button"
                        onClick={() => setUnitDraft(row.unit_id, { amount: '', notes: '' })}
                        className="px-2 py-1.5 rounded-lg text-[11px] text-forest-600 hover:bg-forest-100 border border-forest-200"
                        title="Kembalikan ke target default"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-forest-100">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="pv-btn-ghost py-2 text-xs"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="pv-btn-primary py-2 text-xs"
          >
            {saving ? 'Menyimpan...' : 'Simpan Target per Rumah'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
