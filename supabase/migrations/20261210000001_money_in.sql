-- Kanjō Phase 3: every rupee coming in is checked.
--
--  1. The day's report says what the delivery and dining platforms owe for it: Swiggy, Zomato and District orders are
--     a payment type of their own (swiggy_kobo, zomato_kobo, district_kobo), posted to a receivable per platform (1110,
--     1120, 1130) until the platform pays. The report may also say how the day's sales split by channel (dine-in,
--     takeaway, own delivery and each platform, with their orders); the close checks the channels add up to the bills.
--     A wrong report is replaced before the close (never deleted: replaces names the one it supersedes); after the cash
--     count a replacement must keep the cash total and say why.
--  2. Card and UPI settlements come in batches, as the acquirer or the payment gateway pays them: one settlement may
--     cover several days, or part of one, less fees and the GST on the fees (input credit, 1300). Each settlement says
--     which days it clears and by how much (settlement_days); a day is settled once its card (or UPI) is cleared in full,
--     and final once both are.
--  3. A platform payout clears the platform's receivable: the order value, less commission (6750), GST on the commission
--     (1300), TDS (1310) and TCS (1320) the platform deducted, the GST it paid on the orders itself (section 9(5): back
--     out of 2310 and 2320, for the accountant to confirm) and any other deductions or refunds (6760). Its orders are
--     kept, so the same order paid twice is refused.
--  4. Money in on the bank statement is matched to the settlement or the payout it is.
-- Closed days stay as they posted.

-- ---------------------------------------------------------------- accounts
insert into public.accounts (code, name, kind, needs_supplier) values
  ('1110', 'Swiggy receivable', 'asset', false),
  ('1120', 'Zomato receivable', 'asset', false),
  ('1130', 'District receivable', 'asset', false),
  ('1310', 'TDS deducted by platforms', 'asset', false),
  ('1320', 'GST TCS credit', 'asset', false),
  ('6750', 'Platform commission', 'expense', false),
  ('6760', 'Platform deductions and refunds', 'expense', false)
on conflict (code) do nothing;

-- The receivable of each platform.
create or replace function public.platform_account(p_platform text) returns text
language sql immutable as $$
  select case p_platform when 'swiggy' then '1110' when 'zomato' then '1120' when 'district' then '1130' end
$$;
create or replace function public.platform_name(p_platform text) returns text
language sql immutable as $$
  select case p_platform when 'swiggy' then 'Swiggy' when 'zomato' then 'Zomato' when 'district' then 'District' end
$$;

-- ---------------------------------------------------------------- the report: platforms, channels, replacements
alter table public.pos_reports
  add column swiggy_kobo bigint not null default 0 check (swiggy_kobo >= 0),
  add column zomato_kobo bigint not null default 0 check (zomato_kobo >= 0),
  add column district_kobo bigint not null default 0 check (district_kobo >= 0),
  add column channels jsonb,
  add column replaces bigint references public.pos_reports(id),
  add column replace_reason text;

-- What the platforms owe for the day: part of its payments.
create or replace function public.report_platforms(r public.pos_reports) returns bigint
language sql immutable as $$ select coalesce(r.swiggy_kobo, 0) + coalesce(r.zomato_kobo, 0) + coalesce(r.district_kobo, 0) $$;

-- A channel split as typed or read: each of dine_in, takeaway, delivery, swiggy, zomato and district at most once, with
-- its sales (bills total, in paise) and, if known, its orders. Null when the report has none.
create or replace function public.clean_channels(p jsonb) returns jsonb
language plpgsql immutable as $$
declare k text; v jsonb; out jsonb := '{}';
begin
  if p is null or jsonb_typeof(p) = 'null' or p = '{}'::jsonb then return null; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'the channels must be a list by channel'; end if;
  for k, v in select * from jsonb_each(p) loop
    if k not in ('dine_in', 'takeaway', 'delivery', 'swiggy', 'zomato', 'district') then raise exception 'unknown channel %', k; end if;
    if (v->>'sales') is null or (v->>'sales')::bigint < 0 then raise exception 'each channel needs its sales'; end if;
    if (v->>'orders') is not null and (v->>'orders')::int < 0 then raise exception 'orders can''t be negative'; end if;
    out := out || jsonb_build_object(k, jsonb_build_object('sales', (v->>'sales')::bigint, 'orders', (v->>'orders')::int));
  end loop;
  return out;
end $$;

-- What is wrong with a report's channels, if anything: they must add up to the bills, each platform's channel must be
-- what the platform owes, and the orders (when every channel gives them) must be the bill count.
create or replace function public.channel_problems(r public.pos_reports) returns text[]
language plpgsql immutable as $$
declare bad text[] := '{}'; s bigint; o bigint; all_orders boolean;
begin
  if r.channels is null then return bad; end if;
  select coalesce(sum((v->>'sales')::bigint), 0), coalesce(sum((v->>'orders')::bigint), 0), bool_and(v->>'orders' is not null)
  into s, o, all_orders from jsonb_each(r.channels) e(k, v);
  if s <> r.gross_kobo - r.discounts_kobo then bad := bad || 'the channels don''t add up to the bills'::text; end if;
  if (r.channels ? 'swiggy' and (r.channels->'swiggy'->>'sales')::bigint <> r.swiggy_kobo) or (not r.channels ? 'swiggy' and r.swiggy_kobo > 0)
     or (r.channels ? 'zomato' and (r.channels->'zomato'->>'sales')::bigint <> r.zomato_kobo) or (not r.channels ? 'zomato' and r.zomato_kobo > 0)
     or (r.channels ? 'district' and (r.channels->'district'->>'sales')::bigint <> r.district_kobo) or (not r.channels ? 'district' and r.district_kobo > 0) then
    bad := bad || 'a platform''s channel sales aren''t what it owes'::text;
  end if;
  if all_orders and r.bills is not null and o <> r.bills then bad := bad || 'the channels'' orders don''t add up to the bill count'::text; end if;
  return bad;
