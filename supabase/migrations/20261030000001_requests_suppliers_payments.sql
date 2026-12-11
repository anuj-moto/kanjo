-- Kanjō, app phase 2b: notifications, bills typed by hand, general requests, suppliers with the owner's approval,
-- orders sent to the supplier, due dates and supplier payments.

-- ---------------------------------------------------------------- helpers for messages people read
create or replace function public.person_name(p uuid) returns text
language sql stable security definer set search_path = public as $$
  select btrim(regexp_replace(coalesce((select display_name from public.people where id = p), 'Someone'), '\s*\(.*?\)\s*', ' ', 'g'))
$$;
create or replace function public.naira(k bigint) returns text
language sql immutable as $$
  select '₦' || to_char(k / 100, 'FM999,999,999,990') || case when k % 100 <> 0 then '.' || lpad((k % 100)::text, 2, '0') else '' end
$$;
create or replace function public.day_label(d date) returns text
language sql immutable as $$ select to_char(d, 'Dy FMDD Mon') $$;

-- ---------------------------------------------------------------- notifications
create table public.notifications (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  person_id uuid not null references public.people(id),
  kind text not null,                      -- order, request, bill, delivery, supplier, payment
  title text not null,
  body text,
  link text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_person on public.notifications (person_id, created_at desc);

-- Tell everyone in the named roles at the outlet (and any named people), never the person who did it.
-- 'receivers' means staff with the receiving duty.
create or replace function public.notify(p_outlet uuid, p_roles text[], p_people uuid[], p_kind text, p_title text, p_body text,
  p_link text, p_actor uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (outlet_id, person_id, kind, title, body, link)
  select p_outlet, x.person_id, p_kind, p_title, p_body, p_link
  from (
    select m.person_id from public.memberships m
    where m.outlet_id = p_outlet and m.active_from <= current_date and (m.active_to is null or m.active_to >= current_date)
      and (m.role::text = any (coalesce(p_roles, '{}'))
           or ('receivers' = any (coalesce(p_roles, '{}')) and m.role = 'staff' and 'receiving' = any (m.duties)))
    union
    select unnest(coalesce(p_people, '{}'))
  ) x
  where x.person_id is not null and x.person_id is distinct from p_actor
$$;

create or replace function public.read_notifications(p_person uuid, p_ids bigint[] default null) returns void
language sql security definer set search_path = public as $$
  update public.notifications set read_at = now()
  where person_id = p_person and read_at is null and (p_ids is null or id = any (p_ids))
$$;

-- ---------------------------------------------------------------- suppliers: the owner adds them; the GM proposes them
alter table public.suppliers
  add column phone text,
  add column contact_name text,
  add column supplies text,
  add column payment_terms_days int check (payment_terms_days between 0 and 120),
  add column approval text not null default 'approved' check (approval in ('approved', 'pending', 'rejected')),
  add column requested_by uuid references public.people(id),
  add column requested_at timestamptz,
  add column decided_by uuid references public.people(id),
  add column decided_at timestamptz,
  add column decision_note text;

-- Staff see only approved suppliers; the GM, the owner and the accountant also see those waiting or turned down.
drop policy suppliers_members on public.suppliers;
create policy suppliers_members on public.suppliers for select to authenticated
  using (public.has_role(outlet_id, array['gm', 'owner', 'accountant']::public.app_role[])
         or (approval = 'approved' and public.has_role(outlet_id, array['staff']::public.app_role[])));

create or replace function public.add_supplier(p_outlet uuid, p_by uuid, p_name text, p_phone text, p_contact text, p_supplies text, p_terms int)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]); s uuid;
begin
  if not public.member_has_role(p_outlet, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner adds suppliers'; end if;
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'give the supplier''s name'; end if;
  if exists (select 1 from public.suppliers where outlet_id = p_outlet and lower(name) = lower(btrim(p_name))) then
    raise exception 'there is already a supplier called %', btrim(p_name);
  end if;
  insert into public.suppliers (outlet_id, name, active, phone, contact_name, supplies, payment_terms_days, approval, requested_by, requested_at,
                                decided_by, decided_at)
  values (p_outlet, btrim(p_name), owner, nullif(btrim(coalesce(p_phone, '')), ''), nullif(btrim(coalesce(p_contact, '')), ''),
          nullif(btrim(coalesce(p_supplies, '')), ''), p_terms, case when owner then 'approved' else 'pending' end, p_by, now(),
          case when owner then p_by end, case when owner then now() end)
  returning id into s;
  if not owner then
    perform public.notify(p_outlet, '{owner}', null, 'supplier', 'New supplier to approve',
      public.person_name(p_by) || ' wants to add ' || btrim(p_name) || coalesce(' (' || nullif(btrim(coalesce(p_supplies, '')), '') || ')', ''), '/suppliers', p_by);
  end if;
  return jsonb_build_object('supplier_id', s, 'approval', case when owner then 'approved' else 'pending' end);
end $$;

create or replace function public.decide_supplier(p_supplier uuid, p_by uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s public.suppliers%rowtype; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into s from public.suppliers where id = p_supplier for update;
  if not found or s.approval <> 'pending' then raise exception 'this supplier isn''t waiting for approval'; end if;
  if not public.member_has_role(s.outlet_id, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner approves a new supplier'; end if;
  if not p_approve and v_note is null then raise exception 'say why in a note'; end if;
  update public.suppliers set approval = case when p_approve then 'approved' else 'rejected' end, active = p_approve,
    decided_by = p_by, decided_at = now(), decision_note = v_note
  where id = s.id;
  perform public.notify(s.outlet_id, null, array[s.requested_by], 'supplier',
    case when p_approve then 'Supplier approved' else 'Supplier not approved' end,
    s.name || case when p_approve then ' can now be ordered from and paid.' else coalesce(': ' || v_note, '.') end, '/suppliers', p_by);
end $$;

create or replace function public.update_supplier(p_supplier uuid, p_by uuid, p_phone text, p_contact text, p_supplies text, p_terms int) returns void
language plpgsql security definer set search_path = public as $$
declare s public.suppliers%rowtype;
begin
  select * into s from public.suppliers where id = p_supplier for update;
  if not found or not public.member_has_role(s.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then
    raise exception 'only the GM or the owner changes a supplier''s details';
  end if;
  update public.suppliers set phone = nullif(btrim(coalesce(p_phone, '')), ''), contact_name = nullif(btrim(coalesce(p_contact, '')), ''),
    supplies = nullif(btrim(coalesce(p_supplies, '')), ''), payment_terms_days = p_terms
  where id = s.id;
end $$;

-- ---------------------------------------------------------------- orders: sent to the supplier, and who hears about each step
alter table public.orders add column sent_by uuid references public.people(id), add column sent_at timestamptz, add column sent_note text;

-- As before, except the delivery day may move when the supplier confirms another day (mark_order_sent checks when).
create or replace function public.guard_orders() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then
    raise exception 'orders change only through their database functions';
  end if;
  if tg_op = 'DELETE' then raise exception 'orders are never deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.outlet_id <> old.outlet_id or new.supplier_id <> old.supplier_id or new.created_by <> old.created_by then
      raise exception 'an order keeps its outlet, supplier and author';
    end if;
    if new.status <> old.status and old.status::text || '>' || new.status::text not in
       ('submitted>escalated', 'submitted>approved', 'submitted>rejected', 'escalated>approved', 'escalated>rejected') then
      raise exception 'an order moves from % to %: refused', old.status, new.status;
    end if;
    if old.status = 'rejected' then raise exception 'a rejected order is frozen'; end if;
  end if;
  return coalesce(new, old);
end $$;

-- The GM (or the owner) has sent the approved order to the supplier, who confirmed the day. Receivers are told it's coming.
create or replace function public.mark_order_sent(p_order bigint, p_by uuid, p_for_date date default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype; today date := public.business_date_for(public.kanjo_now());
begin
  select * into o from public.orders where id = p_order for update;
  if not found or o.status <> 'approved' then raise exception 'only an approved order goes to the supplier'; end if;
  if not public.member_has_role(o.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner sends orders to suppliers'; end if;
  if p_for_date is not null and p_for_date <> o.for_date then
    if o.standing then raise exception 'a standing order keeps its first day'; end if;
    if p_for_date < today then raise exception 'the delivery day can''t be in the past'; end if;
    if exists (select 1 from public.order_deliveries where order_id = o.id) then raise exception 'this order has already been delivered or missed'; end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.orders set sent_by = p_by, sent_at = public.kanjo_now(), sent_note = nullif(btrim(coalesce(p_note, '')), ''),
    for_date = coalesce(p_for_date, for_date)
  where id = o.id;
  perform set_config('kanjo.writer', '', true);
end $$;

create or replace function public.notify_orders() returns trigger
language plpgsql security definer set search_path = public as $$
declare sup text := (select name from public.suppliers where id = new.supplier_id); link text := '/orders/' || new.id;
        what text := sup || ' for ' || public.day_label(new.for_date);
begin
  if tg_op = 'INSERT' then
    if new.status = 'submitted' then
      perform public.notify(new.outlet_id, '{gm}', null, 'order', 'New order to approve', public.person_name(new.created_by) || ' ordered from ' || what, link, new.created_by);
    elsif new.status = 'escalated' then
      perform public.notify(new.outlet_id, '{owner}', null, 'order', 'Order waiting for you', public.person_name(new.created_by) || ' ordered from ' || what, link, new.created_by);
    end if;
    return null;
  end if;
  if new.status is distinct from old.status then
    if new.status = 'escalated' then
      perform public.notify(new.outlet_id, '{owner}', null, 'order', 'Order sent on to you',
        public.person_name(new.escalated_by) || ' sent on an order from ' || what || coalesce(': ' || new.note, ''), link, new.escalated_by);
      perform public.notify(new.outlet_id, null, array[new.created_by], 'order', 'Your order went to the owner', what, link, new.escalated_by);
    elsif new.status = 'approved' then
      perform public.notify(new.outlet_id, null, array[new.created_by, new.escalated_by], 'order',
        case when new.revision > 1 then 'Order approved with changes' else 'Order approved' end,
        what || ', approved by ' || public.person_name(new.decided_by) || case when new.revision > 1 then '. Check the changed items.' else '.' end, link, new.decided_by);
    elsif new.status = 'rejected' then
      perform public.notify(new.outlet_id, null, array[new.created_by, new.escalated_by], 'order', 'Order rejected',
        what || coalesce(': ' || new.note, '.'), link, new.decided_by);
    end if;
  end if;
  if new.sent_at is not null and old.sent_at is null then
    perform public.notify(new.outlet_id, '{receivers,owner}', array[new.created_by], 'order', 'Order confirmed with the supplier',
      sup || ' is coming ' || case when new.standing then 'every day from ' else '' end || public.day_label(new.for_date) || coalesce(': ' || new.sent_note, '.'), link, new.sent_by);
  end if;
  return null;
end $$;
create trigger orders_notify after insert or update on public.orders for each row execute function public.notify_orders();

create or replace function public.notify_deliveries() returns trigger
language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype;
begin
  if new.status <> 'didnt_come' then return null; end if;
  select * into o from public.orders where id = new.order_id;
  perform public.notify(o.outlet_id, '{gm}', null, 'delivery', (select name from public.suppliers where id = o.supplier_id) || ' didn''t come',
    'Marked by ' || public.person_name(new.marked_by) || coalesce(': ' || new.note, '.'), '/orders/' || o.id, new.marked_by);
  return null;
end $$;
create trigger order_deliveries_notify after insert on public.order_deliveries for each row execute function public.notify_deliveries();

create or replace function public.notify_exceptions() returns trigger
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype; what text;
begin
  select * into d from public.documents where id = new.document_id;
  what := coalesce((select name from public.suppliers where id = d.supplier_id), d.printed_supplier, 'A bill') || coalesce(' ' || d.invoice_no, '')
          || coalesce(', ' || public.naira(d.amount_kobo), '');
  if tg_op = 'INSERT' then
    perform public.notify(new.outlet_id, array[new.assigned_role::text], null, 'bill', 'Bill waiting for you',
      what || coalesce(': ' || new.reasons[1], ''), '/exceptions/' || new.id, new.opened_by);
  elsif new.assigned_role <> old.assigned_role then
    perform public.notify(new.outlet_id, '{owner}', null, 'bill', 'Bill sent on to you', what || coalesce(': ' || new.note, ''), '/exceptions/' || new.id, new.escalated_by);
  elsif new.status <> old.status then
    perform public.notify(new.outlet_id, null, array[new.opened_by], 'bill',
      case when new.status = 'resolved' then 'Your bill was posted' else 'Your bill was rejected' end,
      what || coalesce(': ' || new.note, '.'), '/bills', new.resolved_by);
  end if;
  return null;
end $$;
create trigger exceptions_notify after insert or update on public.exceptions for each row execute function public.notify_exceptions();

-- ---------------------------------------------------------------- general requests: food, operational, repairs, anything
create table public.requests (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  kind text not null check (kind in ('food', 'operational', 'maintenance', 'other')),
  title text not null check (length(btrim(title)) between 3 and 120),
  details text,
  estimate_kobo bigint check (estimate_kobo >= 0),
  needed_by date,
  status text not null default 'submitted' check (status in ('submitted', 'escalated', 'approved', 'rejected', 'done')),
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  escalated_by uuid references public.people(id),
  escalated_at timestamptz,
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  note text,
  self_approved boolean not null default false,
  done_by uuid references public.people(id),
  done_at timestamptz,
  constraint decider_is_not_creator check (decided_by is null or decided_by <> created_by or self_approved)
);
create index requests_outlet_status on public.requests (outlet_id, status);

create or replace function public.guard_requests() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception 'requests change only through their database functions'; end if;
  if tg_op = 'DELETE' then raise exception 'requests are never deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.outlet_id <> old.outlet_id or new.created_by <> old.created_by or new.title <> old.title or new.kind <> old.kind then
      raise exception 'a request keeps its outlet, author and what it asks for';
    end if;
    if new.status <> old.status and old.status || '>' || new.status not in
       ('submitted>escalated', 'submitted>approved', 'submitted>rejected', 'escalated>approved', 'escalated>rejected', 'approved>done') then
      raise exception 'a request moves from % to %: refused', old.status, new.status;
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger requests_guard before insert or update or delete on public.requests for each row execute function public.guard_requests();
create trigger requests_no_truncate before truncate on public.requests for each statement execute function public.forbid_edit();

-- Anyone working at the outlet may ask. Staff ask the GM; the GM asks the owner; the owner's own stand, marked self-approved.
create or replace function public.submit_request(p_outlet uuid, p_by uuid, p_kind text, p_title text, p_details text, p_estimate bigint,
  p_needed_by date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r bigint; s text; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]);
begin
  if not public.member_has_role(p_outlet, p_by, array['staff', 'gm', 'owner']::public.app_role[]) then raise exception 'this person doesn''t work at this outlet'; end if;
  if p_needed_by is not null and p_needed_by < public.business_date_for(public.kanjo_now()) then raise exception 'the day it''s needed can''t be in the past'; end if;
  s := case when owner then 'approved' when public.member_has_role(p_outlet, p_by, array['gm']::public.app_role[]) then 'escalated' else 'submitted' end;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.requests (outlet_id, kind, title, details, estimate_kobo, needed_by, status, created_by, escalated_by, escalated_at,
                               decided_by, decided_at, self_approved)
  values (p_outlet, p_kind, btrim(p_title), nullif(btrim(coalesce(p_details, '')), ''), p_estimate, p_needed_by, s, p_by,
          case when s = 'escalated' then p_by end, case when s = 'escalated' then public.kanjo_now() end,
          case when owner then p_by end, case when owner then public.kanjo_now() end, owner)
  returning id into r;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('request_id', r, 'status', s);
end $$;

create or replace function public.review_request(p_request bigint, p_by uuid, p_action text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.requests%rowtype; is_owner boolean; is_gm boolean; self boolean; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into r from public.requests where id = p_request for update;
  if not found or r.status not in ('submitted', 'escalated') then raise exception 'this request is already decided'; end if;
  is_owner := public.member_has_role(r.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(r.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner decides requests'; end if;
  if r.status = 'escalated' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = r.created_by;
  if self and not is_owner then raise exception 'you asked for this, so the owner decides it'; end if;
  if p_action not in ('approve', 'escalate', 'reject') then raise exception 'unknown action %', p_action; end if;
  if p_action = 'reject' and v_note is null then raise exception 'say why in a note'; end if;
  if p_action = 'escalate' and (r.status <> 'submitted' or is_owner) then raise exception 'only the GM sends a request on to the owner'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_action = 'escalate' then
    update public.requests set status = 'escalated', escalated_by = p_by, escalated_at = public.kanjo_now(), note = coalesce(v_note, note) where id = r.id;
  else
    update public.requests set status = case p_action when 'approve' then 'approved' else 'rejected' end, decided_by = p_by,
      decided_at = public.kanjo_now(), self_approved = self, note = coalesce(v_note, note)
    where id = r.id;
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', case p_action when 'approve' then 'approved' when 'escalate' then 'escalated' else 'rejected' end);
end $$;

-- Done: whatever was asked for has been bought or fixed. Whoever asked, or the GM or the owner, closes it.
create or replace function public.close_request(p_request bigint, p_by uuid, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare r public.requests%rowtype;
begin
  select * into r from public.requests where id = p_request for update;
  if not found or r.status <> 'approved' then raise exception 'only an approved request can be marked done'; end if;
  if p_by <> r.created_by and not public.member_has_role(r.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then
    raise exception 'only whoever asked, the GM or the owner marks it done';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.requests set status = 'done', done_by = p_by, done_at = public.kanjo_now(), note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note) where id = r.id;
  perform set_config('kanjo.writer', '', true);
end $$;

create or replace function public.notify_requests() returns trigger
language plpgsql security definer set search_path = public as $$
declare link text := '/requests/' || new.id; what text := '“' || new.title || '”';
begin
  if tg_op = 'INSERT' then
    if new.status = 'submitted' then
      perform public.notify(new.outlet_id, '{gm}', null, 'request', 'New request to decide', public.person_name(new.created_by) || ' asked for ' || what, link, new.created_by);
    elsif new.status = 'escalated' then
      perform public.notify(new.outlet_id, '{owner}', null, 'request', 'Request waiting for you', public.person_name(new.created_by) || ' asked for ' || what, link, new.created_by);
    end if;
    return null;
  end if;
  if new.status is distinct from old.status then
    if new.status = 'escalated' then
      perform public.notify(new.outlet_id, '{owner}', null, 'request', 'Request sent on to you',
        public.person_name(new.escalated_by) || ' sent on ' || what || coalesce(': ' || new.note, ''), link, new.escalated_by);
      perform public.notify(new.outlet_id, null, array[new.created_by], 'request', 'Your request went to the owner', what, link, new.escalated_by);
    elsif new.status in ('approved', 'rejected') then
      perform public.notify(new.outlet_id, null, array[new.created_by, new.escalated_by], 'request',
        case when new.status = 'approved' then 'Request approved' else 'Request rejected' end,
        what || coalesce(': ' || new.note, '.'), link, new.decided_by);
    elsif new.status = 'done' then
      perform public.notify(new.outlet_id, '{gm}', array[new.created_by], 'request', 'Request done', what || coalesce(': ' || new.note, '.'), link, new.done_by);
    end if;
  end if;
  return null;
end $$;
create trigger requests_notify after insert or update on public.requests for each row execute function public.notify_requests();

-- ---------------------------------------------------------------- bills typed by hand
-- The same order rules as submit_bill, shared: the order must be approved, from the bill's supplier, and expected today.
create or replace function public.link_bill_order(p_document bigint, p_order bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype; o public.orders%rowtype;
begin
  select * into d from public.documents where id = p_document;
  select * into o from public.orders where id = p_order;
  if not found or o.outlet_id <> d.outlet_id or o.status <> 'approved' then raise exception 'that order isn''t approved for this outlet'; end if;
  if o.supplier_id is distinct from d.supplier_id then raise exception 'the bill''s supplier isn''t the order''s supplier'; end if;
  if not public.expected_on(o, d.business_date) then raise exception 'that order isn''t expected today'; end if;
  if exists (select 1 from public.order_deliveries where order_id = o.id and delivery_date = d.business_date) then raise exception 'that delivery is already marked'; end if;
  update public.documents set order_id = o.id, delivery_date = d.business_date where id = d.id;
  insert into public.order_deliveries (order_id, delivery_date, status, document_id, marked_by) values (o.id, d.business_date, 'received', d.id, p_by);
end $$;

-- A bill typed in without photos. It is checked like any other, then always waits for a person: the GM, or the owner when
-- the GM or the owner typed it, or when a check needs them. Photos can be added while it waits.
create or replace function public.submit_typed_bill(p_outlet uuid, p_by uuid, p_doc_key text, p_bill jsonb, p_lines jsonb, p_checks jsonb,
  p_verdict text, p_flags text[], p_policy text, p_rule text, p_reasons text[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype; xid bigint; route public.app_role; total bigint := (p_bill->>'amount_kobo')::bigint;
begin
  if not public.can_receive(p_outlet, p_by) then raise exception 'this person can''t receive bills at this outlet'; end if;
  if total is null or total <= 0 then raise exception 'type the total printed on the bill'; end if;
  if p_verdict not in ('exception', 'owner', 'post', 'question') then raise exception 'this bill can''t be sent as it is'; end if;
  if exists (select 1 from public.documents where doc_key = p_doc_key) then raise exception 'this bill was already sent'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, no_invoice_no, bill_date, mode,
    blind_total_kobo, blind_total_at, amount_kobo, revision, reader, created_by, submitted_at)
  values (p_outlet, 'bill', p_doc_key, 'draft', public.business_date_for(public.kanjo_now()), nullif(p_bill->>'supplier_id', '')::uuid,
    nullif(upper(btrim(coalesce(p_bill->>'invoice_no', ''))), ''), coalesce((p_bill->>'no_invoice_no')::boolean, false),
    nullif(p_bill->>'bill_date', '')::date, nullif(p_bill->>'mode', ''), total, public.kanjo_now(), total, 1, 'off', p_by, public.kanjo_now())
  returning * into d;
  if nullif(p_bill->>'order_id', '') is not null then perform public.link_bill_order(d.id, (p_bill->>'order_id')::bigint, p_by); end if;
  insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
  select d.id, 1, t.ord, t.x->>'item', t.x->>'item_key', (t.x->>'qty_milli')::bigint, (t.x->>'unit_price_kobo')::bigint, (t.x->>'amount_kobo')::bigint, 'typed'
  from jsonb_array_elements(coalesce(p_lines, '[]')) with ordinality as t(x, ord);
  perform public.record_checks(d.id, 1, 1, p_checks, p_verdict, p_flags, p_rule, p_policy, p_by);
  route := case when p_verdict = 'owner' or public.member_has_role(p_outlet, p_by, array['gm', 'owner']::public.app_role[]) then 'owner' else 'gm' end;
  update public.documents set status = 'exception' where id = d.id;
  insert into public.exceptions (outlet_id, document_id, kind, reasons, assigned_role, opened_by)
  values (p_outlet, d.id, 'typed', p_reasons, route, p_by) returning id into xid;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', 'exception', 'exception_id', xid, 'assigned_role', route, 'document_id', d.id);
exception when unique_violation then
  raise exception 'this invoice is already in the books for this supplier';
end $$;

-- A photo added to a bill while it waits: by whoever entered it, or the GM or the owner.
alter table public.evidence drop constraint evidence_kind_check;
alter table public.evidence add constraint evidence_kind_check
  check (kind in ('bill_photo', 'goods_photo', 'slip_photo', 'payment_proof', 'email', 'message'));

create or replace function public.add_bill_photo(p_document bigint, p_by uuid, p_kind text, p_path text, p_sha256 text, p_mime text, p_bytes int)
returns bigint
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype; e public.evidence%rowtype; eid bigint;
begin
  select * into d from public.documents where id = p_document;
  if not found or d.doc_type <> 'bill' or d.status <> 'exception' then raise exception 'photos are added to a bill while it waits for review'; end if;
  if p_by <> d.created_by and not public.member_has_role(d.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then
    raise exception 'only whoever entered the bill, the GM or the owner adds its photos';
  end if;
  if p_kind not in ('bill_photo', 'goods_photo') then raise exception 'a bill takes a bill photo and a goods photo'; end if;
  select * into e from public.evidence where outlet_id = d.outlet_id and sha256 = p_sha256;
  if found then
    if e.document_id <> d.id then raise exception 'this photo is already on bill %', e.document_id; end if;
    return e.id;
  end if;
  insert into public.evidence (outlet_id, document_id, kind, storage_path, sha256, mime, bytes, uploaded_by)
  values (d.outlet_id, d.id, p_kind, p_path, p_sha256, p_mime, p_bytes, p_by) returning id into eid;
  return eid;
end $$;

-- ---------------------------------------------------------------- due dates and supplier payments
alter table public.documents add column method text check (method in ('bank', 'cash'));   -- how a payment was made

create table public.bill_due_dates (
  id bigint generated always as identity primary key,
  document_id bigint not null references public.documents(id),
  due_date date not null,
  set_by uuid not null references public.people(id),
  set_at timestamptz not null default now(),
  note text
);
create index bill_due_dates_document on public.bill_due_dates (document_id, id desc);
create trigger bill_due_dates_insert_only before update or delete on public.bill_due_dates for each row execute function public.forbid_edit();

create table public.payment_allocations (
  payment_id bigint not null references public.documents(id),
  bill_id bigint not null references public.documents(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  primary key (payment_id, bill_id)
);
create trigger payment_allocations_insert_only before update or delete on public.payment_allocations for each row execute function public.forbid_edit();

-- What each posted credit bill still owes, and when it's due: the date the owner or the GM set last, otherwise the
-- supplier's terms from the day it was received. Read as the person (row-level security applies).
create view public.bill_dues with (security_invoker = true) as
select d.id as document_id, d.outlet_id, d.supplier_id, d.invoice_no, d.business_date, d.amount_kobo, d.created_by,
       coalesce((select sum(a.amount_kobo) from public.payment_allocations a join public.documents p on p.id = a.payment_id
                 where a.bill_id = d.id and p.status = 'posted'), 0)::bigint as paid_kobo,
       coalesce((select x.due_date from public.bill_due_dates x where x.document_id = d.id order by x.id desc limit 1),
                d.business_date + s.payment_terms_days) as due_date,
       (select x.set_by from public.bill_due_dates x where x.document_id = d.id order by x.id desc limit 1) as due_set_by
from public.documents d
join public.suppliers s on s.id = d.supplier_id
where d.doc_type = 'bill' and d.status = 'posted' and d.mode = 'credit'
  and public.has_role(d.outlet_id, array['gm', 'owner', 'accountant']::public.app_role[]);

create or replace function public.outstanding(p_bill bigint) returns bigint
language sql stable security definer set search_path = public as $$
  select d.amount_kobo - coalesce((select sum(a.amount_kobo) from public.payment_allocations a join public.documents p on p.id = a.payment_id
                                   where a.bill_id = d.id and p.status = 'posted'), 0)
  from public.documents d where d.id = p_bill and d.doc_type = 'bill' and d.status = 'posted' and d.mode = 'credit'
$$;

create or replace function public.set_due_date(p_document bigint, p_by uuid, p_due date, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype;
begin
  select * into d from public.documents where id = p_document;
  if not found or d.doc_type <> 'bill' or d.status <> 'posted' or d.mode <> 'credit' then raise exception 'due dates are set on credit bills in the books'; end if;
  if not public.member_has_role(d.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner sets due dates'; end if;
  if p_due < d.business_date then raise exception 'a bill can''t be due before it was received'; end if;
  if coalesce(public.outstanding(d.id), 0) = 0 then raise exception 'this bill is already paid'; end if;
  insert into public.bill_due_dates (document_id, due_date, set_by, note) values (d.id, p_due, p_by, nullif(btrim(coalesce(p_note, '')), ''));
end $$;

-- The owner pays a supplier against one or more of their bills: never more than a bill still owes, with the bank reference
-- and, if they have one, a screenshot of the transfer. The payment entry posts at once; the GM is told.
create or replace function public.pay_bills(p_outlet uuid, p_by uuid, p_doc_key text, p_supplier uuid, p_method text, p_reference text,
  p_allocations jsonb, p_entry jsonb, p_proof jsonb default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; a jsonb; owed bigint; total bigint := 0; lines jsonb := p_entry->'lines'; eid bigint;
        today date := public.business_date_for(public.kanjo_now()); sup text;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner pays suppliers'; end if;
  if p_method not in ('bank', 'cash') then raise exception 'say whether it was paid by bank transfer or cash'; end if;
  if length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the bank reference, or say how it was paid'; end if;
  if jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) = 0 then raise exception 'pick at least one bill to pay'; end if;
  select name into sup from public.suppliers where id = p_supplier and outlet_id = p_outlet;
  if sup is null then raise exception 'pick a supplier from this outlet''s list'; end if;
  if exists (select 1 from public.documents where doc_key = p_doc_key) then raise exception 'this payment was already recorded'; end if;

  for a in select value from jsonb_array_elements(p_allocations) loop
    if (a->>'amount_kobo')::bigint is null or (a->>'amount_kobo')::bigint <= 0 then raise exception 'each amount must be more than zero'; end if;
    if not exists (select 1 from public.documents where id = (a->>'document_id')::bigint and outlet_id = p_outlet and supplier_id = p_supplier) then
      raise exception 'bill % isn''t one of this supplier''s bills', a->>'document_id';
    end if;
    owed := public.outstanding((a->>'document_id')::bigint);
    if owed is null then raise exception 'bill % isn''t a credit bill in the books', a->>'document_id'; end if;
    if (a->>'amount_kobo')::bigint > owed then raise exception 'bill % owes only %', a->>'document_id', public.naira(owed); end if;
    total := total + (a->>'amount_kobo')::bigint;
  end loop;
  if jsonb_typeof(lines) <> 'array' or jsonb_array_length(lines) <> 2
     or not exists (select 1 from jsonb_array_elements(lines) x where x->>'account' = '2000' and (x->>'debit')::bigint = total
                    and coalesce((x->>'credit')::bigint, 0) = 0 and (x->>'supplier')::uuid = p_supplier)
     or not exists (select 1 from jsonb_array_elements(lines) x where x->>'account' = case p_method when 'bank' then '1020' else '1000' end
                    and (x->>'credit')::bigint = total and coalesce((x->>'debit')::bigint, 0) = 0) then
    raise exception 'the entry doesn''t match the payment';
  end if;

  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, method, amount_kobo, revision, created_by, submitted_at)
  values (p_outlet, 'payment', p_doc_key, 'draft', today, p_supplier, btrim(p_reference), p_method, total, 1, p_by, public.kanjo_now())
  returning * into d;
  insert into public.payment_allocations (payment_id, bill_id, amount_kobo)
  select d.id, (x->>'document_id')::bigint, (x->>'amount_kobo')::bigint from jsonb_array_elements(p_allocations) x;
  if p_proof is not null then
    if exists (select 1 from public.evidence where outlet_id = p_outlet and sha256 = p_proof->>'sha256') then
      raise exception 'this screenshot is already attached to another record';
    end if;
    insert into public.evidence (outlet_id, document_id, kind, storage_path, sha256, mime, bytes, uploaded_by)
    values (p_outlet, d.id, 'payment_proof', p_proof->>'path', p_proof->>'sha256', p_proof->>'mime', (p_proof->>'bytes')::int, p_by);
  end if;
  eid := public.post_entry(p_outlet, today, 'payment', p_entry->>'memo', 'doc:' || d.id, lines, p_entry->>'rule_version', p_by);
  update public.documents set status = 'posted', entry_id = eid where id = d.id;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(p_outlet, '{gm,accountant}', null, 'payment', 'Supplier paid',
    public.person_name(p_by) || ' paid ' || sup || ' ' || public.naira(total) || ' (' || btrim(p_reference) || ')', '/payments', p_by);
  return jsonb_build_object('status', 'posted', 'document_id', d.id, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- who sees what
alter table public.notifications enable row level security;
alter table public.requests enable row level security;
alter table public.bill_due_dates enable row level security;
alter table public.payment_allocations enable row level security;

create policy notifications_own on public.notifications for select to authenticated using (person_id = auth.uid());
create policy requests_managers on public.requests for select to authenticated
  using (public.has_role(outlet_id, array['gm', 'owner', 'accountant']::public.app_role[]));
create policy requests_own on public.requests for select to authenticated
  using (created_by = auth.uid() and public.has_role(outlet_id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[]));
-- The GM sees supplier payments and due dates, read only; staff see neither.
create policy documents_gm_payments on public.documents for select to authenticated
  using (public.has_role(outlet_id, array['gm']::public.app_role[]) and doc_type = 'payment');
create policy due_dates_managers on public.bill_due_dates for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id and public.has_role(d.outlet_id, array['gm', 'owner', 'accountant']::public.app_role[])));
create policy allocations_managers on public.payment_allocations for select to authenticated
  using (exists (select 1 from public.documents d where d.id = payment_id and public.has_role(d.outlet_id, array['gm', 'owner', 'accountant']::public.app_role[])));

-- ---------------------------------------------------------------- privileges
revoke all on public.notifications, public.requests, public.bill_due_dates, public.payment_allocations, public.bill_dues from anon, authenticated;
grant select on public.notifications, public.requests, public.bill_due_dates, public.payment_allocations, public.bill_dues to authenticated;
grant all on public.notifications, public.requests, public.bill_due_dates, public.payment_allocations, public.bill_dues to service_role;
grant usage on all sequences in schema public to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.notify(uuid, text[], uuid[], text, text, text, text, uuid)', 'public.read_notifications(uuid, bigint[])',
    'public.add_supplier(uuid, uuid, text, text, text, text, int)', 'public.decide_supplier(uuid, uuid, boolean, text)',
    'public.update_supplier(uuid, uuid, text, text, text, int)', 'public.mark_order_sent(bigint, uuid, date, text)',
    'public.submit_request(uuid, uuid, text, text, text, bigint, date)', 'public.review_request(bigint, uuid, text, text)',
    'public.close_request(bigint, uuid, text)', 'public.link_bill_order(bigint, bigint, uuid)',
    'public.submit_typed_bill(uuid, uuid, text, jsonb, jsonb, jsonb, text, text[], text, text, text[])',
    'public.add_bill_photo(bigint, uuid, text, text, text, text, int)', 'public.set_due_date(bigint, uuid, date, text)',
    'public.pay_bills(uuid, uuid, text, uuid, text, text, jsonb, jsonb, jsonb)', 'public.outstanding(bigint)', 'public.person_name(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
