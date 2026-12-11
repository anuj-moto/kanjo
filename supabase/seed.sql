-- LOCAL DEVELOPMENT ONLY. `supabase start` and `supabase db reset` load this after the migrations, and so does the
-- isolated test stack (supabase/test-stack links to this file). `supabase db push` never sends it to the hosted project.
-- People and suppliers on the fixed ids of tests/01_seed.sql, and the walkthrough day of tests/03_walkthrough_day.sql
-- (the same ten entries at the same times, at an Indian outlet's prices), posted through post_entry so every rule and
-- the seal apply. Ends on these books: 10 entries, ₹10,32,530 each side, ₹1,82,610 owed to suppliers, cash ₹73,950,
-- bank ₹7,03,658.
-- Both outlets belong to one business, GST-registered in Maharashtra, with the emailed POS report switched on. A
-- second, smaller business in Karnataka has its own owner, to show that businesses never see each other, and one
-- platform admin (no place at any outlet) runs the console. Times are India time (IST).
-- The first business has a third outlet, Lower Parel, that runs table service (its sales come from its tables): a small
-- Indian menu, tables 1 to 8, a waiter and a cook. Its floor settings and its two stations, Kitchen and Bar, come with
-- the outlet (a trigger makes them).

insert into public.businesses (id, name, legal_name, gstin, address, state, gst_rate_bp, service_charge_bp, pos_email_enabled) values
  ('cccccccc-0000-0000-0000-000000000001', 'Saffron & Salt Hospitality', 'Saffron and Salt Hospitality Private Limited', '27AAPCS1234F1ZD',
   '14 Hill Road, Bandra West, Mumbai 400050', 'Maharashtra', 500, 0, true),
  ('cccccccc-0000-0000-0000-000000000002', 'Tapri Corner Café', 'Tapri Corner Foods LLP', '29AAQFT4321K1ZO',
   '22, 12th Main Road, Indiranagar, Bengaluru 560038', 'Karnataka', 500, 0, false);
insert into public.outlets (id, name, business_id, kind, address, city, phone, hours, seats) values
  ('11111111-1111-1111-1111-111111111111', 'Bandra', 'cccccccc-0000-0000-0000-000000000001', 'restaurant',
   '14 Hill Road, Bandra West', 'Mumbai', '+919800000011', '12 noon to 11:30 pm', 80),
  ('22222222-2222-2222-2222-222222222222', 'Koregaon Park', 'cccccccc-0000-0000-0000-000000000001', 'restaurant',
   'Lane 6, North Main Road, Koregaon Park', 'Pune', '+919800000012', '12 noon to 11:30 pm', 64),
  ('33333333-3333-3333-3333-333333333333', 'Indiranagar', 'cccccccc-0000-0000-0000-000000000002', 'cafe',
   '22, 12th Main Road, Indiranagar', 'Bengaluru', '+919800000013', '8 am to 10 pm', 24);
insert into public.outlets (id, name, business_id, kind, address, city, phone, hours, seats, sales_source) values
  ('44444444-4444-4444-4444-444444444444', 'Lower Parel', 'cccccccc-0000-0000-0000-000000000001', 'restaurant',
   'Kamala Mills Compound, Senapati Bapat Marg, Lower Parel', 'Mumbai', '+919800000014', '12 noon to 1 am', 40, 'tables');
insert into public.people (id, display_name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Vikram Mehta (owner)'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Priya Nair (accountant)'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'Kavita Rao (GM)'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'Ravi Kumar (receiver)'),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'Suresh Patil (former receiver)'),
  ('aaaaaaaa-0000-0000-0000-000000000006', 'Sanjay Shetty (head chef)'),
  ('aaaaaaaa-0000-0000-0000-000000000007', 'Neha Iyer (owner)'),
  ('aaaaaaaa-0000-0000-0000-000000000008', 'Ananya Desai (platform admin)'),
  ('aaaaaaaa-0000-0000-0000-000000000009', 'Rohit Sawant (waiter)'),
  ('aaaaaaaa-0000-0000-0000-000000000010', 'Meena Pawar (cook)');
