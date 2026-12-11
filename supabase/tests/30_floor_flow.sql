-- The floor's flow (part 2 of the floor): a table's night through its functions. The guest page's state; guest orders
-- and their rate limits; the join rule (a phone sees only its own orders until one of them is accepted, then the whole
-- table's); the waiter accepting, declining and taking orders; tickets started and readied; dishes served, cancelled
-- before the start and voided after it but before serving (a served dish is only discounted), with the GM's bell rung for
-- a waiter's void; discounts within and over the limit, which counts the whole bill (the GM's or the owner's bell rung;
-- the GM may refuse one over it and whoever asked may withdraw it); a station switched off only with its tickets done;
-- the payment's refusals (a waiting order, a
-- waiting void or discount, a dish not served, the wrong amount, a stale bill), a split in cash, card and UPI with cash
-- change and a card tip, a bill of nothing and an empty table; reopening and paying again. Each function refuses the
-- wrong person, another business's people, an outlet that doesn't run tables, a suspended business, the wrong state and
-- bad input; repeats are safe (the same key answers the same, without a second row); each answers the channels to ping.
-- An outlet with open tables, or a day with sales not closed, can't change its sales source. Everything here is rolled
-- back.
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
set kanjo.test_clock = '2026-12-20 13:00+05:30';
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid, words text);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;
-- Each person named is refused by the statement (p_sql has %L where the person's id goes), in the same words.
create function pg_temp.refused_by(p_sql text, p_who text[], p_like text, p_label text) returns void language plpgsql as $$
declare w text;
begin
  foreach w in array p_who loop
    perform pg_temp.refused(format(p_sql, pg_temp.id(w)), p_like, p_label || ': ' || (select words from ids where k = w));
  end loop;
end $$;
create temp table answers (k text primary key, r jsonb);
create function pg_temp.r(p_key text) returns jsonb language sql stable as $$ select r from answers where k = p_key $$;
create function pg_temp.oid(p_key text) returns bigint language sql stable as $$ select (r->>'order_id')::bigint from answers where k = p_key $$;

-- ---------------------------------------------------------------- the people, outlets, menu and tables
-- Business A is the seed's (owner …01, accountant …02, GM …03). The platform gives it a floor outlet, Fort Town, where the
-- owner, the GM and the accountant work with a waiter, a cook and a receiver; and a second, Fine Tunes, that only the
-- owner has. Business B, made the way the platform makes one, runs tables at its outlet, with a waiter.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001', null),
  ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001', 'business A''s owner'), ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002', 'its accountant'),
  ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003', 'its GM'),
  ('admin', gen_random_uuid(), 'a platform admin'), ('stranger', gen_random_uuid(), 'someone with no place anywhere');
insert into public.people (id, display_name) select id, 'Platform admin (flow)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
insert into public.people (id, display_name) select id, 'Stranger' from ids where k = 'stranger';
insert into ids values ('a_floor', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Fort Town', 'tables'), null);
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('a_floor'), pg_temp.id('a_owner'), 'gm', '{}');
select public.set_access(pg_temp.id('a_acct'), pg_temp.id('a_floor'), pg_temp.id('a_owner'), 'accountant', '{}');
insert into ids values
  ('a_waiter', public.add_person(pg_temp.id('a_floor'), pg_temp.id('a_owner'), 'Rohit Sawant', 'staff', '{service}', null, null), 'its waiter'),
  ('a_cook', public.add_person(pg_temp.id('a_floor'), pg_temp.id('a_owner'), 'Meena Pawar', 'staff', '{kitchen}', null, null), 'its cook'),
  ('a_plain', public.add_person(pg_temp.id('a_floor'), pg_temp.id('a_owner'), 'Asha Kamble', 'staff', '{receiving}', null, null), 'a receiver at the floor outlet');
insert into ids values ('a_floor2', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Fine Tunes', 'tables'), null);
create temp table made as
select public.create_business(pg_temp.id('admin'), 'Second Business', '{"state": "Karnataka"}', 'Fort Town', 'Neha Iyer', '+919833300101', '640217') as j;
insert into ids select 'b', (j->>'business_id')::uuid, null from made union all select 'b_outlet', (j->>'outlet_id')::uuid, null from made
  union all select 'b_owner', (j->>'owner_id')::uuid, 'business B''s owner' from made;
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('b_outlet'), 'sales_source', 'tables');
insert into ids values ('b_waiter', public.add_person(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), 'Arjun Menon', 'staff', '{service}', null, null), 'business B''s waiter');

create function pg_temp.station(p_outlet text, p_kind text) returns uuid language sql stable as $$
  select id from public.stations where outlet_id = pg_temp.id(p_outlet) and kind = p_kind $$;
create function pg_temp.save_dish(p_outlet text, p_cat text, p_name text, p_price bigint, p_prep int, p_kind text) returns uuid language sql as $$
  select (public.save_dish(pg_temp.id(p_outlet), pg_temp.id('a_owner'), null,
    jsonb_build_object('category_id', pg_temp.id(p_cat), 'name', p_name, 'price_kobo', p_price, 'prep_minutes', p_prep,
                       'station_id', case when p_kind is not null then pg_temp.station(p_outlet, p_kind) end))->>'id')::uuid $$;
insert into ids values ('a_cat', (public.save_category(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, 'Starters', 1, true)->>'id')::uuid, null);
insert into ids values ('a_hidden', (public.save_category(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, 'Hidden', 2, false)->>'id')::uuid, null);
insert into ids values
  ('paneer', pg_temp.save_dish('a_floor', 'a_cat', 'Paneer Tikka', 32000, 15, 'kitchen'), null),
  ('chicken', pg_temp.save_dish('a_floor', 'a_cat', 'Chicken 65', 36000, 12, 'kitchen'), null),
  ('soda', pg_temp.save_dish('a_floor', 'a_cat', 'Lime Soda', 9000, 5, 'bar'), null),
  ('water', pg_temp.save_dish('a_floor', 'a_cat', 'Mineral Water', 6000, 0, null), null),
  ('fish', pg_temp.save_dish('a_floor', 'a_cat', 'Fish Fry', 40000, 10, 'kitchen'), null),
  ('old', pg_temp.save_dish('a_floor', 'a_cat', 'Old Special', 25000, 10, 'kitchen'), null),
  ('secret', pg_temp.save_dish('a_floor', 'a_hidden', 'Secret Dish', 25000, 10, 'kitchen'), null);
select public.set_dish_available(pg_temp.id('fish'), pg_temp.id('a_cook'), false);
select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('old'), '{"active": false}');
select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null, n::text, 4, n, true) from generate_series(1, 8) n;
insert into ids values ('a2_cat', (public.save_category(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), null, 'Snacks', 1, true)->>'id')::uuid, null);
insert into ids values ('vadapav', pg_temp.save_dish('a_floor2', 'a2_cat', 'Vada Pav', 6000, 0, null), null),
  ('pavbhaji', pg_temp.save_dish('a_floor2', 'a2_cat', 'Pav Bhaji', 14000, 10, 'kitchen'), null);
select public.save_table(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), null, '1', 2, 1, true);
insert into ids values ('b_cat', (public.save_category(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), null, 'Starters', 1, true)->>'id')::uuid, null);
insert into ids values ('b_dish', (public.save_dish(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('b_cat'), 'name', 'Masala Dosa', 'price_kobo', 15000, 'prep_minutes', 10,
                     'station_id', pg_temp.station('b_outlet', 'kitchen')))->>'id')::uuid, null);
insert into ids values ('b_table', (public.save_table(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), null, '1', 2, 1, true)->>'id')::uuid, null);
-- The guests' phones, and the keys the app would send.
insert into ids select 'phone' || n, gen_random_uuid(), null from generate_series(1, 14) n;
insert into ids select 'k' || n, gen_random_uuid(), null from generate_series(1, 20) n;
-- Phones behind one shared connection (a dining room's Wi-Fi), and the nil uuid the guest page sends before the browser
-- has its device cookie: no phone yet.
insert into ids select 'net' || n, gen_random_uuid(), null from generate_series(1, 11) n;
insert into ids values ('nil', '00000000-0000-0000-0000-000000000000', 'the page before it has a device cookie');

-- Reading the floor back.
create function pg_temp.table_id(p_outlet text, p_label text) returns uuid language sql stable as $$
  select id from public.dining_tables where outlet_id = pg_temp.id(p_outlet) and label = p_label $$;
create function pg_temp.tok(p_outlet text, p_label text) returns text language sql stable as $$
  select token from public.dining_tables where outlet_id = pg_temp.id(p_outlet) and label = p_label $$;
create function pg_temp.item(p_dish text, p_qty int, p_note text default null) returns jsonb language sql stable as $$
  select jsonb_build_object('dish_id', pg_temp.id(p_dish), 'qty', p_qty, 'note', p_note) $$;
create function pg_temp.floor_ch(p_outlet text) returns text language sql stable as $$
  select 'floor:' || live_key from public.floor_settings where outlet_id = pg_temp.id(p_outlet) $$;
create function pg_temp.visit_ch(p_visit uuid) returns text language sql stable as $$
  select 'visit:' || live_key from public.visits where id = p_visit $$;
create function pg_temp.dev_ch(p_phone text, p_outlet text, p_label text) returns text language sql stable as $$
  select 'device:' || live_key from public.visit_devices where device_id = pg_temp.id(p_phone) and table_id = pg_temp.table_id(p_outlet, p_label) $$;
create function pg_temp.floor_rev(p_outlet text) returns bigint language sql stable as $$
  select rev from public.floor_settings where outlet_id = pg_temp.id(p_outlet) $$;
create function pg_temp.visit_rev(p_visit uuid) returns bigint language sql stable as $$ select rev from public.visits where id = p_visit $$;
-- An order's lines: name/price/minutes/station/note/status, one per unit.
create function pg_temp.lines_of(p_order bigint) returns text language sql stable as $$
  select string_agg(concat_ws('/', l.name, l.price_kobo, l.prep_minutes, coalesce(s.kind, '-'), coalesce(l.note, '-'), l.status), ',' order by l.id)
  from public.table_order_lines l left join public.stations s on s.id = l.station_id where l.order_id = p_order $$;
-- An order's lines: name:status:ticket station and status.
create function pg_temp.flow(p_order bigint) returns text language sql stable as $$
  select string_agg(l.name || ':' || l.status || ':' || coalesce(s.kind || '/' || t.status, '-'), ',' order by l.id)
  from public.table_order_lines l left join public.station_tickets t on t.id = l.ticket_id left join public.stations s on s.id = t.station_id
  where l.order_id = p_order $$;
create function pg_temp.line(p_order bigint, p_n int) returns bigint language sql stable as $$
  select id from public.table_order_lines where order_id = p_order order by id offset p_n - 1 limit 1 $$;
create function pg_temp.ticket(p_order bigint, p_kind text) returns bigint language sql stable as $$
  select t.id from public.station_tickets t join public.stations s on s.id = t.station_id where t.order_id = p_order and s.kind = p_kind $$;
create function pg_temp.view(p_phone text, p_outlet text, p_label text) returns jsonb language sql as $$
  select public.guest_view(pg_temp.tok(p_outlet, p_label), pg_temp.id(p_phone)) $$;
-- The orders a phone's guest page lists: id:status:mine, in order.
create function pg_temp.seen(p_phone text, p_outlet text, p_label text) returns text language sql as $$
  select coalesce(string_agg((o->>'id') || ':' || (o->>'status') || ':' || (o->>'mine'), ',' order by n), 'none')
  from jsonb_array_elements(pg_temp.view(p_phone, p_outlet, p_label)->'orders') with ordinality x(o, n) $$;
create function pg_temp.total(p_visit uuid) returns bigint language sql stable as $$ select total_kobo from public.bill_totals(p_visit) $$;

-- ---------------------------------------------------------------- the guest page, before anything is ordered
select pg_temp.is('an unknown token has no guest page',
  coalesce(public.guest_view('AAAAAAAAAAAAAAAAAAAAAA', pg_temp.id('phone1'))::text, 'null') || ' '
  || coalesce(public.guest_view('AAAAAAAAAAAAAAAAAAAAAA', pg_temp.id('nil'))::text, 'null'), 'null null');
-- The first view, before the browser has its device cookie (the nil uuid), or a request with no phone at all.
insert into answers values ('view_nil', public.guest_view(pg_temp.tok('a_floor', '1'), pg_temp.id('nil')));
select pg_temp.is('with no phone yet, the guest page has every key: the restaurant and the table, joined to nothing, no orders, no total',
  (select concat_ws(' | ', (select string_agg(k, ',' order by k) from jsonb_object_keys(r) k), r->'outlet'->>'name', r->'table'->>'label',
                    r->>'guest_ordering', r->>'joined', r->>'bill_asked', coalesce(r->>'total_kobo', 'null'), r->>'orders') from answers where k = 'view_nil'),
  'bill_asked,channels,guest_ordering,joined,menu_rev,orders,outlet,rev,table,total_kobo | Fort Town | 1 | true | false | false | null | []');
select pg_temp.is('its only channel is the menu''s; it writes no row for the nil phone; a request with no phone at all answers the same',
  (select concat_ws(' ', r->'channels' = jsonb_build_array('menu:' || f.menu_key), r->>'rev' = f.rev || '.' || f.menu_rev,
                    (select count(*) from public.visit_devices where device_id = pg_temp.id('nil')),
                    public.guest_view(pg_temp.tok('a_floor', '1'), null) = r)
     from answers, public.floor_settings f where k = 'view_nil' and f.outlet_id = pg_temp.id('a_floor')), 't t 0 t');
insert into answers values ('view0', pg_temp.view('phone1', 'a_floor', '1'));
select pg_temp.is('the guest page has exactly the keys the contract pins',
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.r('view0')) k),
  'bill_asked,channels,guest_ordering,joined,menu_rev,orders,outlet,rev,table,total_kobo');
