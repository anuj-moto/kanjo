-- Kanjō M2, part 1: the floor's tables, who reads them, the menu and table admin, and the bill maths.
--
-- An outlet whose sales come from its tables (outlets.sales_source = 'tables') runs table service: guests order from a
-- QR code at their table, a waiter accepts, the kitchen and the bar work through tickets, and the bill is a GST invoice
-- paid in parts with tips. This part makes the tables every later part writes to, and the pieces they share:
--   - the floor settings (one row per floor outlet, made with its two stations, Kitchen and Bar, by a trigger on
--     outlets), stations, the menu (categories and dishes), the outlet's tables and their QR tokens;
--   - visits (a table's party, from the first order to the paid bill), the phones at a table, orders, their lines (one
--     unit per line, each with its own status), station tickets, voids, discounts, payments and the invoice series;
--   - row-level security, select only, in the initplan form (the viewer's outlets are worked out once per query, not
--     once per row): the menu side for anyone working at the outlet, the service side for the owner, the GM, the
--     accountant and staff who serve tables or cook;
--   - secret columns (the floor's and menu's channel keys, each visit's and phone's channel key, the table's QR token)
--     that no signed-in person can read: only the server reads them, with its own key, after its own checks;
--   - the menu and table functions for the owner and the GM (a cook may mark a dish sold out), each returning the id it
--     saved and the live-update channels to ping;
--   - the bill maths, kept here and nowhere else (bill_totals), the day a new table belongs to (tables_day: after the
--     till is counted, new tables belong to the next day), the financial year an invoice is numbered in (invoice_fy),
--     and the two duties the floor adds (kitchen and service).
-- Everything is written only by database functions (kanjo.writer), like the rest of the books. Nothing is deleted.

-- ---------------------------------------------------------------- the duties the floor adds
-- The duties a staff member can hold: the floor adds kitchen (cooks at a station) and service (serves tables, takes
-- payment). set_access, set_duties and add_person check against this list.
create or replace function public.known_duties() returns text[]
language sql immutable as $$
  select array['receiving', 'ordering', 'kitchen', 'service']::text[]
$$;

-- ---------------------------------------------------------------- keys and tokens
-- A channel key: 16 random bytes as hex (32 characters).
create or replace function public.new_secret_key() returns text
language sql volatile as $$
  select encode(extensions.gen_random_bytes(16), 'hex')
$$;

-- A table's QR token: 16 random bytes in base64url without padding (22 characters).
create or replace function public.new_table_token() returns text
language sql volatile as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(16), 'base64'), '+/', '-_'), '=')
$$;

-- ---------------------------------------------------------------- the floor settings, one per floor outlet
-- business_id is filled from the outlet (an outlet never changes business), so an invoice code is unique within the
-- business by a plain unique index.
create table public.floor_settings (
  outlet_id uuid primary key references public.outlets(id),
  business_id uuid not null references public.businesses(id),
  guest_ordering boolean not null default true,
  brand_colour text check (brand_colour ~ '^#[0-9a-f]{6}$'),
  logo_path text check (char_length(logo_path) between 1 and 300),
  invoice_code text not null check (invoice_code ~ '^[A-Z0-9]{1,3}$'),
  live_key text not null default public.new_secret_key(),     -- secret: floor:<live_key>, the outlet's staff screens
  menu_key text not null default public.new_secret_key(),     -- secret: menu:<menu_key>, the outlet's guest menus
  rev bigint not null default 0,
  menu_rev bigint not null default 0,
  created_at timestamptz not null default now()
);
create unique index floor_settings_invoice_code on public.floor_settings (business_id, invoice_code);

create or replace function public.floor_settings_business() returns trigger
language plpgsql as $$
begin
  new.business_id := (select o.business_id from public.outlets o where o.id = new.outlet_id);
  return new;
end $$;
create trigger floor_settings_business before insert or update of outlet_id, business_id on public.floor_settings
  for each row execute function public.floor_settings_business();

-- ---------------------------------------------------------------- stations, the menu, the tables
-- Every floor row names its outlet, and a row that points at another floor row points at one of the same outlet: the
-- foreign keys carry the outlet (id, outlet_id), so a dish can't sit in another outlet's category, a line can't go to
-- another outlet's station, and so on.
create table public.stations (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.floor_settings(outlet_id),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 40),
  kind text not null check (kind in ('kitchen', 'bar')),
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, outlet_id)
);
create unique index stations_outlet_name on public.stations (outlet_id, lower(name));

create table public.menu_categories (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.floor_settings(outlet_id),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, outlet_id)
);
create unique index menu_categories_outlet_name on public.menu_categories (outlet_id, lower(name));

-- prep_minutes 0 means no preparation: the dish skips the stations (and has no station).
create table public.dishes (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.floor_settings(outlet_id),
  category_id uuid not null,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 80),
  description text check (char_length(description) between 1 and 300),
  price_kobo bigint not null check (price_kobo > 0),
  prep_minutes int not null check (prep_minutes between 0 and 240),
  station_id uuid,
  diet text check (diet in ('veg', 'non_veg', 'egg')),
  photo_path text check (char_length(photo_path) between 1 and 300),
  available boolean not null default true,
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  unique (id, outlet_id),
  foreign key (category_id, outlet_id) references public.menu_categories (id, outlet_id),
  foreign key (station_id, outlet_id) references public.stations (id, outlet_id),
  check (prep_minutes = 0 or station_id is not null)
);
create index dishes_outlet_category on public.dishes (outlet_id, category_id, sort);
create index dishes_station on public.dishes (station_id) where station_id is not null;

create table public.dining_tables (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.floor_settings(outlet_id),
  label text not null check (label = btrim(label) and char_length(label) between 1 and 20),
  seats int check (seats between 1 and 50),
  token text not null unique default public.new_table_token() check (token ~ '^[A-Za-z0-9_-]{22}$'),   -- secret: the QR code
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  unique (id, outlet_id)
);
create unique index dining_tables_outlet_label on public.dining_tables (outlet_id, lower(label));

