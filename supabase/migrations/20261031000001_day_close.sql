-- Kanjō, app phase 3: the day. The POS report (kept and fingerprinted), the card slip, a reason for every
-- void, cash banked, the blind cash count, one confirmation of the staff's entries, and a close the database checks
-- at the moment it happens. A card settlement that clears the day's card sales makes the day final.

alter table public.journal_entries drop constraint journal_entries_entry_type_check;
alter table public.journal_entries add constraint journal_entries_entry_type_check check (entry_type in
  ('opening', 'purchase', 'credit_note', 'payment', 'advance', 'cost', 'sales', 'settlement', 'cash_count', 'banking', 'adjustment', 'reversal'));

-- ---------------------------------------------------------------- what the POS said
create table public.pos_reports (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  source text not null check (source in ('paste', 'typed', 'email')),
  raw_text text,                                        -- the report as pasted or emailed, kept as it came
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  parser_version text,
  gross_kobo bigint not null check (gross_kobo >= 0),
  discounts_kobo bigint not null default 0 check (discounts_kobo >= 0),
  taxes_kobo bigint not null default 0 check (taxes_kobo >= 0),
  covers int check (covers >= 0),
  bills int check (bills >= 0),
  card_kobo bigint not null default 0 check (card_kobo >= 0),
  cash_kobo bigint not null default 0 check (cash_kobo >= 0),
  transfer_kobo bigint not null default 0 check (transfer_kobo >= 0),
  guest_credit_kobo bigint not null default 0 check (guest_credit_kobo >= 0),
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now()
);
create unique index pos_reports_one_text on public.pos_reports (outlet_id, sha256) where sha256 is not null;  -- the same report isn't entered twice

create table public.day_voids (
  id bigint generated always as identity primary key,
  report_id bigint not null references public.pos_reports(id),
  line_no int not null,
  item text not null,
  amount_kobo bigint not null check (amount_kobo > 0),
  unique (report_id, line_no)
);
create table public.void_reasons (
  void_id bigint primary key references public.day_voids(id),   -- one reason per void, given once
  reason text not null check (length(btrim(reason)) >= 3),
  given_by uuid not null references public.people(id),
  given_at timestamptz not null default now()
);

-- Each business day's close, step by step. Written only by the functions below.
create table public.day_closes (
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  report_id bigint references public.pos_reports(id),
  slip_total_kobo bigint check (slip_total_kobo >= 0),
  slip_by uuid references public.people(id),
  slip_at timestamptz,
  banked_kobo bigint not null default 0 check (banked_kobo >= 0),
  bank_reference text,
  counted_kobo bigint check (counted_kobo >= 0),        -- typed before the expected figure is shown; set once
  expected_kobo bigint,
  counted_by uuid references public.people(id),
  counted_at timestamptz,
  cash_note text,
  cash_approved_by uuid references public.people(id),
  cash_approved_at timestamptz,
  closed_by uuid references public.people(id),
  closed_at timestamptz,
  seal text,
  clean boolean,
  settled_at timestamptz,
  primary key (outlet_id, business_date)
);

-- The GM's one check of the day's staff entries, stamped on each.
create table public.entry_confirmations (
  entry_id bigint primary key references public.journal_entries(id),
  confirmed_by uuid not null references public.people(id),
  confirmed_at timestamptz not null default now()
);

create trigger pos_reports_insert_only before update or delete on public.pos_reports for each row execute function public.forbid_edit();
create trigger day_voids_insert_only before update or delete on public.day_voids for each row execute function public.forbid_edit();
create trigger void_reasons_insert_only before update or delete on public.void_reasons for each row execute function public.forbid_edit();
create trigger entry_confirmations_insert_only before update or delete on public.entry_confirmations for each row execute function public.forbid_edit();

create or replace function public.guard_day_closes() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception 'a day''s close changes only through its database functions'; end if;
  if tg_op = 'DELETE' then raise exception 'a day''s close is never deleted'; end if;
  if tg_op = 'UPDATE' then
    if old.counted_kobo is not null and new.counted_kobo is distinct from old.counted_kobo then raise exception 'the cash count is set once'; end if;
    if old.closed_at is not null and (new.closed_at is distinct from old.closed_at or new.report_id is distinct from old.report_id
       or new.counted_kobo is distinct from old.counted_kobo or new.slip_total_kobo is distinct from old.slip_total_kobo or new.banked_kobo <> old.banked_kobo) then
      raise exception 'this day is closed';
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger day_closes_guard before insert or update or delete on public.day_closes for each row execute function public.guard_day_closes();

-- ---------------------------------------------------------------- helpers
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

create or replace function public.cash_balance(p_outlet uuid, p_through date) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.outlet_id = p_outlet and e.business_date <= p_through and l.account_code = '1000'
$$;