select pg_temp.is('it names the restaurant and the table and says guests may order; nothing is ordered yet and the phone has joined nothing',
  (select concat_ws(' | ', r->'outlet'->>'name', r->'outlet'->>'id' = pg_temp.id('a_floor')::text, coalesce(r->'outlet'->>'brand_colour', 'none'),
                    coalesce(r->'outlet'->>'logo_path', 'none'), r->'table'->>'label', r->>'guest_ordering', r->>'joined', r->>'bill_asked',
                    coalesce(r->>'total_kobo', 'null'), r->>'orders') from answers where k = 'view0'),
  'Fort Town | t | none | none | 1 | true | false | false | null | []');
select pg_temp.is('its rev is the floor''s rev and the menu''s; reading writes nothing, so a phone with no row yet has only the guest menu''s channel',
  (select concat_ws(' ', r->>'rev' = f.rev || '.' || f.menu_rev, r->>'menu_rev' = f.menu_rev::text,
                    r->'channels' = jsonb_build_array('menu:' || f.menu_key),
                    (select count(*) from public.visit_devices where device_id = pg_temp.id('phone1')))
     from answers, public.floor_settings f where k = 'view0' and f.outlet_id = pg_temp.id('a_floor')), 't t t 0');
select pg_temp.is('reading it again still makes no row for the phone and moves no rev',
  (select (pg_temp.view('phone1', 'a_floor', '1')->'channels' = r->'channels')::text || ' ' || (select count(*) from public.visit_devices where device_id = pg_temp.id('phone1'))
          || ' ' || (pg_temp.floor_rev('a_floor') || '.' || (select menu_rev from public.floor_settings where outlet_id = pg_temp.id('a_floor')) = r->>'rev')::text
     from answers where k = 'view0'), 'true 0 true');

-- ---------------------------------------------------------------- a guest's order
insert into answers values ('rev0', to_jsonb(pg_temp.floor_rev('a_floor')));
insert into answers values ('o1', public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), '203.0.113.7',
  jsonb_build_array(pg_temp.item('paneer', 2, ' less  spicy '), pg_temp.item('water', 1)), 'Window seat', pg_temp.id('k1')));
select pg_temp.is('a guest''s order answers its id and pings the staff screens and the phone''s own channel',
  (select (r->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.dev_ch('phone1', 'a_floor', '1')))::text || ' ' || (r ? 'order_id')::text
     from answers where k = 'o1'), 'true true');
select pg_temp.is('it waits for a waiter, on no visit, from this phone and connection, with its note',
  (select concat_ws(' ', status, source, coalesce(visit_id::text, 'no-visit'), device_id = pg_temp.id('phone1'), host(ip), note)
     from public.table_orders where id = pg_temp.oid('o1')), 'waiting guest no-visit t 203.0.113.7 Window seat');
select pg_temp.is('each unit is a waiting line of its own, the name, price, preparation time and station copied from the menu',
  pg_temp.lines_of(pg_temp.oid('o1')),
  'Paneer Tikka/32000/15/kitchen/less spicy/waiting,Paneer Tikka/32000/15/kitchen/less spicy/waiting,Mineral Water/6000/0/-/-/waiting');
select pg_temp.is('the first order made the phone''s row at the table, and from then on its guest page carries the phone''s own channel too',
  (select concat_ws(' ', (select count(*) from public.visit_devices where device_id = pg_temp.id('phone1')),
                    pg_temp.view('phone1', 'a_floor', '1')->'channels' = jsonb_build_array(pg_temp.dev_ch('phone1', 'a_floor', '1'), 'menu:' || f.menu_key))
     from public.floor_settings f where f.outlet_id = pg_temp.id('a_floor')), '1 t');
select pg_temp.is('the floor''s rev went up once; the phone''s row keeps its connection',
  (pg_temp.floor_rev('a_floor') - (pg_temp.r('rev0')::text)::bigint) || ' '
  || (select host(last_ip) from public.visit_devices where device_id = pg_temp.id('phone1') and table_id = pg_temp.table_id('a_floor', '1')), '1 203.0.113.7');
insert into answers values ('o1again', public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), '203.0.113.7',
  jsonb_build_array(pg_temp.item('paneer', 2, 'less spicy'), pg_temp.item('water', 1)), 'Window seat', pg_temp.id('k1')));
select pg_temp.is('sent again under the same key, it answers the same order and pings, with no second row and no rev moved',
  concat_ws(' ', pg_temp.r('o1again') = pg_temp.r('o1'), (select count(*) from public.table_orders where idem_key = pg_temp.id('k1')),
            (select count(*) from public.table_order_lines where order_id = pg_temp.oid('o1')), pg_temp.floor_rev('a_floor') - (pg_temp.r('rev0')::text)::bigint),
  't 1 3 1');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), '203.0.113.7',
  jsonb_build_array(pg_temp.item('paneer', 3, 'less spicy'), pg_temp.item('water', 1)), 'Window seat', pg_temp.id('k1'))$q$,
  'this order was already sent with different dishes', 'the same key with different dishes is refused');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone2'), '203.0.113.7',
  jsonb_build_array(pg_temp.item('paneer', 2, 'less spicy'), pg_temp.item('water', 1)), 'Window seat', pg_temp.id('k1'))$q$,
  'this order was already sent with different dishes', 'and so is the same key from another phone');
select pg_temp.is('another phone at the same table sees none of it', pg_temp.seen('phone2', 'a_floor', '1'), 'none');
select pg_temp.is('the phone that ordered sees its own order waiting',
  pg_temp.seen('phone1', 'a_floor', '1') || ' ' || (select jsonb_array_length(pg_temp.view('phone1', 'a_floor', '1')->'orders'->0->'lines')), pg_temp.oid('o1') || ':waiting:true 3');
select pg_temp.is('a line on the guest page carries what the page shows',
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.view('phone1', 'a_floor', '1')->'orders'->0->'lines'->0) k)
  || ' | ' || (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.view('phone1', 'a_floor', '1')->'orders'->0) k),
  'due_at,id,name,note,prep_minutes,price_kobo,ready_at,served_at,started_at,status | decline_reason,id,lines,mine,placed_at,status');

-- What an order may hold.
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, '[]', null, null)$q$,
  'add at least one dish to the order', 'an order needs a dish');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, '{"dish_id": "x"}', null, null)$q$,
  'add at least one dish to the order', 'the dishes come as a list');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null,
  (select jsonb_agg(pg_temp.item('soda', 1)) from generate_series(1, 31)), null, null)$q$, 'an order can have at most 30 items', 'at most 30 items');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 0)), null, null)$q$,
  'order 1 to 20 of each dish', 'at least one of a dish');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 21)), null, null)$q$,
  'order 1 to 20 of each dish', 'at most 20 of a dish');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null,
  jsonb_build_array(jsonb_build_object('dish_id', pg_temp.id('soda'), 'qty', 1.5)), null, null)$q$, 'order 1 to 20 of each dish', 'a whole number of a dish');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null,
  jsonb_build_array(pg_temp.item('soda', 20), pg_temp.item('paneer', 20), pg_temp.item('chicken', 1)), null, null)$q$,
  'an order can have at most 40 dishes in all', 'at most 40 dishes in all');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, '[{"dish_id": "not-a-dish", "qty": 1}]', null, null)$q$,
  'pick the dishes from the menu', 'a dish is named by its id');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('b_dish', 1)), null, null)$q$,
  'one of the dishes isn''t on the menu any more', 'another business''s dish isn''t on this menu (and isn''t named)');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('vadapav', 1)), null, null)$q$,
  'one of the dishes isn''t on the menu any more', 'nor is another outlet''s');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('old', 1)), null, null)$q$,
  'one of the dishes isn''t on the menu any more', 'a dish taken off the menu');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('secret', 1)), null, null)$q$,
  'one of the dishes isn''t on the menu any more', 'a dish in a category taken off the menu');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null,
  jsonb_build_array(pg_temp.item('soda', 1), pg_temp.item('fish', 1)), null, null)$q$, 'Fish Fry is sold out', 'a sold-out dish');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 1, repeat('x', 121))), null, null)$q$,
  'keep each dish''s note to 120 characters', 'a dish''s note is 120 characters at most');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 1)), repeat('x', 201), null)$q$,
  'keep the note to 200 characters', 'the order''s note is 200 characters at most');
select pg_temp.refused($q$select public.place_guest_order('AAAAAAAAAAAAAAAAAAAAAA', pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'this table''s code no longer works', 'an unknown table code');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), null, null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'open this table''s page again', 'a request without its phone');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('nil'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'open this table''s page again', 'nor from the page before it has a device cookie (the nil uuid)');
select pg_temp.is('nothing refused left a row', (select count(*)::text from public.table_orders where device_id = pg_temp.id('phone9')), '0');

-- Guest ordering switched off; a table switched off; a new QR code.
select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), false, '#1f6f4a', 'logos/fort.png', null);
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'ordering from the table is switched off here: please ask your waiter', 'with guest ordering off, a guest can''t order');
select pg_temp.is('the guest page says so, with the restaurant''s colour and logo',
  (select concat_ws(' ', r->>'guest_ordering', r->'outlet'->>'brand_colour', r->'outlet'->>'logo_path') from (select pg_temp.view('phone9', 'a_floor', '8') r) x),
  'false #1f6f4a logos/fort.png');
select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), true, '#1f6f4a', 'logos/fort.png', null);
select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), pg_temp.table_id('a_floor', '8'), '8', 4, 8, false);
select pg_temp.is('a table switched off has no guest page', coalesce(pg_temp.view('phone9', 'a_floor', '8')::text, 'null'), 'null');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '8'), pg_temp.id('phone9'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'this table''s code no longer works', 'and takes no order');
select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), pg_temp.table_id('a_floor', '8'), '8', 4, 8, true);
insert into ids values ('old_token_7', null, pg_temp.tok('a_floor', '7'));
select public.replace_table_token(pg_temp.table_id('a_floor', '7'), pg_temp.id('a_gm'));
select pg_temp.is('after a new QR code, the old one opens nothing and the new one works',
  coalesce(public.guest_view((select words from ids where k = 'old_token_7'), pg_temp.id('phone9'))::text, 'null') || ' '
  || (pg_temp.view('phone9', 'a_floor', '7') is not null)::text, 'null true');

-- ---------------------------------------------------------------- the rate limits
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), '203.0.113.7', jsonb_build_array(pg_temp.item('soda', 1)), null, pg_temp.id('k2'))$q$,
  'your last order is still waiting for the waiter', 'one waiting order per phone');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '5'), pg_temp.id('phone1'), '203.0.113.7', jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'your last order is still waiting for the waiter', 'at any table of the same outlet');
-- The device cookie is shared by every restaurant on the domain: a waiting order elsewhere, or one left waiting long ago,
-- doesn't count.
insert into answers values ('o_elsewhere', public.place_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('phone1'), '203.0.113.7',
  jsonb_build_array(pg_temp.item('vadapav', 1)), null, null));
select pg_temp.is('the same phone, its order waiting at Fort Town, orders at Fine Tunes',
  (select status from public.table_orders where id = pg_temp.oid('o_elsewhere')), 'waiting');
select public.cancel_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('phone1'), pg_temp.oid('o_elsewhere'));
savepoint thirteen_hours_on;
set kanjo.test_clock = '2026-12-21 02:00+05:30';
insert into answers values ('o_later', public.place_guest_order(pg_temp.tok('a_floor', '5'), pg_temp.id('phone1'), null,
  jsonb_build_array(pg_temp.item('soda', 1)), null, null));
select pg_temp.is('and 13 hours on, with that first order still waiting, it orders at Fort Town again',
  (select status from public.table_orders where id = pg_temp.oid('o_later')) || ' ' || (select status from public.table_orders where id = pg_temp.oid('o1')),
  'waiting waiting');
rollback to savepoint thirteen_hours_on;
set kanjo.test_clock = '2026-12-20 13:00+05:30';
select public.place_guest_order(pg_temp.tok('a_floor', '2'), pg_temp.id('phone' || n), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null) from generate_series(3, 5) n;
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '2'), pg_temp.id('phone6'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'orders from this table are already waiting for the waiter: please wait a moment', 'three orders not yet on a visit wait at a table at most');
-- Order and take back, again and again.
create function pg_temp.churn(p_label text, p_phone text, p_ip inet, p_times int) returns void language plpgsql as $$
declare r jsonb;
begin
  for i in 1 .. p_times loop
    r := public.place_guest_order(pg_temp.tok('a_floor', p_label), pg_temp.id(p_phone), p_ip, jsonb_build_array(pg_temp.item('soda', 1)), null, null);
    perform public.cancel_guest_order(pg_temp.tok('a_floor', p_label), pg_temp.id(p_phone), (r->>'order_id')::bigint);
  end loop;
