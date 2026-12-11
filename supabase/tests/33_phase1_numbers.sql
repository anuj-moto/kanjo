-- Phase 1 of the finance back office: the numbers agree. Each tax in its own account (CGST 2310, SGST 2320, VAT 2330),
-- UPI waiting in UPI clearing (1015) until its own settlement, and the day final only once card and UPI are both in. A
-- report saved before the split blocks the close until it is split (split_pos_report: a copy, voids and reasons with
-- it, nothing deleted). The close refuses the old tax account and any account the report doesn't explain. The day's
-- voids are read live from the report and the tables (day_void_list). The taxes posted before the split move once, by
-- an adjustment the owner approves (propose_tax_reclass). The seal holds throughout. Rolled back.
\set QUIET on
begin;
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
set kanjo.test_clock = '2026-12-22 22:00+05:30';
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;
create temp table reports (k text primary key, id bigint);
create function pg_temp.rid(p_key text) returns bigint language sql stable as $$ select id from reports where k = p_key $$;

-- Business A is the seed's (owner …01, accountant …02, GM …03). The platform gives it two POS-report outlets, Andheri
-- Station and Powai Lake, and a floor outlet, Marine Lines.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002'), ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (phase 1)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
insert into ids values ('pos', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Andheri Station'));
insert into ids values ('old', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Powai Lake'));
insert into ids values ('floor', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Marine Lines', 'tables'));
select public.set_access(pg_temp.id('a_gm'), o, pg_temp.id('a_owner'), 'gm', '{}') from unnest(array[pg_temp.id('pos'), pg_temp.id('old'), pg_temp.id('floor')]) o;
select public.set_access(pg_temp.id('a_acct'), o, pg_temp.id('a_owner'), 'accountant', '{}') from unnest(array[pg_temp.id('pos'), pg_temp.id('old'), pg_temp.id('floor')]) o;

-- Reading back.
create function pg_temp.posted(p_key text) returns text language sql as $$
  select string_agg(l.account_code || ':' || l.debit_kobo || ':' || l.credit_kobo, ',' order by l.id)
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = p_key
$$;
create function pg_temp.balance(p_outlet uuid, p_account text) returns bigint language sql as $$
  select coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = p_outlet and l.account_code = p_account
$$;
create function pg_temp.state(p_outlet uuid, p_date date) returns text language sql as $$
  select state::text from public.business_days where outlet_id = p_outlet and business_date = p_date
$$;
create function pg_temp.entry(p_lines jsonb) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.1', 'lines', p_lines)
$$;
create function pg_temp.side(p_account text, p_side text, p_amount bigint) returns jsonb language sql as $$
  select case when p_amount > 0 then jsonb_build_array(jsonb_build_object('account', p_account, p_side, p_amount)) else '[]'::jsonb end
$$;
-- The sales entry as core salesDay builds it from a split report.
create function pg_temp.sales(p_report bigint) returns jsonb language sql as $$
  select pg_temp.entry(pg_temp.side('1010', 'debit', card_kobo) || pg_temp.side('1000', 'debit', cash_kobo)
    || pg_temp.side('1015', 'debit', coalesce(upi_kobo, 0)) || pg_temp.side('1020', 'debit', transfer_kobo - coalesce(upi_kobo, 0))
    || pg_temp.side('1100', 'debit', guest_credit_kobo) || pg_temp.side('4900', 'debit', discounts_kobo)
    || pg_temp.side('4000', 'credit', gross_kobo - taxes_kobo - service_charge_kobo) || pg_temp.side('2310', 'credit', coalesce(cgst_kobo, 0))
    || pg_temp.side('2320', 'credit', coalesce(sgst_kobo, 0)) || pg_temp.side('2330', 'credit', coalesce(vat_kobo, 0))
    || pg_temp.side('4100', 'credit', service_charge_kobo) || pg_temp.side('2400', 'credit', tips_kobo))
  from public.pos_reports where id = p_report
$$;
create function pg_temp.settle(p_outlet uuid, p_date date, p_clearing text, p_received bigint, p_fees bigint, p_owed bigint) returns jsonb language sql as $$
  select pg_temp.entry(pg_temp.side('1020', 'debit', p_received) || pg_temp.side('6700', 'debit', p_fees) || pg_temp.side(p_clearing, 'credit', p_owed))
$$;

-- ---------------------------------------------------------------- the accounts
select pg_temp.is('UPI clearing, and CGST, SGST and VAT payable, each its own account; the old one says what it was',
  (select string_agg(code || ' ' || name || ' ' || kind, '; ' order by code) from public.accounts where code in ('1015', '2300', '2310', '2320', '2330')),
  '1015 UPI clearing asset; 2300 GST and VAT payable (before split) liability; 2310 CGST payable liability; 2320 SGST payable liability; 2330 VAT payable liability');

-- ---------------------------------------------------------------- a POS day, split, closes and settles in two parts
-- ₹2,000 gross: ₹80 CGST, ₹80 SGST, ₹60 of VAT on a beer and ₹90 of service charge inside it; ₹100 of discounts. Paid ₹800
-- card, ₹500 cash, ₹600 of transfers of which ₹450 by UPI.
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-22', 'typed', null, null, null,
  '{"gross":200000,"discounts":10000,"taxes":22000,"service":9000,"card":80000,"cash":50000,"transfer":60000,"upi":45000,"gross_read":"with_tax"}', '[]')$q$,
  'type the CGST, SGST and VAT apart', 'a new report is refused without its taxes apart');
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-22', 'typed', null, null, null,
  '{"gross":200000,"discounts":10000,"taxes":22000,"cgst":8000,"sgst":8000,"vat":6000,"service":9000,"card":80000,"cash":50000,"transfer":60000,"gross_read":"with_tax"}', '[]')$q$,
  'type how much of the transfers was UPI', 'or without the UPI part of its transfers');
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-22', 'typed', null, null, null,
  '{"gross":200000,"discounts":10000,"taxes":22000,"cgst":8000,"sgst":8000,"vat":6000,"service":9000,"card":80000,"cash":50000,"transfer":60000,"upi":60001,"gross_read":"with_tax"}', '[]')$q$,
  'the UPI can''t be more than the transfers', 'nor with more UPI than transfers');