-- Local sign-in: each seeded person's phone and PIN, for development only. The live database never runs this file;
-- its first account, a platform admin, is made by `npm run bootstrap -w @kanjo/web` (refused here: the seed has one).
--   Vikram +919800000001 / 410261   Priya +919800000002 / 520372   Kavita +919800000003 / 630483
--   Ravi +919800000004 / 740594   Suresh +919800000005 / 850605   Sanjay +919800000006 / 960716
--   Neha (Tapri Corner Café) +919800000007 / 170827   Ananya (platform console, /platform) +919800000008 / 280938
--   Rohit (waiter, Lower Parel) +919800000009 / 391846   Meena (cook, Lower Parel) +919800000010 / 502957
update public.people p set phone = v.phone, pin_hash = extensions.crypt(v.pin, extensions.gen_salt('bf', 10)), pin_set_at = now()
from (values ('aaaaaaaa-0000-0000-0000-000000000001', '+919800000001', '410261'), ('aaaaaaaa-0000-0000-0000-000000000002', '+919800000002', '520372'),
             ('aaaaaaaa-0000-0000-0000-000000000003', '+919800000003', '630483'), ('aaaaaaaa-0000-0000-0000-000000000004', '+919800000004', '740594'),
             ('aaaaaaaa-0000-0000-0000-000000000005', '+919800000005', '850605'), ('aaaaaaaa-0000-0000-0000-000000000006', '+919800000006', '960716'),
             ('aaaaaaaa-0000-0000-0000-000000000007', '+919800000007', '170827'), ('aaaaaaaa-0000-0000-0000-000000000008', '+919800000008', '280938'),
             ('aaaaaaaa-0000-0000-0000-000000000009', '+919800000009', '391846'), ('aaaaaaaa-0000-0000-0000-000000000010', '+919800000010', '502957')) as v(id, phone, pin)
