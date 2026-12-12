# Kanjō M2 contract: the floor

Binding for every M2 package (B1–B8). The plan is `/Users/anuj/.claude/plans/the-whole-app-seems-cosmic-star.md`
(section "M2: the floor"); this file freezes the shared names, shapes and file ownership so packages can run in
parallel. If a package needs to change anything here, it stops and says so in its report; the lead decides.

Everything in the M1 contract (`2026-12-06-platform-contract.md`) still holds: ₹ in integer paise (`*_kobo` columns,
`Kobo` type), IST business days (06:00 start, 11:00 lock), `money_text()`, `formatRupees`, the brand constants
(`PRODUCT_NAME`, never a literal "Kanjō" in code), refusal messages without a final full stop, server-only definer
functions (`p_by`), RLS select-only through `has_role` / `has_duty`, tests 22 and 28 kept passing.

## 1. Order and owners

| Package               | Builds                                                              | Starts after                                    |
| --------------------- | ------------------------------------------------------------------- | ----------------------------------------------- |
| B0 contract           | this file (lead)                                                    | —                                               |
| B0 code               | the shared files everyone would touch (§9)                          | this file                                       |
| B1 floor schema       | migration 1, DB test 29, seed                                       | this file (beside B0 code)                      |
| B2 floor flow         | migration 2, DB tests 30 and 31                                     | B1 reviewed                                     |
| B3 money side         | migration 3, DB test 32, core posting/pos, close and Today          | B1 reviewed (beside B2)                         |
| B4 live updates       | `server/live.ts`, `lib/use-live.ts`, `server/feed.ts`, package.json | B0 code reviewed                                |
| B5 menu and tables    | `/menu`, `/tables`, `/table-bills`, QR sheet                        | B1 and B4 reviewed (same agent as B4, after it) |
| B6 guest pages        | `/t/[token]`                                                        | B1 reviewed, B0 code reviewed                   |
| B7 floor and stations | `/floor`, `/station`, alerts                                        | B1 reviewed, B0 code reviewed                   |
| B8 tests              | scenarios, browser, simulator, core property test                   | B2–B7 reviewed                                  |

B2–B7 run in parallel in the same worktree, each only in its own files (§10). Builders never commit, stash or switch
branches, and never run test suites (light checks only: `tsc`, migrations loaded into a throwaway Postgres 17).

## 2. Rules every package follows (from the plan)

- Floor screens and functions exist only for outlets with `sales_source = 'tables'`; anything else refuses
  ("this outlet doesn't run tables") and a `pos_report` outlet's table code answers 404.
- Status lives on each order line, one unit per line (screens group identical lines). A **ticket** is one order at
  one station; Start and Ready act on a whole ticket.
- **Bill maths exists only in SQL**, in `bill_totals(visit)` (§4). Totals are snapshotted on the visit at payment.
- **GST invoice:** each paid bill gets the next number in its outlet's series for the financial year (April–March),
  no gaps, no repeats; the bill shows the business's legal name, GSTIN, address, SAC 996331, taxable value, CGST and
  SGST.
- A visit's day is fixed when it opens: `tables_day(outlet, now)`.
- **The cash count is the night's cut-off**: the sales report can be rebuilt until the count; the count and the close
  are refused while any table of that day is open or a paid bill is missing from the latest report; after the count,
  new tables (and their cash) belong to the next day.
- **Every guest order waits for a waiter.** A phone joins the visit when one of its orders is accepted; until then it
  sees only its own orders. Waiter-placed orders go straight to the stations.
- Payment needs: no orders waiting, no void or discount waiting, every live dish served, amounts exactly equal to the
  total, and the bill unchanged since it was shown (`p_rev`). A tip can ride on each part of a split; cash change is
  computed. UPI counts with transfers. Reopening (managers, until the count) reverses payments; nothing is deleted.
- Dish name, price, preparation time and station are copied from the menu at order time, never taken from the phone.

## 3. Migrations and database tests

