-- Signing in with a phone number and a PIN: kept only as a hash, five wrong PINs lock the account, a temporary PIN
-- from the owner ends the person's sessions, and signing in says which business the person works for (the platform
-- console makes businesses now, so there is no first-owner set-up any more).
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

update public.people set phone = '+919800000104' where id = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.refused($q$select public.set_pin('aaaaaaaa-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000003', '482913')$q$, '%only the owner%', 'the GM can''t set someone''s PIN');
select pg_temp.refused($q$select public.set_pin('aaaaaaaa-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', '123456')$q$, '%easy to guess%', 'an easy PIN is refused');
select public.set_pin('aaaaaaaa-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', '482913', true);
select pg_temp.is('the PIN is kept only as a bcrypt hash', (select (pin_hash like '$2a$10$%' and pin_hash not like '%482913%')::text from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000004'), 'true');
select pg_temp.is('the right PIN signs in, and says it is temporary',
  (select (r->>'ok') || ',' || (r->>'temporary') from (select public.sign_in_with_pin('+919800000104', '482913') r) x), 'true,true');
select pg_temp.is('an unknown number and a wrong PIN get the same answer',
  public.sign_in_with_pin('+919899999999', '482913')->>'reason' || ',' || (public.sign_in_with_pin('+919800000104', '000001')->>'reason'), 'wrong,wrong');
do $$ begin for i in 1..3 loop perform public.sign_in_with_pin('+919800000104', '000001'); end loop; end $$;
select pg_temp.is('the fifth wrong PIN locks the account', public.sign_in_with_pin('+919800000104', '000001')->>'reason', 'locked');
select pg_temp.is('while locked, even the right PIN waits', public.sign_in_with_pin('+919800000104', '482913')->>'reason', 'locked');
select pg_temp.is('the owner is told', (select count(*)::text from public.notifications where person_id = 'aaaaaaaa-0000-0000-0000-000000000001' and title = 'Account locked') , '2');
select public.set_pin('aaaaaaaa-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', '592047', true);
select pg_temp.is('a new PIN from the owner lifts the lock and ends their open sessions',
  (public.sign_in_with_pin('+919800000104', '592047')->>'ok') || ',' || ((select session_version from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000004') > 1), 'true,true');
select pg_temp.refused($q$select public.change_pin('aaaaaaaa-0000-0000-0000-000000000004', '000000', '730261')$q$, '%current PIN is wrong%', 'changing a PIN needs the current one');
select public.change_pin('aaaaaaaa-0000-0000-0000-000000000004', '592047', '730261');
select pg_temp.is('their own PIN is no longer temporary', (select pin_temporary::text from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000004'), 'false');
select pg_temp.is('signing in says which business the person works for',
  public.sign_in_with_pin('+919800000104', '730261')->>'business_id', 'cccccccc-0000-0000-0000-000000000001');
select pg_temp.is('there is no first-owner set-up any more: the platform console makes businesses',
  coalesce(to_regprocedure('public.bootstrap_owner(text, text, text, text)')::text, 'gone'), 'gone');
