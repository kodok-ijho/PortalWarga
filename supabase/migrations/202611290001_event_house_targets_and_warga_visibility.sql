-- =====================================================================
-- Migration: 202611290001_event_house_targets_and_warga_visibility.sql
-- Description:
--   1. Tambah opsi target nominal per rumah dan visibilitas laporan
--      keuangan berjalan event untuk seluruh warga pada public.events.
--   2. Buat tabel public.event_unit_targets untuk penyesuaian atau
--      pengecualian target nominal per rumah.
--   3. Tambah unit_id pada public.non_ipl_incomes + backfill aman.
--   4. Perbarui public.can_view_event_finance agar event yang dibuka
--      untuk warga (aktif/selesai) dapat dibaca secara read-only.
-- =====================================================================

begin;

-- 1. Perluasan tabel public.events
alter table public.events
  add column if not exists has_house_target boolean not null default false,
  add column if not exists house_target_amount numeric(12,2),
  add column if not exists is_finance_viewable_by_warga boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_house_target_amount_nonnegative'
      and conrelid = 'public.events'::regclass
  ) then
    alter table public.events
      add constraint events_house_target_amount_nonnegative
      check (house_target_amount is null or house_target_amount >= 0);
  end if;
end $$;

create index if not exists idx_events_warga_finance_visible
  on public.events(is_finance_viewable_by_warga, status)
  where deleted_at is null;

-- 2. Tabel target per rumah untuk override / pengecualian per unit
create table if not exists public.event_unit_targets (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  unit_id bigint not null references public.units(id) on delete cascade,
  target_amount numeric(12,2) not null check (target_amount >= 0),
  notes text,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, unit_id)
);

create index if not exists idx_event_unit_targets_event_id
  on public.event_unit_targets(event_id);

create index if not exists idx_event_unit_targets_unit_id
  on public.event_unit_targets(unit_id);

drop trigger if exists trg_event_unit_targets_updated on public.event_unit_targets;
create trigger trg_event_unit_targets_updated
before update on public.event_unit_targets
for each row execute function public.touch_event_finance_updated_at();

-- 3. Relasi opsional unit_id pada non_ipl_incomes untuk pencatatan berbasis rumah
alter table public.non_ipl_incomes
  add column if not exists unit_id bigint references public.units(id) on delete set null;

create index if not exists idx_non_ipl_incomes_event_unit
  on public.non_ipl_incomes(event_id, unit_id)
  where deleted_at is null and scope = 'event';

-- Backfill aman unit_id untuk pemasukan event lama yang source_name-nya cocok persis
-- dengan label rumah ("Blok no Nomor" atau suffix " - Blok no Nomor")
with unit_labels as (
  select
    u.id as unit_id,
    lower(btrim(u.block) || ' no ' || btrim(u.unit_number)) as label_no,
    lower(btrim(u.block) || '-' || btrim(u.unit_number)) as label_dash
  from public.units u
  where u.id <> 5
    and coalesce(u.block, '') <> 'Z_DEMO'
    and coalesce(u.unit_number, '') not like '%DEMO_HIDDEN%'
),
matched as (
  select
    i.id as income_id,
    (array_agg(ul.unit_id))[1] as matched_unit_id,
    count(ul.unit_id) as match_count
  from public.non_ipl_incomes i
  join unit_labels ul
    on lower(btrim(i.source_name)) = ul.label_no
    or lower(btrim(i.source_name)) = ul.label_dash
    or lower(btrim(i.source_name)) like ('% - ' || ul.label_no)
    or lower(btrim(i.source_name)) like ('% - ' || ul.label_dash)
  where i.scope = 'event'
    and i.unit_id is null
  group by i.id
  having count(ul.unit_id) = 1
)
update public.non_ipl_incomes i
set unit_id = m.matched_unit_id
from matched m
where i.id = m.income_id
  and i.unit_id is null;

-- 4. Perbarui fungsi RLS can_view_event_finance agar menyertakan event yang dibuka ke warga
create or replace function public.can_view_event_finance(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.events e
    where e.id = p_event_id
      and (
        public.current_role() in ('admin', 'bendahara')
        or exists (
          select 1
          from public.event_members em
          where em.event_id = e.id
            and em.profile_id = public.current_profile_id()
            and em.revoked_at is null
        )
        or (
          e.deleted_at is null
          and e.is_finance_viewable_by_warga = true
          and e.status in ('active', 'completed')
          and exists (
            select 1
            from public.profiles p
            where p.id = public.current_profile_id()
              and p.is_active = true
              and p.approval_status = 'approved'
          )
        )
      )
  );
$$;

revoke all on function public.can_view_event_finance(uuid) from public;
grant execute on function public.can_view_event_finance(uuid) to authenticated;

-- 5. Kebijakan RLS untuk event_unit_targets
alter table public.event_unit_targets enable row level security;

drop policy if exists event_unit_targets_select_scoped on public.event_unit_targets;
create policy event_unit_targets_select_scoped
on public.event_unit_targets for select
using (public.can_view_event_finance(event_id));

drop policy if exists event_unit_targets_insert_manager on public.event_unit_targets;
create policy event_unit_targets_insert_manager
on public.event_unit_targets for insert
with check ((select public.current_role()) in ('admin', 'bendahara'));

drop policy if exists event_unit_targets_update_manager on public.event_unit_targets;
create policy event_unit_targets_update_manager
on public.event_unit_targets for update
using ((select public.current_role()) in ('admin', 'bendahara'))
with check ((select public.current_role()) in ('admin', 'bendahara'));

drop policy if exists event_unit_targets_delete_manager on public.event_unit_targets;
create policy event_unit_targets_delete_manager
on public.event_unit_targets for delete
using ((select public.current_role()) in ('admin', 'bendahara'));

grant select, insert, update, delete on public.event_unit_targets to authenticated;
grant all on public.event_unit_targets to service_role;

commit;
