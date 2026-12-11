-- Phase 4 of the finance back office: reports to trust. The month-end stock count moves inventory against stock change
-- on the month's last day, even after that day's lock; the month can't be signed without it (or the plain word that it
-- wasn't counted). A bill's GST is typed once, moved to input credit only when the outlet claims it. The owner's morning
-- summary is kept once per day. Tally's ledger names are set by the books' keepers. Rolled back.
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

-- Business A is the seed's (owner …01, accountant …02, GM …03); the platform gives it an outlet for these tests.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002'), ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (phase 4)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
set kanjo.test_clock = '2026-11-10 21:00+05:30';
insert into ids values ('o', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Andheri East'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('o'), pg_temp.id('a_owner'), 'gm', '{}');
select public.set_access(pg_temp.id('a_acct'), pg_temp.id('o'), pg_temp.id('a_owner'), 'accountant', '{}');

create function pg_temp.posted(p_key text) returns text language sql as $$
  select e.entry_type || '@' || e.business_date || coalesce('>' || e.linked_business_date, '') || ' '
         || string_agg(l.account_code || ':' || l.debit_kobo || ':' || l.credit_kobo, ',' order by l.id)
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = p_key
  group by e.entry_type, e.business_date, e.linked_business_date
$$;
create function pg_temp.entry(p_lines jsonb) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.1', 'lines', p_lines)
$$;
create function pg_temp.two(p_dr text, p_cr text, p_amount bigint) returns jsonb language sql as $$
  select pg_temp.entry(jsonb_build_array(jsonb_build_object('account', p_dr, 'debit', p_amount, 'credit', 0), jsonb_build_object('account', p_cr, 'debit', 0, 'credit', p_amount)))
$$;
-- A posted purchase bill, as receiving leaves it: the document and its entry (paid in cash, so no supplier line).
create function pg_temp.bill(p_key text, p_day date, p_amount bigint) returns bigint language plpgsql as $$
declare e bigint; d bigint;
begin
  e := public.post_entry(pg_temp.id('o'), p_day, 'purchase', 'Purchase bill, Fresh Farms ' || p_key, 'p4:' || p_key, pg_temp.two('5000', '1000', p_amount)->'lines', 'posting-1.1', pg_temp.id('a_gm'));
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, printed_supplier, invoice_no, mode, amount_kobo, created_by, entry_id)
  values (pg_temp.id('o'), 'bill', 'p4:' || p_key, 'posted', p_day, 'Fresh Farms', p_key, 'cash', p_amount, pg_temp.id('a_gm'), e) returning id into d;
  perform set_config('kanjo.writer', '', true);
  return d;
end $$;

-- ---------------------------------------------------------------- the month's own entries
select pg_temp.refused($q$insert into public.journal_entries (outlet_id, business_date, entry_type, memo, idempotency_key, rule_version, hash)
  values (pg_temp.id('o'), '2026-11-10', 'stocktake', 'x', 'x', 'x', 'x')$q$, '%entry_type_check%', 'only known kinds of entry are kept');
insert into nums values ('bill1', pg_temp.bill('INV-9', '2026-11-10', 4200000));
set kanjo.test_clock = '2026-11-12 21:00+05:30';
insert into nums values ('bill2', pg_temp.bill('INV-10', '2026-11-12', 1050000));

-- ---------------------------------------------------------------- the stock count
set kanjo.test_clock = '2026-11-29 21:00+05:30';
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-11-01', true, 1200000, null, pg_temp.two('1200', '5100', 1200000))$q$,
  '%last day or after%', 'the stock is counted on the month''s last day, not before');
set kanjo.test_clock = '2026-11-30 22:00+05:30';
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-11-01', false, null, 'Did not count', null)$q$,
  '%only the owner or the accountant says%', 'the GM counts, but doesn''t say the stock wasn''t counted');
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_acct'), '2026-11-01', false, null, 'no', null)$q$,
  '%say why%', 'not counted needs a reason');
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-11-02', true, 1200000, null, null)$q$,
  '%first day%', 'a month starts on its first day');
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-11-01', true, 1200000, null, pg_temp.two('1200', '5100', 1100000))$q$,
  '%doesn''t move the stock%', 'the entry must move inventory to exactly what was counted');
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-11-01', true, 1200000, null, pg_temp.two('1200', '4000', 1200000))$q$,
  '%doesn''t move the stock%', 'and only against stock change');
