-- Kanjō, app phase 4: the owner's money. Costs typed as one line (the owner's post at once; the GM's and the accountant's
-- wait for him), supplier advances and setting them against bills, unlocking a locked day with a written reason, and
-- adjustments the accountant proposes and the owner approves.

-- ---------------------------------------------------------------- costs
create table public.costs (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  line text not null,                                   -- as typed
  what text not null check (length(btrim(what)) >= 2),
  amount_kobo bigint not null check (amount_kobo > 0),
  head text not null check (head in ('6100', '6200', '6300', '6400', '6500', '6600', '6700', '6800')),
  head_source text not null check (head_source in ('words', 'claude', 'person')),
  paid_by text not null check (paid_by in ('bank', 'cash', 'accrued')),
  status text not null default 'proposed' check (status in ('proposed', 'posted', 'rejected')),
  proposed_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  note text,
  self_approved boolean not null default false,
  entry_id bigint unique references public.journal_entries(id),
  constraint decider_is_not_proposer check (decided_by is null or decided_by <> proposed_by or self_approved)
);
create index costs_outlet_status on public.costs (outlet_id, status);

create or replace function public.guard_costs() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception 'costs change only through their database functions'; end if;
  if tg_op = 'DELETE' then raise exception 'costs are never deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.amount_kobo <> old.amount_kobo or new.proposed_by <> old.proposed_by or new.paid_by <> old.paid_by then
      raise exception 'a cost keeps its amount, author and how it was paid';
    end if;
    -- Once decided, the only change left is linking the entry it posted.
    if old.status <> 'proposed' and (new.status <> old.status or new.head <> old.head or old.entry_id is not null) then
      raise exception 'a decided cost is frozen';
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger costs_guard before insert or update or delete on public.costs for each row execute function public.guard_costs();

-- The cost entry must be exactly: the head debited, and the bank, the till or accrued expenses credited, by the amount.
create or replace function public.post_cost(c public.costs, p_entry jsonb) returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare l jsonb := p_entry->'lines';
begin
  if jsonb_array_length(l) <> 2 or public.entry_side(l, c.head, 'debit') <> c.amount_kobo
     or public.entry_side(l, case c.paid_by when 'bank' then '1020' when 'cash' then '1000' else '2200' end, 'credit') <> c.amount_kobo then
    raise exception 'the entry doesn''t match the cost';
  end if;
  return public.post_entry(c.outlet_id, public.business_date_for(public.kanjo_now()), 'cost', p_entry->>'memo', 'cost:' || c.id, l, p_entry->>'rule_version', c.proposed_by);
end $$;

-- The owner's cost posts at once; the GM's or the accountant's waits for them. Staff never record costs.
create or replace function public.submit_cost(p_outlet uuid, p_by uuid, p_line text, p_what text, p_amount bigint, p_head text, p_head_source text,
  p_paid_by text, p_entry jsonb default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]); eid bigint;
begin
  if not public.member_has_role(p_outlet, p_by, array['gm', 'owner', 'accountant']::public.app_role[]) then raise exception 'only the GM, the accountant or the owner records costs'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, status, proposed_by, decided_by, decided_at, self_approved)
  values (p_outlet, public.business_date_for(public.kanjo_now()), btrim(p_line), btrim(p_what), p_amount, p_head, p_head_source, p_paid_by,
          case when owner then 'posted' else 'proposed' end, p_by, case when owner then p_by end, case when owner then public.kanjo_now() end, owner)
  returning * into c;
  if owner then
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    perform public.notify(p_outlet, '{owner}', null, 'cost', 'Cost to approve',
      public.person_name(p_by) || ': ' || c.what || ', ' || public.naira(c.amount_kobo) || case c.paid_by when 'cash' then ' from the till' when 'bank' then ' by bank' else ', still owed' end,
      '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', case when owner then 'posted' else 'proposed' end, 'entry_id', eid);
end $$;

