-- People belong to one business. No path gives one person places in two businesses; an owner acts only on their own
-- business's people; a phone number or email someone else has is refused, naming that person only when they are in the
-- same business; outlet names and POS names are unique within a business, not across businesses; and one person who
-- holds both the owner's and the accountant's roles can't bring new limits into force alone. Everything here is rolled
-- back.
\set QUIET on
begin;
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
set kanjo.test_clock = '2026-12-20 10:00+05:30';
create temp table pt (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from pt where k = p_key $$;
-- How many businesses a person's places span (0 for none).
create function pg_temp.businesses_of(p_person uuid) returns text language sql stable as $$
  select count(distinct o.business_id)::text from public.memberships m join public.outlets o on o.id = m.outlet_id where m.person_id = p_person
$$;

-- Business A is the seed's: its owner (…01) has outlets 1111 and 2222, its receiver (…04) works at both. Business B is
-- made the way the platform makes one, with an owner and a receiver of its own.
insert into pt values ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'), ('a_receiver', 'aaaaaaaa-0000-0000-0000-000000000004'),
  ('a_outlet', '11111111-1111-1111-1111-111111111111'), ('a_outlet2', '22222222-2222-2222-2222-222222222222'), ('admin', gen_random_uuid());
insert into public.people (id, display_name, phone) select id, 'Platform admin', '+919822200099' from pt where k = 'admin';
insert into public.platform_admins (person_id) select id from pt where k = 'admin';
create temp table made as
select public.create_business(pg_temp.id('admin'), 'Tapri Corner Cafe', '{"state": "Karnataka"}', 'Indiranagar', 'Neha Iyer', '+919822200001', '640217') as j;
insert into pt select 'b', (j->>'business_id')::uuid from made union all select 'b_outlet', (j->>'outlet_id')::uuid from made
  union all select 'b_owner', (j->>'owner_id')::uuid from made;
insert into pt values ('b_staff', public.add_person(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), 'Arjun Menon', 'staff', '{receiving}', 'Arjun@Tapri.in', '+919822200002'));
insert into pt values ('a_staff', public.add_person(pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'Divya Kulkarni', 'staff', '{}', 'divya@saffron.in', '+919822200010'));

-- ---------------------------------------------------------------- no path gives a place in a second business
select pg_temp.refused($q$select public.set_access(pg_temp.id('b_staff'), pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'staff', '{receiving}')$q$,
  'that person isn''t part of this business', 'an owner can''t give another business''s person a place at their outlet');
select pg_temp.refused($q$select public.set_access(pg_temp.id('a_receiver'), pg_temp.id('b_outlet'), pg_temp.id('b_owner'), 'gm', '{}')$q$,
  'that person isn''t part of this business', 'nor the other way round');
select pg_temp.refused($q$select public.set_access(pg_temp.id('a_receiver'), pg_temp.id('b_outlet'), pg_temp.id('a_owner'), 'staff', '{}')$q$,
  'only the owner manages people', 'nor at an outlet that isn''t theirs');
select pg_temp.refused($q$select public.switch_on(pg_temp.id('a_outlet'), pg_temp.id('b_staff'), pg_temp.id('a_owner'), 'Joining us')$q$,
  'that person isn''t part of this business', 'switching on another business''s person is refused');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{}', 'Fort', 'Divya Kulkarni', '+919822200010', '640217')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'a new business can''t take an owner who already works somewhere');
select pg_temp.refused($q$select public.add_person(pg_temp.id('b_outlet'), pg_temp.id('b_owner'), 'Divya K', 'staff', '{}', null, '+919822200010')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'nor can another business add them again by their phone number');
select pg_temp.refused($q$insert into public.memberships (person_id, outlet_id, role) values (pg_temp.id('a_staff'), pg_temp.id('b_outlet'), 'staff')$q$,
  'a person works for one business only', 'and no other way gives them a place there');
select pg_temp.refused($q$update public.memberships set outlet_id = pg_temp.id('b_outlet') where person_id = pg_temp.id('a_staff')$q$,
  'a person works for one business only', 'nor moving their place');
select pg_temp.refused($q$update public.outlets set business_id = pg_temp.id('b') where id = pg_temp.id('a_outlet2')$q$,
  'an outlet stays with its business', 'nor moving an outlet to another business');
select pg_temp.is('each person''s places are in one business',
  pg_temp.businesses_of(pg_temp.id('a_staff')) || ',' || pg_temp.businesses_of(pg_temp.id('b_staff')) || ',' || pg_temp.businesses_of(pg_temp.id('a_receiver'))
  || ',' || pg_temp.businesses_of(pg_temp.id('b_owner')), '1,1,1,1');