end $$;

-- public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb), from
-- 20261208000001_tax_upi_accounts.sql: p_fields also carries swiggy, zomato and district (what each platform owes for
-- the day), channels, and replace_reason. A report saved over another names it (replaces); once the cash is counted a
-- replacement must keep the cash total the count was made against, and say why.
create or replace function public.save_pos_report(p_outlet uuid, p_by uuid, p_date date, p_source text, p_raw text, p_sha256 text,
  p_parser text, p_fields jsonb, p_voids jsonb, p_file jsonb default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; old public.pos_reports%rowtype; r bigint;
        v_taxes bigint := coalesce((p_fields->>'taxes')::bigint, 0); v_transfer bigint := coalesce((p_fields->>'transfer')::bigint, 0);
        v_cgst bigint := (p_fields->>'cgst')::bigint; v_sgst bigint := (p_fields->>'sgst')::bigint; v_vat bigint := (p_fields->>'vat')::bigint;
        v_upi bigint := (p_fields->>'upi')::bigint; v_service bigint := coalesce((p_fields->>'service')::bigint, 0);
        v_cash bigint := coalesce((p_fields->>'cash')::bigint, 0);
        v_swiggy bigint := coalesce((p_fields->>'swiggy')::bigint, 0); v_zomato bigint := coalesce((p_fields->>'zomato')::bigint, 0);
        v_district bigint := coalesce((p_fields->>'district')::bigint, 0); v_channels jsonb := public.clean_channels(p_fields->'channels');
        v_reason text := nullif(btrim(regexp_replace(coalesce(p_fields->>'replace_reason', ''), '\s+', ' ', 'g')), '');
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if public.is_floor_outlet(p_outlet) then raise exception 'this outlet''s sales come from its table bills: use Build report instead'; end if;
  if c.report_id is not null then select * into old from public.pos_reports where id = c.report_id; end if;
  if c.counted_kobo is not null then
    if v_cash <> old.cash_kobo then
      raise exception 'the cash is already counted against % of cash sales: a corrected report must keep that cash total', public.money_text(old.cash_kobo);
    end if;
    if char_length(coalesce(v_reason, '')) < 5 then raise exception 'say why the report is being replaced'; end if;
  end if;
  if p_source not in ('paste', 'typed', 'email', 'upload') then raise exception 'unknown source %', p_source; end if;
  if p_sha256 is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and sha256 = p_sha256) then
    raise exception 'this report was already entered';
  end if;
  if p_file is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and file_sha256 = p_file->>'sha256') then
    raise exception 'this file was already used for a report';
  end if;
  if v_taxes = 0 then v_cgst := coalesce(v_cgst, 0); v_sgst := coalesce(v_sgst, 0); v_vat := coalesce(v_vat, 0); end if;
  if v_cgst is null or v_sgst is null or v_vat is null then raise exception 'type the CGST, SGST and VAT apart'; end if;
  if v_cgst < 0 or v_sgst < 0 or v_vat < 0 or v_cgst + v_sgst + v_vat <> v_taxes then
    raise exception 'CGST, SGST and VAT must add up to the taxes';
  end if;
  if v_transfer = 0 then v_upi := coalesce(v_upi, 0); end if;
  if v_upi is null then raise exception 'type how much of the transfers was UPI'; end if;
  if v_upi < 0 or v_upi > v_transfer then raise exception 'the UPI can''t be more than the transfers'; end if;
  if v_service < 0 then raise exception 'the service charge can''t be negative'; end if;
  if v_swiggy < 0 or v_zomato < 0 or v_district < 0 then raise exception 'what a platform owes can''t be negative'; end if;
  insert into public.pos_reports (outlet_id, business_date, source, raw_text, sha256, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, file_path, file_mime, file_bytes, file_sha256,
    gross_read, round_off_kobo, service_charge_kobo, cgst_kobo, sgst_kobo, vat_kobo, upi_kobo,
    swiggy_kobo, zomato_kobo, district_kobo, channels, replaces, replace_reason)
  values (p_outlet, p_date, p_source, p_raw, p_sha256, p_parser, (p_fields->>'gross')::bigint, coalesce((p_fields->>'discounts')::bigint, 0),
    v_taxes, (p_fields->>'covers')::int, (p_fields->>'bills')::int, coalesce((p_fields->>'card')::bigint, 0),
    v_cash, v_transfer, coalesce((p_fields->>'guest_credit')::bigint, 0), p_by,
    p_file->>'path', p_file->>'mime', (p_file->>'bytes')::int, p_file->>'sha256',
    p_fields->>'gross_read', coalesce((p_fields->>'round_off')::bigint, 0), v_service, v_cgst, v_sgst, v_vat, v_upi,
    v_swiggy, v_zomato, v_district, v_channels, c.report_id, case when c.report_id is not null then v_reason end)
  returning id into r;
  insert into public.day_voids (report_id, line_no, item, amount_kobo)
  select r, t.ord, coalesce(nullif(btrim(t.x->>'item'), ''), 'Void'), (t.x->>'amount_kobo')::bigint
  from jsonb_array_elements(coalesce(p_voids, '[]')) with ordinality as t(x, ord);
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  if c.counted_kobo is not null then
    perform public.notify(p_outlet, '{owner,accountant}', null, 'day', 'Sales report replaced: ' || public.day_label(p_date),
      public.person_name(p_by) || ' replaced the report after the cash count: ' || v_reason, '/close?date=' || p_date, p_by);
  end if;
  return r;
