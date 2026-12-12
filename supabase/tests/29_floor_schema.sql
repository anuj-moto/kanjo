-- The floor's schema (part 1 of the floor). Every floor table has row-level security, select only: the owner, the GM,
-- the accountant, the waiter and the cook of a floor outlet read its rows and none of another business's; plain staff
-- there read only the menu side; staff of the business's POS-report outlets read none of it; the secret columns can't be
-- read when signed in, and nothing but the database functions writes. The menu and table functions refuse outsiders,
-- another business's people, plain staff (a cook may mark a dish sold out), outlets that don't run tables and rows of
-- another outlet. The bill maths on hand-made visits; the day a table belongs to before and after the cash count; the
-- trigger's stations and invoice codes; the duties; a new QR token. Everything here is rolled back.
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

-- ---------------------------------------------------------------- the people and outlets
-- Business A is the seed's (owner …01, accountant …02, GM …03, receiver …04 at its two POS-report outlets). The platform
-- gives it a floor outlet, Fort Town, where the owner, the GM and the accountant work with a waiter, a cook and a
-- receiver; and a second, Fine Tunes, that only the owner has. Business B is made the way the platform makes one, with
-- an outlet also called Fort Town that the platform switches to the tables, and a waiter.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001', null), ('a_bandra', '11111111-1111-1111-1111-111111111111', null),
  ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001', 'business A''s owner'), ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002', 'its accountant'),
  ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003', 'its GM'), ('a_receiver', 'aaaaaaaa-0000-0000-0000-000000000004', 'a receiver at its other outlets'),
  ('admin', gen_random_uuid(), 'a platform admin'), ('stranger', gen_random_uuid(), 'someone with no place anywhere');
insert into public.people (id, display_name) select id, 'Platform admin (floor)' from ids where k = 'admin';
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
select pg_temp.is('an outlet that takes its sales from the POS report has no floor',
  (select count(*)::text from public.floor_settings where outlet_id = pg_temp.id('b_outlet')), '0');
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('b_outlet'), 'sales_source', 'tables');
insert into ids values ('b_waiter', public.add_person(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), 'Arjun Menon', 'staff', '{service}', null, null), 'business B''s waiter');

-- ---------------------------------------------------------------- the trigger: settings, stations, invoice codes
select pg_temp.is('an outlet made to run tables gets its floor settings and two stations, Kitchen and Bar',
  (select f.invoice_code || ' ' || string_agg(s.name || ':' || s.kind, ',' order by s.sort)
     from public.floor_settings f join public.stations s on s.outlet_id = f.outlet_id where f.outlet_id = pg_temp.id('a_floor') group by f.invoice_code),
  'FT Kitchen:kitchen,Bar:bar');
select pg_temp.is('its invoice code comes from the outlet''s initials, and the next outlet with the same initials takes its first letters',
  (select invoice_code from public.floor_settings where outlet_id = pg_temp.id('a_floor2')), 'FI');
select pg_temp.is('an outlet switched to the tables gets its floor too; another business may use the same invoice code',
  (select f.invoice_code || ' ' || count(s.*) from public.floor_settings f join public.stations s on s.outlet_id = f.outlet_id
    where f.outlet_id = pg_temp.id('b_outlet') group by f.invoice_code), 'FT 2');
insert into ids values ('a_floor3', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Fun Times'), null);
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor3'), 'sales_source', 'tables');
select pg_temp.is('a third outlet with the same initials, switched to the tables later, gets a code of its own',
  (select invoice_code from public.floor_settings where outlet_id = pg_temp.id('a_floor3')), 'FU');
select pg_temp.is('invoice codes are unique within the business',
  (select (count(*) = count(distinct invoice_code))::text || ' ' || count(*) from public.floor_settings where business_id = pg_temp.id('a')), 'true 3');
select pg_temp.is('with the initials and first letters taken, a number follows the initials',
  public.free_invoice_code(pg_temp.id('b'), 'F T'), 'FT2');
select pg_temp.is('the channel keys are 32 hex characters, each different',
  (select bool_and(live_key ~ '^[0-9a-f]{32}$' and menu_key ~ '^[0-9a-f]{32}$' and live_key <> menu_key)::text || ','
          || (count(distinct live_key) = count(*))::text from public.floor_settings), 'true,true');
select pg_temp.is('and the floor settings say which business each belongs to',
  (select string_agg(business_id::text, ',' order by invoice_code) from public.floor_settings where outlet_id in (pg_temp.id('a_floor'), pg_temp.id('a_floor2'))),
  pg_temp.id('a')::text || ',' || pg_temp.id('a')::text);

-- ---------------------------------------------------------------- the duties
select pg_temp.is('the known duties include the floor''s', array_to_string(public.known_duties(), ','), 'receiving,ordering,kitchen,service');
select pg_temp.is('so the waiter serves and the cook cooks',
  (select string_agg(array_to_string(duties, '+'), ',' order by duties) from public.memberships
    where outlet_id = pg_temp.id('a_floor') and person_id in (pg_temp.id('a_waiter'), pg_temp.id('a_cook'))), 'kitchen+ordering+receiving,ordering+receiving+service');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_floor'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{cooking}', null, null)$q$,
  'unknown duty', 'a duty nobody knows is still refused');

-- ---------------------------------------------------------------- the menu and tables, as the owner and the GM
insert into ids values ('a_kitchen', (select id from public.stations where outlet_id = pg_temp.id('a_floor') and kind = 'kitchen'), null),
  ('a_bar', (select id from public.stations where outlet_id = pg_temp.id('a_floor') and kind = 'bar'), null),
  ('b_kitchen', (select id from public.stations where outlet_id = pg_temp.id('b_outlet') and kind = 'kitchen'), null);
create temp table answers (k text primary key, r jsonb);
insert into answers values ('cat', public.save_category(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, ' Starters ', 1, true));
insert into ids values ('a_cat', ((select r from answers where k = 'cat')->>'id')::uuid, null);
select pg_temp.is('a new category answers its id and pings the outlet''s guest menus',
  (select (r->>'id' = pg_temp.id('a_cat')::text)::text || ' ' || (r->'pings' = jsonb_build_array('menu:' || f.menu_key))::text
     from answers, public.floor_settings f where k = 'cat' and f.outlet_id = pg_temp.id('a_floor')), 'true true');
select pg_temp.is('it is saved trimmed, and the menu''s rev went up while the floor''s did not',
  (select c.name || ' ' || f.menu_rev || ' ' || f.rev from public.menu_categories c, public.floor_settings f
    where c.id = pg_temp.id('a_cat') and f.outlet_id = pg_temp.id('a_floor')), 'Starters 1 0');
