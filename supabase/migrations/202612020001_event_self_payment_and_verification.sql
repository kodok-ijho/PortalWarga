/*
  Migration:
  202612020001_event_self_payment_and_verification.sql
  1. Enum status & kolom verifikasi/QRIS non_ipl_incomes.
  2. Backfill status transaksi historis.
  3. Trigger integritas verifikasi transfer & QRIS.
  4. Pembaruan RLS self-payment & verifikasi event warga.
*/

begin;

do $$
begin
  if not exists (
    select 1 from pg_type
    where typname = 'income_verification_status'
  ) then
    create type public.income_verification_status as enum (
      'pending_qris',
      'pending_verification',
      'verified',
      'rejected',
      'cancelled',
      'expired',
      'failed'
    );
  end if;
end $$;

alter table public.non_ipl_incomes
  add column if not exists status
    public.income_verification_status
    not null default 'verified',
  add column if not exists verified_by uuid
    references public.profiles(id) on delete set null,
  add column if not exists verified_at timestamptz,
  add column if not exists verification_note text,
  add column if not exists rejection_reason text,
  add column if not exists paid_at timestamptz,
  add column if not exists qris_order_id text,
  add column if not exists qris_reference_no text,
  add column if not exists qris_provider text,
  add column if not exists qris_fee_amount
    numeric(12,2) not null default 0,
  add column if not exists qris_total_amount
    numeric(12,2),
  add column if not exists qris_metadata
    jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'non_ipl_incomes_qris_fee_nonnegative'
      and conrelid = 'public.non_ipl_incomes'::regclass
  ) then
    alter table public.non_ipl_incomes
      add constraint non_ipl_incomes_qris_fee_nonnegative
      check (qris_fee_amount >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'non_ipl_incomes_qris_total_positive'
      and conrelid = 'public.non_ipl_incomes'::regclass
  ) then
    alter table public.non_ipl_incomes
      add constraint non_ipl_incomes_qris_total_positive
      check (
        qris_total_amount is null
        or qris_total_amount > 0
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname =
      'non_ipl_incomes_qris_metadata_is_object'
      and conrelid = 'public.non_ipl_incomes'::regclass
  ) then
    alter table public.non_ipl_incomes
      add constraint
        non_ipl_incomes_qris_metadata_is_object
      check (jsonb_typeof(qris_metadata) = 'object');
  end if;
end $$;

/* Backfill status historis dari tag deskripsi legacy */
update public.non_ipl_incomes
set
  status = case
    when coalesce(description, '')
      like '%[STATUS:rejected]%'
      then 'rejected'::public.income_verification_status
    when coalesce(description, '')
      like '%[STATUS:pending_verification]%'
      then
        'pending_verification'
        ::public.income_verification_status
    else status
  end,
  rejection_reason = case
    when coalesce(description, '')
      like '%[STATUS:rejected]%'
      and (
        rejection_reason is null
        or btrim(rejection_reason) = ''
      )
      then coalesce(
        nullif(
          btrim(
            (regexp_match(
              description,
              '\[REASON:([^\]]+)\]'
            ))[1]
          ),
          ''
        ),
        'Ditolak oleh verifier'
      )
    else rejection_reason
  end,
  paid_at = case
    when status = 'verified'
      and coalesce(description, '')
        not like '%[STATUS:rejected]%'
      and coalesce(description, '')
        not like '%[STATUS:pending_verification]%'
      and paid_at is null
      then coalesce(income_date::timestamptz, created_at)
    else paid_at
  end,
  verified_at = case
    when status = 'verified'
      and coalesce(description, '')
        not like '%[STATUS:rejected]%'
      and coalesce(description, '')
        not like '%[STATUS:pending_verification]%'
      and verified_at is null
      then coalesce(created_at, now())
    else verified_at
  end,
  verified_by = case
    when status = 'verified'
      and coalesce(description, '')
        not like '%[STATUS:rejected]%'
      and coalesce(description, '')
        not like '%[STATUS:pending_verification]%'
      and verified_by is null
      then recorded_by
    else verified_by
  end
where deleted_at is null;

create index if not exists idx_non_ipl_incomes_status_scope
  on public.non_ipl_incomes(
    status, scope, event_id, income_date
  )
  where deleted_at is null;

create unique index if not exists
  uq_non_ipl_incomes_qris_order_id
  on public.non_ipl_incomes(qris_order_id)
  where qris_order_id is not null;

/* Helper RLS: cek unit hunian/milik actor pada profiles (termasuk profil owner dengan email sama) */
create or replace function public.user_owns_or_occupies_unit
  (p_unit_id bigint)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    p_unit_id is not null
    and exists (
      select 1
      from public.profiles actor_p
      where actor_p.id = public.current_profile_id()
        and actor_p.is_active = true
        and actor_p.approval_status = 'approved'
        and (
          actor_p.unit_id = p_unit_id
          or exists (
            select 1
            from public.profiles linked_p
            where linked_p.unit_id = p_unit_id
              and linked_p.approval_status <> 'rejected'
              and (
                linked_p.is_active = true
                or coalesce(
                  linked_p.occupancy_status::text,
                  ''
                ) like 'owner_%'
              )
              and (
                linked_p.id = actor_p.id
                or (
                  nullif(btrim(actor_p.email), '') is not null
                  and lower(btrim(linked_p.email))
                    = lower(btrim(actor_p.email))
                )
              )
          )
        )
    );
