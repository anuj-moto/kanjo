-- Phase 3 of the finance back office: every rupee coming in. The day's report says what each platform owes (a
-- receivable per platform) and may split the sales by channel (which must add up); a wrong report is replaced, never
-- deleted (after the count only with the same cash and a reason); card and UPI settle in batches, over several days or
-- part of one, less fees and the GST on them; a platform payout clears its receivable, each deduction to its account,
-- and the same order is never paid twice; money in on the bank statement is matched to the settlement or payout it is.
-- Rolled back.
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
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;
create temp table nums (k text primary key, n bigint);
create function pg_temp.n(p_key text) returns bigint language sql stable as $$ select n from nums where k = p_key $$;

-- Business A is the seed's (owner …01, accountant …02, GM …03); the platform gives it a POS outlet, Bandra West.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002'), ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (phase 3)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
set kanjo.test_clock = '2026-12-20 22:00+05:30';
insert into ids values ('o', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Bandra West'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('o'), pg_temp.id('a_owner'), 'gm', '{}');
select public.set_access(pg_temp.id('a_acct'), pg_temp.id('o'), pg_temp.id('a_owner'), 'accountant', '{}');

-- Reading back, and the entries the server builds (core salesDay, settlementBatch and platformPayout).
create function pg_temp.posted(p_key text) returns text language sql as $$
  select string_agg(l.account_code || ':' || l.debit_kobo || ':' || l.credit_kobo, ',' order by l.id)
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = p_key
$$;
create function pg_temp.balance(p_account text) returns bigint language sql as $$
  select coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = pg_temp.id('o') and l.account_code = p_account
$$;
create function pg_temp.state(p_date date) returns text language sql as $$
  select state::text from public.business_days where outlet_id = pg_temp.id('o') and business_date = p_date
$$;
create function pg_temp.entry(p_lines jsonb) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.1', 'lines', p_lines)
$$;
create function pg_temp.side(p_account text, p_side text, p_amount bigint) returns jsonb language sql as $$
  select case when p_amount > 0 then jsonb_build_array(jsonb_build_object('account', p_account, p_side, p_amount)) else '[]'::jsonb end
$$;
create function pg_temp.sales(p_date date, p_platforms boolean default true) returns jsonb language sql as $$
  select pg_temp.entry(pg_temp.side('1010', 'debit', card_kobo) || pg_temp.side('1000', 'debit', cash_kobo)
    || pg_temp.side('1015', 'debit', coalesce(upi_kobo, 0)) || pg_temp.side('1020', 'debit', transfer_kobo - coalesce(upi_kobo, 0))
    || case when p_platforms then pg_temp.side('1110', 'debit', swiggy_kobo) || pg_temp.side('1120', 'debit', zomato_kobo) || pg_temp.side('1130', 'debit', district_kobo)
            else pg_temp.side('1020', 'debit', swiggy_kobo + zomato_kobo + district_kobo) end
    || pg_temp.side('4900', 'debit', discounts_kobo) || pg_temp.side('4000', 'credit', gross_kobo - taxes_kobo - service_charge_kobo)
    || pg_temp.side('2310', 'credit', coalesce(cgst_kobo, 0)) || pg_temp.side('2320', 'credit', coalesce(sgst_kobo, 0)))
  from public.pos_reports r join public.day_closes c on c.report_id = r.id where c.outlet_id = pg_temp.id('o') and c.business_date = p_date
$$;
create function pg_temp.batch(p_clearing text, p_gross bigint, p_fee bigint, p_gst bigint) returns jsonb language sql as $$
  select pg_temp.entry(pg_temp.side('1020', 'debit', p_gross - p_fee - p_gst) || pg_temp.side('6700', 'debit', p_fee) || pg_temp.side('1300', 'debit', p_gst)
    || pg_temp.side(p_clearing, 'credit', p_gross))
$$;
create function pg_temp.payout(p jsonb, p_acct text) returns jsonb language sql as $$
  select pg_temp.entry(pg_temp.side('1020', 'debit', (p->>'net_kobo')::bigint) || pg_temp.side('6750', 'debit', (p->>'commission_kobo')::bigint)
    || pg_temp.side('1300', 'debit', (p->>'commission_gst_kobo')::bigint) || pg_temp.side('1310', 'debit', (p->>'tds_kobo')::bigint)
    || pg_temp.side('1320', 'debit', (p->>'tcs_kobo')::bigint) || pg_temp.side('2310', 'debit', ((p->>'gst_paid_kobo')::bigint + 1) / 2)
    || pg_temp.side('2320', 'debit', (p->>'gst_paid_kobo')::bigint / 2) || pg_temp.side('6760', 'debit', greatest((p->>'adjustments_kobo')::bigint, 0))
    || pg_temp.side('6760', 'credit', greatest(-(p->>'adjustments_kobo')::bigint, 0)) || pg_temp.side(p_acct, 'credit', (p->>'orders_kobo')::bigint))
$$;

-- ---------------------------------------------------------------- the accounts
select pg_temp.is('a receivable for each platform, its tax credits and its costs, in the chart',
  (select string_agg(code || ' ' || name, '; ' order by code) from public.accounts where code in ('1110', '1120', '1130', '1310', '1320', '6750', '6760')),
  '1110 Swiggy receivable; 1120 Zomato receivable; 1130 District receivable; 1310 TDS deducted by platforms; 1320 GST TCS credit; 6750 Platform commission; 6760 Platform deductions and refunds');

-- ---------------------------------------------------------------- the report: platforms and channels
-- Sun 20 Dec: ₹3,000 of bills, GST ₹100 inside. Card ₹1,000, cash ₹500, UPI ₹300; Swiggy owes ₹800, Zomato ₹400.
-- The channels as first typed are ₹100 short of the bills.
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
  '{"gross":300000,"taxes":10000,"cgst":5000,"sgst":5000,"vat":0,"card":100000,"cash":50000,"transfer":30000,"upi":30000,"swiggy":80000,"zomato":40000,
    "channels":{"bar":{"sales":1000}}}', '[]')$q$, 'unknown channel bar', 'a channel the books don''t know is refused');
