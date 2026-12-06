-- Ki Control: the owner's admin. User accounts (name, the email they'll sign in with, phone), roles and access per outlet,
-- signing someone out on every device, and one activity timeline of what everyone did in the app.

-- ---------------------------------------------------------------- accounts
alter table public.people
  add column email text,
  add column phone text,
  add column session_version int not null default 1,     -- raised to sign someone out on every device
  add column updated_at timestamptz;
create unique index people_email on public.people (lower(email)) where email is not null;

-- The owner manages an account when they share an outlet, or when it's their own.
create or replace function public.assert_manages(p_person uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_person = p_by then return; end if;
  if not exists (select 1 from public.memberships o join public.memberships m on m.outlet_id = o.outlet_id
                 where o.person_id = p_by and o.role = 'owner' and public.membership_live(o.active_from, o.active_to, o.ended_at) and m.person_id = p_person) then
    raise exception 'only the owner manages accounts';
  end if;
end $$;

create or replace function public.clean_email(p text) returns text
language plpgsql immutable as $$
declare e text := lower(btrim(coalesce(p, '')));
begin
  if e = '' then return null; end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'the email address looks wrong'; end if;
  return e;
end $$;

drop function public.add_person(uuid, uuid, text, public.app_role, text[]);
create function public.add_person(p_outlet uuid, p_by uuid, p_name text, p_role public.app_role, p_duties text[], p_email text default null, p_phone text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare p uuid := gen_random_uuid();
begin
  perform public.assert_owner(p_outlet, p_by);
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'give the person''s name'; end if;
  if p_role = 'owner' then raise exception 'there is one owner'; end if;
  if p_role <> 'staff' and coalesce(array_length(p_duties, 1), 0) > 0 then raise exception 'duties are for staff'; end if;
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d not in ('receiving', 'ordering')) then raise exception 'unknown duty'; end if;
  insert into public.people (id, display_name, email, phone) values (p, btrim(p_name), public.clean_email(p_email), nullif(btrim(coalesce(p_phone, '')), ''));
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p, p_outlet, p_role, coalesce(p_duties, '{}'), current_date);
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_person', jsonb_build_object('person', p, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
  return p;
exception when unique_violation then
  raise exception 'someone already uses that email address';
end $$;

create or replace function public.update_person(p_person uuid, p_by uuid, p_name text, p_email text, p_phone text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_manages(p_person, p_by);
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'give the person''s name'; end if;
  update public.people set display_name = btrim(p_name), email = public.clean_email(p_email), phone = nullif(btrim(coalesce(p_phone, '')), ''), updated_at = now()
  where id = p_person;
  insert into public.audit_log (actor, action, detail) values (p_by, 'update_person', jsonb_build_object('person', p_person));
exception when unique_violation then
  raise exception 'someone already uses that email address';
end $$;

-- Gives a role at one of the owner's outlets: a new place, a second outlet, or a change of role (the old role ends now).
create or replace function public.set_access(p_person uuid, p_outlet uuid, p_by uuid, p_role public.app_role, p_duties text[], p_replace boolean default true)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  if p_person = p_by then raise exception 'you can''t change your own role'; end if;
  if p_role = 'owner' then raise exception 'there is one owner'; end if;
  if p_role <> 'staff' and coalesce(array_length(p_duties, 1), 0) > 0 then raise exception 'duties are for staff'; end if;
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d not in ('receiving', 'ordering')) then raise exception 'unknown duty'; end if;
  if p_replace then
    update public.memberships set ended_at = public.ki_now(), ended_by = p_by, end_reason = 'Role changed to ' || p_role
    where person_id = p_person and outlet_id = p_outlet and role <> p_role and role <> 'owner' and ended_at is null;
  end if;
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p_person, p_outlet, p_role, coalesce(p_duties, '{}'), current_date)
  on conflict (person_id, outlet_id, role) do update set duties = excluded.duties, ended_at = null, ended_by = null, end_reason = null, active_to = null;
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'set_access', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
end $$;

