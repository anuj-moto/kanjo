-- Closing the day: the POS report, the slip, voids, banking, the blind cash count, every gate checked at the moment of
-- closing, the entries it posts and the seal it stores; then the settlement that makes the day final.
\set QUIET on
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

insert into public.people (id, display_name) values ('aaaaaaaa-0000-0000-0000-000000000006', 'Head chef') on conflict do nothing;
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 'staff', '{ordering}', date '2025-10-01') on conflict do nothing;

-- ₹10,00,000 gross, ₹50,000 discounts, ₹50,000 GST (CGST and SGST ₹25,000 each) and ₹25,000 service charge; guests paid
-- ₹6,00,000 card, ₹2,50,000 cash, ₹1,00,000 bank transfer (no UPI: test 33 takes UPI to its own clearing account).
create or replace function pg_temp.fields() returns jsonb language sql as $$
  select '{"gross":100000000,"discounts":5000000,"taxes":5000000,"cgst":2500000,"sgst":2500000,"vat":0,"service":2500000,"covers":40,"bills":18,"card":60000000,"cash":25000000,"transfer":10000000,"upi":0,"guest_credit":0}'::jsonb
$$;
create or replace function pg_temp.sales(p_card bigint default 60000000) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Sales', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', '1010', 'debit', p_card), jsonb_build_object('account', '1000', 'debit', 25000000),
    jsonb_build_object('account', '1020', 'debit', 10000000), jsonb_build_object('account', '4900', 'debit', 5000000),
    jsonb_build_object('account', '4000', 'credit', 92500000 + p_card - 60000000), jsonb_build_object('account', '2310', 'credit', 2500000),
    jsonb_build_object('account', '2320', 'credit', 2500000), jsonb_build_object('account', '4100', 'credit', 2500000)))
$$;
create or replace function pg_temp.pair(p_dr text, p_cr text, p_amount bigint) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', p_dr, 'debit', p_amount), jsonb_build_object('account', p_cr, 'credit', p_amount)))
$$;
create or replace function pg_temp.close(p_date date, p_by text, p_sales jsonb, p_short bigint) returns jsonb language sql as $$
  select public.close_business_day('22222222-2222-2222-2222-222222222222', p_date, p_by::uuid, p_sales, pg_temp.pair('1020', '1000', 10000000),
    case when p_short > 0 then pg_temp.pair('6900', '1000', p_short) else null end)
$$;
drop table if exists t;
create temp table t (name text primary key, id bigint);

set kanjo.test_clock = '2026-12-01 21:00+05:30';

-- ---------------------------------------------------------------- the report and the slip
select pg_temp.refused($q$select public.save_pos_report('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', '2026-12-01', 'typed', null, null, null, pg_temp.fields(), '[]')$q$,
  '%only the GM or the owner%', 'staff don''t enter the sales report');
select pg_temp.refused($q$select public.save_pos_report('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-02', 'typed', null, null, null, pg_temp.fields(), '[]')$q$,
  '%hasn''t started%', 'tomorrow can''t be closed today');
select public.save_pos_report('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-01', 'paste', 'Gross sales 1,000,000', repeat('d', 64),
  'pos-generic@1', pg_temp.fields(), '[{"item":"Paneer tikka","amount_kobo":450000}]');
select pg_temp.refused($q$select public.save_pos_report('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-01', 'paste', 'Gross sales 1,000,000', repeat('d', 64), 'pos-generic@1', pg_temp.fields(), '[]')$q$,
  '%already entered%', 'the same report isn''t entered twice');
select pg_temp.refused($q$update public.pos_reports set gross_kobo = 1 where sha256 = repeat('d', 64)$q$, '%kept as written%', 'a saved report can''t be edited');
select public.record_slip('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 59000000);
select public.record_banking('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 10000000, 'GTB 4411');

-- A staff bill posted today, for the GM's one confirmation at close.
do $$
declare r jsonb; d bigint;
begin
  r := public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'close:bill', 'bill_photo', 'test/close-b.jpg', repeat('1', 64), 'image/jpeg', 900);
  perform public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'close:bill', 'goods_photo', 'test/close-g.jpg', repeat('2', 64), 'image/jpeg', 900);
  d := (r->>'document_id')::bigint;
  perform public.record_blind_total(d, 'aaaaaaaa-0000-0000-0000-000000000004', 1500000);
  perform public.submit_bill(d, 'aaaaaaaa-0000-0000-0000-000000000004',
    jsonb_build_object('supplier_id', 'bbbbbbbb-0000-0000-0000-000000000005', 'invoice_no', 'CLOSE-1', 'bill_date', '2026-12-01', 'mode', 'credit', 'amount_kobo', 1500000, 'reader', 'off'),
    '[]', '[{"code":"C","name":"Complete","ok":true,"detail":""},{"code":"A","name":"Adds up","ok":true,"detail":""},{"code":"P","name":"Makes sense","ok":true,"detail":""},{"code":"D","name":"Not a duplicate","ok":true,"detail":""}]',
    'post', '{}', 'policy-1.0', 'checks-1.1', jsonb_build_object('memo', 'Purchase bill CLOSE-1', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
      jsonb_build_object('account', '5000', 'debit', 1500000), jsonb_build_object('account', '2000', 'credit', 1500000, 'supplier', 'bbbbbbbb-0000-0000-0000-000000000005'))));
  insert into t select 'staff_entry', entry_id from public.documents where id = d;