insert into reports values ('pos', public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-22', 'typed', null, null, null,
  '{"gross":200000,"discounts":10000,"taxes":22000,"cgst":8000,"sgst":8000,"vat":6000,"service":9000,"covers":12,"bills":5,"card":80000,"cash":50000,"transfer":60000,"upi":45000,"guest_credit":0,"gross_read":"with_tax"}',
  '[{"item":"Masala papad","amount_kobo":12000}]'));
select public.record_slip(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_gm'), 80000);
select public.record_cash_count(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_gm'), 50000);
select pg_temp.is('the report''s void is on the day''s list, without a reason yet',
  (select string_agg(concat_ws('|', kind, item, amount_kobo, status), ';') from public.day_void_list(pg_temp.id('pos'), '2026-12-22')),
  'report|Masala papad|12000|unexplained');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-22', %L, %L, null, null)$q$, pg_temp.id('pos'), pg_temp.id('a_gm'),
    pg_temp.sales(pg_temp.rid('pos'))), '%a void has no reason', 'the close waits for the void''s reason');
select public.explain_void((select id from public.day_voids where report_id = pg_temp.rid('pos')), pg_temp.id('a_gm'), 'Dropped by the runner');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-22', %L, %L, null, null)$q$, pg_temp.id('pos'), pg_temp.id('a_gm'),
    pg_temp.entry('[{"account":"1010","debit":80000},{"account":"1000","debit":50000},{"account":"1020","debit":60000},{"account":"4900","debit":10000},
                    {"account":"4000","credit":169000},{"account":"2300","credit":22000},{"account":"4100","credit":9000}]')),
  'the sales entry doesn''t match the report', 'the old shape is refused: every tax in one account, UPI in the bank');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-22', %L, %L, null, null)$q$, pg_temp.id('pos'), pg_temp.id('a_gm'),
    pg_temp.entry(pg_temp.sales(pg_temp.rid('pos'))->'lines' || '[{"account":"6100","debit":5000},{"account":"1000","credit":5000}]')),
  'the sales entry doesn''t match the report', 'a balanced pair on any other account is refused too');