end $$;
select pg_temp.churn('3', 'phone7', null, 6);
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '3'), pg_temp.id('phone7'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'that''s a lot of orders from this phone in an hour: please ask your waiter', 'six orders per phone in an hour, cancelled ones included');
select pg_temp.churn('4', 'net' || n, '198.51.100.9', 6) from generate_series(1, 10) n;
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '4'), pg_temp.id('phone14'), '198.51.100.9', jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'too many orders from this connection: please ask your waiter', 'sixty orders per connection at an outlet in an hour, whichever phones');
insert into answers values ('o_net', public.place_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('net11'), '198.51.100.9',
  jsonb_build_array(pg_temp.item('vadapav', 1)), null, null));
select pg_temp.is('the same connection still orders at another outlet (a carrier''s shared address is many people)',
  (select status || ' ' || host(ip) from public.table_orders where id = pg_temp.oid('o_net')), 'waiting 198.51.100.9');
select public.cancel_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('net11'), pg_temp.oid('o_net'));
set kanjo.test_clock = '2026-12-20 14:05+05:30';
select pg_temp.churn('3', 'phone7', null, 1);
select pg_temp.churn('4', 'phone14', '198.51.100.9', 1);
select pg_temp.is('an hour later, the phone and the connection order again',
  (select count(*)::text from public.table_orders where device_id in (pg_temp.id('phone7'), pg_temp.id('phone14')) and created_at > '2026-12-20 14:00+05:30'), '2');

-- ---------------------------------------------------------------- the waiter accepts
select pg_temp.refused_by($q$select public.accept_guest_order(pg_temp.oid('o1'), %L, 2)$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter accepts orders', 'accept_guest_order refuses');
select pg_temp.refused($q$select public.accept_guest_order(-1, pg_temp.id('a_waiter'), 2)$q$, 'only the owner, the GM or a waiter accepts orders',
  'an unknown order is refused in the same words');
select pg_temp.refused($q$select public.accept_guest_order(pg_temp.oid('o1'), pg_temp.id('a_waiter'), null)$q$, 'say how many guests are at the table (1 to 99)',
  'a table with no visit needs its number of guests');
select pg_temp.refused($q$select public.accept_guest_order(pg_temp.oid('o1'), pg_temp.id('a_waiter'), 100)$q$, 'say how many guests are at the table (1 to 99)',
  'up to 99 guests');
insert into answers values ('acc1', public.accept_guest_order(pg_temp.oid('o1'), pg_temp.id('a_waiter'), 2));
insert into ids values ('v1', (pg_temp.r('acc1')->>'visit_id')::uuid, null);
select pg_temp.is('accepting opens the table''s visit: open, 2 guests, today''s business day, opened by the waiter',
  (select concat_ws(' ', status, covers, business_date, opened_by = pg_temp.id('a_waiter'), table_id = pg_temp.table_id('a_floor', '1'), rev)
     from public.visits where id = pg_temp.id('v1')), 'open 2 2026-12-20 t t 1');
select pg_temp.is('it pings the staff screens, the visit''s phones and the phone that sent the order',
  (pg_temp.r('acc1')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v1')), pg_temp.dev_ch('phone1', 'a_floor', '1')))::text, 'true');
select pg_temp.is('the order is accepted by the waiter onto the visit; the dishes that take preparation are new on one kitchen ticket, the water is ready at once',
  (select concat_ws(' ', status, decided_by = pg_temp.id('a_waiter'), visit_id = pg_temp.id('v1')) from public.table_orders where id = pg_temp.oid('o1'))
  || ' | ' || pg_temp.flow(pg_temp.oid('o1'))
  || ' | ' || (select bool_and(visit_id = pg_temp.id('v1'))::text || ' ' || count(*) filter (where status = 'ready' and ready_at is not null)
               from public.table_order_lines where order_id = pg_temp.oid('o1')),
  'accepted t t | Paneer Tikka:new:kitchen/new,Paneer Tikka:new:kitchen/new,Mineral Water:ready:- | true 1');
select pg_temp.is('the phone that sent it has joined the visit',
  (select (visit_id = pg_temp.id('v1'))::text from public.visit_devices where device_id = pg_temp.id('phone1') and table_id = pg_temp.table_id('a_floor', '1')), 'true');
insert into answers values ('acc1again', public.accept_guest_order(pg_temp.oid('o1'), pg_temp.id('a_gm'), null));
select pg_temp.is('accepting it again answers the same visit and pings, and changes nothing',
  concat_ws(' ', pg_temp.r('acc1again') = pg_temp.r('acc1'), pg_temp.visit_rev(pg_temp.id('v1')),
            (select count(*) from public.visits where table_id = pg_temp.table_id('a_floor', '1')),
            (select count(*) from public.station_tickets where order_id = pg_temp.oid('o1'))), 't 1 1 1');
insert into answers values ('view1', pg_temp.view('phone1', 'a_floor', '1'));
select pg_temp.is('the joined phone''s page: joined, the visit''s channel too, the running total, and its order accepted',
  (select concat_ws(' ', r->>'joined', r->'channels' = jsonb_build_array(pg_temp.dev_ch('phone1', 'a_floor', '1'), 'menu:' || f.menu_key, pg_temp.visit_ch(pg_temp.id('v1'))),
                    r->>'total_kobo' = pg_temp.total(pg_temp.id('v1'))::text, r->>'total_kobo',
                    (select string_agg(l->>'status', ',' order by n) from jsonb_array_elements(r->'orders'->0->'lines') with ordinality x(l, n)))
     from answers, public.floor_settings f where k = 'view1' and f.outlet_id = pg_temp.id('a_floor')),
  'true t t 73500 new,new,ready');

-- The join rule: a second phone at the table sees only its own orders until one is accepted; then the whole table's.
insert into answers values ('o2', public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone2'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, pg_temp.id('k3')));
select pg_temp.is('the second phone''s order waits on no visit, though the table has one; that phone hasn''t joined',
  (select coalesce(visit_id::text, 'no-visit') from public.table_orders where id = pg_temp.oid('o2')) || ' '
  || (pg_temp.view('phone2', 'a_floor', '1')->>'joined'), 'no-visit false');
select pg_temp.is('it sees only its own order, and the first phone doesn''t see it',
  pg_temp.seen('phone2', 'a_floor', '1') || ' | ' || pg_temp.seen('phone1', 'a_floor', '1'),
  pg_temp.oid('o2') || ':waiting:true | ' || pg_temp.oid('o1') || ':accepted:true');
insert into answers values ('acc2', public.accept_guest_order(pg_temp.oid('o2'), pg_temp.id('a_waiter'), null));
select pg_temp.is('accepted (no number of guests needed now), it joins the same visit, and so does its phone',
  concat_ws(' ', pg_temp.r('acc2')->>'visit_id' = pg_temp.id('v1')::text,
            pg_temp.r('acc2')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v1')), pg_temp.dev_ch('phone2', 'a_floor', '1')),
            pg_temp.view('phone2', 'a_floor', '1')->>'joined'), 't t true');
select pg_temp.is('now both phones see the whole table''s accepted orders, each marked as its own or not',
  pg_temp.seen('phone2', 'a_floor', '1') || ' | ' || pg_temp.seen('phone1', 'a_floor', '1'),
  pg_temp.oid('o1') || ':accepted:false,' || pg_temp.oid('o2') || ':accepted:true | ' || pg_temp.oid('o1') || ':accepted:true,' || pg_temp.oid('o2') || ':accepted:false');
insert into answers values ('o3', public.place_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), null, jsonb_build_array(pg_temp.item('chicken', 1)), null, pg_temp.id('k4')));
select pg_temp.is('a joined phone''s next order is on the visit at once, but waits; the other phone doesn''t see it while it waits',
  (select concat_ws(' ', status, visit_id = pg_temp.id('v1')) from public.table_orders where id = pg_temp.oid('o3')) || ' | '
  || pg_temp.seen('phone2', 'a_floor', '1') || ' | ' || pg_temp.seen('phone1', 'a_floor', '1'),
  'waiting t | ' || pg_temp.oid('o1') || ':accepted:false,' || pg_temp.oid('o2') || ':accepted:true | '
  || pg_temp.oid('o1') || ':accepted:true,' || pg_temp.oid('o2') || ':accepted:false,' || pg_temp.oid('o3') || ':waiting:true');

-- ---------------------------------------------------------------- the waiter declines
select pg_temp.refused_by($q$select public.decline_guest_order(pg_temp.oid('o3'), %L, 'Out of stock')$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter declines orders', 'decline_guest_order refuses');
select pg_temp.refused($q$select public.decline_guest_order(pg_temp.oid('o3'), pg_temp.id('a_waiter'), ' no ')$q$, 'give a reason of 3 to 200 characters',
  'a decline needs a reason of 3 characters or more');
select pg_temp.refused($q$select public.decline_guest_order(pg_temp.oid('o1'), pg_temp.id('a_waiter'), 'Out of stock')$q$, 'this order was already accepted',
  'an accepted order can''t be declined');
insert into answers values ('dec3', public.decline_guest_order(pg_temp.oid('o3'), pg_temp.id('a_waiter'), ' The  kitchen is out of chicken '));
select pg_temp.is('declined: the order says why, its dishes are cancelled, and the staff screens and the phone are pinged',
  (select concat_ws(' | ', status, decided_by = pg_temp.id('a_waiter'), decline_reason) from public.table_orders where id = pg_temp.oid('o3')) || ' | '
  || pg_temp.flow(pg_temp.oid('o3')) || ' | '
  || (pg_temp.r('dec3')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.dev_ch('phone1', 'a_floor', '1')))::text,
  'declined | t | The kitchen is out of chicken | Chicken 65:cancelled:- | true');
select pg_temp.is('the phone sees it declined, with the reason',
  (select o->>'status' || ' ' || (o->>'decline_reason') from jsonb_array_elements(pg_temp.view('phone1', 'a_floor', '1')->'orders') o where (o->>'id')::bigint = pg_temp.oid('o3')),
  'declined The kitchen is out of chicken');
insert into answers values ('dec3again', public.decline_guest_order(pg_temp.oid('o3'), pg_temp.id('a_gm'), 'Something else'));
select pg_temp.is('declining it again changes nothing and answers the same pings',
  (pg_temp.r('dec3again') = pg_temp.r('dec3'))::text || ' ' || (select decline_reason from public.table_orders where id = pg_temp.oid('o3')),
  'true The kitchen is out of chicken');
select pg_temp.refused($q$select public.accept_guest_order(pg_temp.oid('o3'), pg_temp.id('a_waiter'), null)$q$, 'this order was declined',
  'a declined order can''t be accepted');

-- ---------------------------------------------------------------- the guest takes an order back
insert into ids values ('o_t2', null, (select id::text from public.table_orders where device_id = pg_temp.id('phone3') and status = 'waiting'));
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor', '2'), null, (select words::bigint from ids where k = 'o_t2'))$q$,
  'open this table''s page again', 'a cancel without its phone is refused');
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor', '2'), pg_temp.id('nil'), (select words::bigint from ids where k = 'o_t2'))$q$,
  'open this table''s page again', 'and so is one from the page before it has a device cookie');
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor', '2'), pg_temp.id('phone4'), (select words::bigint from ids where k = 'o_t2'))$q$,
  'that order isn''t yours to cancel', 'a phone can''t cancel another phone''s order');
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone3'), (select words::bigint from ids where k = 'o_t2'))$q$,
  'that order isn''t yours to cancel', 'nor its own order from another table''s code');
insert into answers values ('can', public.cancel_guest_order(pg_temp.tok('a_floor', '2'), pg_temp.id('phone3'), (select words::bigint from ids where k = 'o_t2')));
select pg_temp.is('the phone cancels its own waiting order; its dishes are cancelled; the staff screens and the phone are pinged',
  (select status from public.table_orders where id = (select words::bigint from ids where k = 'o_t2')) || ' | '
  || (select string_agg(status || ':' || cancel_reason, ',') from public.table_order_lines where order_id = (select words::bigint from ids where k = 'o_t2')) || ' | '
  || (pg_temp.r('can')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.dev_ch('phone3', 'a_floor', '2')))::text,
  'cancelled | cancelled:cancelled by the guest | true');
select pg_temp.is('cancelling it again changes nothing',
  (public.cancel_guest_order(pg_temp.tok('a_floor', '2'), pg_temp.id('phone3'), (select words::bigint from ids where k = 'o_t2')) = pg_temp.r('can'))::text, 'true');
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), pg_temp.oid('o1'))$q$,
  'the waiter has already accepted this order', 'an accepted order can''t be cancelled by the guest');
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1'), pg_temp.oid('o3'))$q$,
  'the waiter couldn''t take this order', 'nor a declined one');

-- ---------------------------------------------------------------- the guest asks for the bill
select pg_temp.refused($q$select public.ask_for_bill(pg_temp.tok('a_floor', '1'), null)$q$,
  'open this table''s page again', 'asking for the bill without its phone is refused');
select pg_temp.refused($q$select public.ask_for_bill(pg_temp.tok('a_floor', '1'), pg_temp.id('nil'))$q$,
  'open this table''s page again', 'and so is asking from the page before it has a device cookie');