-- ---------------------------------------------------------------- visits
-- A table's party, from its first accepted order to the paid bill. Its business day is fixed when it opens
-- (tables_day). The totals are snapshotted from bill_totals at payment; the invoice number is the outlet's next in the
-- financial year's series.
create table public.visits (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.floor_settings(outlet_id),
  table_id uuid not null,
  business_date date not null,
  status text not null default 'open' check (status in ('open', 'paid', 'empty')),
  covers int check (covers between 1 and 99),
  opened_by uuid references public.people(id),
  bill_asked_at timestamptz,
  paid_at timestamptz,
  paid_by uuid references public.people(id),
  invoice_fy text check (invoice_fy ~ '^[0-9]{4}-[0-9]{2}$'),
  invoice_seq int check (invoice_seq > 0),
  invoice_no text,
  dishes_kobo bigint check (dishes_kobo >= 0),
  discounts_kobo bigint check (discounts_kobo >= 0),
  service_kobo bigint check (service_kobo >= 0),
  cgst_kobo bigint check (cgst_kobo >= 0),
  sgst_kobo bigint check (sgst_kobo >= 0),
  total_kobo bigint check (total_kobo >= 0),
  tips_kobo bigint check (tips_kobo >= 0),
  reopened_count int not null default 0 check (reopened_count >= 0),
  live_key text not null default public.new_secret_key(),      -- secret: visit:<live_key>, the phones joined to it
  rev bigint not null default 0,
  created_at timestamptz not null default now(),
  unique (id, outlet_id),
  unique (id, table_id),                                      -- an order's visit is at the order's table (table_orders)
  constraint visits_invoice unique (outlet_id, invoice_fy, invoice_seq),
  foreign key (table_id, outlet_id) references public.dining_tables (id, outlet_id)
);
create unique index visits_one_open_per_table on public.visits (table_id) where status = 'open';
create index visits_open on public.visits (outlet_id) where status = 'open';
create index visits_outlet_day on public.visits (outlet_id, business_date);

-- Each outlet's invoice numbers, per financial year (April to March, '2026-27').
create table public.invoice_series (
  outlet_id uuid not null references public.floor_settings(outlet_id),
  fy text not null check (fy ~ '^[0-9]{4}-[0-9]{2}$'),
  next_seq int not null default 1 check (next_seq >= 1),
  created_at timestamptz not null default now(),
  primary key (outlet_id, fy)
);

-- ---------------------------------------------------------------- the phones at a table
-- One row per phone per table: the phone keeps its row (and its channel key) whenever it comes back to that table.
-- visit_id is the visit it joined last there, set when one of its orders is accepted; the phone is joined to the
-- table's open visit only when visit_id is that visit, so at a later visit of the same table it sees only its own
-- orders again until one is accepted, and visit_id is set again. outlet_id is filled from the table.
create table public.visit_devices (
  device_id uuid not null,
  table_id uuid not null,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  visit_id uuid,
  live_key text not null default public.new_secret_key(),      -- secret: device:<live_key>, this phone's own orders
  last_ip inet,
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (device_id, table_id),
  foreign key (table_id, outlet_id) references public.dining_tables (id, outlet_id),
  foreign key (visit_id, outlet_id) references public.visits (id, outlet_id)
);
create index visit_devices_table on public.visit_devices (table_id);
create index visit_devices_visit on public.visit_devices (visit_id) where visit_id is not null;

-- ---------------------------------------------------------------- orders, tickets, lines
-- A guest's order waits for a waiter (visit_id stays null while the phone hasn't joined); a waiter's goes straight on.
create table public.table_orders (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  table_id uuid not null,
  visit_id uuid,
  source text not null check (source in ('guest', 'staff')),
  device_id uuid,
  placed_by uuid references public.people(id),
  status text not null check (status in ('waiting', 'accepted', 'declined', 'cancelled')),
  note text check (char_length(note) <= 200),
  ip inet,
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  decline_reason text,
  idem_key uuid unique,
  created_at timestamptz not null default now(),
  unique (id, outlet_id),
  foreign key (table_id, outlet_id) references public.dining_tables (id, outlet_id),
  foreign key (visit_id, outlet_id) references public.visits (id, outlet_id),
  foreign key (visit_id, table_id) references public.visits (id, table_id)   -- skipped while visit_id is null
);
create index table_orders_waiting_outlet on public.table_orders (outlet_id) where status = 'waiting';
create index table_orders_waiting_table on public.table_orders (table_id) where status = 'waiting';
create index table_orders_visit on public.table_orders (visit_id) where visit_id is not null;
create index table_orders_device on public.table_orders (device_id, created_at) where device_id is not null;
create index table_orders_ip on public.table_orders (ip, created_at) where ip is not null;

-- A ticket is one order at one station; Start and Ready act on the whole ticket.
create table public.station_tickets (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  order_id bigint not null,
  station_id uuid not null,
  status text not null default 'new' check (status in ('new', 'preparing', 'ready', 'served')),
  started_at timestamptz,
  started_by uuid references public.people(id),
  ready_at timestamptz,
  ready_by uuid references public.people(id),
  due_at timestamptz,                                            -- the start plus the longest preparation time on it
  created_at timestamptz not null default now(),
  unique (id, outlet_id),
  unique (order_id, station_id),
  foreign key (order_id, outlet_id) references public.table_orders (id, outlet_id),
  foreign key (station_id, outlet_id) references public.stations (id, outlet_id)
);
create index station_tickets_station on public.station_tickets (station_id, status);
create index station_tickets_unfinished_outlet on public.station_tickets (outlet_id) where status in ('new', 'preparing', 'ready');

-- One unit per line; the dish's name, price, preparation time and station are copied from the menu at order time.
-- Live lines are those not waiting, cancelled or voided.
create table public.table_order_lines (
  id bigint generated always as identity primary key,
  order_id bigint not null,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  visit_id uuid,
  dish_id uuid not null,
  name text not null,
  price_kobo bigint not null check (price_kobo > 0),
  prep_minutes int not null check (prep_minutes between 0 and 240),
  station_id uuid,
  note text check (char_length(note) <= 120),
  status text not null check (status in ('waiting', 'new', 'preparing', 'ready', 'served', 'cancelled', 'voided')),
  ticket_id bigint,
  started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  served_by uuid references public.people(id),
  cancel_reason text,
  created_at timestamptz not null default now(),
  unique (id, outlet_id),
  foreign key (order_id, outlet_id) references public.table_orders (id, outlet_id),
  foreign key (visit_id, outlet_id) references public.visits (id, outlet_id),
  foreign key (dish_id, outlet_id) references public.dishes (id, outlet_id),
  foreign key (station_id, outlet_id) references public.stations (id, outlet_id),
  foreign key (ticket_id, outlet_id) references public.station_tickets (id, outlet_id)
);
create index table_order_lines_order on public.table_order_lines (order_id);
create index table_order_lines_visit on public.table_order_lines (visit_id) where visit_id is not null;
create index table_order_lines_ticket on public.table_order_lines (ticket_id) where ticket_id is not null;