select pg_temp.is('it closes: each tax to its account, service charge to income, UPI waiting in clearing, bank transfers in the bank',
  (public.close_business_day(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_gm'), pg_temp.sales(pg_temp.rid('pos')), null, null)->>'status')
  || ' ' || pg_temp.posted('sales:' || pg_temp.id('pos') || ':2026-12-22'),
  'closed 1010:80000:0,1000:50000:0,1015:45000:0,1020:15000:0,4900:10000:0,4000:0:169000,2310:0:8000,2320:0:8000,2330:0:6000,4100:0:9000');
select pg_temp.is('the owner is told net sales before taxes and service charge',
  (select body from public.notifications where person_id = pg_temp.id('a_owner') and outlet_id = pg_temp.id('pos') and title like 'Day closed%'),
  'Net sales ₹1,590, 12 covers, cash exact. Closed by GM.');

-- Card first: the day isn't final while its UPI waits.
select pg_temp.is('the card settlement leaves the day waiting for its UPI',
  (public.submit_settlement(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_acct'), 79600, 400, 'HDFC-SET-9', pg_temp.settle(pg_temp.id('pos'), '2026-12-22', '1010', 79600, 400, 80000))->>'status')
  || ' ' || pg_temp.state(pg_temp.id('pos'), '2026-12-22') || ' ' || public.day_fully_settled(pg_temp.id('pos'), '2026-12-22')::text,
  'card_settled shift_closed false');
select pg_temp.refused($q$select public.submit_upi_settlement(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_gm'), 45000, 0, 'UPI-1', pg_temp.settle(pg_temp.id('pos'), '2026-12-22', '1015', 45000, 0, 45000))$q$,
  'only the accountant or the owner enters settlements', 'the GM doesn''t enter settlements');
select pg_temp.refused($q$select public.submit_upi_settlement(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_acct'), 44000, 0, 'UPI-1', pg_temp.settle(pg_temp.id('pos'), '2026-12-22', '1015', 44000, 0, 44000))$q$,
  'received ₹440 plus fees ₹0 must equal the day''s UPI sales ₹450', 'received plus fees must be the day''s UPI');
select pg_temp.refused($q$select public.submit_upi_settlement(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_acct'), 44900, 100, 'UPI-1',
    pg_temp.entry('[{"account":"1020","debit":44900},{"account":"6100","debit":100},{"account":"6700","debit":0},{"account":"1015","credit":45000}]'))$q$,
  'the entry doesn''t match the settlement', 'the entry must be the settlement''s and no other');
select pg_temp.is('the UPI settlement clears UPI clearing to the bank, less its fee, and the day is final',
  (public.submit_upi_settlement(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_acct'), 44900, 100, 'UPI-1', pg_temp.settle(pg_temp.id('pos'), '2026-12-22', '1015', 44900, 100, 45000))->>'status')
  || ' ' || pg_temp.posted('settle-upi:' || pg_temp.id('pos') || ':2026-12-22') || ' ' || pg_temp.state(pg_temp.id('pos'), '2026-12-22')
  || ' 1015=' || pg_temp.balance(pg_temp.id('pos'), '1015') || ' 1010=' || pg_temp.balance(pg_temp.id('pos'), '1010'),
  'final 1020:44900:0,6700:100:0,1015:0:45000 final 1015=0 1010=0');
select pg_temp.refused($q$select public.submit_upi_settlement(pg_temp.id('pos'), '2026-12-22', pg_temp.id('a_acct'), 45000, 0, 'UPI-1', pg_temp.settle(pg_temp.id('pos'), '2026-12-22', '1015', 45000, 0, 45000))$q$,
  'this day''s UPI is already settled', 'a day''s UPI settles once');
select pg_temp.is('the owner and the GM are told each step', (select string_agg(title, '; ' order by id) from public.notifications
  where person_id = pg_temp.id('a_owner') and outlet_id = pg_temp.id('pos') and title ~ '^(Card settled|UPI settled|Day final)'),
  'Card settled: Tue 22 Dec; Day final: Tue 22 Dec');

-- A day with no UPI is final on its card settlement, as before; and a day with no UPI has none to settle.
set kanjo.test_clock = '2026-12-23 22:00+05:30';
insert into reports values ('pos2', public.save_pos_report(pg_temp.id('pos'), pg_temp.id('a_gm'), '2026-12-23', 'typed', null, null, null,
  '{"gross":105000,"discounts":0,"taxes":5000,"cgst":2500,"sgst":2500,"vat":0,"service":0,"card":105000,"cash":0,"transfer":0,"upi":0,"gross_read":"with_tax"}', '[]'));
select public.record_slip(pg_temp.id('pos'), '2026-12-23', pg_temp.id('a_gm'), 105000);
select public.record_cash_count(pg_temp.id('pos'), '2026-12-23', pg_temp.id('a_gm'), 50000);
select public.close_business_day(pg_temp.id('pos'), '2026-12-23', pg_temp.id('a_gm'), pg_temp.sales(pg_temp.rid('pos2')), null, null);
select pg_temp.refused($q$select public.submit_upi_settlement(pg_temp.id('pos'), '2026-12-23', pg_temp.id('a_acct'), 0, 0, 'UPI-2', pg_temp.settle(pg_temp.id('pos'), '2026-12-23', '1015', 0, 0, 0))$q$,
  'this day has no UPI waiting to settle', 'a day with no UPI has none to settle');
select pg_temp.is('a day with no UPI is final on its card settlement',
  public.submit_settlement(pg_temp.id('pos'), '2026-12-23', pg_temp.id('a_acct'), 104500, 500, 'HDFC-SET-10', pg_temp.settle(pg_temp.id('pos'), '2026-12-23', '1010', 104500, 500, 105000))->>'status',
  'final');

-- ---------------------------------------------------------------- a report saved before the split, split before the close
-- Powai Lake's GM saved the report and counted the cash before the release: its taxes (₹100, GST and service charge)
-- in one figure, its ₹300 of transfers not split. It is made here as the old functions left it, with a void explained.
set kanjo.test_clock = '2026-12-23 23:00+05:30';
with x as (
  insert into public.pos_reports (outlet_id, business_date, source, gross_kobo, discounts_kobo, taxes_kobo, covers, bills, card_kobo, cash_kobo,
                                  transfer_kobo, guest_credit_kobo, created_by, gross_read)
  values (pg_temp.id('old'), '2026-12-23', 'typed', 110000, 0, 10000, 6, 3, 50000, 30000, 30000, 0, pg_temp.id('a_gm'), 'with_tax') returning id)
insert into reports select 'old', id from x;
insert into public.day_voids (report_id, line_no, item, amount_kobo) values (pg_temp.rid('old'), 1, 'Lassi', 9000);
insert into public.void_reasons (void_id, reason, given_by) select id, 'Spilt at the table', pg_temp.id('a_gm') from public.day_voids where report_id = pg_temp.rid('old');
select public.record_slip(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), 50000);
select set_config('kanjo.writer', 'fn', true);
update public.day_closes set report_id = pg_temp.rid('old') where outlet_id = pg_temp.id('old') and business_date = '2026-12-23';
select set_config('kanjo.writer', '', true);
select public.record_cash_count(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), 30000);
select pg_temp.is('the old report reads as not split', public.report_is_split((select r from public.pos_reports r where id = pg_temp.rid('old')))::text, 'false');
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-23', %L, %L, null, null)$q$, pg_temp.id('old'), pg_temp.id('a_gm'),
    pg_temp.entry('[{"account":"1010","debit":50000},{"account":"1000","debit":30000},{"account":"1020","debit":30000},{"account":"4000","credit":100000},{"account":"2300","credit":10000}]')),
  '%the taxes and UPI aren''t split: read the report again or type them', 'an unsplit report blocks the close, even after the count');
select pg_temp.refused($q$select public.split_pos_report(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_acct'), '{"cgst":4500,"sgst":4500,"vat":0,"service":1000,"upi":20000}')$q$,
  'only the GM or the owner closes the day', 'only the GM or the owner splits it');
select pg_temp.refused($q$select public.split_pos_report(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), '{"cgst":4500,"sgst":4500,"vat":0,"service":900,"upi":20000}')$q$,
  'CGST, SGST, VAT and service charge must add up to the report''s ₹100 of taxes and service charge', 'its parts must add up to what it held');
select pg_temp.refused($q$select public.split_pos_report(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), '{"cgst":4500,"sgst":4500,"vat":0,"service":1000,"upi":30001}')$q$,
  'the UPI can''t be more than the report''s ₹300 of transfers', 'its UPI must fit in its transfers');
insert into reports values ('split', public.split_pos_report(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), '{"cgst":4500,"sgst":4500,"vat":0,"service":1000,"upi":20000}'));
select pg_temp.is('the split is a copy: the old row stays, the day uses the copy, the void and its reason come with it',
  (select concat_ws(',', r.split_of = pg_temp.rid('old'), r.taxes_kobo, r.service_charge_kobo, r.cgst_kobo, r.sgst_kobo, r.vat_kobo, r.upi_kobo, r.gross_kobo, r.transfer_kobo)
     from public.pos_reports r where r.id = pg_temp.rid('split'))
  || ' ' || ((select report_id from public.day_closes where outlet_id = pg_temp.id('old') and business_date = '2026-12-23') = pg_temp.rid('split'))::text
  || ' ' || (select count(*) from public.pos_reports where id = pg_temp.rid('old'))
  || ' ' || (select string_agg(concat_ws('|', kind, item, status, reason), ';') from public.day_void_list(pg_temp.id('old'), '2026-12-23')),
  't,9000,1000,4500,4500,0,20000,110000,30000 true 1 report|Lassi|explained|Spilt at the table');
select pg_temp.refused($q$select public.split_pos_report(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), '{"cgst":4500,"sgst":4500,"vat":0,"service":1000,"upi":20000}')$q$,
  'this report is already split', 'a report is split once');
select pg_temp.is('then the day closes the new way',
  (public.close_business_day(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), pg_temp.sales(pg_temp.rid('split')), null, null)->>'status')
  || ' ' || pg_temp.posted('sales:' || pg_temp.id('old') || ':2026-12-23'),
  'closed 1010:50000:0,1000:30000:0,1015:20000:0,1020:10000:0,4000:0:100000,2310:0:4500,2320:0:4500,4100:0:1000');