| File                                                                       | Owner                                                     |
| -------------------------------------------------------------------------- | --------------------------------------------------------- |
| `supabase/migrations/20261207000001_floor_schema.sql`                      | B1                                                        |
| `supabase/migrations/20261207000002_floor_flow.sql`                        | B2                                                        |
| `supabase/migrations/20261207000003_floor_close.sql`                       | B3                                                        |
| `supabase/migrations/20261207000004_remove_slack.sql`                      | S (Slack removed from Kanjō, owner's decision 2026-12-06) |
| `supabase/tests/29_floor_schema.sql`                                       | B1                                                        |
| `supabase/tests/30_floor_flow.sql`, `supabase/tests/31_floor_invoices.sql` | B2                                                        |
| `supabase/tests/32_floor_close.sql`                                        | B3                                                        |

Ruling (pre-flight): each database package writes its own DB tests (the plan listed them under B8, which starts
last); B8 owns scenarios, browser, simulator and the core property test.

Two existing test files change with the floor, by fixed owners: `supabase/tests/23_tenancy.sql` (it requires
business B to have a row in every table with row-level security, so B1 adds business B rows for each floor table) and
`supabase/tests/22_function_access.sql` (B1 adds to its first block's allowlist only a read helper that row-level
security policies call, if it creates one; B8 adds the floor functions the app calls to its second block, after
B5–B7).

B2 and B3 may need a small change to a B1 object: they make it in their own migration (`create or replace`, same
signature), never by editing B1's file after B1's review.

## 4. Schema (B1)

Ids: `uuid default gen_random_uuid()` for stations, categories, dishes, tables and visits; `bigint generated always as
identity` for orders, lines, tickets, voids, discounts and payments. Every row carries `outlet_id` (directly or through
its visit) so RLS and tenancy tests can follow it. `created_at timestamptz not null default now()` on every table.

**Secret columns** (`live_key`, `menu_key`, `token`) are never readable by `authenticated` (column grants) and are
read only by server code with the service key, after its own gate check. Keys are `encode(gen_random_bytes(16),
'hex')`; table tokens are 16 random bytes in base64url without padding (22 characters).

| Table                                   | Columns (all `not null` unless marked null)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `floor_settings` (one per floor outlet) | `outlet_id` pk → outlets, `guest_ordering boolean default true`, `brand_colour text null` (`#rrggbb`), `logo_path text null`, `invoice_code text` (1–3 of A–Z/0–9, unique within the business), `live_key text`, `menu_key text`, `rev bigint default 0`, `menu_rev bigint default 0`                                                                                                                                                                                                                                                                                                                                           |
| `stations`                              | `id`, `outlet_id`, `name` (1–40, unique per outlet ignoring case), `kind text` (`kitchen` / `bar`), `sort int default 0`, `active boolean default true`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `menu_categories`                       | `id`, `outlet_id`, `name` (1–60, unique per outlet ignoring case), `sort`, `active`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `dishes`                                | `id`, `outlet_id`, `category_id`, `name` (1–80), `description text null` (≤300), `price_kobo bigint` (>0), `prep_minutes int` (0–240; 0 = no preparation, skips the stations), `station_id uuid null` (required when `prep_minutes > 0`), `diet text null` (`veg` / `non_veg` / `egg`), `photo_path text null`, `available boolean default true`, `active boolean default true`, `sort`                                                                                                                                                                                                                                         |
| `dining_tables`                         | `id`, `outlet_id`, `label` (1–20, unique per outlet ignoring case), `seats int null` (1–50), `token text unique` (secret), `active`, `sort`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `visits`                                | `id`, `outlet_id`, `table_id`, `business_date date`, `status text` (`open` / `paid` / `empty`), `covers int null` (1–99), `opened_by uuid null`, `bill_asked_at null`, `paid_at null`, `paid_by uuid null`, `invoice_fy text null` (`2026-27`), `invoice_seq int null`, `invoice_no text null`, snapshot at payment: `dishes_kobo`, `discounts_kobo`, `service_kobo`, `cgst_kobo`, `sgst_kobo`, `total_kobo`, `tips_kobo` (all `bigint null`), `reopened_count int default 0`, `live_key text` (secret), `rev bigint default 0`. One open visit per table (partial unique index); `(outlet_id, invoice_fy, invoice_seq)` unique |
| `invoice_series`                        | `outlet_id`, `fy text`, `next_seq int`; pk `(outlet_id, fy)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `visit_devices`                         | a guest phone at a table: `device_id uuid`, `table_id`, `visit_id uuid null` (set when one of its orders is accepted), `live_key text` (secret), `last_ip inet null`, `last_seen`; B1 chooses the key so a phone can be at a new visit of the same table later. The row is made by the phone's first order (`place_guest_order`); reading the guest page writes nothing (fix wave, L-I2)                                                                                                                                                                                                                                        |
| `table_orders`                          | `id`, `outlet_id`, `table_id`, `visit_id uuid null` (null while a guest order from an unjoined phone waits), `source text` (`guest` / `staff`), `device_id uuid null`, `placed_by uuid null`, `status text` (`waiting` / `accepted` / `declined` / `cancelled`), `note text null` (≤200), `ip inet null`, `decided_by uuid null`, `decided_at null`, `decline_reason text null`, `idem_key uuid null unique`                                                                                                                                                                                                                    |
| `table_order_lines`                     | `id`, `order_id`, `outlet_id`, `visit_id uuid null`, `dish_id`, copied `name`, `price_kobo`, `prep_minutes`, `station_id null`, `note text null` (≤120), `status text` (`waiting` / `new` / `preparing` / `ready` / `served` / `cancelled` / `voided`), `ticket_id bigint null`, `started_at`, `ready_at`, `served_at`, `served_by` (null until then), `cancel_reason text null`                                                                                                                                                                                                                                                |
| `station_tickets`                       | `id`, `outlet_id`, `order_id`, `station_id`, `status text` (`new` / `preparing` / `ready` / `served`), `started_at`, `started_by`, `ready_at`, `ready_by` (null until then), `due_at timestamptz null` (start + the longest `prep_minutes` on it)                                                                                                                                                                                                                                                                                                                                                                               |
| `line_voids`                            | `id`, `line_id`, `visit_id`, `requested_by`, `reason` (3–200), `status` (`requested` / `approved` / `refused`), `decided_by null`, `decided_at null`, `note null`                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `bill_discounts`                        | `id`, `visit_id`, `line_id bigint null` (null = on the whole bill), `amount_kobo` (>0), `reason` (3–200), `requested_by`, `status` (`requested` / `approved` / `refused`), `needs_owner boolean`, `decided_by null`, `decided_at null`, `note null`                                                                                                                                                                                                                                                                                                                                                                             |
| `bill_payments`                         | `id`, `visit_id`, `outlet_id`, `method text` (`cash` / `card` / `upi_transfer`), `amount_kobo` (>0, toward the bill, tip excluded), `tip_kobo` (≥0), `tendered_kobo null`, `change_kobo null` (cash only), `taken_by`, `taken_at`, `payment_key uuid` (unique per part, e.g. key + part index), `reversed_at null`, `reversed_by null`, `reverse_reason null`                                                                                                                                                                                                                                                                   |

Line statuses: `waiting` (its order waits for a waiter) → `new` on accept (or straight to `ready` when
`prep_minutes = 0`) → `preparing` (ticket started) → `ready` → `served`; `cancelled` (before Start, or its order
declined/cancelled) and `voided` (after Start, approved) are final. Live lines = not `waiting`, `cancelled`, `voided`.

**As built by B1** (its report `b1-report.md` is the full list; these win over the table above): the policies use
`outlet_id = any ((select public.viewer_outlets())::uuid[])` (the plain form doesn't type-check); added columns
`floor_settings.business_id` and `outlet_id` on `line_voids`, `bill_discounts`, `visit_devices` (filled by trigger
from the visit or table when omitted); cross-references are outlet-carrying foreign keys, floor rows reference
`floor_settings(outlet_id)`; `visit_devices` primary key `(device_id, table_id)`; `station_tickets` unique
`(order_id, station_id)`. Extra refusals: the invoice code can't change once a bill carries it; a station used by
active dishes can't be switched off; a table with an open bill can't be switched off.

**Helpers (B1), used by B2, B3, B5–B7:**

- `bill_totals(p_visit uuid) returns table (dishes_kobo bigint, discounts_kobo bigint, base_kobo bigint, service_kobo
bigint, cgst_kobo bigint, sgst_kobo bigint, gst_kobo bigint, total_kobo bigint, rev bigint)`: dishes = live lines'
  prices; discounts = approved discounts; base = dishes − discounts (never below 0); service = round-half-up(base ×
  business service rate); each GST half = round-half-up((base + service) × GST rate / 2), gst = cgst + sgst; total =
  base + service + gst; rev = the visit's `rev`. Stable, security definer, granted to service_role only.
- `till_counted(p_outlet uuid, p_date date) returns boolean`: that day's cash count is recorded
  (`day_closes.counted_at is not null`). (The existing `cash_counted` means counted _and closed_.)
- `tables_day(p_outlet uuid, p_at timestamptz) returns date`: `business_date_for(p_at)`, moved forward past any day
  whose till is counted (`till_counted`), at most 14 days (as `cash_day` does).
- `known_duties()` redefined to `{receiving, ordering, kitchen, service}`.
- A trigger creates `floor_settings` (with an `invoice_code` free in the business) and the stations "Kitchen"
  (kitchen) and "Bar" (bar) when an outlet's `sales_source` becomes `tables` (or it is created that way).
- The demo seed gets one floor outlet with a small Indian menu (veg and non-veg, a no-preparation drink), tables 1–8,
  and a waiter and a cook (+91 phones, PINs only in `seed.sql`).

**RLS (B1)** — select only. Station screens read every few seconds, so policies use the initplan form from the start:
`outlet_id = any ((select <helper>(...)))` with a stable helper returning the viewer's outlet ids, evaluated once per
query (not `has_role(outlet_id, …)` per row). A helper that policies call must be executable by `authenticated` and
is added to test 22's allowlist (§3).

- `floor_settings` (non-secret columns), `stations`, `menu_categories`, `dishes`, `dining_tables` (non-secret): any
  live member of the outlet (`has_role(outlet, all roles)`).
- `visits`, `visit_devices` (non-secret), `table_orders`, `table_order_lines`, `station_tickets`, `line_voids`,
  `bill_discounts`, `bill_payments`, `invoice_series`: owner, gm, accountant, or staff with the `service` or
  `kitchen` duty at that outlet.
- No inserts, updates or deletes for `authenticated`; write guards so only definer functions change rows.

**Admin functions (B1)** — service_role only; the caller `p_by` must be a live owner or gm of the outlet (except
`set_dish_available`: also staff with `kitchen`); refuse for non-floor outlets. Each returns `jsonb` with at least
`pings text[]` (§6), and the id it saved where there is one (`{"id": …, "pings": […]}`).

- `save_floor_settings(p_outlet uuid, p_by uuid, p_guest_ordering boolean, p_brand_colour text, p_logo_path text, p_invoice_code text)`
- `save_station(p_outlet uuid, p_by uuid, p_id uuid, p_name text, p_kind text, p_sort int, p_active boolean)` —
  refuses switching off a station that active dishes go to, or one with an unfinished ticket (`new`, `preparing` or
  `ready`): "this station still has tickets to finish: finish them first" (fix wave, D-M2)
- `save_category(p_outlet uuid, p_by uuid, p_id uuid, p_name text, p_sort int, p_active boolean)`
- `save_dish(p_outlet uuid, p_by uuid, p_id uuid, p_dish jsonb)` — keys: `category_id, name, description,
price_kobo, prep_minutes, station_id, diet, photo_path, sort, active`
- `set_dish_available(p_dish uuid, p_by uuid, p_available boolean)`
- `save_table(p_outlet uuid, p_by uuid, p_id uuid, p_label text, p_seats int, p_sort int, p_active boolean)`
- `replace_table_token(p_table uuid, p_by uuid)` — the old QR code stops working at once
  (`p_id null` = new.) Menu changes bump `menu_rev` and ping the menu channel; station and table changes bump `rev` and
  ping the floor channel.

## 5. Floor flow (B2) and money side (B3)

All service_role only, security definer, safe to repeat (idempotency keys or state checks), locking the visit row
(`for update`) where they change a visit. Each returns `jsonb` with at least `pings text[]`. Every change bumps the
visit's `rev` and the outlet's `floor_settings.rev` (guest-visible changes also the visit's). Staff functions take
`p_by` and check the gate in the table; guest functions take the table token and the device id.

| Function                                                                                            | Who                                                                                                                               | Returns besides `pings`                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guest_view(p_token text, p_device uuid) returns jsonb`                                             | guest                                                                                                                             | the guest page's whole state: outlet name, brand colour, logo path, table label, guest ordering on/off, `menu_rev`, the phone's own waiting/declined orders, and once joined the visit's orders and lines (status, `started_at`, `prep_minutes`, `due_at`), bill asked, `rev`, and the channel names this phone may listen to; `null` for an unknown or inactive token |
| `place_guest_order(p_token text, p_device uuid, p_ip inet, p_lines jsonb, p_note text, p_key uuid)` | guest                                                                                                                             | `order_id`. `p_lines`: `[{"dish_id": uuid, "qty": 1–20, "note": text}]`. Rate limits: 1 waiting order per phone, 6 per phone per hour, 3 unbound waiting per table, 20 per IP per hour                                                                                                                                                                                 |
| `cancel_guest_order(p_token text, p_device uuid, p_order bigint)`                                   | guest                                                                                                                             | — (only its own, only while waiting)                                                                                                                                                                                                                                                                                                                                   |
| `ask_for_bill(p_token text, p_device uuid)`                                                         | guest (joined)                                                                                                                    | —                                                                                                                                                                                                                                                                                                                                                                      |
| `accept_guest_order(p_order bigint, p_by uuid, p_covers int)`                                       | serve                                                                                                                             | `visit_id` (opens the visit when the table has none; covers required then)                                                                                                                                                                                                                                                                                             |
| `decline_guest_order(p_order bigint, p_by uuid, p_reason text)`                                     | serve                                                                                                                             | —                                                                                                                                                                                                                                                                                                                                                                      |
| `place_staff_order(p_table uuid, p_by uuid, p_lines jsonb, p_covers int, p_note text, p_key uuid)`  | serve                                                                                                                             | `order_id`, `visit_id`                                                                                                                                                                                                                                                                                                                                                 |
| `start_ticket(p_ticket bigint, p_by uuid)`, `ready_ticket(p_ticket bigint, p_by uuid)`              | cook                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                      |
| `serve_lines(p_lines bigint[], p_by uuid)`                                                          | serve                                                                                                                             | —                                                                                                                                                                                                                                                                                                                                                                      |
| `cancel_line(p_line bigint, p_by uuid, p_reason text)`                                              | serve (before Start only; a served dish: "a served dish can only be discounted")                                                  | —                                                                                                                                                                                                                                                                                                                                                                      |
| `request_void(p_line bigint, p_by uuid, p_reason text)`                                             | serve (after Start and before serving: a served dish is refused with "a served dish can only be discounted")                      | `void_id`, `status` (a manager's request is approved at once; a waiter's rings the GM's bell, or the owner's at an outlet with no GM)                                                                                                                                                                                                                                  |
| `decide_void(p_void bigint, p_by uuid, p_approve boolean, p_note text)`                             | gm, owner (approving a void on a dish served since is refused the same way; refusing it is fine)                                  | —                                                                                                                                                                                                                                                                                                                                                                      |
| `request_discount(p_visit uuid, p_by uuid, p_line bigint, p_amount_kobo bigint, p_reason text)`     | serve                                                                                                                             | `discount_id`, `status`, `needs_owner`: true when the visit's approved and waiting discounts plus this one exceed the business's discount limit (the limit binds the bill, not each request). One that waits rings the GM's bell, or the owner's when `needs_owner` or when the outlet has no GM                                                                       |
| `decide_discount(p_discount bigint, p_by uuid, p_approve boolean, p_note text)`                     | gm, owner. Only the owner approves when `needs_owner` ("only the owner approves a discount over the limit"); the GM may refuse it | —                                                                                                                                                                                                                                                                                                                                                                      |
| `withdraw_discount(p_discount bigint, p_by uuid)`                                                   | the person who asked (owner, gm or staff with `service`): "only the person who asked for a discount withdraws it"                 | — (only while it waits; kept as `refused` with `decided_by` = the person who asked and `note = 'withdrawn'`; a repeat answers the same; pings the floor)                                                                                                                                                                                                               |
| `take_payment(p_visit uuid, p_by uuid, p_rev bigint, p_parts jsonb, p_key uuid)`                    | serve                                                                                                                             | `invoice_no`, `total_kobo`, `change_kobo`. `p_parts`: `[{"method": "cash"/"card"/"upi_transfer", "amount_kobo", "tip_kobo", "tendered_kobo"}]`                                                                                                                                                                                                                         |
| `reopen_bill(p_visit uuid, p_by uuid, p_reason text)`                                               | gm, owner (until the count)                                                                                                       | —                                                                                                                                                                                                                                                                                                                                                                      |

"serve" = owner, gm or staff with `service`; "cook" = owner, gm or staff with `kitchen`; all at that outlet, live.

The database returns `pings` to the server; the server pings those channels and strips `pings` before a staff action's
result reaches a screen (fix wave, L-M1): screens get `{ ok: true, …the rest }` or `{ ok: false, message }`.

**`guest_view` shape** (B2 returns exactly this; B6 reads it):

```json
{
  "outlet": { "id": "uuid", "name": "Spice Route", "brand_colour": "#1f6f4a", "logo_path": "path or null" },
  "table": { "label": "7" },
  "guest_ordering": true,
  "rev": "<floor_settings.rev>.<floor_settings.menu_rev>",
  "menu_rev": 12,
  "channels": [
    "device:… (only once the phone's row exists, i.e. after its first order)",
    "menu:…",
    "visit:… (only when joined)"
  ],
  "joined": false,
  "bill_asked": false,
  "total_kobo": null,
  "orders": [
    {
      "id": 41,
      "status": "waiting",
      "mine": true,
      "placed_at": "timestamptz",
      "decline_reason": null,
      "lines": [
        {
          "id": 301,
          "name": "Paneer tikka",
          "price_kobo": 32000,
          "note": null,
          "status": "waiting",
          "prep_minutes": 15,
          "started_at": null,
          "due_at": null,
          "ready_at": null,
          "served_at": null
        }
      ]
    }
  ]
}
```

`outlet.name` is the outlet's name (the business's when the outlet has none). `orders`: this phone's own orders of
the last 12 hours that are waiting, declined or cancelled, plus — once `joined` — every accepted order of the table's
open visit (`mine` says whose). `total_kobo` is `bill_totals`' total when joined, else null. Lines are listed one per
unit (the page groups them). The menu itself is not in `guest_view`: B6 reads active categories and dishes of
`outlet.id` with the service key, cached by `menu_rev`. `guest_view` writes nothing: a phone that has only read the page
has no `visit_devices` row, so no `device:` channel; its first order makes the row (fix wave, L-I2).

