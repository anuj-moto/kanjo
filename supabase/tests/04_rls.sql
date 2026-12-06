-- Who sees what. Each block runs as a signed-in app user, exactly as the app would.
\set QUIET on
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('receiver sees only the 3 bills they posted', 3, $q$select count(*) from public.journal_entries where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.sees('receiver sees only those bills'' 6 lines', 6, $q$select count(*) from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.sees('receiver sees no supplier balances', 0, $q$select count(*) from public.supplier_balances$q$);
select pg_temp.sees('receiver sees no trial balance', 0, $q$select count(*) from public.trial_balance$q$);
select pg_temp.sees('receiver can read supplier names for matching', 4, $q$select count(*) from public.suppliers where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
do $$ begin
  begin
    insert into public.journal_entries (outlet_id, business_date, entry_type, memo, idempotency_key, rule_version, hash)
      values ('11111111-1111-1111-1111-111111111111', current_date, 'purchase', 'x', 'rls:direct', 't', 'x');
    raise exception 'direct insert was accepted';
  exception when insufficient_privilege then raise notice 'PASS  receiver cannot write to the journal directly';
  end;
  begin
    perform public.post_entry('11111111-1111-1111-1111-111111111111', current_date, 'cost', 'x', 'rls:fn', '[]'::jsonb, 't');
    raise exception 'post_entry was callable';
  exception when insufficient_privilege then raise notice 'PASS  receiver cannot call the posting function (server only)';
  end;
end $$;
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('GM sees purchases, the sales day and the cash count (6 entries)', 6, $q$select count(*) from public.journal_entries where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.sees('GM sees no costs, payments, settlement or opening balances', 0, $q$select count(*) from public.journal_entries where outlet_id = '11111111-1111-1111-1111-111111111111' and entry_type in ('cost','payment','settlement','opening')$q$);
select pg_temp.sees('GM sees no supplier balances (would be a misleading partial total)', 0, $q$select count(*) from public.supplier_balances$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.sees('the owner sees all 10 entries at Bandra', 10, $q$select count(*) from public.journal_entries where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.sees('the owner sees what is owed to each supplier: ₹1,82,610 in total', 18261000, $q$select sum(owed_kobo)::int from public.supplier_balances where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000002';
select pg_temp.sees('accountant sees all 10 entries at Bandra', 10, $q$select count(*) from public.journal_entries where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
select pg_temp.sees('accountant sees nothing from an outlet they are not on', 0, $q$select count(*) from public.journal_entries where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('trial balance balances for the accountant', 0, $q$select (sum(debit_kobo) - sum(credit_kobo))::int from public.trial_balance where outlet_id = '11111111-1111-1111-1111-111111111111'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000005';
select pg_temp.sees('a former receiver sees nothing the day after leaving', 0, $q$select count(*) from public.journal_entries$q$);
select pg_temp.sees('a former receiver cannot even read supplier names', 0, $q$select count(*) from public.suppliers$q$);
commit;

begin; set local role anon;
do $$ begin
  begin perform count(*) from public.suppliers; raise exception 'anonymous read was accepted';
  exception when insufficient_privilege then raise notice 'PASS  someone not signed in can read nothing';
  end;
end $$;
commit;