select pg_temp.refused($q$select public.split_pos_report(pg_temp.id('old'), '2026-12-23', pg_temp.id('a_gm'), '{}')$q$,
  '%', 'nothing is split after the close');

-- ---------------------------------------------------------------- the floor's voids reach the day's list
-- At Marine Lines, a visit at table 1 with four dishes: one voided and approved, one voided and still waiting for the GM,
-- one whose void the GM refused (it stayed on the bill), and one cancelled before it was cooked.
select public.save_table(pg_temp.id('floor'), pg_temp.id('a_owner'), null, '1', 4, 1, true);
insert into ids values ('cat', (public.save_category(pg_temp.id('floor'), pg_temp.id('a_owner'), null, 'Mains', 1, true)->>'id')::uuid);
insert into ids values ('dish', (public.save_dish(pg_temp.id('floor'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('cat'), 'name', 'Prawn Curry', 'price_kobo', 42000, 'prep_minutes', 15,
                     'station_id', (select id from public.stations where outlet_id = pg_temp.id('floor') and kind = 'kitchen')))->>'id')::uuid);
select set_config('kanjo.writer', 'fn', true);
with x as (insert into public.visits (outlet_id, table_id, business_date, covers)
  values (pg_temp.id('floor'), (select id from public.dining_tables where outlet_id = pg_temp.id('floor') and label = '1'), '2026-12-23', 2) returning id)