end $$;

-- public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb), from 20261208000003_close_phase1.sql: what the
-- platforms owe counts in the payments and posts to each platform's receivable; the channels, when given, must add up.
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
    if r.card_kobo + r.cash_kobo + r.transfer_kobo + r.guest_credit_kobo + public.report_platforms(r) <> r.gross_kobo - r.discounts_kobo + r.tips_kobo then
      failing := failing || ('the payments don''t add up to the bills' || case when r.tips_kobo > 0 then ' and tips' else '' end);
    end if;
    failing := failing || public.channel_problems(r);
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
              and coalesce(r.tips_kobo, 0) = 0 and r.card_kobo = 0 and r.cash_kobo = 0 and r.transfer_kobo = 0 and r.guest_credit_kobo = 0
              and public.report_platforms(r) = 0;
  if p_sales_entry is not null and jsonb_typeof(p_sales_entry) = 'null' then p_sales_entry := null; end if;
  if no_sales and p_sales_entry is not null then raise exception 'a day with no sales takes no sales entry'; end if;
  if not no_sales and p_sales_entry is null then raise exception 'the sales entry doesn''t match the report'; end if;
  l := p_sales_entry->'lines';
  if no_sales then null;
  elsif public.entry_side(l, '1010', 'debit') <> r.card_kobo or public.entry_side(l, '1000', 'debit') <> r.cash_kobo
     or public.entry_side(l, '1015', 'debit') <> coalesce(r.upi_kobo, 0) or public.entry_side(l, '1020', 'debit') <> r.transfer_kobo - coalesce(r.upi_kobo, 0)
     or public.entry_side(l, '1100', 'debit') <> r.guest_credit_kobo or public.entry_side(l, '4900', 'debit') <> r.discounts_kobo
     or public.entry_side(l, '1110', 'debit') <> r.swiggy_kobo or public.entry_side(l, '1120', 'debit') <> r.zomato_kobo
     or public.entry_side(l, '1130', 'debit') <> r.district_kobo
     or public.entry_side(l, '4000', 'credit') <> r.gross_kobo - r.taxes_kobo - r.service_charge_kobo
     or public.entry_side(l, '2310', 'credit') <> coalesce(r.cgst_kobo, 0) or public.entry_side(l, '2320', 'credit') <> coalesce(r.sgst_kobo, 0)
     or public.entry_side(l, '2330', 'credit') <> coalesce(r.vat_kobo, 0) or public.entry_side(l, '2300', 'credit') <> 0
     or public.entry_side(l, '4100', 'credit') <> r.service_charge_kobo or public.entry_side(l, '2400', 'credit') <> r.tips_kobo
     or exists (select 1 from jsonb_array_elements(l) x
                where x->>'account' not in ('1010', '1000', '1015', '1020', '1100', '1110', '1120', '1130', '4900', '4000', '2310', '2320', '2330', '4100', '2400')) then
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
    || case when public.report_platforms(r) > 0 then ', ' || public.money_text(public.report_platforms(r)) || ' owed by the platforms' else '' end
    || case when r.tips_kobo > 0 then ', tips ' || public.money_text(r.tips_kobo) else '' end
    || case when diff = 0 then ', cash exact' else ', cash ' || public.money_text(abs(diff)) || case when diff < 0 then ' short' else ' over' end end
    || '. Closed by ' || public.person_name(p_by) || '.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'closed', 'sales_entry_id', sid, 'difference', diff, 'seal', v_seal);
end $$;

-- ---------------------------------------------------------------- card and UPI settlements in batches
create table public.settlements (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  channel text not null check (channel in ('card', 'upi')),
  paid_on date not null,
  reference text not null check (char_length(btrim(reference)) >= 2),
  gross_kobo bigint not null check (gross_kobo > 0),         -- the sales it clears
  fee_kobo bigint not null default 0 check (fee_kobo >= 0),
  fee_gst_kobo bigint not null default 0 check (fee_gst_kobo >= 0),
  net_kobo bigint not null check (net_kobo >= 0),             -- what reached the bank
  source text not null check (source in ('typed', 'file')),
  entry_id bigint unique references public.journal_entries(id),
  statement_line_id bigint unique references public.bank_statement_lines(id),
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  check (net_kobo + fee_kobo + fee_gst_kobo = gross_kobo),
  unique (outlet_id, channel, reference)
);
create table public.settlement_days (
  settlement_id bigint not null references public.settlements(id),
  business_date date not null,
  amount_kobo bigint not null check (amount_kobo > 0),
  primary key (settlement_id, business_date)
);
create index settlement_days_date on public.settlement_days (business_date);