Staff screens (B5, B7) read floor rows through row-level security as the signed-in person. What only the server may
read — `bill_totals`, the channel keys, `guest_view` — the server reads with the service key after its own gate check
for that outlet.

Ruling (pre-flight): `pay_out_tips` moves from B2 to B3 — it posts to account 2400, which B3 creates, and B2 and B3
run in parallel.

Ruling: reopening keeps the bill's invoice number; the paid-again bill carries the same number with the corrected
totals, and the reopen is audited. (A credit-note flow is not built; the chartered accountant check before launch
covers it.)

Reopening is allowed until the day's till is counted (`till_counted`).

**B3 (money side):** the "cash after the close" rule moves to the count, as the plan says: `cash_counted(p_outlet,
p_date)` is redefined (same signature) to `till_counted(p_outlet, p_date)`, so cash taken after the count posts to the
next day; account 2400 "Tips owed to staff"; `pos_reports` gains `service_charge_kobo bigint not null
default 0`, `tips_kobo bigint not null default 0` and source `tables`;

- `tables_day_summary(p_outlet uuid, p_date date) returns jsonb` — bills, covers, gross, discounts, taxes (CGST +
  SGST), service, tips, card, cash, transfer (UPI included), open tables, and the latest paid bill's time;
- `build_tables_report(p_outlet uuid, p_date date, p_by uuid) returns bigint` — saves (or replaces, until the count)
  the day's report with source `tables`, gross in the including-tax form (`gross_read = 'with_tax'`);
