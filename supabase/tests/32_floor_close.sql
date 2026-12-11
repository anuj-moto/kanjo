-- The money side of the floor (part 3 of the floor). A floor outlet's day closes from its paid bills: the day's summary
-- (bills, covers, gross, discounts, GST, service, tips, each payment method, open tables) is exact, reversed payments and
-- other days left out; the report is built from it, again and again until the count; the count is refused while a table
-- is open or a bill was paid after the report, and is the night's cut-off (new tables and cash after it go to the next
-- day); the close posts 4000 dishes, 2300 GST, 4100 service, 2400 tips and 4900 discounts against the payments, and
-- balances, and a day with no sales closes with no sales entry; tips are paid out of the till, never more than is owed;
-- a floor outlet takes no typed report; a POS outlet
-- closes exactly as before. Last, a randomized run of days (random dishes, discounts, 5% or 18%, service on or off,
-- random splits and tips, a fixed seed): summary, report, count and close balance and match every day. Rolled back.
\set QUIET on
begin;
-- Start clean: the older test files (02-17) leave their helpers in the session, and an overload left behind (such as
-- 09's pg_temp.pay) can make a call here ambiguous. This file defines every helper it uses; the drop rolls back with it.
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = pg_my_temp_schema() loop
    execute format('drop function %s', f);
  end loop;
end $$;
create or replace function pg_temp.refused(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not like p_like then raise exception '% -> expected "%", got "%"', p_label, p_like, sqlerrm; end if;
    raise notice 'PASS  %', p_label; return;
  end;
  raise exception '% -> expected a refusal, but it was accepted', p_label;
end $$;
create or replace function pg_temp.is(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% -> expected %, got %', p_label, p_want, p_got; end if;
  raise notice 'PASS  %', p_label;
end $$;
set kanjo.test_clock = '2026-12-20 22:00+05:30';
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;

-- ---------------------------------------------------------------- the people and outlets
-- Business A is the seed's (owner …01, accountant …02, GM …03). The platform gives it a floor outlet, Colaba Court, with
-- tables 1 to 6 and a waiter, and a POS-report outlet, Worli Point.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002'), ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (close)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
insert into ids values ('floor', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Colaba Court', 'tables'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('floor'), pg_temp.id('a_owner'), 'gm', '{}');
select public.set_access(pg_temp.id('a_acct'), pg_temp.id('floor'), pg_temp.id('a_owner'), 'accountant', '{}');
insert into ids values ('waiter', public.add_person(pg_temp.id('floor'), pg_temp.id('a_owner'), 'Kavita Rane', 'staff', '{service}', null, null));
select public.save_table(pg_temp.id('floor'), pg_temp.id('a_owner'), null, n::text, 4, n, true) from generate_series(1, 6) n;
insert into ids values ('pos', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Worli Point'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('pos'), pg_temp.id('a_owner'), 'gm', '{}');

-- ---------------------------------------------------------------- what this part adds
select pg_temp.is('account 2400 holds the tips owed to staff', (select name || ', ' || kind from public.accounts where code = '2400'), 'Tips owed to staff, liability');
select pg_temp.is('a report carries the service charge and the tips, 0 unless built from the bills',
  (select string_agg(column_name || '=' || column_default, ',' order by column_name) from information_schema.columns
    where table_schema = 'public' and table_name = 'pos_reports' and column_name in ('service_charge_kobo', 'tips_kobo')), 'service_charge_kobo=0,tips_kobo=0');
select pg_temp.is('the new functions are the server''s only',
  (select string_agg(f || '=' || has_function_privilege('authenticated', f, 'execute')::text || '/' || has_function_privilege('service_role', f, 'execute')::text, ',' order by f)
     from unnest(array['public.tables_day_summary(uuid, date)', 'public.build_tables_report(uuid, date, uuid)',
                       'public.pay_out_tips(uuid, uuid, date, bigint, text, uuid)', 'public.tables_day_blockers(uuid, date, bigint)',
                       'public.till_now(uuid)']) f),
  'public.build_tables_report(uuid, date, uuid)=false/true,public.pay_out_tips(uuid, uuid, date, bigint, text, uuid)=false/true,'
  || 'public.tables_day_blockers(uuid, date, bigint)=false/true,public.tables_day_summary(uuid, date)=false/true,public.till_now(uuid)=false/true');

-- ---------------------------------------------------------------- a day of paid bills, as the floor's functions leave them
-- A visit at a table, open; a bill paid with its totals snapshotted; a part of a payment (reversed when a bill was
-- reopened).
create function pg_temp.visit(p_outlet uuid, p_table text, p_date date, p_covers int) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.visits (outlet_id, table_id, business_date, covers)
  values (p_outlet, (select id from public.dining_tables where outlet_id = p_outlet and label = p_table), p_date, p_covers) returning id into v;
  perform set_config('kanjo.writer', '', true);
  return v;
end $$;
create function pg_temp.paid(p_visit uuid, p_at timestamptz, p_dishes bigint, p_disc bigint, p_service bigint, p_half bigint, p_total bigint, p_tips bigint)
returns void language plpgsql as $$
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.visits set status = 'paid', paid_at = p_at, paid_by = (select id from ids where k = 'a_gm'), dishes_kobo = p_dishes,
    discounts_kobo = p_disc, service_kobo = p_service, cgst_kobo = p_half, sgst_kobo = p_half, total_kobo = p_total, tips_kobo = p_tips
  where id = p_visit;
  perform set_config('kanjo.writer', '', true);
end $$;
create function pg_temp.pay(p_visit uuid, p_method text, p_amount bigint, p_tip bigint, p_reversed boolean default false,
  p_tendered bigint default null) returns void language plpgsql as $$
begin
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.bill_payments (visit_id, outlet_id, method, amount_kobo, tip_kobo, tendered_kobo, change_kobo, taken_by, taken_at, payment_key,
                                    reversed_at, reversed_by, reverse_reason)
  select v.id, v.outlet_id, p_method, p_amount, p_tip, p_tendered, p_tendered - p_amount - p_tip, (select id from ids where k = 'a_gm'), public.kanjo_now(),
         gen_random_uuid(), case when p_reversed then public.kanjo_now() end, case when p_reversed then (select id from ids where k = 'a_gm') end,
         case when p_reversed then 'Paid on the wrong card' end
  from public.visits v where v.id = p_visit;
  perform set_config('kanjo.writer', '', true);
end $$;
create function pg_temp.summary(p_outlet uuid, p_date date) returns text language sql as $$
  select concat_ws(',', s->>'bills', s->>'covers', s->>'dishes', s->>'discounts', s->>'service', s->>'cgst', s->>'sgst', s->>'taxes', s->>'gross',
                   s->>'tips', s->>'card', s->>'cash', s->>'transfer', s->>'open_tables', s->>'open_labels')
  from (select public.tables_day_summary(p_outlet, p_date) as s) x
$$;
create function pg_temp.report(p_report bigint) returns text language sql as $$
  select concat_ws(',', source, gross_read, round_off_kobo, bills, covers, gross_kobo, discounts_kobo, taxes_kobo, service_charge_kobo, tips_kobo,
                   card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo)
  from public.pos_reports where id = p_report
$$;
-- The sales entry as core salesDay builds it from a report: payments (UPI to UPI clearing, bank transfers to the bank)
-- and discounts debited; dishes (gross less taxes and service), CGST, SGST, VAT, service and tips credited; a zero
-- leaves its line out.
create function pg_temp.side(p_account text, p_side text, p_amount bigint) returns jsonb language sql as $$
  select case when p_amount > 0 then jsonb_build_array(jsonb_build_object('account', p_account, p_side, p_amount)) else '[]'::jsonb end
$$;
create function pg_temp.entry(p_lines jsonb) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Sales', 'rule_version', 'posting-1.0', 'lines', p_lines)
$$;
create function pg_temp.sales(p_report bigint) returns jsonb language sql as $$
  select pg_temp.entry(pg_temp.side('1010', 'debit', card_kobo) || pg_temp.side('1000', 'debit', cash_kobo)
    || pg_temp.side('1015', 'debit', coalesce(upi_kobo, 0)) || pg_temp.side('1020', 'debit', transfer_kobo - coalesce(upi_kobo, 0))
    || pg_temp.side('1100', 'debit', guest_credit_kobo) || pg_temp.side('4900', 'debit', discounts_kobo)
    || pg_temp.side('4000', 'credit', gross_kobo - taxes_kobo - service_charge_kobo) || pg_temp.side('2310', 'credit', coalesce(cgst_kobo, 0))
    || pg_temp.side('2320', 'credit', coalesce(sgst_kobo, 0)) || pg_temp.side('2330', 'credit', coalesce(vat_kobo, 0))
    || pg_temp.side('4100', 'credit', service_charge_kobo) || pg_temp.side('2400', 'credit', tips_kobo))
  from public.pos_reports where id = p_report
$$;
create function pg_temp.pair(p_dr text, p_cr text, p_amount bigint) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', p_dr, 'debit', p_amount), jsonb_build_object('account', p_cr, 'credit', p_amount)))
$$;
create function pg_temp.posted(p_key text) returns text language sql as $$
  select string_agg(l.account_code || ':' || l.debit_kobo || ':' || l.credit_kobo, ',' order by l.id)
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = p_key
$$;
create function pg_temp.balance(p_outlet uuid, p_account text) returns bigint language sql as $$
  select coalesce(sum(l.credit_kobo - l.debit_kobo), 0)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = p_outlet and l.account_code = p_account
$$;

-- Sunday 20 December at Colaba Court (GST 5%, service charge 10%, amounts in paise):
--   bill 1, table 1, 2 covers: dishes ₹1,000, service ₹100, CGST and SGST ₹27.50 each, total ₹1,155; card with a ₹50 tip;
--   bill 2, table 2, 3 covers: dishes ₹640 less ₹40, service ₹60, GST ₹16.50 each, total ₹693; ₹300 cash with a ₹20 tip
--     (₹400 given, ₹80 back) and ₹393 by UPI;
--   bill 3, table 3, 1 cover: dishes ₹500, service ₹50, GST ₹13.75 each, total ₹577.50; paid by card, reopened (the card
--     payment reversed), then paid in cash;
--   bill 4, table 4, 2 covers: dishes ₹200 with ₹250 of discounts: nothing to pay (only ₹200 came off);
--   bill 5, table 5: Saturday's, not Sunday's; an empty visit on table 5; table 6 still open.
insert into ids values ('b1', pg_temp.visit(pg_temp.id('floor'), '1', '2026-12-20', 2)), ('b2', pg_temp.visit(pg_temp.id('floor'), '2', '2026-12-20', 3)),
  ('b3', pg_temp.visit(pg_temp.id('floor'), '3', '2026-12-20', 1)), ('b4', pg_temp.visit(pg_temp.id('floor'), '4', '2026-12-20', 2)),
  ('b5', pg_temp.visit(pg_temp.id('floor'), '5', '2026-12-19', 4)), ('b6', pg_temp.visit(pg_temp.id('floor'), '6', '2026-12-20', 2));
select pg_temp.paid(pg_temp.id('b1'), '2026-12-20 20:05+05:30', 100000, 0, 10000, 2750, 115500, 5000);
select pg_temp.pay(pg_temp.id('b1'), 'card', 115500, 5000);
select pg_temp.paid(pg_temp.id('b2'), '2026-12-20 20:40+05:30', 64000, 4000, 6000, 1650, 69300, 2000);
select pg_temp.pay(pg_temp.id('b2'), 'cash', 30000, 2000, false, 40000), pg_temp.pay(pg_temp.id('b2'), 'upi_transfer', 39300, 0);
select pg_temp.pay(pg_temp.id('b3'), 'card', 57750, 0, true), pg_temp.pay(pg_temp.id('b3'), 'cash', 57750, 0);
select pg_temp.paid(pg_temp.id('b3'), '2026-12-20 21:10+05:30', 50000, 0, 5000, 1375, 57750, 0);
select pg_temp.paid(pg_temp.id('b4'), '2026-12-20 21:30+05:30', 20000, 25000, 0, 0, 0, 0);
select pg_temp.paid(pg_temp.id('b5'), '2026-12-19 22:00+05:30', 99900, 0, 0, 2498, 104896, 0);
select pg_temp.pay(pg_temp.id('b5'), 'cash', 104896, 0);
insert into ids values ('empty', pg_temp.visit(pg_temp.id('floor'), '5', '2026-12-20', 1));
select set_config('kanjo.writer', 'fn', true);
update public.visits set status = 'empty' where id = pg_temp.id('empty');
select set_config('kanjo.writer', '', true);

-- ---------------------------------------------------------------- the day's summary
-- bills, covers, dishes, discounts, service, CGST, SGST, GST, gross, tips, card, cash, transfer, open tables, which ones.
select pg_temp.is('the summary adds up the day''s paid bills: discounts only as far as the dishes go, card and cash with their tips, the reversed card payment and Saturday''s bill left out',
  pg_temp.summary(pg_temp.id('floor'), '2026-12-20'), '4,8,234000,24000,21000,5775,5775,11550,266550,7000,120500,89750,39300,1,["6"]');
select pg_temp.is('gross less discounts is what the bills came to, and the payments are that plus the tips',
  (select ((s->>'gross')::bigint - (s->>'discounts')::bigint = 242550)::text || ','
          || ((s->>'card')::bigint + (s->>'cash')::bigint + (s->>'transfer')::bigint = 242550 + (s->>'tips')::bigint)::text
     from (select public.tables_day_summary(pg_temp.id('floor'), '2026-12-20') as s) x), 'true,true');
select pg_temp.is('it says when the last bill was paid',
  (select ((public.tables_day_summary(pg_temp.id('floor'), '2026-12-20')->>'last_paid_at')::timestamptz = '2026-12-20 21:30+05:30')::text), 'true');
select pg_temp.is('Saturday has its own bill', pg_temp.summary(pg_temp.id('floor'), '2026-12-19'), '1,4,99900,0,0,2498,2498,4996,104896,0,0,104896,0,0,[]');
select pg_temp.is('a day with no bills is all zeros', pg_temp.summary(pg_temp.id('floor'), '2026-12-18'), '0,0,0,0,0,0,0,0,0,0,0,0,0,0,[]');
select pg_temp.refused($q$select public.tables_day_summary(pg_temp.id('pos'), '2026-12-20')$q$, 'this outlet doesn''t run tables',
  'an outlet on the POS report has no table summary');

-- ---------------------------------------------------------------- the report, built from the bills
select pg_temp.refused($q$select public.build_tables_report(pg_temp.id('floor'), '2026-12-20', pg_temp.id('waiter'))$q$,
  'only the GM or the owner closes the day', 'a waiter doesn''t build the report');
select pg_temp.refused($q$select public.build_tables_report(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_acct'))$q$,
  'only the GM or the owner closes the day', 'nor does the accountant');
select pg_temp.refused($q$select public.build_tables_report(pg_temp.id('pos'), '2026-12-20', pg_temp.id('a_gm'))$q$,
  'this outlet doesn''t run tables', 'an outlet on the POS report builds no report from tables');
select pg_temp.refused($q$select public.build_tables_report(pg_temp.id('floor'), '2026-12-21', pg_temp.id('a_gm'))$q$,
  'that day hasn''t started', 'tomorrow''s report can''t be built tonight');
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
    '{"gross":266550,"discounts":24000,"taxes":32550,"card":120500,"cash":89750,"transfer":39300}', '[]')$q$,
  'this outlet''s sales come from its table bills: use Build report instead', 'a floor outlet takes no typed report');
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 'email', 'Gross 2,665.50', repeat('e', 64), 'pos-generic@3',
    '{"gross":266550}', '[]')$q$, '%table bills%', 'nor an emailed one');
create temp table reports (k text primary key, id bigint);
insert into reports values ('r1', public.build_tables_report(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm')));
select pg_temp.is('the GM builds the report: from the tables, gross with tax, no round-off, every figure the summary''s',
  pg_temp.report((select id from reports where k = 'r1')), 'tables,with_tax,0,4,8,266550,24000,11550,21000,7000,120500,89750,39300,0');
select pg_temp.is('the day''s close points at it',
  (select (report_id = (select id from reports where k = 'r1'))::text from public.day_closes where outlet_id = pg_temp.id('floor') and business_date = '2026-12-20'), 'true');
select pg_temp.is('built again with nothing changed, it is the same report',
  (public.build_tables_report(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_owner')) = (select id from reports where k = 'r1'))::text
  || ' ' || (select count(*) from public.pos_reports where outlet_id = pg_temp.id('floor')), 'true 1');
select public.record_slip(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), 120500);

-- ---------------------------------------------------------------- a day with no sales closes with no sales entry
-- Nariman Point, a floor outlet that opened tonight, sold nothing: its report of nothing builds, the slip is ₹0, the till
-- holds what it held, and the day closes without a sales entry; sent one, it is refused. (Tonight, because the days
-- before it are locked by now.) Rolled back, so nothing here changes for what follows.
savepoint quiet;
insert into ids values ('quiet', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Nariman Point', 'tables'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('quiet'), pg_temp.id('a_owner'), 'gm', '{}');
insert into reports values ('quiet', public.build_tables_report(pg_temp.id('quiet'), '2026-12-20', pg_temp.id('a_gm')));
select pg_temp.is('a day with no bills builds a report of nothing', pg_temp.report((select id from reports where k = 'quiet')),
  'tables,with_tax,0,0,0,0,0,0,0,0,0,0,0,0');
select public.record_slip(pg_temp.id('quiet'), '2026-12-20', pg_temp.id('a_gm'), 0);
select public.record_cash_count(pg_temp.id('quiet'), '2026-12-20', pg_temp.id('a_gm'), public.expected_cash(pg_temp.id('quiet'), '2026-12-20'));
select pg_temp.refused($q$select public.close_business_day(pg_temp.id('quiet'), '2026-12-20', pg_temp.id('a_gm'), pg_temp.sales((select id from reports where k = 'quiet')), null, null)$q$,
  'a day with no sales takes no sales entry', 'a day with no sales is sent no sales entry');
create temp table quiet_close as select public.close_business_day(pg_temp.id('quiet'), '2026-12-20', pg_temp.id('a_gm'), 'null'::jsonb, null, null) as r;
select pg_temp.is('sent none (a JSON null counts as none), it closes: no sales entry, nothing posted for the day, the day sealed',
  (select concat_ws(' ', r->>'status', coalesce(r->>'sales_entry_id', 'none'), r->>'difference') from quiet_close) || ' '
  || (select count(*) from public.journal_entries where outlet_id = pg_temp.id('quiet') and business_date = '2026-12-20') || ' '
  || (select (closed_at is not null and clean)::text from public.day_closes where outlet_id = pg_temp.id('quiet') and business_date = '2026-12-20'),
  'closed none 0 0 true');
rollback to savepoint quiet;

-- ---------------------------------------------------------------- the count waits for every table and every bill
select pg_temp.refused($q$select public.record_cash_count(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), 89750)$q$,
  'a table is still open', 'no count while table 6 is open');
select pg_temp.refused($q$select public.close_business_day(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), pg_temp.sales((select id from reports where k = 'r1')), null, null)$q$,
  'not ready to close:%a table is still open%the cash isn''t counted%', 'nor a close');
-- Table 6 pays: dishes ₹300, service ₹30, GST ₹8.25 each, total ₹346.50, by card with a ₹10 tip.
select pg_temp.paid(pg_temp.id('b6'), '2026-12-20 21:50+05:30', 30000, 0, 3000, 825, 34650, 1000);
select pg_temp.pay(pg_temp.id('b6'), 'card', 34650, 1000);
select pg_temp.refused($q$select public.record_cash_count(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), 89750)$q$,
  'the report is older than the bills: build it again', 'no count once a bill is paid after the report');
select pg_temp.refused($q$select public.close_business_day(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), pg_temp.sales((select id from reports where k = 'r1')), null, null)$q$,
  'not ready to close:%the report is older than the bills%', 'nor a close');
select pg_temp.is('the count refused, nothing was counted',
  (select coalesce(counted_kobo::text, 'not counted') from public.day_closes where outlet_id = pg_temp.id('floor') and business_date = '2026-12-20'), 'not counted');
insert into reports values ('r2', public.build_tables_report(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_owner')));
select pg_temp.is('built again, the report has table 6 in it',
  pg_temp.report((select id from reports where k = 'r2')), 'tables,with_tax,0,5,10,301200,24000,13200,24000,8000,156150,89750,39300,0');
select pg_temp.is('the earlier report is kept, and the close points at the new one',
  (select count(*)::text from public.pos_reports where outlet_id = pg_temp.id('floor') and business_date = '2026-12-20') || ' '
  || (select (report_id = (select id from reports where k = 'r2'))::text from public.day_closes where outlet_id = pg_temp.id('floor') and business_date = '2026-12-20'), '2 true');
select pg_temp.is('what the till should hold: the cash paid, its ₹20 tip included',
  public.expected_cash(pg_temp.id('floor'), '2026-12-20')::text, '89750');
select public.record_slip(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), 156150);
select pg_temp.is('the count is accepted now, and is exact',
  public.record_cash_count(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), 89750)::text, '{"expected": 89750, "difference": 0}');

-- ---------------------------------------------------------------- the count is the night's cut-off
select pg_temp.refused($q$select public.build_tables_report(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'))$q$,
  'the cash is already counted, so the report can''t change now', 'the report can''t be built again after the count');
select pg_temp.is('the till is counted, and counted is now the cash cut-off (not yet closed)',
  public.till_counted(pg_temp.id('floor'), '2026-12-20')::text || ',' || public.cash_counted(pg_temp.id('floor'), '2026-12-20')
  || ',' || (select (closed_at is null)::text from public.day_closes where outlet_id = pg_temp.id('floor') and business_date = '2026-12-20'), 'true,true,true');
select pg_temp.is('a table opened after the count belongs to tomorrow',
  public.tables_day(pg_temp.id('floor'), public.kanjo_now())::text, '2026-12-21');
insert into ids values ('late', pg_temp.visit(pg_temp.id('floor'), '1', public.tables_day(pg_temp.id('floor'), public.kanjo_now()), 2));
select pg_temp.is('so tonight still has no open table, and tomorrow has one',
  (public.tables_day_summary(pg_temp.id('floor'), '2026-12-20')->>'open_tables') || ',' || (public.tables_day_summary(pg_temp.id('floor'), '2026-12-21')->>'open_tables'), '0,1');
select public.post_entry(pg_temp.id('floor'), '2026-12-20', 'cost', 'Ice after the count', 'b3-ice:' || pg_temp.id('floor'),
  '[{"account":"6100","debit":1500},{"account":"1000","credit":1500}]', 'posting-1.0');
select pg_temp.is('cash spent after the count goes to tomorrow, linked back to tonight',
  (select business_date || ' ' || linked_business_date from public.journal_entries where idempotency_key = 'b3-ice:' || pg_temp.id('floor')), '2026-12-21 2026-12-20');
select pg_temp.is('so tonight''s till is still what was counted', public.expected_cash(pg_temp.id('floor'), '2026-12-20')::text, '89750');
select pg_temp.is('what the till holds now, before the close posts tonight''s sales: the count, less the ice bought after it',
  public.till_now(pg_temp.id('floor'))::text, (89750 - 1500)::text);
select pg_temp.is('a cash cost within it passes the till check without a note', public.check_till(pg_temp.id('floor'), 88250, null)::text, 'false');
select pg_temp.refused($q$select public.check_till(pg_temp.id('floor'), 88251, null)$q$, 'the cash counter should hold only ₹882.50 before today''s cash sales%',
  'one paisa more needs a note');

-- ---------------------------------------------------------------- the close posts service and tips on their own
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 1000, 'Kavita')$q$,
  'no tips are owed to staff yet: a day''s tips are owed once it is closed', 'tonight''s tips can''t be paid out before the close');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-20', %L, %L, null, null)$q$, pg_temp.id('floor'), pg_temp.id('a_gm'),
    pg_temp.entry('[{"account":"1010","debit":156150},{"account":"1000","debit":89750},{"account":"1020","debit":39300},{"account":"4900","debit":24000},
                    {"account":"4000","credit":264000},{"account":"2300","credit":45200}]')),
  'the sales entry doesn''t match the report', 'service and tips lumped in with the GST are refused');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-20', %L, %L, null, null)$q$, pg_temp.id('floor'), pg_temp.id('a_gm'),
    pg_temp.entry('[{"account":"1010","debit":156150},{"account":"1000","debit":89750},{"account":"1020","debit":39300},{"account":"4900","debit":24000},
                    {"account":"4000","credit":272000},{"account":"2300","credit":13200},{"account":"4100","credit":24000}]')),
  'the sales entry doesn''t match the report', 'tips taken as sales are refused');