insert into nums values ('r1', public.save_pos_report(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
  '{"gross":300000,"taxes":10000,"cgst":5000,"sgst":5000,"vat":0,"bills":19,"card":100000,"cash":50000,"transfer":30000,"upi":30000,"swiggy":80000,"zomato":40000,
    "gross_read":"with_tax","channels":{"dine_in":{"sales":140000,"orders":10},"takeaway":{"sales":30000,"orders":3},"swiggy":{"sales":80000,"orders":4},"zomato":{"sales":40000,"orders":2}}}', '[]'));
select public.record_slip(pg_temp.id('o'), '2026-12-20', pg_temp.id('a_gm'), 100000);
select public.record_cash_count(pg_temp.id('o'), '2026-12-20', pg_temp.id('a_gm'), 50000);
select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-20', %L, %L, null, null)$q$, pg_temp.id('o'), pg_temp.id('a_gm'), pg_temp.sales('2026-12-20')),
  'not ready to close: the channels don''t add up to the bills', 'the close waits while the channels don''t add up to the bills');

-- Replaced after the count: it must say why, and keep the cash the count was made against.
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
  '{"gross":300000,"taxes":10000,"cgst":5000,"sgst":5000,"vat":0,"bills":19,"card":100000,"cash":50000,"transfer":30000,"upi":30000,"swiggy":80000,"zomato":40000}', '[]')$q$,
  'say why the report is being replaced', 'after the count, a replacement says why');
select pg_temp.refused($q$select public.save_pos_report(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
  '{"gross":300000,"taxes":10000,"cgst":5000,"sgst":5000,"vat":0,"card":100000,"cash":60000,"transfer":20000,"upi":20000,"swiggy":80000,"zomato":40000,"replace_reason":"Wrong cash"}', '[]')$q$,
  'the cash is already counted against ₹500 of cash sales%', 'and keeps the cash total the count was made against');