insert into ids select 'visit', id from x;
create temp table floor_order (id bigint);
with x as (insert into public.table_orders (outlet_id, table_id, visit_id, source, placed_by, status)
  values (pg_temp.id('floor'), (select id from public.dining_tables where outlet_id = pg_temp.id('floor') and label = '1'), pg_temp.id('visit'), 'staff', pg_temp.id('a_gm'), 'accepted') returning id)
insert into floor_order select id from x;
create temp table floor_lines (n int, id bigint);
with x as (insert into public.table_order_lines (order_id, outlet_id, visit_id, dish_id, name, price_kobo, prep_minutes, status, cancel_reason)
  select (select id from floor_order), pg_temp.id('floor'), pg_temp.id('visit'), pg_temp.id('dish'), 'Prawn Curry ' || n, 42000, 15,
         case n when 4 then 'cancelled' when 1 then 'voided' else 'served' end, case n when 4 then 'Kitchen out of prawns' end
  from generate_series(1, 4) n returning id, name)
insert into floor_lines select substring(name from '\d+$')::int, id from x;
insert into public.line_voids (line_id, visit_id, outlet_id, requested_by, reason, status, decided_by, decided_at)
select f.id, pg_temp.id('visit'), pg_temp.id('floor'), pg_temp.id('a_gm'), r, s, case when s <> 'requested' then pg_temp.id('a_gm') end, case when s <> 'requested' then public.kanjo_now() end
from floor_lines f join (values (1, 'Guest found a shell', 'approved'), (2, 'Too salty', 'requested'), (3, 'Changed their mind', 'refused')) v(n, r, s) on v.n = f.n;
select set_config('kanjo.writer', '', true);
select pg_temp.is('the floor''s voids are on the day''s list: approved and waiting; a refused void isn''t one, a cancel is listed apart',
  (select string_agg(concat_ws('|', kind, item, amount_kobo, status, reason), ';') from public.day_void_list(pg_temp.id('floor'), '2026-12-23')),
  'cancel|Prawn Curry 4|42000|cancelled|Kitchen out of prawns;floor|Prawn Curry 2|42000|requested|Too salty;floor|Prawn Curry 1|42000|approved|Guest found a shell');