where p.id = v.id::uuid;
-- Places start on a fixed day, so the former receiver's fixed leaving day always comes after their start.
insert into public.memberships (person_id, outlet_id, role, duties, active_from, active_to) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'owner', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'owner', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'accountant', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'gm', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'gm', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'staff', '{receiving}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 'staff', '{receiving}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'staff', '{receiving}', date '2025-10-01', date '2026-10-01'),
  ('aaaaaaaa-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', 'staff', '{ordering}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000007', '33333333-3333-3333-3333-333333333333', 'owner', '{}', date '2025-10-01', null),
  -- Lower Parel, table service: the owner, the GM and the accountant, a waiter (serves tables) and a cook.
  ('aaaaaaaa-0000-0000-0000-000000000001', '44444444-4444-4444-4444-444444444444', 'owner', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000002', '44444444-4444-4444-4444-444444444444', 'accountant', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000003', '44444444-4444-4444-4444-444444444444', 'gm', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000009', '44444444-4444-4444-4444-444444444444', 'staff', '{service}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000010', '44444444-4444-4444-4444-444444444444', 'staff', '{kitchen}', date '2025-10-01', null);
-- The platform admin who runs the console: a person with no place at any outlet, so no business's data is theirs.
insert into public.platform_admins (person_id) values ('aaaaaaaa-0000-0000-0000-000000000008');
insert into public.suppliers (id, outlet_id, name) values
  ('bbbbbbbb-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Fresh Farm Vegetables'),
  ('bbbbbbbb-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Konkan Coast Seafood'),
  ('bbbbbbbb-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'City Beverages'),
  ('bbbbbbbb-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Vashi Grain Traders'),
  ('bbbbbbbb-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'Mandai Vegetable Traders'),
  ('bbbbbbbb-0000-0000-0000-000000000006', '33333333-3333-3333-3333-333333333333', 'Ulsoor Milk Supply');

-- Contact details and payment terms: a bill on credit is due this many days after it arrives, unless a date is set.
update public.suppliers set phone = v.phone, contact_name = v.contact, supplies = v.supplies, payment_terms_days = v.terms
from (values ('bbbbbbbb-0000-0000-0000-000000000001', '+919820012301', 'Ramesh', 'Vegetables', 7),
             ('bbbbbbbb-0000-0000-0000-000000000002', '+919820012302', 'Sandeep', 'Fish and seafood', 14),
             ('bbbbbbbb-0000-0000-0000-000000000003', '+919820012303', 'Farhan', 'Drinks', 7),
             ('bbbbbbbb-0000-0000-0000-000000000004', '+919820012304', 'Mahesh', 'Rice, dal, atta and oil', 30),
             ('bbbbbbbb-0000-0000-0000-000000000005', '+919820012305', 'Ganesh', 'Vegetables', 3),
             ('bbbbbbbb-0000-0000-0000-000000000006', '+919820012306', 'Lakshmi', 'Milk, curd and paneer', 7)) as v(id, phone, contact, supplies, terms)
where suppliers.id = v.id::uuid;

-- The walkthrough day at Bandra. Days lock at 11:00 the next morning, so each posting sets the clock to when it happened.
set kanjo.test_clock = '2026-10-25 22:00+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-25','opening','Balances brought forward, agreed to supplier statements','opening',
  '[{"account":"1000","debit":5000000},{"account":"1020","debit":65000000},
    {"account":"2000","credit":1860000,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"},
    {"account":"2000","credit":4250000,"supplier":"bbbbbbbb-0000-0000-0000-000000000002"},
    {"account":"2000","credit":2680000,"supplier":"bbbbbbbb-0000-0000-0000-000000000003"},
    {"account":"2000","credit":12845000,"supplier":"bbbbbbbb-0000-0000-0000-000000000004"},
    {"account":"3900","credit":48365000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000002');

set kanjo.test_clock = '2026-10-26 09:40+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Fresh Farm Vegetables INV-4471','bill:veg:INV-4471',
  '[{"account":"5000","debit":752000},{"account":"2000","credit":752000,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000004');

set kanjo.test_clock = '2026-10-26 10:52+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Konkan Coast Seafood KCS-2291','bill:fish:KCS-2291',
  '[{"account":"5000","debit":2800000},{"account":"2000","credit":2800000,"supplier":"bbbbbbbb-0000-0000-0000-000000000002"}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000001');

set kanjo.test_clock = '2026-10-26 12:30+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Bandra supermarket receipt','bill:market:1230',
  '[{"account":"5000","debit":235000},{"account":"1000","credit":235000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000004');
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','cost','Generator diesel, 60 litres','cost:diesel:1026',
  '[{"account":"6100","debit":552000},{"account":"1020","credit":552000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000001');

-- The day's sales take the 5% GST out of the takings: card, cash, UPI (with transfers) and one guest on account. Posted
-- as the books posted sales before the tax split (every tax in 2300, UPI straight to the bank): the day the one-time
-- correction on Reconcile moves to CGST and SGST.
set kanjo.test_clock = '2026-10-27 00:40+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','sales','Sales, 2026-10-26','sales:1026',
  '[{"account":"1010","debit":5220000},{"account":"1000","debit":2650000},{"account":"1020","debit":7800000},
    {"account":"1100","debit":500000},{"account":"4900","debit":330000},{"account":"4000","credit":15730000},{"account":"2300","credit":770000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000003');
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','cash_count','Cash count difference','cash:1026',
  '[{"account":"6900","debit":20000},{"account":"1000","credit":20000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000003');

set kanjo.test_clock = '2026-10-27 10:20+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Fresh Farm Vegetables INV-4478','bill:veg:INV-4478',
  '[{"account":"5000","debit":124000},{"account":"2000","credit":124000,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000004');

set kanjo.test_clock = '2026-10-27 15:00+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-27','settlement','Card settlement, CS-1026','settle:1026',
  '[{"account":"1020","debit":5167800},{"account":"6700","debit":52200},{"account":"1010","credit":5220000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000002');

set kanjo.test_clock = '2026-11-02 10:00+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-11-02','payment','Payment to Konkan Coast Seafood, NEFT-2','pay:fish:1102',
  '[{"account":"2000","debit":7050000,"supplier":"bbbbbbbb-0000-0000-0000-000000000002"},{"account":"1020","credit":7050000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000001');

reset kanjo.test_clock;

