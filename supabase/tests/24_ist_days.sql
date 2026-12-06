-- India time. A business day turns at 06:00 India time (Asia/Kolkata, UTC+05:30, no daylight saving) and locks at
-- 11:00 the next morning; the owner's unlock lasts until the next 11:00. A place at an outlet counts only on its dates by
-- the India business date, until the minute it was ended, and only while the outlet's business is active.
-- Everything here is rolled back.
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

-- A fresh business (Slack off, as a new business starts) with one outlet, an owner and a GM, so nothing else is in the way.
create temp table w (business uuid, outlet uuid, owner uuid, gm uuid);
insert into w select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid();
insert into public.businesses (id, name) select business, 'India time business' from w;
insert into public.outlets (id, name, business_id) select outlet, 'India time outlet', business from w;
insert into public.people (id, display_name) select owner, 'Asha (owner)' from w union all select gm, 'Vikram (GM)' from w;
insert into public.memberships (person_id, outlet_id, role, duties, active_from) select owner, outlet, 'owner', '{}', date '2026-01-01' from w;
insert into public.memberships (person_id, outlet_id, role, duties, active_from) select gm, outlet, 'gm', '{}', date '2026-01-01' from w;

-- ---------------------------------------------------------------- the business day
select pg_temp.is('05:59 India time still belongs to the day before', public.business_date_for('2026-12-06 05:59+05:30')::text, '2026-12-05');
select pg_temp.is('06:00 India time starts the new day', public.business_date_for('2026-12-06 06:00+05:30')::text, '2026-12-06');
select pg_temp.is('a minute before midnight India time is the same day', public.business_date_for('2026-12-06 23:59+05:30')::text, '2026-12-06');
select pg_temp.is('midnight India time still belongs to the day before', public.business_date_for('2026-12-07 00:00+05:30')::text, '2026-12-06');
select pg_temp.is('the day follows India''s clock, not UTC''s: 00:45 UTC is 06:15 in India, a new day',
  public.business_date_for('2026-12-07 00:45+00')::text, '2026-12-07');
select pg_temp.is('and 00:15 UTC is 05:45 in India, still the day before', public.business_date_for('2026-12-07 00:15+00')::text, '2026-12-06');
set ki.test_clock = '2026-12-07 05:59+05:30';
select pg_temp.is('the database clock dates the same way', public.business_date_for(public.ki_now())::text, '2026-12-06');