-- ---------------------------------------------------------------- voids, discounts, payments
-- outlet_id on voids and discounts is filled from the visit when it isn't given.
create table public.line_voids (
  id bigint generated always as identity primary key,
  line_id bigint not null,
  visit_id uuid not null,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  requested_by uuid not null references public.people(id),
  reason text not null check (char_length(btrim(reason)) between 3 and 200),
  status text not null default 'requested' check (status in ('requested', 'approved', 'refused')),
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  foreign key (line_id, outlet_id) references public.table_order_lines (id, outlet_id),
  foreign key (visit_id, outlet_id) references public.visits (id, outlet_id)
);
create index line_voids_visit on public.line_voids (visit_id);
create index line_voids_line on public.line_voids (line_id);
create index line_voids_requested_outlet on public.line_voids (outlet_id) where status = 'requested';

-- line_id null: a discount on the whole bill.
create table public.bill_discounts (
  id bigint generated always as identity primary key,
  visit_id uuid not null,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  line_id bigint,
  amount_kobo bigint not null check (amount_kobo > 0),
  reason text not null check (char_length(btrim(reason)) between 3 and 200),
  requested_by uuid not null references public.people(id),
  status text not null default 'requested' check (status in ('requested', 'approved', 'refused')),
  needs_owner boolean not null default false,
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  foreign key (visit_id, outlet_id) references public.visits (id, outlet_id),
  foreign key (line_id, outlet_id) references public.table_order_lines (id, outlet_id)
);
create index bill_discounts_visit on public.bill_discounts (visit_id);
create index bill_discounts_requested_outlet on public.bill_discounts (outlet_id) where status = 'requested';

-- Each part of a payment: amount_kobo goes toward the bill, the tip rides on top. Cash alone has tendered and change.
create table public.bill_payments (
  id bigint generated always as identity primary key,
  visit_id uuid not null,
  outlet_id uuid not null references public.floor_settings(outlet_id),
  method text not null check (method in ('cash', 'card', 'upi_transfer')),
  amount_kobo bigint not null check (amount_kobo > 0),
  tip_kobo bigint not null default 0 check (tip_kobo >= 0),
  tendered_kobo bigint check (tendered_kobo >= 0),
  change_kobo bigint check (change_kobo >= 0),
  taken_by uuid not null references public.people(id),
  taken_at timestamptz not null,
  payment_key uuid not null unique,
  reversed_at timestamptz,
  reversed_by uuid references public.people(id),
  reverse_reason text,
  created_at timestamptz not null default now(),
  foreign key (visit_id, outlet_id) references public.visits (id, outlet_id),
  check (method = 'cash' or (tendered_kobo is null and change_kobo is null))
);
create index bill_payments_visit on public.bill_payments (visit_id);

-- ---------------------------------------------------------------- outlet_id follows the visit (or the table)
create or replace function public.floor_fill_outlet() returns trigger
language plpgsql as $$
begin
  if new.outlet_id is null then
    if tg_table_name = 'visit_devices' then
      new.outlet_id := (select t.outlet_id from public.dining_tables t where t.id = new.table_id);
    else
      new.outlet_id := (select v.outlet_id from public.visits v where v.id = new.visit_id);
    end if;
  end if;
  return new;
end $$;
create trigger line_voids_fill_outlet before insert on public.line_voids for each row execute function public.floor_fill_outlet();
create trigger bill_discounts_fill_outlet before insert on public.bill_discounts for each row execute function public.floor_fill_outlet();
create trigger visit_devices_fill_outlet before insert on public.visit_devices for each row execute function public.floor_fill_outlet();

-- ---------------------------------------------------------------- guards
-- Floor rows change only inside database functions, which raise kanjo.writer for their own transaction; no truncate.
create or replace function public.guard_floor() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then
    raise exception '% change only through their database functions', replace(tg_table_name, '_', ' ');
  end if;
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['floor_settings', 'stations', 'menu_categories', 'dishes', 'dining_tables', 'visits', 'invoice_series',
                           'visit_devices', 'table_orders', 'station_tickets', 'table_order_lines', 'line_voids', 'bill_discounts',
                           'bill_payments'] loop
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.guard_floor()', t || '_guard', t);
    execute format('create trigger %I before truncate on public.%I for each statement execute function public.forbid_edit()', t || '_no_truncate', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- who reads the floor
-- The outlets the signed-in person has a live place at, any role. Worked out once per query by the policies below.
create or replace function public.viewer_outlets() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct m.outlet_id), '{}')
  from public.memberships m
  where m.person_id = auth.uid() and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
$$;

-- The outlets whose service side the signed-in person reads: as the owner, the GM or the accountant, or as staff who
-- serve tables or cook there.
create or replace function public.viewer_floor_outlets() returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct m.outlet_id), '{}')
  from public.memberships m
  where m.person_id = auth.uid() and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
    and (m.role in ('owner', 'gm', 'accountant') or (m.role = 'staff' and m.duties && array['service', 'kitchen']::text[]))
$$;

alter table public.floor_settings enable row level security;
alter table public.stations enable row level security;
alter table public.menu_categories enable row level security;
alter table public.dishes enable row level security;
alter table public.dining_tables enable row level security;
alter table public.visits enable row level security;
alter table public.invoice_series enable row level security;
alter table public.visit_devices enable row level security;
alter table public.table_orders enable row level security;
alter table public.station_tickets enable row level security;
alter table public.table_order_lines enable row level security;
alter table public.line_voids enable row level security;
alter table public.bill_discounts enable row level security;
alter table public.bill_payments enable row level security;