select pg_temp.is('and across the whole database nobody has places in two',
  (select count(*)::text from (select m.person_id from public.memberships m join public.outlets o on o.id = m.outlet_id
                               group by m.person_id having count(distinct o.business_id) > 1) x), '0');
-- Within its own business a person still gets more places: a second outlet, a new role.
select public.set_access(pg_temp.id('a_staff'), pg_temp.id('a_outlet2'), pg_temp.id('a_owner'), 'staff', '{ordering}');
select pg_temp.is('an owner gives their own person a place at their second outlet',
  (select string_agg(role || ':' || array_to_string(duties, '+'), ',') from public.memberships where person_id = pg_temp.id('a_staff') and outlet_id = pg_temp.id('a_outlet2')),
  'staff:ordering+receiving');

-- ---------------------------------------------------------------- an owner acts only on their own business's people
select pg_temp.refused($q$select public.assert_manages(pg_temp.id('b_staff'), pg_temp.id('a_owner'))$q$,
  'that person isn''t part of this business', 'an owner doesn''t manage another business''s accounts');
select pg_temp.refused($q$select public.assert_manages(pg_temp.id('a_receiver'), pg_temp.id('b_owner'))$q$,
  'that person isn''t part of this business', 'whichever business they own');
select pg_temp.refused($q$select public.set_pin(pg_temp.id('b_staff'), pg_temp.id('a_owner'), '482913')$q$,
  'that person isn''t part of this business', 'so they can''t set the PIN of another business''s person');
select pg_temp.refused($q$select public.update_person(pg_temp.id('b_staff'), pg_temp.id('a_owner'), 'Arjun', null, null)$q$,
  'that person isn''t part of this business', 'nor edit their account');
select pg_temp.refused($q$select public.sign_out_everywhere(pg_temp.id('b_staff'), pg_temp.id('a_owner'))$q$,
  'that person isn''t part of this business', 'nor sign them out everywhere');
select pg_temp.refused($q$select public.set_duties(pg_temp.id('a_outlet'), pg_temp.id('b_staff'), pg_temp.id('a_owner'), '{ordering}')$q$,
  'that person isn''t part of this business', 'nor change their duties');
select pg_temp.refused($q$select public.assert_manages(pg_temp.id('admin'), pg_temp.id('a_owner'))$q$,
  'that person isn''t part of this business', 'nor touch a platform admin''s account');
select pg_temp.is('none of it changed them',
  (select session_version || ',' || (pin_hash is null) || ',' || display_name from public.people where id = pg_temp.id('b_staff')), '1,true,Arjun Menon');
select public.assert_manages(pg_temp.id('a_staff'), pg_temp.id('a_owner'));
select public.assert_manages(pg_temp.id('b_staff'), pg_temp.id('b_owner'));
select public.set_pin(pg_temp.id('b_staff'), pg_temp.id('b_owner'), '482913');
select pg_temp.is('each owner still manages their own business''s people',
  (select (pin_hash is not null)::text || ',' || pin_temporary from public.people where id = pg_temp.id('b_staff')), 'true,true');
select public.update_person(pg_temp.id('b_staff'), pg_temp.id('b_staff'), 'Arjun Menon', 'arjun@tapri.in', '+919822200002');
select pg_temp.is('and everyone keeps their own details up to date', (select display_name from public.people where id = pg_temp.id('b_staff')), 'Arjun Menon');

-- ---------------------------------------------------------------- phone numbers and emails
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{}', null, '+919822200002')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'another business''s phone number is refused, naming nobody and no business');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{}', 'ARJUN@tapri.in', null)$q$,
  'That email can''t be used for a new account. Check it or use another', 'and so is another business''s email, whatever its case');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{}', null, '+919822200099')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'and a platform admin''s');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet2'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{}', null, '+919822200010')$q$,
  'Divya Kulkarni already uses that phone number', 'a phone number someone in this business has: the refusal names them');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet2'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{}', 'Divya@Saffron.in', null)$q$,
  'Divya Kulkarni already uses that email address', 'and an email someone in this business has');
select pg_temp.refused($q$select public.update_person(pg_temp.id('a_receiver'), pg_temp.id('a_owner'), 'Ravi Kumar', null, '+919822200002')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'editing an account to another business''s phone number is refused the same way');
select pg_temp.refused($q$select public.update_person(pg_temp.id('a_receiver'), pg_temp.id('a_owner'), 'Ravi Kumar', null, '+919822200010')$q$,
  'Divya Kulkarni already uses that phone number', 'and to a colleague''s, naming them');