select pg_temp.is('at a table with an open visit, the page with no phone yet still shows no orders, no total and only the menu''s channel, and makes no row',
  (select concat_ws(' ', r->>'joined', r->>'orders', coalesce(r->>'total_kobo', 'null'), jsonb_array_length(r->'channels'), r->'channels'->>0 like 'menu:%')
     from (select public.guest_view(pg_temp.tok('a_floor', '1'), pg_temp.id('nil')) r) x)
  || ' ' || (select count(*) from public.visit_devices where device_id = pg_temp.id('nil')), 'false [] null 1 t 0');
select pg_temp.refused($q$select public.ask_for_bill(pg_temp.tok('a_floor', '1'), pg_temp.id('phone6'))$q$,
  'your waiter hasn''t accepted an order from this phone yet', 'a phone that hasn''t joined can''t ask for the bill');
select pg_temp.refused($q$select public.ask_for_bill(pg_temp.tok('a_floor', '3'), pg_temp.id('phone7'))$q$,
  'your waiter hasn''t accepted an order from this phone yet', 'nor at a table with no visit');
insert into answers values ('bill1', public.ask_for_bill(pg_temp.tok('a_floor', '1'), pg_temp.id('phone1')));
insert into ids values ('asked_at', null, (select bill_asked_at::text from public.visits where id = pg_temp.id('v1')));
select pg_temp.is('a joined phone asks for the bill: the visit says so and the staff screens and the visit''s phones are pinged',
  ((select words from ids where k = 'asked_at') is not null)::text || ' '
  || (pg_temp.r('bill1')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v1'))))::text || ' '
  || (pg_temp.view('phone2', 'a_floor', '1')->>'bill_asked'), 'true true true');
set kanjo.test_clock = '2026-12-20 14:06+05:30';
select pg_temp.is('asking again keeps the first time and answers the same pings',
  (public.ask_for_bill(pg_temp.tok('a_floor', '1'), pg_temp.id('phone2')) = pg_temp.r('bill1'))::text || ' '
  || ((select bill_asked_at::text from public.visits where id = pg_temp.id('v1')) = (select words from ids where k = 'asked_at'))::text, 'true true');

-- ---------------------------------------------------------------- the waiter takes an order
select pg_temp.refused_by($q$select public.place_staff_order(pg_temp.table_id('a_floor', '5'), %L, jsonb_build_array(pg_temp.item('chicken', 1)), 4, null, null)$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter takes orders', 'place_staff_order refuses');
select pg_temp.refused($q$select public.place_staff_order(pg_temp.id('b_table'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('b_dish', 1)), 2, null, null)$q$,
  'only the owner, the GM or a waiter takes orders', 'a waiter can''t take an order at another business''s table');
select pg_temp.refused($q$select public.place_staff_order(pg_temp.table_id('a_floor', '5'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('chicken', 1)), null, null, null)$q$,
  'say how many guests are at the table (1 to 99)', 'a table with no visit needs its number of guests');
select pg_temp.refused($q$select public.place_staff_order(pg_temp.table_id('a_floor', '5'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('fish', 1)), 4, null, null)$q$,
  'Fish Fry is sold out', 'nor a sold-out dish');
insert into answers values ('s5', public.place_staff_order(pg_temp.table_id('a_floor', '5'), pg_temp.id('a_waiter'),
  jsonb_build_array(pg_temp.item('chicken', 1), pg_temp.item('soda', 1, 'no ice')), 4, 'Birthday', pg_temp.id('k5')));
insert into ids values ('v5', (pg_temp.r('s5')->>'visit_id')::uuid, null);
select pg_temp.is('the waiter''s order opens the visit and goes straight to the kitchen and the bar, one ticket each',
  (select concat_ws(' ', o.status, o.source, o.placed_by = pg_temp.id('a_waiter'), o.decided_by = pg_temp.id('a_waiter'), o.note, v.covers, v.opened_by = pg_temp.id('a_waiter'))
     from public.table_orders o join public.visits v on v.id = o.visit_id where o.id = pg_temp.oid('s5')) || ' | ' || pg_temp.flow(pg_temp.oid('s5')),
  'accepted staff t t Birthday 4 t | Chicken 65:new:kitchen/new,Lime Soda:new:bar/new');
select pg_temp.is('it answers the order and the visit and pings the staff screens and the visit''s phones',
  (pg_temp.r('s5')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v5'))))::text || ' ' || (pg_temp.r('s5') ? 'order_id')::text, 'true true');
select pg_temp.is('sent again under the same key, it answers the same, with no second row',
  (public.place_staff_order(pg_temp.table_id('a_floor', '5'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('chicken', 1), pg_temp.item('soda', 1, 'no ice')),
                            4, 'Birthday', pg_temp.id('k5')) = pg_temp.r('s5'))::text || ' '
  || (select count(*) from public.table_orders where table_id = pg_temp.table_id('a_floor', '5')), 'true 1');
select pg_temp.refused($q$select public.place_staff_order(pg_temp.table_id('a_floor', '5'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('chicken', 2)), 4, 'Birthday', pg_temp.id('k5'))$q$,
  'this order was already sent with different dishes', 'the same key with different dishes is refused');
insert into answers values ('s1', public.place_staff_order(pg_temp.table_id('a_floor', '1'), pg_temp.id('a_gm'), jsonb_build_array(pg_temp.item('chicken', 1)), null, null, null));
select pg_temp.is('at a table with an open visit, the waiter''s order joins it (no number of guests needed)',
  (pg_temp.r('s1')->>'visit_id' = pg_temp.id('v1')::text)::text || ' ' || (select count(*) from public.visits where table_id = pg_temp.table_id('a_floor', '1')), 'true 1');

-- ---------------------------------------------------------------- the stations
insert into ids values ('tk1', null, pg_temp.ticket(pg_temp.oid('o1'), 'kitchen')::text);
create function pg_temp.tk(p_key text) returns bigint language sql stable as $$ select words::bigint from ids where k = p_key $$;
select pg_temp.refused_by($q$select public.start_ticket(pg_temp.tk('tk1'), %L)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_acct'], 'only the owner, the GM or the kitchen starts tickets', 'start_ticket refuses');
select pg_temp.refused($q$select public.ready_ticket(pg_temp.tk('tk1'), pg_temp.id('a_cook'))$q$, 'start this ticket first', 'a ticket is started before it is ready');
insert into answers values ('revs1', jsonb_build_array(pg_temp.floor_rev('a_floor'), pg_temp.visit_rev(pg_temp.id('v1'))));
insert into answers values ('start1', public.start_ticket(pg_temp.tk('tk1'), pg_temp.id('a_cook')));
select pg_temp.is('the cook starts the ticket: it is preparing, due when its longest dish is done (15 minutes), and so are its dishes',
  (select concat_ws(' ', status, started_by = pg_temp.id('a_cook'), started_at = '2026-12-20 14:06+05:30', due_at = '2026-12-20 14:21+05:30')
     from public.station_tickets where id = pg_temp.tk('tk1')) || ' | ' || pg_temp.flow(pg_temp.oid('o1')) || ' | '
  || (select count(*) from public.table_order_lines where ticket_id = pg_temp.tk('tk1') and started_at = '2026-12-20 14:06+05:30'),
  'preparing t t t | Paneer Tikka:preparing:kitchen/preparing,Paneer Tikka:preparing:kitchen/preparing,Mineral Water:ready:- | 2');
select pg_temp.is('the staff screens and the visit''s phones are pinged, and both revs went up by one',
  concat_ws(' ', pg_temp.r('start1')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v1'))),
            pg_temp.floor_rev('a_floor') - (pg_temp.r('revs1')->>0)::bigint, pg_temp.visit_rev(pg_temp.id('v1')) - (pg_temp.r('revs1')->>1)::bigint),
  't 1 1');
select pg_temp.is('the guest page shows the countdown: when it started and when it is due',
  (select string_agg(concat_ws(' ', l->>'status', (l->>'started_at')::timestamptz = '2026-12-20 14:06+05:30', (l->>'due_at')::timestamptz = '2026-12-20 14:21+05:30', l->>'prep_minutes'), ',' order by n)
     from jsonb_array_elements(pg_temp.view('phone1', 'a_floor', '1')->'orders'->0->'lines') with ordinality x(l, n)),
  'preparing t t 15,preparing t t 15,ready 0');
set kanjo.test_clock = '2026-12-20 14:10+05:30';
select pg_temp.is('starting it again changes nothing',
  (public.start_ticket(pg_temp.tk('tk1'), pg_temp.id('a_gm')) = pg_temp.r('start1'))::text || ' '
  || (select (started_at = '2026-12-20 14:06+05:30' and started_by = pg_temp.id('a_cook'))::text from public.station_tickets where id = pg_temp.tk('tk1')), 'true true');
select pg_temp.refused_by($q$select public.ready_ticket(pg_temp.tk('tk1'), %L)$q$,
  array['stranger', 'b_owner', 'a_waiter', 'a_acct'], 'only the owner, the GM or the kitchen marks tickets ready', 'ready_ticket refuses');
set kanjo.test_clock = '2026-12-20 14:20+05:30';
insert into answers values ('ready1', public.ready_ticket(pg_temp.tk('tk1'), pg_temp.id('a_cook')));
select pg_temp.is('the cook marks it ready: the ticket and its dishes are ready, and the screens and phones are pinged',
  (select concat_ws(' ', status, ready_by = pg_temp.id('a_cook'), ready_at = '2026-12-20 14:20+05:30') from public.station_tickets where id = pg_temp.tk('tk1')) || ' | '
  || pg_temp.flow(pg_temp.oid('o1')) || ' | ' || (pg_temp.r('ready1')->'pings' = pg_temp.r('start1')->'pings')::text,
  'ready t t | Paneer Tikka:ready:kitchen/ready,Paneer Tikka:ready:kitchen/ready,Mineral Water:ready:- | true');
select pg_temp.is('marking it ready again, or starting it now, changes nothing',
  (public.ready_ticket(pg_temp.tk('tk1'), pg_temp.id('a_cook')) = pg_temp.r('ready1'))::text || ' ' || (public.start_ticket(pg_temp.tk('tk1'), pg_temp.id('a_cook')) = pg_temp.r('ready1'))::text
  || ' ' || (select status from public.station_tickets where id = pg_temp.tk('tk1')), 'true true ready');

-- ---------------------------------------------------------------- voids
-- Table 1's ticket is ready and nothing is served yet: a dish the kitchen has started (or finished) that the guests
-- haven't had is voided, with the owner's or the GM's approval. A dish not started is cancelled instead, and a served one
-- can only be discounted.
select pg_temp.refused($q$select public.request_void(pg_temp.line(pg_temp.oid('s5'), 1), pg_temp.id('a_waiter'), 'Guest found a hair')$q$,
  'the kitchen hasn''t started this dish: cancel it instead', 'a dish not started yet is cancelled, not voided');
select pg_temp.refused_by($q$select public.request_void(pg_temp.line(pg_temp.oid('o1'), 1), %L, 'Guest found a hair')$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter asks for a void', 'request_void refuses');
select pg_temp.refused($q$select public.request_void(pg_temp.line(pg_temp.oid('o1'), 1), pg_temp.id('a_waiter'), 'x')$q$, 'give a reason of 3 to 200 characters',
  'a void needs a reason');
insert into answers values ('void1', public.request_void(pg_temp.line(pg_temp.oid('o1'), 1), pg_temp.id('a_waiter'), 'Guest found a hair'));
select pg_temp.is('the waiter asks for a void on a dish that is ready: it waits for the owner or the GM, the dish stays, only the staff screens are pinged',
  concat_ws(' ', pg_temp.r('void1')->>'status', (select status from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o1'), 1)),
            pg_temp.r('void1')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'))), 'requested ready t');
select pg_temp.is('the GM''s bell rings for it, with the table, the dish, its price and the reason, and opens the bill; the owner''s doesn''t',
  (select string_agg(concat_ws(' | ', n.title, n.body, n.link = '/floor/visit/' || pg_temp.id('v1')), ',') from public.notifications n
    where n.outlet_id = pg_temp.id('a_floor') and n.kind = 'floor' and n.person_id = pg_temp.id('a_gm')) || ' | '
  || (select count(*) from public.notifications where outlet_id = pg_temp.id('a_floor') and kind = 'floor' and person_id = pg_temp.id('a_owner')),
  'Void to approve at Table 1 | Rohit Sawant: Paneer Tikka, ₹320. Guest found a hair | t | 0');
select pg_temp.is('asking again for the same dish answers the same request, and rings no bell again',
  (public.request_void(pg_temp.line(pg_temp.oid('o1'), 1), pg_temp.id('a_waiter'), 'Another reason')->>'void_id' = pg_temp.r('void1')->>'void_id')::text || ' '
  || (select count(*) from public.line_voids where line_id = pg_temp.line(pg_temp.oid('o1'), 1)) || ' '
  || (select count(*) from public.notifications where outlet_id = pg_temp.id('a_floor') and kind = 'floor'), 'true 1 1');
select pg_temp.refused_by($q$select public.decide_void((pg_temp.r('void1')->>'void_id')::bigint, %L, true, null)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook', 'a_acct'], 'only the owner or the GM decides voids', 'decide_void refuses');
select pg_temp.refused($q$select public.decide_void((pg_temp.r('void1')->>'void_id')::bigint, pg_temp.id('a_gm'), null, null)$q$, 'say whether the void is approved',
  'a decision says yes or no');
insert into answers values ('dv1', public.decide_void((pg_temp.r('void1')->>'void_id')::bigint, pg_temp.id('a_gm'), true, 'Sorry about that'));
select pg_temp.is('the GM approves: the dish is voided off the bill, and the screens and phones are pinged',
  (select concat_ws(' ', status, decided_by = pg_temp.id('a_gm'), note) from public.line_voids where id = (pg_temp.r('void1')->>'void_id')::bigint) || ' | '
  || (select status from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o1'), 1)) || ' | '
  || (pg_temp.r('dv1')->'pings' = pg_temp.r('start1')->'pings')::text, 'approved t Sorry about that | voided | true');
select pg_temp.is('approving it again changes nothing; asking for a void on the voided dish answers the approved one',
  (public.decide_void((pg_temp.r('void1')->>'void_id')::bigint, pg_temp.id('a_owner'), true, null) = pg_temp.r('dv1'))::text || ' '
  || (public.request_void(pg_temp.line(pg_temp.oid('o1'), 1), pg_temp.id('a_waiter'), 'Guest found a hair')->>'status'), 'true approved');
select pg_temp.refused($q$select public.decide_void((pg_temp.r('void1')->>'void_id')::bigint, pg_temp.id('a_gm'), false, null)$q$,
  'this void was already approved', 'an approved void can''t be refused after');
insert into answers values ('void_gm', public.request_void(pg_temp.line(pg_temp.oid('o1'), 3), pg_temp.id('a_gm'), 'Bottle was open'));
select pg_temp.is('the GM''s own void is approved at once, pings the visit''s phones too, and rings nobody''s bell',
  concat_ws(' ', pg_temp.r('void_gm')->>'status', (select status from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o1'), 3)),
            pg_temp.r('void_gm')->'pings' = pg_temp.r('start1')->'pings',
            (select count(*) from public.notifications where outlet_id = pg_temp.id('a_floor') and kind = 'floor')), 'approved voided t 1');
insert into answers values ('void2', public.request_void(pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.id('a_waiter'), 'Too salty'));
insert into answers values ('dv2', public.decide_void((pg_temp.r('void2')->>'void_id')::bigint, pg_temp.id('a_gm'), false, 'It was fine'));
select pg_temp.is('a refused void leaves the dish on the bill; refusing again changes nothing',
  (select status || ' ' || note from public.line_voids where id = (pg_temp.r('void2')->>'void_id')::bigint) || ' | '
  || (select status from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o1'), 2)) || ' | '
  || (pg_temp.r('dv2')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor')))::text || ' '
  || (public.decide_void((pg_temp.r('void2')->>'void_id')::bigint, pg_temp.id('a_gm'), false, null) = pg_temp.r('dv2'))::text,
  'refused It was fine | ready | true true');
select pg_temp.refused($q$select public.decide_void((pg_temp.r('void2')->>'void_id')::bigint, pg_temp.id('a_gm'), true, null)$q$,
  'this void was already refused', 'a refused void can''t be approved after');
-- At an outlet with no GM (an owner-run restaurant), a waiter's void rings the owner's bell instead, so the request
-- holding up the bill reaches someone who can decide it. Rolled back: the GM is back for what follows.
savepoint no_gm;
select public.switch_off(pg_temp.id('a_floor'), pg_temp.id('a_gm'), pg_temp.id('a_owner'), 'Left for another job');
insert into answers values ('void_nogm', public.request_void(pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.id('a_waiter'), 'Too cold'));
select pg_temp.is('with no GM at the outlet, a void waiting rings the owner''s bell, and nobody else''s (the GM''s two are from before)',
  (pg_temp.r('void_nogm')->>'status') || ' | '
  || (select string_agg(n.title || ' | ' || n.body, ',') from public.notifications n
       where n.outlet_id = pg_temp.id('a_floor') and n.kind = 'floor' and n.person_id = pg_temp.id('a_owner')) || ' | '
  || (select count(*) from public.notifications where outlet_id = pg_temp.id('a_floor') and kind = 'floor' and person_id <> pg_temp.id('a_owner')),
  'requested | Void to approve at Table 1 | Rohit Sawant: Paneer Tikka, ₹320. Too cold | 2');
rollback to savepoint no_gm;
-- Asked for again, on the same dish: it is still waiting when the dish goes out (see serving).
insert into answers values ('void3', public.request_void(pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.id('a_waiter'), 'Too cold'));

-- ---------------------------------------------------------------- serving
select pg_temp.refused_by($q$select public.serve_lines(array[pg_temp.line(pg_temp.oid('o1'), 2)], %L)$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter serves dishes', 'serve_lines refuses');
select pg_temp.refused($q$select public.serve_lines('{}', pg_temp.id('a_waiter'))$q$, 'pick the dishes to serve', 'serving needs dishes');
select pg_temp.refused($q$select public.serve_lines(array[pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.line(pg_temp.oid('s5'), 1)], pg_temp.id('a_waiter'))$q$,
  'serve the dishes of one table at a time', 'dishes of two tables at once are refused');
select pg_temp.refused($q$select public.serve_lines(array[pg_temp.line(pg_temp.oid('s5'), 1)], pg_temp.id('a_waiter'))$q$,
  'only dishes that are ready can be served', 'a dish not ready yet');
select pg_temp.refused($q$select public.serve_lines(array(select id from public.table_order_lines where order_id = (select id from public.table_orders where device_id = pg_temp.id('phone4'))), pg_temp.id('a_waiter'))$q$,
  'accept the order first', 'a dish whose order still waits');
select pg_temp.refused($q$select public.serve_lines(array[pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.line(pg_temp.oid('o3'), 1)], pg_temp.id('a_waiter'))$q$,
  'one of these dishes was taken off the bill', 'a cancelled dish');
select pg_temp.refused($q$select public.serve_lines(array[pg_temp.line(pg_temp.oid('o1'), 1)], pg_temp.id('a_waiter'))$q$,
  'one of these dishes was taken off the bill', 'and a voided one');
insert into answers values ('serve1', public.serve_lines(array[pg_temp.line(pg_temp.oid('o1'), 2)], pg_temp.id('a_waiter')));
select pg_temp.is('the waiter serves what is left of the ticket, the paneer not voided: served by the waiter, and the ticket is done',
  pg_temp.flow(pg_temp.oid('o1')) || ' | '
  || (select count(*) filter (where served_by = pg_temp.id('a_waiter') and served_at = '2026-12-20 14:20+05:30') from public.table_order_lines where order_id = pg_temp.oid('o1')) || ' | '
  || (pg_temp.r('serve1')->'pings' = pg_temp.r('start1')->'pings')::text,
  'Paneer Tikka:voided:kitchen/served,Paneer Tikka:served:kitchen/served,Mineral Water:voided:- | 1 | true');
set kanjo.test_clock = '2026-12-20 14:25+05:30';
select pg_temp.is('serving it again changes nothing',
  (public.serve_lines(array[pg_temp.line(pg_temp.oid('o1'), 2)], pg_temp.id('a_gm')) = pg_temp.r('serve1'))::text || ' '
  || (select count(*) from public.table_order_lines where order_id = pg_temp.oid('o1') and served_at = '2026-12-20 14:20+05:30'), 'true 1');
-- Once served, a dish can only be discounted: the void still waiting on it can't be approved, only refused, and a new
-- one isn't taken.
select pg_temp.refused($q$select public.decide_void((pg_temp.r('void3')->>'void_id')::bigint, pg_temp.id('a_gm'), true, null)$q$,
  'a served dish can only be discounted', 'a void asked for before the dish went out can''t be approved after');
select public.decide_void((pg_temp.r('void3')->>'void_id')::bigint, pg_temp.id('a_gm'), false, 'It was served');
select pg_temp.is('refused instead, it leaves the dish served on the bill',
  (select status from public.line_voids where id = (pg_temp.r('void3')->>'void_id')::bigint) || ' '
  || (select status from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o1'), 2)), 'refused served');
select pg_temp.refused($q$select public.request_void(pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.id('a_waiter'), 'Guest didn''t like it')$q$,
  'a served dish can only be discounted', 'a served dish can''t be voided: it can only be discounted');
select pg_temp.refused($q$select public.request_void(pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.id('a_owner'), 'Guest didn''t like it')$q$,
  'a served dish can only be discounted', 'not even by the owner');

-- ---------------------------------------------------------------- cancelling a dish before the start
-- Phone 2's lime soda (new, alone on its bar ticket) has a discount asked for on it.
insert into answers values ('d_soda', public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('o2'), 1), 2000, 'Regular guest'));
select pg_temp.refused_by($q$select public.cancel_line(pg_temp.line(pg_temp.oid('o2'), 1), %L, 'Guest changed their mind')$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter cancels dishes', 'cancel_line refuses');
select pg_temp.refused($q$select public.cancel_line(pg_temp.line(pg_temp.oid('o2'), 1), pg_temp.id('a_waiter'), 'no')$q$, 'give a reason of 3 to 200 characters',
  'a cancel needs a reason');
select public.start_ticket(pg_temp.ticket(pg_temp.oid('s5'), 'kitchen'), pg_temp.id('a_cook'));
select pg_temp.refused($q$select public.cancel_line(pg_temp.line(pg_temp.oid('s5'), 1), pg_temp.id('a_waiter'), 'Guest changed their mind')$q$,
  'only a dish the kitchen hasn''t started can be cancelled: ask for a void instead', 'a dish the kitchen started takes a void');
select pg_temp.refused($q$select public.cancel_line(pg_temp.line(pg_temp.oid('o1'), 2), pg_temp.id('a_waiter'), 'Guest changed their mind')$q$,
  'a served dish can only be discounted', 'a served dish takes a discount');
select pg_temp.refused($q$select public.cancel_line((select min(l.id) from public.table_order_lines l join public.table_orders o on o.id = l.order_id where o.device_id = pg_temp.id('phone4')), pg_temp.id('a_waiter'), 'Guest changed their mind')$q$,
  'accept or decline the order first', 'a dish whose order still waits is declined, not cancelled');
insert into answers values ('can_soda', public.cancel_line(pg_temp.line(pg_temp.oid('o2'), 1), pg_temp.id('a_waiter'), ' Guest  changed their mind '));
select pg_temp.is('the dish is cancelled with the reason; its ticket, left with nothing, is closed; the discount on it is refused',
  pg_temp.flow(pg_temp.oid('o2')) || ' | ' || (select cancel_reason from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o2'), 1)) || ' | '
  || (select status || ' ' || note from public.bill_discounts where id = (pg_temp.r('d_soda')->>'discount_id')::bigint) || ' | '
  || (pg_temp.r('can_soda')->'pings' = pg_temp.r('start1')->'pings')::text,
  'Lime Soda:cancelled:bar/served | Guest changed their mind | refused the dish was removed | true');
select pg_temp.is('cancelling it again changes nothing',
  (public.cancel_line(pg_temp.line(pg_temp.oid('o2'), 1), pg_temp.id('a_waiter'), 'Again') = pg_temp.r('can_soda'))::text || ' '
  || (select cancel_reason from public.table_order_lines where id = pg_temp.line(pg_temp.oid('o2'), 1)), 'true Guest changed their mind');
select pg_temp.refused($q$select public.request_void(pg_temp.line(pg_temp.oid('o2'), 1), pg_temp.id('a_waiter'), 'Guest found a hair')$q$,
  'this dish was already taken off the bill', 'a cancelled dish can''t be voided');
-- The GM's chicken at table 1 (alone on its kitchen ticket): cancelled, its ticket can't be started or readied.
select public.cancel_line(pg_temp.line(pg_temp.oid('s1'), 1), pg_temp.id('a_gm'), 'Ordered by mistake');
insert into ids values ('tk_s1', null, pg_temp.ticket(pg_temp.oid('s1'), 'kitchen')::text);
select pg_temp.refused($q$select public.start_ticket(pg_temp.tk('tk_s1'), pg_temp.id('a_cook'))$q$, 'this ticket was cancelled', 'a ticket whose dishes were all cancelled can''t be started');
select pg_temp.refused($q$select public.ready_ticket(pg_temp.tk('tk_s1'), pg_temp.id('a_cook'))$q$, 'this ticket was cancelled', 'nor marked ready');
-- Two paneer at table 5 on one ticket: cancelling one leaves the ticket for the other.
insert into answers values ('s5b', public.place_staff_order(pg_temp.table_id('a_floor', '5'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('paneer', 2)), null, null, null));
select public.cancel_line(pg_temp.line(pg_temp.oid('s5b'), 1), pg_temp.id('a_waiter'), 'One is enough');
select pg_temp.is('cancelling one of a ticket''s two dishes leaves the ticket new, for the other',
  pg_temp.flow(pg_temp.oid('s5b')), 'Paneer Tikka:cancelled:kitchen/new,Paneer Tikka:new:kitchen/new');

-- ---------------------------------------------------------------- a station with tickets still to finish
-- A station no dish goes to any more can still have a ticket on its screen: it can't be switched off until that ticket
-- is done (else the ticket would vanish from every screen). Made by hand and rolled back.
savepoint tawa;
insert into ids values ('tawa', (public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, 'Tawa', 'kitchen', 9, true)->>'id')::uuid, null);
select set_config('kanjo.writer', 'fn', true);
insert into public.station_tickets (outlet_id, order_id, station_id) values (pg_temp.id('a_floor'), pg_temp.oid('s5'), pg_temp.id('tawa'));
select set_config('kanjo.writer', '', true);
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('tawa'), 'Tawa', 'kitchen', 9, false)$q$,
  'this station still has tickets to finish: finish them first', 'a station with a ticket still to finish can''t be switched off');
select set_config('kanjo.writer', 'fn', true);
update public.station_tickets set status = 'served' where station_id = pg_temp.id('tawa');
select set_config('kanjo.writer', '', true);
select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('tawa'), 'Tawa', 'kitchen', 9, false);
select pg_temp.is('once its tickets are done, it can', (select active::text from public.stations where id = pg_temp.id('tawa')), 'false');
rollback to savepoint tawa;

-- ---------------------------------------------------------------- discounts
-- Visit 1 now holds one live dish: a served paneer at ₹320.
select pg_temp.refused_by($q$select public.request_discount(pg_temp.id('v1'), %L, null, 1000, 'Regular guest')$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter asks for a discount', 'request_discount refuses');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), null, 0, 'Regular guest')$q$, 'give the discount an amount above zero',
  'a discount is more than nothing');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), null, 1000, '')$q$, 'give a reason of 3 to 200 characters',
  'a discount needs a reason');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('o1'), 2), 32001, 'Regular guest')$q$,
  'a discount on a dish can''t be more than its price, ₹320', 'a discount on a dish is at most its price');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), null, 32001, 'Regular guest')$q$,
  'a discount can''t be more than the dishes'' total, ₹320', 'a discount on the bill is at most the dishes'' total');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('o1'), 1), 1000, 'Regular guest')$q$,
  'that dish was taken off the bill', 'a voided dish takes no discount');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('s5'), 1), 1000, 'Regular guest')$q$,
  'that dish isn''t on this bill', 'nor a dish of another table');
