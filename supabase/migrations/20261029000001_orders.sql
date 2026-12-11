-- Kanjō, app phase 2: orders and expected deliveries.
-- The chef asks; the GM approves, trims or sends an order on to the owner; an approved order is what tomorrow's bill is
-- checked against. A standing order repeats daily until stopped. Each expected delivery ends received or "didn't come".

create type public.order_status as enum ('submitted', 'escalated', 'approved', 'rejected');

-- ---------------------------------------------------------------- what the chef typed, and how Claude sorted it
create table public.order_requests (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  created_by uuid not null references public.people(id),
  text text not null,
  reader text not null check (reader in ('on', 'off', 'failed')),
  model text,
  prompt_version text,
  schema_version text,
  outcome text check (outcome in ('ok', 'refused', 'truncated', 'invalid')),
  fields jsonb,
  created_at timestamptz not null default now()
);

create table public.orders (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  supplier_id uuid not null references public.suppliers(id),
  request_id bigint references public.order_requests(id),
  for_date date not null,                  -- the day it should arrive; a standing order starts here
  status public.order_status not null default 'submitted',
  revision int not null default 1,         -- a GM's or the owner's trim writes a new revision of the lines
  standing boolean not null default false,
  standing_until date,                     -- the last day a stopped standing order was expected
  note text,
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  escalated_by uuid references public.people(id),
  escalated_at timestamptz,
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  self_approved boolean not null default false,
  constraint decider_is_not_creator check (decided_by is null or decided_by <> created_by or self_approved)
);
create index orders_outlet_date on public.orders (outlet_id, for_date);
create index orders_outlet_status on public.orders (outlet_id, status);

create table public.order_lines (
  order_id bigint not null references public.orders(id),
  revision int not null,
  line_no int not null,
  item text not null,
  item_key text not null,
  qty_milli bigint not null check (qty_milli > 0),
  unit_price_kobo bigint check (unit_price_kobo >= 0),   -- the last approved price; empty for an item never bought
  amount_kobo bigint check (amount_kobo >= 0),
  primary key (order_id, revision, line_no)
);

create table public.order_deliveries (
  order_id bigint not null references public.orders(id),
  delivery_date date not null,
  status text not null check (status in ('received', 'didnt_come')),
  document_id bigint references public.documents(id),
  marked_by uuid not null references public.people(id),
  marked_at timestamptz not null default now(),
  note text,
  primary key (order_id, delivery_date)    -- each expected delivery ends once
);

-- A bill received against an order says which, and for which day.
alter table public.documents add column order_id bigint references public.orders(id), add column delivery_date date;

-- ---------------------------------------------------------------- guards
create trigger order_requests_insert_only before update or delete on public.order_requests for each row execute function public.forbid_edit();
create trigger order_lines_insert_only before update or delete on public.order_lines for each row execute function public.forbid_edit();
create trigger order_deliveries_insert_only before update or delete on public.order_deliveries for each row execute function public.forbid_edit();
create trigger order_requests_no_truncate before truncate on public.order_requests for each statement execute function public.forbid_edit();
create trigger order_lines_no_truncate before truncate on public.order_lines for each statement execute function public.forbid_edit();
create trigger order_deliveries_no_truncate before truncate on public.order_deliveries for each statement execute function public.forbid_edit();
create trigger orders_no_truncate before truncate on public.orders for each statement execute function public.forbid_edit();

create or replace function public.guard_orders() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then
    raise exception 'orders change only through their database functions';
  end if;
  if tg_op = 'DELETE' then raise exception 'orders are never deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.outlet_id <> old.outlet_id or new.supplier_id <> old.supplier_id or new.created_by <> old.created_by or new.for_date <> old.for_date then
      raise exception 'an order keeps its outlet, supplier, author and day';
    end if;
    if new.status <> old.status and old.status::text || '>' || new.status::text not in
       ('submitted>escalated', 'submitted>approved', 'submitted>rejected', 'escalated>approved', 'escalated>rejected') then
      raise exception 'an order moves from % to %: refused', old.status, new.status;
    end if;
    if old.status = 'rejected' then raise exception 'a rejected order is frozen'; end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger orders_guard before insert or update or delete on public.orders for each row execute function public.guard_orders();

