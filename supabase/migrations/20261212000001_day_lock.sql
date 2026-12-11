-- The day lock, set by each outlet. Until now every business day locked by the clock at 11:00 India time the next
-- morning. The owner and the GM now choose: lock automatically at a time they pick, or not by the clock at all, in which
-- case a day stays open until one of them locks it by hand. They can also lock a finished day early.
--
-- A change applies from the business day it is made on. Days before it keep the rule they had, so changing the setting
-- never reopens a day that has locked: that still takes the owner's unlock, with a written reason.
create table public.day_lock_rules (
  outlet_id uuid not null references public.outlets(id),
  from_date date not null,
  auto boolean not null,
  -- The next morning's lock time, on the half hour, after the 06:00 cut-off that ends the business day. Kept when the
  -- automatic lock is off: an unlocked day relocks at it, and it is the time offered when the lock is turned on again.
  lock_time time not null default time '11:00'
    check (lock_time between time '06:30' and time '23:30' and extract(minute from lock_time) in (0, 30) and extract(second from lock_time) = 0),
  set_by uuid not null references public.people(id),
  set_at timestamptz not null,
  primary key (outlet_id, from_date)
);

-- When a business day locks by the clock at this outlet, or null if nothing locks it but a person.
-- No rule yet: 11:00 the next morning, as before. Under a rule with the automatic lock off, the day is locked by hand;
-- if the automatic lock is later turned on again, the days left open lock with the day before it.
create or replace function public.lock_instant(p_outlet uuid, p_date date) returns timestamptz
language sql stable as $$
  with r as (
    select from_date, auto, lock_time from public.day_lock_rules
    where outlet_id = p_outlet and from_date <= p_date order by from_date desc limit 1
  ), back_on as (
    select n.from_date, n.lock_time from public.day_lock_rules n, r
    where n.outlet_id = p_outlet and n.from_date > r.from_date and n.auto order by n.from_date limit 1
  )
  select case
    when not exists (select 1 from r) then public.lock_instant(p_date)
    when (select auto from r) then ((p_date + 1)::timestamp + (select lock_time from r)) at time zone 'Asia/Kolkata'
    else (select (b.from_date::timestamp + b.lock_time) at time zone 'Asia/Kolkata' from back_on b)
  end
$$;

-- The outlet's rule for the business day running now: whether days lock by the clock, and at what time.
create or replace function public.day_lock_now(p_outlet uuid) returns table (auto boolean, lock_time time)
language sql stable as $$
  select coalesce(r.auto, true), coalesce(r.lock_time, time '11:00')
  from (select 1) one left join lateral (
    select d.auto, d.lock_time from public.day_lock_rules d
    where d.outlet_id = p_outlet and d.from_date <= public.business_date_for(public.kanjo_now()) order by d.from_date desc limit 1
  ) r on true
$$;

-- public.day_accepts_entries(uuid, date), from 20261026000001_ledger_core.sql: the clock is the outlet's own.
create or replace function public.day_accepts_entries(p_outlet uuid, p_date date) returns boolean
language plpgsql stable as $$
declare d public.business_days%rowtype; t timestamptz := public.kanjo_now(); at_ timestamptz;
begin
  select * into d from public.business_days where outlet_id = p_outlet and business_date = p_date;
  if found and d.unlocked_until is not null and t < d.unlocked_until then return true; end if;
  if found and d.state in ('locked', 'final') then return false; end if;
  at_ := public.lock_instant(p_outlet, p_date);
  return at_ is null or t < at_;
end $$;

-- The owner or the GM sets the lock. p_time null keeps the time already set.
create or replace function public.set_day_lock(p_outlet uuid, p_by uuid, p_auto boolean, p_time time) returns void
language plpgsql security definer set search_path = public as $$
declare today date := public.business_date_for(public.kanjo_now()); was record; t time;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner', 'gm']::public.app_role[]) then raise exception 'only the owner or the GM sets the day lock'; end if;
  if p_auto is null then raise exception 'say whether days lock automatically'; end if;
  select * into was from public.day_lock_now(p_outlet);
  t := coalesce(p_time, was.lock_time);
  if t < time '06:30' or t > time '23:30' or extract(minute from t) not in (0, 30) or extract(second from t) <> 0 then
    raise exception 'pick a lock time on the half hour, from 6:30 am to 11:30 pm';
  end if;
  if was.auto = p_auto and was.lock_time = t then return; end if;
  insert into public.day_lock_rules (outlet_id, from_date, auto, lock_time, set_by, set_at) values (p_outlet, today, p_auto, t, p_by, public.kanjo_now())
  on conflict (outlet_id, from_date) do update set auto = excluded.auto, lock_time = excluded.lock_time, set_by = excluded.set_by, set_at = excluded.set_at;
  insert into public.audit_log (actor, action, detail, outlet_id)
  values (p_by, 'day_lock', jsonb_build_object('auto', p_auto, 'time', to_char(t, 'HH24:MI'), 'from', today,
    'was', jsonb_build_object('auto', was.auto, 'time', to_char(was.lock_time, 'HH24:MI'))), p_outlet);
  perform public.notify(p_outlet, '{owner,gm,accountant}', null, 'day', 'Day lock changed',
    public.person_name(p_by) || ': ' || case when p_auto then 'days now lock by themselves at ' || to_char(t, 'FMHH12:MI am') || ' the next day'
      else 'days no longer lock by themselves; the owner or the GM locks each one' end || ', from ' || public.day_label(today) || '.',
    '/outlet', p_by);