-- posted_at comes from the database's real clock, so restamp each entry with the walkthrough time it happened.
-- Fake data only: the append-only guard is paused for this one statement. The seal does not cover posted_at.
set constraints all immediate; -- run the pending balance checks now; a table with checks still queued can't be altered
alter table public.journal_entries disable trigger journal_entries_append_only;
update public.journal_entries e set posted_at = t.at::timestamptz
from (values
  ('opening', '2026-10-25 22:00+05:30'), ('bill:veg:INV-4471', '2026-10-26 09:40+05:30'), ('bill:fish:KCS-2291', '2026-10-26 10:52+05:30'),
  ('bill:market:1230', '2026-10-26 12:30+05:30'), ('cost:diesel:1026', '2026-10-26 12:30+05:30'), ('sales:1026', '2026-10-27 00:40+05:30'),
  ('cash:1026', '2026-10-27 00:40+05:30'), ('bill:veg:INV-4478', '2026-10-27 10:20+05:30'), ('settle:1026', '2026-10-27 15:00+05:30'),
  ('pay:fish:1102', '2026-11-02 10:00+05:30')
) as t(key, at)
where e.idempotency_key = t.key;
alter table public.journal_entries enable trigger journal_entries_append_only;

-- App phase 1, receiving. Supplier names as bills print them, and the walkthrough's two credit bills as documents with
-- their lines, so the price check has a history (tomatoes ₹900 a crate, pomfret ₹900 a kilo). Then two bills a check
-- stopped, one waiting for the GM and one for the owner. None of this adds a journal entry: the books above are unchanged.
insert into public.supplier_aliases (outlet_id, supplier_id, alias) values
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000001', 'Fresh Farm Vegetables Pvt Ltd'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000001', 'FFV Dadar'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000002', 'Konkan Coast Seafood Co'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000003', 'City Beverages Distributors'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000004', 'Vashi Grain Traders and Co');

set kanjo.writer = 'fn'; -- documents, exceptions and orders are otherwise written only by their database functions

-- Orders. The vegetables are a standing order the GM approved on the first night; today's drinks are approved;
-- the chef's message last night asked for pomfret (waiting for the GM) and rice, which the GM sent on to the owner
-- because rice was never bought before and has no price.
insert into public.order_requests (outlet_id, created_by, text, reader, created_at) values
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000006',
   E'Konkan: pomfret 8kg\nVashi: basmati rice 10 bags', 'off', now() - interval '13 hours');

insert into public.orders (outlet_id, supplier_id, request_id, for_date, status, standing, note, created_by, created_at,
  escalated_by, escalated_at, decided_by, decided_at) values
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000001', null, '2026-10-26', 'approved', true, null,
   'aaaaaaaa-0000-0000-0000-000000000006', '2026-10-25 21:10+05:30', null, null, 'aaaaaaaa-0000-0000-0000-000000000003', '2026-10-25 21:30+05:30'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000003', null, public.business_date_for(now()), 'approved', false, null,
   'aaaaaaaa-0000-0000-0000-000000000006', now() - interval '14 hours', null, null, 'aaaaaaaa-0000-0000-0000-000000000003', now() - interval '13 hours 30 minutes'),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000002', (select max(id) from public.order_requests), public.business_date_for(now()) + 1, 'submitted', false, null,
   'aaaaaaaa-0000-0000-0000-000000000006', now() - interval '13 hours', null, null, null, null),
  ('11111111-1111-1111-1111-111111111111', 'bbbbbbbb-0000-0000-0000-000000000004', (select max(id) from public.order_requests), public.business_date_for(now()) + 1, 'escalated', false,
   'New item: rice was never bought, so there is no price to check it against.',
   'aaaaaaaa-0000-0000-0000-000000000006', now() - interval '13 hours', 'aaaaaaaa-0000-0000-0000-000000000003', now() - interval '12 hours', null, null);

insert into public.order_lines (order_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo)
select o.id, 1, l.no, l.item, btrim(regexp_replace(lower(l.item), '[^a-z0-9]+', ' ', 'g')), l.qty, l.price, l.price::bigint * l.qty / 1000
from public.orders o
join (values ('bbbbbbbb-0000-0000-0000-000000000001', 1, 'Tomatoes (crate)', 4000, 90000), ('bbbbbbbb-0000-0000-0000-000000000001', 2, 'Onions (bag)', 2000, 160000),
             ('bbbbbbbb-0000-0000-0000-000000000001', 3, 'Capsicum (kg)', 6000, 12000),
             ('bbbbbbbb-0000-0000-0000-000000000003', 1, 'Soft drinks (crate)', 10000, 48000),
             ('bbbbbbbb-0000-0000-0000-000000000002', 1, 'Pomfret (kg)', 8000, 90000),
             ('bbbbbbbb-0000-0000-0000-000000000004', 1, 'Basmati rice (25kg bag)', 10000, null)) as l(supplier, no, item, qty, price)
  on l.supplier::uuid = o.supplier_id;
insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, printed_supplier, invoice_no, bill_date,
  mode, blind_total_kobo, blind_total_at, amount_kobo, revision, reader, created_by, created_at, submitted_at, entry_id, order_id, delivery_date)
select e.outlet_id, 'bill', 'seed:' || b.inv, 'posted', e.business_date, b.supplier::uuid, b.printed, b.inv, e.business_date,
  'credit', b.amount, e.posted_at, b.amount, 1, 'off', e.posted_by, e.posted_at, e.posted_at, e.id,
  o.id, case when o.id is not null then e.business_date end
from (values ('bill:veg:INV-4471', 'INV-4471', 'bbbbbbbb-0000-0000-0000-000000000001', 'FRESH FARM VEGETABLES PVT LTD', 752000::bigint),
             ('bill:fish:KCS-2291', 'KCS-2291', 'bbbbbbbb-0000-0000-0000-000000000002', 'KONKAN COAST SEAFOOD CO', 2800000::bigint)) as b(key, inv, supplier, printed, amount)
join public.journal_entries e on e.idempotency_key = b.key
left join public.orders o on o.standing and o.supplier_id = b.supplier::uuid and b.inv = 'INV-4471';

-- The first standing delivery came with INV-4471.
insert into public.order_deliveries (order_id, delivery_date, status, document_id, marked_by, marked_at)
select d.order_id, d.delivery_date, 'received', d.id, d.created_by, d.submitted_at from public.documents d where d.order_id is not null;

insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, printed_supplier, invoice_no, bill_date,
  mode, blind_total_kobo, blind_total_at, amount_kobo, revision, reader, created_by, created_at, submitted_at) values
  ('11111111-1111-1111-1111-111111111111', 'bill', 'seed:INV-4490', 'exception', '2026-10-27', 'bbbbbbbb-0000-0000-0000-000000000001',
   'FRESH FARM VEGETABLES PVT LTD', 'INV-4490', '2026-10-27', 'credit', 500000, '2026-10-27 09:50+05:30', 500000, 1, 'off',
   'aaaaaaaa-0000-0000-0000-000000000004', '2026-10-27 09:48+05:30', '2026-10-27 09:51+05:30'),
  ('11111111-1111-1111-1111-111111111111', 'bill', 'seed:KCS-2305', 'exception', '2026-10-27', 'bbbbbbbb-0000-0000-0000-000000000002',
   'KONKAN COAST SEAFOOD CO', 'KCS-2305', '2026-10-27', 'credit', 2750000, '2026-10-27 10:40+05:30', 2750000, 1, 'off',
   'aaaaaaaa-0000-0000-0000-000000000004', '2026-10-27 10:38+05:30', '2026-10-27 10:41+05:30');

insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
select d.id, 1, l.no, l.item, btrim(regexp_replace(lower(l.item), '[^a-z0-9]+', ' ', 'g')), l.qty, l.price, l.amount, 'typed'
from public.documents d
join (values ('seed:INV-4471', 1, 'Tomatoes (crate)', 4000, 90000, 360000), ('seed:INV-4471', 2, 'Onions (bag)', 2000, 160000, 320000),
             ('seed:INV-4471', 3, 'Capsicum (kg)', 6000, 12000, 72000),
             ('seed:KCS-2291', 1, 'Pomfret (kg)', 25000, 90000, 2250000), ('seed:KCS-2291', 2, 'Prawns (kg)', 10000, 55000, 550000),
             ('seed:INV-4490', 1, 'Tomatoes (crate)', 5000, 100000, 500000),
             ('seed:KCS-2305', 1, 'Pomfret (kg)', 25000, 110000, 2750000)) as l(key, no, item, qty, price, amount)
  on l.key = d.doc_key;

