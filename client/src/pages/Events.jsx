import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import EventUnitTargetsModal from '../components/EventUnitTargetsModal';
import {
  assignEventMember,
  createEvent,
  updateEvent,
  deleteEvent,
  fetchEventMembers,
  fetchEvents,
  fetchMyEventAccess,
  fetchUsers,
  revokeEventMember,
  fetchUnits,
  fetchResidents,
  fetchEventFinanceReport,
  fetchNonIplIncomes,
} from '../services/dataService';
import {
  canManageMasterEvent,
  canSelfPayEvent,
  canVerifyEventIncome,
  formatDateTime,
  formatRupiah,
  hasMinRole,
  isEventOpenToWarga,
} from '../services/dataHelpers';

const EMPTY_FORM = {
  title: '',
  event_code: '',
  event_date: '',
  end_date: '',
  location: '',
  description: '',
  documentation_url: '',
  status: 'draft',
  has_house_target: false,
  house_target_amount: '',
  is_finance_viewable_by_warga: false,
};

const getStatusBadge = (status) => {
  switch (status) {
    case 'active': return 'bg-emerald-100 text-emerald-700';
    case 'completed': return 'bg-blue-100 text-blue-700';
    case 'cancelled': return 'bg-red-100 text-red-600';
    case 'archived': return 'bg-yellow-100 text-yellow-700';
    case 'draft': default: return 'bg-gray-100 text-gray-600';
  }
};

const formatRoleBadge = (role, customTitle) => {
  switch (role) {
    case 'event_leader':
      return {
        label: customTitle ? `👑 Ketua Event (${customTitle})` : '👑 Ketua Event',
        className: 'bg-amber-100 text-amber-800 border-amber-300',
      };
    case 'event_treasurer':
      return {
        label: customTitle ? `💰 Bendahara Event (${customTitle})` : '💰 Bendahara Event',
        className: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      };
    case 'coordinator_member':
    default:
      return {
        label: customTitle ? `👥 ${customTitle}` : '👥 Anggota / Sie Panitia',
        className: 'bg-blue-50 text-blue-700 border-blue-200',
      };
  }
};

