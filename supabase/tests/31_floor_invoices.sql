-- GST invoice numbers (part 2 of the floor). Each paid bill takes the next number in its outlet's series for the
-- financial year (April to March) its business day falls in: <invoice code>/<yy-yy>/<6 digits>, at most 16 characters.
-- Many bills at two outlets of one business, interleaved, number without gaps or repeats, each outlet on its own; a
-- second business's outlet with the same code has its own series; an empty table and a refused or rolled-back payment
-- take no number; a table opened before 06:00 on 1 April still belongs to 31 March's day and its year, one opened after
-- starts the new year's series at 1; a reopened bill keeps its number when it is paid again, and when every dish on it is
-- discounted to nothing it closes as a paid bill of nothing with that number, not as an empty table.
--
-- True concurrency can't be shown inside one SQL session. What guarantees it is the series row's lock: take_payment
-- takes the number with one insert … on conflict do update on invoice_series (outlet, year), which locks that row until
-- the payment commits, so two payments at one outlet take turns, and a payment that fails gives its number back with
-- everything else it did. The scenario tests pay in parallel over HTTP. Everything here is rolled back.
\set QUIET on
begin;
-- Start clean: the older test files (02-17) leave their helpers in the session, and an overload left behind (such as
-- 09's pg_temp.pay) can make a call here ambiguous. This file defines every helper it uses; the drop rolls back with it.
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
set kanjo.test_clock = '2027-03-31 12:00+05:30';
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;
create temp table answers (k text primary key, r jsonb);

-- ---------------------------------------------------------------- three floor outlets in business A, one in business B
-- Business A (the seed's; its owner …01 owns every outlet the platform adds): Fort Town (code FT), Kala Ghoda (KG) and
-- Mumbai Central, whose owner sets the three-letter code MUM. Business B: an outlet also called Fort Town (also FT).
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (invoices)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
insert into ids values ('ft', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Fort Town', 'tables')),
  ('kg', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Kala Ghoda', 'tables')),
  ('mum', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Mumbai Central', 'tables'));
select public.save_floor_settings(pg_temp.id('mum'), pg_temp.id('a_owner'), true, null, null, 'MUM');
create temp table made as
select public.create_business(pg_temp.id('admin'), 'Second Business', '{"state": "Karnataka"}', 'Fort Town', 'Neha Iyer', '+919833300102', '640218') as j;
insert into ids select 'b_ft', (j->>'outlet_id')::uuid from made union all select 'b_owner', (j->>'owner_id')::uuid from made;
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('b_ft'), 'sales_source', 'tables');

-- Each outlet: who serves there, a water (no preparation: ready at once), a tea from the kitchen and five tables.
create temp table place (k text primary key, outlet uuid, by_ uuid, water uuid, tea uuid);
insert into place select k, pg_temp.id(k), pg_temp.id(case when k = 'b_ft' then 'b_owner' else 'a_owner' end), null, null from unnest(array['ft', 'kg', 'mum', 'b_ft']) k;
create function pg_temp.setup(p_k text) returns void language plpgsql as $$
declare p place%rowtype; cat uuid;
begin
  select * into p from place where k = p_k;
  cat := (public.save_category(p.outlet, p.by_, null, 'Drinks', 1, true)->>'id')::uuid;
  update place set water = (public.save_dish(p.outlet, p.by_, null,
    jsonb_build_object('category_id', cat, 'name', 'Mineral Water', 'price_kobo', 6000, 'prep_minutes', 0))->>'id')::uuid,
    tea = (public.save_dish(p.outlet, p.by_, null, jsonb_build_object('category_id', cat, 'name', 'Masala Chai', 'price_kobo', 4000, 'prep_minutes', 5,
      'station_id', (select id from public.stations where outlet_id = p.outlet and kind = 'kitchen')))->>'id')::uuid where k = p_k;
  perform public.save_table(p.outlet, p.by_, null, n::text, 4, n, true) from generate_series(1, 5) n;
end $$;
select pg_temp.setup(k) from place;
select pg_temp.is('the invoice codes: initials in business A, a three-letter code set by the owner, the same initials in business B',
  (select string_agg(f.invoice_code, ',' order by array_position(array['ft', 'kg', 'mum', 'b_ft'], p.k)) from place p join public.floor_settings f on f.outlet_id = p.outlet),
  'FT,KG,MUM,FT');

-- A water at a table, served: the visit (its business day fixed now).
create function pg_temp.open_bill(p_k text, p_label text) returns uuid language plpgsql as $$
declare p place%rowtype; r jsonb;
begin
  select * into p from place where k = p_k;
  r := public.place_staff_order((select id from public.dining_tables where outlet_id = p.outlet and label = p_label), p.by_,
                                jsonb_build_array(jsonb_build_object('dish_id', p.water, 'qty', 1)), 1, null, null);
  perform public.serve_lines(array(select id from public.table_order_lines where order_id = (r->>'order_id')::bigint), p.by_);
  return (r->>'visit_id')::uuid;
end $$;
-- Paid in cash, the bill as shown: the invoice number it gets.
create function pg_temp.pay(p_visit uuid) returns text language sql as $$
  select public.take_payment(p_visit, (select by_ from place where outlet = (select outlet_id from public.visits where id = p_visit)),
                             (select rev from public.visits where id = p_visit),
                             jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_kobo', (select total_kobo from public.bill_totals(p_visit)))),
                             gen_random_uuid())->>'invoice_no' $$;
create function pg_temp.bill(p_k text, p_label text) returns text language sql as $$ select pg_temp.pay(pg_temp.open_bill(p_k, p_label)) $$;
-- An outlet's numbers for a year, in order: seq list, whether they run 1..n without gaps or repeats, and the series' next.
create function pg_temp.series(p_k text, p_fy text) returns text language sql stable as $$
  select concat_ws(' ', count(*), (count(distinct invoice_seq) = count(*) and min(invoice_seq) = 1 and max(invoice_seq) = count(*)),
                   (select next_seq from public.invoice_series where outlet_id = pg_temp.id(p_k) and fy = p_fy))
  from public.visits where outlet_id = pg_temp.id(p_k) and invoice_fy = p_fy $$;

-- ---------------------------------------------------------------- many bills on 31 March, at two outlets, interleaved
-- Round by round: Fort Town, Kala Ghoda and business B's Fort Town each pay a bill while they have bills left (12, 9, 4).
create temp table numbers (n serial primary key, k text, invoice_no text);
do $$
declare x record;
begin
  for x in select i, k, ((i - 1) % 5 + 1)::text as label
           from generate_series(1, 12) i cross join unnest(array['ft', 'kg', 'b_ft']) with ordinality u(k, pos)
           where i <= case k when 'ft' then 12 when 'kg' then 9 else 4 end order by i, pos loop
    insert into numbers (k, invoice_no) values (x.k, pg_temp.bill(x.k, x.label));
  end loop;
end $$;
select pg_temp.is('Fort Town''s twelve bills are FT/26-27/000001 to 000012, in the order they were paid',
  (select string_agg(invoice_no, ',' order by n) from numbers where k = 'ft'),
  (select string_agg('FT/26-27/' || lpad(i::text, 6, '0'), ',' order by i) from generate_series(1, 12) i));
select pg_temp.is('Kala Ghoda''s nine, paid in between, are its own KG/26-27/000001 to 000009',
  (select string_agg(invoice_no, ',' order by n) from numbers where k = 'kg'),
  (select string_agg('KG/26-27/' || lpad(i::text, 6, '0'), ',' order by i) from generate_series(1, 9) i));
select pg_temp.is('business B''s Fort Town has a series of its own, from 1, though its code is the same',
  (select string_agg(invoice_no, ',' order by n) from numbers where k = 'b_ft'), 'FT/26-27/000001,FT/26-27/000002,FT/26-27/000003,FT/26-27/000004');
select pg_temp.is('no gaps and no repeats: each outlet''s numbers run 1 to n, and its series is at n + 1',
  pg_temp.series('ft', '2026-27') || ' | ' || pg_temp.series('kg', '2026-27') || ' | ' || pg_temp.series('b_ft', '2026-27'), '12 t 13 | 9 t 10 | 4 t 5');
select pg_temp.is('every bill''s number is stored with its year and place in the series, and is unique per outlet and year',
  (select count(*) || ' ' || bool_and(invoice_no = f.invoice_code || '/' || substr(v.invoice_fy, 3) || '/' || lpad(v.invoice_seq::text, 6, '0'))
          || ' ' || (count(distinct (v.outlet_id, v.invoice_fy, v.invoice_seq)) = count(*))
     from public.visits v join public.floor_settings f on f.outlet_id = v.outlet_id where v.invoice_no is not null), '25 true true');
insert into numbers (k, invoice_no) values ('mum', pg_temp.bill('mum', '1'));
select pg_temp.is('the format: code/yy-yy/six digits; a three-letter code makes the longest, 16 characters, the GST limit',
  (select invoice_no || ' ' || char_length(invoice_no) from numbers where k = 'mum') || ' '
  || (select bool_and(invoice_no ~ '^[A-Z0-9]{1,3}/[0-9]{2}-[0-9]{2}/[0-9]{6}$' and char_length(invoice_no) <= 16) from public.visits where invoice_no is not null),
  'MUM/26-27/000001 16 true');

-- ---------------------------------------------------------------- what takes no number
-- An empty table (its only dish, a tea the kitchen hadn't started, cancelled) closes without a number; a payment refused
-- takes none; a payment rolled back gives its number back.
insert into ids values ('empty', (public.place_staff_order((select id from public.dining_tables where outlet_id = pg_temp.id('ft') and label = '1'),
  pg_temp.id('a_owner'), jsonb_build_array(jsonb_build_object('dish_id', (select tea from place where k = 'ft'), 'qty', 1)), 1, null, null)->>'visit_id')::uuid);
select public.cancel_line((select id from public.table_order_lines where visit_id = pg_temp.id('empty')), pg_temp.id('a_owner'), 'Guest left');
select public.take_payment(pg_temp.id('empty'), pg_temp.id('a_owner'), (select rev from public.visits where id = pg_temp.id('empty')), '[]', null);
select pg_temp.is('an empty table closes with no number, and the series doesn''t move',
  (select status || ' ' || coalesce(invoice_no, 'none') from public.visits where id = pg_temp.id('empty')) || ' ' || pg_temp.series('ft', '2026-27'), 'empty none 12 t 13');
insert into ids values ('refused', pg_temp.open_bill('ft', '2'));
select pg_temp.refused($q$select public.take_payment(pg_temp.id('refused'), pg_temp.id('a_owner'), (select rev from public.visits where id = pg_temp.id('refused')),
  '[{"method": "cash", "amount_kobo": 1}]', null)$q$, 'the payment adds up to ₹0.01 but the bill is ₹63', 'a payment that doesn''t add up is refused');
savepoint before_payment;
select pg_temp.is('a payment takes the next number…', pg_temp.pay(pg_temp.id('refused')), 'FT/26-27/000013');
rollback to savepoint before_payment;
select pg_temp.is('…and rolled back, gives it back: the series is where it was and the bill is still open',
  pg_temp.series('ft', '2026-27') || ' ' || (select status from public.visits where id = pg_temp.id('refused')), '12 t 13 open');
select pg_temp.is('so the next bill paid takes that number, with no gap', pg_temp.pay(pg_temp.id('refused')), 'FT/26-27/000013');

-- ---------------------------------------------------------------- the April rollover
-- A table opened at 22:00 on 31 March is paid at 00:30 on 1 April; one opened at 05:30 on 1 April (still 31 March's
-- business day) is paid after 06:00; one opened at 06:30 on 1 April belongs to the new day and the new year.
create temp table paid (k text primary key, invoice_no text);
create function pg_temp.paid(p_key text) returns text language sql stable as $$
  select p.invoice_no || ' ' || v.business_date || ' ' || v.invoice_fy || ' ' || v.invoice_seq from paid p join public.visits v on v.id = pg_temp.id(p_key) where p.k = p_key $$;
set kanjo.test_clock = '2027-03-31 22:00+05:30';
insert into ids values ('late', pg_temp.open_bill('ft', '1'));
set kanjo.test_clock = '2027-04-01 00:30+05:30';
insert into paid values ('late', pg_temp.pay(pg_temp.id('late')));
select pg_temp.is('the table opened on 31 March and paid after midnight is 31 March''s: the next 2026-27 number',
  pg_temp.paid('late'), 'FT/26-27/000014 2027-03-31 2026-27 14');
set kanjo.test_clock = '2027-04-01 05:30+05:30';
insert into ids values ('early', pg_temp.open_bill('ft', '2'));
set kanjo.test_clock = '2027-04-01 06:30+05:30';
insert into ids values ('april', pg_temp.open_bill('ft', '3'));
insert into paid values ('april', pg_temp.pay(pg_temp.id('april')));
select pg_temp.is('the first table of 1 April''s business day starts the 2027-28 series at 1', pg_temp.paid('april'), 'FT/27-28/000001 2027-04-01 2027-28 1');
insert into paid values ('early', pg_temp.pay(pg_temp.id('early')));
select pg_temp.is('the table opened at 05:30, paid after 06:00, is still 31 March''s: it takes the next 2026-27 number',
  pg_temp.paid('early'), 'FT/26-27/000015 2027-03-31 2026-27 15');
insert into paid values ('ft4', pg_temp.bill('ft', '4'));
insert into paid values ('kg1', pg_temp.bill('kg', '1'));
select pg_temp.is('the new year''s series goes on from 1, and Kala Ghoda starts its own',
  (select string_agg(invoice_no, ' ' order by k) from paid where k in ('ft4', 'kg1')), 'FT/27-28/000002 KG/27-28/000001');
select pg_temp.is('each outlet has one series row per year, both without gaps',
  (select string_agg(fy || ':' || next_seq, ',' order by fy) from public.invoice_series where outlet_id = pg_temp.id('ft')) || ' | '
  || pg_temp.series('ft', '2026-27') || ' | ' || pg_temp.series('ft', '2027-28'), '2026-27:16,2027-28:3 | 15 t 16 | 2 t 3');

-- ---------------------------------------------------------------- a reopened bill keeps its number
insert into ids values ('third', (select id from public.visits where outlet_id = pg_temp.id('ft') and invoice_no = 'FT/26-27/000003'));
select public.reopen_bill(pg_temp.id('third'), pg_temp.id('a_owner'), 'Paid by card, not cash');
select pg_temp.is('reopened, the bill is open with its number still on it', (select status || ' ' || invoice_no from public.visits where id = pg_temp.id('third')),
  'open FT/26-27/000003');
insert into paid values ('third', pg_temp.pay(pg_temp.id('third')));
select pg_temp.is('paid again on 1 April, it carries the same number in 31 March''s year; no number is taken from either series',
  (select status from public.visits where id = pg_temp.id('third')) || ' ' || pg_temp.paid('third') || ' | '
  || pg_temp.series('ft', '2026-27') || ' | ' || pg_temp.series('ft', '2027-28'), 'paid FT/26-27/000003 2027-03-31 2026-27 3 | 15 t 16 | 2 t 3');
insert into paid values ('ft5', pg_temp.bill('ft', '5'));
select pg_temp.is('and the next bill follows on in its own year', (select invoice_no from paid where k = 'ft5'), 'FT/27-28/000003');

-- Reopened again, and every dish taken off by the owner's discount (a served dish can't be voided): nothing is left to
-- pay, but the bill already has its number, so it closes as a paid bill of nothing (a total of nothing, no payment) and
-- keeps the number among the day's bills, not as an empty table.
select public.reopen_bill(pg_temp.id('third'), pg_temp.id('a_owner'), 'The guest never had the water');
select public.request_discount(pg_temp.id('third'), pg_temp.id('a_owner'), l.id, l.price_kobo, 'Never served really')
from public.table_order_lines l where l.visit_id = pg_temp.id('third') and l.status = 'served';
insert into answers values ('zero', public.take_payment(pg_temp.id('third'), pg_temp.id('a_owner'), (select rev from public.visits where id = pg_temp.id('third')), '[]', gen_random_uuid()));
select pg_temp.is('every dish discounted to nothing, the numbered bill closes as paid, with its number and a total of nothing',
  (select concat_ws(' ', r->>'status', r->>'invoice_no', r->>'total_kobo') from answers where k = 'zero'), 'paid FT/26-27/000003 0');
select pg_temp.is('the visit: paid, the same number, its water and the discount that took it off, nothing else, and no payment standing; the series has no gap and didn''t move',
  (select concat_ws(' ', status, invoice_no, invoice_seq, dishes_kobo, discounts_kobo, service_kobo, cgst_kobo, sgst_kobo, total_kobo, tips_kobo,
                    (select count(*) from public.bill_payments where visit_id = v.id and reversed_at is null))
     from public.visits v where id = pg_temp.id('third')) || ' | ' || pg_temp.series('ft', '2026-27'),
  'paid FT/26-27/000003 3 6000 6000 0 0 0 0 0 0 | 15 t 16');
select public.reopen_bill(pg_temp.id('third'), pg_temp.id('a_owner'), 'Reopened once more');
select pg_temp.is('and, being a paid bill, it can still be reopened', (select status || ' ' || invoice_no from public.visits where id = pg_temp.id('third')),
  'open FT/26-27/000003');

reset kanjo.test_clock;
rollback;