insert into public.check_runs (document_id, run_no, revision, code, name, ok, detail, verdict, flags, rule_version, policy_version, run_by, at)
select d.id, 1, 1, c.code, c.name, c.ok, c.detail, c.verdict, c.flags, 'checks-1.1', 'policy-1.0', d.created_by, d.submitted_at
from public.documents d
join (values
  ('seed:INV-4490', 'C', 'Complete', true, null, 'exception', '{price}'::text[]),
  ('seed:INV-4490', 'A', 'Adds up', true, null, 'exception', '{price}'::text[]),
  ('seed:INV-4490', 'P', 'Makes sense', false, 'Tomatoes (crate) at ₹1,000 is 11.1% above the last approved ₹900', 'exception', '{price}'::text[]),
  ('seed:INV-4490', 'D', 'Not a duplicate', true, null, 'exception', '{price}'::text[]),
  ('seed:KCS-2305', 'C', 'Complete', true, null, 'owner', '{no_order,price_owner}'::text[]),
  ('seed:KCS-2305', 'A', 'Adds up', true, null, 'owner', '{no_order,price_owner}'::text[]),
  ('seed:KCS-2305', 'P', 'Makes sense', false, 'No order, and ₹27,500 is above the ₹25,000 limit; Pomfret (kg) at ₹1,100 is 22.2% above the last approved ₹900', 'owner', '{no_order,price_owner}'::text[]),
  ('seed:KCS-2305', 'D', 'Not a duplicate', true, null, 'owner', '{no_order,price_owner}'::text[])
) as c(key, code, name, ok, detail, verdict, flags) on c.key = d.doc_key;

insert into public.exceptions (outlet_id, document_id, kind, reasons, assigned_role, opened_by, opened_at)
select d.outlet_id, d.id, x.kind, x.reasons, x.route::public.app_role, d.created_by, d.submitted_at
from public.documents d
join (values
  ('seed:INV-4490', 'price', array['Tomatoes (crate) at ₹1,000 is 11.1% above the last approved ₹900'], 'gm'),
  ('seed:KCS-2305', 'no_order', array['No order, and ₹27,500 is above the ₹25,000 limit',
                                      'Pomfret (kg) at ₹1,100 is 22.2% above the last approved ₹900'], 'owner')
) as x(key, kind, reasons, route) on x.key = d.doc_key;
-- A supplier the GM proposed, waiting for the owner; two requests: one from the receiver for the GM, one the GM sent to the owner.
insert into public.suppliers (outlet_id, name, active, phone, contact_name, supplies, payment_terms_days, approval, requested_by, requested_at) values
  ('11111111-1111-1111-1111-111111111111', 'Andheri Gas Agency', false, '+919820012309', 'Imran', 'Commercial LPG cylinders', 7, 'pending',
   'aaaaaaaa-0000-0000-0000-000000000003', now() - interval '3 hours');
select public.notify('11111111-1111-1111-1111-111111111111', '{owner}', null, 'supplier', 'New supplier to approve',
  'Kavita Rao wants to add Andheri Gas Agency (Commercial LPG cylinders)', '/suppliers', 'aaaaaaaa-0000-0000-0000-000000000003');
insert into public.requests (outlet_id, kind, title, details, estimate_kobo, needed_by, status, created_by, created_at, escalated_by, escalated_at) values
  ('11111111-1111-1111-1111-111111111111', 'operational', 'Gas cylinder refill', 'The kitchen''s second cylinder is almost empty.', 180000,
   public.business_date_for(now()), 'submitted', 'aaaaaaaa-0000-0000-0000-000000000004', now() - interval '2 hours', null, null),
  ('11111111-1111-1111-1111-111111111111', 'maintenance', 'Fix the walk-in freezer compressor', 'Running warm since Sunday; the technician quoted ₹38,000.',
   3800000, public.business_date_for(now()) + 2, 'escalated', 'aaaaaaaa-0000-0000-0000-000000000003', now() - interval '5 hours',
   'aaaaaaaa-0000-0000-0000-000000000003', now() - interval '5 hours');

-- INV-4471 is due tomorrow, so the owner's reminder shows; KCS-2291 follows Konkan Coast's 14-day terms.
insert into public.bill_due_dates (document_id, due_date, set_by, note)
select id, public.business_date_for(now()) + 1, 'aaaaaaaa-0000-0000-0000-000000000003', 'Ramesh asked for payment this week'
from public.documents where doc_key = 'seed:INV-4471';
-- A cost the GM recorded from the till, waiting for the owner.
insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, status, proposed_by, created_at) values
  ('11111111-1111-1111-1111-111111111111', public.business_date_for(now()), 'generator diesel top-up 4600 cash', 'Generator diesel top-up', 460000,
   '6100', 'words', 'cash', 'proposed', 'aaaaaaaa-0000-0000-0000-000000000003', now() - interval '1 hour');