insert into answers values ('disc1', public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('o1'), 2), 5000, ' Regular  guest '));
select pg_temp.is('the waiter''s discount on a dish waits for the owner or the GM; within the limit; only the staff screens are pinged',
  concat_ws(' ', pg_temp.r('disc1')->>'status', pg_temp.r('disc1')->>'needs_owner', pg_temp.r('disc1')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor')),
            (select discounts_kobo from public.bill_totals(pg_temp.id('v1')))), 'requested false t 0');
select pg_temp.is('within the limit, it rings the GM''s bell (after the one for the lime soda''s, since refused), not the owner''s',
  (select string_agg(concat_ws(' | ', n.title, n.body, n.link = '/floor/visit/' || pg_temp.id('v1')), ',' order by n.id) from public.notifications n
    where n.outlet_id = pg_temp.id('a_floor') and n.kind = 'floor' and n.person_id = pg_temp.id('a_gm') and n.title like 'Discount%') || ' | '
  || (select count(*) from public.notifications where outlet_id = pg_temp.id('a_floor') and kind = 'floor' and person_id = pg_temp.id('a_owner')),
  'Discount to approve at Table 1 | Rohit Sawant: ₹20 off Lime Soda. Regular guest | t,'
  || 'Discount to approve at Table 1 | Rohit Sawant: ₹50 off Paneer Tikka. Regular guest | t | 0');
