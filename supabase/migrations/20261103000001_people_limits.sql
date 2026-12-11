-- Kanjō, app phase 6: people, suppliers and limits. Switching someone off ends their access the same minute (the
-- membership checks compare the exact time, not only the date). Suppliers' printed names and switching a supplier off.
-- The money limits as versioned policies that apply only once the owner and the accountant have both signed.

-- ---------------------------------------------------------------- people
alter table public.memberships add column ended_at timestamptz, add column ended_by uuid references public.people(id), add column end_reason text;

create or replace function public.membership_live(p_from date, p_to date, p_ended timestamptz) returns boolean
language sql stable as $$
  select p_from <= current_date and (p_to is null or p_to >= current_date) and (p_ended is null or p_ended > public.kanjo_now())
$$;

-- Every access check now asks membership_live, so a switch-off lands on the next request.
create or replace function public.has_role(p_outlet uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = auth.uid() and m.outlet_id = p_outlet and m.role = any (p_roles)
                 and public.membership_live(m.active_from, m.active_to, m.ended_at))
$$;
create or replace function public.member_has_role(p_outlet uuid, p_person uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = p_person and m.outlet_id = p_outlet and m.role = any (p_roles)
                 and public.membership_live(m.active_from, m.active_to, m.ended_at))
$$;
create or replace function public.can_receive(p_outlet uuid, p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = p_person and m.outlet_id = p_outlet
                 and public.membership_live(m.active_from, m.active_to, m.ended_at)
                 and (m.role in ('gm', 'owner') or (m.role = 'staff' and 'receiving' = any (m.duties))))
$$;
create or replace function public.can_order(p_outlet uuid, p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = p_person and m.outlet_id = p_outlet
                 and public.membership_live(m.active_from, m.active_to, m.ended_at)
                 and (m.role in ('gm', 'owner') or (m.role = 'staff' and 'ordering' = any (m.duties))))
$$;
create or replace function public.has_duty(p_outlet uuid, p_duty text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = auth.uid() and m.outlet_id = p_outlet and m.role = 'staff'
                 and p_duty = any (m.duties) and public.membership_live(m.active_from, m.active_to, m.ended_at))
