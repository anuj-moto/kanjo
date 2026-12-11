-- The owner adds an outlet: it exists, they own it from today (India's business day), and it's written to the audit log.
-- Nobody else may add one, and a name must be new and of a sensible length. Everything here is rolled back, so the
-- outlet never stays.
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

insert into added select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000001', '  Powai   Lake  ');
select pg_temp.is('the owner adds an outlet, its name tidied', (select name from public.outlets where id = (select id from added)), 'Powai Lake');
select pg_temp.is('they own it from today, India''s business day',
  (select role::text || ':' || (active_from = public.business_date_for(public.kanjo_now()))::text from public.memberships where outlet_id = (select id from added) and person_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'owner:true');
select pg_temp.is('nobody else is given a place there', (select count(*)::text from public.memberships where outlet_id = (select id from added)), '1');
select pg_temp.is('it is written to the audit log',
  (select count(*)::text from public.audit_log where action = 'add_outlet' and detail->>'outlet' = (select id::text from added)), '1');

select pg_temp.refused($$select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000001', 'powai lake')$$, 'there is already an outlet called%', 'a name already in use is refused, whatever its case');
select pg_temp.refused($$select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000001', ' K ')$$, 'give the outlet a name of 2 to 60 characters', 'a one-letter name is refused');
select pg_temp.refused($$select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000003', 'Thane West')$$, 'only the owner adds an outlet', 'the GM can''t add an outlet');
select pg_temp.refused($$select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000002', 'Thane West')$$, 'only the owner adds an outlet', 'the accountant can''t add an outlet');

set local role authenticated;
select pg_temp.refused($$select public.add_outlet('aaaaaaaa-0000-0000-0000-000000000001', 'Thane West')$$, 'permission denied%', 'a signed-in app user can''t call it directly');
reset role;
rollback;
