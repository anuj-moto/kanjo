-- Kanjō M1, part 2: every function scoped to its business, in India's words.
--
-- Each function whose latest definition used the naira text, the old three-argument membership_live, the old one-argument
-- policy_value or policy_in_force, the previous owner's name, the bank's name or the old city's time is redefined here
-- with the same signature, so the grants it has stay as they are. In short:
--   - amounts people read are money_text (₹, Indian grouping) instead of naira;
--   - every membership check asks membership_live(outlet, ...): nothing is live in a suspended business;
--   - limits come from the outlet's own business (policy_value(outlet, key), policy_in_force(business, date)), and new
--     limits are proposed and signed within the business of whoever does it;
--   - wording: the previous owner's name becomes "the owner" (or the person's own name where a notice says who did it),
--     the bank's name becomes "card", and the day relocks at 11:00 India time;
--   - Slack is queued only for a business that has it switched on; an emailed POS report finds only outlets of businesses
--     that take it by email; system_purchases answers a signed-in person only for their own outlet;
--   - save_pos_report keeps how the report's gross was read (with or before tax) and the round-off taken into sales.
-- add_outlet, set_outlet_details, assert_owner, assert_manages, set_pin and sign_in_with_pin change only where they must
-- (the calls and the wording, and add_outlet's business); part 2 of the people and platform work redefines them fully.
-- The old helpers go at the end, once nothing calls them.

-- public.check_line(), from 20261026000001_ledger_core.sql: the overpayment refusal names the amounts in rupees and "the owner".
create or replace function public.check_line() returns trigger
language plpgsql as $$
declare a public.accounts%rowtype; e_outlet uuid; s_outlet uuid; owed bigint;
begin
  select * into a from public.accounts where code = new.account_code;
  if a.needs_supplier and new.supplier_id is null then
    raise exception 'account % needs a supplier on every line', new.account_code;
  end if;
  if not a.needs_supplier and new.supplier_id is not null then
    raise exception 'account % does not take a supplier', new.account_code;
  end if;
  if new.supplier_id is not null then
    select outlet_id into e_outlet from public.journal_entries where id = new.entry_id;
    select outlet_id into s_outlet from public.suppliers where id = new.supplier_id;
    if s_outlet <> e_outlet then raise exception 'supplier belongs to another outlet'; end if;
  end if;
  if new.account_code = '2000' and new.debit_kobo > 0 then
    select coalesce(sum(credit_kobo - debit_kobo), 0) into owed
      from public.journal_lines where account_code = '2000' and supplier_id = new.supplier_id;
    if new.debit_kobo > owed then
      raise exception 'payable for this supplier is %; % would overpay (the owner must authorise an advance)', public.money_text(owed), public.money_text(new.debit_kobo);
    end if;
  end if;
  return new;
end $$;

-- public.close_day(uuid, date, uuid), from 20261103000001_people_limits.sql: refusal says "the owner".
create or replace function public.close_day(p_outlet uuid, p_date date, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner can close a day'; end if;
  insert into public.business_days (outlet_id, business_date, state, closed_by, closed_at)
  values (p_outlet, p_date, 'shift_closed', p_by, public.kanjo_now())
  on conflict (outlet_id, business_date) do update set state = 'shift_closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at
    where public.business_days.state = 'open';
end $$;

-- public.unlock_day(uuid, date, uuid, text, integer), from 20261112000001_week_test_fixes.sql: the owner check goes through member_has_role (live places only); "the owner".
create or replace function public.unlock_day(p_outlet uuid, p_date date, p_by uuid, p_reason text, p_minutes int default 60) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner can unlock a day'; end if;
  if p_reason is null or length(trim(p_reason)) = 0 then raise exception 'an unlock needs a reason'; end if;
  insert into public.business_days (outlet_id, business_date, state) values (p_outlet, p_date, 'locked')
    on conflict (outlet_id, business_date) do nothing;
  update public.business_days set unlocked_until = public.kanjo_now() + make_interval(mins => p_minutes), unlock_reason = p_reason
    where outlet_id = p_outlet and business_date = p_date;
  insert into public.audit_log (actor, action, detail)
    values (p_by, 'unlock_day', jsonb_build_object('outlet', p_outlet, 'date', p_date, 'reason', p_reason, 'minutes', p_minutes));
end $$;

-- public.has_role(uuid, app_role[]), from 20261103000001_people_limits.sql: membership_live(outlet, ...).
create or replace function public.has_role(p_outlet uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = auth.uid() and m.outlet_id = p_outlet and m.role = any (p_roles)
                 and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))
$$;

-- public.member_has_role(uuid, uuid, app_role[]), from 20261103000001_people_limits.sql: membership_live(outlet, ...).
create or replace function public.member_has_role(p_outlet uuid, p_person uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = p_person and m.outlet_id = p_outlet and m.role = any (p_roles)
                 and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))
$$;

-- public.can_receive(uuid, uuid), from 20261103000001_people_limits.sql: membership_live(outlet, ...).
create or replace function public.can_receive(p_outlet uuid, p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = p_person and m.outlet_id = p_outlet
                 and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
                 and (m.role in ('gm', 'owner') or (m.role = 'staff' and 'receiving' = any (m.duties))))
$$;