select pg_temp.is('another outlet''s day lists nothing of them', (select count(*) from public.day_void_list(pg_temp.id('pos'), '2026-12-23') where kind <> 'report')::text, '0');

-- ---------------------------------------------------------------- the taxes posted before the split, moved once
-- Powai Lake closed two days before the release the old way: every tax (and its service charge) in 2300. Sealed, they
-- stay; the correction moves what they left.
set kanjo.test_clock = '2026-12-19 23:30+05:30';
select public.post_entry(pg_temp.id('old'), '2026-12-19', 'sales', 'Sales, 2026-12-19', 'sales:' || pg_temp.id('old') || ':2026-12-19',
  '[{"account":"1000","debit":105000},{"account":"4000","credit":95000},{"account":"2300","credit":10000}]', 'posting-1.0', pg_temp.id('a_gm'));
set kanjo.test_clock = '2026-12-20 23:30+05:30';
select public.post_entry(pg_temp.id('old'), '2026-12-20', 'sales', 'Sales, 2026-12-20', 'sales:' || pg_temp.id('old') || ':2026-12-20',
  '[{"account":"1020","debit":63000},{"account":"4000","credit":60000},{"account":"2300","credit":3000}]', 'posting-1.0', pg_temp.id('a_gm'));
set kanjo.test_clock = '2026-12-24 12:00+05:30';
select pg_temp.is('the old tax account holds the two days'' taxes', (-pg_temp.balance(pg_temp.id('old'), '2300'))::text, '13000');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_gm'), '[{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":500,"source":"typed"}]')$q$,
  'only the accountant or the owner proposes adjustments', 'the GM doesn''t propose it');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'), '[{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":400,"source":"typed"}]')$q$,
  'the split for Sat 19 Dec must add up to the ₹100 it put in the old tax account', 'a day''s parts must add up to what it put there');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'), '[{"date":"2026-12-23","cgst":4500,"sgst":4500,"vat":0,"service":1000,"source":"typed"}]')$q$,
  'Wed 23 Dec put nothing in the old tax account', 'a day closed the new way has nothing to move');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'), '[{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":500,"source":"guessed"}]')$q$,
  'say how Sat 19 Dec was split', 'how each day was split is recorded');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'), '[{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":500,"source":"typed"},{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":500,"source":"typed"}]')$q$,
  'each day once', 'a day is named once');
create temp table reclass as select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'),
  '[{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":500,"source":"reread"},{"date":"2026-12-20","cgst":1500,"sgst":1500,"vat":0,"service":0,"source":"typed"}]') as r;