insert into nums values ('r2', public.save_pos_report(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-12-20', 'typed', null, null, null,
  '{"gross":300000,"taxes":10000,"cgst":5000,"sgst":5000,"vat":0,"bills":19,"card":100000,"cash":50000,"transfer":30000,"upi":30000,"swiggy":80000,"zomato":40000,
    "gross_read":"with_tax","replace_reason":"Dine-in was typed ₹100 short",
    "channels":{"dine_in":{"sales":150000,"orders":10},"takeaway":{"sales":30000,"orders":3},"swiggy":{"sales":80000,"orders":4},"zomato":{"sales":40000,"orders":2}}}', '[]'));
select pg_temp.is('the replacement names the report it replaces, which stays; the day uses the new one',
  (select concat_ws('|', replaces = pg_temp.n('r1'), replace_reason, swiggy_kobo, zomato_kobo, district_kobo) from public.pos_reports where id = pg_temp.n('r2'))
  || ' ' || (select count(*) from public.pos_reports where id = pg_temp.n('r1'))
  || ' ' || ((select report_id from public.day_closes where outlet_id = pg_temp.id('o') and business_date = '2026-12-20') = pg_temp.n('r2'))::text,
  't|Dine-in was typed ₹100 short|80000|40000|0 1 true');
select pg_temp.is('the owner and the accountant are told it was replaced after the count, and why',
  (select string_agg(p.display_name || ': ' || n.body, '; ' order by p.display_name) from public.notifications n join public.people p on p.id = n.person_id
    where n.outlet_id = pg_temp.id('o') and n.title = 'Sales report replaced: Sun 20 Dec'),
  'Accountant: GM replaced the report after the cash count: Dine-in was typed ₹100 short; Vikram Mehta (owner): GM replaced the report after the cash count: Dine-in was typed ₹100 short');

select pg_temp.refused(format($q$select public.close_business_day(%L, '2026-12-20', %L, %L, null, null)$q$, pg_temp.id('o'), pg_temp.id('a_gm'), pg_temp.sales('2026-12-20', false)),
  'the sales entry doesn''t match the report', 'what the platforms owe must go to their receivables, not the bank');
select pg_temp.is('it closes: what each platform owes waits in its receivable',
  (public.close_business_day(pg_temp.id('o'), '2026-12-20', pg_temp.id('a_gm'), pg_temp.sales('2026-12-20'), null, null)->>'status')
  || ' ' || pg_temp.posted('sales:' || pg_temp.id('o') || ':2026-12-20'),
  'closed 1010:100000:0,1000:50000:0,1015:30000:0,1110:80000:0,1120:40000:0,4000:0:290000,2310:0:5000,2320:0:5000');
select pg_temp.is('the owner hears what the platforms owe', (select body from public.notifications where person_id = pg_temp.id('a_owner') and outlet_id = pg_temp.id('o') and title = 'Day closed: Sun 20 Dec'),
  'Net sales ₹2,900, ₹1,200 owed by the platforms, cash exact. Closed by GM.');

-- Mon 21 Dec: ₹1,500 of bills, no tax. Card ₹600, cash ₹200, UPI ₹200, Swiggy ₹500.
set kanjo.test_clock = '2026-12-21 22:00+05:30';
select public.save_pos_report(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-12-21', 'typed', null, null, null,
  '{"gross":150000,"taxes":0,"card":60000,"cash":20000,"transfer":20000,"upi":20000,"swiggy":50000,"gross_read":"with_tax"}', '[]');
select public.record_slip(pg_temp.id('o'), '2026-12-21', pg_temp.id('a_gm'), 60000);
select public.record_cash_count(pg_temp.id('o'), '2026-12-21', pg_temp.id('a_gm'), 70000);
select public.close_business_day(pg_temp.id('o'), '2026-12-21', pg_temp.id('a_gm'), pg_temp.sales('2026-12-21'), null, null);
select pg_temp.is('two closed days: card, UPI and Swiggy money to arrive',
  (select string_agg(concat_ws('|', business_date, card_open, upi_open, card_part), ';' order by business_date) from public.money_to_arrive(pg_temp.id('o')))
  || ' 1110=' || pg_temp.balance('1110') || ' 1120=' || pg_temp.balance('1120'),
  '2026-12-20|100000|30000|f;2026-12-21|60000|20000|f 1110=130000 1120=40000');

-- ---------------------------------------------------------------- card and UPI settlements in batches
-- Wed 23 Dec: the acquirer pays ₹1,300 of card sales in one go (all of Sunday's, half of Monday's) less a ₹20 fee and
-- ₹3.60 of GST on it. It arrived on Tuesday, a day already locked, so it posts today, linked back.
set kanjo.test_clock = '2026-12-23 12:00+05:30';
select pg_temp.refused($q$select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_gm'), 'card', '2026-12-22', 'UTR-C1', 130000, 2000, 360,
  '[{"date":"2026-12-20","amount_kobo":100000},{"date":"2026-12-21","amount_kobo":30000}]', 'file', pg_temp.batch('1010', 130000, 2000, 360))$q$,
  'only the accountant or the owner enters settlements', 'the GM doesn''t enter settlements');