-- public.record_blind_total(bigint, uuid, bigint), from 20261028000001_receiving.sql: the refusal names the total in rupees, not kobo.
create or replace function public.record_blind_total(p_document bigint, p_by uuid, p_total bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype;
begin
  select * into d from public.documents where id = p_document for update;
  if not found then raise exception 'no such bill'; end if;
  if d.created_by <> p_by then raise exception 'only whoever is entering the bill types its total'; end if;
  if d.status <> 'draft' then raise exception 'this bill was already sent'; end if;
  if p_total is null or p_total <= 0 then raise exception 'a total must be more than zero'; end if;
  if d.blind_total_kobo is not null then
    if d.blind_total_kobo = p_total then return; end if;
    raise exception 'the total was already typed as %; it can''t change once the reading is shown', public.money_text(d.blind_total_kobo);
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.documents set blind_total_kobo = p_total, blind_total_at = public.kanjo_now() where id = d.id;
  perform set_config('kanjo.writer', '', true);
end $$;

-- public.record_checks(bigint, integer, integer, jsonb, text, text[], text, text, uuid), from 20261028000001_receiving.sql: the limits version must be one of the document's business (the foreign key is gone).
create or replace function public.record_checks(p_document bigint, p_run int, p_revision int, p_checks jsonb, p_verdict text,
  p_flags text[], p_rule text, p_policy text, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.documents d join public.outlets o on o.id = d.outlet_id
                 join public.policies p on p.business_id = o.business_id and p.version = p_policy
                 where d.id = p_document) then
    raise exception 'this business has no limits called %', p_policy;
  end if;
  insert into public.check_runs (document_id, run_no, revision, code, name, ok, detail, verdict, flags, rule_version, policy_version, run_by)
  select p_document, p_run, p_revision, c->>'code', c->>'name', (c->>'ok')::boolean, nullif(c->>'detail', ''),
         p_verdict, coalesce(p_flags, '{}'), p_rule, p_policy, p_by
  from jsonb_array_elements(p_checks) c;
end $$;

-- public.fix_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb), from 20261028000001_receiving.sql: refusal says "the owner".
create or replace function public.fix_bill(p_document bigint, p_by uuid, p_bill jsonb, p_lines jsonb, p_checks jsonb,
  p_verdict text, p_flags text[], p_policy text, p_rule text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; x public.exceptions%rowtype; is_owner boolean; is_gm boolean; run int; eid bigint;
        all_ok boolean; why text[]; self boolean;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.status <> 'exception' then raise exception 'only a bill stopped by a check can be fixed'; end if;
  select * into x from public.exceptions where document_id = d.id and status = 'open' for update;
  is_owner := public.member_has_role(d.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(d.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner fixes a bill'; end if;
  if x.assigned_role = 'owner' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = x.opened_by;
  if self and not is_owner then raise exception 'you entered this bill, so someone else must clear it'; end if;
  if p_verdict not in ('post', 'exception', 'owner') then raise exception 'the bill still has something missing or already in the books'; end if;
  if coalesce((p_bill->>'amount_kobo')::bigint, 0) <= 0 then raise exception 'a bill needs its total'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  update public.documents set
    supplier_id = nullif(p_bill->>'supplier_id', '')::uuid,
    invoice_no = nullif(upper(btrim(coalesce(p_bill->>'invoice_no', ''))), ''),
    no_invoice_no = coalesce((p_bill->>'no_invoice_no')::boolean, false),
    bill_date = nullif(p_bill->>'bill_date', '')::date,
    mode = nullif(p_bill->>'mode', ''),
    amount_kobo = (p_bill->>'amount_kobo')::bigint,
    revision = d.revision + 1
  where id = d.id returning * into d;
  insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
  select d.id, d.revision, t.ord, t.x->>'item', t.x->>'item_key', (t.x->>'qty_milli')::bigint, (t.x->>'unit_price_kobo')::bigint,
         (t.x->>'amount_kobo')::bigint, 'fixed'
  from jsonb_array_elements(coalesce(p_lines, '[]')) with ordinality as t(x, ord);
  select coalesce(max(run_no), 0) + 1 into run from public.check_runs where document_id = d.id;
  perform public.record_checks(d.id, run, d.revision, p_checks, p_verdict, p_flags, p_rule, p_policy, p_by);
  select bool_and((c->>'ok')::boolean) into all_ok from jsonb_array_elements(p_checks) c;

  if p_verdict = 'post' then
    if not coalesce(all_ok, false) then raise exception 'a bill posts only when every check passes'; end if;
    if self then update public.documents set self_approved = true where id = d.id; end if;
    eid := public.post_document(d.id, p_entry);
    update public.exceptions set status = 'resolved', resolution = 'fixed', resolved_by = p_by, resolved_at = public.kanjo_now(), self_approved = self
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'posted', 'entry_id', eid, 'document_id', d.id);
  end if;

  select coalesce(array_agg(c->>'detail') filter (where not (c->>'ok')::boolean), '{}') into why from jsonb_array_elements(p_checks) c;
  update public.exceptions set reasons = why, kind = coalesce(p_flags[1], p_verdict),
    assigned_role = case when p_verdict = 'owner' then 'owner'::public.app_role else assigned_role end,
    escalated_by = case when p_verdict = 'owner' and assigned_role = 'gm' then p_by else escalated_by end,
    escalated_at = case when p_verdict = 'owner' and assigned_role = 'gm' then public.kanjo_now() else escalated_at end
  where id = x.id returning * into x;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', 'exception', 'exception_id', x.id, 'assigned_role', x.assigned_role, 'document_id', d.id);
exception when unique_violation then
  raise exception 'this invoice is already in the books for this supplier';
end $$;

-- public.resolve_exception(bigint, uuid, text, text, jsonb), from 20261028000001_receiving.sql: refusal says "the owner".
create or replace function public.resolve_exception(p_exception bigint, p_by uuid, p_action text, p_note text, p_entry jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare x public.exceptions%rowtype; d public.documents%rowtype; is_owner boolean; is_gm boolean; self boolean; eid bigint;
        v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into x from public.exceptions where id = p_exception for update;
  if not found or x.status <> 'open' then raise exception 'this exception is already settled'; end if;
  select * into d from public.documents where id = x.document_id for update;
  is_owner := public.member_has_role(x.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(x.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner acts on exceptions'; end if;
  if x.assigned_role = 'owner' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = x.opened_by;
  if self and not is_owner then raise exception 'you entered this bill, so someone else must clear it'; end if;
  if p_action in ('accept', 'reject') and v_note is null then raise exception 'say why in a note'; end if;
  if self and p_action in ('accept', 'approve') and v_note is null then raise exception 'clearing your own bill needs a note; it is listed for the accountant'; end if;
  if p_action = 'approve' and not is_owner then raise exception 'only the owner approves'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  if p_action = 'escalate' then
    if x.assigned_role = 'owner' then raise exception 'this is already with the owner'; end if;
    update public.exceptions set assigned_role = 'owner', escalated_by = p_by, escalated_at = public.kanjo_now(), note = coalesce(v_note, x.note)
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'exception', 'assigned_role', 'owner');
  elsif p_action in ('accept', 'approve') then
    if self then update public.documents set self_approved = true where id = d.id; end if;
    eid := public.post_document(d.id, p_entry);
    update public.exceptions set status = 'resolved', resolution = case p_action when 'approve' then 'approved' else 'accepted' end,
      resolved_by = p_by, resolved_at = public.kanjo_now(), note = v_note, self_approved = self
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'posted', 'entry_id', eid, 'document_id', d.id);
  elsif p_action = 'reject' then
    update public.documents set status = 'rejected' where id = d.id;
    update public.exceptions set status = 'rejected', resolution = 'rejected', resolved_by = p_by, resolved_at = public.kanjo_now(),
      note = v_note, self_approved = self
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'rejected', 'document_id', d.id);
  end if;
  raise exception 'unknown action %', p_action;
end $$;

-- public.can_order(uuid, uuid), from 20261103000001_people_limits.sql: membership_live(outlet, ...).
create or replace function public.can_order(p_outlet uuid, p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = p_person and m.outlet_id = p_outlet
                 and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
                 and (m.role in ('gm', 'owner') or (m.role = 'staff' and 'ordering' = any (m.duties))))
$$;

-- public.has_duty(uuid, text), from 20261103000001_people_limits.sql: membership_live(outlet, ...).
create or replace function public.has_duty(p_outlet uuid, p_duty text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m where m.person_id = auth.uid() and m.outlet_id = p_outlet and m.role = 'staff'
                 and p_duty = any (m.duties) and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))
$$;

-- public.review_order(bigint, uuid, text, jsonb, boolean, text), from 20261029000001_orders.sql: refusal says "the owner".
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

-- public.set_standing(bigint, uuid, boolean), from 20261029000001_orders.sql: refusal says "the owner".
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

-- public.notify(uuid, text[], uuid[], text, text, text, text, uuid), from 20261111000001_pos_email_slack.sql: membership_live(outlet, ...); Slack queued only when the business has Slack switched on.
create or replace function public.notify(p_outlet uuid, p_roles text[], p_people uuid[], p_kind text, p_title text, p_body text,
  p_link text, p_actor uuid) returns void
language plpgsql security definer set search_path = public as $$
declare who uuid[]; aud text;
begin
  select coalesce(array_agg(distinct x.person_id), '{}') into who
  from (
    select m.person_id from public.memberships m
    where m.outlet_id = p_outlet and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
      and (m.role::text = any (coalesce(p_roles, '{}'))
           or ('receivers' = any (coalesce(p_roles, '{}')) and m.role = 'staff' and 'receiving' = any (m.duties)))
    union
    select unnest(coalesce(p_people, '{}'))
  ) x
  where x.person_id is not null and x.person_id is distinct from p_actor;
  if cardinality(who) = 0 then return; end if;

  insert into public.notifications (outlet_id, person_id, kind, title, body, link)
  select p_outlet, w, p_kind, p_title, p_body, p_link from unnest(who) w;

  -- Slack carries it only for a business that has Slack switched on.
  if not exists (select 1 from public.outlets o join public.businesses b on b.id = o.business_id
                 where o.id = p_outlet and b.slack_enabled) then
    return;
  end if;

  select case
    when bool_and(exists (select 1 from public.memberships m where m.person_id = w and m.outlet_id = p_outlet and m.role = 'owner'
                          and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))) then 'owner'
    when bool_and(exists (select 1 from public.memberships m where m.person_id = w and m.outlet_id = p_outlet and m.role in ('owner', 'gm', 'accountant')
                          and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))) then 'managers'
    else 'team' end into aud
  from unnest(who) w;
  insert into public.slack_outbox (outlet_id, kind, title, body, link, recipients, audience) values (p_outlet, p_kind, p_title, p_body, p_link, who, aud);
end $$;

-- public.add_supplier(uuid, uuid, text, text, text, text, integer), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.decide_supplier(uuid, uuid, boolean, text), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.update_supplier(uuid, uuid, text, text, text, integer), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.mark_order_sent(bigint, uuid, date, text), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.notify_orders(), from 20261030000001_requests_suppliers_payments.sql: "Your order went to the owner".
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

-- public.notify_exceptions(), from 20261030000001_requests_suppliers_payments.sql: money_text.
create or replace function public.notify_exceptions() returns trigger
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype; what text;
begin
  select * into d from public.documents where id = new.document_id;
  what := coalesce((select name from public.suppliers where id = d.supplier_id), d.printed_supplier, 'A bill') || coalesce(' ' || d.invoice_no, '')
          || coalesce(', ' || public.money_text(d.amount_kobo), '');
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