select pg_temp.refused($q$select public.close_business_day(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), null, null, null)$q$,
  'the sales entry doesn''t match the report', 'a day with sales needs its sales entry');
select pg_temp.is('the close goes through',
  (public.close_business_day(pg_temp.id('floor'), '2026-12-20', pg_temp.id('a_gm'), pg_temp.sales((select id from reports where k = 'r2')), null, null)->>'status'), 'closed');
select pg_temp.is('the sales entry: card, cash and UPI with their tips, and discounts; dishes to 4000, GST to 2300, service to 4100, tips to 2400',
  pg_temp.posted('sales:' || pg_temp.id('floor') || ':2026-12-20'),
  '1010:156150:0,1000:89750:0,1015:39300:0,4900:24000:0,4000:0:264000,2310:0:6600,2320:0:6600,4100:0:24000,2400:0:8000');
select pg_temp.is('the close''s own entry stays on its night, though the till was counted before it',
  (select business_date::text || ' ' || coalesce(linked_business_date::text, 'unlinked') from public.journal_entries
    where idempotency_key = 'sales:' || pg_temp.id('floor') || ':2026-12-20'), '2026-12-20 unlinked');
select pg_temp.is('it balances: gross plus tips on each side',
  (select sum(l.debit_kobo) || ' ' || sum(l.credit_kobo) from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
    where e.idempotency_key = 'sales:' || pg_temp.id('floor') || ':2026-12-20'), '309200 309200');
