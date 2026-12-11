-- Kanjō M2, part 3: the money side of the floor.
--
-- An outlet that runs tables (outlets.sales_source = 'tables') closes its day from its paid bills, not from a POS
-- report. This part:
--   - adds account 2400, the tips owed to staff (4100, service charge income, is already in the chart);
--   - lets a day's sales report carry the service charge and the tips on their own, and come from the tables;
--   - sums a day's paid bills (tables_day_summary) and saves them as the day's report (build_tables_report), as often
--     as the GM likes until the cash count;
--   - makes the cash count the night's cut-off: the count (and the close) are refused while a table of that day is
--     still open or a paid bill isn't in the latest report, and after the count cash moves to the next day
--     (cash_counted) and so do new tables (tables_day);
--   - posts the service charge to 4100 and the tips to 2400 at the close: the guests paid gross less discounts plus
--     tips, so payments = gross − discounts + tips, 4000 = gross − GST − service, 2300 = GST;
--   - pays the tips out of the till (pay_out_tips: 2400 down, cash down).
-- An outlet that takes its sales from a POS report closes exactly as before: its reports carry no service or tips
-- (both 0), and their taxes keep their old meaning (GST and any service charge, into 2300).

-- ---------------------------------------------------------------- tips owed to staff
insert into public.accounts (code, name, kind, needs_supplier) values ('2400', 'Tips owed to staff', 'liability', false)
on conflict (code) do nothing;

-- ---------------------------------------------------------------- the report: service and tips, and reports from the tables
-- service_charge_kobo and tips_kobo are 0 on every POS report; a report built from the bills fills them in.
alter table public.pos_reports
  add column service_charge_kobo bigint not null default 0 check (service_charge_kobo >= 0),
  add column tips_kobo bigint not null default 0 check (tips_kobo >= 0);
alter table public.pos_reports drop constraint pos_reports_source_check;
alter table public.pos_reports add constraint pos_reports_source_check check (source in ('paste', 'typed', 'email', 'upload', 'tables'));

-- ---------------------------------------------------------------- the cash count is the night's cut-off
-- A day whose till is counted takes no more cash: a cash movement meant for it posts to the next day not yet counted,
-- linked back (cash_day and post_entry ask this). A closed day was always counted first; a closed day counts as before.
create or replace function public.cash_counted(p_outlet uuid, p_date date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.day_closes where outlet_id = p_outlet and business_date = p_date
                 and (counted_at is not null or closed_at is not null))
$$;

-- What the till holds right now, for the next count and for the till check on cash costs and payments (check_till,
-- submit_cost, the bills screen). As in 20261113000001_cash_after_close.sql it is the expected cash of the day the next
-- cash movement posts to (cash_day): now that the count is the cut-off, that day comes after a day counted but not yet
-- closed (a cash difference waiting for the owner overnight, say), whose sales, banking and cash difference post only
-- at its close. Until then they are added here, so the figure is what was counted, plus or minus the cash moved since:
-- the same figure the books give once that day closes.
create or replace function public.till_now(p_outlet uuid) returns bigint
language sql stable security definer set search_path = public as $$
  with d as (select public.cash_day(p_outlet, public.business_date_for(public.kanjo_now())) as day)
  select public.expected_cash(p_outlet, d.day)
       -- each earlier day counted and not closed (nothing of its close is posted yet: the close posts it all at once):
       -- its report's cash, less its banking, plus what the count found over (less what it found short) of the expected
       + coalesce((select sum(coalesce(r.cash_kobo, 0) - c.banked_kobo + c.counted_kobo - coalesce(c.expected_kobo, c.counted_kobo))
                   from public.day_closes c left join public.pos_reports r on r.id = c.report_id
                   where c.outlet_id = p_outlet and c.business_date < d.day and c.counted_at is not null and c.closed_at is null
                     and not exists (select 1 from public.journal_entries e where e.idempotency_key = 'sales:' || p_outlet || ':' || c.business_date)), 0)::bigint
  from d