insert into answers values ('drinks', public.save_category(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null, 'Drinks', 2, true));
insert into answers values ('dish', public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('a_cat'), 'name', 'Paneer  Tikka', 'description', 'Charred in the tandoor', 'price_kobo', 32000,
                     'prep_minutes', 15, 'station_id', pg_temp.id('a_kitchen'), 'diet', 'veg')));
insert into ids values ('a_dish', ((select r from answers where k = 'dish')->>'id')::uuid, null);
select pg_temp.is('a dish is saved with its station',
  (select concat_ws(' ', name, price_kobo, prep_minutes, (station_id = pg_temp.id('a_kitchen'))::text, diet, available::text, active::text) from public.dishes where id = pg_temp.id('a_dish')),
  'Paneer Tikka 32000 15 true veg true true');
insert into answers values ('water', public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null,
  jsonb_build_object('category_id', ((select r from answers where k = 'drinks')->>'id')::uuid, 'name', 'Mineral Water', 'price_kobo', 6000,
                     'prep_minutes', 0, 'station_id', pg_temp.id('a_bar'))));
select pg_temp.is('a dish that takes no preparation goes to no station',
  (select coalesce(station_id::text, 'none') from public.dishes where id = ((select r from answers where k = 'water')->>'id')::uuid), 'none');
select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), '{"price_kobo": 34000}');
select pg_temp.is('a change touches only the keys sent', (select name || ' ' || price_kobo || ' ' || coalesce(description, '-') from public.dishes where id = pg_temp.id('a_dish')),
  'Paneer Tikka 34000 Charred in the tandoor');
select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null, n::text, 4, n, true) from generate_series(1, 8) n;
select pg_temp.is('the GM adds tables 1 to 8, each with its own QR token of 22 characters',
  (select count(*) || ' ' || count(distinct token) || ' ' || bool_and(token ~ '^[A-Za-z0-9_-]{22}$') from public.dining_tables where outlet_id = pg_temp.id('a_floor')),
  '8 8 true');
insert into answers values ('station', public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, 'Tandoor', 'kitchen', 3, true));
select pg_temp.is('a new station pings the outlet''s staff screens; tables and stations moved the floor''s rev, not the menu''s',
  (select (r->'pings' = jsonb_build_array('floor:' || f.live_key))::text || ' ' || f.rev || ' ' || f.menu_rev
     from answers, public.floor_settings f where k = 'station' and f.outlet_id = pg_temp.id('a_floor')), 'true 9 5');
insert into answers values ('settings', public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), false, ' #1F6F4A ', 'logos/fort.png', null));
select pg_temp.is('the floor settings ping both, and keep the invoice code when none is given',
  (select (r->'pings' = jsonb_build_array('floor:' || f.live_key, 'menu:' || f.menu_key))::text || ' ' || concat_ws(' ', f.guest_ordering::text, f.brand_colour, f.logo_path, f.invoice_code)
     from answers, public.floor_settings f where k = 'settings' and f.outlet_id = pg_temp.id('a_floor')), 'true false #1f6f4a logos/fort.png FT');
-- Business B's menu and table, by its owner.
insert into ids values ('b_cat', (public.save_category(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), null, 'Starters', 1, true)->>'id')::uuid, null);
insert into ids values ('b_dish', (public.save_dish(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('b_cat'), 'name', 'Masala Dosa', 'price_kobo', 15000, 'prep_minutes', 10, 'station_id', pg_temp.id('b_kitchen'), 'diet', 'veg'))->>'id')::uuid, null);
insert into ids values ('b_table', (public.save_table(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), null, '1', 2, 1, true)->>'id')::uuid, null);

-- ---------------------------------------------------------------- the rules on what is saved
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, ' kitchen ', 'kitchen', 4, true)$q$,
  'there is already a station called Kitchen', 'station names are unique at the outlet, whatever their case');
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, 'Grill', 'grill', 4, true)$q$,
  'a station is a kitchen or a bar', 'a station is a kitchen or a bar');
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, repeat('x', 41), 'kitchen', 4, true)$q$,
  'give the station a name of 1 to 40 characters', 'a station''s name is 1 to 40 characters');
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_kitchen'), 'Kitchen', 'kitchen', 1, false)$q$,
  'dishes still go to this station: move them to another station first', 'a station that dishes go to can''t be switched off');
select pg_temp.refused($q$select public.save_category(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null, 'STARTERS', 5, true)$q$,
  'there is already a category called Starters', 'category names are unique on the menu, whatever their case');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('a_cat'), 'name', 'Chicken 65', 'price_kobo', 36000, 'prep_minutes', 15))$q$,
  'pick the station that prepares it', 'a dish that takes preparation needs a station');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), '{"price_kobo": 0}')$q$,
  'give the dish a price above zero', 'a dish costs more than nothing');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), '{"price_kobo": 320.5}')$q$,
  'give the dish a price above zero', 'and its price is a whole number of paise');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), '{"prep_minutes": 241}')$q$,
  'the preparation time is 0 to 240 minutes', 'the preparation time is 0 to 240 minutes');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), '{"diet": "vegan"}')$q$,
  'mark the dish veg, non-veg or egg', 'the diet is veg, non-veg or egg');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), '{"colour": "red"}')$q$,
  'there is no dish field called colour', 'a dish field nobody knows is refused');
-- A dish off the menu, on a station since switched off, can still be edited; only a dish on the menu needs its station on.
insert into ids values ('a_grill', (public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null, 'Charcoal Grill', 'kitchen', 5, true)->>'id')::uuid, null);
insert into ids values ('a_grill_dish', (public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('a_cat'), 'name', 'Seekh Kebab', 'price_kobo', 38000, 'prep_minutes', 20, 'station_id', pg_temp.id('a_grill'), 'active', false))->>'id')::uuid, null);
select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_grill'), 'Charcoal Grill', 'kitchen', 5, false);
select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_grill_dish'), '{"price_kobo": 40000}');
select pg_temp.is('a dish off the menu, on a station since switched off, can still be edited',
  (select concat_ws(' ', price_kobo, active::text, (station_id = pg_temp.id('a_grill'))::text, (select active::text from public.stations where id = pg_temp.id('a_grill')))
     from public.dishes where id = pg_temp.id('a_grill_dish')), '40000 false true false');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_grill_dish'), '{"active": true}')$q$,
  'that station is switched off', 'but it can''t go back on the menu while its station is off');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('a_cat'), 'name', 'Tangdi Kebab', 'price_kobo', 42000, 'prep_minutes', 20, 'station_id', pg_temp.id('a_grill')))$q$,
  'that station is switched off', 'nor can a new dish on the menu go to a station that''s off');
select pg_temp.refused($q$select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null, '1', 2, 9, true)$q$,
  'there is already a table called 1', 'table names are unique at the outlet');
select pg_temp.refused($q$select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), null, '9', 60, 9, true)$q$,
  'seats are a number from 1 to 50', 'a table seats 1 to 50');