$$;
create or replace function public.notify(p_outlet uuid, p_roles text[], p_people uuid[], p_kind text, p_title text, p_body text,
  p_link text, p_actor uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (outlet_id, person_id, kind, title, body, link)
  select p_outlet, x.person_id, p_kind, p_title, p_body, p_link
  from (
    select m.person_id from public.memberships m
    where m.outlet_id = p_outlet and public.membership_live(m.active_from, m.active_to, m.ended_at)
      and (m.role::text = any (coalesce(p_roles, '{}'))
           or ('receivers' = any (coalesce(p_roles, '{}')) and m.role = 'staff' and 'receiving' = any (m.duties)))
    union
    select unnest(coalesce(p_people, '{}'))
  ) x
  where x.person_id is not null and x.person_id is distinct from p_actor
$$;
create or replace function public.close_day(p_outlet uuid, p_date date, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner can close a day'; end if;
  insert into public.business_days (outlet_id, business_date, state, closed_by, closed_at)
  values (p_outlet, p_date, 'shift_closed', p_by, public.kanjo_now())
  on conflict (outlet_id, business_date) do update set state = 'shift_closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at
    where public.business_days.state = 'open';
end $$;

create or replace function public.assert_owner(p_outlet uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner manages people'; end if;
end $$;

-- A new person and their place at the outlet. Their sign-in is set up separately.
create or replace function public.add_person(p_outlet uuid, p_by uuid, p_name text, p_role public.app_role, p_duties text[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare p uuid := gen_random_uuid();
begin
  perform public.assert_owner(p_outlet, p_by);
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'give the person''s name'; end if;
  if p_role = 'owner' then raise exception 'there is one owner'; end if;
  if p_role <> 'staff' and coalesce(array_length(p_duties, 1), 0) > 0 then raise exception 'duties are for staff'; end if;
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d not in ('receiving', 'ordering')) then raise exception 'unknown duty'; end if;
  insert into public.people (id, display_name) values (p, btrim(p_name));
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p, p_outlet, p_role, coalesce(p_duties, '{}'), current_date);
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_person', jsonb_build_object('person', p, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
  return p;
end $$;

create or replace function public.set_duties(p_outlet uuid, p_person uuid, p_by uuid, p_duties text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d not in ('receiving', 'ordering')) then raise exception 'unknown duty'; end if;
  update public.memberships set duties = coalesce(p_duties, '{}') where person_id = p_person and outlet_id = p_outlet and role = 'staff' and ended_at is null;
  if not found then raise exception 'duties are for staff who are still working here'; end if;
  insert into public.audit_log (actor, action, detail) values (p_by, 'set_duties', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'duties', p_duties));
end $$;

-- Switching someone off ends every role they hold at the outlet at this minute. The owner can't switch themselves off.
create or replace function public.switch_off(p_outlet uuid, p_person uuid, p_by uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  if p_person = p_by then raise exception 'you can''t switch yourself off'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'say why, for the record'; end if;
  update public.memberships set ended_at = public.kanjo_now(), ended_by = p_by, end_reason = btrim(p_reason)
  where person_id = p_person and outlet_id = p_outlet and ended_at is null and role <> 'owner';
  if not found then raise exception 'this person has no access here to end'; end if;
  insert into public.audit_log (actor, action, detail) values (p_by, 'switch_off', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'reason', btrim(p_reason)));
end $$;

create or replace function public.switch_on(p_outlet uuid, p_person uuid, p_by uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'say why, for the record'; end if;
  update public.memberships set ended_at = null, ended_by = null, end_reason = null, active_to = null
  where person_id = p_person and outlet_id = p_outlet and (ended_at is not null or active_to < current_date);
  if not found then raise exception 'this person already has access'; end if;
  insert into public.audit_log (actor, action, detail) values (p_by, 'switch_on', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'reason', btrim(p_reason)));
end $$;

-- ---------------------------------------------------------------- suppliers
create or replace function public.add_alias(p_supplier uuid, p_by uuid, p_alias text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.suppliers%rowtype;
begin
  select * into s from public.suppliers where id = p_supplier;
  if not found or not public.member_has_role(s.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner names suppliers'; end if;
  if length(btrim(coalesce(p_alias, ''))) < 2 then raise exception 'type the name as the bills print it'; end if;
  insert into public.supplier_aliases (outlet_id, supplier_id, alias, created_by) values (s.outlet_id, s.id, btrim(p_alias), p_by);
exception when unique_violation then
  raise exception 'that name is already known for a supplier here';
end $$;

create or replace function public.remove_alias(p_alias bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a public.supplier_aliases%rowtype;
begin
  select * into a from public.supplier_aliases where id = p_alias;
  if not found or not public.member_has_role(a.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner names suppliers'; end if;
  delete from public.supplier_aliases where id = a.id;
  insert into public.audit_log (actor, action, detail) values (p_by, 'remove_alias', jsonb_build_object('supplier', a.supplier_id, 'alias', a.alias));
end $$;

-- The owner stops (or restarts) buying from a supplier: it leaves every list, its history stays.
create or replace function public.set_supplier_active(p_supplier uuid, p_by uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
declare s public.suppliers%rowtype;
begin
  select * into s from public.suppliers where id = p_supplier for update;
  if not found or not public.member_has_role(s.outlet_id, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner switches a supplier off or on'; end if;
  if s.approval <> 'approved' then raise exception 'only an approved supplier can be switched off or on'; end if;
  update public.suppliers set active = p_active where id = s.id;
  insert into public.audit_log (actor, action, detail) values (p_by, case when p_active then 'supplier_on' else 'supplier_off' end, jsonb_build_object('supplier', s.id));
end $$;

-- ---------------------------------------------------------------- limits
-- A policy applies from its date once the owner and the accountant have both signed it (policy-1.0, the starting set, is in
-- force from the start). The checks record which version judged each bill.
alter table public.policies add column proposed_by uuid references public.people(id), add column note text;

create or replace function public.policy_in_force(p_on date) returns public.policies
language sql stable security definer set search_path = public as $$
  select p.* from public.policies p
  where p.effective_from <= p_on
    and (p.version = 'policy-1.0' or (
      exists (select 1 from public.memberships m where m.person_id = any (p.signed_by) and m.role = 'owner')
      and exists (select 1 from public.memberships m where m.person_id = any (p.signed_by) and m.role = 'accountant')))
  order by p.effective_from desc, p.created_at desc limit 1
$$;

create or replace function public.policy_value(p_key text) returns bigint
language sql stable security definer set search_path = public as $$
  select (p.body->>p_key)::bigint from public.policy_in_force(public.business_date_for(public.kanjo_now())) p
$$;

create or replace function public.propose_policy(p_by uuid, p_version text, p_body jsonb, p_from date, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.role in ('owner', 'accountant') and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner or the accountant changes the limits';
  end if;
  if p_version !~ '^policy-\d+\.\d+$' then raise exception 'name the version like policy-1.1'; end if;
  if p_from < current_date then raise exception 'new limits start today or later'; end if;
  insert into public.policies (version, body, signed_by, effective_from, proposed_by, note) values (p_version, p_body, array[p_by], p_from, p_by, nullif(btrim(coalesce(p_note, '')), ''));
exception when unique_violation then
  raise exception 'version % already exists', p_version;
end $$;

create or replace function public.sign_policy(p_version text, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p public.policies%rowtype;
begin
  select * into p from public.policies where version = p_version for update;
  if not found then raise exception 'no such version'; end if;
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.role in ('owner', 'accountant') and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner or the accountant signs the limits';
  end if;
  if p_by = any (p.signed_by) then raise exception 'you have already signed this version'; end if;
  update public.policies set signed_by = signed_by || p_by where version = p.version;
  insert into public.audit_log (actor, action, detail) values (p_by, 'sign_policy', jsonb_build_object('version', p.version));
end $$;

-- ---------------------------------------------------------------- privileges
revoke all on public.audit_log from anon;
grant select on public.policies to authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.assert_owner(uuid, uuid)', 'public.add_person(uuid, uuid, text, public.app_role, text[])', 'public.set_duties(uuid, uuid, uuid, text[])',
    'public.switch_off(uuid, uuid, uuid, text)', 'public.switch_on(uuid, uuid, uuid, text)', 'public.add_alias(uuid, uuid, text)', 'public.remove_alias(bigint, uuid)',
    'public.set_supplier_active(uuid, uuid, boolean)', 'public.propose_policy(uuid, text, jsonb, date, text)', 'public.sign_policy(text, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