export default function Events() {
  const { role, profile, session, isReadOnly } = useAuth();
  const toast = useToast();
  const token = session?.access_token;
  const profileId = profile?.id;
  const isFinanceManager = role === 'admin' || role === 'bendahara';
  const canManageMaster = canManageMasterEvent(role, isReadOnly);
  const isPengurusOrAbove = hasMinRole(role, 'pengurus');
  const isWargaViewer = role === 'warga';

  const [events, setEvents] = useState([]);
  const [access, setAccess] = useState({ events: [], global: {} });
  const [members, setMembers] = useState({});
  const [loadingMembers, setLoadingMembers] = useState({});
  const [expandedEvents, setExpandedEvents] = useState({});
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [memberForm, setMemberForm] = useState({});
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState('all');
  const [editingEvent, setEditingEvent] = useState(null);
  const [pendingCountsByEvent, setPendingCountsByEvent] = useState({});

  // Target modal state
  const [targetModalEvent, setTargetModalEvent] = useState(null);
  const [targetModalUnits, setTargetModalUnits] = useState([]);
  const [targetModalResidents, setTargetModalResidents] = useState([]);
  const [targetModalExisting, setTargetModalExisting] = useState([]);
  const [loadingTargetModal, setLoadingTargetModal] = useState(false);

  const loadMembers = useCallback(async (eventId) => {
    if (!token) return;
    setLoadingMembers((current) => ({ ...current, [eventId]: true }));
    try {
      const rows = await fetchEventMembers(token, eventId);
      setMembers((current) => ({ ...current, [eventId]: rows || [] }));
    } catch (error) {
      console.error(`Gagal mengambil anggota event ${eventId}:`, error);
    } finally {
      setLoadingMembers((current) => ({ ...current, [eventId]: false }));
    }
  }, [token]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [eventRows, accessData] = await Promise.all([
        fetchEvents(token, { role, profileId }),
        fetchMyEventAccess(token, { role, profileId }),
      ]);
      const validEvents = Array.isArray(eventRows) ? eventRows : [];
      setEvents(validEvents);
      setAccess(accessData || { events: [], global: {} });
      setLoading(false);

      const assignedSet = new Set(
        (accessData?.events || [])
          .filter((item) => item.is_assigned || Boolean(item.assignment_role))
          .map((item) => item.event_id)
      );

      // Fetch pending verification counts per event for verifiers (Admin, Bendahara, Event Treasurer)
      const treasurerEventIds = new Set(
        (accessData?.events || [])
          .filter((item) => item.assignment_role === 'event_treasurer' || item.can_manage_finance)
          .map((item) => item.event_id)
      );
      if (isFinanceManager || treasurerEventIds.size > 0) {
        fetchNonIplIncomes(token, { scope: 'event', status: 'pending_verification' })
          .then((pendingRows) => {
            const counts = {};
            (pendingRows || []).forEach((row) => {
              if (!row?.event_id) return;
              if (String(row.status || '') !== 'pending_verification') return;
              if (!isFinanceManager && !treasurerEventIds.has(row.event_id)) return;
              counts[row.event_id] = (counts[row.event_id] || 0) + 1;
            });
            setPendingCountsByEvent(counts);
          })
          .catch(() => setPendingCountsByEvent({}));
      } else {
        setPendingCountsByEvent({});
      }

      // Only prefetch committee members for Pengurus+ (never for warga)
      validEvents.forEach((ev) => {
        if (isPengurusOrAbove && (canManageMaster || isFinanceManager || assignedSet.has(ev.id))) {
          loadMembers(ev.id);
        }
      });
    } catch (error) {
      toast.error(error.message || 'Gagal mengambil data event.');
      setLoading(false);
    }
  }, [profileId, role, toast, token, loadMembers, canManageMaster, isFinanceManager, isPengurusOrAbove]);

  useEffect(() => { load(); }, [load]);

  const loadUsers = useCallback(async () => {
    if (!canManageMaster || !token) return;
    setUsersLoading(true);
    try {
      const userRows = await fetchUsers(token);
      setUsers((userRows || []).filter((user) => user.is_active !== false && user.approval_status !== 'rejected'));
    } catch (error) {
      console.error('Gagal mengambil daftar warga:', error);
    } finally {
      setUsersLoading(false);
    }
  }, [canManageMaster, token]);

  useEffect(() => {
    if (canManageMaster && token) {
      loadUsers();
    }
  }, [canManageMaster, token, loadUsers]);

  const toggleMembers = async (eventId) => {
    const isExpanded = !!expandedEvents[eventId];
    setExpandedEvents((current) => ({ ...current, [eventId]: !isExpanded }));
    if (!isExpanded) {
      if (members[eventId] === undefined && !loadingMembers[eventId]) {
        await loadMembers(eventId);
      }
      if (canManageMaster && users.length === 0 && !usersLoading) {
        loadUsers();
      }
    }
  };

  const openTargetsModal = async (event) => {
    setLoadingTargetModal(true);
    try {
      const [unitsRes, residentsRes, reportRes] = await Promise.all([
        targetModalUnits.length > 0 ? Promise.resolve(targetModalUnits) : fetchUnits(token),
        targetModalResidents.length > 0 ? Promise.resolve(targetModalResidents) : fetchResidents(token),
        fetchEventFinanceReport(token, { eventId: event.id }).catch(() => null),
      ]);
      setTargetModalUnits(Array.isArray(unitsRes) ? unitsRes : []);
      setTargetModalResidents(Array.isArray(residentsRes) ? residentsRes : []);
      setTargetModalExisting(Array.isArray(reportRes?.unitTargets) ? reportRes.unitTargets : []);
      setTargetModalEvent(event);
    } catch (error) {
      toast.error(error.message || 'Gagal memuat data rumah untuk target event.');
    } finally {
      setLoadingTargetModal(false);
    }
  };

  const submitEvent = async (event) => {
    event.preventDefault();
    if (!form.title.trim() || !form.event_code.trim() || !form.event_date) {
      toast.error('Judul, kode, dan tanggal mulai wajib diisi.');
      return;
    }

    let houseTargetAmount = null;
    if (form.has_house_target) {
      const parsed = form.house_target_amount === '' ? 0 : Number(form.house_target_amount);
      if (!Number.isFinite(parsed) || parsed < 0) {
        toast.error('Nominal target default per rumah harus berupa angka >= 0.');
        return;
      }
      houseTargetAmount = parsed;
    }

    try {
      const payload = {
        ...form,
        title: form.title.trim(),
        event_code: form.event_code.trim(),
        end_date: form.end_date || null,
        location: form.location.trim() || null,
        description: form.description.trim() || null,
        documentation_url: form.documentation_url.trim() || null,
        has_house_target: Boolean(form.has_house_target),
        house_target_amount: houseTargetAmount,
        is_finance_viewable_by_warga: Boolean(form.is_finance_viewable_by_warga),
      };

      if (editingEvent) {
        await updateEvent(token, editingEvent.id, payload);
        toast.success('Event berhasil diupdate.');
      } else {
        await createEvent(token, payload);
        toast.success('Event berhasil dibuat. Silakan assign Ketua dan Bendahara Event.');
      }
      setForm(EMPTY_FORM);
      setShowForm(false);
      setEditingEvent(null);
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal menyimpan event.');
    }
  };

  const removeEvent = async (id) => {
    if (!window.confirm('Hapus event ini beserta seluruh datanya?')) return;
    try {
      await deleteEvent(token, id);
      toast.success('Event berhasil dihapus.');
      await load();
    } catch (error) {
      toast.error(error.message || 'Gagal menghapus event.');
    }
  };

  const assign = async (eventId) => {
    const value = memberForm[eventId] || {};
    if (!value.profile_id || !value.assignment_role) {
      toast.error('Pilih profil dan peran panitia.');
      return;
    }
    const currentMembers = (members[eventId] || []).filter((m) => !m.revoked_at);
    if (value.assignment_role === 'event_leader') {
      const existingLeader = currentMembers.find((m) => m.assignment_role === 'event_leader');
      if (existingLeader) {
        const leaderName = existingLeader.profile_name || users.find((u) => u.id === existingLeader.profile_id)?.full_name || 'yang sudah ada';
        toast.error(`Event ini sudah memiliki Ketua aktif (${leaderName}). Cabut penugasan ketua lama terlebih dahulu jika ada pergantian.`);
        return;
      }
    }
    try {
      await assignEventMember(token, {
        event_id: eventId,
        profile_id: value.profile_id,
        assignment_role: value.assignment_role,
        custom_role_title: value.custom_role_title?.trim() || null,
      });
      toast.success('Panitia berhasil ditugaskan.');
      setMemberForm((current) => ({ ...current, [eventId]: {} }));
      await loadMembers(eventId);
    } catch (error) {
      toast.error(error.message || 'Gagal menyimpan penugasan panitia.');
    }
  };

  const revoke = async (eventId, assignmentId) => {
    if (!window.confirm('Cabut penugasan panitia ini?')) return;
    try {
      await revokeEventMember(token, assignmentId);
      toast.success('Penugasan panitia dicabut.');
      await loadMembers(eventId);
    } catch (error) {
      toast.error(error.message || 'Gagal mencabut penugasan.');
    }
  };

  const assignedEventIds = useMemo(
    () => new Set(
      (access.events || [])
        .filter((item) => item.is_assigned || Boolean(item.assignment_role))
        .map((item) => item.event_id)
    ),
    [access.events]
  );

  const filteredEvents = events.filter((e) => {
    if (isWargaViewer && String(e.status || 'active') === 'draft') return false;
    return filterStatus === 'all' || e.status === filterStatus;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-forest-900">
            {isWargaViewer && !canManageMaster ? 'Keuangan Event Warga' : 'Event / Kegiatan'}
          </h1>
          <p className="text-sm text-forest-500">
            {isWargaViewer && !canManageMaster
              ? 'Daftar event yang laporan keuangan berjalannya dibuka untuk seluruh warga.'
              : 'Master event, target iuran per rumah, transparansi warga, dokumentasi, dan kepanitiaan.'}
          </p>
        </div>
        <div className="flex gap-2">
          {!isWargaViewer && (
            <select className="pv-input py-1.5 text-sm" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
              <option value="all">Semua Status</option>
              <option value="draft">Draft</option>
              <option value="active">Aktif</option>
              <option value="completed">Selesai</option>
              <option value="cancelled">Dibatalkan</option>
              <option value="archived">Diarsipkan</option>
            </select>
          )}
          {canManageMaster && (
            <button type="button" className="pv-btn-primary whitespace-nowrap" onClick={() => {
              setForm(EMPTY_FORM);
              setEditingEvent(null);
              setShowForm((value) => !value);
            }}>
              {showForm ? 'Batal' : '+ Buat Event'}
            </button>
          )}
        </div>
      </div>

      {showForm && canManageMaster && (
        <form className="pv-card grid gap-3 p-5 md:grid-cols-2" onSubmit={submitEvent}>
          <div className="md:col-span-2">
            <h2 className="text-base font-bold text-forest-900">{editingEvent ? 'Edit Data Event' : 'Buat Event Baru'}</h2>
            <p className="text-xs text-forest-500">Isi data kegiatan, pengaturan target iuran per rumah, dan visibilitas laporan warga.</p>
          </div>
          <input className="pv-input" placeholder="Judul event *" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
          <input className="pv-input" placeholder="Kode event (contoh: HUT-PV-2026) *" value={form.event_code} onChange={(e) => setForm({ ...form, event_code: e.target.value })} required />
          <label className="text-sm text-forest-700">Tanggal Mulai *<input className="pv-input mt-1" type="datetime-local" value={form.event_date} onChange={(e) => setForm({ ...form, event_date: e.target.value })} required /></label>
          <label className="text-sm text-forest-700">Tanggal Selesai (Opsional)<input className="pv-input mt-1" type="datetime-local" value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} /></label>
          <input className="pv-input" placeholder="Lokasi kegiatan" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
          <select className="pv-input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            <option value="draft">Draft</option>
            <option value="active">Aktif</option>
            <option value="completed">Selesai</option>
            <option value="cancelled">Dibatalkan</option>
            <option value="archived">Diarsipkan (Terkunci)</option>
          </select>
          <input className="pv-input md:col-span-2" placeholder="Link Folder Dokumentasi Kegiatan (Google Drive) - Opsional" value={form.documentation_url} onChange={(e) => setForm({ ...form, documentation_url: e.target.value })} />
          <textarea className="pv-input md:col-span-2" rows="3" placeholder="Deskripsi atau keterangan kegiatan" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />

          {/* Pengaturan Target per Rumah & Transparansi Warga */}
          <div className="md:col-span-2 rounded-xl bg-forest-50/80 border border-forest-200 p-4 space-y-3">
            <p className="text-xs font-bold uppercase tracking-wide text-forest-800">Pengaturan Target &amp; Transparansi Warga</p>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-forest-300 text-gold-600 focus:ring-gold-500"
                checked={Boolean(form.is_finance_viewable_by_warga)}
                onChange={(e) => setForm({ ...form, is_finance_viewable_by_warga: e.target.checked })}
              />
              <div>
                <span className="text-sm font-semibold text-forest-900 block">
                  Buka Laporan Keuangan Setelah Event Selesai
                </span>
                <span className="text-xs text-forest-500">
                  Event berstatus <strong>Aktif</strong> otomatis terbuka untuk warga (laporan berjalan &amp; pembayaran mandiri). Centang opsi ini agar laporan tetap terlihat oleh warga setelah status diubah ke <strong>Selesai</strong>.
                </span>
              </div>
            </label>

            <div className="border-t border-forest-200/70 pt-3 space-y-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-forest-300 text-gold-600 focus:ring-gold-500"
                  checked={Boolean(form.has_house_target)}
                  onChange={(e) => setForm({
                    ...form,
                    has_house_target: e.target.checked,
                    house_target_amount: e.target.checked ? form.house_target_amount : '',
                  })}
                />
                <div>
                  <span className="text-sm font-semibold text-forest-900 block">
                    Gunakan Target Nominal per Rumah
                  </span>
                  <span className="text-xs text-forest-500">
                    Aktifkan jika setiap rumah memiliki target nominal iuran. Anda dapat menetapkan nominal default seragam lalu mengubah/mengecualikan rumah tertentu setelah event tersimpan.
                  </span>
                </div>
              </label>

              {form.has_house_target && (
                <div className="pl-6">
                  <label className="block text-xs font-semibold text-forest-700 mb-1">
                    Nominal Target Default per Rumah (Rp) *
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1000"
                    className="pv-input max-w-xs font-mono"
                    placeholder="Contoh: 150000"
                    value={form.house_target_amount}
                    onChange={(e) => setForm({ ...form, house_target_amount: e.target.value })}
                    required
                  />
                  <p className="text-[11px] text-forest-500 mt-1">
                    Isi <strong>0</strong> jika target akan diisi manual per rumah lewat tombol &ldquo;Atur Target Rumah&rdquo;.
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="flex gap-2 md:col-span-2">
            <button className="pv-btn-primary" type="submit">Simpan Event</button>
            <button className="pv-btn-ghost" type="button" onClick={() => { setShowForm(false); setEditingEvent(null); }}>Batal</button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="pv-card p-8 flex flex-col items-center justify-center text-sm text-forest-500">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-gold-500 border-t-transparent mb-4"></div>
          Memuat data event...
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="pv-card p-8 text-center text-sm text-forest-500">
          {isWargaViewer && !canManageMaster
            ? 'Belum ada laporan keuangan event yang dibuka untuk warga saat ini.'
            : 'Tidak ada event yang sesuai dengan filter.'}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredEvents.map((event) => {
            const accessItem = (access.events || []).find((item) => item.event_id === event.id);
            const isAssigned = assignedEventIds.has(event.id);
            const isEventTreasurer = accessItem?.assignment_role === 'event_treasurer';
            const canSelfPay = canSelfPayEvent(role, event, {
              assignmentRole: accessItem?.assignment_role || null,
              isReadOnly,
            });
            const canVerifyThisEvent = canVerifyEventIncome(role, accessItem?.assignment_role || null, {
              isReadOnly,
            });
            const pendingCountForEvent = canVerifyThisEvent ? (pendingCountsByEvent[event.id] || 0) : 0;
            const canManage = canManageMaster || isAssigned;
            // Kelola Panitia & status Ketua/Bendahara hanya untuk Pengurus ke atas sampai Admin
            const showCommitteeInfo = isPengurusOrAbove && (canManageMaster || isFinanceManager || isAssigned);
            const eventMembers = (members[event.id] || []).filter((m) => !m.revoked_at);
            const leader = eventMembers.find((m) => m.assignment_role === 'event_leader');
            const treasurers = eventMembers.filter((m) => m.assignment_role === 'event_treasurer');
            const leaderName = leader ? (leader.profile_name || users.find((u) => u.id === leader.profile_id)?.full_name || 'Terisi') : null;
            const treasurerNames = treasurers.map((t) => t.profile_name || users.find((u) => u.id === t.profile_id)?.full_name || 'Terisi');
            const isMembersLoading = showCommitteeInfo && (loadingMembers[event.id] || members[event.id] === undefined);

            return (
              <article key={event.id} className="pv-card flex flex-col justify-between p-5">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-gold-700">{event.event_code}</p>
                      <h2 className="mt-1 text-lg font-bold text-forest-900">
                        {event.title}
                        {event.status === 'archived' && <span className="ml-2 text-xs font-normal text-yellow-700 bg-yellow-100 px-2 py-0.5 rounded">(Diarsipkan)</span>}
                      </h2>
                    </div>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold uppercase ${getStatusBadge(event.status)}`}>{event.status}</span>
                  </div>

                  <p className="mt-3 text-sm text-forest-600">
                    📅 {formatDateTime(event.event_date)}{event.location ? ` · 📍 ${event.location}` : ''}
                  </p>

                  {event.description && <p className="mt-2 text-sm text-forest-500">{event.description}</p>}

                  {/* Target & Warga Visibility Badges */}
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    {event.has_house_target ? (
                      <span className="px-2.5 py-0.5 rounded-full border bg-gold-50 text-gold-800 border-gold-200 font-semibold">
                        🎯 Target/Rumah: {formatRupiah(event.house_target_amount || 0)}
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full border bg-sky-50 text-sky-700 border-sky-200 font-medium">
                        📊 Tanpa Target Nominal
                      </span>
                    )}

                    {showCommitteeInfo && (
                      isEventOpenToWarga(event) ? (
                        <span className="px-2.5 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200 font-semibold">
                          🌐 Terbuka ke Warga
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full border bg-stone-100 text-stone-600 border-stone-200 font-medium">
                          🔒 Internal Panitia
                        </span>
                      )
                    )}
                    {pendingCountForEvent > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full border bg-amber-100 text-amber-800 border-amber-300 font-bold">
                        ⏳ {pendingCountForEvent} Menunggu Verifikasi
                      </span>
                    )}
                  </div>

                  {/* Documentation Link Preview */}
                  {event.documentation_url && (
                    <div className="mt-3 flex items-center gap-2">
                      <a
                        href={event.documentation_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 bg-blue-50 px-2.5 py-1 rounded-md border border-blue-200"
                      >
                        <span>📁</span> Buka Folder Dokumentasi Kegiatan
                      </a>
                    </div>
                  )}

                  {/* Committee status highlights (only for staff/panitia) */}
                  {showCommitteeInfo && (
                    <div className="mt-3 flex flex-wrap gap-2 text-xs">
                      {isMembersLoading ? (
                        <>
                          <span className="px-2 py-0.5 rounded border bg-forest-50 text-forest-600 border-forest-200">
                            👑 Ketua: <span className="text-forest-400 italic">Memuat...</span>
                          </span>
                          <span className="px-2 py-0.5 rounded border bg-forest-50 text-forest-600 border-forest-200">
                            💰 Bendahara: <span className="text-forest-400 italic">Memuat...</span>
                          </span>
                        </>
                      ) : (
                        <>
                          <span className={`px-2 py-0.5 rounded border ${leader ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                            {leader ? `👑 Ketua: ${leaderName}` : '⚠️ Ketua belum di-assign'}
                          </span>
                          <span className={`px-2 py-0.5 rounded border ${treasurers.length > 0 ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                            {treasurers.length > 0 ? `💰 Bendahara: ${treasurerNames.join(', ')}` : '⚠️ Bendahara belum di-assign'}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-4 border-t border-forest-100">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link className="pv-btn-primary py-1.5 text-xs" to={`/events/${event.id}`}>
                      {showCommitteeInfo || isEventTreasurer ? 'Lihat Keuangan' : 'Lihat Keuangan Berjalan'}
                    </Link>
                    {canSelfPay && (
                      <Link
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors"
                        to={`/events/${event.id}?action=pay`}
                      >
                        💳 Bayar Event
                      </Link>
                    )}
                    {showCommitteeInfo && (
                      <button type="button" className="pv-btn-ghost py-1.5 text-xs" onClick={() => toggleMembers(event.id)}>
                        {expandedEvents[event.id] ? 'Tutup Panitia' : 'Kelola Panitia'}
                      </button>
                    )}
                    {canManageMaster && event.has_house_target && (
                      <button
                        type="button"
                        disabled={loadingTargetModal}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-gold-50 hover:bg-gold-100 text-gold-800 border border-gold-200 disabled:opacity-50"
                        onClick={() => openTargetsModal(event)}
                      >
                        {loadingTargetModal ? 'Memuat...' : '🎯 Atur Target Rumah'}
                      </button>
                    )}
                    {canManageMaster && (
                      <div className="ml-auto flex items-center gap-2">
                        <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => {
                          setEditingEvent(event);
                          const toInputDate = (dStr) => {
                            if (!dStr) return '';
                            const d = new Date(dStr);
                            if (Number.isNaN(d.getTime())) return '';
                            const pad = (n) => String(n).padStart(2, '0');
                            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
                          };
                          setForm({
                            title: event.title || '',
                            event_code: event.event_code || '',
                            event_date: toInputDate(event.event_date),
                            end_date: toInputDate(event.end_date),
                            location: event.location || '',
                            description: event.description || '',
                            documentation_url: event.documentation_url || '',
                            status: event.status || 'draft',
                            has_house_target: Boolean(event.has_house_target),
                            house_target_amount: event.house_target_amount != null ? String(event.house_target_amount) : '',
                            is_finance_viewable_by_warga: Boolean(event.is_finance_viewable_by_warga),
                          });
                          setShowForm(true);
                        }}>Edit</button>
                        <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => removeEvent(event.id)}>Hapus</button>
                      </div>
                    )}
                  </div>

                  {/* Panel Pengelolaan Anggota / Panitia */}
                  {showCommitteeInfo && expandedEvents[event.id] && (
                    <div className="mt-4 rounded-xl bg-forest-50 p-4 border border-forest-200">
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-xs font-bold uppercase tracking-wide text-forest-800">Susunan Kepanitiaan Event</p>
                        <span className="text-xs text-forest-500">
                          {isMembersLoading ? 'Memuat...' : `${eventMembers.length} Panitia Aktif`}
                        </span>
                      </div>

                      {isMembersLoading ? (
                        <div className="py-4 text-center text-xs text-forest-500 flex items-center justify-center gap-2">
                          <div className="h-4 w-4 animate-spin rounded-full border-2 border-forest-500 border-t-transparent"></div>
                          Memuat susunan panitia...
                        </div>
                      ) : eventMembers.length === 0 ? (
                        <p className="text-xs text-forest-400 italic py-2">Belum ada panitia yang ditugaskan. Ketua dan Bendahara Event wajib diisi.</p>
                      ) : (
                        <div className="space-y-2 mb-4">
                          {eventMembers.map((member) => {
                            const badge = formatRoleBadge(member.assignment_role, member.custom_role_title);
                            const memberName = member.profile_name || users.find((u) => u.id === member.profile_id)?.full_name || member.profile_id;
                            return (
                              <div key={member.id} className="flex items-center justify-between gap-2 p-2 bg-white rounded-lg border border-forest-100 text-sm">
                                <div>
                                  <span className="font-semibold text-forest-900">{memberName}</span>
                                  <span className={`ml-2 inline-block px-2 py-0.5 rounded text-xs border ${badge.className}`}>
                                    {badge.label}
                                  </span>
                                </div>
                                {canManageMaster && (
                                  <button type="button" className="text-xs text-red-600 hover:underline px-2 py-1" onClick={() => revoke(event.id, member.id)}>
                                    Cabut
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {canManageMaster && (
                        <div className="mt-3 pt-3 border-t border-forest-200/60">
                          <p className="text-xs font-semibold text-forest-700 mb-2">+ Tugaskan Panitia Baru</p>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <select
                              className="pv-input text-xs"
                              value={memberForm[event.id]?.profile_id || ''}
                              onChange={(e) => setMemberForm({ ...memberForm, [event.id]: { ...memberForm[event.id], profile_id: e.target.value } })}
                              disabled={usersLoading && users.length === 0}
                            >
                              <option value="">
                                {usersLoading && users.length === 0
                                  ? '⏳ Memuat daftar warga...'
                                  : 'Pilih warga / profil aktif *'}
                              </option>
                              {users.map((user) => <option key={user.id} value={user.id}>{user.full_name || user.email}</option>)}
                            </select>

                            <select
                              className="pv-input text-xs"
                              value={memberForm[event.id]?.assignment_role || ''}
                              onChange={(e) => setMemberForm({ ...memberForm, [event.id]: { ...memberForm[event.id], assignment_role: e.target.value } })}
                            >
                              <option value="">Pilih Peran *</option>
                              <option value="event_leader">👑 Ketua Event (Mandatory)</option>
                              <option value="event_treasurer">💰 Bendahara Event (Mandatory)</option>
                              <option value="coordinator_member">👥 Anggota / Sie Panitia (Optional)</option>
                            </select>

                            <input
                              className="pv-input text-xs sm:col-span-2"
                              placeholder="Nama Sie / Keterangan Jabatan (Opsional, contoh: Sie Konsumsi, Sie Perlengkapan)"
                              value={memberForm[event.id]?.custom_role_title || ''}
                              onChange={(e) => setMemberForm({ ...memberForm, [event.id]: { ...memberForm[event.id], custom_role_title: e.target.value } })}
                            />

                            <button
                              type="button"
                              className="pv-btn-primary py-1.5 text-xs sm:col-span-2 disabled:opacity-50"
                              onClick={() => assign(event.id)}
                              disabled={usersLoading && users.length === 0}
                            >
                              {usersLoading && users.length === 0 ? 'Memuat Warga...' : 'Simpan Penugasan Panitia'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {!canManageMaster && isPengurusOrAbove && canManage && (
                    <p className="mt-3 text-xs text-forest-500">Akses Anda: {isFinanceManager ? 'Pengelola Keuangan Global' : 'Panitia Event Terdaftar'}.</p>
                  )}
                  {!isPengurusOrAbove && isEventTreasurer && (
                    <p className="mt-3 text-xs text-emerald-700 font-medium">Akses Anda: Bendahara Event.</p>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <EventUnitTargetsModal
        open={Boolean(targetModalEvent)}
        onClose={() => setTargetModalEvent(null)}
        event={targetModalEvent}
        token={token}
        units={targetModalUnits}
        residents={targetModalResidents}
        existingTargets={targetModalExisting}
        onSaved={load}
      />
    </div>
  );
}