create or replace function public.decide_cost(p_cost bigint, p_by uuid, p_approve boolean, p_note text default null, p_head text default null, p_entry jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; eid bigint; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into c from public.costs where id = p_cost for update;
  if not found or c.status <> 'proposed' then raise exception 'this cost is already decided'; end if;
  if not public.member_has_role(c.outlet_id, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner approves costs'; end if;
  if not p_approve and v_note is null then raise exception 'say why in a note'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_approve then
    update public.costs set head = coalesce(p_head, head), head_source = case when p_head is not null and p_head <> head then 'person' else head_source end,
      status = 'posted', decided_by = p_by, decided_at = public.kanjo_now(), note = v_note
    where id = c.id returning * into c;
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    update public.costs set status = 'rejected', decided_by = p_by, decided_at = public.kanjo_now(), note = v_note where id = c.id;
  end if;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(c.outlet_id, null, array[c.proposed_by], 'cost', case when p_approve then 'Cost approved' else 'Cost not approved' end,
    c.what || ', ' || public.naira(c.amount_kobo) || coalesce(': ' || v_note, '.'), '/costs', p_by);
  return jsonb_build_object('status', case when p_approve then 'posted' else 'rejected' end, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- supplier advances
alter table public.documents add column advance boolean not null default false;   -- a payment made before any bill

create or replace function public.pay_advance(p_outlet uuid, p_by uuid, p_doc_key text, p_supplier uuid, p_method text, p_reference text, p_amount bigint,
  p_entry jsonb, p_proof jsonb default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; l jsonb := p_entry->'lines'; eid bigint; sup text;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner pays an advance'; end if;
  select name into sup from public.suppliers where id = p_supplier and outlet_id = p_outlet and active;
  if sup is null then raise exception 'pick an approved supplier from this outlet''s list'; end if;
  if p_method not in ('bank', 'cash') then raise exception 'say whether it was a bank transfer or cash'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'an advance must be more than zero'; end if;
  if length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the bank reference, or say how it was paid'; end if;
  if exists (select 1 from public.documents where doc_key = p_doc_key) then raise exception 'this advance was already recorded'; end if;
  if jsonb_array_length(l) <> 2 or public.entry_side(l, '1400', 'debit') <> p_amount
     or not exists (select 1 from jsonb_array_elements(l) x where x->>'account' = '1400' and (x->>'supplier')::uuid = p_supplier)
     or public.entry_side(l, case p_method when 'bank' then '1020' else '1000' end, 'credit') <> p_amount then
    raise exception 'the entry doesn''t match the advance';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, method, amount_kobo, revision, created_by, submitted_at, advance)
  values (p_outlet, 'payment', p_doc_key, 'draft', public.business_date_for(public.kanjo_now()), p_supplier, btrim(p_reference), p_method, p_amount, 1, p_by, public.kanjo_now(), true)
  returning * into d;
  if p_proof is not null then
    if exists (select 1 from public.evidence where outlet_id = p_outlet and sha256 = p_proof->>'sha256') then raise exception 'this screenshot is already attached to another record'; end if;
    insert into public.evidence (outlet_id, document_id, kind, storage_path, sha256, mime, bytes, uploaded_by)
    values (p_outlet, d.id, 'payment_proof', p_proof->>'path', p_proof->>'sha256', p_proof->>'mime', (p_proof->>'bytes')::int, p_by);
  end if;
  eid := public.post_entry(p_outlet, d.business_date, 'advance', p_entry->>'memo', 'doc:' || d.id, l, p_entry->>'rule_version', p_by);
  update public.documents set status = 'posted', entry_id = eid where id = d.id;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(p_outlet, '{gm,accountant}', null, 'payment', 'Advance paid',
    public.person_name(p_by) || ' paid ' || sup || ' ' || public.naira(p_amount) || ' in advance (' || btrim(p_reference) || ')', '/payments', p_by);
  return jsonb_build_object('document_id', d.id, 'entry_id', eid);
end $$;

create or replace function public.advance_left(p_advance bigint) returns bigint
language sql stable security definer set search_path = public as $$
  select d.amount_kobo - coalesce((select sum(a.amount_kobo) from public.payment_allocations a where a.payment_id = d.id), 0)
  from public.documents d where d.id = p_advance and d.advance and d.status = 'posted'
$$;

-- Sets part or all of an advance against a bill of the same supplier: never more than the advance has left or the bill owes.
create or replace function public.apply_advance(p_advance bigint, p_bill bigint, p_by uuid, p_amount bigint, p_entry jsonb) returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare a public.documents%rowtype; b public.documents%rowtype; l jsonb := p_entry->'lines'; eid bigint;
begin
  select * into a from public.documents where id = p_advance for update;
  select * into b from public.documents where id = p_bill;
  if a.id is null or not a.advance or a.status <> 'posted' then raise exception 'that isn''t an advance in the books'; end if;
  if not public.member_has_role(a.outlet_id, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner sets an advance against a bill'; end if;
  if b.id is null or b.supplier_id is distinct from a.supplier_id or b.outlet_id <> a.outlet_id then raise exception 'the bill must be from the same supplier'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'the amount must be more than zero'; end if;
  if p_amount > coalesce(public.advance_left(a.id), 0) then raise exception 'the advance has only % left', public.naira(coalesce(public.advance_left(a.id), 0)); end if;
  if p_amount > coalesce(public.outstanding(b.id), 0) then raise exception 'the bill owes only %', public.naira(coalesce(public.outstanding(b.id), 0)); end if;
  if exists (select 1 from public.payment_allocations where payment_id = a.id and bill_id = b.id) then raise exception 'this advance is already set against that bill'; end if;
  if jsonb_array_length(l) <> 2 or public.entry_side(l, '2000', 'debit') <> p_amount or public.entry_side(l, '1400', 'credit') <> p_amount
     or exists (select 1 from jsonb_array_elements(l) x where (x->>'supplier')::uuid is distinct from a.supplier_id) then
    raise exception 'the entry doesn''t match';
  end if;
  eid := public.post_entry(a.outlet_id, public.business_date_for(public.kanjo_now()), 'advance', p_entry->>'memo', 'advance:' || a.id || ':bill:' || b.id, l, p_entry->>'rule_version', p_by);
  insert into public.payment_allocations (payment_id, bill_id, amount_kobo) values (a.id, b.id, p_amount);
  return eid;
end $$;

-- ---------------------------------------------------------------- unlocking a locked day
-- The owner reopens a locked day with a written reason. It relocks at the next 11:00 by itself. A final day stays final:
-- a correction to it posts to today.
create or replace function public.unlock_business_day(p_outlet uuid, p_date date, p_by uuid, p_reason text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare t timestamptz := public.kanjo_now(); local timestamp := t at time zone 'Asia/Kolkata'; until timestamptz;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner can unlock a day'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'say why the day is being reopened'; end if;
  if exists (select 1 from public.business_days where outlet_id = p_outlet and business_date = p_date and state = 'final') then
    raise exception 'this day is final; post the correction to today, linked to it';
  end if;
  if public.day_accepts_entries(p_outlet, p_date) then raise exception 'this day isn''t locked'; end if;
  until := ((local::date + case when local::time < time '11:00' then 0 else 1 end)::timestamp + time '11:00') at time zone 'Asia/Kolkata';
  insert into public.business_days (outlet_id, business_date, state) values (p_outlet, p_date, 'locked') on conflict (outlet_id, business_date) do nothing;
  update public.business_days set unlocked_until = until, unlock_reason = btrim(p_reason) where outlet_id = p_outlet and business_date = p_date;
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'unlock_day', jsonb_build_object('outlet', p_outlet, 'date', p_date, 'reason', btrim(p_reason), 'until', until));
  perform public.notify(p_outlet, '{gm,accountant}', null, 'day', 'Day unlocked: ' || public.day_label(p_date),
    'The owner reopened it until ' || to_char(until at time zone 'Asia/Kolkata', 'HH24:MI Dy FMDD Mon') || ': ' || btrim(p_reason), '/today?date=' || p_date, p_by);
  return until;
end $$;

-- ---------------------------------------------------------------- adjustments
alter table public.adjustment_requests
  add column business_date date,
  add column lines jsonb,
  add column status text not null default 'proposed' check (status in ('proposed', 'posted', 'rejected')),
  add column decision_note text,
  add column self_approved boolean not null default false,
  add column entry_id bigint unique references public.journal_entries(id);
alter table public.adjustment_requests drop constraint proposer_cannot_approve;
alter table public.adjustment_requests add constraint proposer_cannot_approve check (approved_by is null or approved_by <> proposed_by or self_approved);

-- The accountant proposes a correcting entry with a reason; the owner approves it. The owner's own posts at once, marked.
create or replace function public.propose_adjustment(p_outlet uuid, p_by uuid, p_reason text, p_lines jsonb, p_memo text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.adjustment_requests%rowtype; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]); eid bigint;
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner proposes adjustments'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'say why the books need adjusting'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2
     or (select sum(coalesce((x->>'debit')::bigint, 0)) - sum(coalesce((x->>'credit')::bigint, 0)) from jsonb_array_elements(p_lines) x) <> 0 then
    raise exception 'an adjustment needs at least two lines, and its debits must equal its credits';
  end if;
  insert into public.adjustment_requests (outlet_id, proposed_by, reason, business_date, lines, status, approved_by, approved_at, self_approved)
  values (p_outlet, p_by, btrim(p_reason), public.business_date_for(public.kanjo_now()), p_lines, 'proposed', null, null, false)
  returning * into r;
  if owner then
    eid := public.post_entry(p_outlet, r.business_date, 'adjustment', coalesce(nullif(btrim(p_memo), ''), 'Adjustment: ' || btrim(p_reason)), 'adj:' || r.id, p_lines, 'posting-1.0', p_by);
    update public.adjustment_requests set status = 'posted', approved_by = p_by, approved_at = public.kanjo_now(), self_approved = true, entry_id = eid where id = r.id;
  else
    perform public.notify(p_outlet, '{owner}', null, 'adjustment', 'Adjustment to approve', public.person_name(p_by) || ': ' || btrim(p_reason), '/adjustments', p_by);
  end if;
  return jsonb_build_object('adjustment_id', r.id, 'status', case when owner then 'posted' else 'proposed' end);
end $$;

create or replace function public.decide_adjustment(p_adjustment bigint, p_by uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.adjustment_requests%rowtype; eid bigint; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into r from public.adjustment_requests where id = p_adjustment for update;
  if not found or r.status <> 'proposed' then raise exception 'this adjustment is already decided'; end if;
  if not public.member_has_role(r.outlet_id, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner approves adjustments'; end if;
  if not p_approve and v_note is null then raise exception 'say why in a note'; end if;
  if p_approve then
    eid := public.post_entry(r.outlet_id, public.business_date_for(public.kanjo_now()), 'adjustment', 'Adjustment: ' || r.reason, 'adj:' || r.id, r.lines, 'posting-1.0', r.proposed_by);
    update public.adjustment_requests set status = 'posted', approved_by = p_by, approved_at = public.kanjo_now(), decision_note = v_note, entry_id = eid where id = r.id;
  else
    update public.adjustment_requests set status = 'rejected', decision_note = v_note where id = r.id;
  end if;
  perform public.notify(r.outlet_id, null, array[r.proposed_by], 'adjustment', case when p_approve then 'Adjustment posted' else 'Adjustment not approved' end,
    r.reason || coalesce(': ' || v_note, '.'), '/adjustments', p_by);
  return jsonb_build_object('status', case when p_approve then 'posted' else 'rejected' end, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- who sees what
alter table public.costs enable row level security;
create policy costs_owner_accountant on public.costs for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy costs_own on public.costs for select to authenticated using (proposed_by = auth.uid());
revoke all on public.costs from anon, authenticated;
grant select on public.costs to authenticated;
grant all on public.costs to service_role;
grant all on public.adjustment_requests to service_role;
grant usage on all sequences in schema public to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.post_cost(public.costs, jsonb)', 'public.submit_cost(uuid, uuid, text, text, bigint, text, text, text, jsonb)',
    'public.decide_cost(bigint, uuid, boolean, text, text, jsonb)', 'public.pay_advance(uuid, uuid, text, uuid, text, text, bigint, jsonb, jsonb)',
    'public.advance_left(bigint)', 'public.apply_advance(bigint, bigint, uuid, bigint, jsonb)', 'public.unlock_business_day(uuid, date, uuid, text)',
    'public.propose_adjustment(uuid, uuid, text, jsonb, text)', 'public.decide_adjustment(bigint, uuid, boolean, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