-- The policies read `outlet_id = any ((select helper())::uuid[])`: the scalar subquery is an initplan, worked out once
-- per query (without the cast, `any ((select …))` would read as `any (subquery)` and compare a uuid with an array).
-- The menu side: anyone working at the outlet.
create policy floor_settings_members on public.floor_settings for select to authenticated using (outlet_id = any ((select public.viewer_outlets())::uuid[]));
create policy stations_members on public.stations for select to authenticated using (outlet_id = any ((select public.viewer_outlets())::uuid[]));
create policy menu_categories_members on public.menu_categories for select to authenticated using (outlet_id = any ((select public.viewer_outlets())::uuid[]));
create policy dishes_members on public.dishes for select to authenticated using (outlet_id = any ((select public.viewer_outlets())::uuid[]));
create policy dining_tables_members on public.dining_tables for select to authenticated using (outlet_id = any ((select public.viewer_outlets())::uuid[]));
-- The service side: the owner, the GM, the accountant, and staff who serve or cook.
create policy visits_floor on public.visits for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy invoice_series_floor on public.invoice_series for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy visit_devices_floor on public.visit_devices for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy table_orders_floor on public.table_orders for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy station_tickets_floor on public.station_tickets for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy table_order_lines_floor on public.table_order_lines for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy line_voids_floor on public.line_voids for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy bill_discounts_floor on public.bill_discounts for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));
create policy bill_payments_floor on public.bill_payments for select to authenticated using (outlet_id = any ((select public.viewer_floor_outlets())::uuid[]));

-- ---------------------------------------------------------------- privileges on the tables
-- Signed-in people read, never write; the secret columns, and the guests' IP addresses (personal data), are not theirs
-- to read at all.
revoke all on public.floor_settings, public.stations, public.menu_categories, public.dishes, public.dining_tables, public.visits,
  public.invoice_series, public.visit_devices, public.table_orders, public.station_tickets, public.table_order_lines, public.line_voids,
  public.bill_discounts, public.bill_payments from anon, authenticated;
grant select on public.stations, public.menu_categories, public.dishes, public.invoice_series, public.station_tickets,
  public.table_order_lines, public.line_voids, public.bill_discounts, public.bill_payments to authenticated;
grant select (id, outlet_id, table_id, visit_id, source, device_id, placed_by, status, note, decided_by, decided_at, decline_reason,
              idem_key, created_at) on public.table_orders to authenticated;
grant select (outlet_id, business_id, guest_ordering, brand_colour, logo_path, invoice_code, rev, menu_rev, created_at)
  on public.floor_settings to authenticated;
grant select (id, outlet_id, label, seats, active, sort, created_at) on public.dining_tables to authenticated;
grant select (id, outlet_id, table_id, business_date, status, covers, opened_by, bill_asked_at, paid_at, paid_by, invoice_fy, invoice_seq,
              invoice_no, dishes_kobo, discounts_kobo, service_kobo, cgst_kobo, sgst_kobo, total_kobo, tips_kobo, reopened_count, rev,
              created_at) on public.visits to authenticated;
grant select (device_id, table_id, outlet_id, visit_id, last_seen, created_at) on public.visit_devices to authenticated;
grant all on public.floor_settings, public.stations, public.menu_categories, public.dishes, public.dining_tables, public.visits,
  public.invoice_series, public.visit_devices, public.table_orders, public.station_tickets, public.table_order_lines, public.line_voids,
  public.bill_discounts, public.bill_payments to service_role;
grant usage on all sequences in schema public to service_role;