insert into nums values ('count1', (public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_gm'), '2026-11-01', true, 1200000, 'Stores and walk-in', pg_temp.two('1200', '5100', 1200000))->>'id')::bigint);
select pg_temp.is('the GM''s count moves inventory up against stock change, on the month''s last day',
  pg_temp.posted('stock:' || pg_temp.n('count1')), 'stock_count@2026-11-30 1200:1200000:0,5100:0:1200000');
select pg_temp.is('the owner and the accountant hear of it', (select string_agg(title || ': ' || body, ' | ' order by person_id) from public.notifications
  where outlet_id = pg_temp.id('o') and kind = 'stock'),
  'Stock counted: November 2026: ₹12,000 on hand at cost. The month''s food cost is ₹12,000 less. | Stock counted: November 2026: ₹12,000 on hand at cost. The month''s food cost is ₹12,000 less.');

-- After the day's lock, a recount still lands on the month's last day: the month's own entry, not today's.
set kanjo.test_clock = '2026-12-03 12:00+05:30';
select pg_temp.refused($q$select public.post_entry(pg_temp.id('o'), '2026-11-30', 'cost', 'Late cost', 'p4:late', pg_temp.two('6800', '1020', 100)->'lines', 'posting-1.1')$q$,
  '%locked%', 'any other entry on the locked last day is refused');
select pg_temp.refused($q$select public.post_entry(pg_temp.id('o'), '2026-11-29', 'stock_count', 'Count', 'p4:mid', pg_temp.two('1200', '5100', 100)->'lines', 'posting-1.1')$q$,
  '%locked%', 'and a stock count on any day but the month''s last');
insert into nums values ('count2', (public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_acct'), '2026-11-01', true, 1000000, 'Recounted the walk-in', pg_temp.two('5100', '1200', 200000))->>'id')::bigint);
select pg_temp.is('a recount moves it again from where the books are', pg_temp.posted('stock:' || pg_temp.n('count2')), 'stock_count@2026-11-30 5100:200000:0,1200:0:200000');
select pg_temp.is('a count that agrees with the books posts nothing',
  (public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_acct'), '2026-11-01', true, 1000000, null, null)->>'entry_id') || '', null);
select pg_temp.is('every count is kept, the newest last', (select string_agg(coalesce(value_kobo::text, '-') || '/' || book_kobo, ',' order by id) from public.stock_counts where outlet_id = pg_temp.id('o')),
  '1200000/0,1000000/1200000,1000000/1000000');
select pg_temp.is('the stock gate passes for November, not December', (select string_agg(m || ':' || ok, ',') from (
  select 'nov' m, ok from public.month_gates(pg_temp.id('o'), '2026-11-01') where key = 'stock'
  union all select 'dec', ok from public.month_gates(pg_temp.id('o'), '2026-12-01') where key = 'stock') x), 'nov:true,dec:false');

-- ---------------------------------------------------------------- the GST on bills
select pg_temp.is('a new outlet doesn''t claim input credit', (select gst_input_credit::text from public.outlets where id = pg_temp.id('o')), 'false');
select pg_temp.refused(format($q$select public.record_bill_gst(pg_temp.id('o'), pg_temp.id('a_acct'), %s, null, 4000000, 100000, 100000, 0, pg_temp.two('1300', '5000', 200000))$q$, pg_temp.n('bill1')),
  '%doesn''t claim input credit%', 'without the claim, nothing moves to input credit');
select pg_temp.refused(format($q$select public.record_bill_gst(pg_temp.id('o'), pg_temp.id('a_gm'), %s, null, 4000000, 100000, 100000, 0, null)$q$, pg_temp.n('bill1')),
  '%only the accountant or the owner%', 'the GM doesn''t type bills'' GST');
select pg_temp.is('the GST is kept for the register', (public.record_bill_gst(pg_temp.id('o'), pg_temp.id('a_acct'), pg_temp.n('bill1'), '27aaaaa0000a1z5', 4000000, 100000, 100000, 0, null))->>'claimed', 'false');
select pg_temp.is('and stays in purchases', (select supplier_gstin || ' ' || (entry_id is null) from public.bill_gst where document_id = pg_temp.n('bill1')), '27AAAAA0000A1Z5 true');
select pg_temp.refused(format($q$select public.record_bill_gst(pg_temp.id('o'), pg_temp.id('a_acct'), %s, null, 4000000, 100000, 100000, 0, null)$q$, pg_temp.n('bill1')),
  '%already recorded%', 'a bill''s GST is typed once');

select pg_temp.refused($q$select public.set_gst_input_credit(pg_temp.id('o'), pg_temp.id('a_gm'), true)$q$, '%only the owner or the accountant%', 'the GM doesn''t set the claim');
select public.set_gst_input_credit(pg_temp.id('o'), pg_temp.id('a_acct'), true);
create function pg_temp.gst(p_gstin text, p_taxable bigint, p_c bigint, p_s bigint, p_i bigint, p_entry jsonb) returns jsonb language sql as $$
  select public.record_bill_gst(pg_temp.id('o'), pg_temp.id('a_acct'), pg_temp.n('bill2'), p_gstin, p_taxable, p_c, p_s, p_i, p_entry)
$$;
select pg_temp.refused($q$select pg_temp.gst(null, 1000000, 25000, 25000, 0, pg_temp.two('1300', '5000', 40000))$q$, '%doesn''t move the bill''s GST%', 'the entry moves exactly the GST');
select pg_temp.refused($q$select pg_temp.gst(null, 1000000, 25000, 25000, 0, null)$q$, '%doesn''t move the bill''s GST%', 'with the claim on, the entry is needed');
select pg_temp.refused($q$select pg_temp.gst(null, 1000000, 25000, 25000, 50000, pg_temp.two('1300', '5000', 100000))$q$, '%IGST%or CGST and SGST, not both%', 'a bill charges IGST or CGST and SGST');
select pg_temp.refused($q$select pg_temp.gst(null, 1000000, 30000, 20000, 0, pg_temp.two('1300', '5000', 50000))$q$, '%CGST and SGST are the same%', 'CGST and SGST match');
select pg_temp.refused($q$select pg_temp.gst(null, 1100000, 25000, 25000, 0, pg_temp.two('1300', '5000', 50000))$q$, '%more than the bill%', 'the taxable value and GST can''t come to more than the bill');
select pg_temp.refused($q$select pg_temp.gst('27AAAA', 1000000, 25000, 25000, 0, pg_temp.two('1300', '5000', 50000))$q$, '%GSTIN is 15%', 'a GSTIN has 15 characters');
select pg_temp.gst(null, 1000000, 25000, 25000, 0, pg_temp.two('1300', '5000', 50000));
select pg_temp.is('the claimed GST moves to input credit on the month''s last day, linked to the bill''s day',
  pg_temp.posted('bill-gst:' || pg_temp.n('bill2')), 'input_gst@2026-11-30>2026-11-12 1300:50000:0,5000:0:50000');

-- ---------------------------------------------------------------- reads for the reports
select pg_temp.is('balances at the month''s end: stock, input credit, purchases', (select string_agg(account_code || ':' || (debit_kobo - credit_kobo), ',' order by account_code)
  from public.account_balances(pg_temp.id('o'), '2026-11-30') where account_code in ('1200', '1300', '5000', '5100')), '1200:1000000,1300:50000,5000:5200000,5100:-1000000');
select pg_temp.is('an account''s lines in a period, in order', (select string_agg(business_date || ' ' || entry_type || ' ' || (debit_kobo - credit_kobo), ', ')
  from public.account_lines(pg_temp.id('o'), '1200', '2026-11-01', '2026-11-30')), '2026-11-30 stock_count 1200000, 2026-11-30 stock_count -200000');

-- ---------------------------------------------------------------- the signed month
select public.sign_month(pg_temp.id('o'), '2026-11-01', pg_temp.id('a_acct'), 'DAY,DESCRIPTION,AMOUNT,REMARKS', repeat('e', 64));
select public.sign_month(pg_temp.id('o'), '2026-11-01', pg_temp.id('a_owner'), null, null);
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_acct'), '2026-11-01', true, 900000, null, pg_temp.two('5100', '1200', 100000))$q$,
  '%signed off%', 'a signed month''s stock isn''t counted again');
insert into nums values ('bill3', (select id from public.documents where doc_key = 'p4:INV-9'));
select pg_temp.refused(format($q$select public.record_bill_gst(pg_temp.id('o'), pg_temp.id('a_owner'), %s, null, 10, 1, 1, 0, pg_temp.two('1300', '5000', 2))$q$, pg_temp.n('bill3')),
  '%signed off%', 'nor a bill''s GST added');
select pg_temp.refused($q$select public.record_stock_count(pg_temp.id('o'), pg_temp.id('a_acct'), '2026-12-01', true, 900000, null, null)$q$,
  '%last day or after%', 'December is counted at its end');

-- ---------------------------------------------------------------- the owner's morning summary
select pg_temp.refused($q$select public.record_daily_summary(pg_temp.id('o'), '2026-12-03', 'Andheri East, today', 'Body', '{}')$q$,
  '%day that has ended%', 'a summary is for a day that has ended');
insert into nums values ('summary', public.record_daily_summary(pg_temp.id('o'), '2026-12-02', 'Andheri East, Wednesday, 2 Dec: no sales report', 'No sales report for Wednesday, 2 Dec yet.', '{"sales": null}'));
select pg_temp.is('a second run writes nothing', coalesce(public.record_daily_summary(pg_temp.id('o'), '2026-12-02', 'Again', 'Again', '{}')::text, 'none'), 'none');
select pg_temp.is('only the owner is told, once', (select string_agg(person_id::text || ' ' || title || ' ' || link, ',') from public.notifications where outlet_id = pg_temp.id('o') and kind = 'summary'),
  pg_temp.id('a_owner') || ' Andheri East, Wednesday, 2 Dec: no sales report /close?date=2026-12-02');
select public.summary_emailed(pg_temp.n('summary'));
select pg_temp.is('the email is noted', (select (emailed_at is not null)::text from public.daily_summaries where id = pg_temp.n('summary')), 'true');
select pg_temp.refused(format($q$update public.daily_summaries set body = 'Changed' where id = %s$q$, pg_temp.n('summary')), '%only through their database functions%', 'a summary isn''t edited');

-- ---------------------------------------------------------------- Tally
select pg_temp.refused($q$select public.set_tally_ledgers(pg_temp.id('o'), pg_temp.id('a_gm'), 'X', '{}')$q$, '%only the accountant or the owner%', 'the GM doesn''t name Tally ledgers');
select pg_temp.refused($q$select public.set_tally_ledgers(pg_temp.id('o'), pg_temp.id('a_acct'), 'X', '{"9999": "Nothing"}')$q$, '%no account 9999%', 'only real accounts are named');
select pg_temp.is('the accountant names ledgers', public.set_tally_ledgers(pg_temp.id('o'), pg_temp.id('a_acct'), 'Andheri Foods Pvt Ltd', '{"5000": "Purchase A/c", "1000": "Cash"}')::text, '2');
select pg_temp.is('and the company', (select tally_company from public.outlets where id = pg_temp.id('o')), 'Andheri Foods Pvt Ltd');
select public.set_tally_ledgers(pg_temp.id('o'), pg_temp.id('a_acct'), '', '{"1000": "", "5000": "Purchases"}');
select pg_temp.is('a blank name goes back to the account''s own; a blank company to the open one', (select string_agg(account_code || '=' || ledger_name, ',') from public.tally_ledgers where outlet_id = pg_temp.id('o'))
  || ' ' || coalesce((select tally_company from public.outlets where id = pg_temp.id('o')), 'none'), '5000=Purchases none');

-- ---------------------------------------------------------------- kept as written
select pg_temp.refused($q$insert into public.stock_counts (outlet_id, month, counted, value_kobo, book_kobo, counted_by) values (pg_temp.id('o'), '2026-12-01', true, 1, 0, pg_temp.id('a_gm'))$q$,
  '%only through their database functions%', 'a stock count is recorded only through its function');
select pg_temp.refused(format($q$update public.bill_gst set cgst_kobo = 1 where document_id = %s$q$, pg_temp.n('bill1')), '%only through their database functions%', 'a bill''s GST isn''t edited');
select pg_temp.refused($q$delete from public.stock_counts$q$, '%only through their database functions%', 'nor a count deleted');
select pg_temp.is('the books still balance and the seal holds', (select (sum(debit_kobo) = sum(credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.outlet_id = pg_temp.id('o')) || ' ' || coalesce(public.verify_chain(pg_temp.id('o'))::text, 'intact'), 'true intact');

rollback;