select pg_temp.is('tonight''s tips are now owed to staff, and the service charge is income',
  pg_temp.balance(pg_temp.id('floor'), '2400') || ' ' || pg_temp.balance(pg_temp.id('floor'), '4100'), '8000 24000');
select pg_temp.is('the close changes nothing in what the till holds', public.till_now(pg_temp.id('floor'))::text, (89750 - 1500)::text);
select pg_temp.is('the owner is told, with the tips',
  (select body from public.notifications where person_id = pg_temp.id('a_owner') and outlet_id = pg_temp.id('floor') and title like 'Day closed%'),
  'Net sales ₹2,400, 10 covers, tips ₹80, cash exact. Closed by GM.');

-- ---------------------------------------------------------------- tips paid out
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('waiter'), '2026-12-20', 1000, 'Kavita')$q$,
  'only the GM or the owner pays out tips', 'a waiter doesn''t pay out tips');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-20', 1000, 'Kavita')$q$,
  'this outlet doesn''t run tables', 'an outlet on the POS report has no tips to pay');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 0, 'Kavita')$q$,
  'type the tips paid out', 'an amount is needed');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 1000, '  ')$q$,
  'say who the tips were paid to', 'and who was paid');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-22', 1000, 'Kavita')$q$,
  'that day hasn''t started', 'not on a day still to come');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 8001, 'Kavita')$q$,
  'staff are owed only ₹80 in tips', 'never more than the tips owed');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-19', 1000, 'Kavita')$q$,
  'the days up to Sun 20 Dec are closed: pay the tips out on that day or later', 'not on a day before the last one closed');