-- Settlements and payouts are written by their functions only; afterwards only the bank line they match is set, once.
create or replace function public.guard_money_in() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception '% change only through their database functions', tg_table_name; end if;
  if tg_op = 'DELETE' then raise exception '% are never deleted', tg_table_name; end if;
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - 'statement_line_id' - 'entry_id') <> (to_jsonb(old) - 'statement_line_id' - 'entry_id')
       or (old.statement_line_id is not null and new.statement_line_id is distinct from old.statement_line_id)
       or (old.entry_id is not null and new.entry_id is distinct from old.entry_id) then
      raise exception '% rows are kept as written: refused', tg_table_name;
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger settlements_guard before insert or update or delete on public.settlements for each row execute function public.guard_money_in();
create trigger settlement_days_kept before update or delete on public.settlement_days for each row execute function public.forbid_edit();
create trigger settlements_no_truncate before truncate on public.settlements for each statement execute function public.forbid_edit();
create trigger settlement_days_no_truncate before truncate on public.settlement_days for each statement execute function public.forbid_edit();

-- What of a closed day's card (or UPI) sales is still to arrive: its sales on the report, less what settlements have
-- cleared of it. A day settled whole the old way (submit_settlement) has nothing left. Null: the day isn't closed.
create or replace function public.clearing_open(p_outlet uuid, p_channel text, p_date date) returns bigint
language sql stable security definer set search_path = public as $$
  select case when (p_channel = 'card' and c.settled_at is not null) or (p_channel = 'upi' and c.upi_settled_at is not null) then 0
              else (case p_channel when 'card' then r.card_kobo else coalesce(r.upi_kobo, 0) end)
                   - coalesce((select sum(d.amount_kobo) from public.settlement_days d join public.settlements s on s.id = d.settlement_id
                               where s.outlet_id = p_outlet and s.channel = p_channel and d.business_date = p_date), 0) end::bigint
  from public.day_closes c join public.pos_reports r on r.id = c.report_id
  where c.outlet_id = p_outlet and c.business_date = p_date and c.closed_at is not null
$$;

-- A card or UPI settlement as the acquirer or gateway paid it: the days it clears (each at most what is still to arrive
-- for it), the fees and the GST on them, and what reached the bank. Bank, fees and the GST credit up; the clearing
-- account down. Each day cleared in full is settled, and final once card and UPI both are.
create or replace function public.record_settlement(p_outlet uuid, p_by uuid, p_channel text, p_paid_on date, p_reference text,
  p_gross bigint, p_fee bigint, p_fee_gst bigint, p_days jsonb, p_source text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare s public.settlements%rowtype; d jsonb; left_ bigint; total bigint := 0; l jsonb := p_entry->'lines'; eid bigint;
        target date := p_paid_on; linked date; clearing text := case p_channel when 'card' then '1010' else '1015' end;
        v_date date; v_amount bigint; finals text[] := '{}'; net bigint := p_gross - coalesce(p_fee, 0) - coalesce(p_fee_gst, 0);
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner enters settlements'; end if;
  if p_channel not in ('card', 'upi') then raise exception 'say whether it is a card or a UPI settlement'; end if;
  if p_paid_on is null or p_paid_on > public.business_date_for(public.kanjo_now()) then raise exception 'pick the day the money arrived, today or earlier'; end if;
  if char_length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the settlement reference'; end if;
  if p_gross is null or p_gross <= 0 then raise exception 'the settlement must clear more than zero'; end if;
  if coalesce(p_fee, 0) < 0 or coalesce(p_fee_gst, 0) < 0 or net < 0 then raise exception 'the fees can''t be more than the settlement'; end if;
  if p_source not in ('typed', 'file') then raise exception 'unknown source %', p_source; end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) = 0 then raise exception 'say which days the settlement clears'; end if;
  perform pg_advisory_xact_lock(hashtext('settle:' || p_outlet || ':' || p_channel));
  if exists (select 1 from public.settlements where outlet_id = p_outlet and channel = p_channel and reference = btrim(p_reference)) then
    raise exception 'settlement % was already recorded', btrim(p_reference);
  end if;
  for d in select value from jsonb_array_elements(p_days) loop
    v_date := (d->>'date')::date; v_amount := (d->>'amount_kobo')::bigint;
    if v_date is null or v_amount is null or v_amount <= 0 then raise exception 'each day needs its date and an amount more than zero'; end if;
    left_ := public.clearing_open(p_outlet, p_channel, v_date);
    if left_ is null then raise exception '% isn''t closed yet', public.day_label(v_date); end if;
    if v_amount > left_ then
      raise exception '% has only % of % sales still to arrive', public.day_label(v_date), public.money_text(left_), case p_channel when 'card' then 'card' else 'UPI' end;
    end if;
    total := total + v_amount;
  end loop;
  if total <> p_gross then raise exception 'the days add up to %, not the settlement''s %', public.money_text(total), public.money_text(p_gross); end if;
  if p_entry is null or jsonb_typeof(l) <> 'array'
     or public.entry_side(l, '1020', 'debit') <> net or public.entry_side(l, '6700', 'debit') <> coalesce(p_fee, 0)
     or public.entry_side(l, '1300', 'debit') <> coalesce(p_fee_gst, 0) or public.entry_side(l, clearing, 'credit') <> p_gross
     or exists (select 1 from jsonb_array_elements(l) x where x->>'account' not in ('1020', '6700', '1300', clearing)) then
    raise exception 'the entry doesn''t match the settlement';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.settlements (outlet_id, channel, paid_on, reference, gross_kobo, fee_kobo, fee_gst_kobo, net_kobo, source, created_by)
  values (p_outlet, p_channel, p_paid_on, btrim(p_reference), p_gross, coalesce(p_fee, 0), coalesce(p_fee_gst, 0), net, p_source, p_by)
  returning * into s;
  insert into public.settlement_days (settlement_id, business_date, amount_kobo)
  select s.id, (x->>'date')::date, sum((x->>'amount_kobo')::bigint) from jsonb_array_elements(p_days) x group by (x->>'date')::date;
  if not public.day_accepts_entries(p_outlet, p_paid_on) then linked := p_paid_on; target := public.business_date_for(public.kanjo_now()); end if;
  eid := public.post_entry(p_outlet, target, 'settlement', p_entry->>'memo', 'settlement:' || s.id, l, p_entry->>'rule_version', p_by, null, linked);
  update public.settlements set entry_id = eid where id = s.id;
  -- Each day now cleared in full is settled; final once card and UPI both are.
  for v_date in select business_date from public.settlement_days where settlement_id = s.id loop
    if public.clearing_open(p_outlet, p_channel, v_date) = 0 then
      if p_channel = 'card' then update public.day_closes set settled_at = public.kanjo_now() where outlet_id = p_outlet and business_date = v_date and settled_at is null;
      else update public.day_closes set upi_settled_at = public.kanjo_now() where outlet_id = p_outlet and business_date = v_date and upi_settled_at is null; end if;
      if public.day_fully_settled(p_outlet, v_date) then
        update public.business_days set state = 'final' where outlet_id = p_outlet and business_date = v_date;
        finals := finals || public.day_label(v_date);
      end if;
    end if;
  end loop;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(p_outlet, '{owner,gm}', null, 'day', case p_channel when 'card' then 'Card settlement in' else 'UPI settlement in' end,
    public.money_text(net) || ' reached the bank (' || btrim(p_reference) || ')'
    || case when coalesce(p_fee, 0) + coalesce(p_fee_gst, 0) > 0 then ', fees ' || public.money_text(coalesce(p_fee, 0) + coalesce(p_fee_gst, 0)) else '' end
    || case when cardinality(finals) > 0 then '. Final: ' || array_to_string(finals, ', ') else '' end || '.', '/reconcile', p_by);
  return jsonb_build_object('settlement_id', s.id, 'entry_id', eid, 'final', to_jsonb(finals));