- `save_pos_report`, `record_cash_count`, `close_business_day` redefined with the same signatures: payments = gross −
  discounts + tips; lines 4000 sales, 2300 GST, 4100 service, 2400 tips; "a table is still open" and "the report is
  older than the bills" refusals; a tables outlet takes no typed, uploaded or emailed report. A day with no sales (every
  report figure 0: gross, discounts, taxes, service, tips and each payment method) is closed with `p_sales_entry`
  null and posts no sales entry; an entry for such a day is refused ("a day with no sales takes no sales entry"), and a
  missing entry for a day with sales is refused ("the sales entry doesn't match the report") (fix wave, B8-2);
- `pay_out_tips(p_outlet uuid, p_by uuid, p_date date, p_amount_kobo bigint, p_note text) returns bigint` — gm or
  owner; Dr 2400, Cr cash;
- core `salesDay` and `closeGates` (and `SalesFigures`) gain `service` and `tips` (default 0); the close page's step 1
  for a floor outlet shows the day's summary and "Build report"; Today's net adds 4100.

**Fix wave amendments (M2 release review, 2026-12-06)** — what changed in the shared shapes and rules above, in one
place:

- **The sales-source switch** (`platform_set_outlet_setting`, key `sales_source`): besides "this outlet has open tables;
  take their payment first" (tables → POS report), any actual change of source is refused while the outlet has a day
  with a POS report, a cash count or paid bills that isn't closed: "this outlet's day of <Dy D Mon> isn't closed; close
  it first" (the earliest such day). Setting the source it already has is never refused.
