-- Fixes from the week-long stability run (23 to 29 November 2026, simulated).

-- 4. Cash going out of the till (supplier payments, advances, costs) is checked against what the till should hold, the
--    way cash bills already are. The owner is the one who pays and approves, so instead of routing it to them Kanjō stops once
--    and asks them to say where the cash came from (today's takings, usually). The note is kept with the record.
--    Defined first because the payment functions in 1 use it.
alter table public.documents add column till_note text;
alter table public.costs add column till_note text;

-- Raises when the cash is more than the till should hold and no note says where it came from; returns true when the
-- cash was more than the till and a note was given, so the caller keeps the note. One cash payout at a time per outlet,
-- so two at once can't both pass on the same balance.
create or replace function public.check_till(p_outlet uuid, p_amount bigint, p_note text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare held bigint;
begin
  perform pg_advisory_xact_lock(hashtext('till:' || p_outlet));
  held := public.expected_cash(p_outlet, public.business_date_for(public.kanjo_now()));
  if p_amount <= held then return false; end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    if held <= 0 then
      raise exception 'the till should be empty before today''s cash sales. If today''s takings cover it, say where the cash came from';
    end if;
    raise exception 'the till should hold only % before today''s cash sales. If today''s takings cover it, say where the cash came from', public.naira(held);
  end if;
  return true;
end $$;
revoke execute on function public.check_till(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.check_till(uuid, bigint, text) to service_role;

-- The payment and cost functions gain a note argument, so the old signatures go first.
drop function public.pay_bills(uuid, uuid, text, uuid, text, text, jsonb, jsonb, jsonb);
drop function public.pay_advance(uuid, uuid, text, uuid, text, text, bigint, jsonb, jsonb);
drop function public.submit_cost(uuid, uuid, text, text, bigint, text, text, text, jsonb);

-- 1. Two taps on "Pay" at the same moment: both passed the "already recorded" check before either saved, and the second
--    failed on the unique key with a raw database error. A lock on the payment's key makes the second wait and then get
--    the same plain answer a later resubmit gets.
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
    public.person_name(p_by) || ' paid ' || sup || ' ' || public.naira(total) || ' (' || btrim(p_reference) || ')'
    || coalesce('. More than the till held: ' || tnote, ''), '/payments', p_by);
  return jsonb_build_object('status', 'posted', 'document_id', d.id, 'entry_id', eid);
end $$;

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
    public.person_name(p_by) || ' paid ' || sup || ' ' || public.naira(p_amount) || ' in advance (' || btrim(p_reference) || ')'
    || coalesce('. More than the till held: ' || tnote, ''), '/payments', p_by);
  return jsonb_build_object('document_id', d.id, 'entry_id', eid);
end $$;

-- 2. New limits are checked against Kanjō's business date (local time, the day turning at 06:00), not the database's UTC calendar.
create or replace function public.propose_policy(p_by uuid, p_version text, p_body jsonb, p_from date, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.role in ('owner', 'accountant') and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner or the accountant changes the limits';
  end if;
  if p_version !~ '^policy-\d+\.\d+$' then raise exception 'name the version like policy-1.1'; end if;
  if p_from < public.business_date_for(public.kanjo_now()) then raise exception 'new limits start today or later'; end if;
  insert into public.policies (version, body, signed_by, effective_from, proposed_by, note) values (p_version, p_body, array[p_by], p_from, p_by, nullif(btrim(coalesce(p_note, '')), ''));
exception when unique_violation then
  raise exception 'version % already exists', p_version;
end $$;

--    The same for memberships: someone added between 01:00 and 06:00 local time was given tomorrow's start date by the
--    database's UTC calendar, so they could not work until 06:00, and the role checks read "today" from UTC too.
alter table public.memberships alter column active_from set default public.business_date_for(public.kanjo_now());
alter table public.policies alter column effective_from set default public.business_date_for(public.kanjo_now());

-- public.unlock_day(uuid,date,uuid,text,int), from 20261026000001_ledger_core.sql
create or replace function public.unlock_day(p_outlet uuid, p_date date, p_by uuid, p_reason text, p_minutes int default 60) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.outlet_id = p_outlet
                 and m.role = 'owner' and (m.active_to is null or m.active_to >= public.business_date_for(public.kanjo_now()))) then
    raise exception 'only the owner can unlock a day';
  end if;
  if p_reason is null or length(trim(p_reason)) = 0 then raise exception 'an unlock needs a reason'; end if;
  insert into public.business_days (outlet_id, business_date, state) values (p_outlet, p_date, 'locked')
    on conflict (outlet_id, business_date) do nothing;
  update public.business_days set unlocked_until = public.kanjo_now() + make_interval(mins => p_minutes), unlock_reason = p_reason
    where outlet_id = p_outlet and business_date = p_date;
  insert into public.audit_log (actor, action, detail)
    values (p_by, 'unlock_day', jsonb_build_object('outlet', p_outlet, 'date', p_date, 'reason', p_reason, 'minutes', p_minutes));
end $$;

-- public.membership_live(date,date,timestamptz), from 20261103000001_people_limits.sql
create or replace function public.membership_live(p_from date, p_to date, p_ended timestamptz) returns boolean
language sql stable as $$
  select p_from <= public.business_date_for(public.kanjo_now()) and (p_to is null or p_to >= public.business_date_for(public.kanjo_now())) and (p_ended is null or p_ended > public.kanjo_now())
$$;

-- public.switch_on(uuid,uuid,uuid,text), from 20261103000001_people_limits.sql
create or replace function public.switch_on(p_outlet uuid, p_person uuid, p_by uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'say why, for the record'; end if;
  update public.memberships set ended_at = null, ended_by = null, end_reason = null, active_to = null
  where person_id = p_person and outlet_id = p_outlet and (ended_at is not null or active_to < public.business_date_for(public.kanjo_now()));
  if not found then raise exception 'this person already has access'; end if;
  insert into public.audit_log (actor, action, detail) values (p_by, 'switch_on', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'reason', btrim(p_reason)));
end $$;

-- public.add_person(uuid,uuid,text,public.app_role,text[],text,text), from 20261106000001_admin.sql
create or replace function public.add_person(p_outlet uuid, p_by uuid, p_name text, p_role public.app_role, p_duties text[], p_email text default null, p_phone text default null)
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
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p, p_outlet, p_role, coalesce(p_duties, '{}'), public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_person', jsonb_build_object('person', p, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
  return p;
exception when unique_violation then
  raise exception 'someone already uses that email address';
end $$;

-- public.set_access(uuid,uuid,uuid,public.app_role,text[],boolean), from 20261106000001_admin.sql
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
    update public.memberships set ended_at = public.kanjo_now(), ended_by = p_by, end_reason = 'Role changed to ' || p_role
    where person_id = p_person and outlet_id = p_outlet and role <> p_role and role <> 'owner' and ended_at is null;
  end if;
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p_person, p_outlet, p_role, coalesce(p_duties, '{}'), public.business_date_for(public.kanjo_now()))
  on conflict (person_id, outlet_id, role) do update set duties = excluded.duties, ended_at = null, ended_by = null, end_reason = null, active_to = null;
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'set_access', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
end $$;