-- ---------------------------------------------------------------- an outlet that runs tables gets its floor
-- The first free invoice code in the business for an outlet's name: its initials (Koregaon Park: KP), else its first
-- two or three letters, else the initials with a number (KP2 … K99), else the first free code of three characters.
create or replace function public.free_invoice_code(p_business uuid, p_name text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  words text[] := array_remove(regexp_split_to_array(upper(coalesce(p_name, '')), '[^A-Z0-9]+'), '');
  initials text;
  letters text := array_to_string(words, '');
  chars text[] := string_to_array('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', null);
  c text;
  i int;
begin
  initials := left(array_to_string(array(select left(w, 1) from unnest(words) with ordinality u(w, n) order by n), ''), 3);
  if initials = '' then initials := 'T'; letters := 'T'; end if;
  foreach c in array array[initials, left(letters, 2), left(letters, 3)] loop
    if not exists (select 1 from public.floor_settings where business_id = p_business and invoice_code = c) then return c; end if;
  end loop;
  for i in 2..99 loop
    c := left(initials, 3 - length(i::text)) || i::text;
    if not exists (select 1 from public.floor_settings where business_id = p_business and invoice_code = c) then return c; end if;
  end loop;
  select x.code into c
  from (select a || b || d as code from unnest(chars) a, unnest(chars) b, unnest(chars) d) x
  where not exists (select 1 from public.floor_settings f where f.business_id = p_business and f.invoice_code = x.code)
  limit 1;
  return c;
end $$;

-- The floor of an outlet, made once: its settings (an invoice code free in the business, fresh channel keys) and two
-- stations, Kitchen and Bar. An outlet that already has its floor keeps it as it is: switching it to the POS report and
-- back deletes nothing and makes nothing twice, however its stations have been renamed since.
create or replace function public.floor_setup(p_outlet uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid; n text; made uuid; prev text := current_setting('kanjo.writer', true);
begin
  select business_id, name into b, n from public.outlets where id = p_outlet;
  if b is null or exists (select 1 from public.floor_settings where outlet_id = p_outlet) then return; end if;
  perform pg_advisory_xact_lock(hashtext('invoice-code:' || b::text));
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.floor_settings (outlet_id, invoice_code) values (p_outlet, public.free_invoice_code(b, n))
  on conflict (outlet_id) do nothing
  returning outlet_id into made;
  if made is not null then
    insert into public.stations (outlet_id, name, kind, sort) values (p_outlet, 'Kitchen', 'kitchen', 1), (p_outlet, 'Bar', 'bar', 2);
  end if;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
end $$;

create or replace function public.outlets_floor_setup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.sales_source = 'tables' then perform public.floor_setup(new.id); end if;
  return null;
end $$;
create trigger outlets_floor_setup after insert or update of sales_source on public.outlets
  for each row execute function public.outlets_floor_setup();

-- Outlets that already run tables get their floor now.
do $$
declare o uuid;
begin
  for o in select id from public.outlets where sales_source = 'tables' order by created_at, id loop perform public.floor_setup(o); end loop;
end $$;

-- ---------------------------------------------------------------- the day and the invoice year
-- That day's cash count is recorded. (cash_counted means counted and closed.)
create or replace function public.till_counted(p_outlet uuid, p_date date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.day_closes where outlet_id = p_outlet and business_date = p_date and counted_at is not null)
$$;

-- The business day a table opened at p_at belongs to: that moment's day (India time, from 06:00), or the first day after
-- it whose till isn't counted yet, at most 14 days on (as cash_day).
create or replace function public.tables_day(p_outlet uuid, p_at timestamptz) returns date
language plpgsql stable security definer set search_path = public as $$
declare d date := public.business_date_for(p_at); n int := 0;
begin
  while n < 14 and public.till_counted(p_outlet, d) loop d := d + 1; n := n + 1; end loop;
  return d;
end $$;

-- The financial year (April to March) a date's invoice is numbered in: 2026-12-06 is in '2026-27'.
create or replace function public.invoice_fy(p_date date) returns text
language sql immutable as $$
  select y::text || '-' || lpad(((y + 1) % 100)::text, 2, '0')
  from (select extract(year from p_date)::int - case when extract(month from p_date) < 4 then 1 else 0 end as y) x
$$;

-- ---------------------------------------------------------------- the bill
-- A visit's bill, worked out here and nowhere else. Dishes: the live lines' prices (not waiting, cancelled or voided).
-- Discounts: the approved ones on the whole bill (no line) or on a live line; one on a line since voided or cancelled
-- (or still waiting) doesn't count. Base: dishes less discounts, never below zero. Service: the business's service rate on
-- the base. CGST and SGST: each half the business's GST rate on base plus service. Every amount is rounded half up to the
-- paisa on its own (numeric round() rounds halves away from zero, which is up for these amounts, all zero or more).
-- rev: the visit's rev, so a payment can tell the bill hasn't changed since it was shown. No row for an unknown visit.
create or replace function public.bill_totals(p_visit uuid)
returns table (dishes_kobo bigint, discounts_kobo bigint, base_kobo bigint, service_kobo bigint, cgst_kobo bigint, sgst_kobo bigint,
               gst_kobo bigint, total_kobo bigint, rev bigint)
language sql stable security definer set search_path = public as $$
  with v as (
    select v.rev as v_rev, b.gst_rate_bp, b.service_charge_bp,
           (select coalesce(sum(l.price_kobo), 0) from public.table_order_lines l
             where l.visit_id = v.id and l.status not in ('waiting', 'cancelled', 'voided'))::bigint as dishes,
           (select coalesce(sum(d.amount_kobo), 0) from public.bill_discounts d
             where d.visit_id = v.id and d.status = 'approved'
               and (d.line_id is null
                    or exists (select 1 from public.table_order_lines l
                                where l.id = d.line_id and l.status not in ('waiting', 'cancelled', 'voided'))))::bigint as disc
    from public.visits v join public.outlets o on o.id = v.outlet_id join public.businesses b on b.id = o.business_id
    where v.id = p_visit
  ), s as (
    select v.*, greatest(v.dishes - v.disc, 0) as base from v
  ), c as (
    select s.*, round(s.base::numeric * s.service_charge_bp / 10000)::bigint as service from s
  ), g as (
    select c.*, round((c.base + c.service)::numeric * c.gst_rate_bp / 20000)::bigint as half from c
  )
  select g.dishes, g.disc, g.base, g.service, g.half, g.half, 2 * g.half, g.base + g.service + 2 * g.half, g.v_rev from g
$$;

-- ---------------------------------------------------------------- shared checks for the floor's functions
-- A live place at the outlet in one of the roles, or as staff with the duty (when one is named).
create or replace function public.floor_member(p_outlet uuid, p_person uuid, p_roles public.app_role[], p_duty text default null)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m
                 where m.person_id = p_person and m.outlet_id = p_outlet
                   and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
                   and (m.role = any (p_roles) or (p_duty is not null and m.role = 'staff' and p_duty = any (m.duties))))
$$;

create or replace function public.is_floor_outlet(p_outlet uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select o.sales_source = 'tables' from public.outlets o where o.id = p_outlet), false)
$$;

-- The gate every floor function starts with: the person first (so an outsider learns nothing about the outlet), then
-- the outlet runs tables.
create or replace function public.floor_gate(p_outlet uuid, p_by uuid, p_roles public.app_role[], p_duty text, p_refusal text)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_outlet is null or p_by is null or not public.floor_member(p_outlet, p_by, p_roles, p_duty) then
    raise exception '%', p_refusal;
  end if;
  if not public.is_floor_outlet(p_outlet) then raise exception 'this outlet doesn''t run tables'; end if;
end $$;

-- Something on the outlet's staff screens changed: its rev goes up; the answer is the channel to ping.
create or replace function public.bump_floor(p_outlet uuid) returns text
language plpgsql security definer set search_path = public as $$
declare k text; prev text := current_setting('kanjo.writer', true);
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.floor_settings set rev = rev + 1 where outlet_id = p_outlet returning live_key into k;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return 'floor:' || k;
end $$;

-- Something on the outlet's guest menu changed: its menu_rev goes up; the answer is the channel to ping.
create or replace function public.bump_menu(p_outlet uuid) returns text
language plpgsql security definer set search_path = public as $$
declare k text; prev text := current_setting('kanjo.writer', true);
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.floor_settings set menu_rev = menu_rev + 1 where outlet_id = p_outlet returning menu_key into k;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return 'menu:' || k;
end $$;