-- public.review_request(bigint, uuid, text, text), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.close_request(bigint, uuid, text), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.notify_requests(), from 20261030000001_requests_suppliers_payments.sql: "Your request went to the owner".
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

-- public.add_bill_photo(bigint, uuid, text, text, text, text, integer), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.set_due_date(bigint, uuid, date, text), from 20261030000001_requests_suppliers_payments.sql: refusal says "the owner".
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

-- public.close_row(uuid, date, uuid), from 20261031000001_day_close.sql: refusal says "the owner".
create or replace function public.close_row(p_outlet uuid, p_date date, p_by uuid) returns public.day_closes
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype;
begin
  if not public.member_has_role(p_outlet, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner closes the day'; end if;
  if p_date > public.business_date_for(public.kanjo_now()) then raise exception 'that day hasn''t started'; end if;
  if not public.day_accepts_entries(p_outlet, p_date) then raise exception 'business day % is locked; only the owner can unlock it', p_date; end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.day_closes (outlet_id, business_date) values (p_outlet, p_date) on conflict do nothing;
  select * into c from public.day_closes where outlet_id = p_outlet and business_date = p_date for update;
  if c.closed_at is not null then raise exception 'this day is already closed'; end if;
  return c;
end $$;

-- public.record_slip(uuid, date, uuid, bigint), from 20261031000001_day_close.sql: "card slip".
create or replace function public.record_slip(p_outlet uuid, p_date date, p_by uuid, p_total bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.close_row(p_outlet, p_date, p_by);
  if p_total is null or p_total < 0 then raise exception 'type the total on the card slip'; end if;
  update public.day_closes set slip_total_kobo = p_total, slip_by = p_by, slip_at = public.kanjo_now() where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
end $$;

-- public.explain_cash(uuid, date, uuid, text), from 20261031000001_day_close.sql: the outlet's own limits (policy_value(outlet, key)); money_text.
create or replace function public.explain_cash(p_outlet uuid, p_date date, p_by uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is null then raise exception 'count the cash first'; end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'say what happened to the difference'; end if;
  update public.day_closes set cash_note = btrim(p_note) where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  if abs(c.counted_kobo - c.expected_kobo) > public.policy_value(p_outlet, 'cashGmLimit') then
    perform public.notify(p_outlet, '{owner}', null, 'cash', 'Cash difference to approve',
      public.money_text(abs(c.counted_kobo - c.expected_kobo)) || case when c.counted_kobo < c.expected_kobo then ' short' else ' over' end
      || ' on ' || public.day_label(p_date) || ': ' || btrim(p_note), '/close?date=' || p_date, p_by);
  end if;
end $$;

-- public.approve_cash(uuid, date, uuid), from 20261031000001_day_close.sql: refusal says "the owner".
create or replace function public.approve_cash(p_outlet uuid, p_date date, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner approves a cash difference this size'; end if;
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is null or c.cash_note is null then raise exception 'the GM counts and explains the difference first'; end if;
  update public.day_closes set cash_approved_by = p_by, cash_approved_at = public.kanjo_now() where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
end $$;

-- public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb), from 20261105000001_pos_upload.sql:
-- also keeps how the report's gross was read and the round-off taken into sales (p_fields gross_read, round_off); gross
-- arrives already in the including-tax form.
create or replace function public.save_pos_report(p_outlet uuid, p_by uuid, p_date date, p_source text, p_raw text, p_sha256 text,
  p_parser text, p_fields jsonb, p_voids jsonb, p_file jsonb default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; r bigint;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is not null then raise exception 'the cash is already counted, so the report can''t change now'; end if;
  if p_source not in ('paste', 'typed', 'email', 'upload') then raise exception 'unknown source %', p_source; end if;
  if p_sha256 is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and sha256 = p_sha256) then
    raise exception 'this report was already entered';
  end if;
  if p_file is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and file_sha256 = p_file->>'sha256') then
    raise exception 'this file was already used for a report';
  end if;
  insert into public.pos_reports (outlet_id, business_date, source, raw_text, sha256, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, file_path, file_mime, file_bytes, file_sha256,
    gross_read, round_off_kobo)
  values (p_outlet, p_date, p_source, p_raw, p_sha256, p_parser, (p_fields->>'gross')::bigint, coalesce((p_fields->>'discounts')::bigint, 0),
    coalesce((p_fields->>'taxes')::bigint, 0), (p_fields->>'covers')::int, (p_fields->>'bills')::int, coalesce((p_fields->>'card')::bigint, 0),
    coalesce((p_fields->>'cash')::bigint, 0), coalesce((p_fields->>'transfer')::bigint, 0), coalesce((p_fields->>'guest_credit')::bigint, 0), p_by,
    p_file->>'path', p_file->>'mime', (p_file->>'bytes')::int, p_file->>'sha256',
    p_fields->>'gross_read', coalesce((p_fields->>'round_off')::bigint, 0))
  returning id into r;
  insert into public.day_voids (report_id, line_no, item, amount_kobo)
  select r, t.ord, coalesce(nullif(btrim(t.x->>'item'), ''), 'Void'), (t.x->>'amount_kobo')::bigint
  from jsonb_array_elements(coalesce(p_voids, '[]')) with ordinality as t(x, ord);
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return r;
end $$;

-- public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb), from 20261031000001_day_close.sql: the outlet's own limits; money_text; "the owner".
create or replace function public.close_business_day(p_outlet uuid, p_date date, p_by uuid, p_sales_entry jsonb, p_banking_entry jsonb,
  p_cash_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; failing text[] := '{}'; expected bigint; diff bigint; sid bigint;
        l jsonb; broken bigint; v_seal text; tol bigint := public.policy_value(p_outlet, 'cashTolerance');
        gm_limit bigint := public.policy_value(p_outlet, 'cashGmLimit');
begin
  c := public.close_row(p_outlet, p_date, p_by);
  select * into r from public.pos_reports where id = c.report_id;
  if not found then failing := failing || 'the sales report isn''t in'::text;
  else
    if r.card_kobo + r.cash_kobo + r.transfer_kobo + r.guest_credit_kobo <> r.gross_kobo - r.discounts_kobo then failing := failing || 'the payments don''t add up to net sales'::text; end if;
    if c.slip_total_kobo is distinct from r.card_kobo then failing := failing || 'the card slip doesn''t match the POS card total'::text; end if;
    if exists (select 1 from public.day_voids v where v.report_id = r.id and not exists (select 1 from public.void_reasons x where x.void_id = v.id)) then
      failing := failing || 'a void has no reason'::text;
    end if;
  end if;
  if c.counted_kobo is null then failing := failing || 'the cash isn''t counted'::text;
  else
    expected := public.expected_cash(p_outlet, p_date);
    diff := c.counted_kobo - expected;
    if abs(diff) > tol and c.cash_note is null then failing := failing || 'the cash difference isn''t explained'::text; end if;
    if abs(diff) > gm_limit and c.cash_approved_by is null then failing := failing || 'the owner hasn''t approved the cash difference'::text; end if;
  end if;
  if exists (select 1 from public.exceptions x join public.documents d on d.id = x.document_id
             where x.outlet_id = p_outlet and x.status = 'open' and d.business_date = p_date) then
    failing := failing || 'a bill from this day is waiting'::text;
  end if;
  if exists (select 1 from public.expected_deliveries(p_outlet, p_date) where status = 'expected') then
    failing := failing || 'an expected delivery isn''t received or marked'::text;
  end if;
  if array_length(failing, 1) > 0 then raise exception 'not ready to close: %', array_to_string(failing, '; '); end if;

  -- The sales entry must say exactly what the report says.
  l := p_sales_entry->'lines';
  if public.entry_side(l, '1010', 'debit') <> r.card_kobo or public.entry_side(l, '1000', 'debit') <> r.cash_kobo
     or public.entry_side(l, '1020', 'debit') <> r.transfer_kobo or public.entry_side(l, '1100', 'debit') <> r.guest_credit_kobo
     or public.entry_side(l, '4900', 'debit') <> r.discounts_kobo or public.entry_side(l, '4000', 'credit') <> r.gross_kobo - r.taxes_kobo
     or public.entry_side(l, '2300', 'credit') <> r.taxes_kobo then
    raise exception 'the sales entry doesn''t match the report';
  end if;
  sid := public.post_entry(p_outlet, p_date, 'sales', p_sales_entry->>'memo', 'sales:' || p_outlet || ':' || p_date, l, p_sales_entry->>'rule_version', p_by);
  if c.banked_kobo > 0 then
    l := p_banking_entry->'lines';
    if l is null or public.entry_side(l, '1020', 'debit') <> c.banked_kobo or public.entry_side(l, '1000', 'credit') <> c.banked_kobo then
      raise exception 'the banking entry doesn''t match the amount banked';
    end if;
    perform public.post_entry(p_outlet, p_date, 'banking', p_banking_entry->>'memo', 'banking:' || p_outlet || ':' || p_date, l, p_banking_entry->>'rule_version', p_by);
  end if;
  if diff <> 0 then
    l := p_cash_entry->'lines';
    if l is null or (diff < 0 and (public.entry_side(l, '6900', 'debit') <> -diff or public.entry_side(l, '1000', 'credit') <> -diff))
       or (diff > 0 and (public.entry_side(l, '1000', 'debit') <> diff or public.entry_side(l, '6900', 'credit') <> diff)) then
      raise exception 'the cash count entry doesn''t match the difference';
    end if;
    perform public.post_entry(p_outlet, p_date, 'cash_count', p_cash_entry->>'memo', 'cash:' || p_outlet || ':' || p_date, l, p_cash_entry->>'rule_version', p_by);
  end if;

  insert into public.entry_confirmations (entry_id, confirmed_by)
  select e.id, p_by from public.journal_entries e
  where e.outlet_id = p_outlet and e.business_date = p_date and e.posted_by is not null and e.posted_by <> p_by
    and public.member_has_role(p_outlet, e.posted_by, array['staff']::public.app_role[])
  on conflict do nothing;

  broken := public.verify_chain(p_outlet);
  if broken is not null then raise exception 'the seal is broken at entry %; nothing was closed', broken; end if;
  select hash into v_seal from public.journal_entries where outlet_id = p_outlet order by id desc limit 1;
  perform set_config('kanjo.writer', 'fn', true);
  update public.day_closes set closed_by = p_by, closed_at = public.kanjo_now(), seal = v_seal, expected_kobo = expected,
    clean = abs(diff) <= tol
  where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  perform public.close_day(p_outlet, p_date, p_by);
  perform public.notify(p_outlet, '{owner,accountant}', null, 'day', 'Day closed: ' || public.day_label(p_date),
    'Net sales ' || public.money_text(r.gross_kobo - r.discounts_kobo) || coalesce(', ' || r.covers || ' covers', '')
    || case when diff = 0 then ', cash exact' else ', cash ' || public.money_text(abs(diff)) || case when diff < 0 then ' short' else ' over' end end
    || '. Closed by ' || public.person_name(p_by) || '.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'closed', 'sales_entry_id', sid, 'difference', diff, 'seal', v_seal);
end $$;

-- public.submit_settlement(uuid, date, uuid, bigint, bigint, text, jsonb), from 20261031000001_day_close.sql: money_text; "card settlement"; "the owner".
create or replace function public.submit_settlement(p_outlet uuid, p_date date, p_by uuid, p_received bigint, p_fees bigint, p_reference text, p_entry jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; target date; linked date; eid bigint; l jsonb := p_entry->'lines';
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner enters settlements'; end if;
  select * into c from public.day_closes where outlet_id = p_outlet and business_date = p_date for update;
  if not found or c.closed_at is null then raise exception 'close the day before its settlement'; end if;
  if c.settled_at is not null then raise exception 'this day is already settled'; end if;
  select * into r from public.pos_reports where id = c.report_id;
  if p_received < 0 or p_fees < 0 or p_received + p_fees <> r.card_kobo then
    raise exception 'received % plus fees % must equal the day''s card sales %', public.money_text(p_received), public.money_text(p_fees), public.money_text(r.card_kobo);
  end if;
  if length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the settlement reference'; end if;
  if public.entry_side(l, '1020', 'debit') <> p_received or public.entry_side(l, '6700', 'debit') <> p_fees or public.entry_side(l, '1010', 'credit') <> r.card_kobo then
    raise exception 'the entry doesn''t match the settlement';
  end if;
  target := p_date;
  if not public.day_accepts_entries(p_outlet, p_date) then linked := p_date; target := public.business_date_for(public.kanjo_now()); end if;
  if r.card_kobo > 0 then
    eid := public.post_entry(p_outlet, target, 'settlement', p_entry->>'memo', 'settle:' || p_outlet || ':' || p_date, l, p_entry->>'rule_version', p_by, null, linked);
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.day_closes set settled_at = public.kanjo_now() where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  update public.business_days set state = 'final' where outlet_id = p_outlet and business_date = p_date;
  perform public.notify(p_outlet, '{owner,gm}', null, 'day', 'Day final: ' || public.day_label(p_date),
    'Card settlement ' || public.money_text(p_received) || ' received (fees ' || public.money_text(p_fees) || '). The day''s card sales are cleared.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'final', 'entry_id', eid);
end $$;

-- public.decide_cost(bigint, uuid, boolean, text, text, jsonb), from 20261112000001_week_test_fixes.sql: money_text; "the owner".
create or replace function public.decide_cost(p_cost bigint, p_by uuid, p_approve boolean, p_note text default null, p_head text default null, p_entry jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; eid bigint; v_note text := nullif(btrim(coalesce(p_note, '')), ''); tnote text;
begin
  select * into c from public.costs where id = p_cost for update;
  if not found or c.status <> 'proposed' then raise exception 'this cost is already decided'; end if;
  if not public.member_has_role(c.outlet_id, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner approves costs'; end if;
  if not p_approve and v_note is null then raise exception 'say why in a note'; end if;
  if p_approve and c.paid_by = 'cash' and public.check_till(c.outlet_id, c.amount_kobo, v_note) then tnote := v_note; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_approve then
    update public.costs set head = coalesce(p_head, head), head_source = case when p_head is not null and p_head <> head then 'person' else head_source end,
      status = 'posted', decided_by = p_by, decided_at = public.kanjo_now(), note = v_note, till_note = tnote
    where id = c.id returning * into c;
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    update public.costs set status = 'rejected', decided_by = p_by, decided_at = public.kanjo_now(), note = v_note where id = c.id;
  end if;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(c.outlet_id, null, array[c.proposed_by], 'cost', case when p_approve then 'Cost approved' else 'Cost not approved' end,
    c.what || ', ' || public.money_text(c.amount_kobo) || coalesce(': ' || v_note, '.'), '/costs', p_by);
  return jsonb_build_object('status', case when p_approve then 'posted' else 'rejected' end, 'entry_id', eid);
end $$;

-- public.apply_advance(bigint, bigint, uuid, bigint, jsonb), from 20261101000001_owners_money.sql: money_text; "the owner".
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
  if p_amount > coalesce(public.advance_left(a.id), 0) then raise exception 'the advance has only % left', public.money_text(coalesce(public.advance_left(a.id), 0)); end if;
  if p_amount > coalesce(public.outstanding(b.id), 0) then raise exception 'the bill owes only %', public.money_text(coalesce(public.outstanding(b.id), 0)); end if;
  if exists (select 1 from public.payment_allocations where payment_id = a.id and bill_id = b.id) then raise exception 'this advance is already set against that bill'; end if;
  if jsonb_array_length(l) <> 2 or public.entry_side(l, '2000', 'debit') <> p_amount or public.entry_side(l, '1400', 'credit') <> p_amount
     or exists (select 1 from jsonb_array_elements(l) x where (x->>'supplier')::uuid is distinct from a.supplier_id) then
    raise exception 'the entry doesn''t match';
  end if;
  eid := public.post_entry(a.outlet_id, public.business_date_for(public.kanjo_now()), 'advance', p_entry->>'memo', 'advance:' || a.id || ':bill:' || b.id, l, p_entry->>'rule_version', p_by);
  insert into public.payment_allocations (payment_id, bill_id, amount_kobo) values (a.id, b.id, p_amount);
  return eid;
end $$;

-- public.unlock_business_day(uuid, date, uuid, text), from 20261101000001_owners_money.sql: relocks at the next 11:00 India time; the notice names who reopened it, in the app's 12-hour clock ("11:00 am Wed 9 Dec"); "the owner".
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
    public.person_name(p_by) || ' reopened it until ' || to_char(until at time zone 'Asia/Kolkata', 'FMHH12:MI am Dy FMDD Mon') || ': ' || btrim(p_reason), '/today?date=' || p_date, p_by);
  return until;
end $$;

-- public.propose_adjustment(uuid, uuid, text, jsonb, text), from 20261101000001_owners_money.sql: refusal says "the owner".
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

-- public.decide_adjustment(bigint, uuid, boolean, text), from 20261101000001_owners_money.sql: refusal says "the owner".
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

-- public.assert_books_keeper(uuid, uuid), from 20261102000001_accountant.sql: refusal says "the owner".
create or replace function public.assert_books_keeper(p_outlet uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner reconciles'; end if;
end $$;

-- public.match_statement_line(bigint, bigint, uuid), from 20261102000001_accountant.sql: money_text.
create or replace function public.match_statement_line(p_line bigint, p_payment bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l public.bank_statement_lines%rowtype; d public.documents%rowtype;
begin
  select * into l from public.bank_statement_lines where id = p_line;
  select * into d from public.documents where id = p_payment;
  if l.id is null or d.id is null or d.outlet_id <> l.outlet_id then raise exception 'pick the line and the payment again'; end if;
  perform public.assert_books_keeper(l.outlet_id, p_by);
  if d.doc_type <> 'payment' or d.status <> 'posted' or d.method <> 'bank' then raise exception 'only a bank payment in the books can be matched'; end if;
  if -l.amount_kobo <> d.amount_kobo then raise exception 'the line is % but the payment is %', public.money_text(-l.amount_kobo), public.money_text(d.amount_kobo); end if;
  if exists (select 1 from public.payment_clearances where payment_id = d.id) then raise exception 'this payment is already cleared'; end if;
  if exists (select 1 from public.payment_clearances where statement_line_id = l.id) or exists (select 1 from public.statement_line_notes where statement_line_id = l.id) then
    raise exception 'this line is already matched or explained';
  end if;
  insert into public.payment_clearances (payment_id, statement_line_id, cleared_by) values (d.id, l.id, p_by);
end $$;

-- public.record_supplier_statement(uuid, uuid, uuid, date, bigint, text), from 20261102000001_accountant.sql: money_text.
create or replace function public.record_supplier_statement(p_outlet uuid, p_by uuid, p_supplier uuid, p_period_end date, p_balance bigint, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare ledger bigint; s bigint; sup text;
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  select name into sup from public.suppliers where id = p_supplier and outlet_id = p_outlet;
  if sup is null then raise exception 'pick a supplier from this outlet''s list'; end if;
  if p_period_end > public.business_date_for(public.kanjo_now()) then raise exception 'the statement can''t end on a day still to come'; end if;
  ledger := -public.account_balance(p_outlet, '2000', p_period_end, p_supplier);
  insert into public.supplier_statements (outlet_id, supplier_id, period_end, balance_kobo, ledger_kobo, note, entered_by)
  values (p_outlet, p_supplier, p_period_end, p_balance, ledger, nullif(btrim(coalesce(p_note, '')), ''), p_by) returning id into s;
  if p_balance <> ledger then
    insert into public.reconciliation_items (outlet_id, kind, source_id, period_end, title, difference_kobo)
    values (p_outlet, 'supplier_statement', s, p_period_end, sup || ' statement to ' || public.day_label(p_period_end), p_balance - ledger);
    perform public.notify(p_outlet, '{owner}', null, 'statement', sup || '''s statement differs',
      'The statement says ' || public.money_text(p_balance) || ', the ledger ' || public.money_text(ledger) || '. The accountant explains it.', '/reconcile/statements', p_by);
  end if;
  return jsonb_build_object('ledger', ledger, 'difference', p_balance - ledger);
end $$;

-- public.sign_month(uuid, date, uuid, text, text), from 20261102000001_accountant.sql: the notice names who signed.
create or replace function public.sign_month(p_outlet uuid, p_month date, p_by uuid, p_sheet text, p_sha256 text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.month_closes%rowtype; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]);
        failing text; snap bigint;
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  if extract(day from p_month) <> 1 then raise exception 'a month starts on its first day'; end if;
  select string_agg(detail, '; ') into failing from public.month_gates(p_outlet, p_month) where not ok;
  if failing is not null then raise exception 'not ready to sign: %', failing; end if;
  insert into public.month_closes (outlet_id, month) values (p_outlet, p_month) on conflict do nothing;
  select * into c from public.month_closes where outlet_id = p_outlet and month = p_month for update;
  if owner then
    if c.accountant_signed_at is null then raise exception 'the accountant signs first'; end if;
    if c.owner_signed_at is not null then raise exception 'you have already signed this month'; end if;
    update public.month_closes set owner_signed_by = p_by, owner_signed_at = public.kanjo_now() where outlet_id = p_outlet and month = p_month;
    perform public.notify(p_outlet, '{accountant,gm}', null, 'month', to_char(p_month, 'FMMonth YYYY') || ' is signed off',
      public.person_name(p_by) || ' signed after the accountant. Only an adjustment in an open month changes it now.', '/reconcile/month?month=' || to_char(p_month, 'YYYY-MM'), p_by);
  else
    if c.accountant_signed_at is not null then raise exception 'the accountant has already signed this month'; end if;
    if p_sheet is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'the month''s sheet is needed to sign'; end if;
    insert into public.report_snapshots (outlet_id, month, kind, content, sha256, created_by)
    values (p_outlet, p_month, 'purchases_sheet', p_sheet, p_sha256, p_by) returning id into snap;
    update public.month_closes set accountant_signed_by = p_by, accountant_signed_at = public.kanjo_now(), snapshot_id = snap where outlet_id = p_outlet and month = p_month;
    perform public.notify(p_outlet, '{owner}', null, 'month', to_char(p_month, 'FMMonth YYYY') || ' is ready for you to sign',
      'The accountant signed and froze the purchases sheet.', '/reconcile/month?month=' || to_char(p_month, 'YYYY-MM'), p_by);
  end if;
  return jsonb_build_object('status', case when owner then 'signed' else 'accountant_signed' end);
end $$;

-- public.assert_owner(uuid, uuid), from 20261103000001_people_limits.sql: part 2 redefines it fully; here only the wording ("the owner").
create or replace function public.assert_owner(p_outlet uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner manages people'; end if;
end $$;

-- public.add_alias(uuid, uuid, text), from 20261103000001_people_limits.sql: refusal says "the owner".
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

-- public.remove_alias(bigint, uuid), from 20261103000001_people_limits.sql: refusal says "the owner".
create or replace function public.remove_alias(p_alias bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a public.supplier_aliases%rowtype;
begin
  select * into a from public.supplier_aliases where id = p_alias;
  if not found or not public.member_has_role(a.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner names suppliers'; end if;
  delete from public.supplier_aliases where id = a.id;
  insert into public.audit_log (actor, action, detail) values (p_by, 'remove_alias', jsonb_build_object('supplier', a.supplier_id, 'alias', a.alias));
end $$;

-- public.set_supplier_active(uuid, uuid, boolean), from 20261103000001_people_limits.sql: refusal says "the owner".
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

-- public.propose_policy(uuid, text, jsonb, date, text), from 20261112000001_week_test_fixes.sql: new limits belong to the business of whoever proposes them; "the owner".
create or replace function public.propose_policy(p_by uuid, p_version text, p_body jsonb, p_from date, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid := public.person_business(p_by);
begin
  if b is null or not exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                              where m.person_id = p_by and o.business_id = b and m.role in ('owner', 'accountant')
                                and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner or the accountant changes the limits';
  end if;
  if p_version !~ '^policy-\d+\.\d+$' then raise exception 'name the version like policy-1.1'; end if;
  if p_from < public.business_date_for(public.kanjo_now()) then raise exception 'new limits start today or later'; end if;
  insert into public.policies (business_id, version, body, signed_by, effective_from, proposed_by, note)
  values (b, p_version, p_body, array[p_by], p_from, p_by, nullif(btrim(coalesce(p_note, '')), ''));
exception when unique_violation then
  raise exception 'version % already exists', p_version;
end $$;

-- public.sign_policy(text, uuid), from 20261103000001_people_limits.sql: signs the version of the signer's own business; "the owner".
create or replace function public.sign_policy(p_version text, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid := public.person_business(p_by); p public.policies%rowtype;
begin
  select * into p from public.policies where business_id = b and version = p_version for update;
  if not found then raise exception 'no such version'; end if;
  if not exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                 where m.person_id = p_by and o.business_id = b and m.role in ('owner', 'accountant')
                   and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner or the accountant signs the limits';
  end if;
  if p_by = any (p.signed_by) then raise exception 'you have already signed this version'; end if;
  update public.policies set signed_by = signed_by || p_by where business_id = b and version = p.version;
  insert into public.audit_log (actor, action, detail) values (p_by, 'sign_policy', jsonb_build_object('version', p.version, 'business', b));
end $$;

-- public.system_purchases(uuid, date), from 20261104000001_parallel_run.sql: a signed-in person reads only an outlet where they are the owner or the accountant.
create or replace function public.system_purchases(p_outlet uuid, p_day date) returns table (credit_kobo bigint, cash_kobo bigint)
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.credit_kobo) filter (where l.account_code = '2000'), 0)::bigint,
         coalesce(sum(l.credit_kobo) filter (where l.account_code = '1000'), 0)::bigint
  from public.journal_entries e join public.journal_lines l on l.entry_id = e.id
  where (auth.uid() is null or public.has_role(p_outlet, array['owner', 'accountant']::public.app_role[]))
    and e.outlet_id = p_outlet and e.entry_type = 'purchase' and coalesce(e.linked_business_date, e.business_date) = p_day
    and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = e.id)
$$;

-- public.assert_manages(uuid, uuid), from 20261106000001_admin.sql: part 2 redefines it fully; here only membership_live(outlet, ...) and the wording.
create or replace function public.assert_manages(p_person uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_person = p_by then return; end if;
  if not exists (select 1 from public.memberships o join public.memberships m on m.outlet_id = o.outlet_id
                 where o.person_id = p_by and o.role = 'owner' and public.membership_live(o.outlet_id, o.active_from, o.active_to, o.ended_at) and m.person_id = p_person) then
    raise exception 'only the owner manages accounts';
  end if;
end $$;

-- public.activity_feed(uuid, uuid, uuid, timestamp with time zone, integer), from 20261112000001_week_test_fixes.sql: money_text; "the owner".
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
    union all
    select b.entered_at, b.entered_by, 'books', 'Entered the bank balance', public.day_label(b.as_of)
             || case when b.balance_kobo = b.book_kobo then ', agrees with the books' else ', ' || public.money_text(abs(b.balance_kobo - b.book_kobo)) || ' different' end,
           b.balance_kobo, '/reconcile/bank'
    from public.bank_balances b where b.outlet_id = p_outlet
    union all
    select min(sl.entered_at), sl.entered_by, 'books', case min(sl.source) when 'csv' then 'Imported the bank statement' else 'Pasted the bank statement' end,
           count(*) || case when count(*) = 1 then ' line' else ' lines' end, null::bigint, '/reconcile/bank'
    from public.bank_statement_lines sl where sl.outlet_id = p_outlet group by sl.entered_by, sl.entered_at
    union all
    select pc.cleared_at, pc.cleared_by, 'books', 'Matched a payment to the bank statement',
           coalesce((select s.name from public.suppliers s where s.id = d.supplier_id), 'Payment') || coalesce(' ' || d.invoice_no, ''), d.amount_kobo, '/reconcile/bank'
    from public.payment_clearances pc join public.documents d on d.id = pc.payment_id where d.outlet_id = p_outlet
    union all
    select n.noted_at, n.noted_by, 'books', 'Explained a bank statement line', n.note, sl.amount_kobo, '/reconcile/bank'
    from public.statement_line_notes n join public.bank_statement_lines sl on sl.id = n.statement_line_id where sl.outlet_id = p_outlet
    union all
    select ss.entered_at, ss.entered_by, 'books', 'Entered a supplier statement', (select s.name from public.suppliers s where s.id = ss.supplier_id)
             || case when ss.balance_kobo = ss.ledger_kobo then ', agrees with the books' else ', ' || public.money_text(abs(ss.balance_kobo - ss.ledger_kobo)) || ' different' end,
           ss.balance_kobo, '/reconcile/statements'
    from public.supplier_statements ss where ss.outlet_id = p_outlet
    union all
    select ri.explained_at, ri.explained_by, 'books', 'Explained a difference', ri.title || ': ' || ri.explanation, ri.difference_kobo, '/reconcile'
    from public.reconciliation_items ri where ri.outlet_id = p_outlet and ri.explained_at is not null
    union all
    select ar.created_at, ar.proposed_by, 'books', case when ar.self_approved then 'Posted an adjustment' else 'Proposed an adjustment' end, ar.reason, null::bigint, '/adjustments'
    from public.adjustment_requests ar where ar.outlet_id = p_outlet
    union all
    select ar.approved_at, ar.approved_by, 'decision', 'Approved an adjustment', ar.reason, null::bigint, '/adjustments'
    from public.adjustment_requests ar where ar.outlet_id = p_outlet and ar.approved_at is not null and not ar.self_approved
  ) f(at, person_id, kind, title, detail, amount_kobo, link)
  where f.at is not null and f.at >= p_since and (p_person is null or f.person_id = p_person)
  order by f.at desc
  limit p_limit;
end $$;

-- public.set_pin(uuid, uuid, text, boolean), from 20261107000001_pin_sign_in.sql: part 2 redefines it fully; here only membership_live(outlet, ...) and the wording.
create or replace function public.set_pin(p_person uuid, p_by uuid, p_pin text, p_temporary boolean default true) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.assert_manages(p_person, p_by);
  if p_person <> p_by and not exists (select 1 from public.memberships m where m.person_id = p_by and m.role = 'owner' and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner sets someone else''s PIN';
  end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  if (select phone from public.people where id = p_person) is null then raise exception 'add their phone number first: it is how they sign in'; end if;
  update public.people set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), pin_set_at = now(), pin_temporary = p_temporary,
    failed_pins = 0, locked_until = null, session_version = session_version + case when p_person <> p_by then 1 else 0 end, updated_at = now()
  where id = p_person;
  insert into public.audit_log (actor, action, detail) values (p_by, 'set_pin', jsonb_build_object('person', p_person, 'temporary', p_temporary));
end $$;

-- public.sign_in_with_pin(text, text), from 20261107000001_pin_sign_in.sql: part 2 redefines it fully; here only membership_live(outlet, ...).
create or replace function public.sign_in_with_pin(p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p public.people%rowtype; t timestamptz := public.kanjo_now(); fails int;
begin
  select * into p from public.people where phone = p_phone;
  if not found or p.pin_hash is null then
    perform extensions.crypt(coalesce(p_pin, ''), extensions.gen_salt('bf', 10));   -- take the same time either way
    return jsonb_build_object('ok', false, 'reason', 'wrong');
  end if;
  if p.locked_until is not null and p.locked_until > t then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'until', p.locked_until);
  end if;
  if extensions.crypt(coalesce(p_pin, ''), p.pin_hash) <> p.pin_hash then
    fails := p.failed_pins + 1;
    update public.people set failed_pins = case when fails >= 5 then 0 else fails end,
      locked_until = case when fails >= 5 then t + interval '15 minutes' end where id = p.id;
    if fails >= 5 then
      insert into public.audit_log (actor, action, detail) values (p.id, 'pin_locked', jsonb_build_object('person', p.id));
      perform public.notify(m.outlet_id, '{owner}', null, 'account', 'Account locked',
                            public.person_name(p.id) || ': five wrong PINs in a row. It opens again in 15 minutes, or reset their PIN.', '/people/' || p.id, p.id)
      from (select distinct outlet_id from public.memberships where person_id = p.id) m;
      return jsonb_build_object('ok', false, 'reason', 'locked', 'until', t + interval '15 minutes');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'wrong', 'left', 5 - fails);
  end if;
  if not exists (select 1 from public.memberships m where m.person_id = p.id and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    return jsonb_build_object('ok', false, 'reason', 'no_access');
  end if;
  update public.people set failed_pins = 0, locked_until = null where id = p.id;
  insert into public.audit_log (actor, action, detail) values (p.id, 'sign_in', jsonb_build_object('how', 'pin'));
  return jsonb_build_object('ok', true, 'person_id', p.id, 'session_version', p.session_version, 'temporary', p.pin_temporary);
end $$;

-- public.add_outlet(uuid, text), from 20261112000001_week_test_fixes.sql: part 2 redefines it fully; here membership_live(outlet, ...), and the outlet joins the owner's business (outlets now need one), its name unique within it.
create or replace function public.add_outlet(p_by uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare o uuid := gen_random_uuid(); n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')); taken text;
        b uuid := public.person_business(p_by);
begin
  if b is null or not exists (select 1 from public.memberships m join public.outlets x on x.id = m.outlet_id
                              where m.person_id = p_by and m.role = 'owner' and x.business_id = b
                                and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner adds an outlet';
  end if;
  if length(n) < 2 or length(n) > 60 then raise exception 'give the outlet a name of 2 to 60 characters'; end if;
  select name into taken from public.outlets where business_id = b and lower(name) = lower(n);
  if taken is not null then raise exception 'there is already an outlet called %', taken; end if;
  insert into public.outlets (id, name, business_id) values (o, n, b);
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p_by, o, 'owner', public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_outlet', jsonb_build_object('outlet', o, 'name', n));
  return o;
end $$;

-- public.set_outlet_details(uuid, uuid, jsonb), from 20261111000001_pos_email_slack.sql: part 2 redefines it fully; here only the wording ("the owner").
create or replace function public.set_outlet_details(p_by uuid, p_outlet uuid, p_details jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  d jsonb := coalesce(p_details, '{}');
  v_kind text := nullif(btrim(coalesce(d->>'kind', '')), '');
  v_address text := nullif(btrim(regexp_replace(coalesce(d->>'address', ''), '\s+', ' ', 'g')), '');
  v_city text := nullif(btrim(regexp_replace(coalesce(d->>'city', ''), '\s+', ' ', 'g')), '');
  v_phone text := nullif(btrim(coalesce(d->>'phone', '')), '');
  v_email text := nullif(lower(btrim(coalesce(d->>'email', ''))), '');
  v_hours text := nullif(btrim(regexp_replace(coalesce(d->>'hours', ''), '\s+', ' ', 'g')), '');
  v_seats text := nullif(btrim(coalesce(d->>'seats', '')), '');
  v_tax text := nullif(upper(btrim(coalesce(d->>'tax_id', ''))), '');
  v_pos text := nullif(btrim(regexp_replace(coalesce(d->>'pos_tag', ''), '\s+', ' ', 'g')), '');
  taken text;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner changes an outlet''s details'; end if;
  if v_kind is not null and v_kind not in ('restaurant', 'bar', 'lounge', 'cafe') then raise exception 'pick restaurant, bar, lounge or cafe'; end if;
  if length(v_address) > 200 then raise exception 'keep the address under 200 characters'; end if;
  if length(v_city) > 100 then raise exception 'keep the area and city under 100 characters'; end if;
  if v_phone is not null and v_phone !~ '^\+\d{8,15}$' then raise exception 'give the phone number with its country code'; end if;
  if v_email is not null and (length(v_email) > 120 or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'the email address looks wrong'; end if;
  if length(v_hours) > 120 then raise exception 'keep the opening hours under 120 characters'; end if;
  if v_seats is not null and (v_seats !~ '^\d{1,4}$' or v_seats::int not between 1 and 5000) then raise exception 'seats are a number from 1 to 5,000'; end if;
  if length(v_tax) > 40 then raise exception 'keep the licence number under 40 characters'; end if;
  if v_pos is not null and length(v_pos) not between 2 and 60 then raise exception 'the name on the POS report is 2 to 60 characters'; end if;
  select name into taken from public.outlets where lower(pos_tag) = lower(v_pos) and id <> p_outlet;
  if taken is not null then raise exception '% already uses that name on its POS report', taken; end if;
  update public.outlets set kind = v_kind, address = v_address, city = v_city, phone = v_phone, email = v_email, hours = v_hours,
    seats = v_seats::int, tax_id = v_tax, pos_tag = v_pos where id = p_outlet;
  insert into public.audit_log (actor, action, detail) values (p_by, 'outlet_details', jsonb_build_object('outlet', p_outlet));
end $$;

-- public.record_pos_email(bigint, timestamp with time zone, text, text, text, jsonb), from 20261111000001_pos_email_slack.sql: matches only outlets of active businesses that take the report by email (no single-outlet guess); dated once matched; an unnamed report is told to owners only when one business alone takes reports by email (a suspended one counts) and it is active, else an audit row.
create or replace function public.record_pos_email(p_inbound bigint, p_received timestamptz, p_subject text, p_text text,
  p_file_name text, p_file jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  haystack text := regexp_replace(lower(coalesce(p_subject, '') || ' ' || coalesce(p_text, '')), '\s+', ' ', 'g');
  matches uuid[]; o uuid; day date; id bigint; r record; taking uuid[];
begin
  -- Only an outlet of an active business that takes its POS report by email can be named by one.
  select coalesce(array_agg(x.id), '{}') into matches
  from public.outlets x join public.businesses b on b.id = x.business_id
  where b.status = 'active' and b.pos_email_enabled and x.pos_tag is not null
    and position(regexp_replace(lower(x.pos_tag), '\s+', ' ', 'g') in haystack) > 0;
  if cardinality(matches) = 1 then o := matches[1]; end if;
  day := public.business_date_for(p_received);
  insert into public.pos_emails (inbound_email_id, outlet_id, business_date, received_at, subject, file_name, file, raw_text)
  values (p_inbound, o, day, p_received, p_subject, p_file_name, p_file, p_text)
  returning pos_emails.id into id;
  if o is not null then
    perform public.notify(o, '{gm,owner}', null, 'pos', 'The POS report came by email',
      'For ' || to_char(day, 'FMDy FMDD FMMon') || '. Check the figures and save it on Close the day.', '/close?date=' || day, null);
  else
    -- Named no outlet: the owners hear of it only when one business alone takes reports by email, so it can only be
    -- theirs. A suspended business still counts (its reports may still be arriving, and must reach nobody else).
    -- Otherwise nobody is told (it might be anyone's), and the audit log keeps a note of it.
    select coalesce(array_agg(b.id), '{}') into taking from public.businesses b where b.pos_email_enabled;
    if cardinality(taking) = 1 and exists (select 1 from public.businesses b where b.id = taking[1] and b.status = 'active') then
      for r in select distinct on (m.person_id) m.person_id, m.outlet_id from public.memberships m join public.outlets x on x.id = m.outlet_id
               where x.business_id = taking[1] and m.role = 'owner' and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
               order by m.person_id, x.name loop
        perform public.notify(r.outlet_id, null, array[r.person_id], 'pos', 'A POS report came by email for no outlet',
          coalesce(p_subject, 'No subject') || '. Put the name the POS prints on the report on each outlet’s details, so the next one finds its outlet.', '/outlet', null);
      end loop;
    else
      insert into public.audit_log (actor, action, detail)
      values (null, 'pos_email_unmatched', jsonb_build_object('pos_email', id, 'subject', left(p_subject, 200), 'matches', cardinality(matches),
                                                              'businesses', cardinality(taking)));
    end if;
  end if;
  return jsonb_build_object('id', id, 'outlet', o, 'business_date', day, 'matches', cardinality(matches));
end $$;

-- public.use_pos_email(bigint, uuid), from 20261111000001_pos_email_slack.sql: refusal says "the owner".
create or replace function public.use_pos_email(p_email bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e public.pos_emails%rowtype;
begin
  select * into e from public.pos_emails where id = p_email for update;
  if not found or e.outlet_id is null then raise exception 'that emailed report isn''t for this outlet'; end if;
  if not public.member_has_role(e.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner enters the sales report'; end if;
  update public.pos_emails set used_at = coalesce(used_at, public.kanjo_now()), used_by = coalesce(used_by, p_by) where id = p_email;
end $$;

-- public.check_till(uuid, bigint, text), from 20261113000001_cash_after_close.sql: money_text (the wording "the till should" stays: the app matches it).
create or replace function public.check_till(p_outlet uuid, p_amount bigint, p_note text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare held bigint;
begin
  perform pg_advisory_xact_lock(hashtext('till:' || p_outlet));
  held := public.till_now(p_outlet);
  if p_amount <= held then return false; end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    if held <= 0 then
      raise exception 'the till should be empty before today''s cash sales. If today''s takings cover it, say where the cash came from';
    end if;
    raise exception 'the till should hold only % before today''s cash sales. If today''s takings cover it, say where the cash came from', public.money_text(held);
  end if;
  return true;
end $$;

-- public.pay_bills(uuid, uuid, text, uuid, text, text, jsonb, jsonb, jsonb, text), from 20261112000001_week_test_fixes.sql: money_text; "the owner".
create or replace function public.pay_bills(p_outlet uuid, p_by uuid, p_doc_key text, p_supplier uuid, p_method text, p_reference text,
  p_allocations jsonb, p_entry jsonb, p_proof jsonb default null, p_till_note text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; a jsonb; owed bigint; total bigint := 0; lines jsonb := p_entry->'lines'; eid bigint;
        today date := public.business_date_for(public.kanjo_now()); sup text; tnote text;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner pays suppliers'; end if;
  if p_method not in ('bank', 'cash') then raise exception 'say whether it was paid by bank transfer or cash'; end if;
  if length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the bank reference, or say how it was paid'; end if;
  if jsonb_typeof(p_allocations) <> 'array' or jsonb_array_length(p_allocations) = 0 then raise exception 'pick at least one bill to pay'; end if;
  select name into sup from public.suppliers where id = p_supplier and outlet_id = p_outlet;
  if sup is null then raise exception 'pick a supplier from this outlet''s list'; end if;
  perform pg_advisory_xact_lock(hashtext('doc:' || p_doc_key));   -- two taps at once: the second waits, then sees the first
  if exists (select 1 from public.documents where doc_key = p_doc_key) then raise exception 'this payment was already recorded'; end if;

  for a in select value from jsonb_array_elements(p_allocations) loop
    if (a->>'amount_kobo')::bigint is null or (a->>'amount_kobo')::bigint <= 0 then raise exception 'each amount must be more than zero'; end if;
    if not exists (select 1 from public.documents where id = (a->>'document_id')::bigint and outlet_id = p_outlet and supplier_id = p_supplier) then
      raise exception 'bill % isn''t one of this supplier''s bills', a->>'document_id';
    end if;
    owed := public.outstanding((a->>'document_id')::bigint);
    if owed is null then raise exception 'bill % isn''t a credit bill in the books', a->>'document_id'; end if;
    if (a->>'amount_kobo')::bigint > owed then raise exception 'bill % owes only %', a->>'document_id', public.money_text(owed); end if;
    total := total + (a->>'amount_kobo')::bigint;
  end loop;
  if jsonb_typeof(lines) <> 'array' or jsonb_array_length(lines) <> 2
     or not exists (select 1 from jsonb_array_elements(lines) x where x->>'account' = '2000' and (x->>'debit')::bigint = total
                    and coalesce((x->>'credit')::bigint, 0) = 0 and (x->>'supplier')::uuid = p_supplier)
     or not exists (select 1 from jsonb_array_elements(lines) x where x->>'account' = case p_method when 'bank' then '1020' else '1000' end
                    and (x->>'credit')::bigint = total and coalesce((x->>'debit')::bigint, 0) = 0) then
    raise exception 'the entry doesn''t match the payment';
  end if;
  if p_method = 'cash' and public.check_till(p_outlet, total, p_till_note) then tnote := btrim(p_till_note); end if;

  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, method, amount_kobo, revision, created_by, submitted_at, till_note)
  values (p_outlet, 'payment', p_doc_key, 'draft', today, p_supplier, btrim(p_reference), p_method, total, 1, p_by, public.kanjo_now(), tnote)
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
    public.person_name(p_by) || ' paid ' || sup || ' ' || public.money_text(total) || ' (' || btrim(p_reference) || ')'
    || coalesce('. More than the till held: ' || tnote, ''), '/payments', p_by);
  return jsonb_build_object('status', 'posted', 'document_id', d.id, 'entry_id', eid);
end $$;

-- public.pay_advance(uuid, uuid, text, uuid, text, text, bigint, jsonb, jsonb, text), from 20261112000001_week_test_fixes.sql: money_text; "the owner".
create or replace function public.pay_advance(p_outlet uuid, p_by uuid, p_doc_key text, p_supplier uuid, p_method text, p_reference text, p_amount bigint,
  p_entry jsonb, p_proof jsonb default null, p_till_note text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; l jsonb := p_entry->'lines'; eid bigint; sup text; tnote text;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner pays an advance'; end if;
  select name into sup from public.suppliers where id = p_supplier and outlet_id = p_outlet and active;
  if sup is null then raise exception 'pick an approved supplier from this outlet''s list'; end if;
  if p_method not in ('bank', 'cash') then raise exception 'say whether it was a bank transfer or cash'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'an advance must be more than zero'; end if;
  if length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the bank reference, or say how it was paid'; end if;
  perform pg_advisory_xact_lock(hashtext('doc:' || p_doc_key));   -- two taps at once: the second waits, then sees the first
  if exists (select 1 from public.documents where doc_key = p_doc_key) then raise exception 'this advance was already recorded'; end if;
  if jsonb_array_length(l) <> 2 or public.entry_side(l, '1400', 'debit') <> p_amount
     or not exists (select 1 from jsonb_array_elements(l) x where x->>'account' = '1400' and (x->>'supplier')::uuid = p_supplier)
     or public.entry_side(l, case p_method when 'bank' then '1020' else '1000' end, 'credit') <> p_amount then
    raise exception 'the entry doesn''t match the advance';
  end if;
  if p_method = 'cash' and public.check_till(p_outlet, p_amount, p_till_note) then tnote := btrim(p_till_note); end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, method, amount_kobo, revision, created_by, submitted_at, advance, till_note)
  values (p_outlet, 'payment', p_doc_key, 'draft', public.business_date_for(public.kanjo_now()), p_supplier, btrim(p_reference), p_method, p_amount, 1, p_by, public.kanjo_now(), true, tnote)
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
    public.person_name(p_by) || ' paid ' || sup || ' ' || public.money_text(p_amount) || ' in advance (' || btrim(p_reference) || ')'
    || coalesce('. More than the till held: ' || tnote, ''), '/payments', p_by);
  return jsonb_build_object('document_id', d.id, 'entry_id', eid);
end $$;

-- public.submit_cost(uuid, uuid, text, text, bigint, text, text, text, jsonb, text), from 20261113000001_cash_after_close.sql: money_text; "the owner".
create or replace function public.submit_cost(p_outlet uuid, p_by uuid, p_line text, p_what text, p_amount bigint, p_head text, p_head_source text,
  p_paid_by text, p_entry jsonb default null, p_till_note text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]); eid bigint; tnote text;
        over_till boolean := false;
begin
  if not public.member_has_role(p_outlet, p_by, array['gm', 'owner', 'accountant']::public.app_role[]) then raise exception 'only the GM, the accountant or the owner records costs'; end if;
  if p_paid_by = 'cash' then
    if owner then
      if public.check_till(p_outlet, p_amount, p_till_note) then tnote := btrim(p_till_note); end if;
    else
      over_till := p_amount > public.till_now(p_outlet);
    end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, status, proposed_by, decided_by, decided_at, self_approved, till_note)
  values (p_outlet, public.business_date_for(public.kanjo_now()), btrim(p_line), btrim(p_what), p_amount, p_head, p_head_source, p_paid_by,
          case when owner then 'posted' else 'proposed' end, p_by, case when owner then p_by end, case when owner then public.kanjo_now() end, owner, tnote)
  returning * into c;
  if owner then
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    perform public.notify(p_outlet, '{owner}', null, 'cost', 'Cost to approve',
      public.person_name(p_by) || ': ' || c.what || ', ' || public.money_text(c.amount_kobo) || case c.paid_by when 'cash' then ' from the till' when 'bank' then ' by bank' else ', still owed' end
      || case when over_till then ', more than the till holds now' else '' end,
      '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', case when owner then 'posted' else 'proposed' end, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- the old helpers go, once nothing calls them
do $$
declare still text;
begin
  select string_agg(p.proname, ', ' order by p.proname) into still
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname not in ('naira', 'membership_live', 'policy_value', 'policy_in_force')
    and (p.prosrc ~ 'naira\(' or p.prosrc ~ 'membership_live\(\s*\w+\.active_from' or p.prosrc ~ 'policy_value\(\s*'''
         or p.prosrc ~ 'policy_in_force\(\s*(public\.business_date_for|p_on\)|'')');
  if still is not null then raise exception 'these functions still call an old helper: %', still; end if;
end $$;

drop function public.naira(bigint);
drop function public.membership_live(date, date, timestamptz);
drop function public.policy_value(text);
drop function public.policy_in_force(date);