end $$;

-- ---------------------------------------------------------------- the blind count
insert into t values ('expected', public.expected_cash('22222222-2222-2222-2222-222222222222', '2026-12-01'));
select pg_temp.is('what the till should hold includes tonight''s cash sales, less the cash banked',
  ((select id from t where name = 'expected') - public.cash_balance('22222222-2222-2222-2222-222222222222', '2026-12-01'))::text, '15000000');
select pg_temp.is('the count is saved, and only then is the expected figure shown',
  (public.record_cash_count('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', (select id from t where name = 'expected') - 30000)->>'difference'), '-30000');
select pg_temp.refused($q$select public.record_cash_count('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 1)$q$,
  '%already counted%', 'the cash is counted once');
select pg_temp.refused($q$select public.record_banking('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 0, null)$q$,
  '%already counted%', 'the banking can''t change after the count');
select pg_temp.refused($q$select public.save_pos_report('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-01', 'typed', null, null, null, pg_temp.fields(), '[]')$q$,
  '%say why the report is being replaced%', 'after the count a replacement report must say why');

-- ---------------------------------------------------------------- the gates
select pg_temp.refused($q$select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 30000)$q$,
  '%card slip doesn''t match%a void has no reason%', 'no close while the slip differs and a void has no reason');
select public.record_slip('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 60000000);
select public.explain_void((select v.id from public.day_voids v join public.pos_reports r on r.id = v.report_id where r.sha256 = repeat('d', 64)),
  'aaaaaaaa-0000-0000-0000-000000000003', 'Guest changed their order');
select pg_temp.refused($q$select public.explain_void((select v.id from public.day_voids v join public.pos_reports r on r.id = v.report_id where r.sha256 = repeat('d', 64)), 'aaaaaaaa-0000-0000-0000-000000000003', 'Again')$q$,
  '%already has its reason%', 'a void''s reason is given once');

insert into t values ('typed', (public.submit_typed_bill('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'close:typed',
  '{"supplier_id":"bbbbbbbb-0000-0000-0000-000000000005","invoice_no":"CLOSE-T","bill_date":"2026-12-01","mode":"credit","amount_kobo":1000000}', '[]',
  '[{"code":"C","name":"Complete","ok":true,"detail":""}]', 'post', '{}', 'policy-1.0', 'checks-1.1', array['Typed in by hand: no photo yet'])->>'exception_id')::bigint);
insert into t values ('order', (public.submit_order('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000006', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-12-01',
  '[{"item":"Tomatoes (basket)","item_key":"tomatoes basket","qty_milli":10000,"unit_price_kobo":180000,"amount_kobo":1800000}]')->>'order_id')::bigint);
select public.review_order((select id from t where name = 'order'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve');
select pg_temp.refused($q$select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 30000)$q$,
  '%a bill from this day is waiting%an expected delivery%', 'no close while a bill waits or a delivery isn''t accounted for');
select public.resolve_exception((select id from t where name = 'typed'), 'aaaaaaaa-0000-0000-0000-000000000003', 'reject', 'Duplicate of CLOSE-1');
select public.mark_didnt_come((select id from t where name = 'order'), '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000004', 'Not delivered');
select pg_temp.refused($q$select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(59000000), 30000)$q$,
  '%sales entry doesn''t match the report%', 'the sales entry must say what the report says');
select pg_temp.refused($q$select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 20000)$q$,
  '%cash count entry doesn''t match%', 'the cash entry must match the difference');
select pg_temp.refused($q$select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000004', pg_temp.sales(), 30000)$q$,
  '%only the GM or the owner%', 'staff can''t close the day');

-- ---------------------------------------------------------------- the close
select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 30000);
select pg_temp.is('closing posts the sales, the banking and the ₹300 short together',
  (select string_agg(entry_type, ',' order by id) from public.journal_entries where outlet_id = '22222222-2222-2222-2222-222222222222' and business_date = '2026-12-01' and entry_type <> 'purchase'),
  'sales,banking,cash_count');
select pg_temp.is('the day is shift closed, clean, and sealed with the last entry',
  (select b.state || ',' || c.clean || ',' || (c.seal = (select hash from public.journal_entries where outlet_id = c.outlet_id order by id desc limit 1))
   from public.day_closes c join public.business_days b using (outlet_id, business_date) where c.outlet_id = '22222222-2222-2222-2222-222222222222' and c.business_date = '2026-12-01'),
  'shift_closed,true,true');
select pg_temp.is('the GM''s check of the staff''s bill is stamped on it',
  (select confirmed_by::text from public.entry_confirmations where entry_id = (select id from t where name = 'staff_entry')), 'aaaaaaaa-0000-0000-0000-000000000003');
