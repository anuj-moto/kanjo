-- Phase 1 (finance back office), part 1: each tax in its own account, and UPI waiting in its own until it settles.
--
-- Until now a day's sales posted every tax to 2300 ("GST and VAT payable": for a POS report GST, VAT and any service
-- charge together) and every UPI payment straight to the bank (1020), mixed with bank transfers. From here:
--   - CGST, SGST and VAT (liquor carries state VAT, outside GST) each have their own account: 2310, 2320 and 2330. A
--     POS report's service charge is income (4100), as a floor outlet's already was. 2300 keeps only what was posted
--     before (it is moved once, by a reviewed adjustment: 20261208000004).
--   - UPI waits in 1015 UPI clearing until its settlement says it arrived, less any fees (submit_upi_settlement), as
--     card waits in 1010. Bank transfers still go to the bank.
-- A day's report says how its taxes and transfers split: cgst, sgst, vat and upi beside taxes_kobo and transfer_kobo,
-- which keep their meaning (all taxes; UPI and bank transfers). The columns are new and nullable: null is a report
-- saved before this, which must be split once (split_pos_report) before its day can close. Reports stay insert-only.
-- Closed days are never touched: what they posted stays posted.

-- ---------------------------------------------------------------- the accounts
insert into public.accounts (code, name, kind, needs_supplier) values
  ('1015', 'UPI clearing', 'asset', false),
  ('2310', 'CGST payable', 'liability', false),
  ('2320', 'SGST payable', 'liability', false),
  ('2330', 'VAT payable', 'liability', false)
on conflict (code) do nothing;
update public.accounts set name = 'GST and VAT payable (before split)' where code = '2300';

-- ---------------------------------------------------------------- the report says how it splits
alter table public.pos_reports
  add column cgst_kobo bigint check (cgst_kobo >= 0),
  add column sgst_kobo bigint check (sgst_kobo >= 0),
  add column vat_kobo bigint check (vat_kobo >= 0),
  add column upi_kobo bigint check (upi_kobo >= 0),
  add column split_of bigint references public.pos_reports(id);
-- The three taxes come together and add up to the report's taxes; UPI is part of the transfers.
alter table public.pos_reports add constraint pos_reports_tax_split check (
  (cgst_kobo is null and sgst_kobo is null and vat_kobo is null)
  or (cgst_kobo is not null and sgst_kobo is not null and vat_kobo is not null and cgst_kobo + sgst_kobo + vat_kobo = taxes_kobo));
alter table public.pos_reports add constraint pos_reports_upi_split check (upi_kobo is null or upi_kobo <= transfer_kobo);

-- A day's UPI settlement, beside its card settlement (settled_at).
alter table public.day_closes add column upi_settled_at timestamptz;

-- Whether a report is split the way the books now post: every tax by head, and the UPI part of the transfers known.
create or replace function public.report_is_split(r public.pos_reports) returns boolean
language sql immutable as $$
  select (r.taxes_kobo = 0 or r.cgst_kobo is not null) and (r.transfer_kobo = 0 or r.upi_kobo is not null)
$$;

-- ---------------------------------------------------------------- a floor outlet's bills: UPI and the GST halves
-- public.tables_day_summary(uuid, date), from 20261207000003_floor_close.sql: 'upi' too. A table bill is paid by card,
-- cash or UPI (bill_payments.method 'upi_transfer'), so a floor outlet's transfers are all UPI.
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
    'card', p.card, 'cash', p.cash, 'transfer', p.transfer, 'upi', p.transfer,
    'open_tables', o.n, 'open_labels', o.labels, 'last_paid_at', b.last_paid_at)
  into s from b, p, o;
  return s;
end $$;

-- public.tables_report_matches(bigint, jsonb), from 20261207000003_floor_close.sql: the split too, once a report has it
-- (a report built before this has none, and its figures alone still decide).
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
       and (r.cgst_kobo is null or (r.cgst_kobo = (p_summary->>'cgst')::bigint and r.sgst_kobo = (p_summary->>'sgst')::bigint
            and r.vat_kobo = 0 and r.upi_kobo = (p_summary->>'upi')::bigint))
    from public.pos_reports r where r.id = p_report), false)
$$;