-- ---------------------------------------------------------------- who may order
create or replace function public.can_order(p_outlet uuid, p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    where m.person_id = p_person and m.outlet_id = p_outlet
      and m.active_from <= current_date and (m.active_to is null or m.active_to >= current_date)
      and (m.role in ('gm', 'owner') or (m.role = 'staff' and 'ordering' = any (m.duties))))
$$;

-- For row-level security: does the signed-in person carry a duty here?
create or replace function public.has_duty(p_outlet uuid, p_duty text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    where m.person_id = auth.uid() and m.outlet_id = p_outlet and m.role = 'staff' and p_duty = any (m.duties)
      and m.active_from <= current_date and (m.active_to is null or m.active_to >= current_date))
$$;

-- ---------------------------------------------------------------- ordering, step by step
create or replace function public.record_order_request(p_outlet uuid, p_by uuid, p_text text, p_reader text, p_model text,
  p_prompt text, p_schema text, p_outcome text, p_fields jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare r bigint;
begin
  if not public.can_order(p_outlet, p_by) then raise exception 'this person can''t place orders at this outlet'; end if;
  insert into public.order_requests (outlet_id, created_by, text, reader, model, prompt_version, schema_version, outcome, fields)
  values (p_outlet, p_by, p_text, p_reader, p_model, p_prompt, p_schema, p_outcome, p_fields) returning id into r;
  return r;
end $$;

create or replace function public.write_order_lines(p_order bigint, p_revision int, p_lines jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.order_lines (order_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo)
  select p_order, p_revision, t.ord, t.x->>'item', t.x->>'item_key', (t.x->>'qty_milli')::bigint,
         nullif(t.x->>'unit_price_kobo', '')::bigint, nullif(t.x->>'amount_kobo', '')::bigint
  from jsonb_array_elements(p_lines) with ordinality as t(x, ord)
$$;

-- An order from the chef waits for the GM. One the GM places waits for the owner: nobody approves their own.
-- The owner's own order stands at once, marked self-approved for the accountant.
create or replace function public.submit_order(p_outlet uuid, p_by uuid, p_supplier uuid, p_for_date date, p_lines jsonb,
  p_request bigint default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o bigint; s public.order_status; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]);
begin
  if not public.can_order(p_outlet, p_by) then raise exception 'this person can''t place orders at this outlet'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier and outlet_id = p_outlet and active) then
    raise exception 'pick a supplier from this outlet''s list';
  end if;
  if p_for_date < public.business_date_for(public.kanjo_now()) then raise exception 'an order is for today or a later day'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'an order needs at least one item'; end if;
  s := case when owner then 'approved'
            when public.member_has_role(p_outlet, p_by, array['gm']::public.app_role[]) then 'escalated' else 'submitted' end;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.orders (outlet_id, supplier_id, request_id, for_date, status, note, created_by, escalated_by, escalated_at,
                             decided_by, decided_at, self_approved)
  values (p_outlet, p_supplier, p_request, p_for_date, s, nullif(btrim(coalesce(p_note, '')), ''), p_by,
          case when s = 'escalated' then p_by end, case when s = 'escalated' then public.kanjo_now() end,
          case when owner then p_by end, case when owner then public.kanjo_now() end, owner)
  returning id into o;
  perform public.write_order_lines(o, 1, p_lines);
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('order_id', o, 'status', s);
end $$;