select pg_temp.is('one adjustment for both days, proposed: Dr the old account, Cr each head; each day''s split kept',
  (select concat_ws(' ', r->>'days', r->>'moved', a.status, a.lines::text) from reclass, public.adjustment_requests a where a.id = (r->>'adjustment_id')::bigint)
  || ' ' || (select string_agg(concat_ws('|', business_date, moved_kobo, cgst_kobo, sgst_kobo, service_kobo, source), ';' order by business_date)
             from public.legacy_tax_splits where outlet_id = pg_temp.id('old')),
  '2 13000 proposed [{"debit": 13000, "account": "2300"}, {"credit": 6250, "account": "2310"}, {"credit": 6250, "account": "2320"}, {"credit": 500, "account": "4100"}] '
  || '2026-12-19|10000|4750|4750|500|reread;2026-12-20|3000|1500|1500|0|typed');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'), '[{"date":"2026-12-20","cgst":1500,"sgst":1500,"vat":0,"service":0,"source":"typed"}]')$q$,
  'Sun 20 Dec is already in a correction', 'a day moves once');
select pg_temp.is('the owner approves; the old account is empty and the heads hold it',
  (public.decide_adjustment((select (r->>'adjustment_id')::bigint from reclass), pg_temp.id('a_owner'), true)->>'status')
  || ' 2300=' || pg_temp.balance(pg_temp.id('old'), '2300') || ' 2310=' || -pg_temp.balance(pg_temp.id('old'), '2310')
  || ' 2320=' || -pg_temp.balance(pg_temp.id('old'), '2320') || ' 4100=' || -pg_temp.balance(pg_temp.id('old'), '4100'),
  'posted 2300=0 2310=10750 2320=10750 4100=1500');
select pg_temp.refused($q$select public.propose_tax_reclass(pg_temp.id('old'), pg_temp.id('a_acct'), '[{"date":"2026-12-19","cgst":4750,"sgst":4750,"vat":0,"service":500,"source":"typed"}]')$q$,
  'Sat 19 Dec is already in a correction', 'a posted day can''t move again');
select pg_temp.refused($q$update public.legacy_tax_splits set cgst_kobo = cgst_kobo + 1, sgst_kobo = sgst_kobo - 1$q$,
  'legacy_tax_splits rows are kept as written: UPDATE refused', 'a kept split is never changed');
select pg_temp.is('the people can read the kept splits (owner and accountant), never write them',
  (select string_agg(cmd, ',') from pg_policies where schemaname = 'public' and tablename = 'legacy_tax_splits'), 'SELECT');
select pg_temp.is('the past days'' own entries are untouched',
  pg_temp.posted('sales:' || pg_temp.id('old') || ':2026-12-19'), '1000:105000:0,4000:0:95000,2300:0:10000');

-- ---------------------------------------------------------------- the seal and the balance
select pg_temp.is('every outlet balances and its seal checks out',
  (select string_agg(o.k || '=' || (select (sum(l.debit_kobo) = sum(l.credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = o.id)
                     || '/' || coalesce(public.verify_chain(o.id)::text, 'intact'), ',' order by o.k)
   from ids o where o.k in ('pos', 'old')),
  'old=true/intact,pos=true/intact');

rollback;
