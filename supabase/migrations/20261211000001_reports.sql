-- Phase 4: reports to trust.
--
-- 1. The owner's morning summary: after the 11:00 lock, yesterday's figures for each outlet, kept once per day
--    (daily_summaries) and sent to the owner in the app (and by email, from the server). A second run finds it there.
-- 2. The month's profit adjusted for the stock on hand: a month-end stock count (stock_counts) moves inventory (1200)
--    against stock change (5100), dated the month's last day. The month can't be signed without a count, or the
--    owner's or accountant's plain "not counted" and why.
-- 3. GST: whether the outlet claims input credit (most restaurants charge 5% without it); the GST on each purchase bill,
--    typed by the accountant from the bill (bill_gst), moved from purchases to input credit (1300) when the outlet
--    claims it. The return-shaped summary and the registers are read from the books by the server.
-- 4. Tally: the ledger name in Tally for each account (tally_ledgers) and the company the vouchers go to.
--
-- A stock count and a bill's input GST belong to the month, not to the day they are typed: after the month has ended
-- they post on its last day, which is past its 11:00 lock. check_entry_day lets these two kinds through on that one
-- day; a signed month still refuses them (check_month_open).

-- ---------------------------------------------------------------- two new kinds of entry
alter table public.journal_entries drop constraint journal_entries_entry_type_check;
alter table public.journal_entries add constraint journal_entries_entry_type_check check (entry_type in (
  'opening', 'purchase', 'credit_note', 'payment', 'advance', 'cost', 'sales', 'settlement', 'cash_count', 'banking',
  'adjustment', 'reversal', 'stock_count', 'input_gst'));

create or replace function public.month_last_day(p_day date) returns date
language sql immutable as $$ select (date_trunc('month', p_day) + interval '1 month' - interval '1 day')::date $$;

create or replace function public.check_entry_day() returns trigger
language plpgsql as $$
begin
  -- The month's own entries, on its last day, once that day has come.
  if new.entry_type in ('stock_count', 'input_gst') and new.business_date = public.month_last_day(new.business_date)
     and public.business_date_for(public.kanjo_now()) >= new.business_date then
    return new;
  end if;
  if not public.day_accepts_entries(new.outlet_id, new.business_date) then
    raise exception 'business day % is locked; post to today and link it to %', new.business_date, new.business_date;
  end if;
  return new;
end $$;

create or replace function public.month_signed(p_outlet uuid, p_day date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.month_closes m where m.outlet_id = p_outlet and m.month = date_trunc('month', p_day)::date
                 and m.owner_signed_at is not null and m.accountant_signed_at is not null)
$$;

-- ---------------------------------------------------------------- does the outlet claim input credit
-- A restaurant charging 5% GST can't claim the GST on its purchases (it stays part of their cost); one charging 18%
-- can. The accountant says which; it applies to bills recorded from then on.
alter table public.outlets add column gst_input_credit boolean not null default false;
alter table public.outlets add column tally_company text check (char_length(tally_company) between 1 and 120);

create or replace function public.set_gst_input_credit(p_outlet uuid, p_by uuid, p_claims boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['owner', 'accountant']::public.app_role[]) then raise exception 'only the owner or the accountant sets how GST is claimed'; end if;
  if p_claims is null then raise exception 'say whether the outlet claims input credit'; end if;
  update public.outlets set gst_input_credit = p_claims where id = p_outlet;
  insert into public.audit_log (actor, action, detail, outlet_id) values (p_by, 'gst_input_credit', jsonb_build_object('claims', p_claims), p_outlet);
end $$;