select pg_temp.refused($q$select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), true, 'green', null, null)$q$,
  'give the brand colour as a hex code, like #1f6f4a', 'the brand colour is a hex code');
select pg_temp.refused($q$select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), true, null, null, 'FTXX')$q$,
  'the invoice code is 1 to 3 letters or digits', 'the invoice code is 1 to 3 letters or digits');
select pg_temp.refused($q$select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), true, null, null, 'fi')$q$,
  'another outlet already uses the invoice code FI', 'another outlet''s invoice code in the business is refused');
select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_gm'), true, null, null, 'ftw');
select pg_temp.is('before any bill, the GM may change the invoice code (saved in capitals)',
  (select invoice_code || ' ' || guest_ordering || ' ' || coalesce(brand_colour, 'none') from public.floor_settings where outlet_id = pg_temp.id('a_floor')), 'FTW true none');

-- ---------------------------------------------------------------- who may: the menu and table functions
select pg_temp.refused_by($q$select public.save_floor_settings(pg_temp.id('a_floor'), %L, true, null, null, null)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook', 'a_acct', 'a_receiver'], 'only the owner or the GM changes the floor settings', 'save_floor_settings refuses');
select pg_temp.refused_by($q$select public.save_station(pg_temp.id('a_floor'), %L, null, 'Grill', 'kitchen', 4, true)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook'], 'only the owner or the GM changes the stations', 'save_station refuses');
select pg_temp.refused_by($q$select public.save_category(pg_temp.id('a_floor'), %L, null, 'Mains', 2, true)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook'], 'only the owner or the GM changes the menu', 'save_category refuses');
select pg_temp.refused_by($q$select public.save_dish(pg_temp.id('a_floor'), %L, pg_temp.id('a_dish'), '{"price_kobo": 1000}')$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook'], 'only the owner or the GM changes the menu', 'save_dish refuses');
select pg_temp.refused_by($q$select public.set_dish_available(pg_temp.id('a_dish'), %L, false)$q$,
  array['stranger', 'b_owner', 'b_waiter', 'a_plain', 'a_waiter', 'a_acct'], 'only the owner, the GM or the kitchen marks a dish sold out', 'set_dish_available refuses');
select pg_temp.refused_by($q$select public.save_table(pg_temp.id('a_floor'), %L, null, '9', 2, 9, true)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook'], 'only the owner or the GM changes the tables', 'save_table refuses');
select pg_temp.refused_by($q$select public.replace_table_token((select id from public.dining_tables where outlet_id = pg_temp.id('a_floor') and label = '1'), %L)$q$,
  array['stranger', 'b_owner', 'a_plain', 'a_waiter', 'a_cook'], 'only the owner or the GM changes the tables', 'replace_table_token refuses');
-- The GM of Fort Town has no place at Fine Tunes; a cook of business A has none at business B.
select pg_temp.refused($q$select public.save_category(pg_temp.id('a_floor2'), pg_temp.id('a_gm'), null, 'Mains', 2, true)$q$,
  'only the owner or the GM changes the menu', 'a GM elsewhere in the business is refused at an outlet that isn''t theirs');
select pg_temp.refused($q$select public.set_dish_available(pg_temp.id('b_dish'), pg_temp.id('a_cook'), false)$q$,
  'only the owner, the GM or the kitchen marks a dish sold out', 'a cook can''t mark another business''s dish sold out');
create temp table before_sold_out as select rev, menu_rev from public.floor_settings where outlet_id = pg_temp.id('a_floor');
insert into answers values ('sold_out', public.set_dish_available(pg_temp.id('a_dish'), pg_temp.id('a_cook'), false));
select pg_temp.is('but the outlet''s own cook marks its dish sold out, and both the staff screens (stations, take-order) and the guest menus are pinged',
  (select concat_ws(' ', (not d.available)::text, (r->'pings' = jsonb_build_array('floor:' || f.live_key, 'menu:' || f.menu_key))::text,
                    (f.rev = b.rev + 1)::text, (f.menu_rev = b.menu_rev + 1)::text)
     from answers, public.dishes d, public.floor_settings f, before_sold_out b
    where k = 'sold_out' and d.id = pg_temp.id('a_dish') and f.outlet_id = d.outlet_id), 'true true true true');
-- An outlet that doesn't run tables: Bandra never did.
select pg_temp.refused($q$select public.save_floor_settings(pg_temp.id('a_bandra'), pg_temp.id('a_owner'), true, null, null, null)$q$,
  'this outlet doesn''t run tables', 'save_floor_settings refuses an outlet that doesn''t run tables');
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_bandra'), pg_temp.id('a_owner'), null, 'Grill', 'kitchen', 1, true)$q$,
  'this outlet doesn''t run tables', 'so does save_station');
select pg_temp.refused($q$select public.save_category(pg_temp.id('a_bandra'), pg_temp.id('a_owner'), null, 'Mains', 1, true)$q$,
  'this outlet doesn''t run tables', 'so does save_category');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_bandra'), pg_temp.id('a_owner'), null, '{}')$q$,
  'this outlet doesn''t run tables', 'so does save_dish');
select pg_temp.refused($q$select public.save_table(pg_temp.id('a_bandra'), pg_temp.id('a_owner'), null, '1', 2, 1, true)$q$,
  'this outlet doesn''t run tables', 'so does save_table');
-- Rows of another outlet.
select pg_temp.refused($q$select public.save_station(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('b_kitchen'), 'Kitchen', 'kitchen', 1, true)$q$,
  'that station isn''t at this outlet', 'save_station refuses another outlet''s station');
select pg_temp.refused($q$select public.save_category(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('b_cat'), 'Starters', 1, true)$q$,
  'that category isn''t on this menu', 'save_category refuses another outlet''s category');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('b_dish'), '{"price_kobo": 1000}')$q$,
  'that dish isn''t on this menu', 'save_dish refuses another outlet''s dish');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('b_cat'), 'name', 'Idli', 'price_kobo', 8000, 'prep_minutes', 5, 'station_id', pg_temp.id('a_kitchen')))$q$,
  'pick a category from this menu', 'a dish can''t go in another outlet''s category');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('a_dish'), jsonb_build_object('station_id', pg_temp.id('b_kitchen')))$q$,
  'pick a station from this outlet', 'nor to another outlet''s station');
select pg_temp.refused($q$select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_owner'), pg_temp.id('b_table'), '1', 2, 1, true)$q$,
  'that table isn''t at this outlet', 'save_table refuses another outlet''s table');