-- What should be in the till: the books' cash, plus the report's cash sales and less the cash banked, until those post.
create or replace function public.expected_cash(p_outlet uuid, p_date date) returns bigint
language sql stable security definer set search_path = public as $$
  select public.cash_balance(p_outlet, p_date)
       + case when exists (select 1 from public.journal_entries where idempotency_key = 'sales:' || p_outlet || ':' || p_date) then 0
              else coalesce((select r.cash_kobo from public.day_closes c join public.pos_reports r on r.id = c.report_id
                             where c.outlet_id = p_outlet and c.business_date = p_date), 0) end
       - case when exists (select 1 from public.journal_entries where idempotency_key = 'banking:' || p_outlet || ':' || p_date) then 0
              else coalesce((select banked_kobo from public.day_closes where outlet_id = p_outlet and business_date = p_date), 0) end
$$;

create or replace function public.policy_value(p_key text) returns bigint
language sql stable security definer set search_path = public as $$
  select (body->>p_key)::bigint from public.policies order by effective_from desc, version desc limit 1
$$;

-- ---------------------------------------------------------------- the steps
create or replace function public.save_pos_report(p_outlet uuid, p_by uuid, p_date date, p_source text, p_raw text, p_sha256 text,
  p_parser text, p_fields jsonb, p_voids jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; r bigint;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is not null then raise exception 'the cash is already counted, so the report can''t change now'; end if;
  if p_source not in ('paste', 'typed', 'email') then raise exception 'unknown source %', p_source; end if;
  if p_sha256 is not null and exists (select 1 from public.pos_reports where outlet_id = p_outlet and sha256 = p_sha256) then
    raise exception 'this report was already entered';
  end if;
  insert into public.pos_reports (outlet_id, business_date, source, raw_text, sha256, parser_version, gross_kobo, discounts_kobo, taxes_kobo,
    covers, bills, card_kobo, cash_kobo, transfer_kobo, guest_credit_kobo, created_by)
  values (p_outlet, p_date, p_source, p_raw, p_sha256, p_parser, (p_fields->>'gross')::bigint, coalesce((p_fields->>'discounts')::bigint, 0),
    coalesce((p_fields->>'taxes')::bigint, 0), (p_fields->>'covers')::int, (p_fields->>'bills')::int, coalesce((p_fields->>'card')::bigint, 0),
    coalesce((p_fields->>'cash')::bigint, 0), coalesce((p_fields->>'transfer')::bigint, 0), coalesce((p_fields->>'guest_credit')::bigint, 0), p_by)
  returning id into r;
  insert into public.day_voids (report_id, line_no, item, amount_kobo)
  select r, t.ord, coalesce(nullif(btrim(t.x->>'item'), ''), 'Void'), (t.x->>'amount_kobo')::bigint
  from jsonb_array_elements(coalesce(p_voids, '[]')) with ordinality as t(x, ord);
  update public.day_closes set report_id = r where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return r;
end $$;

create or replace function public.explain_void(p_void bigint, p_by uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare r public.pos_reports%rowtype;
begin
  select p.* into r from public.pos_reports p join public.day_voids v on v.report_id = p.id where v.id = p_void;
  if not found then raise exception 'no such void'; end if;
  perform public.close_row(r.outlet_id, r.business_date, p_by);
  perform set_config('kanjo.writer', '', true);
  if exists (select 1 from public.void_reasons where void_id = p_void) then raise exception 'this void already has its reason'; end if;
  insert into public.void_reasons (void_id, reason, given_by) values (p_void, btrim(coalesce(p_reason, '')), p_by);
end $$;

create or replace function public.record_slip(p_outlet uuid, p_date date, p_by uuid, p_total bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.close_row(p_outlet, p_date, p_by);
  if p_total is null or p_total < 0 then raise exception 'type the total on the card slip'; end if;
  update public.day_closes set slip_total_kobo = p_total, slip_by = p_by, slip_at = public.kanjo_now() where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
end $$;

create or replace function public.record_banking(p_outlet uuid, p_date date, p_by uuid, p_amount bigint, p_reference text) returns void
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is not null then raise exception 'the cash is already counted, so the banking can''t change now'; end if;
  if p_amount is null or p_amount < 0 then raise exception 'type the amount banked'; end if;
  if p_amount > 0 and length(btrim(coalesce(p_reference, ''))) < 2 then raise exception 'give the deposit slip reference'; end if;
  update public.day_closes set banked_kobo = p_amount, bank_reference = nullif(btrim(coalesce(p_reference, '')), '')
  where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
end $$;

-- The blind count: typed first, then the expected figure is shown. Set once.
create or replace function public.record_cash_count(p_outlet uuid, p_date date, p_by uuid, p_counted bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype; e bigint;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.report_id is null then raise exception 'enter the sales report first: the cash sales are part of what should be in the till'; end if;
  if c.counted_kobo is not null then raise exception 'the cash was already counted'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'type the cash you counted'; end if;
  e := public.expected_cash(p_outlet, p_date);
  update public.day_closes set counted_kobo = p_counted, expected_kobo = e, counted_by = p_by, counted_at = public.kanjo_now()
  where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('expected', e, 'difference', p_counted - e);
end $$;

create or replace function public.explain_cash(p_outlet uuid, p_date date, p_by uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare c public.day_closes%rowtype;
begin
  c := public.close_row(p_outlet, p_date, p_by);
  if c.counted_kobo is null then raise exception 'count the cash first'; end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'say what happened to the difference'; end if;
  update public.day_closes set cash_note = btrim(p_note) where outlet_id = p_outlet and business_date = p_date;
  perform set_config('kanjo.writer', '', true);
  if abs(c.counted_kobo - c.expected_kobo) > public.policy_value('cashGmLimit') then
    perform public.notify(p_outlet, '{owner}', null, 'cash', 'Cash difference to approve',
      public.naira(abs(c.counted_kobo - c.expected_kobo)) || case when c.counted_kobo < c.expected_kobo then ' short' else ' over' end
      || ' on ' || public.day_label(p_date) || ': ' || btrim(p_note), '/close?date=' || p_date, p_by);
  end if;
end $$;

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

-- The sum an entry puts on one side of one account.
create or replace function public.entry_side(p_lines jsonb, p_account text, p_side text) returns bigint
language sql immutable as $$
  select coalesce(sum(coalesce((x->>p_side)::bigint, 0)), 0)::bigint from jsonb_array_elements(p_lines) x where x->>'account' = p_account
$$;

-- Close: every gate checked now, then the sales, the banking and any cash difference post together, the GM's check of
-- the staff's entries is stamped, the seal is verified and stored, and the day becomes shift closed.
create or replace function public.close_business_day(p_outlet uuid, p_date date, p_by uuid, p_sales_entry jsonb, p_banking_entry jsonb,
  p_cash_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.day_closes%rowtype; r public.pos_reports%rowtype; failing text[] := '{}'; expected bigint; diff bigint; sid bigint;
        l jsonb; broken bigint; v_seal text; tol bigint := public.policy_value('cashTolerance'); gm_limit bigint := public.policy_value('cashGmLimit');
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
    if abs(diff) > gm_limit and c.cash_approved_by is null then failing := failing || 'The owner hasn''t approved the cash difference'::text; end if;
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
    'Net sales ' || public.naira(r.gross_kobo - r.discounts_kobo) || coalesce(', ' || r.covers || ' covers', '')
    || case when diff = 0 then ', cash exact' else ', cash ' || public.naira(abs(diff)) || case when diff < 0 then ' short' else ' over' end end
    || '. Closed by ' || public.person_name(p_by) || '.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'closed', 'sales_entry_id', sid, 'difference', diff, 'seal', v_seal);
end $$;

-- The card settlement for a closed day's card sales: received plus fees must equal the POS card total. It posts to
-- that day while it is still open, otherwise to today linked back, and the day becomes final.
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
    raise exception 'received % plus fees % must equal the day''s card sales %', public.naira(p_received), public.naira(p_fees), public.naira(r.card_kobo);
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
    'The bank settled ' || public.naira(p_received) || ' (fees ' || public.naira(p_fees) || '). The day''s card sales are cleared.', '/today?date=' || p_date, p_by);
  return jsonb_build_object('status', 'final', 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- who sees what
alter table public.pos_reports enable row level security;
alter table public.day_voids enable row level security;
alter table public.void_reasons enable row level security;
alter table public.day_closes enable row level security;
alter table public.entry_confirmations enable row level security;
create policy pos_reports_managers on public.pos_reports for select to authenticated
  using (public.has_role(outlet_id, array['gm', 'owner', 'accountant']::public.app_role[]));
create policy day_voids_follow on public.day_voids for select to authenticated using (exists (select 1 from public.pos_reports r where r.id = report_id));
create policy void_reasons_follow on public.void_reasons for select to authenticated using (exists (select 1 from public.day_voids v where v.id = void_id));
create policy day_closes_managers on public.day_closes for select to authenticated
  using (public.has_role(outlet_id, array['gm', 'owner', 'accountant']::public.app_role[]));
create policy confirmations_managers on public.entry_confirmations for select to authenticated
  using (exists (select 1 from public.journal_entries e where e.id = entry_id and public.has_role(e.outlet_id, array['gm', 'owner', 'accountant']::public.app_role[])));

revoke all on public.pos_reports, public.day_voids, public.void_reasons, public.day_closes, public.entry_confirmations from anon, authenticated;
grant select on public.pos_reports, public.day_voids, public.void_reasons, public.day_closes, public.entry_confirmations to authenticated;
grant all on public.pos_reports, public.day_voids, public.void_reasons, public.day_closes, public.entry_confirmations to service_role;
grant usage on all sequences in schema public to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.close_row(uuid, date, uuid)', 'public.cash_balance(uuid, date)', 'public.expected_cash(uuid, date)', 'public.policy_value(text)',
    'public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb)', 'public.explain_void(bigint, uuid, text)',
    'public.record_slip(uuid, date, uuid, bigint)', 'public.record_banking(uuid, date, uuid, bigint, text)', 'public.record_cash_count(uuid, date, uuid, bigint)',
    'public.explain_cash(uuid, date, uuid, text)', 'public.approve_cash(uuid, date, uuid)',
    'public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb)', 'public.submit_settlement(uuid, date, uuid, bigint, bigint, text, jsonb)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
