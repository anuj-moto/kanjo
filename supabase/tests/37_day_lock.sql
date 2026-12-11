-- The day lock, set by the outlet: the owner or the GM picks the time days lock by themselves, or turns the automatic
-- lock off and locks each day by hand. A change applies from the day it is made, so it never reopens a locked day; the
-- owner's unlock relocks at the outlet's own time. Rolled back.
\set QUIET on
begin;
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
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;
create temp table nums (k text primary key, n bigint);
create function pg_temp.n(p_key text) returns bigint language sql stable as $$ select n from nums where k = p_key $$;

-- Business A is the seed's (owner …01, accountant …02, GM …03); the platform gives it an outlet for these tests.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002'), ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (day lock)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
set kanjo.test_clock = '2026-12-07 09:00+05:30';
insert into ids values ('o', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Day lock outlet'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('o'), pg_temp.id('a_owner'), 'gm', '{}');
create function pg_temp.open(p_date date) returns text language sql stable as $$ select public.day_accepts_entries(pg_temp.id('o'), p_date)::text $$;
create function pg_temp.locks(p_date date) returns text language sql stable as $$
  select coalesce(to_char(public.lock_instant(pg_temp.id('o'), p_date) at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), 'by hand') $$;

-- ---------------------------------------------------------------- with nothing set, 11:00 the next morning
select pg_temp.is('with no rule, a day locks at 11:00 the next morning', pg_temp.locks('2026-12-06'), '2026-12-07 11:00');
select pg_temp.is('the setting reads as automatic at 11:00', (select auto::text || ' ' || to_char(lock_time, 'HH24:MI') from public.day_lock_now(pg_temp.id('o'))), 'true 11:00');

-- ---------------------------------------------------------------- who sets it, and what times
select pg_temp.refused($q$select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_acct'), true, '09:00')$q$, '%only the owner or the GM%', 'the accountant doesn''t set the lock');
select pg_temp.refused($q$select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_gm'), true, '06:00')$q$, '%on the half hour%', 'not before 6:30 am');
select pg_temp.refused($q$select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_gm'), true, '09:15')$q$, '%on the half hour%', 'only on the half hour');
select pg_temp.refused($q$select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_gm'), null, '09:00')$q$, '%say whether%', 'on or off must be said');

-- The GM moves it to 9:30 at 09:00 on the 7th: it applies from the 7th's own day; the 6th keeps its 11:00.
select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_gm'), true, '09:30');
select pg_temp.is('the day it was set on locks at the new time', pg_temp.locks('2026-12-07'), '2026-12-08 09:30');
select pg_temp.is('the day before keeps the time it had', pg_temp.locks('2026-12-06'), '2026-12-07 11:00');
select pg_temp.is('so yesterday is still open at 09:00', pg_temp.open('2026-12-06'), 'true');
select pg_temp.is('the owner and the accountant are told, in words',
  (select string_agg(distinct n.body, ' | ') from public.notifications n where n.outlet_id = pg_temp.id('o') and n.title = 'Day lock changed'),
  (select public.person_name(pg_temp.id('a_gm'))) || ': days now lock by themselves at 9:30 am the next day, from ' || public.day_label('2026-12-07') || '.');
select pg_temp.is('the one who set it isn''t told',
  (select count(*)::text from public.notifications n where n.outlet_id = pg_temp.id('o') and n.title = 'Day lock changed' and n.person_id = pg_temp.id('a_gm')), '0');
select pg_temp.is('it is logged with what it was',
  (select detail->>'time' || ' was ' || (detail->'was'->>'time') from public.audit_log where action = 'day_lock' and outlet_id = pg_temp.id('o')), '09:30 was 11:00');
select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_gm'), true, '09:30');
select pg_temp.is('saving the same again changes nothing', (select count(*)::text from public.audit_log where action = 'day_lock' and outlet_id = pg_temp.id('o')), '1');
set kanjo.test_clock = '2026-12-08 09:29+05:30';
select pg_temp.is('the 7th is open at 09:29', pg_temp.open('2026-12-07'), 'true');
set kanjo.test_clock = '2026-12-08 09:30+05:30';
select pg_temp.is('and locked at 09:30', pg_temp.open('2026-12-07'), 'false');

-- Moving the time later never reopens a day that has locked.
select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_owner'), true, '14:00');
select pg_temp.is('the 7th stays locked after the time moves to 2 pm', pg_temp.open('2026-12-07'), 'false');
select pg_temp.is('the 8th locks at 2 pm on the 9th', pg_temp.locks('2026-12-08'), '2026-12-09 14:00');

-- ---------------------------------------------------------------- the unlock relocks at the outlet's own time
select pg_temp.is('unlocked at 09:30, the 7th stays open until 2 pm that day',
  to_char(public.unlock_business_day(pg_temp.id('o'), '2026-12-07', pg_temp.id('a_owner'), 'Late bill found') at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-08 14:00');
select pg_temp.is('it takes entries again', pg_temp.open('2026-12-07'), 'true');

-- ---------------------------------------------------------------- locking by hand
select pg_temp.refused($q$select public.lock_business_day(pg_temp.id('o'), '2026-12-07', pg_temp.id('a_acct'))$q$, '%only the owner or the GM%', 'the accountant doesn''t lock a day');
select pg_temp.refused($q$select public.lock_business_day(pg_temp.id('o'), '2026-12-09', pg_temp.id('a_gm'))$q$, '%hasn''t come%', 'not a day to come');
select pg_temp.refused($q$select public.lock_business_day(pg_temp.id('o'), '2026-12-08', pg_temp.id('a_gm'))$q$, '%close the day first%', 'today only once it is closed');
select public.lock_business_day(pg_temp.id('o'), '2026-12-07', pg_temp.id('a_gm'));
select pg_temp.is('the GM locks the reopened 7th; the unlock ends with it', pg_temp.open('2026-12-07'), 'false');
select pg_temp.refused($q$select public.lock_business_day(pg_temp.id('o'), '2026-12-07', pg_temp.id('a_gm'))$q$, '%already locked%', 'not twice');
select set_config('kanjo.writer', 'fn', true);
insert into public.day_closes (outlet_id, business_date, closed_at) values (pg_temp.id('o'), '2026-12-08', public.kanjo_now());
select set_config('kanjo.writer', '', true);
select public.lock_business_day(pg_temp.id('o'), '2026-12-08', pg_temp.id('a_owner'));
select pg_temp.is('today, once closed, can be locked early', pg_temp.open('2026-12-08'), 'false');

-- ---------------------------------------------------------------- the automatic lock off, and on again
set kanjo.test_clock = '2026-12-10 12:00+05:30';
select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_owner'), false, null);
select pg_temp.is('off keeps the time for later', (select auto::text || ' ' || to_char(lock_time, 'HH24:MI') from public.day_lock_now(pg_temp.id('o'))), 'false 14:00');
select pg_temp.is('days from the 10th lock by hand', pg_temp.locks('2026-12-10'), 'by hand');
select pg_temp.is('the 9th keeps its 2 pm', pg_temp.locks('2026-12-09'), '2026-12-10 14:00');
set kanjo.test_clock = '2026-12-14 16:00+05:30';
select pg_temp.is('four days on, the 10th still takes entries', pg_temp.open('2026-12-10'), 'true');
select pg_temp.is('the 9th locked by its own clock', pg_temp.open('2026-12-09'), 'false');
select public.lock_business_day(pg_temp.id('o'), '2026-12-10', pg_temp.id('a_gm'));
select pg_temp.is('until the GM locks it', pg_temp.open('2026-12-10'), 'false');
select pg_temp.is('unlocked while the lock is off, a day still relocks at the kept time',
  to_char(public.unlock_business_day(pg_temp.id('o'), '2026-12-10', pg_temp.id('a_owner'), 'Late bill found') at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-15 14:00');
-- Turned on again at 4 pm on the 14th, for 10:00: the days left open lock with the day before the 14th, which has passed.
select pg_temp.is('the 11th is open before the lock is turned on again', pg_temp.open('2026-12-11'), 'true');
select public.set_day_lock(pg_temp.id('o'), pg_temp.id('a_gm'), true, '10:00');
select pg_temp.is('the days left open lock when it is turned on again', pg_temp.open('2026-12-11') || ' ' || pg_temp.open('2026-12-13'), 'false false');
select pg_temp.is('the 14th locks at 10:00 on the 15th', pg_temp.locks('2026-12-14'), '2026-12-15 10:00');
select pg_temp.is('and is open now', pg_temp.open('2026-12-14'), 'true');

-- ---------------------------------------------------------------- another outlet is untouched
select pg_temp.is('another outlet keeps 11:00', to_char(public.lock_instant('22222222-2222-2222-2222-222222222222', '2026-12-14') at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-15 11:00');

reset kanjo.test_clock;
rollback;