-- ---------------------------------------------------------------- the floor settings
-- Whether guests order from their phones, the brand colour (#rrggbb) and logo the guest page shows, and the invoice
-- code. Null or blank clears the colour or the logo; null keeps whether guests order and the invoice code. The invoice
-- code is unique within the business and can't change once a bill carries it (its numbers would no longer be one
-- series). Guests and staff both see these: both channels are pinged.
create or replace function public.save_floor_settings(p_outlet uuid, p_by uuid, p_guest_ordering boolean, p_brand_colour text,
  p_logo_path text, p_invoice_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  f public.floor_settings%rowtype;
  v_colour text := nullif(lower(btrim(coalesce(p_brand_colour, ''))), '');
  v_logo text := nullif(btrim(coalesce(p_logo_path, '')), '');
  v_code text := nullif(upper(btrim(coalesce(p_invoice_code, ''))), '');
  prev text := current_setting('kanjo.writer', true);
  c text;
begin
  perform public.floor_gate(p_outlet, p_by, array['owner', 'gm']::public.app_role[], null, 'only the owner or the GM changes the floor settings');
  if v_colour is not null and v_colour !~ '^#[0-9a-f]{6}$' then raise exception 'give the brand colour as a hex code, like #1f6f4a'; end if;
  if char_length(v_logo) > 300 then raise exception 'the logo''s path is too long'; end if;
  if v_code is not null and v_code !~ '^[A-Z0-9]{1,3}$' then raise exception 'the invoice code is 1 to 3 letters or digits'; end if;
  select * into f from public.floor_settings where outlet_id = p_outlet for update;
  v_code := coalesce(v_code, f.invoice_code);
  if v_code <> f.invoice_code then
    perform pg_advisory_xact_lock(hashtext('invoice-code:' || f.business_id::text));
    if exists (select 1 from public.floor_settings where business_id = f.business_id and invoice_code = v_code and outlet_id <> p_outlet) then
      raise exception 'another outlet already uses the invoice code %', v_code;
    end if;
    if exists (select 1 from public.visits where outlet_id = p_outlet and invoice_seq is not null) then
      raise exception 'the invoice code can''t change once bills carry it';
    end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.floor_settings set guest_ordering = coalesce(p_guest_ordering, guest_ordering), brand_colour = v_colour, logo_path = v_logo,
    invoice_code = v_code, rev = rev + 1, menu_rev = menu_rev + 1
  where outlet_id = p_outlet
  returning * into f;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'save_floor_settings', jsonb_build_object('outlet', p_outlet, 'guest_ordering', f.guest_ordering, 'brand_colour', f.brand_colour,
                                                          'logo_path', f.logo_path, 'invoice_code', f.invoice_code));
  return jsonb_build_object('id', p_outlet, 'pings', jsonb_build_array('floor:' || f.live_key, 'menu:' || f.menu_key));
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'floor_settings_invoice_code' then raise exception 'another outlet already uses that invoice code'; end if;
  raise;
end $$;

-- ---------------------------------------------------------------- stations
-- A new station (p_id null) or a change to one of the outlet's. A station that active dishes still go to, or that still
-- has tickets to finish (new, preparing or ready), can't be switched off.
create or replace function public.save_station(p_outlet uuid, p_by uuid, p_id uuid, p_name text, p_kind text, p_sort int, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  k text := lower(btrim(coalesce(p_kind, '')));
  s public.stations%rowtype;
  v_id uuid := p_id;
  taken text; ping text; c text;
  prev text := current_setting('kanjo.writer', true);
begin
  perform public.floor_gate(p_outlet, p_by, array['owner', 'gm']::public.app_role[], null, 'only the owner or the GM changes the stations');
  if p_id is not null then
    select * into s from public.stations where id = p_id and outlet_id = p_outlet for update;
    if not found then raise exception 'that station isn''t at this outlet'; end if;
  end if;
  if char_length(n) not between 1 and 40 then raise exception 'give the station a name of 1 to 40 characters'; end if;
  if k not in ('kitchen', 'bar') then raise exception 'a station is a kitchen or a bar'; end if;
  select name into taken from public.stations where outlet_id = p_outlet and lower(name) = lower(n) and id is distinct from p_id;
  if taken is not null then raise exception 'there is already a station called %', taken; end if;
  if p_id is not null and s.active and not coalesce(p_active, s.active)
     and exists (select 1 from public.dishes where station_id = p_id and active and prep_minutes > 0) then
    raise exception 'dishes still go to this station: move them to another station first';
  end if;
  if p_id is not null and s.active and not coalesce(p_active, s.active)
     and exists (select 1 from public.station_tickets where station_id = p_id and status in ('new', 'preparing', 'ready')) then
    raise exception 'this station still has tickets to finish: finish them first';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_id is null then
    insert into public.stations (outlet_id, name, kind, sort, active) values (p_outlet, n, k, coalesce(p_sort, 0), coalesce(p_active, true))
    returning id into v_id;
  else
    update public.stations set name = n, kind = k, sort = coalesce(p_sort, sort), active = coalesce(p_active, active) where id = p_id;
  end if;
  ping := public.bump_floor(p_outlet);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'save_station', jsonb_build_object('outlet', p_outlet, 'station', v_id, 'name', n, 'kind', k, 'new', p_id is null));
  return jsonb_build_object('id', v_id, 'pings', jsonb_build_array(ping));
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'stations_outlet_name' then raise exception 'there is already a station with that name'; end if;
  raise;
end $$;

-- ---------------------------------------------------------------- the menu
-- A new category (p_id null) or a change to one of the outlet's.
create or replace function public.save_category(p_outlet uuid, p_by uuid, p_id uuid, p_name text, p_sort int, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_id uuid := p_id;
  taken text; ping text; c text;
  prev text := current_setting('kanjo.writer', true);
begin
  perform public.floor_gate(p_outlet, p_by, array['owner', 'gm']::public.app_role[], null, 'only the owner or the GM changes the menu');
  if p_id is not null and not exists (select 1 from public.menu_categories where id = p_id and outlet_id = p_outlet) then
    raise exception 'that category isn''t on this menu';
  end if;
  if char_length(n) not between 1 and 60 then raise exception 'give the category a name of 1 to 60 characters'; end if;
  select name into taken from public.menu_categories where outlet_id = p_outlet and lower(name) = lower(n) and id is distinct from p_id;
  if taken is not null then raise exception 'there is already a category called %', taken; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_id is null then
    insert into public.menu_categories (outlet_id, name, sort, active) values (p_outlet, n, coalesce(p_sort, 0), coalesce(p_active, true))
    returning id into v_id;
  else
    update public.menu_categories set name = n, sort = coalesce(p_sort, sort), active = coalesce(p_active, active) where id = p_id;
  end if;
  ping := public.bump_menu(p_outlet);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'save_category', jsonb_build_object('outlet', p_outlet, 'category', v_id, 'name', n, 'new', p_id is null));
  return jsonb_build_object('id', v_id, 'pings', jsonb_build_array(ping));
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'menu_categories_outlet_name' then raise exception 'there is already a category with that name'; end if;
  raise;
