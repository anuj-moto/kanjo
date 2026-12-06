-- An outlet's details: the owner sets them (tidied, blanks cleared), every field is checked in plain words, nobody else may
-- set them, and an outlet added with a wrong detail isn't added at all. Everything here is rolled back.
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
create temp table added (id uuid);

-- The owner adds an outlet with its details in one go.
insert into added select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000001', 'Powai Lake', jsonb_build_object(
  'kind', 'restaurant', 'address', '  12  Hiranandani Gardens ', 'city', 'Powai, Mumbai', 'phone', '+912240001234',
  'email', ' Powai@Example.IN ', 'hours', 'Every day, 11:00 to 23:00', 'seats', '80', 'tax_id', ' tin-123 '));
select pg_temp.is('an outlet is added with its details, tidied',
  (select concat_ws('|', kind, address, city, phone, email, hours, seats, tax_id) from public.outlets where id = (select id from added)),
  'restaurant|12 Hiranandani Gardens|Powai, Mumbai|+912240001234|powai@example.in|Every day, 11:00 to 23:00|80|TIN-123');

-- A blank field clears it; the rest stay as sent.
select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), jsonb_build_object('kind', 'bar', 'city', 'Powai West, Mumbai', 'seats', '', 'email', ''));
select pg_temp.is('the owner changes them, a blank clearing a field',
  (select concat_ws('|', kind, coalesce(address, '-'), city, coalesce(seats::text, '-'), coalesce(email, '-')) from public.outlets where id = (select id from added)),
  'bar|-|Powai West, Mumbai|-|-');
select pg_temp.is('each change is written to the audit log',
  (select count(*)::text from public.audit_log where action = 'outlet_details' and detail->>'outlet' = (select id::text from added)), '2');

-- Every field is checked.
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), '{"kind":"nightclub"}')$$, 'pick restaurant, bar, lounge or cafe', 'an unknown kind of place is refused');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), '{"phone":"022 4000 1234"}')$$, 'give the phone number with its country code', 'a phone number without its country code is refused');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), '{"email":"powai at example"}')$$, 'the email address looks wrong', 'an email that isn''t one is refused');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), '{"seats":"0"}')$$, 'seats are a number from 1 to 5,000', 'no seats is refused');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), '{"seats":"eighty"}')$$, 'seats are a number from 1 to 5,000', 'seats in words are refused');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), jsonb_build_object('address', repeat('a', 201)))$$, 'keep the address under 200 characters', 'a very long address is refused');

-- Nobody else may set them, and a bad detail stops the outlet being added at all.
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', '{"city":"Mumbai"}')$$, 'only the owner changes an outlet''s details', 'the GM can''t change an outlet''s details');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '{"city":"Mumbai"}')$$, 'only the owner changes an outlet''s details', 'the accountant can''t change an outlet''s details');
select pg_temp.refused($$select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000001', 'Thane West', '{"seats":"lots"}')$$, 'seats are a number from 1 to 5,000', 'an outlet with a wrong detail is refused');
select pg_temp.is('and is not added at all', (select count(*)::text from public.outlets where name = 'Thane West'), '0');

set local role authenticated;
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', (select id from added), '{}')$$, 'permission denied%', 'a signed-in app user can''t call it directly');
reset role;
rollback;