-- public.build_tables_report(uuid, date, uuid), from 20261207000003_floor_close.sql: the report carries its split.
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
  if c.report_id is not null and public.tables_report_matches(c.report_id, s)
     and (select public.report_is_split(x) from public.pos_reports x where x.id = c.report_id) then
    perform set_config('kanjo.writer', '', true);
    return c.report_id;
  end if;
  insert into public.pos_reports (outlet_id, business_date, source, gross_kobo, discounts_kobo, taxes_kobo, service_charge_kobo, tips_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, gross_read, round_off_kobo,
    cgst_kobo, sgst_kobo, vat_kobo, upi_kobo)
  values (p_outlet, p_date, 'tables', (s->>'gross')::bigint, (s->>'discounts')::bigint, (s->>'taxes')::bigint, (s->>'service')::bigint,
    (s->>'tips')::bigint, (s->>'covers')::int, (s->>'bills')::int, (s->>'card')::bigint, (s->>'cash')::bigint, (s->>'transfer')::bigint, 0,
    p_by, 'with_tax', 0, (s->>'cgst')::bigint, (s->>'sgst')::bigint, 0, (s->>'upi')::bigint)
  returning id into r;
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return r;
end $$;

-- ---------------------------------------------------------------- a POS report: the split is part of it
-- public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb), from
-- 20261207000003_floor_close.sql: p_fields also carries cgst, sgst, vat, service and upi. taxes is then taxes only
-- (CGST + SGST + VAT), the service charge apart; with any taxes the three heads are required and must add up to them,
-- and with any transfers so is the UPI part of them.
create or replace function public.save_pos_report(p_outlet uuid, p_by uuid, p_date date, p_source text, p_raw text, p_sha256 text,
  p_parser text, p_fields jsonb, p_voids jsonb, p_file jsonb default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; r bigint;
        v_taxes bigint := coalesce((p_fields->>'taxes')::bigint, 0); v_transfer bigint := coalesce((p_fields->>'transfer')::bigint, 0);
        v_cgst bigint := (p_fields->>'cgst')::bigint; v_sgst bigint := (p_fields->>'sgst')::bigint; v_vat bigint := (p_fields->>'vat')::bigint;
        v_upi bigint := (p_fields->>'upi')::bigint; v_service bigint := coalesce((p_fields->>'service')::bigint, 0);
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
  if v_taxes = 0 then v_cgst := coalesce(v_cgst, 0); v_sgst := coalesce(v_sgst, 0); v_vat := coalesce(v_vat, 0); end if;
  if v_cgst is null or v_sgst is null or v_vat is null then raise exception 'type the CGST, SGST and VAT apart'; end if;
  if v_cgst < 0 or v_sgst < 0 or v_vat < 0 or v_cgst + v_sgst + v_vat <> v_taxes then
    raise exception 'CGST, SGST and VAT must add up to the taxes';
  end if;
  if v_transfer = 0 then v_upi := coalesce(v_upi, 0); end if;
  if v_upi is null then raise exception 'type how much of the transfers was UPI'; end if;
  if v_upi < 0 or v_upi > v_transfer then raise exception 'the UPI can''t be more than the transfers'; end if;
  if v_service < 0 then raise exception 'the service charge can''t be negative'; end if;
  insert into public.pos_reports (outlet_id, business_date, source, raw_text, sha256, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, file_path, file_mime, file_bytes, file_sha256,
    gross_read, round_off_kobo, service_charge_kobo, cgst_kobo, sgst_kobo, vat_kobo, upi_kobo)
  values (p_outlet, p_date, p_source, p_raw, p_sha256, p_parser, (p_fields->>'gross')::bigint, coalesce((p_fields->>'discounts')::bigint, 0),
    v_taxes, (p_fields->>'covers')::int, (p_fields->>'bills')::int, coalesce((p_fields->>'card')::bigint, 0),
    coalesce((p_fields->>'cash')::bigint, 0), v_transfer, coalesce((p_fields->>'guest_credit')::bigint, 0), p_by,
    p_file->>'path', p_file->>'mime', (p_file->>'bytes')::int, p_file->>'sha256',
    p_fields->>'gross_read', coalesce((p_fields->>'round_off')::bigint, 0), v_service, v_cgst, v_sgst, v_vat, v_upi)
  returning id into r;
  insert into public.day_voids (report_id, line_no, item, amount_kobo)
  select r, t.ord, coalesce(nullif(btrim(t.x->>'item'), ''), 'Void'), (t.x->>'amount_kobo')::bigint
  from jsonb_array_elements(coalesce(p_voids, '[]')) with ordinality as t(x, ord);
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return r;
end $$;

-- ---------------------------------------------------------------- a report saved before the split, split once
-- A day whose report was saved before this (its cash perhaps counted, so the report can't be entered again) is split
-- before it closes: a copy of the report with every figure the same and the split added, which the day then uses.
-- Nothing may change but how the taxes and transfers divide: CGST + SGST + VAT + service charge must be the old taxes
-- (which held the service charge on a POS report), and the UPI part of the old transfers. A floor outlet's split comes
-- from its bills, which must still be the report's. The voids and their reasons come along. The copy has no hash of its
-- own (the text and file are the old report's, already counted once); split_of points at the old report, kept as it was.
create or replace function public.split_pos_report(p_outlet uuid, p_date date, p_by uuid, p_split jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; s jsonb; n bigint;
        v_cgst bigint; v_sgst bigint; v_vat bigint; v_service bigint; v_upi bigint;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  select * into r from public.pos_reports where id = c.report_id;
  if not found then raise exception 'there is no report to split'; end if;
  if public.report_is_split(r) then raise exception 'this report is already split'; end if;
  if r.source = 'tables' then
    s := public.tables_day_summary(p_outlet, p_date);
    if not public.tables_report_matches(r.id, s) then raise exception 'the report is older than the bills: build it again'; end if;
    v_cgst := (s->>'cgst')::bigint; v_sgst := (s->>'sgst')::bigint; v_vat := 0; v_service := r.service_charge_kobo; v_upi := (s->>'upi')::bigint;
  else
    v_cgst := coalesce((p_split->>'cgst')::bigint, 0); v_sgst := coalesce((p_split->>'sgst')::bigint, 0);
    v_vat := coalesce((p_split->>'vat')::bigint, 0); v_service := coalesce((p_split->>'service')::bigint, 0);
    v_upi := coalesce((p_split->>'upi')::bigint, 0);
  end if;
  if v_cgst < 0 or v_sgst < 0 or v_vat < 0 or v_service < 0 or v_upi < 0 then raise exception 'no part of the split can be negative'; end if;
  if v_cgst + v_sgst + v_vat + v_service <> r.taxes_kobo + r.service_charge_kobo then
    raise exception 'CGST, SGST, VAT and service charge must add up to the report''s % of taxes and service charge',
      public.money_text(r.taxes_kobo + r.service_charge_kobo);
  end if;
  if v_upi > r.transfer_kobo then raise exception 'the UPI can''t be more than the report''s % of transfers', public.money_text(r.transfer_kobo); end if;
  insert into public.pos_reports (outlet_id, business_date, source, raw_text, sha256, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by, file_path, file_mime, file_bytes, file_sha256,
    gross_read, round_off_kobo, service_charge_kobo, tips_kobo, cgst_kobo, sgst_kobo, vat_kobo, upi_kobo, split_of)
  values (r.outlet_id, r.business_date, r.source, r.raw_text, null, r.parser_version, r.gross_kobo, r.discounts_kobo, v_cgst + v_sgst + v_vat,
    r.covers, r.bills, r.card_kobo, r.cash_kobo, r.transfer_kobo, r.guest_credit_kobo, p_by, r.file_path, r.file_mime, r.file_bytes, null,
    r.gross_read, r.round_off_kobo, v_service, r.tips_kobo, v_cgst, v_sgst, v_vat, v_upi, r.id)
  returning id into n;
  with copied as (
    insert into public.day_voids (report_id, line_no, item, amount_kobo)
    select n, v.line_no, v.item, v.amount_kobo from public.day_voids v where v.report_id = r.id
    returning id, line_no
  )
  insert into public.void_reasons (void_id, reason, given_by, given_at)
  select copied.id, x.reason, x.given_by, x.given_at
  from copied join public.day_voids o on o.report_id = r.id and o.line_no = copied.line_no join public.void_reasons x on x.void_id = o.id;
  update public.day_closes set report_id = n where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return n;
end $$;

-- ---------------------------------------------------------------- settlements: card, then UPI; final when both are in
-- Whether a closed day has nothing left to settle: its card settlement in, and its UPI settled or none waiting (a
-- report from before the split posted its UPI straight to the bank, so it has none waiting).
create or replace function public.day_fully_settled(p_outlet uuid, p_date date) returns boolean
language sql stable security definer set search_path = public as $$
  select c.settled_at is not null and (c.upi_settled_at is not null or coalesce(r.upi_kobo, 0) = 0)
  from public.day_closes c left join public.pos_reports r on r.id = c.report_id
  where c.outlet_id = p_outlet and c.business_date = p_date
$$;

-- public.submit_settlement(uuid, date, uuid, bigint, bigint, text, jsonb), from 20261206000002_business_scoped_functions.sql:
-- the day is final only once its UPI is settled too.
create or replace function public.submit_settlement(p_outlet uuid, p_date date, p_by uuid, p_received bigint, p_fees bigint, p_reference text, p_entry jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; target date; linked date; eid bigint; l jsonb := p_entry->'lines'; final boolean;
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
  final := public.day_fully_settled(p_outlet, p_date);
  if final then update public.business_days set state = 'final' where outlet_id = p_outlet and business_date = p_date; end if;
  perform public.notify(p_outlet, '{owner,gm}', null, 'day', case when final then 'Day final: ' else 'Card settled: ' end || public.day_label(p_date),
    'Card settlement ' || public.money_text(p_received) || ' received (fees ' || public.money_text(p_fees) || '). The day''s card sales are cleared.'
    || case when final then '' else ' Its UPI still waits to settle.' end, '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', case when final then 'final' else 'card_settled' end, 'entry_id', eid);
end $$;

-- A closed day's UPI money arriving in the bank, less any fees: UPI clearing (1015) emptied for the day. A QR that pays
-- the bank directly arrives whole, with no fee. The accountant or the owner enters it, as the card settlement; once
-- both are in, the day is final.
create or replace function public.submit_upi_settlement(p_outlet uuid, p_date date, p_by uuid, p_received bigint, p_fees bigint, p_reference text, p_entry jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; target date; linked date; eid bigint; l jsonb := p_entry->'lines'; final boolean;
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner enters settlements'; end if;
  select * into c from public.day_closes where outlet_id = p_outlet and business_date = p_date for update;
  if not found or c.closed_at is null then raise exception 'close the day before its settlement'; end if;
  if c.upi_settled_at is not null then raise exception 'this day''s UPI is already settled'; end if;
  select * into r from public.pos_reports where id = c.report_id;
  if coalesce(r.upi_kobo, 0) = 0 then raise exception 'this day has no UPI waiting to settle'; end if;
  if p_received < 0 or p_fees < 0 or p_received + p_fees <> r.upi_kobo then
    raise exception 'received % plus fees % must equal the day''s UPI sales %', public.money_text(p_received), public.money_text(p_fees), public.money_text(r.upi_kobo);
  end if;
  if length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the settlement reference'; end if;
  if public.entry_side(l, '1020', 'debit') <> p_received or public.entry_side(l, '6700', 'debit') <> p_fees or public.entry_side(l, '1015', 'credit') <> r.upi_kobo
     or exists (select 1 from jsonb_array_elements(l) x where x->>'account' not in ('1020', '6700', '1015')) then
    raise exception 'the entry doesn''t match the settlement';
  end if;
  target := p_date;
  if not public.day_accepts_entries(p_outlet, p_date) then linked := p_date; target := public.business_date_for(public.kanjo_now()); end if;
  eid := public.post_entry(p_outlet, target, 'settlement', p_entry->>'memo', 'settle-upi:' || p_outlet || ':' || p_date, l, p_entry->>'rule_version', p_by, null, linked);
  perform set_config('kanjo.writer', 'fn', true);
  update public.day_closes set upi_settled_at = public.kanjo_now() where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  final := public.day_fully_settled(p_outlet, p_date);
  if final then update public.business_days set state = 'final' where outlet_id = p_outlet and business_date = p_date; end if;
  perform public.notify(p_outlet, '{owner,gm}', null, 'day', case when final then 'Day final: ' else 'UPI settled: ' end || public.day_label(p_date),
    'UPI settlement ' || public.money_text(p_received) || ' received' || case when p_fees > 0 then ' (fees ' || public.money_text(p_fees) || ')' else '' end
    || '. The day''s UPI sales are cleared.' || case when final then '' else ' Its card settlement still waits.' end, '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', case when final then 'final' else 'upi_settled' end, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- privileges on the functions
-- Every function here is the server's only.
do $$
declare f text;
begin
  foreach f in array array[
    'public.report_is_split(public.pos_reports)', 'public.tables_day_summary(uuid, date)', 'public.tables_report_matches(bigint, jsonb)',
    'public.build_tables_report(uuid, date, uuid)', 'public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb)',
    'public.split_pos_report(uuid, date, uuid, jsonb)', 'public.day_fully_settled(uuid, date)',
    'public.submit_settlement(uuid, date, uuid, bigint, bigint, text, jsonb)',
    'public.submit_upi_settlement(uuid, date, uuid, bigint, bigint, text, jsonb)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