end $$;

-- The owner or the GM locks a day by hand: one that is over (closed, or a day already past). It stays locked; reopening
-- it takes the owner's unlock.
create or replace function public.lock_business_day(p_outlet uuid, p_date date, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare today date := public.business_date_for(public.kanjo_now());
begin
  if not public.member_has_role(p_outlet, p_by, array['owner', 'gm']::public.app_role[]) then raise exception 'only the owner or the GM locks a day'; end if;
  if p_date is null or p_date > today then raise exception 'that day hasn''t come yet'; end if;
  if not public.day_accepts_entries(p_outlet, p_date) then raise exception 'this day is already locked'; end if;
  if p_date = today and not exists (select 1 from public.day_closes where outlet_id = p_outlet and business_date = p_date and closed_at is not null) then
    raise exception 'close the day first, then lock it';
  end if;
  insert into public.business_days (outlet_id, business_date, state) values (p_outlet, p_date, 'locked')
  on conflict (outlet_id, business_date) do update set state = 'locked', unlocked_until = null;
  insert into public.audit_log (actor, action, detail, outlet_id) values (p_by, 'lock_day', jsonb_build_object('date', p_date), p_outlet);
  perform public.notify(p_outlet, '{owner,gm,accountant}', null, 'day', 'Day locked: ' || public.day_label(p_date),
    public.person_name(p_by) || ' locked it. Late entries go to today, linked to it.', '/today?date=' || p_date, p_by);
end $$;

-- public.unlock_business_day(uuid, date, uuid, text), from 20261206000002_business_scoped_functions.sql: it relocks at
-- the outlet's own lock time, the next one to come (the time kept on the rule, when the automatic lock is off).
create or replace function public.unlock_business_day(p_outlet uuid, p_date date, p_by uuid, p_reason text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare t timestamptz := public.kanjo_now(); local timestamp := t at time zone 'Asia/Kolkata'; until timestamptz; lt time;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner can unlock a day'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'say why the day is being reopened'; end if;
  if exists (select 1 from public.business_days where outlet_id = p_outlet and business_date = p_date and state = 'final') then
    raise exception 'this day is final; post the correction to today, linked to it';
  end if;
  if public.day_accepts_entries(p_outlet, p_date) then raise exception 'this day isn''t locked'; end if;
  select lock_time into lt from public.day_lock_now(p_outlet);
  until := ((local::date + case when local::time < lt then 0 else 1 end)::timestamp + lt) at time zone 'Asia/Kolkata';
  insert into public.business_days (outlet_id, business_date, state) values (p_outlet, p_date, 'locked') on conflict (outlet_id, business_date) do nothing;
  update public.business_days set unlocked_until = until, unlock_reason = btrim(p_reason) where outlet_id = p_outlet and business_date = p_date;
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'unlock_day', jsonb_build_object('outlet', p_outlet, 'date', p_date, 'reason', btrim(p_reason), 'until', until));
  perform public.notify(p_outlet, '{gm,accountant}', null, 'day', 'Day unlocked: ' || public.day_label(p_date),
    public.person_name(p_by) || ' reopened it until ' || to_char(until at time zone 'Asia/Kolkata', 'FMHH12:MI am Dy FMDD Mon') || ': ' || btrim(p_reason), '/today?date=' || p_date, p_by);
  return until;
end $$;

-- ---------------------------------------------------------------- who reads and runs what
alter table public.day_lock_rules enable row level security;
create policy day_lock_rules_managers on public.day_lock_rules for select to authenticated
  using (public.has_role(outlet_id, array['owner', 'gm', 'accountant']::public.app_role[]));
revoke all on public.day_lock_rules from anon, authenticated;
grant select on public.day_lock_rules to authenticated;
grant all on public.day_lock_rules to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.set_day_lock(uuid, uuid, boolean, time)', 'public.lock_business_day(uuid, date, uuid)',
    'public.unlock_business_day(uuid, date, uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