insert into reports values ('tip1', public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 5000, 'Kavita and Arun',
  '7a1b0000-0000-4000-8000-000000000001'));
select pg_temp.is('sent again with the same key, it is the same payout, recorded once',
  (public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 5000, ' Kavita  and Arun ', '7a1b0000-0000-4000-8000-000000000001')
     = (select id from reports where k = 'tip1'))::text
  || ' ' || (select count(*) from public.journal_entries where outlet_id = pg_temp.id('floor') and memo like 'Tips paid out:%')
  || ' ' || (select count(*) from public.audit_log where action = 'pay_out_tips' and outlet_id = pg_temp.id('floor')), 'true 1 1');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 4000, 'Kavita and Arun', '7a1b0000-0000-4000-8000-000000000001')$q$,
  'this payout was already recorded with a different amount, day or note', 'the same key with another amount is refused');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_owner'), '2026-12-20', 5000, 'Kavita alone', '7a1b0000-0000-4000-8000-000000000001')$q$,
  'this payout was already recorded with a different amount, day or note', 'and with another note');
select pg_temp.is('paid out from the till after the count: 2400 down, cash down, on tomorrow''s count, linked back',
  (select entry_type || ' ' || business_date || ' ' || linked_business_date || ' ' || memo from public.journal_entries where id = (select id from reports where k = 'tip1'))
  || ' ' || pg_temp.posted((select idempotency_key from public.journal_entries where id = (select id from reports where k = 'tip1'))),
  'adjustment 2026-12-21 2026-12-20 Tips paid out: Kavita and Arun 2400:5000:0,1000:0:5000');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_owner'), '2026-12-20', 3001, 'The kitchen')$q$,
  'staff are owed only ₹30 in tips', 'what is left is all that can go');