select pg_temp.refused($q$select public.update_person(pg_temp.id('b_owner'), pg_temp.id('b_owner'), 'Neha Iyer', 'divya@saffron.in', null)$q$,
  'That email can''t be used for a new account. Check it or use another', 'an owner editing their own email to another business''s gets the same');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{}', null, '98222 00011')$q$,
  'give the phone number with its country code', 'a phone number needs its country code');
select pg_temp.refused($q$select public.add_person(pg_temp.id('a_outlet'), pg_temp.id('a_owner'), 'Kiran Rao', 'staff', '{cooking}', null, null)$q$,
  'unknown duty', 'duties are the known ones only');
select pg_temp.is('the known duties', array_to_string(public.known_duties(), ','), 'receiving,ordering,kitchen,service');

-- ---------------------------------------------------------------- outlet names and POS names, per business
insert into pt values ('b_outlet2', public.add_outlet(pg_temp.id('b_owner'), (select name from public.outlets where id = '11111111-1111-1111-1111-111111111111')));
select pg_temp.is('a business may name an outlet like another business''s',
  (select (business_id = pg_temp.id('b'))::text from public.outlets where id = pg_temp.id('b_outlet2')), 'true');
select pg_temp.is('and it is the owner''s from today', (select role || ':' || active_from from public.memberships where outlet_id = pg_temp.id('b_outlet2')), 'owner:2026-12-20');
select pg_temp.refused($q$select public.add_outlet(pg_temp.id('b_owner'), 'INDIRANAGAR')$q$,
  'there is already an outlet called Indiranagar', 'but not like one of its own, whatever the case');
insert into pt values ('a_outlet3', public.add_outlet(pg_temp.id('a_owner'), 'Indiranagar'));
select pg_temp.is('another business''s outlet name is no clash, so nothing names it', (select name from public.outlets where id = pg_temp.id('a_outlet3')), 'Indiranagar');
select public.set_outlet_details(pg_temp.id('a_owner'), pg_temp.id('a_outlet'), '{"pos_tag": "MAIN COUNTER"}');
select public.set_outlet_details(pg_temp.id('b_owner'), pg_temp.id('b_outlet'), '{"pos_tag": "Main Counter"}');
select pg_temp.is('two businesses may use the same name on their POS reports',
  (select count(distinct business_id)::text from public.outlets where lower(pos_tag) = 'main counter'), '2');
select pg_temp.refused($q$select public.set_outlet_details(pg_temp.id('b_owner'), pg_temp.id('b_outlet2'), '{"pos_tag": "main  counter"}')$q$,
  'another outlet already uses that name on its POS report', 'two outlets of one business may not, and the refusal names neither');

-- ---------------------------------------------------------------- limits need two different people
-- One person holding both roles (the seed of an older database could have them) signs alone.
insert into public.memberships (person_id, outlet_id, role, active_from) values (pg_temp.id('b_owner'), pg_temp.id('b_outlet'), 'accountant', date '2026-12-01');
select public.propose_policy(pg_temp.id('b_owner'), 'policy-1.1', public.default_policy_body() || '{"cashTolerance": 100000}', '2026-12-20', 'Tighter tills');
select pg_temp.is('the owner who is also the accountant can''t bring new limits into force alone',
  (public.policy_in_force(pg_temp.id('b'), '2026-12-20')).version || ',' || public.policy_value(pg_temp.id('b_outlet'), 'cashTolerance'), 'policy-1.0,50000');
select pg_temp.refused($q$select public.sign_policy('policy-1.1', pg_temp.id('b_owner'))$q$, 'you have already signed this version', 'nor by signing twice');
select public.set_access(pg_temp.id('b_staff'), pg_temp.id('b_outlet'), pg_temp.id('b_owner'), 'accountant', '{}');
select public.sign_policy('policy-1.1', pg_temp.id('b_staff'));
select pg_temp.is('signed by a second person, an accountant, the new limits are in force',
  (public.policy_in_force(pg_temp.id('b'), '2026-12-20')).version || ',' || public.policy_value(pg_temp.id('b_outlet'), 'cashTolerance'), 'policy-1.1,100000');
select pg_temp.is('and the other business''s limits are untouched',
  (select count(*)::text from public.policies where business_id = 'cccccccc-0000-0000-0000-000000000001' and note = 'Tighter tills'), '0');

reset kanjo.test_clock;
rollback;