select pg_temp.refused($q$select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-22', 'UTR-C1', 170000, 2000, 360,
  '[{"date":"2026-12-20","amount_kobo":100000},{"date":"2026-12-21","amount_kobo":70000}]', 'file', pg_temp.batch('1010', 170000, 2000, 360))$q$,
  'Mon 21 Dec has only ₹600 of card sales still to arrive', 'a day can''t be cleared beyond what is still to arrive');
select pg_temp.refused($q$select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-22', 'UTR-C1', 10000, 0, 0,
  '[{"date":"2026-12-22","amount_kobo":10000}]', 'file', pg_temp.batch('1010', 10000, 0, 0))$q$,
  'Tue 22 Dec isn''t closed yet', 'nor a day that isn''t closed');
select pg_temp.refused($q$select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-22', 'UTR-C1', 130000, 2000, 360,
  '[{"date":"2026-12-20","amount_kobo":100000}]', 'file', pg_temp.batch('1010', 130000, 2000, 360))$q$,
  'the days add up to ₹1,000, not the settlement''s ₹1,300', 'the days must add up to the settlement');
select pg_temp.refused($q$select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-22', 'UTR-C1', 130000, 2000, 360,
  '[{"date":"2026-12-20","amount_kobo":100000},{"date":"2026-12-21","amount_kobo":30000}]', 'file', pg_temp.batch('1010', 130000, 2360, 0))$q$,
  'the entry doesn''t match the settlement', 'the fee''s GST goes to the input credit, not the fee');
insert into nums select 'c1', (public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-22', 'UTR-C1', 130000, 2000, 360,
  '[{"date":"2026-12-20","amount_kobo":100000},{"date":"2026-12-21","amount_kobo":30000}]', 'file', pg_temp.batch('1010', 130000, 2000, 360))->>'settlement_id')::bigint;
select pg_temp.is('the batch posts bank, fee and the fee''s GST against card clearing, today, linked back to the day the money arrived',
  pg_temp.posted('settlement:' || pg_temp.n('c1')) || ' ' || (select business_date || '/' || linked_business_date from public.journal_entries where idempotency_key = 'settlement:' || pg_temp.n('c1')),
  '1020:127640:0,6700:2000:0,1300:360:0,1010:0:130000 2026-12-23/2026-12-22');
select pg_temp.is('Sunday''s card is settled; Monday''s is part settled, ₹300 still to arrive',
  (select string_agg(concat_ws('|', m.business_date, m.card_open, m.card_part), ';' order by m.business_date) from public.money_to_arrive(pg_temp.id('o')) m)
  || ' ' || (select string_agg((settled_at is not null)::text, ',' order by business_date) from public.day_closes where outlet_id = pg_temp.id('o')),
  '2026-12-20|0|t;2026-12-21|30000|t true,false');
select pg_temp.refused($q$select public.submit_settlement(pg_temp.id('o'), '2026-12-21', pg_temp.id('a_acct'), 60000, 0, 'X', pg_temp.batch('1010', 60000, 0, 0))$q$,
  'a settlement already cleared part of this day: record the rest as a settlement', 'a part-settled day isn''t settled whole by hand');
