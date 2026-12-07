# Event Finance API Contract

> Status: local contract for the event finance feature. Do not publish n8n workflows from this document without staging validation.
>
> Scope: event master, event assignment, non-IPL income, event-aware expenses, event finance report.

## Guardrails

- All endpoints are `POST` under `/portal-v1`.
- All endpoints are protected by App JWT and must reload the actor profile from Supabase.
- Frontend capability is UX only. Backend checks global role and active `event_members` assignment on every request.
- Event roles stay assignment-scoped. Do not add `event_treasurer` or `coordinator_member` to the global `user_role` enum.
- Delete means soft delete for events, incomes, and expenses.
- Existing IPL, QRIS, Midtrans, bills, payments, RSVP, and legacy expense payloads must remain compatible.

## Standard Response

Success:

```json
{
  "ok": true,
  "data": {},
  "error": null,
  "meta": {
    "request_id": "req_123",
    "timestamp": "2026-08-01T00:00:00.000Z"
  }
}
```

Error:

```json
{
  "ok": false,
  "data": null,
  "error": {
    "code": "FORBIDDEN",
    "message": "Akun tidak memiliki akses ke event ini.",
    "details": {}
  },
  "meta": {
    "request_id": "req_123",
    "timestamp": "2026-08-01T00:00:00.000Z"
  }
}
```

## Endpoint Registry

| Workflow | Route | Minimum server-side permission | Data key |
| --- | --- | --- | --- |
| `PV API - Events List` | `/events/list` | Admin/Bendahara all, assigned users scoped, approved warga automatically on every `active` event and `completed` event when `is_finance_viewable_by_warga = true` | `events` |
| `PV API - Events Detail` | `/events/detail` | Same as list | `event` |
| `PV API - Events Create` | `/events/create` | Admin / Bendahara | `event` |
| `PV API - Events Update` | `/events/update` | Admin / Bendahara | `event` |
| `PV API - Events Delete` | `/events/delete` | Admin / Bendahara | `event` |
| `PV API - Event Targets Upsert` | `/events/targets/upsert` | Admin / Bendahara | `targets` |
| `PV API - Event Members List` | `/events/members/list` | Admin/Bendahara all, assigned users self/event scoped | `members` |
| `PV API - Event Members Assign` | `/events/members/assign` | Admin / Bendahara | `member` |
| `PV API - Event Members Revoke` | `/events/members/revoke` | Admin / Bendahara | `member` |
| `PV API - Events My Access` | `/events/my-access` | Any approved active user | `global`, `events` |
| `PV API - Incomes List` | `/incomes/list` | Admin/Bendahara general and all events, assigned event users scoped, approved users own submissions | `incomes` |
| `PV API - Incomes Create` | `/incomes/create` | Admin/Bendahara general & all events (auto-verified); assigned `event_treasurer` own active/completed event (auto-verified); approved warga/pengurus self-report `bank_transfer` (to BCA `1673206291` a/n Dhani Yudhiantoro) or `cash` + handover proof on any `active` event (`pending_verification`); QRIS rejected here (must use DOKU QRIS checkout) | `income` |
| `PV API - Incomes Verify` | `/incomes/verify` | Admin/Bendahara all scopes; assigned `event_treasurer` own active/completed event (`pending_verification` -> `verified` or `rejected` with reason) | `income` |
| `PV API - Incomes Update` | `/incomes/update` | Same as verify; source and target event must both be authorized; cannot mutate verified QRIS amounts | `income` |
| `PV API - Incomes Delete` | `/incomes/delete` | Same as update | `income` |
| `PV API - Reports Event Finance` | `/reports/event-finance` | Admin/Bendahara all, assigned users scoped read, approved warga automatically on every `active` event and `completed` event when `is_finance_viewable_by_warga = true` | `report` |

Extended QRIS routes supporting `scope = 'event'`:

| Workflow | Route | Behavior for `scope = 'event'` | Data key |
| --- | --- | --- | --- |
| `PV API - Payments QRIS Create DOKU` | `/payments/qris/doku/create` | Any approved active user on any `active` event; inserts `non_ipl_incomes` with `status = 'pending_qris'`, `qris_fee_amount = ceil(amount * 0.0075)`, `qris_total_amount = amount + fee` | `parent_order_id`, `qr_content`, `income_id` |
| `PV API - Payments QRIS Status DOKU` | `/payments/qris/doku/inquiry` | Queries DOKU server-to-server for `EVT-QRIS-*`; auto-verifies `non_ipl_incomes` (`status = 'verified'`, `verified_by = null`) when paid | `transaction_status`, `income` |
| `PV API - Payments QRIS DOKU Webhook` | `/payments/qris/doku/webhook` | Receives DOKU callback for `EVT-QRIS-*`, verifies via DOKU inquiry, and atomically verifies `non_ipl_incomes` (`status = 'verified'`) | `accepted` |
| `PV API - Payments Cancel` | `/payments/cancel` | Cancels `pending_qris`, `pending_verification`, or `rejected` event income (`status = 'cancelled'`) by submitter, household unit owner/occupant, or Bendahara/Admin | `income_id`, `status` |

Existing routes to extend carefully:

| Existing workflow | Required additive behavior |
| --- | --- |
| `PV API - Expenses List` | Accept optional `scope`, `event_id`, `from`, `to`, and exclude `deleted_at` by default. No filter must preserve legacy general behavior. |
| `PV API - Expenses Create` | Existing payload without `scope/event_id` remains general. Event payload requires event finance write permission. |
| `PV API - Expenses Update` | Existing payload remains compatible. Moving event scope requires permission on both previous and next scope. |
| `PV API - Expenses Delete` | Soft delete by setting `deleted_at/deleted_by`; do not hard delete financial records. |
| `PV API - Reports Running Balance` | Add separated totals for IPL income, non-IPL general income, event income, general expenses, event expenses. |
| `PV API - Reports Monthly Finance` | Add separated event/non-IPL breakdown without changing legacy fields consumed by existing Reports UI. |

## Request Payloads

`/events/list`

```json
{
  "status": "active",
  "include_deleted": false
}
```

`/events/create` and `/events/update`

```json
{
  "event_id": "uuid-for-update-only",
  "event_code": "HUT-PV-2026",
  "title": "HUT Palm Village 2026",
  "description": "Kegiatan warga",
  "event_date": "2026-08-17T00:00:00.000Z",
  "end_date": "2026-08-17T12:00:00.000Z",
  "location": "Club House",
  "status": "active",
  "documentation_url": "https://drive.google.com/drive/folders/xyz123",
  "has_house_target": true,
  "house_target_amount": 150000,
  "is_finance_viewable_by_warga": true
}
```

`/events/targets/upsert`

```json
{
  "event_id": "uuid",
  "targets": [
    {
      "unit_id": 12,
      "target_amount": 0,
      "notes": "Rumah kosong"
    },
    {
      "unit_id": 15,
      "target_amount": null
    }
  ]
}
```
*Note: `target_amount === null` removes the per-unit override so the unit falls back to `events.house_target_amount`.*

`/events/members/assign`

```json
{
  "event_id": "uuid",
  "profile_id": "uuid",
  "assignment_role": "event_leader",
  "custom_role_title": "Ketua Pelaksana"
}
```
*Note: `assignment_role` supports `event_leader` (Ketua Event - mandatory), `event_treasurer` (Bendahara Event - mandatory), and `coordinator_member` (Sie / Anggota Panitia - optional with custom_role_title).*

`/incomes/create` and `/incomes/update`

```json
{
  "income_id": "uuid-for-update-only",
  "income_date": "2026-08-01",
  "scope": "event",
  "event_id": "uuid",
  "unit_id": 12,
  "category": "Sponsor",
  "source_name": "Sponsor A",
  "amount": 1500000,
  "payment_method": "bank_transfer",
  "reference_number": "TRX-001",
  "description": "Sponsor acara"
}
```

`/incomes/verify`

```json
{
  "income_id": "uuid",
  "decision": "approve",
  "note": "Mutasi bank sesuai",
  "reason": ""
}
```
*Note: `decision` must be `"approve"` or `"reject"`. When `"reject"`, `reason` is required and cannot be blank.*

`/payments/qris/doku/create` (for `scope = "event"`)

```json
{
  "scope": "event",
  "event_id": "uuid",
  "unit_id": 12,
  "income_date": "2026-08-01",
  "category": "Iuran Event",
  "source_name": "Siti Rahayu - A no 02",
  "amount": 150000,
  "description": "Pembayaran event via QRIS",
  "provider": "doku"
}
```

`/reports/event-finance`

```json
{
  "event_id": "uuid",
  "from": "2026-08-01",
  "to": "2026-08-31",
  "category": "Sponsor"
}
```

## Validation Rules

- `event_id` must be a UUID and must reference an event with `deleted_at is null`.
- New income/expense transactions are rejected for `cancelled` or `archived` events.
- Warga and pengurus self-payment (`bank_transfer`, `cash`, or `qris`) is automatically allowed when event status is `active` and `unit_id` belongs to the actor's accessible units.
- Event bank transfers target **Bank BCA 1673206291 a/n Dhani Yudhiantoro** (separate from the regular IPL account).
- Manual `bank_transfer` and `cash` submitted by non-verifiers (not `admin`, `bendahara`, or active `event_treasurer` of that event) always require a receipt/handover proof photo and enter `pending_verification`.
- Completed events follow `is_finance_viewable_by_warga` for read-only transparency after event completion (`draft`/`cancelled`/`archived` stay hidden from residents).
- Manual reports (`cash`, `bank_transfer`, `other`) submitted by `admin`, `bendahara`, or active `event_treasurer` of that event are automatically saved as `verified`.
- QRIS payments (`payment_method = 'qris'`) must be initiated via `/payments/qris/doku/create` (cannot be inserted directly via `/incomes/create`), start as `pending_qris`, and only become `verified` via server-side DOKU webhook/inquiry.
- `amount` must be positive.
- `scope = general` requires `event_id = null`.
- `scope = event` requires `event_id`.
- `category`, `source_name`, and `description` must not be blank.
- Upload endpoints keep the current JPG/PNG and 2 MB limits.
- Audit metadata must not include App JWT, provider credentials, or file binary content.

## Audit Actions

Required mutation audit actions:

- `event.create`, `event.update`, `event.delete`
- `event_target.upsert`
- `event_member.assign`, `event_member.revoke`
- `income.create`, `income.update`, `income.delete`, `income.verify`, `income.reject`, `income.qris_verified`, `income.cancel`
- `expense.create`, `expense.update`, `expense.delete`

Financial/admin mutation workflows should fail closed if the audit insert fails.

## Implementation Status

- Local schema migration exists: `supabase/migrations/202608010001_event_finance_foundation.sql`.
- Frontend service/UI contracts exist for the routes above.
- Production n8n workflow source for these event endpoints is not present in this repository yet.
- Do not mark API tasks complete until workflows are created, published in the intended environment, and negative tests pass.