end $$;

-- A new dish (p_id null) or a change to one of the outlet's. p_dish's keys: category_id, name, description, price_kobo
-- (paise), prep_minutes, station_id, diet, photo_path, sort, active. A new dish needs category_id, name, price_kobo and
-- prep_minutes; a change touches only the keys sent. A dish that takes preparation goes to one of the outlet's active
-- stations; one that takes none (prep_minutes 0) skips the stations and keeps none.
create or replace function public.save_dish(p_outlet uuid, p_by uuid, p_id uuid, p_dish jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  d jsonb := coalesce(p_dish, '{}'::jsonb);
  cur public.dishes%rowtype;
  k text; v text;
  v_category uuid; v_name text; v_desc text; v_price bigint; v_prep int; v_station uuid; v_station_on boolean; v_diet text; v_photo text;
  v_sort int := 0; v_active boolean := true;
  v_id uuid := p_id; ping text;
  prev text := current_setting('kanjo.writer', true);
begin
  perform public.floor_gate(p_outlet, p_by, array['owner', 'gm']::public.app_role[], null, 'only the owner or the GM changes the menu');
  if jsonb_typeof(d) <> 'object' then raise exception 'the dish must be a JSON object'; end if;
  for k in select jsonb_object_keys(d) loop
    if k not in ('category_id', 'name', 'description', 'price_kobo', 'prep_minutes', 'station_id', 'diet', 'photo_path', 'sort', 'active') then
      raise exception 'there is no dish field called %', k;
    end if;
  end loop;
  if p_id is not null then
    select * into cur from public.dishes where id = p_id and outlet_id = p_outlet for update;
    if not found then raise exception 'that dish isn''t on this menu'; end if;
    v_category := cur.category_id; v_name := cur.name; v_desc := cur.description; v_price := cur.price_kobo; v_prep := cur.prep_minutes;
    v_station := cur.station_id; v_diet := cur.diet; v_photo := cur.photo_path; v_sort := cur.sort; v_active := cur.active;
  end if;

  if d ? 'category_id' then
    v := nullif(btrim(coalesce(d->>'category_id', '')), '');
    v_category := case when v ~* uuid_re then v::uuid end;
  end if;
  if v_category is null then raise exception 'pick the dish''s category'; end if;
  if not exists (select 1 from public.menu_categories where id = v_category and outlet_id = p_outlet) then
    raise exception 'pick a category from this menu';
  end if;

  if d ? 'name' then v_name := btrim(regexp_replace(coalesce(d->>'name', ''), '\s+', ' ', 'g')); end if;
  if char_length(coalesce(v_name, '')) not between 1 and 80 then raise exception 'give the dish a name of 1 to 80 characters'; end if;

  if d ? 'description' then v_desc := nullif(btrim(coalesce(d->>'description', '')), ''); end if;
  if char_length(v_desc) > 300 then raise exception 'keep the description to 300 characters'; end if;

  if d ? 'price_kobo' then
    v := btrim(coalesce(d->>'price_kobo', ''));
    v_price := case when v ~ '^[0-9]{1,12}$' then v::bigint end;
  end if;
  if coalesce(v_price, 0) <= 0 then raise exception 'give the dish a price above zero'; end if;

  if d ? 'prep_minutes' then
    v := btrim(coalesce(d->>'prep_minutes', ''));
    v_prep := case when v ~ '^[0-9]{1,3}$' then v::int end;
  end if;
  if v_prep is null or v_prep > 240 then raise exception 'the preparation time is 0 to 240 minutes'; end if;

  if d ? 'station_id' then
    v := nullif(btrim(coalesce(d->>'station_id', '')), '');
    if v is not null and v !~* uuid_re then raise exception 'pick a station from this outlet'; end if;
    v_station := v::uuid;
  end if;
  -- Held for share until the end, so the station can't be switched off between this check and the save.
  if v_station is not null then
    select active into v_station_on from public.stations where id = v_station and outlet_id = p_outlet for share;
    if not found then raise exception 'pick a station from this outlet'; end if;
  end if;
  if v_prep = 0 then
    v_station := null;
  elsif v_station is null then
    raise exception 'pick the station that prepares it';
  end if;

  if d ? 'diet' then v_diet := nullif(lower(btrim(coalesce(d->>'diet', ''))), ''); end if;
  if v_diet is not null and v_diet not in ('veg', 'non_veg', 'egg') then raise exception 'mark the dish veg, non-veg or egg'; end if;

  if d ? 'photo_path' then v_photo := nullif(btrim(coalesce(d->>'photo_path', '')), ''); end if;
  if char_length(v_photo) > 300 then raise exception 'the photo''s path is too long'; end if;

  if d ? 'sort' and jsonb_typeof(d->'sort') <> 'null' then
    v := btrim(coalesce(d->>'sort', ''));
    if v !~ '^-?[0-9]{1,6}$' then raise exception 'the sort order is a whole number'; end if;
    v_sort := v::int;
  end if;
  if d ? 'active' and jsonb_typeof(d->'active') <> 'null' then
    if jsonb_typeof(d->'active') <> 'boolean' then raise exception 'say whether the dish is on the menu'; end if;
    v_active := (d->>'active')::boolean;
  end if;
  -- Only a dish on the menu needs its station on: one left off the menu on a switched-off station can still be edited.
  if v_active and v_prep > 0 and not v_station_on then raise exception 'that station is switched off'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  if p_id is null then
    insert into public.dishes (outlet_id, category_id, name, description, price_kobo, prep_minutes, station_id, diet, photo_path, sort, active)
    values (p_outlet, v_category, v_name, v_desc, v_price, v_prep, v_station, v_diet, v_photo, v_sort, v_active)
    returning id into v_id;
  else
    update public.dishes set category_id = v_category, name = v_name, description = v_desc, price_kobo = v_price, prep_minutes = v_prep,
      station_id = v_station, diet = v_diet, photo_path = v_photo, sort = v_sort, active = v_active
    where id = p_id;
  end if;
  ping := public.bump_menu(p_outlet);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'save_dish', jsonb_build_object('outlet', p_outlet, 'dish', v_id, 'name', v_name, 'price_kobo', v_price, 'new', p_id is null));
  return jsonb_build_object('id', v_id, 'pings', jsonb_build_array(ping));