select pg_temp.is('sent again, it answers the same discount, with no second row',
  (public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('o1'), 2), 5000, 'Regular guest')->>'discount_id' = pg_temp.r('disc1')->>'discount_id')::text
  || ' ' || (select count(*) from public.bill_discounts where visit_id = pg_temp.id('v1') and amount_kobo = 5000), 'true 1');
select pg_temp.refused_by($q$select public.decide_discount((pg_temp.r('disc1')->>'discount_id')::bigint, %L, true, null)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook', 'a_acct'], 'only the owner or the GM decides discounts', 'decide_discount refuses');
select pg_temp.refused($q$select public.decide_discount((pg_temp.r('disc1')->>'discount_id')::bigint, pg_temp.id('a_gm'), null, null)$q$,
  'say whether the discount is approved', 'a decision says yes or no');
insert into answers values ('dd1', public.decide_discount((pg_temp.r('disc1')->>'discount_id')::bigint, pg_temp.id('a_gm'), true, null));
select pg_temp.is('the GM approves: the bill counts it, and the screens and phones are pinged; approving again changes nothing',
  concat_ws(' ', (select status from public.bill_discounts where id = (pg_temp.r('disc1')->>'discount_id')::bigint),
            (select discounts_kobo from public.bill_totals(pg_temp.id('v1'))), pg_temp.r('dd1')->'pings' = pg_temp.r('start1')->'pings',
            public.decide_discount((pg_temp.r('disc1')->>'discount_id')::bigint, pg_temp.id('a_owner'), true, null) = pg_temp.r('dd1')), 'approved 5000 t t');
select pg_temp.refused($q$select public.decide_discount((pg_temp.r('disc1')->>'discount_id')::bigint, pg_temp.id('a_gm'), false, null)$q$,
  'this discount was already approved', 'an approved discount can''t be refused after');
-- Over the business's limit (₹100 here), only the owner decides.
update public.businesses set discount_limit_kobo = 10000 where id = pg_temp.id('a');
insert into answers values ('disc2', public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), null, 15000, 'Birthday'));
select pg_temp.is('a discount over the limit needs the owner, and rings the owner''s bell, saying so',
  (pg_temp.r('disc2')->>'status') || ' ' || (pg_temp.r('disc2')->>'needs_owner') || ' | '
  || (select string_agg(n.body, ',') from public.notifications n where n.outlet_id = pg_temp.id('a_floor') and n.kind = 'floor' and n.person_id = pg_temp.id('a_owner')),
  'requested true | Rohit Sawant: ₹150 off the bill, over the limit. Birthday');
select pg_temp.refused($q$select public.decide_discount((pg_temp.r('disc2')->>'discount_id')::bigint, pg_temp.id('a_gm'), true, null)$q$,
  'only the owner approves a discount over the limit', 'the GM can''t approve it');
select public.decide_discount((pg_temp.r('disc2')->>'discount_id')::bigint, pg_temp.id('a_owner'), true, 'Happy birthday');
select pg_temp.is('the owner can', (select status || ' ' || (decided_by = pg_temp.id('a_owner'))::text from public.bill_discounts where id = (pg_temp.r('disc2')->>'discount_id')::bigint), 'approved true');
-- So one over the limit can't hold up the bill until the owner looks: whoever asked may withdraw it, and the GM may
-- refuse it.
insert into answers values ('disc_w', public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), null, 12000, 'Anniversary'));
select pg_temp.refused_by($q$select public.withdraw_discount((pg_temp.r('disc_w')->>'discount_id')::bigint, %L)$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct', 'a_gm', 'a_owner'], 'only the person who asked for a discount withdraws it',
  'withdraw_discount refuses anyone but the person who asked');
insert into answers values ('wd', public.withdraw_discount((pg_temp.r('disc_w')->>'discount_id')::bigint, pg_temp.id('a_waiter')));
select pg_temp.is('the waiter withdraws it: kept as refused, by the waiter, when, as withdrawn; the staff screens are pinged; withdrawing again changes nothing',
  (select concat_ws(' ', status, decided_by = pg_temp.id('a_waiter'), decided_at = public.kanjo_now(), note) from public.bill_discounts
    where id = (pg_temp.r('disc_w')->>'discount_id')::bigint) || ' | '
  || (pg_temp.r('wd')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor')))::text || ' '
  || (public.withdraw_discount((pg_temp.r('disc_w')->>'discount_id')::bigint, pg_temp.id('a_waiter')) = pg_temp.r('wd'))::text,
  'refused t t withdrawn | true true');
select pg_temp.refused($q$select public.withdraw_discount((pg_temp.r('disc1')->>'discount_id')::bigint, pg_temp.id('a_waiter'))$q$,
  'this discount was already approved', 'a discount already approved can''t be withdrawn');
insert into answers values ('disc_r', public.request_discount(pg_temp.id('v1'), pg_temp.id('a_waiter'), null, 13000, 'Anniversary dinner'));
select public.decide_discount((pg_temp.r('disc_r')->>'discount_id')::bigint, pg_temp.id('a_gm'), false, 'Ask the owner');
select pg_temp.is('the GM can''t approve one over the limit, but refuses it',
  concat_ws(' ', pg_temp.r('disc_r')->>'needs_owner', (select concat_ws(' ', status, decided_by = pg_temp.id('a_gm'), note) from public.bill_discounts
                                                       where id = (pg_temp.r('disc_r')->>'discount_id')::bigint)), 'true refused t Ask the owner');
select pg_temp.refused($q$select public.withdraw_discount((pg_temp.r('disc_r')->>'discount_id')::bigint, pg_temp.id('a_waiter'))$q$,
  'this discount was already refused', 'a refused discount can''t be withdrawn');
select pg_temp.is('neither counts on the bill: only the ₹50 and the ₹150 approved', (select discounts_kobo::text from public.bill_totals(pg_temp.id('v1'))), '20000');
-- The limit counts the whole bill: what is approved and what waits, with this one. Table 5, with nothing off yet: the
-- GM's own ₹10 is approved at once; the waiter's ₹60 is within ₹100 too and waits for the GM; ₹50 more is under ₹100 by
-- itself but takes the bill to ₹120, so it waits for the owner; the owner's own is approved at once.
insert into answers values ('l1', public.request_discount(pg_temp.id('v5'), pg_temp.id('a_gm'), null, 1000, 'Late dish'));
insert into answers values ('l2', public.request_discount(pg_temp.id('v5'), pg_temp.id('a_waiter'), null, 6000, 'Late dish'));
insert into answers values ('l3', public.request_discount(pg_temp.id('v5'), pg_temp.id('a_waiter'), null, 5000, 'Very late dish'));
insert into answers values ('l4', public.request_discount(pg_temp.id('v5'), pg_temp.id('a_owner'), null, 11000, 'Our mistake'));
select pg_temp.is('the GM''s own within the limit is approved at once; the bill''s discounts past it wait for the owner; the owner''s own is approved at once',
  (select string_agg((pg_temp.r(k)->>'status') || '/' || (pg_temp.r(k)->>'needs_owner'), ' ' order by k) from unnest(array['l1', 'l2', 'l3', 'l4']) k),
  'approved/false requested/false requested/true approved/true');
-- A discount still asked for on a dish that is then voided is refused with it (table 5's chicken, which the kitchen started).
insert into answers values ('disc3', public.request_discount(pg_temp.id('v5'), pg_temp.id('a_waiter'), pg_temp.line(pg_temp.oid('s5'), 1), 1000, 'Cold dish'));
select public.request_void(pg_temp.line(pg_temp.oid('s5'), 1), pg_temp.id('a_owner'), 'Sent back');
select pg_temp.is('a discount asked for on a dish that is voided is refused, so it can''t hold up the payment',
  (select status || ' ' || note from public.bill_discounts where id = (pg_temp.r('disc3')->>'discount_id')::bigint), 'refused the dish was removed');
update public.businesses set discount_limit_kobo = 100000 where id = pg_temp.id('a');

-- ---------------------------------------------------------------- the payment
-- Table 6: two paneer and a water (₹700), 5% GST and a 10% service charge: service ₹70, CGST and SGST ₹19.25 each, total
-- ₹808.50.
update public.businesses set gst_rate_bp = 500, service_charge_bp = 1000 where id = pg_temp.id('a');
insert into answers values ('s6', public.place_staff_order(pg_temp.table_id('a_floor', '6'), pg_temp.id('a_waiter'),
  jsonb_build_array(pg_temp.item('paneer', 2), pg_temp.item('water', 1)), 3, null, pg_temp.id('k6')));
insert into ids values ('v6', (pg_temp.r('s6')->>'visit_id')::uuid, null);
create function pg_temp.pay(p_visit text, p_by text, p_parts jsonb, p_key text, p_rev_offset int default 0) returns jsonb language sql as $$
  select public.take_payment(pg_temp.id(p_visit), pg_temp.id(p_by), pg_temp.visit_rev(pg_temp.id(p_visit)) + p_rev_offset, p_parts, pg_temp.id(p_key)) $$;
select pg_temp.is('the bill: dishes, discounts, base, service, CGST, SGST, GST, total',
  (select concat_ws(',', dishes_kobo, discounts_kobo, base_kobo, service_kobo, cgst_kobo, sgst_kobo, gst_kobo, total_kobo) from public.bill_totals(pg_temp.id('v6'))),
  '70000,0,70000,7000,1925,1925,3850,80850');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850}]', 'k7')$q$,
  'serve every dish before taking payment', 'a dish not served yet holds up the payment');
select public.start_ticket(pg_temp.ticket(pg_temp.oid('s6'), 'kitchen'), pg_temp.id('a_cook'));
select public.ready_ticket(pg_temp.ticket(pg_temp.oid('s6'), 'kitchen'), pg_temp.id('a_cook'));
-- Everything is ready, nothing served yet: what waits for someone holds the payment up first.
insert into answers values ('o8', public.place_guest_order(pg_temp.tok('a_floor', '6'), pg_temp.id('phone8'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null));
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850}]', 'k7')$q$,
  'an order is waiting at this table: accept or decline it first', 'an order waiting at the table, even from a phone not on the visit, holds it up');