-- public.bootstrap_owner(text,text,text,text), from 20261107000001_pin_sign_in.sql
create or replace function public.bootstrap_owner(p_outlet_name text, p_owner_name text, p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare o uuid := gen_random_uuid(); p uuid := gen_random_uuid();
begin
  if exists (select 1 from public.outlets) then raise exception 'this database is already set up; add people from the app'; end if;
  if length(btrim(coalesce(p_outlet_name, ''))) < 2 or length(btrim(coalesce(p_owner_name, ''))) < 2 then raise exception 'give the outlet''s and the owner''s names'; end if;
  if p_phone !~ '^\+\d{8,15}$' then raise exception 'give the owner''s phone number with its country code'; end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  insert into public.outlets (id, name) values (o, btrim(p_outlet_name));
  insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values (p, btrim(p_owner_name), p_phone, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), now());
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p, o, 'owner', public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, detail) values (p, 'bootstrap', jsonb_build_object('outlet', o));
  return jsonb_build_object('outlet_id', o, 'person_id', p);
end $$;

-- public.add_outlet(uuid,text), from 20261109000001_add_outlet.sql
create or replace function public.add_outlet(p_by uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare o uuid := gen_random_uuid(); n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')); taken text;
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.role = 'owner'
                 and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner adds an outlet';
  end if;
  if length(n) < 2 or length(n) > 60 then raise exception 'give the outlet a name of 2 to 60 characters'; end if;
  select name into taken from public.outlets where lower(name) = lower(n);
  if taken is not null then raise exception 'there is already an outlet called %', taken; end if;
  insert into public.outlets (id, name) values (o, n);
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p_by, o, 'owner', public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_outlet', jsonb_build_object('outlet', o, 'name', n));
  return o;
end $$;

--    The first limits (policy-1.0) always apply until signed new ones take over. They were dated by the UTC calendar, so
--    on a fresh database between 01:00 and 06:00 local time no limits were "in force": the cash tolerance read as empty and a
--    short count closed the day without a note.
create or replace function public.policy_in_force(p_on date) returns public.policies
language sql stable security definer set search_path = public as $$
  select p.* from public.policies p
  where p.version = 'policy-1.0' or (
      p.effective_from <= p_on
      and exists (select 1 from public.memberships m where m.person_id = any (p.signed_by) and m.role = 'owner')
      and exists (select 1 from public.memberships m where m.person_id = any (p.signed_by) and m.role = 'accountant'))
  order by (p.version <> 'policy-1.0') desc, p.effective_from desc, p.created_at desc limit 1
$$;

-- 3. The accountant's work shows in the owner's team activity: bank balance and statement, matching, explanations, supplier
--    statements and adjustments. Their times follow Kanjō's clock, like every other step.
alter table public.bank_balances alter column entered_at set default public.kanjo_now();
alter table public.bank_statement_lines alter column entered_at set default public.kanjo_now();
alter table public.payment_clearances alter column cleared_at set default public.kanjo_now();
alter table public.statement_line_notes alter column noted_at set default public.kanjo_now();
alter table public.supplier_statements alter column entered_at set default public.kanjo_now();
alter table public.reconciliation_items alter column created_at set default public.kanjo_now();
alter table public.adjustment_requests alter column created_at set default public.kanjo_now();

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
             || case when b.balance_kobo = b.book_kobo then ', agrees with the books' else ', ' || public.naira(abs(b.balance_kobo - b.book_kobo)) || ' different' end,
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
             || case when ss.balance_kobo = ss.ledger_kobo then ', agrees with the books' else ', ' || public.naira(abs(ss.balance_kobo - ss.ledger_kobo)) || ' different' end,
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

-- 4 (continued). Costs paid from the till. The owner's own cash cost posts at once, so the till check is theirs. A cash cost from
--    the GM or the accountant waits for the owner as before, and the check runs when they approve it: their approval note says
--    where the cash came from. The notice they get says when a proposed cost is already more than the till holds.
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
      over_till := p_amount > public.expected_cash(p_outlet, public.business_date_for(public.kanjo_now()));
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
      public.person_name(p_by) || ': ' || c.what || ', ' || public.naira(c.amount_kobo) || case c.paid_by when 'cash' then ' from the till' when 'bank' then ' by bank' else ', still owed' end
      || case when over_till then ', more than the till holds now' else '' end,
      '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', case when owner then 'posted' else 'proposed' end, 'entry_id', eid);
end $$;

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
    c.what || ', ' || public.naira(c.amount_kobo) || coalesce(': ' || v_note, '.'), '/costs', p_by);
  return jsonb_build_object('status', case when p_approve then 'posted' else 'rejected' end, 'entry_id', eid);
end $$;
