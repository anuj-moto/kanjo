-- Cash after the count goes to the next day's count. Once a day is closed, a cash movement meant for it posts to the
-- next day not yet closed, linked back; credit bills and the close's own entries stay on their day; the till figure
-- used for warnings is tomorrow's. Everything here is rolled back.
\set QUIET on
begin;
create or replace function pg_temp.is(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% -> expected %, got %', p_label, p_want, p_got; end if;
  raise notice 'PASS  %', p_label;
end $$;

-- A fresh outlet in a fresh business, so nothing else in the seed is in the way. Its day is "today" by the database clock.
create temp table cr_t (outlet uuid, d date, sup uuid, business uuid);
insert into cr_t select gen_random_uuid(), public.business_date_for(public.kanjo_now()), gen_random_uuid(), gen_random_uuid();
insert into public.businesses (id, name) select business, 'Cash rule business' from cr_t;
insert into public.outlets (id, name, business_id) select outlet, 'Cash rule outlet', business from cr_t;
insert into public.suppliers (id, outlet_id, name) select sup, outlet, 'Cash rule supplier' from cr_t;
select public.post_entry(outlet, d, 'opening', 'Opening', 'cr-open:' || outlet,
  '[{"account":"1000","debit":5000000},{"account":"3900","credit":5000000}]', 'posting-1.0') from cr_t;

-- Before the close, a cash cost stays on its day.
select public.post_entry(outlet, d, 'cost', 'Gas before the close', 'cr-a:' || outlet,
  '[{"account":"6100","debit":100000},{"account":"1000","credit":100000}]', 'posting-1.0') from cr_t;
select pg_temp.is('before the close, cash posts to its own day',
  (select (business_date = cr_t.d and linked_business_date is null)::text from public.journal_entries, cr_t where idempotency_key = 'cr-a:' || cr_t.outlet), 'true');

-- The GM counts and closes the day.
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, closed_at) select outlet, d, public.kanjo_now() from cr_t;
select set_config('kanjo.writer', '', true);
create temp table cr_counted as select public.cash_balance(outlet, d) as bal from cr_t;

-- After it: a cash cost, a cash bill and a cash payment go to tomorrow, linked back to today.
select public.post_entry(outlet, d, 'cost', 'Ice after the close', 'cr-b:' || outlet,
  '[{"account":"6100","debit":20000},{"account":"1000","credit":20000}]', 'posting-1.0') from cr_t;
select public.post_entry(outlet, d, 'purchase', 'Cash bill after the close', 'cr-c:' || outlet,
  '[{"account":"5000","debit":30000},{"account":"1000","credit":30000}]', 'posting-1.0') from cr_t;
select pg_temp.is('after the close, a cash cost goes to the next day, linked back',
  (select business_date::text || ' ' || linked_business_date::text from public.journal_entries where idempotency_key = 'cr-b:' || (select outlet from cr_t)),
  (select (d + 1)::text || ' ' || d::text from cr_t));
select pg_temp.is('after the close, a cash bill goes to the next day too',
  (select (business_date = cr_t.d + 1)::text from public.journal_entries, cr_t where idempotency_key = 'cr-c:' || cr_t.outlet), 'true');
select pg_temp.is('the closed day''s cash is what was counted',
  (select (public.cash_balance(outlet, d) = (select bal from cr_counted))::text from cr_t), 'true');

-- A credit bill after the close is not cash: it stays on its day (late paper, until the lock).
select public.post_entry(outlet, d, 'purchase', 'Credit bill after the close', 'cr-d:' || outlet,
  ('[{"account":"5000","debit":40000},{"account":"2000","credit":40000,"supplier":"' || sup || '"}]')::jsonb, 'posting-1.0') from cr_t;
select pg_temp.is('a credit bill after the close stays on its own day',
  (select (business_date = cr_t.d and linked_business_date is null)::text from public.journal_entries, cr_t where idempotency_key = 'cr-d:' || cr_t.outlet), 'true');

-- The till figure for warnings is tomorrow's: the counted cash less what went out after the count.
select pg_temp.is('the till now is the counted cash less what left after the count',
  (select (public.till_now(outlet) = (select bal from cr_counted) - 50000)::text from cr_t), 'true');

-- If tomorrow is closed too, cash walks on to the day after.
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, closed_at) select outlet, d + 1, public.kanjo_now() from cr_t;
select set_config('kanjo.writer', '', true);
select pg_temp.is('cash meant for a closed day walks to the first day not yet closed',
  (select (public.cash_day(outlet, d) = d + 2)::text from cr_t), 'true');

-- The same request twice is still one entry, on the day it first went to.
select pg_temp.is('a repeated cash entry returns the first one',
  (select (public.post_entry(outlet, d, 'cost', 'Ice after the close', 'cr-b:' || outlet,
     '[{"account":"6100","debit":20000},{"account":"1000","credit":20000}]', 'posting-1.0')
   = (select id from public.journal_entries where idempotency_key = 'cr-b:' || outlet))::text from cr_t), 'true');

select pg_temp.is('the seal still checks out', (select coalesce(public.verify_chain(outlet)::text, 'intact') from cr_t), 'intact');
rollback;
