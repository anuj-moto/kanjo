-- The walkthrough day at Bandra, posted through the database itself. The books must match the walkthrough to the paisa.
-- These are the same ten entries as the walkthrough in supabase/seed.sql (same keys, lines, amounts and people), so
-- the test also passes on a database that loaded seed.sql first: post_entry returns an entry that already exists.
\set QUIET on
\o /dev/null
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

-- The same bill sent twice: the second time returns the first entry.
set kanjo.test_clock = '2026-10-26 11:05+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Fresh Farm Vegetables INV-4471','bill:veg:INV-4471',
  '[{"account":"5000","debit":752000},{"account":"2000","credit":752000,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000004');

set kanjo.test_clock = '2026-10-26 12:30+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Bandra supermarket receipt','bill:market:1230',
  '[{"account":"5000","debit":235000},{"account":"1000","credit":235000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000004');
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','cost','Generator diesel, 60 litres','cost:diesel:1026',
  '[{"account":"6100","debit":552000},{"account":"1020","credit":552000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000001');

-- The day's sales take the 5% GST out of the takings: card, cash, UPI (with transfers) and one guest on account.
set kanjo.test_clock = '2026-10-27 00:40+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','sales','Sales, 2026-10-26','sales:1026',
  '[{"account":"1010","debit":5220000},{"account":"1000","debit":2650000},{"account":"1020","debit":7800000},
    {"account":"1100","debit":500000},{"account":"4900","debit":330000},{"account":"4000","credit":15730000},{"account":"2300","credit":770000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000003');
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','cash_count','Cash count difference','cash:1026',
  '[{"account":"6900","debit":20000},{"account":"1000","credit":20000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000003');

set kanjo.test_clock = '2026-10-27 10:20+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','Purchase bill, Fresh Farm Vegetables INV-4478','bill:veg:INV-4478',
  '[{"account":"5000","debit":124000},{"account":"2000","credit":124000,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000004');
\o
set kanjo.test_clock = '2026-10-27 11:30+05:30';
select pg_temp.refused($q$select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-26','purchase','late','bill:late','[{"account":"5000","debit":100},{"account":"1000","credit":100}]','posting-1.0')$q$, '%is locked%', 'walkthrough: at 11:30 the 26th refuses a late bill');

\o /dev/null
set kanjo.test_clock = '2026-10-27 15:00+05:30';
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-10-27','settlement','Card settlement, CS-1026','settle:1026',
  '[{"account":"1020","debit":5167800},{"account":"6700","debit":52200},{"account":"1010","credit":5220000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000002');
\o
set kanjo.test_clock = '2026-11-02 10:00+05:30';
select pg_temp.refused($q$select public.post_entry('11111111-1111-1111-1111-111111111111','2026-11-02','payment','Payment to Konkan Coast Seafood','pay:fish:over','[{"account":"2000","debit":7500000,"supplier":"bbbbbbbb-0000-0000-0000-000000000002"},{"account":"1020","credit":7500000}]','posting-1.0')$q$, '%would overpay%', 'walkthrough: paying Konkan ₹75,000 against ₹70,500 owed is refused');
\o /dev/null
select public.post_entry('11111111-1111-1111-1111-111111111111','2026-11-02','payment','Payment to Konkan Coast Seafood, NEFT-2','pay:fish:1102',
  '[{"account":"2000","debit":7050000,"supplier":"bbbbbbbb-0000-0000-0000-000000000002"},{"account":"1020","credit":7050000}]','posting-1.0','aaaaaaaa-0000-0000-0000-000000000001');
\o
reset kanjo.test_clock;

do $$
declare b uuid := '11111111-1111-1111-1111-111111111111'; n int; ap bigint; cash bigint; bank bigint; card bigint; dr bigint; cr bigint;
  veg bigint; fish bigint; drinks bigint; grains bigint;
begin
  select count(*) into n from public.journal_entries where outlet_id = b;
  assert n = 10, format('expected 10 entries, found %s', n);
  select sum(l.debit_kobo), sum(l.credit_kobo) into dr, cr from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = b;
  assert dr = 103253000 and cr = 103253000, format('totals %s / %s', dr, cr);
  select sum(case when account_code = '2000' then credit_kobo - debit_kobo end),
         sum(case when account_code = '1000' then debit_kobo - credit_kobo end),
         sum(case when account_code = '1020' then debit_kobo - credit_kobo end),
         sum(case when account_code = '1010' then debit_kobo - credit_kobo end)
    into ap, cash, bank, card
    from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = b;
  assert ap = 18261000, format('owed to suppliers %s', ap);
  assert cash = 7395000, format('cash %s', cash);
  assert bank = 70365800, format('bank %s', bank);
  assert card = 0, format('card clearing %s', card);
  select sum(credit_kobo - debit_kobo) filter (where supplier_id = 'bbbbbbbb-0000-0000-0000-000000000001'),
         coalesce(sum(credit_kobo - debit_kobo) filter (where supplier_id = 'bbbbbbbb-0000-0000-0000-000000000002'), 0),
         sum(credit_kobo - debit_kobo) filter (where supplier_id = 'bbbbbbbb-0000-0000-0000-000000000003'),
         sum(credit_kobo - debit_kobo) filter (where supplier_id = 'bbbbbbbb-0000-0000-0000-000000000004')
    into veg, fish, drinks, grains from public.journal_lines where account_code = '2000';
  assert veg = 2736000 and fish = 0 and drinks = 2680000 and grains = 12845000, format('suppliers %s %s %s %s', veg, fish, drinks, grains);
  assert public.verify_chain(b) is null, 'seal broken';
  raise notice 'PASS  walkthrough day: 10 entries, ₹10,32,530 each side, ₹1,82,610 owed, cash ₹73,950, bank ₹7,03,658, card clearing ₹0, seal intact';
end $$;
