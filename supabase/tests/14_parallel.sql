-- The parallel run: the old sheet's day totals beside the books, live; a difference breaks the run of clean days even
-- when explained; only the accountant signs off, and only with enough clean days in a row.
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
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'accountant', '{}', date '2025-10-01') on conflict do nothing;

set kanjo.test_clock = '2027-01-20 10:00+05:30';

-- The books for 1 Dec at the test outlet, as the sheet would count them.
create or replace function pg_temp.books(p_day date) returns jsonb language sql as $$
  select jsonb_build_object('day', p_day, 'credit_kobo', credit_kobo, 'cash_kobo', cash_kobo) from public.system_purchases('22222222-2222-2222-2222-222222222222', p_day)
$$;

select pg_temp.refused($q$select public.save_parallel_sheet('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', '2026-12-01', 'x', repeat('a', 64), 1, '[]')$q$,
  '%only the accountant or the owner%', 'the GM doesn''t paste the sheet');
select pg_temp.refused($q$select public.save_parallel_sheet('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-01', 'x', repeat('a', 64), 1,
  '[{"day":"2026-11-30","credit_kobo":0,"cash_kobo":0}]')$q$, '%in the month you picked%', 'every row is in the month picked');

select public.save_parallel_sheet('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-01', 'sheet one', repeat('a', 64), 3,
  jsonb_build_array(pg_temp.books('2026-12-01'), pg_temp.books('2026-12-02'),
    jsonb_build_object('day', '2026-12-10', 'credit_kobo', (pg_temp.books('2026-12-10')->>'credit_kobo')::bigint + 100, 'cash_kobo', 0)));
-- The comparison shows only to the accountant and the owner, so it is read as the accountant.
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000002';
select pg_temp.is('days that match are clean; a ₹1 difference is not',
  (select string_agg(day || ':' || clean, ',' order by day) from public.parallel_compare where outlet_id = '22222222-2222-2222-2222-222222222222'),
  '2026-12-01:true,2026-12-02:true,2026-12-10:false');
select pg_temp.refused($q$select public.save_parallel_sheet('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-01', 'sheet one', repeat('a', 64), 3, '[{"day":"2026-12-01","credit_kobo":0,"cash_kobo":0}]')$q$,
  '%already pasted%', 'the same sheet isn''t pasted twice');
select public.explain_parallel_day('22222222-2222-2222-2222-222222222222', '2026-12-10', 'aaaaaaaa-0000-0000-0000-000000000002', 'Sheet rounded the Gas Co bill');
select pg_temp.is('an explained day is recorded but still not clean',
  (select clean || ',' || (explanation is not null) from public.parallel_compare where outlet_id = '22222222-2222-2222-2222-222222222222' and day = '2026-12-10'), 'false,true');
select pg_temp.refused($q$select public.sign_parallel_run('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 1)$q$,
  '%the accountant signs off%', 'the owner doesn''t sign off the parallel run');
select pg_temp.refused($q$select public.sign_parallel_run('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', 1)$q$,
  '%only 0 clean days in a row%', 'the latest day differing means no run to sign');

-- A corrected sheet replaces the day's figures, and the run counts again.
select public.save_parallel_sheet('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', '2026-12-01', 'sheet two', repeat('b', 64), 1,
  jsonb_build_array(pg_temp.books('2026-12-10')));
select pg_temp.is('the corrected day is clean', (select clean::text from public.parallel_compare where outlet_id = '22222222-2222-2222-2222-222222222222' and day = '2026-12-10'), 'true');
select pg_temp.is('the accountant signs off three clean days in a row',
  public.sign_parallel_run('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', 3)::text, '3');

create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;
reset request.jwt.claim.sub;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('the GM doesn''t see the parallel run', 0, $q$select (select count(*) from public.parallel_days) + (select count(*) from public.parallel_compare)$q$);
commit;
reset kanjo.test_clock;