select public.notify('11111111-1111-1111-1111-111111111111', '{owner}', null, 'cost', 'Cost to approve',
  'Kavita Rao: Generator diesel top-up, ₹4,600 from the cash counter', '/costs', 'aaaaaaaa-0000-0000-0000-000000000003');
-- The floor at Lower Parel. Its floor settings (invoice code LP) and its two stations, Kitchen and Bar, came with the
-- outlet. The menu: veg, non-veg and egg dishes, prices in paise, each going to the station that prepares it; bottled
-- water takes no preparation, so it skips the stations. Then tables 1 to 8.
insert into public.menu_categories (outlet_id, name, sort) values
  ('44444444-4444-4444-4444-444444444444', 'Starters', 1), ('44444444-4444-4444-4444-444444444444', 'Mains', 2),
  ('44444444-4444-4444-4444-444444444444', 'Breads', 3), ('44444444-4444-4444-4444-444444444444', 'Drinks', 4);
insert into public.dishes (outlet_id, category_id, name, description, price_kobo, prep_minutes, station_id, diet, sort)
select c.outlet_id, c.id, d.name, d.description, d.price, d.prep, s.id, d.diet, d.sort
from (values
  ('Starters', 'Paneer Tikka', 'Cottage cheese marinated in spiced yoghurt, charred in the tandoor', 32000::bigint, 15, 'Kitchen', 'veg', 1),
  ('Starters', 'Hara Bhara Kabab', 'Spinach, peas and potato patties with mint chutney', 26000, 12, 'Kitchen', 'veg', 2),
  ('Starters', 'Chicken 65', 'Fried chicken tossed with curry leaves and red chilli', 36000, 15, 'Kitchen', 'non_veg', 3),
  ('Starters', 'Masala Omelette', 'Three eggs with onion, tomato and green chilli', 18000, 8, 'Kitchen', 'egg', 4),
  ('Mains', 'Dal Makhani', 'Black lentils slow-cooked overnight with butter and cream', 34000, 10, 'Kitchen', 'veg', 1),
  ('Mains', 'Paneer Butter Masala', null, 42000, 15, 'Kitchen', 'veg', 2),
  ('Mains', 'Butter Chicken', 'Tandoori chicken in a tomato and butter gravy', 48000, 18, 'Kitchen', 'non_veg', 3),
  ('Mains', 'Egg Curry', 'Boiled eggs in an onion and tomato masala', 30000, 15, 'Kitchen', 'egg', 4),
  ('Mains', 'Veg Dum Biryani', 'Basmati rice and vegetables sealed and cooked on dum, with raita', 38000, 20, 'Kitchen', 'veg', 5),
  ('Breads', 'Tandoori Roti', null, 5000, 5, 'Kitchen', 'veg', 1),
  ('Breads', 'Butter Naan', null, 8000, 6, 'Kitchen', 'veg', 2),
  ('Breads', 'Garlic Naan', null, 10000, 6, 'Kitchen', 'veg', 3),
  ('Drinks', 'Masala Chai', null, 9000, 5, 'Bar', 'veg', 1),
  ('Drinks', 'Fresh Lime Soda', 'Sweet, salted or mixed', 14000, 4, 'Bar', 'veg', 2),
  ('Drinks', 'Sweet Lassi', null, 15000, 5, 'Bar', 'veg', 3),
  ('Drinks', 'Mineral Water (1 litre)', null, 6000, 0, null, 'veg', 4)
) as d(category, name, description, price, prep, station, diet, sort)
join public.menu_categories c on c.outlet_id = '44444444-4444-4444-4444-444444444444' and c.name = d.category
left join public.stations s on s.outlet_id = c.outlet_id and s.name = d.station;
insert into public.dining_tables (outlet_id, label, seats, sort)
select '44444444-4444-4444-4444-444444444444', t.n::text, t.seats, t.n
from (values (1, 2), (2, 2), (3, 4), (4, 4), (5, 4), (6, 6), (7, 6), (8, 8)) as t(n, seats);
reset kanjo.writer;