-- ---------------------------------------------------------------- switching to the POS report and back
-- Fine Tunes gets a dish and a table, its Kitchen is renamed, and it goes back to the POS report: its floor stays, its
-- functions refuse; back on the tables, nothing is made twice.
insert into ids values ('a2_cat', (public.save_category(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), null, 'Starters', 1, true)->>'id')::uuid, null);
insert into ids values ('a2_dish', (public.save_dish(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), null,
  jsonb_build_object('category_id', pg_temp.id('a2_cat'), 'name', 'Vada Pav', 'price_kobo', 6000, 'prep_minutes', 0))->>'id')::uuid, null);
insert into ids values ('a2_table', (public.save_table(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), null, '1', 2, 1, true)->>'id')::uuid, null);
select public.save_station(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), s.id, 'Hot kitchen', 'kitchen', 1, true)
from public.stations s where s.outlet_id = pg_temp.id('a_floor2') and s.kind = 'kitchen';
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'pos_report');
create function pg_temp.floor_of(p_outlet uuid) returns text language sql stable as $$
  select (select invoice_code from public.floor_settings where outlet_id = p_outlet) || ' '
         || (select string_agg(name, ',' order by sort) from public.stations where outlet_id = p_outlet) || ' '
         || (select count(*) from public.dishes where outlet_id = p_outlet) || ' ' || (select count(*) from public.dining_tables where outlet_id = p_outlet)
$$;
select pg_temp.is('an outlet switched back to the POS report keeps its floor rows', pg_temp.floor_of(pg_temp.id('a_floor2')), 'FI Hot kitchen,Bar 1 1');
select pg_temp.refused($q$select public.set_dish_available(pg_temp.id('a2_dish'), pg_temp.id('a_owner'), false)$q$,
  'this outlet doesn''t run tables', 'set_dish_available refuses a dish of an outlet that no longer runs tables');
select pg_temp.refused($q$select public.replace_table_token(pg_temp.id('a2_table'), pg_temp.id('a_owner'))$q$,
  'this outlet doesn''t run tables', 'and replace_table_token its table');
select pg_temp.refused($q$select public.save_dish(pg_temp.id('a_floor2'), pg_temp.id('a_owner'), pg_temp.id('a2_dish'), '{"price_kobo": 7000}')$q$,
  'this outlet doesn''t run tables', 'and save_dish its menu');
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('a_floor2'), 'sales_source', 'tables');
select pg_temp.is('switched to the tables again, it has the same floor: no second settings, no second Kitchen or Bar',
  (select count(*) from public.floor_settings where outlet_id = pg_temp.id('a_floor2')) || ' ' || pg_temp.floor_of(pg_temp.id('a_floor2')), '1 FI Hot kitchen,Bar 1 1');

-- ---------------------------------------------------------------- hand-made visits, as the floor's functions would make them
create function pg_temp.visit(p_outlet uuid, p_label text) returns uuid language plpgsql as $$
declare v uuid;
begin
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.visits (outlet_id, table_id, business_date, covers)
  values (p_outlet, (select id from public.dining_tables where outlet_id = p_outlet and label = p_label), '2026-12-20', 2) returning id into v;
  perform set_config('kanjo.writer', '', true);
  return v;
end $$;
-- A line of p_price on the visit with the status given, on an order of its own (waiting when the line waits).
create function pg_temp.line(p_visit uuid, p_price bigint, p_status text) returns bigint language plpgsql as $$
declare v public.visits%rowtype; o bigint; l bigint;
begin
  select * into v from public.visits where id = p_visit;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.table_orders (outlet_id, table_id, visit_id, source, status)
  values (v.outlet_id, v.table_id, v.id, 'staff', case when p_status = 'waiting' then 'waiting' else 'accepted' end) returning id into o;
  insert into public.table_order_lines (order_id, outlet_id, visit_id, dish_id, name, price_kobo, prep_minutes, status)
  values (o, v.outlet_id, v.id, (select id from public.dishes where outlet_id = v.outlet_id order by created_at, id limit 1), 'Test dish', p_price, 0, p_status)
  returning id into l;
  perform set_config('kanjo.writer', '', true);
  return l;
end $$;
-- A discount on the whole bill, or on one line when p_line is given; its outlet comes from the visit.
create function pg_temp.discount(p_visit uuid, p_amount bigint, p_status text, p_line bigint default null) returns void language plpgsql as $$
begin
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.bill_discounts (visit_id, line_id, amount_kobo, reason, requested_by, status)
  values (p_visit, p_line, p_amount, 'A regular guest', (select id from ids where k = 'a_gm'), p_status);
  perform set_config('kanjo.writer', '', true);
end $$;
-- A statement run the way the floor's functions run theirs (kanjo.writer raised).
create function pg_temp.as_fn(p_sql text) returns void language plpgsql as $$
begin
  perform set_config('kanjo.writer', 'fn', true);
  execute p_sql;
  perform set_config('kanjo.writer', '', true);
end $$;
create function pg_temp.bill(p_visit uuid) returns text language sql stable as $$
  select concat_ws(',', dishes_kobo, discounts_kobo, base_kobo, service_kobo, cgst_kobo, sgst_kobo, gst_kobo, total_kobo, rev) from public.bill_totals(p_visit)
$$;
create function pg_temp.rates(p_gst int, p_service int) returns void language sql as $$
  update public.businesses set gst_rate_bp = p_gst, service_charge_bp = p_service where id = (select id from ids where k = 'a')
$$;

-- Visit 1: two live dishes (₹320 served, ₹180 new) and three that don't count (cancelled, voided, an order still
-- waiting); an approved ₹50 discount, one still asked for and one refused. Visit 2: two dishes of ₹20.10. Visit 3: one
-- of ₹20.50. Visit 4: one of ₹40.05. Visit 5: ₹500 of dishes with a ₹600 discount. Visit 6: nothing yet.
insert into ids values ('v1', pg_temp.visit(pg_temp.id('a_floor'), '1'), null), ('v2', pg_temp.visit(pg_temp.id('a_floor'), '2'), null),
  ('v3', pg_temp.visit(pg_temp.id('a_floor'), '3'), null), ('v4', pg_temp.visit(pg_temp.id('a_floor'), '4'), null),
  ('v5', pg_temp.visit(pg_temp.id('a_floor'), '5'), null), ('v6', pg_temp.visit(pg_temp.id('a_floor'), '6'), null);
select pg_temp.line(pg_temp.id('v1'), 32000, 'served'), pg_temp.line(pg_temp.id('v1'), 18000, 'new'), pg_temp.line(pg_temp.id('v1'), 99999, 'cancelled'),
       pg_temp.line(pg_temp.id('v1'), 77777, 'voided'), pg_temp.line(pg_temp.id('v1'), 55555, 'waiting');