- **Voids are only for dishes started but not served** (`preparing` or `ready`); a served dish takes a discount, where
  the limit applies. `cancel_line`, `request_void` and an approving `decide_void` refuse a served dish with "a served
  dish can only be discounted".
- **The discount limit binds the bill**: approved + waiting + this request. Only the owner approves over it ("only the
  owner approves a discount over the limit"; it said "decides" before the GM could refuse); the GM may refuse such a
  request; whoever asked may withdraw any waiting request (`withdraw_discount`).
- **The managers' bell**: a void or discount that waits notifies (kind `floor`, title "Void to approve at <table>" or
  "Discount to approve at <table>", link `/floor/visit/<visit>`): voids and discounts within the limit the outlet's GM,
  discounts over it the owner. At an outlet where no GM holds a live place (an owner-run restaurant) the owner gets
  the GM's too (`floor_approvers(p_outlet uuid) returns text[]`: `{gm}` or `{owner}`; service_role only, also read by
  Today). The title's table is "Table <n>" for a numeric label, else the label
  (`floor_table_name`). Today lists them for the same people; the Floor's "To approve" shows only to managers, and a
  waiter sees "Your discounts waiting" with Withdraw.
- **`guest_view`** writes nothing; `device:` appears once the phone's row exists, after its first order.
- **Staff results** come back without `pings` (the server pings and strips them).
- **`save_station`** refuses switching off a station with unfinished tickets.
- **A day with no sales** closes with a null sales entry and posts none.
- **Staff screens** listen to the `menu:` channel as well as `floor:`.
- New indexes for the polled reads: unfinished `station_tickets` by outlet; waiting `line_voids` and `bill_discounts`
  by outlet.

