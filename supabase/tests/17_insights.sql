-- The owner's Insights: the journal summed by day, entry type and account. A late entry counts on the day it belongs to,
-- a reversed entry and its reversal both drop out, and only the owner and the accountant may ask.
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
create or replace function pg_temp.cash(p_dr text, p_amount bigint) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('account', p_dr, 'debit', p_amount), jsonb_build_object('account', '1000', 'credit', p_amount))
$$;
drop table if exists t;
create temp table t (name text primary key, id bigint);
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'accountant', '{}', date '2025-10-01') on conflict do nothing;

-- 9 March: a sale and a purchase. 10 March, before the 11:00 lock: a bill that belongs to the 9th, and a purchase that
-- is then reversed.
set kanjo.test_clock = '2027-03-10 09:00+05:30';
select public.post_entry('22222222-2222-2222-2222-222222222222', '2027-03-09', 'sales', 'Sales', 'ins:sale',
  jsonb_build_array(jsonb_build_object('account', '1000', 'debit', 500000), jsonb_build_object('account', '4000', 'credit', 500000)), 'posting-1.0');
select public.post_entry('22222222-2222-2222-2222-222222222222', '2027-03-09', 'purchase', 'Market', 'ins:buy', pg_temp.cash('5000', 100000), 'posting-1.0');
select public.post_entry('22222222-2222-2222-2222-222222222222', '2027-03-10', 'purchase', 'Late bill', 'ins:late', pg_temp.cash('5000', 20000), 'posting-1.0', null, null, '2027-03-09');
insert into t values ('wrong', public.post_entry('22222222-2222-2222-2222-222222222222', '2027-03-10', 'purchase', 'Typed twice', 'ins:wrong', pg_temp.cash('5000', 70000), 'posting-1.0'));
select public.post_entry('22222222-2222-2222-2222-222222222222', '2027-03-10', 'reversal', 'Reverses the bill typed twice', 'ins:wrong:rev',
  jsonb_build_array(jsonb_build_object('account', '1000', 'debit', 70000), jsonb_build_object('account', '5000', 'credit', 70000)), 'posting-1.0', null, (select id from t where name = 'wrong'));

set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.is('a day''s sales and purchases are summed, a late bill counting on its own day',
  (select string_agg(entry_type || ':' || account_code || ':' || debit_kobo || ':' || credit_kobo, ',' order by entry_type, account_code)
   from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-09', '2027-03-09')),
  'purchase:1000:0:120000,purchase:5000:120000:0,sales:1000:500000:0,sales:4000:0:500000');
select pg_temp.is('a reversed entry and its reversal both drop out',
  (select count(*)::text from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-10', '2027-03-10')), '0');
select pg_temp.is('without a start, it runs from the first entry',
  (select (count(*) > 0)::text from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-10') where day < '2027-03-09'), 'true');
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000002';
select pg_temp.is('the accountant sees the same',
  (select sum(debit_kobo)::text from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-09', '2027-03-09')), '620000');
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.is('the GM sees nothing', (select count(*)::text from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-10', '2027-03-01')), '0');
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.is('staff see nothing', (select count(*)::text from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-10', '2027-03-01')), '0');
reset request.jwt.claim.sub;

begin; set local role anon;
select pg_temp.refused($q$select * from public.ledger_by_day('22222222-2222-2222-2222-222222222222', '2027-03-10')$q$, '%permission denied%', 'someone signed out can''t call it at all');
rollback;
reset kanjo.test_clock;