select pg_temp.discount(pg_temp.id('v1'), 5000, 'approved'), pg_temp.discount(pg_temp.id('v1'), 1000, 'requested'), pg_temp.discount(pg_temp.id('v1'), 2000, 'refused');
select pg_temp.line(pg_temp.id('v2'), 2010, 'ready'), pg_temp.line(pg_temp.id('v2'), 2010, 'preparing');
select pg_temp.line(pg_temp.id('v3'), 2050, 'served');
select pg_temp.line(pg_temp.id('v4'), 4005, 'served');
select pg_temp.line(pg_temp.id('v5'), 50000, 'served');
select pg_temp.discount(pg_temp.id('v5'), 60000, 'approved');
-- Visit 7: ₹300 served, ₹200 voided, ₹150 cancelled, ₹100 still waiting; approved discounts of ₹30 on the served line,
-- ₹40 on the voided one, ₹20 on the cancelled one, ₹15 on the waiting one and ₹10 on the whole bill, and ₹5 on the
-- served line still asked for.
insert into ids values ('v7', pg_temp.visit(pg_temp.id('a_floor'), '7'), null);
insert into ids values ('v7_served', null, pg_temp.line(pg_temp.id('v7'), 30000, 'served')::text),
  ('v7_voided', null, pg_temp.line(pg_temp.id('v7'), 20000, 'voided')::text),
  ('v7_cancelled', null, pg_temp.line(pg_temp.id('v7'), 15000, 'cancelled')::text),
  ('v7_waiting', null, pg_temp.line(pg_temp.id('v7'), 10000, 'waiting')::text);
select pg_temp.discount(pg_temp.id('v7'), 3000, 'approved', (select words::bigint from ids where k = 'v7_served')),
       pg_temp.discount(pg_temp.id('v7'), 4000, 'approved', (select words::bigint from ids where k = 'v7_voided')),
       pg_temp.discount(pg_temp.id('v7'), 2000, 'approved', (select words::bigint from ids where k = 'v7_cancelled')),
       pg_temp.discount(pg_temp.id('v7'), 1500, 'approved', (select words::bigint from ids where k = 'v7_waiting')),
       pg_temp.discount(pg_temp.id('v7'), 1000, 'approved'),
       pg_temp.discount(pg_temp.id('v7'), 500, 'requested', (select words::bigint from ids where k = 'v7_served'));
select set_config('kanjo.writer', 'fn', true);
update public.visits set rev = 3 where id = pg_temp.id('v1');
select set_config('kanjo.writer', '', true);

-- ---------------------------------------------------------------- the bill
-- Columns: dishes, discounts, base, service, CGST, SGST, GST, total, rev.
select pg_temp.rates(500, 0);
select pg_temp.is('5%, no service charge: only live dishes and approved discounts count (₹500 − ₹50, CGST and SGST 2.5% each)',
  pg_temp.bill(pg_temp.id('v1')), '50000,5000,45000,0,1125,1125,2250,47250,3');
select pg_temp.is('a discount on a line counts only while the line is live: not once it is voided or cancelled, nor while it waits (₹30 + ₹10 off ₹300)',
  pg_temp.bill(pg_temp.id('v7')), '30000,4000,26000,0,650,650,1300,27300,0');
select pg_temp.is('odd paise: CGST and SGST are each rounded half up (₹1.005 each makes ₹1.01 each, ₹2.02 in all, not ₹2.01)',
  pg_temp.bill(pg_temp.id('v2')), '4020,0,4020,0,101,101,202,4222,0');
select pg_temp.is('a discount larger than the dishes leaves a base of zero, and nothing on top',
  pg_temp.bill(pg_temp.id('v5')), '50000,60000,0,0,0,0,0,0,0');
select pg_temp.is('a visit with no dishes yet costs nothing', pg_temp.bill(pg_temp.id('v6')), '0,0,0,0,0,0,0,0,0');
select pg_temp.is('an unknown visit has no bill', (select count(*)::text from public.bill_totals(gen_random_uuid())), '0');
select pg_temp.rates(1800, 0);
select pg_temp.is('18%, no service charge: 9% each, ₹1.845 rounded half up to ₹1.85', pg_temp.bill(pg_temp.id('v3')), '2050,0,2050,0,185,185,370,2420,0');
select pg_temp.rates(1800, 1000);
select pg_temp.is('18% with a 10% service charge: GST is on the base and the service charge together',
  pg_temp.bill(pg_temp.id('v1')), '50000,5000,45000,4500,4455,4455,8910,58410,3');
select pg_temp.is('the service charge is rounded half up too (₹4.005 to ₹4.01), before the GST is worked out on it',
  pg_temp.bill(pg_temp.id('v4')), '4005,0,4005,401,397,397,794,5200,0');
select pg_temp.is('a base of zero has no service charge either', pg_temp.bill(pg_temp.id('v5')), '50000,60000,0,0,0,0,0,0,0');
select pg_temp.rates(500, 1000);
select pg_temp.is('5% with a 10% service charge', pg_temp.bill(pg_temp.id('v4')), '4005,0,4005,401,110,110,220,4626,0');
select pg_temp.rates(500, 0);

-- ---------------------------------------------------------------- the rest of the floor's rows, for both businesses
select set_config('kanjo.writer', 'fn', true);
insert into public.invoice_series (outlet_id, fy, next_seq) values (pg_temp.id('a_floor'), '2026-27', 2);
insert into public.visit_devices (device_id, table_id, visit_id, last_ip)
values (gen_random_uuid(), (select table_id from public.visits where id = pg_temp.id('v1')), pg_temp.id('v1'), '203.0.113.7');
insert into public.station_tickets (outlet_id, order_id, station_id, status)
select l.outlet_id, l.order_id, pg_temp.id('a_kitchen'), 'new' from public.table_order_lines l where l.visit_id = pg_temp.id('v1') and l.status = 'new';
insert into public.line_voids (line_id, visit_id, requested_by, reason, status)
select l.id, l.visit_id, pg_temp.id('a_waiter'), 'The guest changed their mind', 'approved' from public.table_order_lines l
where l.visit_id = pg_temp.id('v1') and l.status = 'voided';
insert into public.bill_payments (visit_id, outlet_id, method, amount_kobo, tip_kobo, tendered_kobo, change_kobo, taken_by, taken_at, payment_key)
values (pg_temp.id('v2'), pg_temp.id('a_floor'), 'cash', 4222, 100, 5000, 678, pg_temp.id('a_waiter'), public.kanjo_now(), gen_random_uuid());
select set_config('kanjo.writer', '', true);
insert into ids values ('vb', pg_temp.visit(pg_temp.id('b_outlet'), '1'), null);
select pg_temp.line(pg_temp.id('vb'), 15000, 'new');
select set_config('kanjo.writer', 'fn', true);
insert into public.invoice_series (outlet_id, fy) values (pg_temp.id('b_outlet'), '2026-27');
insert into public.visit_devices (device_id, table_id) values (gen_random_uuid(), pg_temp.id('b_table'));
insert into public.station_tickets (outlet_id, order_id, station_id)
select l.outlet_id, l.order_id, pg_temp.id('b_kitchen') from public.table_order_lines l where l.visit_id = pg_temp.id('vb');
insert into public.line_voids (line_id, visit_id, requested_by, reason)
select l.id, l.visit_id, pg_temp.id('b_waiter'), 'Sent to the wrong table' from public.table_order_lines l where l.visit_id = pg_temp.id('vb');
insert into public.bill_discounts (visit_id, amount_kobo, reason, requested_by) values (pg_temp.id('vb'), 1000, 'A regular guest', pg_temp.id('b_owner'));
insert into public.bill_payments (visit_id, outlet_id, method, amount_kobo, taken_by, taken_at, payment_key)
values (pg_temp.id('vb'), pg_temp.id('b_outlet'), 'upi_transfer', 15750, pg_temp.id('b_waiter'), public.kanjo_now(), gen_random_uuid());
select set_config('kanjo.writer', '', true);
select pg_temp.is('a void, a discount and a phone take their outlet from their visit or table when none is given',
  (select string_agg(distinct outlet_id::text, ',') from (select outlet_id from public.line_voids where visit_id = pg_temp.id('v1')
     union all select outlet_id from public.bill_discounts where visit_id = pg_temp.id('v1')
     union all select outlet_id from public.visit_devices where visit_id = pg_temp.id('v1')) x), pg_temp.id('a_floor')::text);