end $$;

-- public.submit_settlement and public.submit_upi_settlement (one whole day, typed), from
-- 20261208000001_tax_upi_accounts.sql: refused once a settlement batch has cleared part of the day (record the rest as a
-- settlement). Otherwise as before.
create or replace function public.part_settled(p_outlet uuid, p_channel text, p_date date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.settlement_days d join public.settlements s on s.id = d.settlement_id
                 where s.outlet_id = p_outlet and s.channel = p_channel and d.business_date = p_date)
$$;
do $$
declare src text;
begin
  select pg_get_functiondef('public.submit_settlement(uuid, date, uuid, bigint, bigint, text, jsonb)'::regprocedure) into src;
  src := replace(src, 'if c.settled_at is not null then raise exception ''this day is already settled''; end if;',
    'if c.settled_at is not null then raise exception ''this day is already settled''; end if;
  if public.part_settled(p_outlet, ''card'', p_date) then raise exception ''a settlement already cleared part of this day: record the rest as a settlement''; end if;');
  if src not like '%part_settled%' then raise exception 'submit_settlement changed shape'; end if;
  execute src;
  select pg_get_functiondef('public.submit_upi_settlement(uuid, date, uuid, bigint, bigint, text, jsonb)'::regprocedure) into src;
  src := replace(src, 'if c.upi_settled_at is not null then raise exception ''this day''''s UPI is already settled''; end if;',
    'if c.upi_settled_at is not null then raise exception ''this day''''s UPI is already settled''; end if;
  if public.part_settled(p_outlet, ''upi'', p_date) then raise exception ''a settlement already cleared part of this day''''s UPI: record the rest as a settlement''; end if;');
  if src not like '%part_settled%' then raise exception 'submit_upi_settlement changed shape'; end if;
  execute src;
end $$;

-- ---------------------------------------------------------------- platform payouts
-- The commission each platform charges an outlet, from a day: the payout check compares what it took with this.
create table public.platform_terms (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  platform text not null check (platform in ('swiggy', 'zomato', 'district')),
  commission_bp int not null check (commission_bp between 0 and 10000),    -- basis points of the order value: 2250 is 22.5%
  effective_from date not null,
  note text,
  set_by uuid not null references public.people(id),
  set_at timestamptz not null default now(),
  unique (outlet_id, platform, effective_from)
);
create trigger platform_terms_kept before update or delete on public.platform_terms for each row execute function public.forbid_edit();

create table public.platform_payouts (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  platform text not null check (platform in ('swiggy', 'zomato', 'district')),
  paid_on date not null,
  utr text not null check (char_length(btrim(utr)) >= 2),     -- the bank's reference for the transfer
  period_from date,
  period_to date,
  orders_kobo bigint not null check (orders_kobo >= 0),       -- the order value it clears from the receivable
  commission_kobo bigint not null default 0 check (commission_kobo >= 0),
  commission_gst_kobo bigint not null default 0 check (commission_gst_kobo >= 0),
  tds_kobo bigint not null default 0 check (tds_kobo >= 0),
  tcs_kobo bigint not null default 0 check (tcs_kobo >= 0),
  gst_paid_kobo bigint not null default 0 check (gst_paid_kobo >= 0),   -- GST the platform paid on the orders (section 9(5))
  adjustments_kobo bigint not null default 0,                 -- other deductions (+) or additions (−): refunds, penalties, promotions
  net_kobo bigint not null check (net_kobo >= 0),
  source text not null check (source in ('typed', 'file')),
  entry_id bigint unique references public.journal_entries(id),
  statement_line_id bigint unique references public.bank_statement_lines(id),
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  check (orders_kobo - commission_kobo - commission_gst_kobo - tds_kobo - tcs_kobo - gst_paid_kobo - adjustments_kobo = net_kobo),
  check (period_from is null or period_to is null or period_from <= period_to),
  unique (outlet_id, platform, utr)
);
create table public.platform_payout_orders (
  id bigint generated always as identity primary key,
  payout_id bigint not null references public.platform_payouts(id),
  outlet_id uuid not null references public.outlets(id),
  platform text not null,
  order_ref text not null,
  order_date date,
  order_kobo bigint not null check (order_kobo >= 0),
  commission_kobo bigint,
  net_kobo bigint,
  unique (outlet_id, platform, order_ref)        -- the same order is never paid twice
);
create index payout_orders_date on public.platform_payout_orders (outlet_id, platform, order_date);
create trigger platform_payouts_guard before insert or update or delete on public.platform_payouts for each row execute function public.guard_money_in();
create trigger platform_payout_orders_kept before update or delete on public.platform_payout_orders for each row execute function public.forbid_edit();
create trigger platform_payouts_no_truncate before truncate on public.platform_payouts for each statement execute function public.forbid_edit();
create trigger platform_payout_orders_no_truncate before truncate on public.platform_payout_orders for each statement execute function public.forbid_edit();

-- The owner or the accountant sets what a platform charges, from a day.
create or replace function public.set_platform_terms(p_outlet uuid, p_by uuid, p_platform text, p_commission_bp int, p_from date, p_note text default null)
returns bigint
language plpgsql security definer set search_path = public as $$
declare t bigint;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner', 'accountant']::public.app_role[]) then raise exception 'only the owner or the accountant sets platform terms'; end if;
  if p_platform not in ('swiggy', 'zomato', 'district') then raise exception 'pick Swiggy, Zomato or District'; end if;
  if p_commission_bp is null or p_commission_bp not between 0 and 10000 then raise exception 'the commission is a percentage between 0 and 100'; end if;
  if p_from is null then raise exception 'pick the day the terms start'; end if;
  insert into public.platform_terms (outlet_id, platform, commission_bp, effective_from, note, set_by)
  values (p_outlet, p_platform, p_commission_bp, p_from, nullif(btrim(coalesce(p_note, '')), ''), p_by)
  on conflict (outlet_id, platform, effective_from) do nothing
  returning id into t;
  if t is null then raise exception 'terms from that day are already set: pick another day'; end if;
  return t;
end $$;

-- A platform's payout: its order value cleared from the platform's receivable, the deductions each to its account, and
-- what reached the bank. Its orders (when the statement lists them) must add up to the order value, and none may have
-- been paid before.
create or replace function public.record_platform_payout(p_outlet uuid, p_by uuid, p_platform text, p_payout jsonb, p_orders jsonb,
  p_source text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p public.platform_payouts%rowtype; l jsonb := p_entry->'lines'; eid bigint; target date; linked date; dup text; n_orders bigint;
        v_orders bigint := (p_payout->>'orders_kobo')::bigint; v_comm bigint := coalesce((p_payout->>'commission_kobo')::bigint, 0);
        v_comm_gst bigint := coalesce((p_payout->>'commission_gst_kobo')::bigint, 0); v_tds bigint := coalesce((p_payout->>'tds_kobo')::bigint, 0);
        v_tcs bigint := coalesce((p_payout->>'tcs_kobo')::bigint, 0); v_gst bigint := coalesce((p_payout->>'gst_paid_kobo')::bigint, 0);
        v_adj bigint := coalesce((p_payout->>'adjustments_kobo')::bigint, 0); v_net bigint := (p_payout->>'net_kobo')::bigint;
        v_paid date := (p_payout->>'paid_on')::date; v_utr text := btrim(coalesce(p_payout->>'utr', ''));
        acct text := public.platform_account(p_platform);
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner records payouts'; end if;
  if acct is null then raise exception 'pick Swiggy, Zomato or District'; end if;
  if v_paid is null or v_paid > public.business_date_for(public.kanjo_now()) then raise exception 'pick the day the payout arrived, today or earlier'; end if;
  if char_length(v_utr) < 2 then raise exception 'give the payout''s UTR or reference'; end if;
  if v_orders is null or v_orders < 0 or v_net is null or v_net < 0 then raise exception 'give the order value and what reached the bank'; end if;
  if v_comm < 0 or v_comm_gst < 0 or v_tds < 0 or v_tcs < 0 or v_gst < 0 then raise exception 'a deduction can''t be negative; additions go in the adjustments'; end if;
  if v_orders - v_comm - v_comm_gst - v_tds - v_tcs - v_gst - v_adj <> v_net then
    raise exception 'the order value % less the deductions isn''t the % paid', public.money_text(v_orders), public.money_text(v_net);
  end if;
  if p_source not in ('typed', 'file') then raise exception 'unknown source %', p_source; end if;
  perform pg_advisory_xact_lock(hashtext('payout:' || p_outlet || ':' || p_platform));
  if exists (select 1 from public.platform_payouts where outlet_id = p_outlet and platform = p_platform and utr = v_utr) then
    raise exception 'this payout (%) was already recorded', v_utr;
  end if;
  if jsonb_typeof(coalesce(p_orders, '[]')) <> 'array' then raise exception 'the orders must be a list'; end if;
  if jsonb_array_length(coalesce(p_orders, '[]')) > 0 then
    select sum((x->>'order_kobo')::bigint) into n_orders from jsonb_array_elements(p_orders) x;
    if n_orders <> v_orders then raise exception 'the orders add up to %, not the payout''s % of order value', public.money_text(n_orders), public.money_text(v_orders); end if;
    select string_agg(distinct o.order_ref, ', ') into dup from public.platform_payout_orders o
    where o.outlet_id = p_outlet and o.platform = p_platform and o.order_ref in (select btrim(x->>'order_ref') from jsonb_array_elements(p_orders) x);
    if dup is not null then raise exception 'these orders were already paid in an earlier payout: %', dup; end if;
    if (select count(*) <> count(distinct btrim(x->>'order_ref')) from jsonb_array_elements(p_orders) x) then raise exception 'an order is listed twice in this payout'; end if;
  end if;
  if p_entry is null or jsonb_typeof(l) <> 'array'
     or public.entry_side(l, '1020', 'debit') <> v_net or public.entry_side(l, '6750', 'debit') <> v_comm
     or public.entry_side(l, '1300', 'debit') <> v_comm_gst or public.entry_side(l, '1310', 'debit') <> v_tds
     or public.entry_side(l, '1320', 'debit') <> v_tcs
     or public.entry_side(l, '2310', 'debit') <> (v_gst + 1) / 2 or public.entry_side(l, '2320', 'debit') <> v_gst / 2
     or public.entry_side(l, '6760', 'debit') <> greatest(v_adj, 0) or public.entry_side(l, '6760', 'credit') <> greatest(-v_adj, 0)
     or public.entry_side(l, acct, 'credit') <> v_orders
     or exists (select 1 from jsonb_array_elements(l) x where x->>'account' not in ('1020', '6750', '1300', '1310', '1320', '2310', '2320', '6760', acct)) then
    raise exception 'the entry doesn''t match the payout';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.platform_payouts (outlet_id, platform, paid_on, utr, period_from, period_to, orders_kobo, commission_kobo, commission_gst_kobo,
    tds_kobo, tcs_kobo, gst_paid_kobo, adjustments_kobo, net_kobo, source, created_by)
  values (p_outlet, p_platform, v_paid, v_utr, (p_payout->>'period_from')::date, (p_payout->>'period_to')::date, v_orders, v_comm, v_comm_gst,
    v_tds, v_tcs, v_gst, v_adj, v_net, p_source, p_by)
  returning * into p;
  insert into public.platform_payout_orders (payout_id, outlet_id, platform, order_ref, order_date, order_kobo, commission_kobo, net_kobo)
  select p.id, p_outlet, p_platform, btrim(x->>'order_ref'), (x->>'order_date')::date, (x->>'order_kobo')::bigint,
         (x->>'commission_kobo')::bigint, (x->>'net_kobo')::bigint
  from jsonb_array_elements(coalesce(p_orders, '[]')) x;
  target := v_paid;
  if not public.day_accepts_entries(p_outlet, v_paid) then linked := v_paid; target := public.business_date_for(public.kanjo_now()); end if;
  eid := public.post_entry(p_outlet, target, 'settlement', p_entry->>'memo', 'payout:' || p.id, l, p_entry->>'rule_version', p_by, null, linked);
  update public.platform_payouts set entry_id = eid where id = p.id;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(p_outlet, '{owner,accountant}', null, 'payout', public.platform_name(p_platform) || ' payout in',
    public.money_text(v_net) || ' for ' || public.money_text(v_orders) || ' of orders (' || v_utr || '), less ' || public.money_text(v_orders - v_net)
    || ' in commission, taxes and deductions.', '/reconcile', p_by);
  return jsonb_build_object('payout_id', p.id, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- the bank statement: money in
-- Whether a bank statement line already stands for something: a supplier payment, a note, a settlement or a payout.
create or replace function public.statement_line_used(p_line bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payment_clearances where statement_line_id = p_line)
      or exists (select 1 from public.statement_line_notes where statement_line_id = p_line)
      or exists (select 1 from public.settlements where statement_line_id = p_line)
      or exists (select 1 from public.platform_payouts where statement_line_id = p_line)
$$;

-- A money-in line on the statement is the settlement or the payout it is, to the paisa.
create or replace function public.match_money_in(p_line bigint, p_kind text, p_id bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l public.bank_statement_lines%rowtype; net bigint; o uuid;
begin
  select * into l from public.bank_statement_lines where id = p_line;
  if not found then raise exception 'pick the line again'; end if;
  perform public.assert_books_keeper(l.outlet_id, p_by);
  if l.amount_kobo <= 0 then raise exception 'only money coming in is matched to a settlement or a payout'; end if;
  if public.statement_line_used(l.id) then raise exception 'this line is already matched or explained'; end if;
  if p_kind = 'settlement' then
    select net_kobo, outlet_id into net, o from public.settlements where id = p_id and statement_line_id is null;
  elsif p_kind = 'payout' then
    select net_kobo, outlet_id into net, o from public.platform_payouts where id = p_id and statement_line_id is null;
  else raise exception 'unknown kind %', p_kind; end if;
  if net is null or o <> l.outlet_id then raise exception 'that isn''t one of this outlet''s unmatched % ', case p_kind when 'settlement' then 'settlements' else 'payouts' end; end if;
  if net <> l.amount_kobo then raise exception 'the line is % but the % is %', public.money_text(l.amount_kobo), p_kind, public.money_text(net); end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_kind = 'settlement' then update public.settlements set statement_line_id = l.id where id = p_id;
  else update public.platform_payouts set statement_line_id = l.id where id = p_id; end if;
  perform set_config('kanjo.writer', '', true);
end $$;

-- public.match_statement_line and public.note_statement_line, from 20261206000002_business_scoped_functions.sql: a line
-- matched to a settlement or a payout is taken too.
do $$
declare src text; f text;
begin
  foreach f in array array['public.match_statement_line(bigint, bigint, uuid)', 'public.note_statement_line(bigint, uuid, text)'] loop
    select pg_get_functiondef(f::regprocedure) into src;
    src := replace(src, 'if exists (select 1 from public.payment_clearances where statement_line_id = l.id) or exists (select 1 from public.statement_line_notes where statement_line_id = l.id) then',
                        'if public.statement_line_used(l.id) then');
    if src not like '%statement_line_used%' then raise exception '% changed shape', f; end if;
    execute src;
  end loop;
end $$;

-- ---------------------------------------------------------------- what is still to arrive
-- Each closed day's card and UPI sales still to arrive (after any settlement batches), oldest first: the reconcile
-- screen's settlements and their ageing.
create or replace function public.money_to_arrive(p_outlet uuid)
returns table (business_date date, closed_at timestamptz, card_sales bigint, card_open bigint, upi_sales bigint, upi_open bigint, card_part boolean, upi_part boolean)
language sql stable security definer set search_path = public as $$
  select c.business_date, c.closed_at, r.card_kobo, public.clearing_open(p_outlet, 'card', c.business_date),
         coalesce(r.upi_kobo, 0), public.clearing_open(p_outlet, 'upi', c.business_date),
         public.part_settled(p_outlet, 'card', c.business_date), public.part_settled(p_outlet, 'upi', c.business_date)
  from public.day_closes c join public.pos_reports r on r.id = c.report_id
  where c.outlet_id = p_outlet and c.closed_at is not null and (c.settled_at is null or c.upi_settled_at is null)
    and (public.clearing_open(p_outlet, 'card', c.business_date) > 0 or public.clearing_open(p_outlet, 'upi', c.business_date) > 0)
  order by c.business_date
$$;

-- Each closed day's platform sales and what payouts have paid for that day's orders: what is still owed, by day.
create or replace function public.platform_days(p_outlet uuid, p_platform text)
returns table (business_date date, sold bigint, paid bigint)
language sql stable security definer set search_path = public as $$
  with sold as (
    select c.business_date, case p_platform when 'swiggy' then r.swiggy_kobo when 'zomato' then r.zomato_kobo else r.district_kobo end as amount
    from public.day_closes c join public.pos_reports r on r.id = c.report_id
    where c.outlet_id = p_outlet and c.closed_at is not null
  ), paid as (
    select o.order_date as business_date, sum(o.order_kobo) as amount from public.platform_payout_orders o
    where o.outlet_id = p_outlet and o.platform = p_platform and o.order_date is not null group by o.order_date
  )
  select coalesce(s.business_date, p.business_date), coalesce(s.amount, 0)::bigint, coalesce(p.amount, 0)::bigint
  from sold s full join paid p on p.business_date = s.business_date
  where coalesce(s.amount, 0) > 0 or coalesce(p.amount, 0) > 0
  order by 1
$$;

-- ---------------------------------------------------------------- who reads what
alter table public.settlements enable row level security;
alter table public.settlement_days enable row level security;
alter table public.platform_terms enable row level security;
alter table public.platform_payouts enable row level security;
alter table public.platform_payout_orders enable row level security;
create policy settlements_books on public.settlements for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy settlement_days_follow on public.settlement_days for select to authenticated using (exists (select 1 from public.settlements s where s.id = settlement_id));
create policy platform_terms_books on public.platform_terms for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy payouts_books on public.platform_payouts for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy payout_orders_books on public.platform_payout_orders for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
revoke all on public.settlements, public.settlement_days, public.platform_terms, public.platform_payouts, public.platform_payout_orders from anon, authenticated;
grant select on public.settlements, public.settlement_days, public.platform_terms, public.platform_payouts, public.platform_payout_orders to authenticated;
grant all on public.settlements, public.settlement_days, public.platform_terms, public.platform_payouts, public.platform_payout_orders to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.report_platforms(public.pos_reports)', 'public.clean_channels(jsonb)', 'public.channel_problems(public.pos_reports)',
    'public.clearing_open(uuid, text, date)', 'public.part_settled(uuid, text, date)',
    'public.record_settlement(uuid, uuid, text, date, text, bigint, bigint, bigint, jsonb, text, jsonb)',
    'public.set_platform_terms(uuid, uuid, text, integer, date, text)',
    'public.record_platform_payout(uuid, uuid, text, jsonb, jsonb, text, jsonb)',
    'public.statement_line_used(bigint)', 'public.match_money_in(bigint, text, bigint, uuid)',
    'public.platform_account(text)', 'public.platform_name(text)', 'public.money_to_arrive(uuid)', 'public.platform_days(uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
