-- Phase 1 (finance back office), part 3: the day close posts each tax and UPI to its own account, and checks every void.
--
-- public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb), from 20261207000003_floor_close.sql:
--   - a report must be split (its CGST, SGST and VAT, and the UPI part of its transfers: report_is_split) before its
--     day closes; one saved before the split is split once with split_pos_report;
--   - the sales entry posts UPI to 1015 UPI clearing and only bank transfers to 1020, CGST to 2310, SGST to 2320 and VAT
--     to 2330, nothing to 2300, and no line on any account the report doesn't fill (until now an extra balanced pair of
--     lines passed);
--   - the void check reads every void of the day (day_void_list): a report's void needs its reason, and a void on a
--     floor outlet's table still waiting for the GM stops the close;
--   - "the payments don't add up to the bills", and the owner's message gives net sales before taxes and service charge.
-- The sales entry's key (sales:<outlet>:<date>) is unchanged, so expected_cash and till_now read it as before.
create or replace function public.close_business_day(p_outlet uuid, p_date date, p_by uuid, p_sales_entry jsonb, p_banking_entry jsonb,
  p_cash_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; failing text[] := '{}'; expected bigint; diff bigint; sid bigint;
        l jsonb; broken bigint; v_seal text; tol bigint := public.policy_value(p_outlet, 'cashTolerance'); no_sales boolean;
        gm_limit bigint := public.policy_value(p_outlet, 'cashGmLimit'); v_floor boolean := public.is_floor_outlet(p_outlet);
begin
  c := public.close_row(p_outlet, p_date, p_by);
  select * into r from public.pos_reports where id = c.report_id;
  if not found then failing := failing || 'the sales report isn''t in'::text;
  else
    if r.card_kobo + r.cash_kobo + r.transfer_kobo + r.guest_credit_kobo <> r.gross_kobo - r.discounts_kobo + r.tips_kobo then
      failing := failing || ('the payments don''t add up to the bills' || case when r.tips_kobo > 0 then ' and tips' else '' end);
    end if;
    if not public.report_is_split(r) then
      failing := failing || 'the taxes and UPI aren''t split: read the report again or type them'::text;
    end if;
    if c.slip_total_kobo is distinct from r.card_kobo then
      failing := failing || case when v_floor then 'the card slip doesn''t match the card paid on the bills, tips included'
                                 else 'the card slip doesn''t match the POS card total' end;
    end if;
    if exists (select 1 from public.day_void_list(p_outlet, p_date) v where v.kind = 'report' and v.status = 'unexplained') then
      failing := failing || 'a void has no reason'::text;
    end if;
    if exists (select 1 from public.day_void_list(p_outlet, p_date) v where v.kind = 'floor' and v.status = 'requested') then
      failing := failing || 'a void is waiting for the GM'::text;
    end if;
  end if;
  if v_floor then failing := failing || public.tables_day_blockers(p_outlet, p_date, c.report_id); end if;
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

  -- The sales entry must say exactly what the report says; a day with no sales has none.
  no_sales := r.gross_kobo = 0 and r.discounts_kobo = 0 and r.taxes_kobo = 0 and coalesce(r.service_charge_kobo, 0) = 0
              and coalesce(r.tips_kobo, 0) = 0 and r.card_kobo = 0 and r.cash_kobo = 0 and r.transfer_kobo = 0 and r.guest_credit_kobo = 0;
  if p_sales_entry is not null and jsonb_typeof(p_sales_entry) = 'null' then p_sales_entry := null; end if;
  if no_sales and p_sales_entry is not null then raise exception 'a day with no sales takes no sales entry'; end if;
  if not no_sales and p_sales_entry is null then raise exception 'the sales entry doesn''t match the report'; end if;
  l := p_sales_entry->'lines';
  if no_sales then null;
  elsif public.entry_side(l, '1010', 'debit') <> r.card_kobo or public.entry_side(l, '1000', 'debit') <> r.cash_kobo
     or public.entry_side(l, '1015', 'debit') <> coalesce(r.upi_kobo, 0) or public.entry_side(l, '1020', 'debit') <> r.transfer_kobo - coalesce(r.upi_kobo, 0)
     or public.entry_side(l, '1100', 'debit') <> r.guest_credit_kobo or public.entry_side(l, '4900', 'debit') <> r.discounts_kobo
     or public.entry_side(l, '4000', 'credit') <> r.gross_kobo - r.taxes_kobo - r.service_charge_kobo
     or public.entry_side(l, '2310', 'credit') <> coalesce(r.cgst_kobo, 0) or public.entry_side(l, '2320', 'credit') <> coalesce(r.sgst_kobo, 0)
     or public.entry_side(l, '2330', 'credit') <> coalesce(r.vat_kobo, 0) or public.entry_side(l, '2300', 'credit') <> 0
     or public.entry_side(l, '4100', 'credit') <> r.service_charge_kobo or public.entry_side(l, '2400', 'credit') <> r.tips_kobo
     or exists (select 1 from jsonb_array_elements(l) x
                where x->>'account' not in ('1010', '1000', '1015', '1020', '1100', '4900', '4000', '2310', '2320', '2330', '4100', '2400')) then
    raise exception 'the sales entry doesn''t match the report';
  end if;
  if not no_sales then
    sid := public.post_entry(p_outlet, p_date, 'sales', p_sales_entry->>'memo', 'sales:' || p_outlet || ':' || p_date, l, p_sales_entry->>'rule_version', p_by);
  end if;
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
    'Net sales ' || public.money_text(r.gross_kobo - r.taxes_kobo - r.service_charge_kobo - r.discounts_kobo) || coalesce(', ' || r.covers || ' covers', '')
    || case when r.tips_kobo > 0 then ', tips ' || public.money_text(r.tips_kobo) else '' end
    || case when diff = 0 then ', cash exact' else ', cash ' || public.money_text(abs(diff)) || case when diff < 0 then ' short' else ' over' end end
    || '. Closed by ' || public.person_name(p_by) || '.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'closed', 'sales_entry_id', sid, 'difference', diff, 'seal', v_seal);
end $$;

revoke execute on function public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb) to service_role;