select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_owner'), '2026-12-20', 3000, 'The kitchen');
select pg_temp.refused($q$select public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_owner'), '2026-12-20', 1, 'The kitchen')$q$,
  'no tips are owed to staff yet%', 'then nothing is owed');
select pg_temp.is('the first payout sent again still answers itself, though nothing is owed now',
  (public.pay_out_tips(pg_temp.id('floor'), pg_temp.id('a_gm'), '2026-12-20', 5000, 'Kavita and Arun', '7a1b0000-0000-4000-8000-000000000001')
     = (select id from reports where k = 'tip1'))::text, 'true');
select pg_temp.is('every rupee of tips is paid, each payout in the audit log',
  pg_temp.balance(pg_temp.id('floor'), '2400') || ' ' || (select count(*) from public.audit_log where action = 'pay_out_tips' and outlet_id = pg_temp.id('floor')), '0 2');
select pg_temp.is('tomorrow''s till: tonight''s count less the ice and the tips paid out',
  public.expected_cash(pg_temp.id('floor'), '2026-12-21')::text, (89750 - 1500 - 8000)::text);
select pg_temp.is('the outlet''s books balance and its seal holds',
  (select (sum(l.debit_kobo) = sum(l.credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = pg_temp.id('floor'))
  || ',' || coalesce(public.verify_chain(pg_temp.id('floor'))::text, 'intact'), 'true,intact');

-- ---------------------------------------------------------------- a POS-report outlet closes with its taxes split
-- ₹1,000 gross with ₹40 of GST (₹20 CGST, ₹20 SGST) and ₹5.24 of service charge inside it, ₹50 of discounts; ₹500 card,
-- ₹400 cash, ₹50 of transfers of which ₹30 by UPI.
insert into reports values ('pos', public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
  '{"gross":100000,"discounts":5000,"taxes":4000,"cgst":2000,"sgst":2000,"vat":0,"service":524,"covers":10,"bills":4,"card":50000,"cash":40000,"transfer":5000,"upi":3000,"guest_credit":0,"gross_read":"with_tax"}', '[]'));
select pg_temp.is('a typed report carries its service charge apart from its taxes, and no tips', pg_temp.report((select id from reports where k = 'pos')),
  'typed,with_tax,0,4,10,100000,5000,4000,524,0,50000,40000,5000,0');
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-20', 'tables', null, null, null, '{"gross":1}', '[]')$q$,
  'unknown source tables', 'only a floor outlet''s bills make a report from the tables');