select public.decline_guest_order(pg_temp.oid('o8'), pg_temp.id('a_waiter'), 'The table is paying');
insert into answers values ('void6', public.request_void(pg_temp.line(pg_temp.oid('s6'), 3), pg_temp.id('a_waiter'), 'Not opened'));
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850}]', 'k7')$q$,
  'a void is waiting for the owner or the GM', 'a void waiting for a decision holds it up');
select public.decide_void((pg_temp.r('void6')->>'void_id')::bigint, pg_temp.id('a_gm'), false, null);
insert into answers values ('disc6', public.request_discount(pg_temp.id('v6'), pg_temp.id('a_waiter'), null, 1000, 'Regular guest'));
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850}]', 'k7')$q$,
  'a discount is waiting for the owner or the GM', 'so does a discount waiting for a decision');
select public.decide_discount((pg_temp.r('disc6')->>'discount_id')::bigint, pg_temp.id('a_gm'), false, null);
select public.serve_lines(array(select id from public.table_order_lines where order_id = pg_temp.oid('s6')), pg_temp.id('a_waiter'));
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850}]', 'k7', -1)$q$,
  'the bill changed — show it again', 'a bill that changed since it was shown is refused');
select pg_temp.refused($q$select public.take_payment(pg_temp.id('v6'), pg_temp.id('a_waiter'), null, '[{"method": "cash", "amount_kobo": 80850}]', pg_temp.id('k7'))$q$,
  'the bill changed — show it again', 'and so is one sent without the bill it was shown');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80000}]', 'k7')$q$,
  'the payment adds up to ₹800 but the bill is ₹808.50', 'parts that don''t add up to the total are refused');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[]', 'k7')$q$, 'the payment adds up to ₹0 but the bill is ₹808.50', 'no parts for a bill with dishes');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '{"method": "cash"}', 'k7')$q$, 'give the payment as a list of parts', 'the parts come as a list');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cheque", "amount_kobo": 80850}]', 'k7')$q$, 'each part is paid by cash, card or UPI',
  'a part is cash, card or UPI');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "card", "amount_kobo": 0}, {"method": "card", "amount_kobo": 80850}]', 'k7')$q$,
  'each part needs an amount above zero, in whole paise', 'a part is more than nothing');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "card", "amount_kobo": 80850, "tip_kobo": -100}]', 'k7')$q$, 'a tip can''t be negative',
  'a tip isn''t negative');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850, "tip_kobo": 1000, "tendered_kobo": 81000}]', 'k7')$q$,
  'the cash tendered is less than the part and its tip', 'the cash tendered covers the part and its tip');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "card", "amount_kobo": 80850, "tendered_kobo": 90000}]', 'k7')$q$,
  'only a cash part has an amount tendered', 'only cash is tendered');
select pg_temp.refused_by($q$select public.take_payment(pg_temp.id('v6'), %L, pg_temp.visit_rev(pg_temp.id('v6')), '[{"method": "cash", "amount_kobo": 80850}]', null)$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_cook', 'a_acct'], 'only the owner, the GM or a waiter takes payment', 'take_payment refuses');
select pg_temp.is('nothing refused was paid', (select count(*)::text from public.bill_payments where visit_id = pg_temp.id('v6')), '0');
-- A split: ₹300 cash (₹500 tendered, ₹200 change), ₹300 by card with a ₹50 tip, ₹208.50 by UPI.
create temp table split as select '[{"method": "cash", "amount_kobo": 30000, "tendered_kobo": 50000},
  {"method": "card", "amount_kobo": 30000, "tip_kobo": 5000}, {"method": "upi_transfer", "amount_kobo": 20850, "tip_kobo": null}]'::jsonb as parts;
insert into answers values ('pay6', pg_temp.pay('v6', 'a_waiter', (select parts from split), 'k8'));
select pg_temp.is('paid: the outlet''s first invoice number of the year, the total, the cash change; the screens and phones are pinged',
  concat_ws(' ', pg_temp.r('pay6')->>'status', pg_temp.r('pay6')->>'invoice_no', pg_temp.r('pay6')->>'total_kobo', pg_temp.r('pay6')->>'change_kobo',
            pg_temp.r('pay6')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v6')))),
  'paid FT/26-27/000001 80850 20000 t');
select pg_temp.is('the visit is paid by the waiter, numbered in 2026-27, with the bill''s totals, the tips and the rates it was paid at snapshotted',
  (select concat_ws(' ', status, paid_by = pg_temp.id('a_waiter'), paid_at = '2026-12-20 14:25+05:30', invoice_fy, invoice_seq, invoice_no,
                    dishes_kobo, discounts_kobo, service_kobo, cgst_kobo, sgst_kobo, total_kobo, tips_kobo, gst_rate_bp, service_charge_bp)
     from public.visits where id = pg_temp.id('v6')),
  'paid t t 2026-27 1 FT/26-27/000001 70000 0 7000 1925 1925 80850 5000 500 1000');
select pg_temp.is('signed-in people read the rates a bill was paid at, as they read its totals',
  concat_ws(',', has_column_privilege('authenticated', 'public.visits', 'gst_rate_bp', 'select'),
            has_column_privilege('authenticated', 'public.visits', 'service_charge_bp', 'select'),
            has_column_privilege('authenticated', 'public.visits', 'gst_rate_bp', 'update')), 't,t,f');
create function pg_temp.as_person(p_who text, p_sql text) returns text language plpgsql as $$
declare got text;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(p_who)::text, true);
  set local role authenticated;
  execute p_sql into got;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  return got;
end $$;
select pg_temp.is('the waiter reads them through the floor''s row-level security',
  pg_temp.as_person('a_waiter', format('select gst_rate_bp || '' '' || service_charge_bp from public.visits where id = %L', pg_temp.id('v6'))), '500 1000');
select pg_temp.is('each part is kept: method, amount, tip, tendered, change; each with a key from the payment''s',
  (select string_agg(concat_ws('/', method, amount_kobo, tip_kobo, coalesce(tendered_kobo::text, '-'), coalesce(change_kobo::text, '-')), ',' order by id)
          || ' ' || bool_and(taken_by = pg_temp.id('a_waiter') and reversed_at is null)
          || ' ' || (array_agg(payment_key order by id) = array[public.floor_part_key(pg_temp.id('k8'), 1), public.floor_part_key(pg_temp.id('k8'), 2), public.floor_part_key(pg_temp.id('k8'), 3)])
     from public.bill_payments where visit_id = pg_temp.id('v6')),
  'cash/30000/0/50000/20000,card/30000/5000/-/-,upi_transfer/20850/0/-/- true true');
select pg_temp.is('sent again under the same key, it answers the same, with no second payment',
  (pg_temp.pay('v6', 'a_waiter', (select parts from split), 'k8') = pg_temp.r('pay6'))::text || ' '
  || (select count(*) from public.bill_payments where visit_id = pg_temp.id('v6')) || ' ' || (select next_seq from public.invoice_series where outlet_id = pg_temp.id('a_floor')),
  'true 3 2');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', '[{"method": "cash", "amount_kobo": 80850}]', 'k8')$q$,
  'this payment was already taken with different amounts', 'the same key with different parts is refused');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', (select parts from split), 'k9')$q$, 'this bill is already paid', 'a paid bill can''t be paid again');
select pg_temp.is('the table is free again: a phone there has joined nothing', pg_temp.view('phone8', 'a_floor', '6')->>'joined', 'false');

-- ---------------------------------------------------------------- reopening
select pg_temp.refused_by($q$select public.reopen_bill(pg_temp.id('v6'), %L, 'Wrong split')$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook', 'a_acct'], 'only the owner or the GM reopens a bill', 'reopen_bill refuses');
select pg_temp.refused($q$select public.reopen_bill(pg_temp.id('v6'), pg_temp.id('a_gm'), 'no')$q$, 'give a reason of 3 to 200 characters', 'a reopen needs a reason');
select pg_temp.refused($q$select public.reopen_bill(pg_temp.id('v5'), pg_temp.id('a_gm'), 'Wrong split')$q$, 'this bill isn''t paid yet', 'an open bill isn''t reopened');
savepoint counted;
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, counted_kobo, counted_by, counted_at)
values (pg_temp.id('a_floor'), '2026-12-20', 0, pg_temp.id('a_gm'), public.kanjo_now());
select set_config('kanjo.writer', '', true);
select pg_temp.refused($q$select public.reopen_bill(pg_temp.id('v6'), pg_temp.id('a_gm'), 'Wrong split')$q$,
  'that day''s cash counter is counted: the bill can''t be reopened', 'once that day''s till is counted, the bill stays paid');
