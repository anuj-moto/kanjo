-- The owner's admin: accounts with an email, roles changed per outlet, signing someone out everywhere, and the activity
-- timeline that only the owner reads.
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
drop table if exists t;
create temp table t (name text primary key, id uuid);

insert into t values ('ritu', public.add_person('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'Ritu Bhat', 'staff', '{receiving}', 'Ritu@Example.in', '+919830001111'));
select pg_temp.is('the account keeps its email, written the same way every time', (select email from public.people where id = (select id from t where name = 'ritu')), 'ritu@example.in');
select pg_temp.refused($q$select public.add_person('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'Ritu Two', 'staff', '{}', 'ritu@example.in', null)$q$,
  '%already uses that email%', 'two accounts can''t share an email');
select pg_temp.refused($q$select public.update_person((select id from t where name = 'ritu'), 'aaaaaaaa-0000-0000-0000-000000000003', 'Ritu', null, null)$q$,
  '%only the owner%', 'the GM doesn''t edit accounts');
select public.update_person('aaaaaaaa-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000003', 'GM', 'gm@example.in', null);
select pg_temp.is('anyone can keep their own details up to date', (select email from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000003'), 'gm@example.in');

select public.set_access((select id from t where name = 'ritu'), '22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'gm', '{}');
select pg_temp.is('a role change ends the old role at once and starts the new one',
  public.can_receive('22222222-2222-2222-2222-222222222222', (select id from t where name = 'ritu'))::text || ',' ||
  public.member_has_role('22222222-2222-2222-2222-222222222222', (select id from t where name = 'ritu'), array['staff']::public.app_role[]), 'true,false');
select pg_temp.refused($q$select public.set_access('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'gm', '{}')$q$,
  '%your own role%', 'the owner can''t change their own role');

select public.sign_out_everywhere((select id from t where name = 'ritu'), 'aaaaaaaa-0000-0000-0000-000000000001');
select pg_temp.is('signing out everywhere raises the session version', (select session_version::text from public.people where id = (select id from t where name = 'ritu')), '2');

select public.log_sign_in('aaaaaaaa-0000-0000-0000-000000000004', 'dev');
select pg_temp.is('the owner sees sign-ins and account changes in the activity',
  (select count(*) filter (where title = 'Signed in')::text || ',' || (count(*) filter (where title = 'Added a person') > 0)
   from public.activity_feed('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', null, now() - interval '1 day', 500)), '1,true');
select pg_temp.refused($q$select * from public.activity_feed('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003')$q$,
  '%only the owner%', 'the GM can''t read everyone''s activity');