select pg_temp.refused($q$select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-23', 'UTR-C1', 30000, 0, 0,
  '[{"date":"2026-12-21","amount_kobo":30000}]', 'typed', pg_temp.batch('1010', 30000, 0, 0))$q$,
  'settlement UTR-C1 was already recorded', 'a settlement is recorded once');

-- UPI for both days in one, no fee: Sunday is then settled whole, and final.
select pg_temp.is('the UPI batch clears UPI clearing, and Sunday becomes final',
  (public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'upi', '2026-12-23', 'UTR-U1', 50000, 0, 0,
    '[{"date":"2026-12-20","amount_kobo":30000},{"date":"2026-12-21","amount_kobo":20000}]', 'typed', pg_temp.batch('1015', 50000, 0, 0))->>'final')
  || ' ' || pg_temp.state('2026-12-20') || ' 1015=' || pg_temp.balance('1015'),
  '["Sun 20 Dec"] final 1015=0');
select public.record_settlement(pg_temp.id('o'), pg_temp.id('a_acct'), 'card', '2026-12-23', 'UTR-C2', 30000, 600, 108,
  '[{"date":"2026-12-21","amount_kobo":30000}]', 'typed', pg_temp.batch('1010', 30000, 600, 108));
select pg_temp.is('the rest of Monday''s card makes Monday final too, and nothing card or UPI is left to arrive',
  pg_temp.state('2026-12-21') || ' ' || (select count(*) from public.money_to_arrive(pg_temp.id('o'))) || ' 1010=' || pg_temp.balance('1010') || ' 1300=' || pg_temp.balance('1300'),
  'final 0 1010=0 1300=468');
select pg_temp.is('the owner and the GM hear each settlement and what it made final', (select string_agg(body, ' / ' order by id) from public.notifications
  where person_id = pg_temp.id('a_owner') and outlet_id = pg_temp.id('o') and title in ('Card settlement in', 'UPI settlement in')),
  '₹1,276.40 reached the bank (UTR-C1), fees ₹23.60. / ₹500 reached the bank (UTR-U1). Final: Sun 20 Dec. / ₹292.92 reached the bank (UTR-C2), fees ₹7.08. Final: Mon 21 Dec.');

-- ---------------------------------------------------------------- platform payouts
select pg_temp.refused($q$select public.set_platform_terms(pg_temp.id('o'), pg_temp.id('a_gm'), 'swiggy', 2200, '2026-12-01')$q$,
  'only the owner or the accountant sets platform terms', 'the GM doesn''t set a platform''s terms');
select public.set_platform_terms(pg_temp.id('o'), pg_temp.id('a_owner'), 'swiggy', 2200, '2026-12-01', 'Contract of 1 Dec');
select pg_temp.refused($q$select public.set_platform_terms(pg_temp.id('o'), pg_temp.id('a_owner'), 'swiggy', 2000, '2026-12-01')$q$,
  'terms from that day are already set%', 'terms from a day are set once');

-- Swiggy pays for three orders (₹1,300: Sunday's ₹800 and Monday's ₹500) less commission ₹286, its GST ₹51.48, TDS ₹13,
-- TCS ₹6.50, the GST it paid on the orders itself ₹61.91 and ₹20 of other deductions: ₹861.11 reaches the bank.
create temp table p as select '{"paid_on":"2026-12-23","utr":"SWG-UTR-1","period_from":"2026-12-20","period_to":"2026-12-21","orders_kobo":130000,
  "commission_kobo":28600,"commission_gst_kobo":5148,"tds_kobo":1300,"tcs_kobo":650,"gst_paid_kobo":6191,"adjustments_kobo":2000,"net_kobo":86111}'::jsonb as j,
  '[{"order_ref":"S1","order_date":"2026-12-20","order_kobo":50000},{"order_ref":"S2","order_date":"2026-12-20","order_kobo":30000},
    {"order_ref":"S3","order_date":"2026-12-21","order_kobo":50000}]'::jsonb as orders;