-- ---------------------------------------------------------------- who reads the floor
create temp table ft (rel text primary key, side text);
insert into ft values ('floor_settings', 'menu'), ('stations', 'menu'), ('menu_categories', 'menu'), ('dishes', 'menu'), ('dining_tables', 'menu'),
  ('visits', 'floor'), ('invoice_series', 'floor'), ('visit_devices', 'floor'), ('table_orders', 'floor'), ('station_tickets', 'floor'),
  ('table_order_lines', 'floor'), ('line_voids', 'floor'), ('bill_discounts', 'floor'), ('bill_payments', 'floor');
-- An outlet's rows in a table: all of them (as the database owner), or as that person signed in.
create function pg_temp.rows(p_rel text, p_outlet uuid, p_person uuid default null) returns bigint language plpgsql as $$
declare n bigint;
begin
  if p_person is not null then
    perform set_config('request.jwt.claim.sub', p_person::text, true);
    set local role authenticated;
  end if;
  execute format('select count(*) from public.%I where outlet_id = $1', p_rel) into n using p_outlet;
  if p_person is not null then
    reset role;
    perform set_config('request.jwt.claim.sub', '', true);
  end if;
  return n;
end $$;
-- The floor tables where what the person sees of the outlet isn't what they should: all its rows ('all'), the menu side
-- only ('menu'), or none ('none'). 'none' when every table is right.
create function pg_temp.off(p_who text, p_outlet uuid, p_want text) returns text language plpgsql as $$
declare r record; got bigint; want bigint; bad text[] := '{}';
begin
  for r in select rel, side from ft order by rel loop
    got := pg_temp.rows(r.rel, p_outlet, pg_temp.id(p_who));
    want := case when p_want = 'all' or (p_want = 'menu' and r.side = 'menu') then pg_temp.rows(r.rel, p_outlet) else 0 end;
    if got is distinct from want then bad := bad || (r.rel || ' ' || got || '/' || want); end if;
  end loop;
  return coalesce(nullif(array_to_string(bad, ', '), ''), 'none');
end $$;

select pg_temp.is('every floor table holds rows of both businesses for what follows',
  (select coalesce(string_agg(rel, ', ' order by rel), 'none') from ft where pg_temp.rows(rel, pg_temp.id('a_floor')) = 0 or pg_temp.rows(rel, pg_temp.id('b_outlet')) = 0), 'none');
select pg_temp.is('every floor table has row-level security on',
  (select coalesce(string_agg(ft.rel, ', ' order by ft.rel), 'none') from ft join pg_class c on c.relname = ft.rel and c.relnamespace = 'public'::regnamespace
    where not c.relrowsecurity), 'none');
select pg_temp.is('each has one policy, for reading only, for signed-in people',
  (select coalesce(string_agg(ft.rel, ', ' order by ft.rel), 'none') from ft
    where (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = ft.rel) <> 1
       or not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = ft.rel and p.cmd = 'SELECT' and p.roles = '{authenticated}')), 'none');
select pg_temp.is('signed-in people can''t insert, update or delete floor rows, and anyone without a sign-in can''t even read them',
  (select coalesce(string_agg(rel, ', ' order by rel), 'none') from ft
    where has_any_column_privilege('authenticated', 'public.' || rel, 'insert') or has_any_column_privilege('authenticated', 'public.' || rel, 'update')
       or has_table_privilege('authenticated', 'public.' || rel, 'delete') or has_table_privilege('authenticated', 'public.' || rel, 'truncate')
       or has_any_column_privilege('anon', 'public.' || rel, 'select')), 'none');
select pg_temp.is('business A''s owner reads all of the floor outlet''s rows, and none of business B''s',
  pg_temp.off('a_owner', pg_temp.id('a_floor'), 'all') || ' | ' || pg_temp.off('a_owner', pg_temp.id('b_outlet'), 'none'), 'none | none');
select pg_temp.is('so does its GM', pg_temp.off('a_gm', pg_temp.id('a_floor'), 'all') || ' | ' || pg_temp.off('a_gm', pg_temp.id('b_outlet'), 'none'), 'none | none');
select pg_temp.is('and its accountant', pg_temp.off('a_acct', pg_temp.id('a_floor'), 'all') || ' | ' || pg_temp.off('a_acct', pg_temp.id('b_outlet'), 'none'), 'none | none');
select pg_temp.is('and its waiter', pg_temp.off('a_waiter', pg_temp.id('a_floor'), 'all') || ' | ' || pg_temp.off('a_waiter', pg_temp.id('b_outlet'), 'none'), 'none | none');
select pg_temp.is('and its cook', pg_temp.off('a_cook', pg_temp.id('a_floor'), 'all') || ' | ' || pg_temp.off('a_cook', pg_temp.id('b_outlet'), 'none'), 'none | none');
select pg_temp.is('staff there who neither serve nor cook read the menu side only',
  pg_temp.off('a_plain', pg_temp.id('a_floor'), 'menu') || ' | ' || pg_temp.off('a_plain', pg_temp.id('b_outlet'), 'none'), 'none | none');
select pg_temp.is('a receiver at the business''s POS-report outlets reads none of the floor outlet''s rows',
  pg_temp.off('a_receiver', pg_temp.id('a_floor'), 'none'), 'none');