-- Approve (with any trims as a new revision), send on to the owner, or reject with a note.
create or replace function public.review_order(p_order bigint, p_by uuid, p_action text, p_lines jsonb default null,
  p_standing boolean default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype; is_owner boolean; is_gm boolean; self boolean; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into o from public.orders where id = p_order for update;
  if not found or o.status not in ('submitted', 'escalated') then raise exception 'this order is already decided'; end if;
  is_owner := public.member_has_role(o.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(o.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner decides orders'; end if;
  if o.status = 'escalated' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = o.created_by;
  if self and not is_owner then raise exception 'you placed this order, so the owner decides it'; end if;
  if p_action = 'reject' and v_note is null then raise exception 'say why in a note'; end if;
  if p_action = 'escalate' and (o.status <> 'submitted' or is_owner) then raise exception 'only the GM sends an order on to the owner'; end if;
  if p_action not in ('approve', 'escalate', 'reject') then raise exception 'unknown action %', p_action; end if;

  perform set_config('kanjo.writer', 'fn', true);
  if p_lines is not null and p_action <> 'reject' then
    if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'an order needs at least one item; reject it instead'; end if;
    update public.orders set revision = revision + 1 where id = o.id returning * into o;
    perform public.write_order_lines(o.id, o.revision, p_lines);
  end if;
  if p_action = 'approve' then
    update public.orders set status = 'approved', standing = coalesce(p_standing, standing), decided_by = p_by, decided_at = public.kanjo_now(),
      self_approved = self, note = coalesce(v_note, note)
    where id = o.id;
  elsif p_action = 'escalate' then
    update public.orders set status = 'escalated', escalated_by = p_by, escalated_at = public.kanjo_now(), note = coalesce(v_note, note) where id = o.id;
  else
    update public.orders set status = 'rejected', decided_by = p_by, decided_at = public.kanjo_now(), self_approved = self, note = v_note where id = o.id;
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', case p_action when 'approve' then 'approved' when 'escalate' then 'escalated' else 'rejected' end);
end $$;

-- Turn an approved order into a daily standing order, or stop one: it is still expected today, not from tomorrow.
create or replace function public.set_standing(p_order bigint, p_by uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order for update;
  if not found or o.status <> 'approved' then raise exception 'only an approved order can repeat'; end if;
  if not public.member_has_role(o.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner changes a standing order'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_on then
    update public.orders set standing = true, standing_until = null where id = o.id;
  else
    update public.orders set standing_until = greatest(public.business_date_for(public.kanjo_now()), o.for_date) where id = o.id;
  end if;
  perform set_config('kanjo.writer', '', true);
end $$;

create or replace function public.expected_on(o public.orders, p_date date) returns boolean
language sql immutable as $$
  select o.status = 'approved' and (o.for_date = p_date or (o.standing and o.for_date <= p_date and (o.standing_until is null or o.standing_until >= p_date)))
$$;

-- The delivery didn't arrive. Recorded once; the GM sees it on Today and in Orders.
create or replace function public.mark_didnt_come(p_order bigint, p_date date, p_by uuid, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order;
  if not found or not public.can_receive(o.outlet_id, p_by) then raise exception 'this person can''t receive deliveries at this outlet'; end if;
  if not public.expected_on(o, p_date) then raise exception 'that order isn''t expected that day'; end if;
  if p_date > public.business_date_for(public.kanjo_now()) then raise exception 'a delivery can''t be missed before its day'; end if;
  if exists (select 1 from public.order_deliveries where order_id = o.id and delivery_date = p_date) then
    raise exception 'that delivery is already marked';
  end if;
  insert into public.order_deliveries (order_id, delivery_date, status, marked_by, note)
  values (o.id, p_date, 'didnt_come', p_by, nullif(btrim(coalesce(p_note, '')), ''));
end $$;

-- The day's expected deliveries, as the reader may see them (security invoker: row-level security applies).
create or replace function public.expected_deliveries(p_outlet uuid, p_date date)
returns table (order_id bigint, supplier_id uuid, standing boolean, total_kobo bigint, priced boolean, status text,
               document_id bigint, marked_by uuid, marked_at timestamptz, note text)
language sql stable security invoker set search_path = public as $$
  select o.id, o.supplier_id, o.standing,
         coalesce((select sum(l.amount_kobo) from public.order_lines l where l.order_id = o.id and l.revision = o.revision), 0)::bigint,
         not exists (select 1 from public.order_lines l where l.order_id = o.id and l.revision = o.revision and l.amount_kobo is null),
         coalesce(d.status, 'expected'), d.document_id, d.marked_by, d.marked_at, d.note
  from public.orders o
  left join public.order_deliveries d on d.order_id = o.id and d.delivery_date = p_date
  where o.outlet_id = p_outlet and public.expected_on(o, p_date)
  order by o.id
$$;

-- Sending a bill, as before, now tied to the order it was received against: the order must be approved, from the same
-- supplier and expected today, and its delivery is then marked received.
create or replace function public.submit_bill(p_document bigint, p_by uuid, p_bill jsonb, p_lines jsonb, p_checks jsonb,
  p_verdict text, p_flags text[], p_policy text, p_rule text, p_entry jsonb,
  p_send_to_reviewer boolean default false, p_duplicate_override boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; o public.orders%rowtype; eid bigint; xid bigint; route public.app_role; all_ok boolean; why text[];
begin
  select * into d from public.documents where id = p_document for update;
  if not found then raise exception 'no such bill'; end if;
  if d.created_by <> p_by then raise exception 'only whoever entered the bill sends it'; end if;
  if d.status <> 'draft' then raise exception 'this bill was already sent'; end if;
  if not public.can_receive(d.outlet_id, p_by) then raise exception 'this person can''t receive bills at this outlet'; end if;
  if d.blind_total_kobo is null then raise exception 'type the total from the paper first'; end if;
  if (p_bill->>'amount_kobo')::bigint is distinct from d.blind_total_kobo then raise exception 'the amount must be the total typed from the paper'; end if;
  if not exists (select 1 from public.evidence where document_id = d.id and kind = 'bill_photo')
     or not exists (select 1 from public.evidence where document_id = d.id and kind = 'goods_photo') then
    raise exception 'a bill needs its bill photo and its goods photo';
  end if;
  if p_verdict not in ('post', 'exception', 'owner', 'question', 'blocked') then raise exception 'unknown verdict %', p_verdict; end if;
  if p_verdict in ('question', 'blocked') and not (p_send_to_reviewer or p_duplicate_override) then
    raise exception 'nothing to send: fix the bill first';
  end if;
  if p_duplicate_override and p_verdict <> 'blocked' then raise exception 'only a bill already in the books needs an override'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  update public.documents set
    supplier_id = nullif(p_bill->>'supplier_id', '')::uuid,
    printed_supplier = nullif(p_bill->>'printed_supplier', ''),
    invoice_no = nullif(upper(btrim(coalesce(p_bill->>'invoice_no', ''))), ''),
    no_invoice_no = coalesce((p_bill->>'no_invoice_no')::boolean, false),
    bill_date = nullif(p_bill->>'bill_date', '')::date,
    mode = nullif(p_bill->>'mode', ''),
    amount_kobo = d.blind_total_kobo,
    reader = coalesce(nullif(p_bill->>'reader', ''), 'off'),
    revision = 1,
    duplicate_override = p_duplicate_override,
    business_date = public.business_date_for(public.kanjo_now()),
    submitted_at = public.kanjo_now()
  where id = d.id returning * into d;

  if nullif(p_bill->>'order_id', '') is not null then
    select * into o from public.orders where id = (p_bill->>'order_id')::bigint;
    if not found or o.outlet_id <> d.outlet_id or o.status <> 'approved' then raise exception 'that order isn''t approved for this outlet'; end if;
    if o.supplier_id is distinct from d.supplier_id then raise exception 'the bill''s supplier isn''t the order''s supplier'; end if;
    if not public.expected_on(o, d.business_date) then raise exception 'that order isn''t expected today'; end if;
    if exists (select 1 from public.order_deliveries where order_id = o.id and delivery_date = d.business_date) then
      raise exception 'that delivery is already marked';
    end if;
    update public.documents set order_id = o.id, delivery_date = d.business_date where id = d.id;
    insert into public.order_deliveries (order_id, delivery_date, status, document_id, marked_by) values (o.id, d.business_date, 'received', d.id, p_by);
  end if;

  insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
  select d.id, 1, t.ord, t.x->>'item', t.x->>'item_key', (t.x->>'qty_milli')::bigint, (t.x->>'unit_price_kobo')::bigint,
         (t.x->>'amount_kobo')::bigint, coalesce(t.x->>'source', 'typed')
  from jsonb_array_elements(coalesce(p_lines, '[]')) with ordinality as t(x, ord);
  perform public.record_checks(d.id, 1, 1, p_checks, p_verdict, p_flags, p_rule, p_policy, p_by);
  select bool_and((c->>'ok')::boolean) into all_ok from jsonb_array_elements(p_checks) c;

  if p_verdict = 'post' and not p_send_to_reviewer then
    if not coalesce(all_ok, false) then raise exception 'a bill posts only when every check passes'; end if;
    eid := public.post_document(d.id, p_entry);
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'posted', 'entry_id', eid, 'document_id', d.id);
  end if;

  route := case when p_verdict in ('owner', 'blocked') or public.member_has_role(d.outlet_id, p_by, array['gm', 'owner']::public.app_role[])
                then 'owner' else 'gm' end;
  select coalesce(array_agg(c->>'detail') filter (where not (c->>'ok')::boolean), '{}') into why from jsonb_array_elements(p_checks) c;
  update public.documents set status = 'exception' where id = d.id;
  insert into public.exceptions (outlet_id, document_id, kind, reasons, assigned_role, opened_by)
  values (d.outlet_id, d.id, coalesce(p_flags[1], p_verdict), why, route, p_by) returning id into xid;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', 'exception', 'exception_id', xid, 'assigned_role', route, 'document_id', d.id);
exception when unique_violation then
  raise exception 'this invoice is already in the books for this supplier';
end $$;

-- ---------------------------------------------------------------- who sees what
alter table public.order_requests enable row level security;
alter table public.orders enable row level security;
alter table public.order_lines enable row level security;
alter table public.order_deliveries enable row level security;

-- The GM, the owner and the accountant see every order; whoever placed one sees it; receivers see approved orders,
-- prices included, so they know what's coming and what it should cost.
create policy orders_managers on public.orders for select to authenticated
  using (public.has_role(outlet_id, array['gm', 'owner', 'accountant']::public.app_role[]));
create policy orders_own on public.orders for select to authenticated
  using (created_by = auth.uid() and public.has_role(outlet_id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[]));
create policy orders_receivers on public.orders for select to authenticated
  using (status = 'approved' and public.has_duty(outlet_id, 'receiving'));
create policy order_lines_follow on public.order_lines for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id));
create policy order_deliveries_follow on public.order_deliveries for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id));
create policy order_requests_own_or_managers on public.order_requests for select to authenticated
  using (created_by = auth.uid() or public.has_role(outlet_id, array['gm', 'owner']::public.app_role[]));

-- ---------------------------------------------------------------- privileges
revoke all on public.order_requests, public.orders, public.order_lines, public.order_deliveries from anon, authenticated;
grant select on public.order_requests, public.orders, public.order_lines, public.order_deliveries to authenticated;
grant all on public.order_requests, public.orders, public.order_lines, public.order_deliveries to service_role;
grant usage on all sequences in schema public to service_role;

revoke execute on function public.can_order(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.record_order_request(uuid, uuid, text, text, text, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.write_order_lines(bigint, int, jsonb) from public, anon, authenticated;
revoke execute on function public.submit_order(uuid, uuid, uuid, date, jsonb, bigint, text) from public, anon, authenticated;
revoke execute on function public.review_order(bigint, uuid, text, jsonb, boolean, text) from public, anon, authenticated;
revoke execute on function public.set_standing(bigint, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.mark_didnt_come(bigint, date, uuid, text) from public, anon, authenticated;
revoke execute on function public.submit_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.expected_deliveries(uuid, date) from public, anon;
grant execute on function public.can_order(uuid, uuid) to service_role;
grant execute on function public.record_order_request(uuid, uuid, text, text, text, text, text, text, jsonb) to service_role;
grant execute on function public.submit_order(uuid, uuid, uuid, date, jsonb, bigint, text) to service_role;
grant execute on function public.review_order(bigint, uuid, text, jsonb, boolean, text) to service_role;
grant execute on function public.set_standing(bigint, uuid, boolean) to service_role;
grant execute on function public.mark_didnt_come(bigint, date, uuid, text) to service_role;
grant execute on function public.submit_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb, boolean, boolean) to service_role;
grant execute on function public.expected_deliveries(uuid, date) to authenticated, service_role;