## 6. Live updates (B4)

Channel names (built only in SQL and returned in `pings`, or by `guest_view` / server code for subscribers):
`floor:<floor_settings.live_key>` (staff screens of an outlet), `menu:<floor_settings.menu_key>` (guest menus of the
outlet), `visit:<visits.live_key>` (phones joined to a visit), `device:<visit_devices.live_key>` (one phone's own
orders). A ping carries no data: it only says "changed". The staff screens (Floor, Take an order, Station) listen to
the outlet's `floor:` and `menu:` channels, so a dish marked sold out or back on shows there too (fix wave).

- `server/live.ts` (stub by B0, built by B4):
  - `ping(channels: string[]): void` — fire and forget inside `after()`, never throws. `KANJO_LIVE=off` → nothing;
    `record` → appends to an exported `livePings: string[]` (tests); `on` (default) → Supabase Realtime REST broadcast.
  - `liveConfig(): { mode: 'on' | 'off' | 'record'; url: string; key: string; pollMs: number }` — what a client needs
    (Supabase URL, publishable key, `KANJO_LIVE_POLL_MS`, default 15000), passed to client components as a prop.
- `lib/use-live.ts` (stub by B0, built by B4): `useLive(config, channels: string[], onChange: () => void): { connected:
boolean }` — lazy-loads the Realtime client, debounces, refetches every 60 s while connected and every `pollMs` when
  not, pauses in hidden tabs.
