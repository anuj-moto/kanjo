-- Cash after the count goes to the next day's count.
--
-- The owner's rule (2 December 2026): every cash count stays with its own day. Once the GM has counted the till and closed
-- a day, cash that moves after that (a cash bill, a cash payment, a cash cost, an advance, a correction that touches the
-- till) left the till after the count, so it belongs to the next count. It posts to the next day that hasn't been
-- closed, linked back to the day it was for, so the closed day's cash figures never change after the count.
-- Credit bills are not cash and keep the old rule: late paper goes into its own day until the 11:00 lock.

-- A day whose cash has been counted and closed.
create or replace function public.cash_counted(p_outlet uuid, p_date date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.day_closes where outlet_id = p_outlet and business_date = p_date and closed_at is not null)
$$;

-- The day a cash movement meant for p_date belongs to: p_date itself, or the first day after it not yet closed.
create or replace function public.cash_day(p_outlet uuid, p_date date) returns date
language plpgsql stable security definer set search_path = public as $$
declare d date := p_date; n int := 0;
begin
  while n < 14 and public.cash_counted(p_outlet, d) loop d := d + 1; n := n + 1; end loop;
  return d;
end $$;

revoke execute on function public.cash_counted(uuid, date) from public, anon, authenticated;
revoke execute on function public.cash_day(uuid, date) from public, anon, authenticated;
grant execute on function public.cash_counted(uuid, date) to service_role;
grant execute on function public.cash_day(uuid, date) to service_role;

-- post_entry, as in the ledger core, with one addition: an entry that moves cash (account 1000) into a day already
-- counted and closed goes to the next open count instead, linked back. The close's own entries (sales, banking, the
-- cash count) and the card settlement are what the count is made of, so they stay on their day.
create or replace function public.post_entry(
  p_outlet uuid, p_business_date date, p_type text, p_memo text, p_idempotency_key text,
  p_lines jsonb, p_rule_version text, p_posted_by uuid default null,
  p_reverses bigint default null, p_linked_date date default null)
returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare existing bigint; prev text; new_id bigint; lines_text text; h text; l jsonb; dr bigint; cr bigint; moved date;
begin
  perform pg_advisory_xact_lock(hashtext(p_outlet::text));          -- one poster per outlet at a time
  select id into existing from public.journal_entries where idempotency_key = p_idempotency_key;
  if found then return existing; end if;                              -- same request twice, same result

  select coalesce(sum(coalesce((x->>'debit')::bigint, 0)), 0), coalesce(sum(coalesce((x->>'credit')::bigint, 0)), 0)
    into dr, cr from jsonb_array_elements(p_lines) x;
  if jsonb_array_length(p_lines) < 2 or dr <> cr then
    raise exception 'journal entry does not balance (debits %, credits %)', dr, cr;
  end if;

  -- Cash after the count: to the next day's count, linked back to the day it was for.
  if p_type not in ('opening', 'sales', 'banking', 'cash_count', 'settlement')
     and exists (select 1 from jsonb_array_elements(p_lines) x where x->>'account' = '1000') then
    moved := public.cash_day(p_outlet, p_business_date);
    if moved <> p_business_date then
      p_linked_date := coalesce(p_linked_date, p_business_date);
      p_business_date := moved;
    end if;
  end if;

  select string_agg(concat_ws(':', x->>'account', coalesce(nullif(x->>'supplier', '')::uuid::text, ''),
                              coalesce((x->>'debit')::bigint, 0)::text, coalesce((x->>'credit')::bigint, 0)::text), ',' order by ord)
    into lines_text from jsonb_array_elements(p_lines) with ordinality as t(x, ord);
  select hash into prev from public.journal_entries where outlet_id = p_outlet order by id desc limit 1;
  h := encode(extensions.digest(coalesce(prev, '') || public.entry_canonical(p_outlet, p_business_date, p_type, p_memo, p_idempotency_key, p_rule_version, p_reverses, lines_text), 'sha256'), 'hex');

  insert into public.journal_entries (outlet_id, business_date, entry_type, memo, idempotency_key, rule_version, reverses_entry_id, linked_business_date, posted_by, prev_hash, hash)
  values (p_outlet, p_business_date, p_type, p_memo, p_idempotency_key, p_rule_version, p_reverses, p_linked_date, p_posted_by, prev, h)
  returning id into new_id;

  for l in select value from jsonb_array_elements(p_lines) loop
    insert into public.journal_lines (entry_id, account_code, supplier_id, debit_kobo, credit_kobo)
    values (new_id, l->>'account', nullif(l->>'supplier', '')::uuid, coalesce((l->>'debit')::bigint, 0), coalesce((l->>'credit')::bigint, 0));
  end loop;
  return new_id;
end $$;

-- What the till should hold right now, for the next count: after tonight's close, that is tomorrow's.
create or replace function public.till_now(p_outlet uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select public.expected_cash(p_outlet, public.cash_day(p_outlet, public.business_date_for(public.kanjo_now())))
$$;
revoke execute on function public.till_now(uuid) from public, anon, authenticated;
grant execute on function public.till_now(uuid) to service_role;

-- The till check uses it.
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
    raise exception 'the till should hold only % before today''s cash sales. If today''s takings cover it, say where the cash came from', public.naira(held);
  end if;
  return true;
end $$;

-- The GM's cash cost warns the owner against the same figure (submit_cost as in the week-test fixes, one line changed).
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
      public.person_name(p_by) || ': ' || c.what || ', ' || public.naira(c.amount_kobo) || case c.paid_by when 'cash' then ' from the till' when 'bank' then ' by bank' else ', still owed' end
      || case when over_till then ', more than the till holds now' else '' end,
      '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', case when owner then 'posted' else 'proposed' end, 'entry_id', eid);
end $$;