select pg_temp.is('the waiter reads nothing of a floor outlet they have no place at', pg_temp.off('a_waiter', pg_temp.id('a_floor2'), 'none'), 'none');
select pg_temp.is('business B''s owner reads B''s floor, and none of A''s',
  pg_temp.off('b_owner', pg_temp.id('b_outlet'), 'all') || ' | ' || pg_temp.off('b_owner', pg_temp.id('a_floor'), 'none'), 'none | none');
select pg_temp.is('someone with no place reads nothing of either',
  pg_temp.off('stranger', pg_temp.id('a_floor'), 'none') || ' | ' || pg_temp.off('stranger', pg_temp.id('b_outlet'), 'none'), 'none | none');
savepoint switched_off;
update public.memberships set ended_at = public.kanjo_now() - interval '1 minute' where person_id = pg_temp.id('a_waiter');
select pg_temp.is('a waiter whose place is switched off reads nothing', pg_temp.off('a_waiter', pg_temp.id('a_floor'), 'none'), 'none');
rollback to savepoint switched_off;

-- ---------------------------------------------------------------- the secret columns
-- Run a statement as a signed-in person.
create function pg_temp.as_person(p_who text, p_sql text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(p_who)::text, true);
  set local role authenticated;
  execute p_sql;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
end $$;
select pg_temp.is('no signed-in person may read the channel keys, the QR tokens or the guests'' IP addresses',
  concat_ws(',', has_column_privilege('authenticated', 'public.floor_settings', 'live_key', 'select'),
            has_column_privilege('authenticated', 'public.floor_settings', 'menu_key', 'select'),
            has_column_privilege('authenticated', 'public.dining_tables', 'token', 'select'),
            has_column_privilege('authenticated', 'public.visits', 'live_key', 'select'),
            has_column_privilege('authenticated', 'public.visit_devices', 'live_key', 'select'),
            has_column_privilege('authenticated', 'public.table_orders', 'ip', 'select'),
            has_column_privilege('authenticated', 'public.visit_devices', 'last_ip', 'select')), 'f,f,f,f,f,f,f');
select pg_temp.is('but they read the rest of those tables',
  concat_ws(',', has_column_privilege('authenticated', 'public.floor_settings', 'invoice_code', 'select'),
            has_column_privilege('authenticated', 'public.dining_tables', 'label', 'select'),
            has_column_privilege('authenticated', 'public.visits', 'total_kobo', 'select'),
            has_column_privilege('authenticated', 'public.visit_devices', 'visit_id', 'select'),
            has_column_privilege('authenticated', 'public.table_orders', 'status', 'select')), 't,t,t,t,t');
select pg_temp.refused($q$select pg_temp.as_person('a_owner', 'select live_key from public.floor_settings')$q$, 'permission denied%',
  'even the owner is refused the floor''s channel key');
select pg_temp.refused($q$select pg_temp.as_person('a_gm', 'select token from public.dining_tables')$q$, 'permission denied%',
  'the GM is refused the tables'' QR tokens');
select pg_temp.refused($q$select pg_temp.as_person('a_waiter', 'select live_key from public.visits')$q$, 'permission denied%',
  'the waiter is refused a visit''s channel key');
select pg_temp.refused($q$select pg_temp.as_person('a_waiter', 'select live_key from public.visit_devices')$q$, 'permission denied%',
  'and a phone''s');
select pg_temp.refused($q$select pg_temp.as_person('a_owner', 'select ip from public.table_orders')$q$, 'permission denied%',
  'even the owner is refused the IP address a guest ordered from');
select pg_temp.refused($q$select pg_temp.as_person('a_gm', 'select last_ip from public.visit_devices')$q$, 'permission denied%',
  'and a phone''s last IP address');
select pg_temp.refused($q$select pg_temp.as_person('a_owner', 'select * from public.dining_tables')$q$, 'permission denied%',
  'select * is refused too: screens name the columns they read');

-- ---------------------------------------------------------------- only the database functions write
select pg_temp.refused($q$update public.dishes set price_kobo = 100$q$, 'dishes change only through their database functions',
  'a dish can''t be changed directly');
select pg_temp.refused($q$insert into public.visits (outlet_id, table_id, business_date) select outlet_id, id, '2026-12-20' from public.dining_tables
  where outlet_id = pg_temp.id('a_floor') and label = '7'$q$, 'visits change only through their database functions', 'nor a visit opened');
select pg_temp.refused($q$delete from public.stations$q$, 'stations change only through their database functions', 'nor a station deleted');
select pg_temp.refused($q$truncate public.bill_payments$q$, 'bill_payments rows are kept as written: TRUNCATE refused', 'nor the payments emptied');
create function pg_temp.as_server(p_sql text) returns void language plpgsql as $$
begin
  set local role service_role;
  execute p_sql;
  reset role;
end $$;
select pg_temp.refused($q$select pg_temp.as_server('update public.floor_settings set guest_ordering = false')$q$,
  'floor settings change only through their database functions', 'not even with the server''s key');