- `server/feed.ts` (stub by B0, built by B4): `feed(request: Request, rev: string, body: () => Promise<unknown>):
Promise<Response>` — `ETag` from `rev`, answers 304 when `If-None-Match` matches, `Cache-Control: no-store`.
- B4 is the only package that edits `package.json` / `package-lock.json` (adds the Realtime client, pinned, and `uqr`
  for QR codes).

## 7. Routes and screens

| Route                                                                                                                  | Owner | Who                               |
| ---------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------- |
| `/t/[token]` page, `/t/[token]/feed` (GET), `/t/[token]/order` (POST places, DELETE cancels), `/t/[token]/bill` (POST) | B6    | guests                            |
| `/floor`, `/floor/take` (`?table=`), `/floor/visit/[id]`, `/floor/feed` (GET)                                          | B7    | serve                             |
| `/station`, `/station/feed` (GET)                                                                                      | B7    | cook                              |
| `/menu`, `/tables`, `/tables/print`                                                                                    | B5    | owner, gm                         |
| `/table-bills`                                                                                                         | B5    | owner, gm, accountant (read only) |
| `/close` step 1 for floor outlets, Today's net                                                                         | B3    | as today                          |

Guest cookie (B6): `kanjo_guest` = `sign('guest:<device uuid>')` (the `guest:` prefix keeps it from standing in for the
view-as cookie, a bare signed uuid), HttpOnly, Secure in production, SameSite=Lax, Path=/t, Max-Age 12 h; a new device
id when missing or invalid. Guest route handlers: Origin check, zod, 8 kB body cap, read through `guest_view` and the
service key only. Guest pages: `noindex`, `no-referrer`, `no-store` (headers by B0 in `next.config.mjs`).

## 8. Words

Screens use the M1 wording rules. Floor words: "Floor", "Station", "Kitchen", "Bar", "Menu", "Tables", "Table bills",
"Take an order", "Accept", "Decline", "Start", "Ready", "Served", "Ask for the bill", "Show bill", "Take payment",
"Tip", "Change", "UPI", "Void", "Discount", "Reopen bill". Guest pages show the restaurant's own name (the outlet's,
or the business's when the outlet has none) and never the product name except a small "Powered by" line.

## 9. B0 code (shared files)

- `apps/web/server/session.ts`: `floorOn(v)` (`v.outlet?.salesSource === 'tables'`), `canServe(v)` (floorOn and
  owner, gm or staff with `service`), `canCook(v)` (floorOn and owner, gm or staff with `kitchen`), `canManageMenu(v)`
  (floorOn and owner or gm), `canSeeTableBills(v)` (floorOn and owner, gm or accountant).
