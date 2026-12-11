-- Wording (11 December 2026): Indian owners and GMs call the cash drawer the cash counter, so every message the
-- books send says "cash counter", never "till". Only the words change: each function below is its latest definition,
-- from the migration named above it, with its messages reworded. Internal names (till_now, check_till, till_counted,
-- the 'till:' lock key) stay as they are. The app matches the new wording of check_till's message (server/payments.ts).

-- public.check_till, from 20261206000002_business_scoped_functions.sql: 2 message(s) reworded.
create or replace function public.check_till(p_outlet uuid, p_amount bigint, p_note text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare held bigint;
begin
  perform pg_advisory_xact_lock(hashtext('till:' || p_outlet));
  held := public.till_now(p_outlet);
  if p_amount <= held then return false; end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    if held <= 0 then
      raise exception 'the cash counter should be empty before today''s cash sales. If today''s takings cover it, say where the cash came from';
    end if;
    raise exception 'the cash counter should hold only % before today''s cash sales. If today''s takings cover it, say where the cash came from', public.money_text(held);
  end if;
  return true;
end $$;

-- public.paid_words, from 20261209000001_money_out.sql: 1 message(s) reworded.
create or replace function public.paid_words(p_paid_by text) returns text
language sql immutable as $$
  select case p_paid_by when 'cash' then ' from the cash counter' when 'bank' then ' by bank' when 'staff' then ', paid from their own pocket' else ', still owed' end
$$;

-- public.pay_advance, from 20261206000002_business_scoped_functions.sql: 1 message(s) reworded.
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
    || coalesce('. More than the cash counter held: ' || tnote, ''), '/payments', p_by);
  return jsonb_build_object('document_id', d.id, 'entry_id', eid);
end $$;

-- public.pay_bills, from 20261206000002_business_scoped_functions.sql: 1 message(s) reworded.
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
    || coalesce('. More than the cash counter held: ' || tnote, ''), '/payments', p_by);
  return jsonb_build_object('status', 'posted', 'document_id', d.id, 'entry_id', eid);
end $$;

-- public.record_cash_count, from 20261207000003_floor_close.sql: 2 message(s) reworded.
create or replace function public.record_cash_count(p_outlet uuid, p_date date, p_by uuid, p_counted bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; e bigint; v_floor boolean := public.is_floor_outlet(p_outlet); why text[];
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.report_id is null then
    if v_floor then raise exception 'build the report from the bills first: the cash sales are part of what should be in the cash counter'; end if;
    raise exception 'enter the sales report first: the cash sales are part of what should be in the cash counter';
  end if;
  if c.counted_kobo is not null then raise exception 'the cash was already counted'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'type the cash you counted'; end if;
  if v_floor then
    perform 1 from public.visits where outlet_id = p_outlet and business_date = p_date for share;
    why := public.tables_day_blockers(p_outlet, p_date, c.report_id);
    if cardinality(why) > 0 then raise exception '%', why[1]; end if;
  end if;
  e := public.expected_cash(p_outlet, p_date);
  update public.day_closes set counted_kobo = p_counted, expected_kobo = e, counted_by = p_by, counted_at = public.kanjo_now()
  where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('expected', e, 'difference', p_counted - e);
end $$;

-- public.reopen_bill, from 20261207000002_floor_flow.sql: 1 message(s) reworded.
create or replace function public.reopen_bill(p_visit uuid, p_by uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner or the GM reopens a bill';
  v public.visits%rowtype;
  r text;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into v from public.visits where id = p_visit;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(v.outlet_id, p_by, array['owner', 'gm']::public.app_role[], null, refusal);
  r := public.floor_reason(p_reason);
  perform 1 from public.outlets where id = v.outlet_id for key share;
  perform 1 from public.dining_tables where id = v.table_id for no key update;
  select * into v from public.visits where id = p_visit for update;
  if v.status = 'open' then
    if v.reopened_count > 0 then return jsonb_build_object('pings', public.floor_pings(v.outlet_id, v.id, null, null)); end if;
    raise exception 'this bill isn''t paid yet';
  end if;
  if v.status = 'empty' then raise exception 'only a paid bill can be reopened'; end if;
  if public.till_counted(v.outlet_id, v.business_date) then raise exception 'that day''s cash counter is counted: the bill can''t be reopened'; end if;
  if exists (select 1 from public.visits where table_id = v.table_id and status = 'open' and id <> v.id) then
    raise exception 'this table has another open bill: settle it first';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.bill_payments set reversed_at = public.kanjo_now(), reversed_by = p_by, reverse_reason = r where visit_id = v.id and reversed_at is null;
  update public.visits set status = 'open', reopened_count = reopened_count + 1, paid_at = null, paid_by = null, dishes_kobo = null,
    discounts_kobo = null, service_kobo = null, cgst_kobo = null, sgst_kobo = null, total_kobo = null, tips_kobo = null,
    gst_rate_bp = null, service_charge_bp = null
  where id = v.id;
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(v.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'reopen_bill', jsonb_build_object('outlet', v.outlet_id, 'visit', v.id, 'invoice_no', v.invoice_no, 'total_kobo', v.total_kobo,
                                                  'reason', r));
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- public.repay_staff, from 20261209000001_money_out.sql: 3 message(s) reworded.
create or replace function public.repay_staff(p_cost bigint, p_by uuid, p_paid_from text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; l jsonb := p_entry->'lines'; eid bigint; rid bigint;
begin
  select * into c from public.costs where id = p_cost for update;
  if not found or c.paid_by <> 'staff' then raise exception 'that isn''t a spend owed to staff'; end if;
  if c.status <> 'posted' then raise exception 'only an approved spend is paid back'; end if;
  if exists (select 1 from public.staff_repayments where cost_id = c.id) then raise exception 'this spend is already paid back'; end if;
  if p_paid_from not in ('cash', 'bank') then raise exception 'say whether it was paid from the cash counter or the bank'; end if;
  if p_paid_from = 'bank' and not public.member_has_role(c.outlet_id, p_by, array['owner']::public.app_role[]) then
    raise exception 'only the owner pays back from the bank';
  end if;
  if not public.member_has_role(c.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner pays staff back'; end if;
  if p_entry is null or jsonb_typeof(l) <> 'array' or jsonb_array_length(l) <> 2 or public.entry_side(l, '2210', 'debit') <> c.amount_kobo
     or public.entry_side(l, case p_paid_from when 'bank' then '1020' else '1000' end, 'credit') <> c.amount_kobo then
    raise exception 'the entry doesn''t match the repayment';
  end if;
  if p_paid_from = 'cash' then
    perform pg_advisory_xact_lock(hashtext('till:' || c.outlet_id));
    if c.amount_kobo > public.till_now(c.outlet_id) then   -- short: refused, it stays owed
      raise exception 'the cash counter holds only %: it stays owed until there is cash, or the owner pays it by bank', public.money_text(greatest(public.till_now(c.outlet_id), 0));
    end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  eid := public.post_entry(c.outlet_id, public.business_date_for(public.kanjo_now()), 'payment', p_entry->>'memo', 'repay:' || c.id, l, p_entry->>'rule_version', p_by);
  insert into public.staff_repayments (outlet_id, cost_id, person_id, amount_kobo, paid_from, paid_by, entry_id)
  values (c.outlet_id, c.id, c.owed_to, c.amount_kobo, p_paid_from, p_by, eid) returning id into rid;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(c.outlet_id, null, array[c.owed_to], 'cost', 'Paid back',
    c.what || ', ' || public.money_text(c.amount_kobo) || case p_paid_from when 'cash' then ' from the cash counter.' else ' by bank.' end, '/spends', p_by);
  return jsonb_build_object('repayment_id', rid, 'entry_id', eid);
end $$;

-- public.submit_cost, from 20261206000002_business_scoped_functions.sql: 2 message(s) reworded.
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
      public.person_name(p_by) || ': ' || c.what || ', ' || public.money_text(c.amount_kobo) || case c.paid_by when 'cash' then ' from the cash counter' when 'bank' then ' by bank' else ', still owed' end
      || case when over_till then ', more than the cash counter holds now' else '' end,
      '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', case when owner then 'posted' else 'proposed' end, 'entry_id', eid);
end $$;

-- public.submit_staff_spend, from 20261209000001_money_out.sql: 1 message(s) reworded.
create or replace function public.submit_staff_spend(p_outlet uuid, p_by uuid, p_what text, p_amount bigint, p_head text, p_paid_by text,
  p_spent_on date, p_photo jsonb, p_note text default null, p_entry jsonb default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]);
        gm boolean := public.member_has_role(p_outlet, p_by, array['gm']::public.app_role[]); eid bigint; twin bigint;
        v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), ''); today date := public.business_date_for(public.kanjo_now());
        oldest int := public.policy_value(p_outlet, 'maxBillAgeDays');
