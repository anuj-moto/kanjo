-- The accountant: bank balance and statement lines (a matched line clears a payment), supplier statements against their
-- ledgers (a difference waits to be explained), and the month signed by two people, after which it is closed for good.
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
drop table if exists t;
create temp table t (name text primary key, id bigint);
-- The accountant works at the test outlet for these tests.
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'accountant', '{}', date '2025-10-01') on conflict do nothing;

set kanjo.test_clock = '2027-01-05 10:00+05:30';

-- ---------------------------------------------------------------- the bank
select pg_temp.refused($q$select public.record_bank_balance('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2027-01-04', 1)$q$,
  '%only the accountant or the owner%', 'the GM doesn''t reconcile the bank');
select pg_temp.is('a bank balance that agrees with the books leaves nothing to explain',
  (public.record_bank_balance('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2027-01-04',
    public.account_balance('22222222-2222-2222-2222-222222222222', '1020', '2027-01-04'))->>'difference'), '0');
-- Recorded first, counted after: a statement doesn't see the rows a function it calls has just written.
drop table if exists bank_diff;
create temp table bank_diff as select (public.record_bank_balance('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-31',
  public.account_balance('22222222-2222-2222-2222-222222222222', '1020', '2026-12-31') - 5000)->>'difference') as difference;
select pg_temp.is('one that differs waits for an explanation',
  (select difference from bank_diff) || ','
  || (select count(*) from public.reconciliation_items where outlet_id = '22222222-2222-2222-2222-222222222222' and kind = 'bank_balance' and status = 'open'), '-5000,1');

insert into t select 'payment', id from public.documents where doc_key = 'pay:part';
select pg_temp.is('the same statement line pasted twice is kept once',
  (public.add_statement_lines('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', 'csv',
     '[{"date":"2026-11-21","description":"Transfer to Test supplier","amount_kobo":-3000000,"reference":"NEFT-0001"},{"date":"2026-11-21","description":"Transfer to Test supplier","amount_kobo":-3000000,"reference":"NEFT-0001"},{"date":"2026-11-30","description":"Bank charges","amount_kobo":-5000,"reference":""}]'))::text, '2');
insert into t select 'line', id from public.bank_statement_lines where reference = 'NEFT-0001';
insert into t select 'charges', id from public.bank_statement_lines where description = 'Bank charges';
select pg_temp.refused($q$select public.match_statement_line((select id from t where name = 'charges'), (select id from t where name = 'payment'), 'aaaaaaaa-0000-0000-0000-000000000002')$q$,
  '%but the payment is%', 'a line matches a payment only to the paisa');
select public.match_statement_line((select id from t where name = 'line'), (select id from t where name = 'payment'), 'aaaaaaaa-0000-0000-0000-000000000002');
select pg_temp.is('the matched payment is cleared', (select count(*)::text from public.payment_clearances where payment_id = (select id from t where name = 'payment')), '1');
select pg_temp.refused($q$select public.note_statement_line((select id from t where name = 'line'), 'aaaaaaaa-0000-0000-0000-000000000002', 'Again')$q$,
  '%already matched or explained%', 'a matched line isn''t explained as well');
select public.note_statement_line((select id from t where name = 'charges'), 'aaaaaaaa-0000-0000-0000-000000000002', 'November bank charges');

-- ---------------------------------------------------------------- supplier statements
select pg_temp.is('a statement that agrees with the ledger leaves nothing to explain',
  (public.record_supplier_statement('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-12-31',
    -public.account_balance('22222222-2222-2222-2222-222222222222', '2000', '2026-12-31', 'bbbbbbbb-0000-0000-0000-000000000005'))->>'difference'), '0');
select public.record_supplier_statement('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-12-31',
  -public.account_balance('22222222-2222-2222-2222-222222222222', '2000', '2026-12-31', 'bbbbbbbb-0000-0000-0000-000000000005') + 1500000);
insert into t select 'difference', id from public.reconciliation_items where kind = 'supplier_statement' and outlet_id = '22222222-2222-2222-2222-222222222222' and status = 'open';
select pg_temp.is('one that differs becomes a difference to explain, and the owner hears of it',
  (select difference_kobo::text from public.reconciliation_items where id = (select id from t where name = 'difference')) || ','
  || (select count(*) from public.notifications where person_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'statement' and outlet_id = '22222222-2222-2222-2222-222222222222'), '1500000,1');

-- ---------------------------------------------------------------- the month
select pg_temp.refused($q$select public.sign_month('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000002', 'DAY,DESCRIPTION,AMOUNT,REMARKS', repeat('e', 64))$q$,
  '%difference isn''t explained%', 'a month with an unexplained difference isn''t signed');
select public.explain_item((select id from t where name = 'difference'), 'aaaaaaaa-0000-0000-0000-000000000002', 'Invoice TS-88 for ₹15,000 not received yet; chasing');
select public.explain_item(id, 'aaaaaaaa-0000-0000-0000-000000000002', 'Bank charges not yet posted') from public.reconciliation_items where kind = 'bank_balance' and status = 'open' and outlet_id = '22222222-2222-2222-2222-222222222222';
select pg_temp.refused($q$select public.sign_month('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000002', 'DAY,DESCRIPTION,AMOUNT,REMARKS', repeat('e', 64))$q$,
  '%stock isn''t counted%', 'a month isn''t signed until its stock is counted, or marked not counted');
select public.record_stock_count('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-01', false, null, 'The test outlet keeps no stock', null);
select pg_temp.refused($q$select public.sign_month('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', null, null)$q$,
  '%accountant signs first%', 'the owner signs after the accountant');
select pg_temp.refused($q$select public.sign_month('22222222-2222-2222-2222-222222222222', '2027-01-01', 'aaaaaaaa-0000-0000-0000-000000000002', 'x', repeat('e', 64))$q$,
  '%hasn''t ended%', 'a month is signed only once it has ended');
select public.sign_month('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000002', 'DAY,DESCRIPTION,AMOUNT,REMARKS', repeat('e', 64));
select pg_temp.is('the accountant''s signature freezes the sheet', (select (snapshot_id is not null)::text from public.month_closes where outlet_id = '22222222-2222-2222-2222-222222222222' and month = '2026-12-01'), 'true');
select public.sign_month('22222222-2222-2222-2222-222222222222', '2026-12-01', 'aaaaaaaa-0000-0000-0000-000000000001', null, null);
-- Reopen the day so its 11:00 lock steps aside: what refuses the entry then is the signed month itself.
select public.unlock_business_day('22222222-2222-2222-2222-222222222222', '2026-12-20', 'aaaaaaaa-0000-0000-0000-000000000001', 'Testing the month guard');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222', '2026-12-20', 'cost', 'Late cost', 'month:late',
  '[{"account":"6800","debit":100},{"account":"1000","credit":100}]', 'posting-1.0')$q$,
  '%signed off%', 'once both have signed, the journal refuses the month');
select pg_temp.refused($q$update public.report_snapshots set content = 'x'$q$, '%kept as written%', 'the frozen sheet can''t be changed');

-- ---------------------------------------------------------------- who sees what
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('the GM doesn''t see bank or statement work', 0,
  $q$select (select count(*) from public.bank_statement_lines) + (select count(*) from public.supplier_statements) + (select count(*) from public.reconciliation_items)$q$);
commit;
reset kanjo.test_clock;