select pg_temp.refused($q$select public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_acct'), 'swiggy', (select j || '{"net_kobo":86000}' from p), (select orders from p), 'file',
  pg_temp.payout((select j from p), '1110'))$q$, 'the order value ₹1,300 less the deductions isn''t the ₹860 paid', 'the deductions must take the order value to what was paid');
select pg_temp.refused($q$select public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_acct'), 'swiggy', (select j from p), (select orders - 2 from p), 'file',
  pg_temp.payout((select j from p), '1110'))$q$, 'the orders add up to ₹800, not the payout''s ₹1,300 of order value', 'its orders must add up to its order value');
select pg_temp.refused($q$select public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_acct'), 'swiggy', (select j from p), (select orders from p), 'file',
  pg_temp.payout((select j || '{"gst_paid_kobo":0,"adjustments_kobo":8191}' from p), '1110'))$q$, 'the entry doesn''t match the payout', 'the 9(5) GST comes off GST payable, not other deductions');
select pg_temp.refused($q$select public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_gm'), 'swiggy', (select j from p), (select orders from p), 'file',
  pg_temp.payout((select j from p), '1110'))$q$, 'only the accountant or the owner records payouts', 'the GM doesn''t record payouts');
insert into nums select 'sw1', (public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_acct'), 'swiggy', (select j from p), (select orders from p), 'file',
  pg_temp.payout((select j from p), '1110'))->>'payout_id')::bigint;
select pg_temp.is('the payout clears the receivable, each deduction to its account, the 9(5) GST back out of CGST and SGST',
  pg_temp.posted('payout:' || pg_temp.n('sw1')) || ' 1110=' || pg_temp.balance('1110'),
  '1020:86111:0,6750:28600:0,1300:5148:0,1310:1300:0,1320:650:0,2310:3096:0,2320:3095:0,6760:2000:0,1110:0:130000 1110=0');
select pg_temp.is('each order day is paid in full', (select string_agg(concat_ws('|', business_date, sold, paid), ';' order by business_date) from public.platform_days(pg_temp.id('o'), 'swiggy')),
  '2026-12-20|80000|80000;2026-12-21|50000|50000');
select pg_temp.refused($q$select public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_acct'), 'swiggy',
  '{"paid_on":"2026-12-23","utr":"SWG-UTR-2","orders_kobo":30000,"commission_kobo":0,"net_kobo":30000}',
  '[{"order_ref":"S2","order_date":"2026-12-20","order_kobo":30000}]', 'file',
  pg_temp.payout('{"orders_kobo":30000,"commission_kobo":0,"commission_gst_kobo":0,"tds_kobo":0,"tcs_kobo":0,"gst_paid_kobo":0,"adjustments_kobo":0,"net_kobo":30000}', '1110'))$q$,
  'these orders were already paid in an earlier payout: S2', 'the same order is never paid twice');
select pg_temp.refused($q$select public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_acct'), 'swiggy', (select j from p), '[]', 'file', pg_temp.payout((select j from p), '1110'))$q$,
  'this payout (SWG-UTR-1) was already recorded', 'a payout is recorded once');
-- Zomato pays its ₹400 less ₹80 commission, and adds back ₹5 for a refund it had taken: an addition credits 6760.
insert into nums select 'zo1', (public.record_platform_payout(pg_temp.id('o'), pg_temp.id('a_owner'), 'zomato',
  '{"paid_on":"2026-12-23","utr":"ZOM-1","orders_kobo":40000,"commission_kobo":8000,"adjustments_kobo":-500,"net_kobo":32500}', null, 'typed',
  pg_temp.payout('{"orders_kobo":40000,"commission_kobo":8000,"commission_gst_kobo":0,"tds_kobo":0,"tcs_kobo":0,"gst_paid_kobo":0,"adjustments_kobo":-500,"net_kobo":32500}', '1120'))->>'payout_id')::bigint;
select pg_temp.is('a payout with an addition, and no order list, clears its receivable too',
  pg_temp.posted('payout:' || pg_temp.n('zo1')) || ' 1120=' || pg_temp.balance('1120'), '1020:32500:0,6750:8000:0,6760:0:500,1120:0:40000 1120=0');