begin
  if not public.member_has_role(p_outlet, p_by, array['staff', 'gm', 'owner']::public.app_role[]) then raise exception 'this person doesn''t work at this outlet'; end if;
  if char_length(btrim(coalesce(p_what, ''))) < 2 then raise exception 'say what it was for'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'the amount must be more than zero'; end if;
  if p_head is null or p_head not in ('6100', '6200', '6300', '6400', '6500', '6600', '6700', '6800') then raise exception 'pick the kind of cost'; end if;
  if p_paid_by not in ('staff', 'cash') then raise exception 'say whether you paid it yourself or from the cash counter'; end if;
  if p_spent_on is null or p_spent_on > today then raise exception 'pick the day on the bill, today or earlier'; end if;
  if p_spent_on < today - oldest then raise exception 'bills older than % days aren''t accepted: give it to the owner', oldest; end if;
  if p_photo is null then raise exception 'add a photo of the bill'; end if;
  perform pg_advisory_xact_lock(hashtext('spend:' || p_outlet));   -- two taps at once: the second sees the first
  select id into twin from public.costs
  where outlet_id = p_outlet and source = 'staff' and proposed_by = p_by and amount_kobo = p_amount and spent_on = p_spent_on and status <> 'rejected'
  order by id limit 1;
  if twin is not null and v_note is null then
    raise exception 'you already handed in % for %: if this is another bill, say so in a note', public.money_text(p_amount), public.day_label(p_spent_on);
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, status, proposed_by, decided_by, decided_at,
                            self_approved, source, owed_to, spent_on, waits_for, looks_like, note)
  values (p_outlet, today, btrim(p_what), btrim(p_what), p_amount, p_head, 'person', p_paid_by,
          case when owner then 'posted' else 'proposed' end, p_by, case when owner then p_by end, case when owner then public.kanjo_now() end,
          owner, 'staff', case when p_paid_by = 'staff' then p_by end, p_spent_on, case when gm or owner then 'owner' else 'gm' end, twin, v_note)
  returning * into c;
  perform public.attach_cost_photo(c, p_photo, p_by);
  if owner then
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    perform public.notify(p_outlet, case when gm then '{owner}' else '{gm}' end::text[], null, 'cost', 'Spend to approve',
      public.person_name(p_by) || ': ' || c.what || ', ' || public.money_text(c.amount_kobo) || public.paid_words(c.paid_by)
      || case when twin is not null then '. Same amount and day as an earlier one: ' || v_note else '' end, '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', c.status, 'entry_id', eid, 'looks_like', twin);
end $$;