select pg_temp.is('the floor functions are the server''s alone; the policies'' two helpers are for signed-in people too',
  (select coalesce(string_agg(f, ', ' order by f), 'none') from unnest(array[
     'public.save_floor_settings(uuid, uuid, boolean, text, text, text)', 'public.save_station(uuid, uuid, uuid, text, text, integer, boolean)',
     'public.save_category(uuid, uuid, uuid, text, integer, boolean)', 'public.save_dish(uuid, uuid, uuid, jsonb)',
     'public.set_dish_available(uuid, uuid, boolean)', 'public.save_table(uuid, uuid, uuid, text, integer, integer, boolean)',
     'public.replace_table_token(uuid, uuid)', 'public.bill_totals(uuid)', 'public.till_counted(uuid, date)', 'public.tables_day(uuid, timestamptz)',
     'public.invoice_fy(date)', 'public.floor_member(uuid, uuid, public.app_role[], text)', 'public.bump_floor(uuid)', 'public.bump_menu(uuid)']) f
    where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute') or not has_function_privilege('service_role', f, 'execute'))
  || ' ' || has_function_privilege('authenticated', 'public.viewer_floor_outlets()', 'execute') || ' ' || has_function_privilege('anon', 'public.viewer_outlets()', 'execute'),
  'none true false');

-- ---------------------------------------------------------------- the keys that hold
select pg_temp.refused($q$select pg_temp.visit(pg_temp.id('a_floor'), '1')$q$, '%visits_one_open_per_table%', 'a table has one open visit at a time');
select set_config('kanjo.writer', 'fn', true);
update public.visits set status = 'paid', invoice_fy = '2026-27', invoice_seq = 1, invoice_no = 'FTW/2026-27/1' where id = pg_temp.id('v2');
select set_config('kanjo.writer', '', true);
select pg_temp.refused($q$select pg_temp.as_fn('update public.visits set status = ''paid'', invoice_fy = ''2026-27'', invoice_seq = 1 where id = pg_temp.id(''v3'')')$q$,
  '%visits_invoice%', 'an invoice number is used once per outlet and year');
select pg_temp.refused($q$select pg_temp.as_fn('insert into public.table_order_lines (order_id, outlet_id, visit_id, dish_id, name, price_kobo, prep_minutes, status)
  select o.id, o.outlet_id, o.visit_id, pg_temp.id(''b_dish''), ''Masala Dosa'', 15000, 10, ''new'' from public.table_orders o where o.visit_id = pg_temp.id(''v1'') limit 1')$q$,
  '%violates foreign key constraint%', 'a line can''t carry another outlet''s dish');
select pg_temp.refused($q$select pg_temp.as_fn('insert into public.table_orders (outlet_id, table_id, visit_id, source, status)
  select v.outlet_id, t.id, v.id, ''staff'', ''accepted'' from public.visits v join public.dining_tables t on t.outlet_id = v.outlet_id and t.label = ''2''
  where v.id = pg_temp.id(''v1'')')$q$,
  '%table_orders_visit_id_table_id_fkey%', 'an order''s visit is the visit at the order''s own table');
select pg_temp.as_fn('insert into public.table_orders (outlet_id, table_id, source, status, device_id)
  select outlet_id, id, ''guest'', ''waiting'', gen_random_uuid() from public.dining_tables where outlet_id = pg_temp.id(''a_floor'') and label = ''8''');
select pg_temp.is('a guest''s order waiting with no visit yet still goes in',
  (select count(*)::text from public.table_orders o join public.dining_tables t on t.id = o.table_id
    where t.outlet_id = pg_temp.id('a_floor') and t.label = '8' and o.visit_id is null and o.source = 'guest' and o.status = 'waiting'), '1');
select pg_temp.refused($q$select pg_temp.as_fn('insert into public.bill_payments (visit_id, outlet_id, method, amount_kobo, tendered_kobo, taken_by, taken_at, payment_key)
  values (pg_temp.id(''v3''), pg_temp.id(''a_floor''), ''card'', 2420, 3000, pg_temp.id(''a_waiter''), now(), gen_random_uuid())')$q$,
  '%bill_payments_check%', 'only cash has an amount tendered and change');
select pg_temp.refused($q$select public.save_floor_settings(pg_temp.id('a_floor'), pg_temp.id('a_owner'), true, null, null, 'FT')$q$,
  'the invoice code can''t change once bills carry it', 'once a bill carries the invoice code, it stays');
select pg_temp.refused($q$select public.save_table(pg_temp.id('a_floor'), pg_temp.id('a_gm'), (select table_id from public.visits where id = pg_temp.id('v1')), '1', 4, 1, false)$q$,
  'this table has an open bill: settle it before switching the table off', 'a table with an open bill stays on');

-- ---------------------------------------------------------------- a new QR code
create temp table before_token as
select t.id, t.token, f.rev from public.dining_tables t join public.floor_settings f on f.outlet_id = t.outlet_id
where t.outlet_id = pg_temp.id('a_floor') and t.label = '8';
insert into answers values ('token', public.replace_table_token((select id from before_token), pg_temp.id('a_gm')));
select pg_temp.is('a new QR code: a new token of 22 characters, the old one answers nothing, the staff screens are pinged',
  (select concat_ws(' ', t.token <> b.token, t.token ~ '^[A-Za-z0-9_-]{22}$', (select count(*) from public.dining_tables where token = b.token),
                    f.rev = b.rev + 1, a.r->'pings' = jsonb_build_array('floor:' || f.live_key), a.r->>'id' = t.id::text)
     from before_token b join public.dining_tables t on t.id = b.id join public.floor_settings f on f.outlet_id = t.outlet_id, answers a where a.k = 'token'),
  't t 0 t t t');
select pg_temp.is('every change is in the audit log against the outlet and its business, without the token',
  (select string_agg(distinct action, ',' order by action) || ' ' || bool_and(business_id = pg_temp.id('a'))
          || ' ' || bool_and(position((select token from before_token) in detail::text) = 0)
     from public.audit_log where outlet_id = pg_temp.id('a_floor')
      and action in ('save_floor_settings', 'save_station', 'save_category', 'save_dish', 'set_dish_available', 'save_table', 'replace_table_token')),
  'replace_table_token,save_category,save_dish,save_floor_settings,save_station,save_table,set_dish_available true true');

-- ---------------------------------------------------------------- the day a table belongs to
select pg_temp.is('before the cash count, a table belongs to the day it opens on (from 06:00 India time)',
  concat_ws(',', public.tables_day(pg_temp.id('a_floor'), '2026-12-20 23:00+05:30'), public.tables_day(pg_temp.id('a_floor'), '2026-12-21 05:59+05:30'),
            public.tables_day(pg_temp.id('a_floor'), '2026-12-21 06:00+05:30')), '2026-12-20,2026-12-20,2026-12-21');
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, counted_kobo, counted_by, counted_at)
values (pg_temp.id('a_floor'), '2026-12-20', 0, pg_temp.id('a_gm'), public.kanjo_now());
select set_config('kanjo.writer', '', true);
select pg_temp.is('once the till is counted (not yet closed), the count is recorded but the day isn''t counted-and-closed',
  public.till_counted(pg_temp.id('a_floor'), '2026-12-20')::text || ',' || public.cash_counted(pg_temp.id('a_floor'), '2026-12-20'), 'true,true');
select pg_temp.is('after the count, a new table belongs to the next day, even before 06:00',
  public.tables_day(pg_temp.id('a_floor'), '2026-12-20 23:00+05:30') || ',' || public.tables_day(pg_temp.id('a_floor'), '2026-12-21 02:00+05:30'),
  '2026-12-21,2026-12-21');
select pg_temp.is('the count at one outlet moves no other outlet''s tables', public.tables_day(pg_temp.id('a_floor2'), '2026-12-20 23:00+05:30')::text, '2026-12-20');
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, counted_kobo, counted_by, counted_at)
select pg_temp.id('a_floor'), d::date, 0, pg_temp.id('a_gm'), public.kanjo_now() from generate_series(date '2026-12-21', date '2027-01-05', interval '1 day') d;
select set_config('kanjo.writer', '', true);
select pg_temp.is('it looks at most 14 days ahead, as the cash day does', public.tables_day(pg_temp.id('a_floor'), '2026-12-20 23:00+05:30')::text, '2027-01-03');

-- ---------------------------------------------------------------- the invoice year
select pg_temp.is('the financial year runs April to March',
  concat_ws(',', public.invoice_fy('2026-12-06'), public.invoice_fy('2027-03-31'), public.invoice_fy('2027-04-01'), public.invoice_fy('2099-06-01')),
  '2026-27,2026-27,2027-28,2099-00');

reset kanjo.test_clock;
rollback;