-- ---------------------------------------------------------------- the bank statement: money in
select public.add_statement_lines(pg_temp.id('o'), pg_temp.id('a_acct'), 'csv', '[
  {"date":"2026-12-22","description":"AXIS MERCHANT SETTLEMENT","amount_kobo":127640,"reference":"UTR-C1"},
  {"date":"2026-12-23","description":"SWIGGY PAYOUT","amount_kobo":86111,"reference":"SWG-UTR-1"},
  {"date":"2026-12-23","description":"BANK CHARGES","amount_kobo":-1500,"reference":"CHG"}]');
create temp table lines as select description, id from public.bank_statement_lines where outlet_id = pg_temp.id('o');
select pg_temp.refused($q$select public.match_money_in((select id from lines where description = 'AXIS MERCHANT SETTLEMENT'), 'settlement', pg_temp.n('c1'), pg_temp.id('a_gm'))$q$,
  'only the accountant or the owner reconciles', 'the GM doesn''t reconcile the bank');
select pg_temp.refused($q$select public.match_money_in((select id from lines where description = 'SWIGGY PAYOUT'), 'settlement', pg_temp.n('c1'), pg_temp.id('a_acct'))$q$,
  'the line is ₹861.11 but the settlement is ₹1,276.40', 'a line matches only its own amount');
select pg_temp.refused($q$select public.match_money_in((select id from lines where description = 'BANK CHARGES'), 'settlement', pg_temp.n('c1'), pg_temp.id('a_acct'))$q$,
  'only money coming in is matched to a settlement or a payout', 'money going out isn''t a settlement');
select public.match_money_in((select id from lines where description = 'AXIS MERCHANT SETTLEMENT'), 'settlement', pg_temp.n('c1'), pg_temp.id('a_acct'));
select public.match_money_in((select id from lines where description = 'SWIGGY PAYOUT'), 'payout', pg_temp.n('sw1'), pg_temp.id('a_acct'));
select pg_temp.is('the settlement and the payout each know their bank line',
  (select (statement_line_id = (select id from lines where description = 'AXIS MERCHANT SETTLEMENT'))::text from public.settlements where id = pg_temp.n('c1'))
  || ' ' || (select (statement_line_id = (select id from lines where description = 'SWIGGY PAYOUT'))::text from public.platform_payouts where id = pg_temp.n('sw1')),
  'true true');
select pg_temp.refused($q$select public.note_statement_line((select id from lines where description = 'SWIGGY PAYOUT'), pg_temp.id('a_acct'), 'Swiggy money')$q$,
  'this line is already matched or explained', 'a matched line can''t be explained as well');
select pg_temp.refused($q$select public.match_money_in((select id from lines where description = 'SWIGGY PAYOUT'), 'payout', pg_temp.n('zo1'), pg_temp.id('a_acct'))$q$,
  'this line is already matched or explained', 'nor matched twice');

-- ---------------------------------------------------------------- kept as written
select set_config('kanjo.writer', '', true);
select pg_temp.refused(format('update public.settlements set fee_kobo = 0 where id = %s', pg_temp.n('c1')), 'settlements change only through their database functions', 'a settlement isn''t edited');
select pg_temp.refused(format('delete from public.platform_payouts where id = %s', pg_temp.n('sw1')), 'platform_payouts change only through their database functions', 'a payout isn''t deleted');
select pg_temp.refused(format('update public.settlement_days set amount_kobo = 1 where settlement_id = %s', pg_temp.n('c1')), '%', 'a settlement''s days aren''t edited');
select pg_temp.refused(format('update public.platform_payout_orders set order_kobo = 1 where payout_id = %s', pg_temp.n('sw1')), '%', 'a payout''s orders aren''t edited');
select pg_temp.is('the books still balance and the seal holds', (select (sum(debit_kobo) = sum(credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.outlet_id = pg_temp.id('o')) || ' ' || coalesce(public.verify_chain(pg_temp.id('o'))::text, 'intact'), 'true intact');

rollback;