-- ---------------------------------------------------------------- the lock
select pg_temp.is('a day locks at 11:00 India time the next morning',
  to_char(public.lock_instant('2026-12-06') at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-07 11:00');
select pg_temp.is('which is 05:30 UTC', to_char(public.lock_instant('2026-12-06') at time zone 'UTC', 'YYYY-MM-DD HH24:MI'), '2026-12-07 05:30');
set ki.test_clock = '2026-12-07 10:59+05:30';
select pg_temp.is('at 10:59 the next morning the day still takes entries',
  public.day_accepts_entries((select outlet from w), '2026-12-06')::text, 'true');
set ki.test_clock = '2026-12-07 11:00+05:30';
select pg_temp.is('at 11:00 India time it is locked', public.day_accepts_entries((select outlet from w), '2026-12-06')::text, 'false');

-- ---------------------------------------------------------------- an unlock lasts until the next 11:00
set ki.test_clock = '2026-12-08 14:00+05:30';
select pg_temp.refused($q$select public.unlock_business_day((select outlet from w), '2026-12-06', (select gm from w), 'Late bill found')$q$,
  '%only the owner%', 'the GM can''t unlock a day');
select pg_temp.is('unlocked in the afternoon, the day stays open until 11:00 India time the next morning',
  to_char(public.unlock_business_day((select outlet from w), '2026-12-06', (select owner from w), 'Late bill found in the office')
          at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-09 11:00');
select pg_temp.is('the day takes entries again', public.day_accepts_entries((select outlet from w), '2026-12-06')::text, 'true');
select pg_temp.is('the GM is told who reopened it and until when, in India time',
  (select string_agg(n.body, ' | ') from public.notifications n, w where n.outlet_id = w.outlet and n.person_id = w.gm and n.title like 'Day unlocked%'),
  'Asha reopened it until 11:00 am Wed 9 Dec: Late bill found in the office');
select pg_temp.is('this business has Slack off, so nothing waits for Slack',
  (select count(*)::text from public.slack_outbox s, w where s.outlet_id = w.outlet), '0');
select pg_temp.is('the unlock is logged against its business and outlet',
  (select string_agg((a.business_id = w.business)::text || ',' || (a.outlet_id = w.outlet)::text, ' ')
     from public.audit_log a, w where a.action = 'unlock_day' and a.actor = w.owner), 'true,true');
set ki.test_clock = '2026-12-09 10:59+05:30';
select pg_temp.is('still open at 10:59', public.day_accepts_entries((select outlet from w), '2026-12-06')::text, 'true');
set ki.test_clock = '2026-12-09 11:00+05:30';
select pg_temp.is('and locked again by itself at 11:00', public.day_accepts_entries((select outlet from w), '2026-12-06')::text, 'false');

-- An unlock before 11:00 lasts only until 11:00 that same morning; yesterday is still open then and needs none.
set ki.test_clock = '2026-12-10 09:30+05:30';
select pg_temp.refused($q$select public.unlock_business_day((select outlet from w), '2026-12-09', (select owner from w), 'Late bill found')$q$,
  '%isn''t locked%', 'at 09:30 yesterday still takes entries, so it needs no unlock');
select pg_temp.is('unlocked at 09:30, an older day stays open only until 11:00 that morning',
  to_char(public.unlock_business_day((select outlet from w), '2026-12-07', (select owner from w), 'Supplier bill came late')
          at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-10 11:00');

-- ---------------------------------------------------------------- a place counts on its India dates
set ki.test_clock = '2026-12-08 05:59+05:30';
select pg_temp.is('a place starting on the 8th doesn''t count at 05:59 India time',
  public.membership_live((select outlet from w), '2026-12-08', null, null)::text, 'false');
select pg_temp.is('a place ending on the 7th still counts at 05:59 on the 8th',
  public.membership_live((select outlet from w), '2026-01-01', '2026-12-07', null)::text, 'true');
set ki.test_clock = '2026-12-08 06:00+05:30';
select pg_temp.is('it counts from 06:00, when the 8th begins',
  public.membership_live((select outlet from w), '2026-12-08', null, null)::text, 'true');
select pg_temp.is('and the one that ended on the 7th stops then',
  public.membership_live((select outlet from w), '2026-01-01', '2026-12-07', null)::text, 'false');
select pg_temp.is('a place switched off at 06:30 counts until then',
  public.membership_live((select outlet from w), '2026-01-01', null, '2026-12-08 06:30+05:30')::text, 'true');
set ki.test_clock = '2026-12-08 06:30+05:30';
select pg_temp.is('and not from that minute',
  public.membership_live((select outlet from w), '2026-01-01', null, '2026-12-08 06:30+05:30')::text, 'false');
select pg_temp.is('a place at an outlet that doesn''t exist never counts',
  public.membership_live(gen_random_uuid(), '2026-01-01', null, null)::text, 'false');

-- ---------------------------------------------------------------- a suspended business
-- At noon on the 10th the 8th is locked (since 11:00 on the 9th), so only the owner could open it.
set ki.test_clock = '2026-12-10 12:00+05:30';
select pg_temp.is('at noon on the 10th, the 8th is locked', public.day_accepts_entries((select outlet from w), '2026-12-08')::text, 'false');
update public.businesses set status = 'suspended', suspended_at = public.ki_now(), suspended_reason = 'Unpaid'
where id = (select business from w);
select pg_temp.is('while its business is suspended, no place at its outlets counts',
  public.membership_live((select outlet from w), '2026-01-01', null, null)::text, 'false');
select pg_temp.is('so the owner holds no role there',
  public.member_has_role((select outlet from w), (select owner from w), array['owner']::public.app_role[])::text, 'false');
select pg_temp.refused($q$select public.unlock_business_day((select outlet from w), '2026-12-08', (select owner from w), 'Another late bill')$q$,
  '%only the owner%', 'and can''t unlock the locked day');
select pg_temp.is('it stays locked', public.day_accepts_entries((select outlet from w), '2026-12-08')::text, 'false');
select pg_temp.is('places at another business''s outlets still count',
  public.membership_live('22222222-2222-2222-2222-222222222222', '2026-01-01', null, null)::text, 'true');
update public.businesses set status = 'active', suspended_at = null, suspended_reason = null where id = (select business from w);
select pg_temp.is('active again, the owner''s place counts again',
  public.member_has_role((select outlet from w), (select owner from w), array['owner']::public.app_role[])::text, 'true');
select pg_temp.is('and the owner can unlock the 8th, until 11:00 the next morning',
  to_char(public.unlock_business_day((select outlet from w), '2026-12-08', (select owner from w), 'Another late bill')
          at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '2026-12-11 11:00');

reset ki.test_clock;
rollback;