select public.record_slip(pg_temp.id('pos'), '2026-12-20', pg_temp.id('a_gm'), 50000);
select pg_temp.is('its count needs no table checks', public.record_cash_count(pg_temp.id('pos'), '2026-12-20', pg_temp.id('a_gm'), 40000)->>'difference', '0');
select pg_temp.is('between its count and its close the till holds what was counted (the cash sales aren''t posted yet)',
  public.till_now(pg_temp.id('pos'))::text, '40000');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-20', %L, %L, null, null)$q$, pg_temp.id('pos'), pg_temp.id('a_gm'),
    pg_temp.entry('[{"account":"1010","debit":50000},{"account":"1000","debit":40000},{"account":"1020","debit":5000},{"account":"4900","debit":5000},
                    {"account":"4000","credit":95476},{"account":"2300","credit":4000},{"account":"4100","credit":524}]')),
  'the sales entry doesn''t match the report', 'nothing posts to the old tax account, nor UPI to the bank');
select pg_temp.is('it closes with each tax in its own account and its UPI waiting to settle',
  (public.close_business_day(pg_temp.id('pos'), '2026-12-20', pg_temp.id('a_gm'), pg_temp.sales((select id from reports where k = 'pos')), null, null)->>'status')
  || ' ' || pg_temp.posted('sales:' || pg_temp.id('pos') || ':2026-12-20'),
  'closed 1010:50000:0,1000:40000:0,1015:3000:0,1020:2000:0,4900:5000:0,4000:0:95476,2310:0:2000,2320:0:2000,4100:0:524');
select pg_temp.is('and after the close the same', public.till_now(pg_temp.id('pos'))::text, '40000');
select pg_temp.is('its owner is told its net sales, before taxes and service charge',
  (select body from public.notifications where person_id = pg_temp.id('a_owner') and outlet_id = pg_temp.id('pos') and title like 'Day closed%'),
  'Net sales ₹904.76, 10 covers, cash exact. Closed by GM.');