rollback to savepoint counted;
insert into answers values ('reopen6', public.reopen_bill(pg_temp.id('v6'), pg_temp.id('a_gm'), ' Wrong  split '));
select pg_temp.is('the GM reopens it: open again, reopened once, totals and rates cleared, its invoice number kept; the screens and phones are pinged',
  (select concat_ws(' ', status, reopened_count, coalesce(total_kobo::text, '-'), coalesce(tips_kobo::text, '-'), coalesce(paid_at::text, '-'),
                    coalesce(gst_rate_bp::text, '-'), coalesce(service_charge_bp::text, '-'), invoice_no, invoice_seq)
     from public.visits where id = pg_temp.id('v6')) || ' ' || (pg_temp.r('reopen6')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v6'))))::text,
  'open 1 - - - - - FT/26-27/000001 1 true');
select pg_temp.is('its payments are reversed, not deleted, by the GM with the reason',
  (select count(*) || ' ' || bool_and(reversed_at is not null and reversed_by = pg_temp.id('a_gm') and reverse_reason = 'Wrong split') from public.bill_payments where visit_id = pg_temp.id('v6')),
  '3 true');
select pg_temp.is('reopening it again changes nothing',
  (public.reopen_bill(pg_temp.id('v6'), pg_temp.id('a_owner'), 'Again') = pg_temp.r('reopen6'))::text || ' ' || (select reopened_count from public.visits where id = pg_temp.id('v6')), 'true 1');
select pg_temp.refused($q$select pg_temp.pay('v6', 'a_waiter', (select parts from split), 'k8')$q$,
  'this payment was reversed when the bill was reopened: take it again', 'the reversed payment''s key answers that it was reversed');
insert into answers values ('pay6b', pg_temp.pay('v6', 'a_gm', '[{"method": "card", "amount_kobo": 80850, "tip_kobo": 2000}]', 'k10'));
select pg_temp.is('paid again: the same invoice number, no new number taken, the new payment alone counting',
  concat_ws(' ', pg_temp.r('pay6b')->>'invoice_no', (select invoice_seq || ' ' || tips_kobo || ' ' || status from public.visits where id = pg_temp.id('v6')),
            (select next_seq from public.invoice_series where outlet_id = pg_temp.id('a_floor')),
            (select count(*) from public.bill_payments where visit_id = pg_temp.id('v6') and reversed_at is null)),
  'FT/26-27/000001 1 2000 paid 2 1');
update public.businesses set gst_rate_bp = 1800, service_charge_bp = 500 where id = pg_temp.id('a');
select pg_temp.is('the business''s rates changing later leaves the paid bill''s rates as they were',
  (select gst_rate_bp || ' ' || service_charge_bp from public.visits where id = pg_temp.id('v6')), '500 1000');
update public.businesses set gst_rate_bp = 500, service_charge_bp = 1000 where id = pg_temp.id('a');
select public.place_staff_order(pg_temp.table_id('a_floor', '6'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('soda', 1)), 2, null, null);
select pg_temp.refused($q$select public.reopen_bill(pg_temp.id('v6'), pg_temp.id('a_gm'), 'Wrong split')$q$,
  'this table has another open bill: settle it first', 'a bill isn''t reopened while its table has another open visit');

-- ---------------------------------------------------------------- a bill of nothing, and an empty table
-- Table 3: a water (no preparation, ready at once), served, then the owner takes it all off: a bill of ₹0 with a dish
-- is paid with no parts and still gets its invoice number.
insert into answers values ('s3', public.place_staff_order(pg_temp.table_id('a_floor', '3'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('water', 1)), 1, null, null));
select public.serve_lines(array[pg_temp.line(pg_temp.oid('s3'), 1)], pg_temp.id('a_waiter'));
select public.request_discount((pg_temp.r('s3')->>'visit_id')::uuid, pg_temp.id('a_owner'), pg_temp.line(pg_temp.oid('s3'), 1), 6000, 'On the house');
insert into answers values ('pay3', public.take_payment((pg_temp.r('s3')->>'visit_id')::uuid, pg_temp.id('a_waiter'), pg_temp.visit_rev((pg_temp.r('s3')->>'visit_id')::uuid), '[]', pg_temp.id('k11')));
select pg_temp.is('a bill of nothing with a dish on it is paid with no parts, under the next invoice number',
  concat_ws(' ', pg_temp.r('pay3')->>'status', pg_temp.r('pay3')->>'invoice_no', pg_temp.r('pay3')->>'total_kobo',
            (select discounts_kobo || ' ' || total_kobo from public.visits where id = (pg_temp.r('s3')->>'visit_id')::uuid)), 'paid FT/26-27/000002 0 6000 0');
-- Table 7: a paneer cancelled before the start leaves nothing: the table closes as empty, with no number.
insert into answers values ('s7', public.place_staff_order(pg_temp.table_id('a_floor', '7'), pg_temp.id('a_waiter'), jsonb_build_array(pg_temp.item('paneer', 1)), 2, null, null));
insert into ids values ('v7', (pg_temp.r('s7')->>'visit_id')::uuid, null);
select public.cancel_line(pg_temp.line(pg_temp.oid('s7'), 1), pg_temp.id('a_waiter'), 'Guest left');
select pg_temp.refused($q$select pg_temp.pay('v7', 'a_waiter', '[{"method": "cash", "amount_kobo": 100}]', 'k12')$q$,
  'there is nothing to pay: close the table with no payment', 'nothing to pay takes no parts');
insert into answers values ('pay7', pg_temp.pay('v7', 'a_waiter', '[]', 'k12'));
select pg_temp.is('the empty table closes with no parts: empty, no invoice number, nothing paid, the series untouched',
  concat_ws(' ', pg_temp.r('pay7')->>'status', coalesce(pg_temp.r('pay7')->>'invoice_no', 'none'), pg_temp.r('pay7')->>'total_kobo', pg_temp.r('pay7')->>'change_kobo',
            (select status || ' ' || coalesce(invoice_no, 'none') || ' ' || total_kobo from public.visits where id = pg_temp.id('v7')),
            (select count(*) from public.bill_payments where visit_id = pg_temp.id('v7')), (select next_seq from public.invoice_series where outlet_id = pg_temp.id('a_floor')),
            pg_temp.r('pay7')->'pings' = jsonb_build_array(pg_temp.floor_ch('a_floor'), pg_temp.visit_ch(pg_temp.id('v7')))),
  'empty none 0 0 empty none 0 0 3 t');
select pg_temp.is('closing it again changes nothing', (pg_temp.pay('v7', 'a_waiter', '[]', 'k13') = pg_temp.r('pay7'))::text, 'true');
select pg_temp.refused($q$select public.reopen_bill(pg_temp.id('v7'), pg_temp.id('a_gm'), 'Guest came back')$q$, 'only a paid bill can be reopened',
  'an empty table isn''t reopened');

-- ---------------------------------------------------------------- what is audited
select pg_temp.is('declines, voids, discounts (and their withdrawal), payments and reopens are in the audit log against the outlet and its business',
  (select string_agg(distinct action, ',' order by action) || ' ' || bool_and(business_id = pg_temp.id('a')) from public.audit_log
    where outlet_id = pg_temp.id('a_floor') and action in ('decline_guest_order', 'request_void', 'decide_void', 'request_discount', 'decide_discount',
                                                         'withdraw_discount', 'take_payment', 'reopen_bill')),
  'decide_discount,decide_void,decline_guest_order,reopen_bill,request_discount,request_void,take_payment,withdraw_discount true');
select pg_temp.is('the payment''s audit row names the bill, its number and its parts, and the reopen''s its reason',
  (select concat_ws(' ', detail->>'invoice_no', detail->>'total_kobo', jsonb_array_length(detail->'parts')) from public.audit_log
    where action = 'take_payment' and detail->>'visit' = pg_temp.id('v6')::text order by id limit 1) || ' | '
  || (select detail->>'reason' from public.audit_log where action = 'reopen_bill' and detail->>'visit' = pg_temp.id('v6')::text), 'FT/26-27/000001 80850 3 | Wrong split');

-- ---------------------------------------------------------------- an outlet that no longer runs tables
-- Fine Tunes: a bill is paid (a refused void and a refused discount on the way), a guest order then waits, and the platform
-- switches it back to the POS report once its day is closed (its waiting order doesn't stop that: only an open visit, or a
-- day with sales that isn't closed, would).
insert into answers values ('ft_s', public.place_staff_order(pg_temp.table_id('a_floor2', '1'), pg_temp.id('a_owner'), jsonb_build_array(pg_temp.item('vadapav', 1), pg_temp.item('pavbhaji', 1)), 2, null, null));
insert into ids values ('vft', (pg_temp.r('ft_s')->>'visit_id')::uuid, null),
  ('ft_tk', null, (select id::text from public.station_tickets where order_id = pg_temp.oid('ft_s')));
select public.start_ticket(pg_temp.tk('ft_tk'), pg_temp.id('a_owner'));
select public.ready_ticket(pg_temp.tk('ft_tk'), pg_temp.id('a_owner'));
select public.serve_lines(array(select id from public.table_order_lines where order_id = pg_temp.oid('ft_s')), pg_temp.id('a_owner'));
-- A void and a discount that wait, made by hand as a waiter's would be (the owner's own are approved at once), then refused.
select set_config('kanjo.writer', 'fn', true);
insert into public.line_voids (line_id, visit_id, requested_by, reason) values (pg_temp.line(pg_temp.oid('ft_s'), 2), pg_temp.id('vft'), pg_temp.id('a_owner'), 'Waits');
insert into public.bill_discounts (visit_id, amount_kobo, reason, requested_by) values (pg_temp.id('vft'), 100, 'Waits', pg_temp.id('a_owner'));
select set_config('kanjo.writer', '', true);
insert into ids values ('ft_void2', null, (select max(id)::text from public.line_voids where visit_id = pg_temp.id('vft'))),
  ('ft_disc', null, (select max(id)::text from public.bill_discounts where visit_id = pg_temp.id('vft')));
select public.decide_void(pg_temp.tk('ft_void2'), pg_temp.id('a_owner'), false, null);
select public.decide_discount(pg_temp.tk('ft_disc'), pg_temp.id('a_owner'), false, null);
select public.take_payment(pg_temp.id('vft'), pg_temp.id('a_owner'), pg_temp.visit_rev(pg_temp.id('vft')),
  jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_kobo', pg_temp.total(pg_temp.id('vft')))), null);
insert into answers values ('ft_o', public.place_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('phone12'), null, jsonb_build_array(pg_temp.item('vadapav', 1)), null, null));
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'pos_report')$q$,
  'this outlet''s day of Sun 20 Dec isn''t closed; close it first', 'an outlet whose day of paid bills isn''t closed can''t change its sales source');
select pg_temp.is('it still runs tables', (select sales_source from public.outlets where id = pg_temp.id('a_floor2')), 'tables');
-- Its day closed (as close_business_day leaves it, by hand here), the switch goes through.
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, counted_kobo, counted_by, counted_at, closed_by, closed_at)
values (pg_temp.id('a_floor2'), '2026-12-20', 0, pg_temp.id('a_owner'), public.kanjo_now(), pg_temp.id('a_owner'), public.kanjo_now());
select set_config('kanjo.writer', '', true);
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'pos_report');
-- The other way too: on the POS report, a counted day that isn't closed keeps it there; setting what it already is
-- changes nothing and is never refused.
savepoint pos_day;
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, counted_kobo, counted_by, counted_at)
values (pg_temp.id('a_floor2'), '2026-12-21', 0, pg_temp.id('a_owner'), public.kanjo_now());
select set_config('kanjo.writer', '', true);
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'tables')$q$,
  'this outlet''s day of Mon 21 Dec isn''t closed; close it first', 'nor can a POS outlet with a counted day not closed start running tables');
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'pos_report');
select pg_temp.is('setting the source it already has goes through', (select sales_source from public.outlets where id = pg_temp.id('a_floor2')), 'pos_report');
rollback to savepoint pos_day;
-- Nor a day with a POS report and no count yet: switched to tables, that report would be replaced by one of no bills.
savepoint pos_report_day;
insert into public.pos_reports (outlet_id, business_date, source, gross_kobo, created_by)
values (pg_temp.id('a_floor2'), '2026-12-21', 'typed', 1000000, pg_temp.id('a_owner'));
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'tables')$q$,
  'this outlet''s day of Mon 21 Dec isn''t closed; close it first', 'nor can a POS outlet whose day has a report but no count');
rollback to savepoint pos_report_day;
select pg_temp.is('switched back to the POS report: its table code opens no guest page',
  coalesce(pg_temp.view('phone12', 'a_floor2', '1')::text, 'null'), 'null');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('phone13'), null, jsonb_build_array(pg_temp.item('vadapav', 1)), null, null)$q$,
  'this table''s code no longer works', 'nor takes a guest''s order');
select pg_temp.refused($q$select public.cancel_guest_order(pg_temp.tok('a_floor2', '1'), pg_temp.id('phone12'), pg_temp.oid('ft_o'))$q$,
  'this table''s code no longer works', 'nor cancels one');
select pg_temp.refused($q$select public.ask_for_bill(pg_temp.tok('a_floor2', '1'), pg_temp.id('phone12'))$q$,
  'this table''s code no longer works', 'nor asks for the bill');
select pg_temp.refused($q$select public.accept_guest_order(pg_temp.oid('ft_o'), pg_temp.id('a_owner'), 2)$q$, 'this outlet doesn''t run tables', 'accept_guest_order refuses it');
select pg_temp.refused($q$select public.decline_guest_order(pg_temp.oid('ft_o'), pg_temp.id('a_owner'), 'Closed')$q$, 'this outlet doesn''t run tables', 'so does decline_guest_order');
select pg_temp.refused($q$select public.place_staff_order(pg_temp.table_id('a_floor2', '1'), pg_temp.id('a_owner'), jsonb_build_array(pg_temp.item('vadapav', 1)), 2, null, null)$q$,
  'this outlet doesn''t run tables', 'so does place_staff_order');
select pg_temp.refused($q$select public.start_ticket(pg_temp.tk('ft_tk'), pg_temp.id('a_owner'))$q$, 'this outlet doesn''t run tables', 'so does start_ticket');
select pg_temp.refused($q$select public.ready_ticket(pg_temp.tk('ft_tk'), pg_temp.id('a_owner'))$q$, 'this outlet doesn''t run tables', 'so does ready_ticket');
select pg_temp.refused($q$select public.serve_lines(array[pg_temp.line(pg_temp.oid('ft_s'), 1)], pg_temp.id('a_owner'))$q$, 'this outlet doesn''t run tables', 'so does serve_lines');
select pg_temp.refused($q$select public.cancel_line(pg_temp.line(pg_temp.oid('ft_s'), 1), pg_temp.id('a_owner'), 'Closed')$q$, 'this outlet doesn''t run tables', 'so does cancel_line');
select pg_temp.refused($q$select public.request_void(pg_temp.line(pg_temp.oid('ft_s'), 1), pg_temp.id('a_owner'), 'Closed')$q$, 'this outlet doesn''t run tables', 'so does request_void');
select pg_temp.refused($q$select public.decide_void(pg_temp.tk('ft_void2'), pg_temp.id('a_owner'), false, null)$q$, 'this outlet doesn''t run tables', 'so does decide_void');
select pg_temp.refused($q$select public.request_discount(pg_temp.id('vft'), pg_temp.id('a_owner'), null, 100, 'Closed')$q$, 'this outlet doesn''t run tables', 'so does request_discount');
select pg_temp.refused($q$select public.decide_discount(pg_temp.tk('ft_disc'), pg_temp.id('a_owner'), false, null)$q$, 'this outlet doesn''t run tables', 'so does decide_discount');
select pg_temp.refused($q$select public.take_payment(pg_temp.id('vft'), pg_temp.id('a_owner'), 0, '[]', null)$q$, 'this outlet doesn''t run tables', 'so does take_payment');
select pg_temp.refused($q$select public.reopen_bill(pg_temp.id('vft'), pg_temp.id('a_owner'), 'Closed')$q$, 'this outlet doesn''t run tables', 'so does reopen_bill');

-- ---------------------------------------------------------------- an outlet with open tables stays on the tables
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor'), 'sales_source', 'pos_report')$q$,
  'this outlet has open tables; take their payment first', 'an outlet with an open table can''t go back to the POS report');
select pg_temp.is('it still runs tables', (select sales_source from public.outlets where id = pg_temp.id('a_floor')), 'tables');

-- ---------------------------------------------------------------- a suspended business
savepoint suspended;
select public.set_business_status(pg_temp.id('admin'), pg_temp.id('a'), 'suspended', 'Unpaid invoice');
select pg_temp.is('a suspended business''s table codes open nothing', coalesce(pg_temp.view('phone1', 'a_floor', '1')::text, 'null'), 'null');
select pg_temp.refused($q$select public.place_guest_order(pg_temp.tok('a_floor', '5'), pg_temp.id('phone11'), null, jsonb_build_array(pg_temp.item('soda', 1)), null, null)$q$,
  'this table''s code no longer works', 'and take no guest''s order');
select pg_temp.refused($q$select public.accept_guest_order((select id from public.table_orders where device_id = pg_temp.id('phone4')), pg_temp.id('a_waiter'), 2)$q$,
  'only the owner, the GM or a waiter accepts orders', 'its waiter can do nothing');
select pg_temp.refused($q$select public.take_payment(pg_temp.id('v5'), pg_temp.id('a_owner'), pg_temp.visit_rev(pg_temp.id('v5')), '[]', null)$q$,
  'only the owner, the GM or a waiter takes payment', 'nor its owner');
select pg_temp.refused($q$select public.start_ticket(pg_temp.ticket(pg_temp.oid('s5'), 'kitchen'), pg_temp.id('a_cook'))$q$,
  'only the owner, the GM or the kitchen starts tickets', 'nor its cook');
rollback to savepoint suspended;

reset kanjo.test_clock;
rollback;
