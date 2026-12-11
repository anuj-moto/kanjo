-- The owner's money: costs (theirs post, others wait for them), advances and setting them against bills, unlocking a locked day,
-- and adjustments. Uses the test outlet on days the other tests don't touch.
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
drop function if exists pg_temp.pair(text, text, bigint);  -- 10_day_close's three-argument version, which would make calls ambiguous
create or replace function pg_temp.pair(p_dr text, p_cr text, p_amount bigint, p_supplier text default null) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', p_dr, 'debit', p_amount, 'supplier', p_supplier), jsonb_build_object('account', p_cr, 'credit', p_amount, 'supplier', p_supplier)))
$$;
drop table if exists t;
create temp table t (name text primary key, id bigint);

set kanjo.test_clock = '2026-12-10 10:00+05:30';

-- ---------------------------------------------------------------- costs
select pg_temp.refused($q$select public.submit_cost('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'diesel 48000', 'Diesel', 4800000, '6100', 'words', 'bank')$q$,
  '%only the GM, the accountant or the owner%', 'staff don''t record costs');
select pg_temp.refused($q$select public.submit_cost('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'diesel 48000', 'Diesel', 4800000, '6100', 'words', 'bank', pg_temp.pair('6100', '1000', 4800000))$q$,
  '%doesn''t match the cost%', 'a cost paid by bank credits the bank, not the till');
insert into t values ('owner_cost', (public.submit_cost('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'diesel 48000 bank', 'Diesel', 4800000, '6100', 'words', 'bank',
  pg_temp.pair('6100', '1020', 4800000))->>'cost_id')::bigint);
select pg_temp.is('the owner''s cost posts at once, marked as their own',
  (select c.status || ',' || c.self_approved || ',' || e.entry_type from public.costs c join public.journal_entries e on e.id = c.entry_id where c.id = (select id from t where name = 'owner_cost')), 'posted,true,cost');
insert into t values ('gm_cost', (public.submit_cost('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'plumber 35000 cash', 'Plumber', 3500000, '6800', 'words', 'cash')->>'cost_id')::bigint);
select pg_temp.is('the GM''s cost waits for the owner, who is told', (select c.status || ',' || (select count(*) from public.notifications n where n.person_id = 'aaaaaaaa-0000-0000-0000-000000000001' and n.title = 'Cost to approve' and n.outlet_id = c.outlet_id)
  from public.costs c where c.id = (select id from t where name = 'gm_cost')), 'proposed,1');
select pg_temp.refused($q$select public.decide_cost((select id from t where name = 'gm_cost'), 'aaaaaaaa-0000-0000-0000-000000000003', true)$q$, '%only the owner%', 'the GM can''t approve the GM''s own cost');
select pg_temp.refused($q$update public.costs set amount_kobo = 1 where id = (select id from t where name = 'gm_cost')$q$, '%only through their database functions%', 'a cost can''t be edited directly');
select public.decide_cost((select id from t where name = 'gm_cost'), 'aaaaaaaa-0000-0000-0000-000000000001', true, null, '6300', pg_temp.pair('6300', '1000', 3500000));
select pg_temp.is('the owner approves it as a repair; it posts to repairs from the till',
  (select c.head || ',' || c.head_source || ',' || c.status from public.costs c where c.id = (select id from t where name = 'gm_cost')), '6300,person,posted');
select pg_temp.refused($q$select public.decide_cost((select id from t where name = 'gm_cost'), 'aaaaaaaa-0000-0000-0000-000000000001', false, 'no')$q$, '%already decided%', 'a decided cost is decided once');

-- ---------------------------------------------------------------- advances
select pg_temp.refused($q$select public.pay_advance('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'adv:gm', 'bbbbbbbb-0000-0000-0000-000000000005', 'bank', 'NEFT-9', 1000000, pg_temp.pair('1400', '1020', 1000000, 'bbbbbbbb-0000-0000-0000-000000000005'))$q$,
  '%only the owner%', 'the GM can''t pay an advance');
insert into t values ('advance', (public.pay_advance('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'adv:one', 'bbbbbbbb-0000-0000-0000-000000000005', 'bank', 'NEFT-ADV-1', 5000000,
  jsonb_build_object('memo', 'Advance', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', '1400', 'debit', 5000000, 'supplier', 'bbbbbbbb-0000-0000-0000-000000000005'), jsonb_build_object('account', '1020', 'credit', 5000000))))->>'document_id')::bigint);
select pg_temp.is('an advance posts to supplier advances, with nothing owed', (select e.entry_type || ',' || public.advance_left(d.id) from public.documents d join public.journal_entries e on e.id = d.entry_id where d.id = (select id from t where name = 'advance')), 'advance,5000000');
do $$
declare r jsonb; d bigint;
begin
  r := public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'money:bill', 'bill_photo', 'test/money-b.jpg', repeat('9', 64), 'image/jpeg', 900);
  perform public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'money:bill', 'goods_photo', 'test/money-g.jpg', repeat('0', 64), 'image/jpeg', 900);
  d := (r->>'document_id')::bigint;
  perform public.record_blind_total(d, 'aaaaaaaa-0000-0000-0000-000000000004', 3000000);
  perform public.submit_bill(d, 'aaaaaaaa-0000-0000-0000-000000000004',
    jsonb_build_object('supplier_id', 'bbbbbbbb-0000-0000-0000-000000000005', 'invoice_no', 'MONEY-1', 'bill_date', '2026-12-10', 'mode', 'credit', 'amount_kobo', 3000000, 'reader', 'off'),
    '[]', '[{"code":"C","name":"Complete","ok":true,"detail":""}]', 'post', '{}', 'policy-1.0', 'checks-1.1',
    jsonb_build_object('memo', 'Purchase bill MONEY-1', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
      jsonb_build_object('account', '5000', 'debit', 3000000), jsonb_build_object('account', '2000', 'credit', 3000000, 'supplier', 'bbbbbbbb-0000-0000-0000-000000000005'))));
  insert into t values ('bill', d);
end $$;
select pg_temp.refused($q$select public.apply_advance((select id from t where name = 'advance'), (select id from t where name = 'bill'), 'aaaaaaaa-0000-0000-0000-000000000001', 3000001, pg_temp.pair('2000', '1400', 3000001, 'bbbbbbbb-0000-0000-0000-000000000005'))$q$,
  '%owes only%', 'an advance is never set against more than the bill owes');
select public.apply_advance((select id from t where name = 'advance'), (select id from t where name = 'bill'), 'aaaaaaaa-0000-0000-0000-000000000001', 3000000,
  pg_temp.pair('2000', '1400', 3000000, 'bbbbbbbb-0000-0000-0000-000000000005'));
select pg_temp.is('setting it against the bill pays the bill and leaves the rest of the advance',
  public.outstanding((select id from t where name = 'bill'))::text || ',' || public.advance_left((select id from t where name = 'advance')), '0,2000000');

-- ---------------------------------------------------------------- unlocking
set kanjo.test_clock = '2026-12-12 14:00+05:30';
select pg_temp.refused($q$select public.unlock_business_day('22222222-2222-2222-2222-222222222222', '2026-12-10', 'aaaaaaaa-0000-0000-0000-000000000003', 'Late drinks bill found')$q$, '%only the owner%', 'the GM can''t unlock a day');
select pg_temp.refused($q$select public.unlock_business_day('22222222-2222-2222-2222-222222222222', '2026-12-10', 'aaaaaaaa-0000-0000-0000-000000000001', 'x')$q$, '%say why%', 'an unlock needs a reason');
select pg_temp.refused($q$select public.unlock_business_day('22222222-2222-2222-2222-222222222222', '2026-12-12', 'aaaaaaaa-0000-0000-0000-000000000001', 'Late drinks bill found')$q$, '%isn''t locked%', 'an open day doesn''t need unlocking');
select pg_temp.is('the owner''s unlock lasts until the next 11:00',
  to_char(public.unlock_business_day('22222222-2222-2222-2222-222222222222', '2026-12-10', 'aaaaaaaa-0000-0000-0000-000000000001', 'Late drinks bill found in the office') at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'),
  '2026-12-13 11:00');
select pg_temp.is('the day takes entries again', public.day_accepts_entries('22222222-2222-2222-2222-222222222222', '2026-12-10')::text, 'true');
set kanjo.test_clock = '2026-12-13 11:01+05:30';
select pg_temp.is('and locks again by itself at 11:00', public.day_accepts_entries('22222222-2222-2222-2222-222222222222', '2026-12-10')::text, 'false');
select pg_temp.refused($q$select public.unlock_business_day('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', 'Change the sales')$q$,
  '%final%', 'a final day stays final');

-- ---------------------------------------------------------------- adjustments
select pg_temp.refused($q$select public.propose_adjustment('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'Stock count', '[]', null)$q$,
  '%only the accountant or the owner%', 'the GM doesn''t propose adjustments');
select pg_temp.refused($q$select public.propose_adjustment('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'Stock count', '[{"account":"1200","debit":100},{"account":"5100","credit":99}]', null)$q$,
  '%debits must equal its credits%', 'an adjustment must balance');
-- Proposed first, read after: a statement doesn't see the rows a function it calls has just written.
insert into t values ('owner_adj', (public.propose_adjustment('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001',
  'December stock count: inventory up', '[{"account":"1200","debit":12000000},{"account":"5100","credit":12000000}]', null)->>'adjustment_id')::bigint);
select pg_temp.is('the owner''s own adjustment posts at once, marked as theirs',
  (select status || ',' || self_approved from public.adjustment_requests where id = (select id from t where name = 'owner_adj')), 'posted,true');

-- ---------------------------------------------------------------- who sees what
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;
grant all on t to authenticated;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('staff never see costs', 0, $q$select count(*) from public.costs$q$);
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('the GM sees only the costs the GM recorded', 1, $q$select count(*) from public.costs where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
commit;
reset kanjo.test_clock;