-- ---------------------------------------------------------------- a randomized run of days
-- Juhu Tara, a third floor outlet with twelve tables, for four days. Each bill: the business's rates drawn afresh (GST 5%
-- or 18%, service charge off or 10%), 1 to 6 dishes at random prices (odd paise too), now and then one cancelled or
-- voided, discounts on lines and on the whole bill (sometimes more than the dishes), the bill worked out by bill_totals
-- (the only bill maths there is), now and then paid, reopened and paid again, and paid in 1 to 3 random parts with
-- random tips. Each morning some of the tips owed are paid out. Each night: the summary must equal the bills added up
-- here, then report, slip, banking, a count (exact or a little out) and the close. The seed is fixed.
insert into ids values ('prop', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Juhu Tara', 'tables'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('prop'), pg_temp.id('a_owner'), 'gm', '{}');
select public.save_table(pg_temp.id('prop'), pg_temp.id('a_owner'), null, n::text, 4, n, true) from generate_series(1, 12) n;
create temp table answers (k text primary key, r jsonb);
insert into answers values ('cat', public.save_category(pg_temp.id('prop'), pg_temp.id('a_owner'), null, 'Everything', 1, true));
insert into answers values ('dish', public.save_dish(pg_temp.id('prop'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', (select r->>'id' from answers where k = 'cat'), 'name', 'Thali', 'price_kobo', 25000, 'prep_minutes', 0)));
create temp table prop_day (d date primary key, bills int, covers int, dishes bigint, discounts bigint, service bigint, taxes bigint, tips bigint,
  card bigint, cash bigint, transfer bigint, banked bigint, expected bigint, counted bigint, paid_out bigint, report bigint);
select setseed(0.32);
do $$
declare
  o uuid := (select id from ids where k = 'prop');
  gm uuid := (select id from ids where k = 'a_gm');
  dish uuid := (select (r->>'id')::uuid from answers where k = 'dish');
  methods text[] := array['cash', 'card', 'upi_transfer'];
  x prop_day%rowtype; t record; s jsonb; d date; v uuid; ord bigint; lid bigint;
  i int; j int; parts int; covers int; remaining bigint; part bigint; tip bigint; tips bigint; method text; diff bigint; owed bigint;
begin
  for d in select g::date from generate_series(date '2026-12-22', date '2026-12-25', interval '1 day') g loop
    perform set_config('kanjo.test_clock', d::text || ' 12:00+05:30', true);
    x := row(d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, null)::prop_day;
    -- The morning: some of the tips the closed days left owed go to staff from the till.
    owed := pg_temp.balance(o, '2400');
    if owed > 0 then
      x.paid_out := 1 + floor(random() * owed)::bigint;
      perform public.pay_out_tips(o, gm, d, x.paid_out, 'The day''s staff');
    end if;
    for i in 1 .. 8 + floor(random() * 25)::int loop
      update public.businesses set gst_rate_bp = case when random() < 0.5 then 500 else 1800 end,
        service_charge_bp = case when random() < 0.5 then 0 else 1000 end where id = (select id from ids where k = 'a');
      covers := 1 + floor(random() * 8)::int;
      v := pg_temp.visit(o, (1 + (i - 1) % 12)::text, d, covers);
      perform set_config('kanjo.writer', 'fn', true);
      insert into public.table_orders (outlet_id, table_id, visit_id, source, status)
      select o, table_id, v, 'staff', 'accepted' from public.visits where id = v returning id into ord;
      for j in 1 .. 1 + floor(random() * 6)::int loop
        insert into public.table_order_lines (order_id, outlet_id, visit_id, dish_id, name, price_kobo, prep_minutes, status)
        values (ord, o, v, dish, 'Thali', 100 + floor(random() * 150000)::bigint, 0,
                case when random() < 0.1 then 'cancelled' when random() < 0.06 then 'voided' else 'served' end)
        returning id into lid;
        if random() < 0.15 then
          insert into public.bill_discounts (visit_id, line_id, amount_kobo, reason, requested_by, status)
          values (v, lid, 1 + floor(random() * 20000)::bigint, 'The dish came late', gm, 'approved');
        end if;
      end loop;
      if random() < 0.25 then
        insert into public.bill_discounts (visit_id, amount_kobo, reason, requested_by, status)
        values (v, 1 + floor(random() * 60000)::bigint, 'A regular guest', gm, 'approved');
      end if;
      perform set_config('kanjo.writer', '', true);
      select * into t from public.bill_totals(v);
      if t.total_kobo > 0 and random() < 0.1 then   -- paid once, then reopened: that payment is reversed
        perform pg_temp.pay(v, methods[1 + floor(random() * 3)::int], t.total_kobo, floor(random() * 5000)::bigint, true);
      end if;
      tips := 0; remaining := t.total_kobo;
      parts := least(1 + floor(random() * 3)::int, remaining)::int;
      for j in 1 .. parts loop
        part := case when j = parts then remaining else 1 + floor(random() * (remaining - (parts - j)))::bigint end;
        remaining := remaining - part;
        tip := case when random() < 0.35 then floor(random() * 30000)::bigint else 0 end;
        method := methods[1 + floor(random() * 3)::int];
        perform pg_temp.pay(v, method, part, tip, false, case when method = 'cash' then ceil((part + tip) / 10000.0)::bigint * 10000 end);
        tips := tips + tip;
        if method = 'card' then x.card := x.card + part + tip; elsif method = 'cash' then x.cash := x.cash + part + tip; else x.transfer := x.transfer + part + tip; end if;
      end loop;
      perform pg_temp.paid(v, (d::text || ' 13:00+05:30')::timestamptz + make_interval(mins => 15 * i), t.dishes_kobo, t.discounts_kobo, t.service_kobo,
                           t.cgst_kobo, t.total_kobo, tips);
      x.bills := x.bills + 1; x.covers := x.covers + covers; x.dishes := x.dishes + t.dishes_kobo;
      x.discounts := x.discounts + (t.dishes_kobo - t.base_kobo); x.service := x.service + t.service_kobo; x.taxes := x.taxes + t.gst_kobo;
      x.tips := x.tips + tips;
    end loop;

    -- The night.
    perform set_config('kanjo.test_clock', d::text || ' 23:30+05:30', true);
    s := public.tables_day_summary(o, d);
    if concat_ws(',', s->>'bills', s->>'covers', s->>'dishes', s->>'discounts', s->>'service', s->>'taxes', s->>'tips', s->>'card', s->>'cash', s->>'transfer',
                 s->>'gross', s->>'open_tables')
       <> concat_ws(',', x.bills, x.covers, x.dishes, x.discounts, x.service, x.taxes, x.tips, x.card, x.cash, x.transfer, x.dishes + x.service + x.taxes, 0) then
      raise exception 'the summary of % -> expected %, got %', d,
        concat_ws(',', x.bills, x.covers, x.dishes, x.discounts, x.service, x.taxes, x.tips, x.card, x.cash, x.transfer, x.dishes + x.service + x.taxes, 0), s;
    end if;
    if x.card + x.cash + x.transfer <> x.dishes + x.service + x.taxes - x.discounts + x.tips then
      raise exception 'the payments of % don''t come to gross less discounts plus tips', d;
    end if;
    x.report := public.build_tables_report(o, d, gm);
    perform public.record_slip(o, d, gm, x.card);
    x.banked := case when random() < 0.5 then 0 else floor(random() * x.cash)::bigint end;
    if x.banked > 0 then perform public.record_banking(o, d, gm, x.banked, 'HDFC ' || to_char(d, 'DDMM')); end if;
    x.expected := public.expected_cash(o, d);
    if x.expected <> public.cash_balance(o, d - 1) + x.cash - x.banked - x.paid_out then
      raise exception 'the till on % should hold yesterday''s cash, the cash paid tonight with its tips, less the banking and the tips paid out', d;
    end if;
    x.counted := greatest(0, x.expected + case when random() < 0.5 then 0 else floor(random() * 80001)::bigint - 40000 end);
    diff := (public.record_cash_count(o, d, gm, x.counted)->>'difference')::bigint;
    if public.till_now(o) <> x.counted then
      raise exception 'between the count and the close of % the till should hold what was counted, %, not %', d, x.counted, public.till_now(o);
    end if;
    perform public.close_business_day(o, d, gm, pg_temp.sales(x.report),
      case when x.banked > 0 then pg_temp.pair('1020', '1000', x.banked) end,
      case when diff < 0 then pg_temp.pair('6900', '1000', -diff) when diff > 0 then pg_temp.pair('1000', '6900', diff) end);
    if public.till_now(o) <> x.counted then
      raise exception 'after the close of % the till should still hold what was counted, %, not %', d, x.counted, public.till_now(o);
    end if;
    insert into prop_day select x.*;
  end loop;
end $$;

select pg_temp.is('four random days, each closed',
  (select count(*) || ' days, ' || (sum(bills) > 40 and sum(bills) = (select count(*) from public.visits where outlet_id = pg_temp.id('prop') and status = 'paid'))
          || ' bills' from prop_day) || ' / '
  || (select count(*) from public.day_closes where outlet_id = pg_temp.id('prop') and closed_at is not null), '4 days, true bills / 4');
select pg_temp.is('each night''s report is the bills added up',
  (select bool_and(pg_temp.report(p.report) = concat_ws(',', 'tables', 'with_tax', 0, p.bills, p.covers, p.dishes + p.service + p.taxes, p.discounts, p.taxes,
                                                         p.service, p.tips, p.card, p.cash, p.transfer, 0))::text from prop_day p), 'true');
select pg_temp.is('each night''s sales entry is the bills added up, line by line, and balances',
  (select bool_and(pg_temp.posted('sales:' || pg_temp.id('prop') || ':' || p.d) = (
     select string_agg(a || ':' || dr || ':' || cr, ',' order by n) from (values
       (1, '1010', p.card, 0), (2, '1000', p.cash, 0), (3, '1015', p.transfer, 0), (4, '4900', p.discounts, 0), (5, '4000', 0, p.dishes),
       (6, '2310', 0, (select cgst_kobo from public.pos_reports where id = p.report)), (7, '2320', 0, (select sgst_kobo from public.pos_reports where id = p.report)),
       (8, '4100', 0, p.service), (9, '2400', 0, p.tips)) e(n, a, dr, cr) where dr + cr > 0))::text from prop_day p)
  || ' ' || (select bool_and(dr = cr)::text from (select sum(l.debit_kobo) dr, sum(l.credit_kobo) cr from public.journal_lines l
       join public.journal_entries e on e.id = l.entry_id where e.outlet_id = pg_temp.id('prop') and e.entry_type = 'sales' group by e.id) x), 'true true');
select pg_temp.is('over the days: 4000 is the dishes, 4900 what came off, 2310 and 2320 the GST (2300 nothing), 4100 the service charge, 1010 the card',
  (select (pg_temp.balance(pg_temp.id('prop'), '4000') = sum(dishes))::text from prop_day) || ','
  || (select (-pg_temp.balance(pg_temp.id('prop'), '4900') = sum(discounts))::text from prop_day) || ','
  || (select (pg_temp.balance(pg_temp.id('prop'), '2310') + pg_temp.balance(pg_temp.id('prop'), '2320') = sum(taxes)
              and pg_temp.balance(pg_temp.id('prop'), '2300') = 0)::text from prop_day) || ','
  || (select (pg_temp.balance(pg_temp.id('prop'), '4100') = sum(service))::text from prop_day) || ','
  || (select (-pg_temp.balance(pg_temp.id('prop'), '1010') = sum(card))::text from prop_day), 'true,true,true,true,true');
select pg_temp.is('the tips owed are the tips taken less those paid out, and some were paid out',
  (select (pg_temp.balance(pg_temp.id('prop'), '2400') = sum(tips) - sum(paid_out))::text || ',' || (sum(paid_out) > 0)::text from prop_day), 'true,true');
select pg_temp.is('the till holds what was counted on the last night',
  (select (-pg_temp.balance(pg_temp.id('prop'), '1000') = (select counted from prop_day order by d desc limit 1))::text), 'true');
select pg_temp.is('the outlet''s books balance and its seal holds',
  (select (sum(l.debit_kobo) = sum(l.credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = pg_temp.id('prop'))
  || ',' || coalesce(public.verify_chain(pg_temp.id('prop'))::text, 'intact'), 'true,intact');

reset kanjo.test_clock;
rollback;