$$;

-- The day a table opened at p_at belongs to, as in part 1, made safe against a count saved at the same moment: it waits
-- for a count of that day in progress (the count holds the day's close row) and then sees it, so a table never opens
-- on a day whose count has just been saved. A count waiting on a table being opened sees that table afterwards.
create or replace function public.tables_day(p_outlet uuid, p_at timestamptz) returns date
language plpgsql volatile security definer set search_path = public as $$
declare d date := public.business_date_for(p_at); n int := 0;
begin
  loop
    perform 1 from public.day_closes where outlet_id = p_outlet and business_date = d for share;
    exit when n >= 14 or not public.till_counted(p_outlet, d);
    d := d + 1; n := n + 1;
  end loop;
  return d;
end $$;

-- ---------------------------------------------------------------- the day's bills
-- A floor outlet's day from its paid bills (their totals as snapshotted at payment) and their payments that stand
-- (reversed ones left out). Money in paise:
--   dishes, service, cgst, sgst, tips: the bills' sums; taxes = cgst + sgst;
--   discounts: what came off each bill, at most its dishes (the bill never goes below zero);
--   gross = dishes + service + taxes (the including-tax form), so the bills were paid gross − discounts;
--   card, cash, transfer (UPI counts as a transfer): each method's parts with their tips, so
--   card + cash + transfer = gross − discounts + tips (cash change went back to the guest and isn't in it);
--   open_tables / open_labels: the day's tables still open; last_paid_at: the latest bill paid, or null.
create or replace function public.tables_day_summary(p_outlet uuid, p_date date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s jsonb;
begin
  if not public.is_floor_outlet(p_outlet) then raise exception 'this outlet doesn''t run tables'; end if;
  with paid as (
    select v.id, coalesce(v.covers, 0) as covers, coalesce(v.dishes_kobo, 0) as dishes,
           least(coalesce(v.discounts_kobo, 0), coalesce(v.dishes_kobo, 0)) as discounts,
           coalesce(v.service_kobo, 0) as service, coalesce(v.cgst_kobo, 0) as cgst, coalesce(v.sgst_kobo, 0) as sgst,
           coalesce(v.tips_kobo, 0) as tips, v.paid_at
    from public.visits v
    where v.outlet_id = p_outlet and v.business_date = p_date and v.status = 'paid'
  ), b as (
    select count(*)::int as bills, coalesce(sum(covers), 0)::int as covers, coalesce(sum(dishes), 0)::bigint as dishes,
           coalesce(sum(discounts), 0)::bigint as discounts, coalesce(sum(service), 0)::bigint as service,
           coalesce(sum(cgst), 0)::bigint as cgst, coalesce(sum(sgst), 0)::bigint as sgst, coalesce(sum(tips), 0)::bigint as tips,
           max(paid_at) as last_paid_at
    from paid
  ), p as (
    select coalesce(sum(x.amount_kobo + x.tip_kobo) filter (where x.method = 'card'), 0)::bigint as card,
           coalesce(sum(x.amount_kobo + x.tip_kobo) filter (where x.method = 'cash'), 0)::bigint as cash,
           coalesce(sum(x.amount_kobo + x.tip_kobo) filter (where x.method = 'upi_transfer'), 0)::bigint as transfer
    from public.bill_payments x join paid on paid.id = x.visit_id
    where x.reversed_at is null
  ), o as (
    select count(*)::int as n, coalesce(jsonb_agg(t.label order by t.sort, t.label), '[]'::jsonb) as labels
    from public.visits v join public.dining_tables t on t.id = v.table_id
    where v.outlet_id = p_outlet and v.business_date = p_date and v.status = 'open'
  )
  select jsonb_build_object(
    'outlet_id', p_outlet, 'business_date', p_date,
    'bills', b.bills, 'covers', b.covers,
    'dishes', b.dishes, 'discounts', b.discounts, 'service', b.service, 'cgst', b.cgst, 'sgst', b.sgst, 'taxes', b.cgst + b.sgst,
    'gross', b.dishes + b.service + b.cgst + b.sgst, 'tips', b.tips,
    'card', p.card, 'cash', p.cash, 'transfer', p.transfer,
    'open_tables', o.n, 'open_labels', o.labels, 'last_paid_at', b.last_paid_at)
  into s from b, p, o;
  return s;
end $$;

-- A report says exactly what the summary says: built from the bills, for that outlet and day, every figure the same.
-- (Those figures are all the close posts, so a report that matches is as good as one built this moment.)
create or replace function public.tables_report_matches(p_report bigint, p_summary jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select r.source = 'tables' and r.outlet_id = (p_summary->>'outlet_id')::uuid and r.business_date = (p_summary->>'business_date')::date
       and r.bills is not distinct from (p_summary->>'bills')::int and r.covers is not distinct from (p_summary->>'covers')::int
       and r.gross_kobo = (p_summary->>'gross')::bigint and r.discounts_kobo = (p_summary->>'discounts')::bigint
       and r.taxes_kobo = (p_summary->>'taxes')::bigint and r.service_charge_kobo = (p_summary->>'service')::bigint
       and r.tips_kobo = (p_summary->>'tips')::bigint and r.card_kobo = (p_summary->>'card')::bigint
       and r.cash_kobo = (p_summary->>'cash')::bigint and r.transfer_kobo = (p_summary->>'transfer')::bigint
       and r.guest_credit_kobo = 0
    from public.pos_reports r where r.id = p_report), false)
$$;

-- What stops a floor outlet's count and close: a table of the day still open, and (once there is a report) a report
-- older than the bills: a bill paid, reopened or paid differently since it was built.
create or replace function public.tables_day_blockers(p_outlet uuid, p_date date, p_report bigint) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare s jsonb := public.tables_day_summary(p_outlet, p_date); why text[] := '{}';
begin
  if (s->>'open_tables')::int > 0 then why := why || 'a table is still open'::text; end if;
  if p_report is not null and not public.tables_report_matches(p_report, s) then
    why := why || 'the report is older than the bills: build it again'::text;
  end if;
  return why;
end $$;

-- The day's report, built from its paid bills (the GM or the owner of a floor outlet), until the cash is counted: a
-- new report each time, the day's close pointing at the newest; earlier reports are kept. Built again while nothing
-- has changed, it answers the report it already has. Gross is in the including-tax form, with no round-off.
create or replace function public.build_tables_report(p_outlet uuid, p_date date, p_by uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; s jsonb; r bigint;
begin
  if p_outlet is null or p_by is null or not public.member_has_role(p_outlet, p_by, array['gm', 'owner']::public.app_role[]) then
    raise exception 'only the GM or the owner closes the day';
  end if;
  if not public.is_floor_outlet(p_outlet) then raise exception 'this outlet doesn''t run tables'; end if;
  if p_date is null then raise exception 'pick the day'; end if;
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is not null then raise exception 'the cash is already counted, so the report can''t change now'; end if;
  s := public.tables_day_summary(p_outlet, p_date);
  if c.report_id is not null and public.tables_report_matches(c.report_id, s) then
    perform set_config('kanjo.writer', '', true);
    return c.report_id;
  end if;
  insert into public.pos_reports (outlet_id, business_date, source, gross_kobo, discounts_kobo, taxes_kobo, service_charge_kobo, tips_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, gross_read, round_off_kobo)
  values (p_outlet, p_date, 'tables', (s->>'gross')::bigint, (s->>'discounts')::bigint, (s->>'taxes')::bigint, (s->>'service')::bigint,
    (s->>'tips')::bigint, (s->>'covers')::int, (s->>'bills')::int, (s->>'card')::bigint, (s->>'cash')::bigint, (s->>'transfer')::bigint, 0,
    p_by, 'with_tax', 0)
  returning id into r;
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return r;
end $$;

-- ---------------------------------------------------------------- the close's steps, redefined
-- public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb), from
-- 20261206000002_business_scoped_functions.sql: a floor outlet takes no pasted, typed, uploaded or emailed report; its
-- report is built from its bills.
create or replace function public.save_pos_report(p_outlet uuid, p_by uuid, p_date date, p_source text, p_raw text, p_sha256 text,
  p_parser text, p_fields jsonb, p_voids jsonb, p_file jsonb default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; r bigint;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if public.is_floor_outlet(p_outlet) then raise exception 'this outlet''s sales come from its table bills: use Build report instead'; end if;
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

-- public.record_cash_count(uuid, date, uuid, bigint), from 20261031000001_day_close.sql: at a floor outlet the count is
-- the night's cut-off, so it waits for every table of the day to be paid and for the report to have every bill in it.
-- The day's bills are held still while it checks (a payment or a reopen already under way finishes first and is
-- seen). What the till should hold includes the cash tips (the report's cash carries them) and is less any tips paid
-- out of it that day (they are in the books).
create or replace function public.record_cash_count(p_outlet uuid, p_date date, p_by uuid, p_counted bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; e bigint; v_floor boolean := public.is_floor_outlet(p_outlet); why text[];
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.report_id is null then
    if v_floor then raise exception 'build the report from the bills first: the cash sales are part of what should be in the till'; end if;
    raise exception 'enter the sales report first: the cash sales are part of what should be in the till';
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

-- public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb), from 20261206000002_business_scoped_functions.sql:
-- the guests paid gross − discounts + tips; the sales entry must post 4000 = gross − taxes − service, 2300 = taxes,
-- 4100 = service and 2400 = tips; a floor outlet's close is refused while a table of the day is open or the report is
-- older than the bills. A POS report has no service or tips (0), so a POS outlet's checks are exactly as before. A day
-- with no sales (a report whose every figure is 0: a quiet night, or a floor day with no paid bills) posts no sales
-- entry and is sent none (null); a missing entry for a report with sales is refused, as is an entry for one without.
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
      failing := failing || ('the payments don''t add up to net sales' || case when r.tips_kobo > 0 then ' and tips' else '' end);
    end if;
    if c.slip_total_kobo is distinct from r.card_kobo then
      failing := failing || case when v_floor then 'the card slip doesn''t match the card paid on the bills, tips included'
                                 else 'the card slip doesn''t match the POS card total' end;
    end if;
    if exists (select 1 from public.day_voids v where v.report_id = r.id and not exists (select 1 from public.void_reasons x where x.void_id = v.id)) then
      failing := failing || 'a void has no reason'::text;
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
     or public.entry_side(l, '1020', 'debit') <> r.transfer_kobo or public.entry_side(l, '1100', 'debit') <> r.guest_credit_kobo
     or public.entry_side(l, '4900', 'debit') <> r.discounts_kobo
     or public.entry_side(l, '4000', 'credit') <> r.gross_kobo - r.taxes_kobo - r.service_charge_kobo
     or public.entry_side(l, '2300', 'credit') <> r.taxes_kobo or public.entry_side(l, '4100', 'credit') <> r.service_charge_kobo
     or public.entry_side(l, '2400', 'credit') <> r.tips_kobo then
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
    'Net sales ' || public.money_text(r.gross_kobo - r.discounts_kobo) || coalesce(', ' || r.covers || ' covers', '')
    || case when r.tips_kobo > 0 then ', tips ' || public.money_text(r.tips_kobo) else '' end
    || case when diff = 0 then ', cash exact' else ', cash ' || public.money_text(abs(diff)) || case when diff < 0 then ' short' else ' over' end end
    || '. Closed by ' || public.person_name(p_by) || '.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'closed', 'sales_entry_id', sid, 'difference', diff, 'seal', v_seal);
end $$;

-- ---------------------------------------------------------------- tips paid out
-- The GM or the owner of a floor outlet pays tips to staff from the till: 2400 down, cash down, posted the way every
-- cash movement is (after the day's count it goes to the next day, linked back), never more than the tips owed (2400's
-- balance for the outlet: a day's tips are owed once it is closed), and never on a day before the last one closed (the
-- tips owed as of that day are settled). The note says who was paid. With a key (p_key) the same payout sent twice is
-- recorded once: the same key answers the same entry; the same key with another amount, day or note is refused.
-- Returns the entry.
create or replace function public.pay_out_tips(p_outlet uuid, p_by uuid, p_date date, p_amount_kobo bigint, p_note text, p_key uuid default null)
returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare owed bigint; v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), ''); eid bigint;
        v_key text := 'tips:' || p_outlet || ':' || coalesce(p_key, gen_random_uuid()); e public.journal_entries%rowtype; last_closed date;
begin
  perform public.floor_gate(p_outlet, p_by, array['owner', 'gm']::public.app_role[], null, 'only the GM or the owner pays out tips');
  if p_date is null then raise exception 'pick the day the tips were paid'; end if;
  if p_date > public.business_date_for(public.kanjo_now()) then raise exception 'that day hasn''t started'; end if;
  if p_amount_kobo is null or p_amount_kobo <= 0 then raise exception 'type the tips paid out'; end if;
  if char_length(coalesce(v_note, '')) < 3 then raise exception 'say who the tips were paid to'; end if;
  if char_length(v_note) > 200 then raise exception 'keep the note to 200 characters'; end if;
  perform pg_advisory_xact_lock(hashtext(p_outlet::text));   -- the poster's own lock: two payouts can't both spend the same tips
  select * into e from public.journal_entries where idempotency_key = v_key;
  if found then
    if e.outlet_id = p_outlet and coalesce(e.linked_business_date, e.business_date) = p_date and e.memo = 'Tips paid out: ' || v_note
       and (select coalesce(sum(debit_kobo), 0) from public.journal_lines where entry_id = e.id and account_code = '2400') = p_amount_kobo then
      return e.id;
    end if;
    raise exception 'this payout was already recorded with a different amount, day or note';
  end if;
  select max(business_date) into last_closed from public.day_closes where outlet_id = p_outlet and closed_at is not null;
  if p_date < last_closed then
    raise exception 'the days up to % are closed: pay the tips out on that day or later', public.day_label(last_closed);
  end if;
  select coalesce(sum(l.credit_kobo - l.debit_kobo), 0) into owed
  from public.journal_lines l join public.journal_entries j on j.id = l.entry_id
  where j.outlet_id = p_outlet and l.account_code = '2400';
  if owed <= 0 then raise exception 'no tips are owed to staff yet: a day''s tips are owed once it is closed'; end if;
  if p_amount_kobo > owed then raise exception 'staff are owed only % in tips', public.money_text(owed); end if;
  eid := public.post_entry(p_outlet, p_date, 'adjustment', 'Tips paid out: ' || v_note, v_key,
    jsonb_build_array(jsonb_build_object('account', '2400', 'debit', p_amount_kobo), jsonb_build_object('account', '1000', 'credit', p_amount_kobo)),
    'posting-1.0', p_by);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'pay_out_tips', jsonb_build_object('outlet', p_outlet, 'date', p_date, 'amount_kobo', p_amount_kobo, 'entry', eid, 'note', v_note));
  return eid;
end $$;

-- ---------------------------------------------------------------- privileges on the functions
-- Every function here is the server's only.
do $$
declare f text;
begin
  foreach f in array array[
    'public.cash_counted(uuid, date)', 'public.tables_day(uuid, timestamptz)', 'public.tables_day_summary(uuid, date)',
    'public.tables_report_matches(bigint, jsonb)', 'public.tables_day_blockers(uuid, date, bigint)',
    'public.build_tables_report(uuid, date, uuid)', 'public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb)',
    'public.record_cash_count(uuid, date, uuid, bigint)', 'public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb)',
    'public.pay_out_tips(uuid, uuid, date, bigint, text, uuid)', 'public.till_now(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