-- ---------------------------------------------------------------- the GST on purchase bills
create table public.bill_gst (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  document_id bigint not null unique references public.documents(id),
  supplier_gstin text check (supplier_gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  taxable_kobo bigint not null check (taxable_kobo > 0),
  cgst_kobo bigint not null default 0 check (cgst_kobo >= 0),
  sgst_kobo bigint not null default 0 check (sgst_kobo >= 0),
  igst_kobo bigint not null default 0 check (igst_kobo >= 0),
  claimed boolean not null,                      -- moved to input credit (1300); otherwise it stays in purchases
  entered_by uuid not null references public.people(id),
  entered_at timestamptz not null default now(),
  entry_id bigint unique references public.journal_entries(id),
  check (cgst_kobo + sgst_kobo + igst_kobo > 0),
  check (igst_kobo = 0 or (cgst_kobo = 0 and sgst_kobo = 0))
);
create index bill_gst_outlet on public.bill_gst (outlet_id);

create or replace function public.guard_reports() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception '% change only through their database functions', tg_table_name; end if;
  if tg_op = 'DELETE' and tg_table_name <> 'tally_ledgers' then raise exception '% are never deleted', tg_table_name; end if;
  if tg_op = 'UPDATE' and tg_table_name <> 'tally_ledgers' then
    if (to_jsonb(new) - 'entry_id' - 'emailed_at') <> (to_jsonb(old) - 'entry_id' - 'emailed_at')
       or ((to_jsonb(old)->>'entry_id') is not null and (to_jsonb(new)->>'entry_id') is distinct from (to_jsonb(old)->>'entry_id'))
       or ((to_jsonb(old)->>'emailed_at') is not null and (to_jsonb(new)->>'emailed_at') is distinct from (to_jsonb(old)->>'emailed_at')) then
      raise exception '% rows are kept as written: refused', tg_table_name;
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger bill_gst_guard before insert or update or delete on public.bill_gst for each row execute function public.guard_reports();
create trigger bill_gst_no_truncate before truncate on public.bill_gst for each statement execute function public.forbid_edit();

-- Where a month's own entry goes: the day itself while it takes entries; once the month has ended, its last day; before
-- that (the day is locked, the month still running), today, linked back to the day.
create or replace function public.month_entry_day(p_outlet uuid, p_day date, out target date, out linked date)
language plpgsql stable security definer set search_path = public as $$
declare today date := public.business_date_for(public.kanjo_now());
begin
  if public.day_accepts_entries(p_outlet, p_day) then target := p_day;
  elsif today > public.month_last_day(p_day) then target := public.month_last_day(p_day);
  else target := today; linked := p_day; end if;
end $$;

-- The GST printed on a posted purchase bill. When the outlet claims input credit it moves from purchases (5000) to
-- input credit (1300); otherwise it is kept for the purchase register and stays in purchases.
create or replace function public.record_bill_gst(p_outlet uuid, p_by uuid, p_document bigint, p_gstin text,
  p_taxable bigint, p_cgst bigint, p_sgst bigint, p_igst bigint, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; claims boolean; tax bigint := coalesce(p_cgst, 0) + coalesce(p_sgst, 0) + coalesce(p_igst, 0);
        g bigint; eid bigint; l jsonb := p_entry->'lines'; w record; gstin text := nullif(upper(btrim(coalesce(p_gstin, ''))), '');
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  select * into d from public.documents where id = p_document and outlet_id = p_outlet and doc_type = 'bill';
  if not found then raise exception 'no such bill at this outlet'; end if;
  if d.status <> 'posted' or d.entry_id is null then raise exception 'only a posted bill carries input GST'; end if;
  if exists (select 1 from public.documents r where r.reverses_document_id = d.id and r.status = 'posted') then raise exception 'this bill was reversed'; end if;
  if public.month_signed(p_outlet, d.business_date) then raise exception 'the bill''s month is signed off: its GST can''t be added now'; end if;
  if gstin is not null and gstin !~ '^[0-9]{2}[A-Z0-9]{13}$' then raise exception 'a GSTIN is 15 letters and digits, starting with the state''s two digits'; end if;
  if coalesce(p_taxable, 0) <= 0 then raise exception 'give the taxable value the GST is on'; end if;
  if coalesce(p_cgst, 0) < 0 or coalesce(p_sgst, 0) < 0 or coalesce(p_igst, 0) < 0 or tax <= 0 then raise exception 'give the GST the bill charges'; end if;
  if p_igst > 0 and (coalesce(p_cgst, 0) > 0 or coalesce(p_sgst, 0) > 0) then raise exception 'a bill charges IGST (from another state) or CGST and SGST, not both'; end if;
  if coalesce(p_igst, 0) = 0 and abs(coalesce(p_cgst, 0) - coalesce(p_sgst, 0)) > 1 then raise exception 'CGST and SGST are the same on a bill'; end if;
  if p_taxable + tax > d.amount_kobo + 100 then
    raise exception 'the taxable value and GST come to %, more than the bill''s %', public.money_text(p_taxable + tax), public.money_text(d.amount_kobo);
  end if;
  perform pg_advisory_xact_lock(hashtext('bill-gst:' || p_document));
  if exists (select 1 from public.bill_gst where document_id = p_document) then raise exception 'the GST on this bill is already recorded'; end if;
  select gst_input_credit into claims from public.outlets where id = p_outlet;
  if claims then
    if p_entry is null or jsonb_typeof(l) <> 'array'
       or public.entry_side(l, '1300', 'debit') <> tax or public.entry_side(l, '5000', 'credit') <> tax
       or exists (select 1 from jsonb_array_elements(l) x where x->>'account' not in ('1300', '5000')) then
      raise exception 'the entry doesn''t move the bill''s GST to input credit';
    end if;
  elsif p_entry is not null then raise exception 'the outlet doesn''t claim input credit: the GST stays in purchases';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.bill_gst (outlet_id, document_id, supplier_gstin, taxable_kobo, cgst_kobo, sgst_kobo, igst_kobo, claimed, entered_by)
  values (p_outlet, p_document, gstin, p_taxable, coalesce(p_cgst, 0), coalesce(p_sgst, 0), coalesce(p_igst, 0), claims, p_by)
  returning id into g;
  if claims then
    select * into w from public.month_entry_day(p_outlet, d.business_date);
    eid := public.post_entry(p_outlet, w.target, 'input_gst', p_entry->>'memo', 'bill-gst:' || p_document, l, p_entry->>'rule_version', p_by, null,
                             coalesce(w.linked, case when w.target <> d.business_date then d.business_date end));
    update public.bill_gst set entry_id = eid where id = g;
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('id', g, 'entry_id', eid, 'claimed', claims);
end $$;

-- ---------------------------------------------------------------- the month's stock count
create table public.stock_counts (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  month date not null check (extract(day from month) = 1),
  counted boolean not null,
  value_kobo bigint check (value_kobo >= 0),       -- the stock on hand at cost, as counted
  book_kobo bigint not null,                       -- inventory in the books before this count
  note text check (char_length(note) <= 500),
  counted_by uuid not null references public.people(id),
  counted_at timestamptz not null default now(),
  entry_id bigint unique references public.journal_entries(id),
  check ((counted and value_kobo is not null) or (not counted and value_kobo is null and char_length(note) >= 5))
);
create index stock_counts_month on public.stock_counts (outlet_id, month, id);
create trigger stock_counts_guard before insert or update or delete on public.stock_counts for each row execute function public.guard_reports();
create trigger stock_counts_no_truncate before truncate on public.stock_counts for each statement execute function public.forbid_edit();

-- The stock on hand at the month's end, at cost, or the owner's or accountant's word that it wasn't counted. A count
-- moves inventory (1200) to what was counted, against stock change (5100): more stock than the books held makes the
-- month's food cost smaller. A recount before the month is signed moves it again from there.
create or replace function public.record_stock_count(p_outlet uuid, p_by uuid, p_month date, p_counted boolean, p_value bigint,
  p_note text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare last date := public.month_last_day(p_month); today date := public.business_date_for(public.kanjo_now());
        bal bigint; delta bigint; c bigint; eid bigint; l jsonb := p_entry->'lines'; note text := nullif(btrim(coalesce(p_note, '')), '');
        label text := to_char(p_month, 'FMMonth YYYY');
begin
  if p_month is null or extract(day from p_month) <> 1 then raise exception 'a month starts on its first day'; end if;
  if p_counted is null then raise exception 'say whether the stock was counted'; end if;
  if p_counted and not public.member_has_role(p_outlet, p_by, array['owner', 'accountant', 'gm']::public.app_role[]) then
    raise exception 'only the owner, the accountant or the GM records the stock count';
  end if;
  if not p_counted and not public.member_has_role(p_outlet, p_by, array['owner', 'accountant']::public.app_role[]) then
    raise exception 'only the owner or the accountant says the stock wasn''t counted';
  end if;
  if today < last then raise exception 'the stock is counted on the month''s last day or after'; end if;
  if public.month_signed(p_outlet, p_month) then raise exception '% is signed off', label; end if;
  perform pg_advisory_xact_lock(hashtext('stock:' || p_outlet || ':' || p_month));
  bal := public.account_balance(p_outlet, '1200', last);
  if p_counted then
    if p_value is null or p_value < 0 then raise exception 'give the stock''s value at cost'; end if;
    delta := p_value - bal;
    if delta <> 0 and (p_entry is null or jsonb_typeof(l) <> 'array'
       or public.entry_side(l, '1200', 'debit') <> greatest(delta, 0) or public.entry_side(l, '1200', 'credit') <> greatest(-delta, 0)
       or public.entry_side(l, '5100', 'credit') <> greatest(delta, 0) or public.entry_side(l, '5100', 'debit') <> greatest(-delta, 0)
       or exists (select 1 from jsonb_array_elements(l) x where x->>'account' not in ('1200', '5100'))) then
      raise exception 'the entry doesn''t move the stock to what was counted';
    end if;
  else
    if p_value is not null then raise exception 'a stock not counted has no value'; end if;
    if char_length(coalesce(note, '')) < 5 then raise exception 'say why the stock wasn''t counted'; end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.stock_counts (outlet_id, month, counted, value_kobo, book_kobo, note, counted_by)
  values (p_outlet, p_month, p_counted, case when p_counted then p_value end, bal, note, p_by) returning id into c;
  if p_counted and delta <> 0 then
    eid := public.post_entry(p_outlet, last, 'stock_count', p_entry->>'memo', 'stock:' || c, l, p_entry->>'rule_version', p_by);
    update public.stock_counts set entry_id = eid where id = c;
  end if;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(p_outlet, '{owner,accountant}', null, 'stock',
    case when p_counted then 'Stock counted: ' || label else 'Stock not counted: ' || label end,
    case when p_counted then public.money_text(p_value) || ' on hand at cost. The month''s food cost '
           || case when delta > 0 then 'is ' || public.money_text(delta) || ' less' when delta < 0 then 'is ' || public.money_text(-delta) || ' more' else 'doesn''t change' end || '.'
         else public.person_name(p_by) || ': ' || note end,
    '/reconcile/month?month=' || to_char(p_month, 'YYYY-MM'), p_by);
  return jsonb_build_object('id', c, 'entry_id', eid, 'change', coalesce(delta, 0));
end $$;

-- What must be true before a month is signed: as before, and now its stock counted (or said not to be).
create or replace function public.month_gates(p_outlet uuid, p_month date)
returns table (key text, ok boolean, detail text)
language sql stable security definer set search_path = public as $$
  with m as (select p_month as first, (p_month + interval '1 month' - interval '1 day')::date as last)
  select 'ended', public.business_date_for(public.kanjo_now()) > m.last, 'The month hasn''t ended' from m
  union all
  select 'days', not exists (select 1 from public.journal_entries e where e.outlet_id = p_outlet and e.business_date between m.first and m.last
                                and public.day_accepts_entries(p_outlet, e.business_date)),
         'A day in the month still takes entries' from m
  union all
  select 'bills', not exists (select 1 from public.exceptions x join public.documents d on d.id = x.document_id
                              where x.outlet_id = p_outlet and x.status = 'open' and d.business_date between m.first and m.last),
         'A bill from the month still waits' from m
  union all
  select 'differences', not exists (select 1 from public.reconciliation_items r where r.outlet_id = p_outlet and r.status = 'open' and r.period_end between m.first and m.last),
         'A statement or bank difference isn''t explained' from m
  union all
  select 'stock', exists (select 1 from public.stock_counts s where s.outlet_id = p_outlet and s.month = p_month),
         'The stock isn''t counted, or marked not counted' from m
$$;

-- ---------------------------------------------------------------- the owner's morning summary
create table public.daily_summaries (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  title text not null,
  body text not null,
  figures jsonb not null,
  created_at timestamptz not null default now(),
  emailed_at timestamptz,
  unique (outlet_id, business_date)
);
create trigger daily_summaries_guard before insert or update or delete on public.daily_summaries for each row execute function public.guard_reports();
create trigger daily_summaries_no_truncate before truncate on public.daily_summaries for each statement execute function public.forbid_edit();

-- Kept once per outlet and day: the first run writes it and tells the owner; a rerun finds it and returns null.
create or replace function public.record_daily_summary(p_outlet uuid, p_date date, p_title text, p_body text, p_figures jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare s bigint;
begin
  if p_date is null or p_date >= public.business_date_for(public.kanjo_now()) then raise exception 'a summary is for a day that has ended'; end if;
  if char_length(coalesce(p_title, '')) < 3 or char_length(coalesce(p_body, '')) < 3 then raise exception 'a summary needs a title and a body'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.daily_summaries (outlet_id, business_date, title, body, figures)
  values (p_outlet, p_date, p_title, p_body, coalesce(p_figures, '{}')) on conflict (outlet_id, business_date) do nothing
  returning id into s;
  perform set_config('kanjo.writer', '', true);
  if s is not null then
    perform public.notify(p_outlet, '{owner}', null, 'summary', p_title, p_body, '/close?date=' || p_date, null);
  end if;
  return s;
end $$;

create or replace function public.summary_emailed(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.daily_summaries set emailed_at = now() where id = p_id and emailed_at is null;
  perform set_config('kanjo.writer', '', true);
end $$;

-- ---------------------------------------------------------------- Tally
create table public.tally_ledgers (
  outlet_id uuid not null references public.outlets(id),
  account_code text not null references public.accounts(code),
  ledger_name text not null check (char_length(ledger_name) between 1 and 120),
  set_by uuid not null references public.people(id),
  set_at timestamptz not null default now(),
  primary key (outlet_id, account_code)
);
create trigger tally_ledgers_guard before insert or update or delete on public.tally_ledgers for each row execute function public.guard_reports();

-- The company name in Tally and each account's ledger name there; a name left blank falls back to the account's own.
create or replace function public.set_tally_ledgers(p_outlet uuid, p_by uuid, p_company text, p_names jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare k text; v text; n int := 0;
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  if jsonb_typeof(coalesce(p_names, '{}')) <> 'object' then raise exception 'the ledger names must be a map of account to name'; end if;
  update public.outlets set tally_company = nullif(btrim(coalesce(p_company, '')), '') where id = p_outlet;
  perform set_config('kanjo.writer', 'fn', true);
  for k, v in select key, btrim(value) from jsonb_each_text(coalesce(p_names, '{}')) loop
    if not exists (select 1 from public.accounts where code = k) then raise exception 'no account %', k; end if;
    if v = '' then delete from public.tally_ledgers where outlet_id = p_outlet and account_code = k;
    else
      insert into public.tally_ledgers (outlet_id, account_code, ledger_name, set_by) values (p_outlet, k, v, p_by)
      on conflict (outlet_id, account_code) do update set ledger_name = excluded.ledger_name, set_by = excluded.set_by, set_at = now();
      n := n + 1;
    end if;
  end loop;
  perform set_config('kanjo.writer', '', true);
  insert into public.audit_log (actor, action, detail, outlet_id) values (p_by, 'tally_ledgers', jsonb_build_object('named', n), p_outlet);
  return n;
end $$;

-- ---------------------------------------------------------------- who reads what
alter table public.bill_gst enable row level security;
alter table public.stock_counts enable row level security;
alter table public.daily_summaries enable row level security;
alter table public.tally_ledgers enable row level security;
create policy bill_gst_books on public.bill_gst for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy stock_counts_books on public.stock_counts for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant', 'gm']::public.app_role[]));
create policy daily_summaries_owner on public.daily_summaries for select to authenticated using (public.has_role(outlet_id, array['owner']::public.app_role[]));
create policy tally_ledgers_books on public.tally_ledgers for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
revoke all on public.bill_gst, public.stock_counts, public.daily_summaries, public.tally_ledgers from anon, authenticated;
grant select on public.bill_gst, public.stock_counts, public.daily_summaries, public.tally_ledgers to authenticated;
grant all on public.bill_gst, public.stock_counts, public.daily_summaries, public.tally_ledgers to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.month_signed(uuid, date)', 'public.set_gst_input_credit(uuid, uuid, boolean)', 'public.month_entry_day(uuid, date)',
    'public.record_bill_gst(uuid, uuid, bigint, text, bigint, bigint, bigint, bigint, jsonb)',
    'public.record_stock_count(uuid, uuid, date, boolean, bigint, text, jsonb)',
    'public.record_daily_summary(uuid, date, text, text, jsonb)', 'public.summary_emailed(bigint)',
    'public.set_tally_ledgers(uuid, uuid, text, jsonb)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------- reads for the reports
-- Every account's debits and credits through a day: the trial balance at a date, and opening balances.
create or replace function public.account_balances(p_outlet uuid, p_through date)
returns table (account_code text, debit_kobo bigint, credit_kobo bigint)
language sql stable security definer set search_path = public as $$
  select l.account_code, sum(l.debit_kobo)::bigint, sum(l.credit_kobo)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.outlet_id = p_outlet and e.business_date <= p_through
  group by l.account_code order by l.account_code
$$;

-- One account's lines between two days, in order: what an account's page lists.
create or replace function public.account_lines(p_outlet uuid, p_account text, p_from date, p_to date)
returns table (entry_id bigint, business_date date, entry_type text, memo text, linked_business_date date, supplier_id uuid, debit_kobo bigint, credit_kobo bigint)
language sql stable security definer set search_path = public as $$
  select e.id, e.business_date, e.entry_type, e.memo, e.linked_business_date, l.supplier_id, l.debit_kobo, l.credit_kobo
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.outlet_id = p_outlet and l.account_code = p_account and e.business_date between p_from and p_to
  order by e.business_date, e.id, l.id
$$;

do $$
declare f text;
begin
  foreach f in array array['public.account_balances(uuid, date)', 'public.account_lines(uuid, text, date, date)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