select pg_temp.is('the till now holds what was counted',
  (public.cash_balance('22222222-2222-2222-2222-222222222222', '2026-12-01') = (select counted_kobo from public.day_closes where outlet_id = '22222222-2222-2222-2222-222222222222' and business_date = '2026-12-01'))::text, 'true');
select pg_temp.refused($q$select pg_temp.close('2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 30000)$q$, '%already closed%', 'a day closes once');
select pg_temp.refused($q$select public.record_slip('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 1)$q$, '%already closed%', 'nothing changes on a closed day');
select pg_temp.is('the owner is told the day closed', (select count(*)::text from public.notifications where person_id = 'aaaaaaaa-0000-0000-0000-000000000001' and title like 'Day closed%' and outlet_id = '22222222-2222-2222-2222-222222222222'), '1');

-- ---------------------------------------------------------------- the settlement makes it final
set kanjo.test_clock = '2026-12-02 10:00+05:30';
select pg_temp.refused($q$select public.submit_settlement('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000003', 59250000, 750000, 'CS-1', '{}')$q$,
  '%only the accountant or the owner%', 'the GM doesn''t enter settlements');
select pg_temp.refused($q$select public.submit_settlement('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', 59250000, 700000, 'CS-1', '{}')$q$,
  '%must equal the day''s card sales%', 'received plus fees must equal the card sales');
select public.submit_settlement('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', 59250000, 750000, 'CS-1',
  jsonb_build_object('memo', 'Card settlement, CS-1', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', '1020', 'debit', 59250000), jsonb_build_object('account', '6700', 'debit', 750000), jsonb_build_object('account', '1010', 'credit', 60000000))));
select pg_temp.is('the settlement clears the day''s card sales and the day is final',
  (select b.state || ',' || (select coalesce(sum(l.debit_kobo - l.credit_kobo), 0) from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
                             where e.outlet_id = b.outlet_id and l.account_code = '1010' and coalesce(e.linked_business_date, e.business_date) = '2026-12-01')
   from public.business_days b where b.outlet_id = '22222222-2222-2222-2222-222222222222' and b.business_date = '2026-12-01'), 'final,0');
select pg_temp.refused($q$select public.submit_settlement('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', 59250000, 750000, 'CS-1', '{}')$q$,
  '%already settled%', 'a day is settled once');

-- ---------------------------------------------------------------- a big cash difference waits for the owner
set kanjo.test_clock = '2026-12-02 22:00+05:30';
select public.save_pos_report('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-02', 'typed', null, null, null, pg_temp.fields(), '[]');
select public.record_slip('22222222-2222-2222-2222-222222222222', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003', 60000000);
select public.record_banking('22222222-2222-2222-2222-222222222222', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003', 10000000, 'GTB 4412');
select public.record_cash_count('22222222-2222-2222-2222-222222222222', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003',
  public.expected_cash('22222222-2222-2222-2222-222222222222', '2026-12-02') - 2500000);
select pg_temp.refused($q$select pg_temp.close('2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 2500000)$q$,
  '%isn''t explained%the owner hasn''t approved%', 'a ₹25,000 shortfall needs the GM''s explanation and the owner''s approval');
select public.explain_cash('22222222-2222-2222-2222-222222222222', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003', 'Float note missing; checking the CCTV');
select pg_temp.refused($q$select public.approve_cash('22222222-2222-2222-2222-222222222222', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003')$q$,
  '%only the owner%', 'the GM can''t approve the shortfall');
select pg_temp.is('the owner is asked to approve it', (select count(*)::text from public.notifications where person_id = 'aaaaaaaa-0000-0000-0000-000000000001' and title = 'Cash difference to approve'
  and outlet_id = '22222222-2222-2222-2222-222222222222'), '1');
select public.approve_cash('22222222-2222-2222-2222-222222222222', '2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000001');
select pg_temp.close('2026-12-02', 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.sales(), 2500000);
select pg_temp.is('the day closes, not counted as clean', (select clean::text from public.day_closes where outlet_id = '22222222-2222-2222-2222-222222222222' and business_date = '2026-12-02'), 'false');

-- ---------------------------------------------------------------- who sees what
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('staff don''t see the sales reports or the closes', 0, $q$select (select count(*) from public.pos_reports) + (select count(*) from public.day_closes)$q$);
do $$ begin
  begin
    perform public.close_business_day('22222222-2222-2222-2222-222222222222', '2026-12-03', 'aaaaaaaa-0000-0000-0000-000000000004', '{}', null, null);
    raise exception 'close_business_day was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t call the close directly (server only)';
  end;
end $$;
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('the GM sees the outlet''s closes', 2, $q$select count(*) from public.day_closes where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
commit;
select pg_temp.is('the test outlet''s books still balance and its seal holds',
  (select (sum(l.debit_kobo) = sum(l.credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = '22222222-2222-2222-2222-222222222222') || ','
  || coalesce(public.verify_chain('22222222-2222-2222-2222-222222222222')::text, 'intact'), 'true,intact');
reset kanjo.test_clock;