- `apps/web/lib/duties.ts`: `kitchen` ("Cooks at a station: kitchen or bar") and `service` ("Serves tables and takes
  payment"), each marked floor-only; `app/(app)/people/forms.tsx` shows floor duties only at floor outlets.
- `apps/web/components/kanjo/shell/nav.ts`: a `floor` group ("Floor") with Floor, Station, Menu, Tables, Table bills,
  each behind its gate; floor screens first in the day order for serve and cook staff.
- Landing (`apps/web/app/page.tsx`, `lib/account-types.ts` if needed): staff with `service` → `/floor`, with only
  `kitchen` → `/station`; others unchanged.
- `apps/web/test/support/world.ts`: people `waiter` (staff, `service`) and `cook` (staff, `kitchen`); option
  `world(label, { salesSource: 'tables' })` (default `pos_report`; a tables world also gets its `floor_settings` and
  stations through B1's trigger once B1 lands — until then world inserts nothing floor-specific).
- `apps/web/next.config.mjs`: for `/t/:path*`: `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`,
  `Cache-Control: no-store`.
- `.env.example`: `KANJO_LIVE` (`on` / `off` / `record`, default on) and `KANJO_LIVE_POLL_MS` (default 15000), commented.
- Console: `app/platform/(console)/businesses/[id]/panels.tsx` (enable the floor choice) and the console action that
  sets it (`server/platform/businesses.ts`) accept `tables`.
- Stubs with the final signatures (§6): `server/live.ts`, `lib/use-live.ts`, `server/feed.ts` (no-op / pass-through
  bodies, marked "built by B4").
- `packages/core/src/floor.ts` (+ export from the core index): the status types and labels of §4, and
  `tableState(...)`: the table's state for the Floor board (free, order waiting, preparing, ready, served, bill asked)
  from its open visit, waiting orders and live lines.

## 10. File ownership

| Owner   | Files                                                                                                                                                                                                                                                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B0 code | §9's files, plus `components/kanjo/shell/icons.ts`, `app/platform/actions.ts`, `app/(app)/people/[id]/page.tsx`, `server/auth.ts` (staff landing)                                                                                                                                                                        |
| B1      | migration 1, `supabase/tests/29_floor_schema.sql`, `supabase/seed.sql`, `supabase/tests/23_tenancy.sql` (business B's floor rows only), `supabase/tests/22_function_access.sql` (first block's allowlist only)                                                                                                           |
| B2      | migration 2 (also redefines `platform_set_outlet_setting`: no switching off tables while a visit is open, and, fix wave L-I1, no change of sales source either way while a business day with sales, a cash count or paid bills isn't closed), `supabase/tests/30_floor_flow.sql`, `supabase/tests/31_floor_invoices.sql` |
| B3      | migration 3, `supabase/tests/32_floor_close.sql`, `packages/core/src/{posting,pos}.ts` and their tests, `apps/web/server/{close,books}.ts`, `apps/web/app/(app)/close/**`, `apps/web/app/(app)/today/page.tsx`                                                                                                           |
| B4      | `apps/web/server/live.ts`, `apps/web/lib/use-live.ts`, `apps/web/lib/live-config.ts` (new: the shared `LiveConfig` type), `apps/web/server/feed.ts`, `package.json`, `apps/web/package.json`, `package-lock.json`                                                                                                        |
| B5      | `apps/web/app/(app)/{menu,tables,table-bills}/**`, `apps/web/server/{menu,tables}.ts`, `apps/web/server/storage.ts` (adding a public `menu` bucket only)                                                                                                                                                                 |
| B6      | `apps/web/app/t/**`, `apps/web/server/guest.ts`                                                                                                                                                                                                                                                                          |
| B7      | `apps/web/app/(app)/{floor,station}/**`, `apps/web/components/kanjo/floor/**`, `apps/web/server/floor.ts`                                                                                                                                                                                                                |
| B8      | `supabase/tests/22_function_access.sql` (second block: the floor functions the app calls), `apps/web/test/scenarios/floor.test.ts`, `apps/web/e2e/table-service.spec.ts`, `apps/web/test/sim/week.sim.ts`, `packages/core/test/floor-property.test.ts`, new files under `apps/web/test/support/`                         |

Anything else a package finds it must touch: it stops and asks in its report.

## 11. Tests each package adds (acceptance)

- B1 (test 29): every floor table has RLS on; owner, gm, accountant, waiter and cook of business A see A's rows and
  none of B's; a pos_report outlet's staff see no floor rows; secret columns unreadable to `authenticated`; every
  admin function refuses a non-member, a member of another business, staff (except `set_dish_available` for a cook)
  and a non-floor outlet; `bill_totals` on hand-made visits: 5% and 18%, with and without service charge, odd paise
  (CGST and SGST each rounded half up), a discount larger than the dishes; `tables_day` before and after a cash count;
  the trigger's stations and invoice code; `known_duties`.
- B2 (tests 30, 31): every function's happy path and refusals, the plan's rate limits, the join rule, idempotent
  repeats (same key → same answer, no second row), payment refusals (waiting order, waiting void/discount, unserved
  dish, wrong amount, stale `p_rev`), split payment with UPI, cash change and a card tip, reopen and pay again; 31:
  invoice numbers per outlet per financial year without gaps or repeats under concurrent payments, the April rollover,
  the number kept on reopen.
- B3 (test 32): the summary and the built report for a day of paid bills (inserted directly until B2 lands), the
  count refused with a table open or a bill newer than the report, the close's lines 4000/2300/4100/2400 balancing,
  a table opened after the count landing on the next day, `pay_out_tips`, and a randomized day (many random bills) →
  summary → close balancing (the plan's property test, in SQL because bill maths is SQL only). Core unit tests for
  `salesDay` / `closeGates` with service and tips.
- B4–B7: light checks only; B8 writes their scenario and browser coverage.
- B8: the plan's floor scenario, the three-browser table service, `SIM_FLOOR=1`, and a core property test over random
  day summaries (no bill maths in TypeScript).