end $$;

-- Sold out, or back on: the owner, the GM, or a cook at the outlet.
create or replace function public.set_dish_available(p_dish uuid, p_by uuid, p_available boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o uuid := (select outlet_id from public.dishes where id = p_dish);
  refusal constant text := 'only the owner, the GM or the kitchen marks a dish sold out';
  floor_ping text;
  menu_ping text;
  prev text := current_setting('kanjo.writer', true);
begin
  if o is null then raise exception '%', refusal; end if;
  perform public.floor_gate(o, p_by, array['owner', 'gm']::public.app_role[], 'kitchen', refusal);
  if p_available is null then raise exception 'say whether the dish is available'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.dishes set available = p_available where id = p_dish;
  -- The station screens and the waiters' take-order screens show availability too, not just the guest menus.
  floor_ping := public.bump_floor(o);
  menu_ping := public.bump_menu(o);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'set_dish_available', jsonb_build_object('outlet', o, 'dish', p_dish, 'available', p_available));
  return jsonb_build_object('id', p_dish, 'pings', jsonb_build_array(floor_ping, menu_ping));
end $$;

-- ---------------------------------------------------------------- tables
-- A new table (p_id null, with a fresh QR token) or a change to one of the outlet's. A table with an open bill can't be
-- switched off.
create or replace function public.save_table(p_outlet uuid, p_by uuid, p_id uuid, p_label text, p_seats int, p_sort int, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n text := btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g'));
  t public.dining_tables%rowtype;
  v_id uuid := p_id;
  taken text; ping text; c text;
  prev text := current_setting('kanjo.writer', true);
begin
  perform public.floor_gate(p_outlet, p_by, array['owner', 'gm']::public.app_role[], null, 'only the owner or the GM changes the tables');
  if p_id is not null then
    select * into t from public.dining_tables where id = p_id and outlet_id = p_outlet for update;
    if not found then raise exception 'that table isn''t at this outlet'; end if;
  end if;
  if char_length(n) not between 1 and 20 then raise exception 'give the table a name of 1 to 20 characters'; end if;
  if p_seats is not null and p_seats not between 1 and 50 then raise exception 'seats are a number from 1 to 50'; end if;
  select label into taken from public.dining_tables where outlet_id = p_outlet and lower(label) = lower(n) and id is distinct from p_id;
  if taken is not null then raise exception 'there is already a table called %', taken; end if;
  if p_id is not null and t.active and not coalesce(p_active, t.active)
     and exists (select 1 from public.visits where table_id = p_id and status = 'open') then
    raise exception 'this table has an open bill: settle it before switching the table off';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_id is null then
    insert into public.dining_tables (outlet_id, label, seats, sort, active) values (p_outlet, n, p_seats, coalesce(p_sort, 0), coalesce(p_active, true))
    returning id into v_id;
  else
    update public.dining_tables set label = n, seats = p_seats, sort = coalesce(p_sort, sort), active = coalesce(p_active, active) where id = p_id;
  end if;
  ping := public.bump_floor(p_outlet);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'save_table', jsonb_build_object('outlet', p_outlet, 'table', v_id, 'label', n, 'new', p_id is null));
  return jsonb_build_object('id', v_id, 'pings', jsonb_build_array(ping));
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'dining_tables_outlet_label' then raise exception 'there is already a table with that name'; end if;
  raise;
end $$;

-- A new QR code for a table: the old one stops working at once (nothing answers its token any more).
create or replace function public.replace_table_token(p_table uuid, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o uuid := (select outlet_id from public.dining_tables where id = p_table);
  refusal constant text := 'only the owner or the GM changes the tables';
  ping text;
  prev text := current_setting('kanjo.writer', true);
begin
  if o is null then raise exception '%', refusal; end if;
  perform public.floor_gate(o, p_by, array['owner', 'gm']::public.app_role[], null, refusal);
  perform set_config('kanjo.writer', 'fn', true);
  update public.dining_tables set token = public.new_table_token() where id = p_table;
  ping := public.bump_floor(o);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail) values (p_by, 'replace_table_token', jsonb_build_object('outlet', o, 'table', p_table));
  return jsonb_build_object('id', p_table, 'pings', jsonb_build_array(ping));
end $$;

-- ---------------------------------------------------------------- privileges on the functions
-- The policies' two helpers are for signed-in people (and the server); everything else is the server's only.
revoke execute on function public.viewer_outlets() from public, anon;
revoke execute on function public.viewer_floor_outlets() from public, anon;
grant execute on function public.viewer_outlets() to authenticated, service_role;
grant execute on function public.viewer_floor_outlets() to authenticated, service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.new_secret_key()', 'public.new_table_token()', 'public.free_invoice_code(uuid, text)', 'public.floor_setup(uuid)',
    'public.till_counted(uuid, date)', 'public.tables_day(uuid, timestamptz)', 'public.invoice_fy(date)', 'public.bill_totals(uuid)',
    'public.floor_member(uuid, uuid, public.app_role[], text)', 'public.is_floor_outlet(uuid)',
    'public.floor_gate(uuid, uuid, public.app_role[], text, text)', 'public.bump_floor(uuid)', 'public.bump_menu(uuid)',
    'public.save_floor_settings(uuid, uuid, boolean, text, text, text)',
    'public.save_station(uuid, uuid, uuid, text, text, integer, boolean)', 'public.save_category(uuid, uuid, uuid, text, integer, boolean)',
    'public.save_dish(uuid, uuid, uuid, jsonb)', 'public.set_dish_available(uuid, uuid, boolean)',
    'public.save_table(uuid, uuid, uuid, text, integer, integer, boolean)', 'public.replace_table_token(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