$$;

revoke all on function
  public.user_owns_or_occupies_unit(bigint) from public;
grant execute on function
  public.user_owns_or_occupies_unit(bigint)
  to authenticated;

/* Setiap event active otomatis terbuka ke warga; event completed ikuti is_finance_viewable_by_warga */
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
          and (
            e.status = 'active'
            or (
              e.status = 'completed'
              and e.is_finance_viewable_by_warga = true
            )
          )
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

revoke all on function
  public.can_view_event_finance(uuid) from public;
grant execute on function
  public.can_view_event_finance(uuid)
  to authenticated;

/* Trigger integritas verifikasi event & non-IPL */
create or replace function public.validate_non_ipl_income_verification
  ()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  parsed_meta jsonb;
begin
  if jsonb_typeof(new.qris_metadata) = 'string' then
    begin
      parsed_meta := (new.qris_metadata #>> '{}')::jsonb;
    exception
      when invalid_text_representation then
        raise exception using
          errcode = '22023',
          message = 'INCOME_QRIS_METADATA_INVALID_JSON',
          detail = 'Metadata QRIS harus JSON object.';
    end;
    new.qris_metadata := parsed_meta;
  end if;

  if new.qris_metadata is null
     or jsonb_typeof(new.qris_metadata) <> 'object' then
    new.qris_metadata := '{}'::jsonb;
  end if;

  if new.status = 'rejected'
     and (
       new.rejection_reason is null
       or length(btrim(new.rejection_reason)) = 0
     ) then
    raise exception using
      errcode = 'P0001',
      message = 'INCOME_REJECTION_REASON_REQUIRED',
      detail = 'Alasan penolakan wajib diisi.';
  end if;

  if new.payment_method = 'qris'
     and new.status = 'verified'
     and (
       new.qris_order_id is null
       or length(btrim(new.qris_order_id)) = 0
     ) then
    if not (
      tg_op = 'UPDATE'
      and old.qris_order_id is null
      and old.created_at
        < '2026-12-10T00:00:00Z'::timestamptz
    ) then
      raise exception using
        errcode = 'P0001',
        message = 'INCOME_QRIS_ORDER_REQUIRED',
        detail = 'QRIS terverifikasi wajib punya order_id.';
    end if;
  end if;

  if tg_op = 'UPDATE'
     and old.status in (
       'verified', 'cancelled', 'expired', 'failed'
     )
     and new.status in (
       'pending_qris', 'pending_verification'
     ) then
    raise exception using
      errcode = 'P0001',
      message = 'INCOME_TERMINAL_STATUS_IMMUTABLE',
      detail = format(
        'Status %s tidak bisa diubah ke %s.',
        old.status,
        new.status
      );
  end if;

  return new;
end;
$$;

drop trigger if exists
  trg_validate_non_ipl_income_verification
  on public.non_ipl_incomes;
create trigger trg_validate_non_ipl_income_verification
  before insert or update of
    status,
    payment_method,
    rejection_reason,
    qris_order_id,
    qris_metadata
  on public.non_ipl_incomes
  for each row execute function
    public.validate_non_ipl_income_verification();

/* Pembaruan RLS public.non_ipl_incomes */
drop policy if exists non_ipl_incomes_select_scoped
  on public.non_ipl_incomes;
create policy non_ipl_incomes_select_scoped
on public.non_ipl_incomes for select
using (
  deleted_at is null
  and (
    (
      scope = 'general'
      and (
        public.current_role() in ('admin', 'bendahara')
        or recorded_by = public.current_profile_id()
      )
    )
    or (
      scope = 'event'
      and (
        public.current_role() in ('admin', 'bendahara')
        or public.can_manage_event_finance(event_id)
        or exists (
          select 1
          from public.event_members em
          where em.event_id = non_ipl_incomes.event_id
            and em.profile_id = public.current_profile_id()
            and em.revoked_at is null
        )
        or recorded_by = public.current_profile_id()
        or (
          unit_id is not null
          and public.user_owns_or_occupies_unit(unit_id)
          and status in (
            'verified', 'pending_verification', 'pending_qris', 'rejected'
          )
        )
        or (
          public.can_view_event_finance(event_id)
          and status in (
            'verified', 'pending_verification'
          )
        )
      )
    )
  )
);

drop policy if exists non_ipl_incomes_insert_scoped
  on public.non_ipl_incomes;
create policy non_ipl_incomes_insert_scoped
on public.non_ipl_incomes for insert
with check (
  (
    scope = 'general'
    and public.current_role() in ('admin', 'bendahara')
  )
  or (
    scope = 'event'
    and public.can_create_event_finance(event_id)
  )
  or (
    scope = 'event'
    and payment_method in ('bank_transfer', 'cash')
    and status = 'pending_verification'
    and recorded_by = public.current_profile_id()
    and unit_id is not null
    and public.user_owns_or_occupies_unit(unit_id)
    and exists (
      select 1
      from public.events e
      where e.id = event_id
        and e.deleted_at is null
        and e.status = 'active'
    )
    and exists (
      select 1
      from public.profiles p
      where p.id = public.current_profile_id()
        and p.is_active = true
        and p.approval_status = 'approved'
    )
  )
);

commit;

notify pgrst, 'reload schema';