-- Every session the person has open ends on its next request: they sign in again.
create or replace function public.sign_out_everywhere(p_person uuid, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_manages(p_person, p_by);
  update public.people set session_version = session_version + 1, updated_at = now() where id = p_person;
  insert into public.audit_log (actor, action, detail) values (p_by, 'sign_out_everywhere', jsonb_build_object('person', p_person));
end $$;

create or replace function public.log_sign_in(p_person uuid, p_how text) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log (actor, action, detail) values (p_person, 'sign_in', jsonb_build_object('how', p_how))
$$;

-- ---------------------------------------------------------------- activity
-- What everyone did at an outlet, newest first, from the records themselves. Only the owner reads it.
create or replace function public.activity_feed(p_outlet uuid, p_by uuid, p_person uuid default null, p_since timestamptz default now() - interval '7 days', p_limit int default 200)
returns table (at timestamptz, person_id uuid, kind text, title text, detail text, amount_kobo bigint, link text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner sees everyone''s activity'; end if;
  return query
  select * from (
    select e.posted_at, e.posted_by, 'entry'::text, case e.entry_type when 'purchase' then 'Bill posted' when 'sales' then 'Sales posted' when 'payment' then 'Supplier paid'
             when 'cost' then 'Cost posted' when 'banking' then 'Cash banked' when 'cash_count' then 'Cash difference posted' when 'settlement' then 'Settlement posted'
             else initcap(replace(e.entry_type, '_', ' ')) || ' posted' end, e.memo,
           (select sum(l.debit_kobo) from public.journal_lines l where l.entry_id = e.id)::bigint, '/entries'
    from public.journal_entries e where e.outlet_id = p_outlet and e.posted_by is not null
    union all
    select d.submitted_at, d.created_by, 'bill', case when d.status = 'exception' then 'Bill sent for review' when d.status = 'rejected' then 'Bill sent (later rejected)' else 'Bill sent' end,
           coalesce((select s.name from public.suppliers s where s.id = d.supplier_id), d.printed_supplier, 'Bill') || coalesce(' ' || d.invoice_no, ''), d.amount_kobo, '/bills'
    from public.documents d where d.outlet_id = p_outlet and d.doc_type = 'bill' and d.submitted_at is not null and d.status <> 'posted'
    union all
    select x.resolved_at, x.resolved_by, 'decision', case x.resolution when 'rejected' then 'Rejected a bill' when 'approved' then 'Approved a bill' when 'accepted' then 'Marked a bill correct' else 'Fixed a bill' end,
           coalesce(x.note, x.reasons[1]), null::bigint, '/exceptions/' || x.id
    from public.exceptions x where x.outlet_id = p_outlet and x.resolved_at is not null
    union all
    select o.created_at, o.created_by, 'order', 'Ordered', (select s.name from public.suppliers s where s.id = o.supplier_id) || ' for ' || public.day_label(o.for_date), null, '/orders/' || o.id
    from public.orders o where o.outlet_id = p_outlet
    union all
    select o.decided_at, o.decided_by, 'decision', case o.status when 'rejected' then 'Rejected an order' else 'Approved an order' end,
           (select s.name from public.suppliers s where s.id = o.supplier_id), null, '/orders/' || o.id
    from public.orders o where o.outlet_id = p_outlet and o.decided_at is not null
    union all
    select o.sent_at, o.sent_by, 'order', 'Sent an order to the supplier', (select s.name from public.suppliers s where s.id = o.supplier_id), null, '/orders/' || o.id
    from public.orders o where o.outlet_id = p_outlet and o.sent_at is not null
    union all
    select dd.marked_at, dd.marked_by, 'delivery', case dd.status when 'didnt_come' then 'Marked a delivery as didn''t come' else 'Received a delivery' end,
           (select s.name from public.suppliers s join public.orders o on o.supplier_id = s.id where o.id = dd.order_id), null, '/orders/' || dd.order_id
    from public.order_deliveries dd join public.orders o2 on o2.id = dd.order_id where o2.outlet_id = p_outlet
    union all
    select r.created_at, r.created_by, 'request', 'Asked for something', r.title, r.estimate_kobo, '/requests/' || r.id from public.requests r where r.outlet_id = p_outlet
    union all
    select r.decided_at, r.decided_by, 'decision', case r.status when 'rejected' then 'Rejected a request' else 'Approved a request' end, r.title, null, '/requests/' || r.id
    from public.requests r where r.outlet_id = p_outlet and r.decided_at is not null
    union all
    select c.created_at, c.proposed_by, 'cost', 'Recorded a cost', c.what, c.amount_kobo, '/costs' from public.costs c where c.outlet_id = p_outlet
    union all
    select dc.closed_at, dc.closed_by, 'day', 'Closed the day', public.day_label(dc.business_date), null, '/close?date=' || dc.business_date
    from public.day_closes dc where dc.outlet_id = p_outlet and dc.closed_at is not null
    union all
    select dc.counted_at, dc.counted_by, 'day', 'Counted the cash', public.day_label(dc.business_date), dc.counted_kobo, '/close?date=' || dc.business_date
    from public.day_closes dc where dc.outlet_id = p_outlet and dc.counted_at is not null
    union all
    select s.requested_at, s.requested_by, 'supplier', 'Proposed a supplier', s.name, null, '/suppliers' from public.suppliers s where s.outlet_id = p_outlet and s.requested_at is not null and s.approval <> 'approved'
    union all
    select a.at, a.actor, 'account', case a.action when 'sign_in' then 'Signed in' when 'add_person' then 'Added a person' when 'switch_off' then 'Switched someone off'
             when 'switch_on' then 'Switched someone back on' when 'set_access' then 'Changed someone''s access' when 'set_duties' then 'Changed someone''s duties'
             when 'update_person' then 'Edited an account' when 'sign_out_everywhere' then 'Signed someone out everywhere' when 'unlock_day' then 'Unlocked a day'
             when 'sign_policy' then 'Signed new limits' when 'view_as' then 'Viewed the app as someone' else initcap(replace(a.action, '_', ' ')) end,
           coalesce((select pp.display_name from public.people pp where pp.id::text = coalesce(a.detail->>'person', a.detail->>'target')), a.detail->>'reason', a.detail->>'how', a.detail->>'version'), null, null
    from public.audit_log a
    where a.actor is not null and (a.detail->>'outlet' = p_outlet::text
           or (a.detail->>'outlet' is null and exists (select 1 from public.memberships m where m.person_id = a.actor and m.outlet_id = p_outlet)))
  ) f(at, person_id, kind, title, detail, amount_kobo, link)
  where f.at is not null and f.at >= p_since and (p_person is null or f.person_id = p_person)
  order by f.at desc
  limit p_limit;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.assert_manages(uuid, uuid)', 'public.add_person(uuid, uuid, text, public.app_role, text[], text, text)',
    'public.update_person(uuid, uuid, text, text, text)', 'public.set_access(uuid, uuid, uuid, public.app_role, text[], boolean)',
    'public.sign_out_everywhere(uuid, uuid)', 'public.log_sign_in(uuid, text)', 'public.activity_feed(uuid, uuid, uuid, timestamptz, int)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
