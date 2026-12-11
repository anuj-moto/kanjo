-- Kanjō, app phase 5: the accountant. The bank balance and statement lines against the books (a matched line
-- clears a supplier payment), supplier statements against their ledgers (a difference waits for the accountant), the
-- month signed by the accountant and the owner (after which the journal refuses that month), and the frozen export.

-- ---------------------------------------------------------------- the bank
create table public.bank_balances (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  as_of date not null,
  balance_kobo bigint not null,                          -- what the bank says
  book_kobo bigint not null,                             -- what the books said when it was entered
  note text,
  entered_by uuid not null references public.people(id),
  entered_at timestamptz not null default now()
);

create table public.bank_statement_lines (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  line_date date not null,
  description text not null,
  amount_kobo bigint not null check (amount_kobo <> 0),  -- money in is positive, money out negative
  reference text not null default '',
  source text not null check (source in ('typed', 'csv')),
  entered_by uuid not null references public.people(id),
  entered_at timestamptz not null default now(),
  unique (outlet_id, line_date, amount_kobo, reference, description)   -- the same line pasted twice is kept once
);

-- A supplier payment is "recorded" until a statement line shows it left the bank; then it is cleared.
create table public.payment_clearances (
  payment_id bigint primary key references public.documents(id),
  statement_line_id bigint not null unique references public.bank_statement_lines(id),
  cleared_by uuid not null references public.people(id),
  cleared_at timestamptz not null default now()
);

-- A statement line that isn't a supplier payment (bank charges, a guest's transfer) is explained instead.
create table public.statement_line_notes (
  statement_line_id bigint primary key references public.bank_statement_lines(id),
  note text not null check (length(btrim(note)) >= 3),
  noted_by uuid not null references public.people(id),
  noted_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- supplier statements and differences
create table public.supplier_statements (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  supplier_id uuid not null references public.suppliers(id),
  period_end date not null,
  balance_kobo bigint not null,                          -- what the supplier says Kanjō owes
  ledger_kobo bigint not null,                           -- what the supplier's ledger said, as of the same day
  note text,
  entered_by uuid not null references public.people(id),
  entered_at timestamptz not null default now()
);

-- Every difference the accountant must explain: a supplier statement or the bank balance that doesn't agree.
create table public.reconciliation_items (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  kind text not null check (kind in ('supplier_statement', 'bank_balance')),
  source_id bigint not null,
  period_end date not null,
  title text not null,
  difference_kobo bigint not null,
  status text not null default 'open' check (status in ('open', 'explained')),
  explanation text,
  explained_by uuid references public.people(id),
  explained_at timestamptz,
  created_at timestamptz not null default now(),
  constraint explained_with_a_note check (status = 'open' or length(btrim(coalesce(explanation, ''))) >= 5)
);

-- ---------------------------------------------------------------- the month
create table public.month_closes (
  outlet_id uuid not null references public.outlets(id),
  month date not null check (extract(day from month) = 1),
  accountant_signed_by uuid references public.people(id),
  accountant_signed_at timestamptz,
  owner_signed_by uuid references public.people(id),
  owner_signed_at timestamptz,
  snapshot_id bigint,
  primary key (outlet_id, month),
  constraint two_people_sign check (owner_signed_by is null or accountant_signed_by is null or owner_signed_by <> accountant_signed_by)
);

create table public.report_snapshots (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  month date not null,
  kind text not null check (kind in ('purchases_sheet')),
  content text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now()
);

create trigger bank_balances_insert_only before update or delete on public.bank_balances for each row execute function public.forbid_edit();
create trigger statement_lines_insert_only before update or delete on public.bank_statement_lines for each row execute function public.forbid_edit();
create trigger clearances_insert_only before update or delete on public.payment_clearances for each row execute function public.forbid_edit();
create trigger line_notes_insert_only before update or delete on public.statement_line_notes for each row execute function public.forbid_edit();
create trigger supplier_statements_insert_only before update or delete on public.supplier_statements for each row execute function public.forbid_edit();
create trigger snapshots_insert_only before update or delete on public.report_snapshots for each row execute function public.forbid_edit();

-- A signed month is closed for good: the journal refuses any entry dated in it. Corrections post to an open month.
create or replace function public.check_month_open() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from public.month_closes m where m.outlet_id = new.outlet_id and m.month = date_trunc('month', new.business_date)::date
             and m.owner_signed_at is not null and m.accountant_signed_at is not null) then
    raise exception '% is signed off; post the correction to an open month as an adjustment', to_char(new.business_date, 'FMMonth YYYY');
  end if;
  return new;
end $$;
create trigger journal_entries_month_open before insert on public.journal_entries for each row execute function public.check_month_open();

-- ---------------------------------------------------------------- helpers
create or replace function public.account_balance(p_outlet uuid, p_account text, p_through date, p_supplier uuid default null) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
  where e.outlet_id = p_outlet and e.business_date <= p_through and l.account_code = p_account
    and (p_supplier is null or l.supplier_id = p_supplier)
$$;

create or replace function public.assert_books_keeper(p_outlet uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.member_has_role(p_outlet, p_by, array['accountant', 'owner']::public.app_role[]) then raise exception 'only the accountant or the owner reconciles'; end if;
end $$;

-- ---------------------------------------------------------------- functions
create or replace function public.record_bank_balance(p_outlet uuid, p_by uuid, p_as_of date, p_balance bigint, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare book bigint; b bigint;
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  if p_as_of > public.business_date_for(public.kanjo_now()) then raise exception 'the balance can''t be for a day still to come'; end if;
  book := public.account_balance(p_outlet, '1020', p_as_of);
  insert into public.bank_balances (outlet_id, as_of, balance_kobo, book_kobo, note, entered_by)
  values (p_outlet, p_as_of, p_balance, book, nullif(btrim(coalesce(p_note, '')), ''), p_by) returning id into b;
  if p_balance <> book then
    insert into public.reconciliation_items (outlet_id, kind, source_id, period_end, title, difference_kobo)
    values (p_outlet, 'bank_balance', b, p_as_of, 'Bank balance on ' || public.day_label(p_as_of), p_balance - book);
  end if;
  return jsonb_build_object('book', book, 'difference', p_balance - book);
end $$;

create or replace function public.add_statement_lines(p_outlet uuid, p_by uuid, p_source text, p_lines jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.assert_books_keeper(p_outlet, p_by);
  if p_source not in ('typed', 'csv') then raise exception 'unknown source %', p_source; end if;
  insert into public.bank_statement_lines (outlet_id, line_date, description, amount_kobo, reference, source, entered_by)
  select p_outlet, (x->>'date')::date, btrim(x->>'description'), (x->>'amount_kobo')::bigint, coalesce(btrim(x->>'reference'), ''), p_source, p_by
  from jsonb_array_elements(p_lines) x
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- An outgoing line that is a supplier payment, to the naira: the payment is cleared.
create or replace function public.match_statement_line(p_line bigint, p_payment bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare l public.bank_statement_lines%rowtype; d public.documents%rowtype;
begin
  select * into l from public.bank_statement_lines where id = p_line;
  select * into d from public.documents where id = p_payment;
  if l.id is null or d.id is null or d.outlet_id <> l.outlet_id then raise exception 'pick the line and the payment again'; end if;
  perform public.assert_books_keeper(l.outlet_id, p_by);
  if d.doc_type <> 'payment' or d.status <> 'posted' or d.method <> 'bank' then raise exception 'only a bank payment in the books can be matched'; end if;
  if -l.amount_kobo <> d.amount_kobo then raise exception 'the line is % but the payment is %', public.naira(-l.amount_kobo), public.naira(d.amount_kobo); end if;
  if exists (select 1 from public.payment_clearances where payment_id = d.id) then raise exception 'this payment is already cleared'; end if;
  if exists (select 1 from public.payment_clearances where statement_line_id = l.id) or exists (select 1 from public.statement_line_notes where statement_line_id = l.id) then
    raise exception 'this line is already matched or explained';
  end if;
  insert into public.payment_clearances (payment_id, statement_line_id, cleared_by) values (d.id, l.id, p_by);
end $$;

create or replace function public.note_statement_line(p_line bigint, p_by uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare l public.bank_statement_lines%rowtype;
begin
  select * into l from public.bank_statement_lines where id = p_line;
  if not found then raise exception 'no such line'; end if;
  perform public.assert_books_keeper(l.outlet_id, p_by);
  if exists (select 1 from public.payment_clearances where statement_line_id = l.id) or exists (select 1 from public.statement_line_notes where statement_line_id = l.id) then
    raise exception 'this line is already matched or explained';
  end if;
  insert into public.statement_line_notes (statement_line_id, note, noted_by) values (l.id, btrim(coalesce(p_note, '')), p_by);
end $$;

-- A supplier's statement against the supplier's ledger on the same day. A difference waits for the accountant.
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
      'The statement says ' || public.naira(p_balance) || ', the ledger ' || public.naira(ledger) || '. The accountant explains it.', '/reconcile/statements', p_by);
  end if;
  return jsonb_build_object('ledger', ledger, 'difference', p_balance - ledger);
end $$;

create or replace function public.explain_item(p_item bigint, p_by uuid, p_explanation text) returns void
language plpgsql security definer set search_path = public as $$
declare r public.reconciliation_items%rowtype;
begin
  select * into r from public.reconciliation_items where id = p_item for update;
  if not found or r.status <> 'open' then raise exception 'this difference is already explained'; end if;
  perform public.assert_books_keeper(r.outlet_id, p_by);
  if length(btrim(coalesce(p_explanation, ''))) < 5 then raise exception 'say what caused the difference'; end if;
  update public.reconciliation_items set status = 'explained', explanation = btrim(p_explanation), explained_by = p_by, explained_at = public.kanjo_now() where id = r.id;
end $$;

-- What must be true before a month is signed: it has ended, every day in it is closed, no bill from it waits, and every
-- difference found for it is explained.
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
$$;

-- The accountant signs first, with the month's purchases sheet frozen and fingerprinted; then the owner. Two people, always.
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
      'The owner signed after the accountant. Only an adjustment in an open month changes it now.', '/reconcile/month?month=' || to_char(p_month, 'YYYY-MM'), p_by);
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

-- ---------------------------------------------------------------- who sees what
alter table public.bank_balances enable row level security;
alter table public.bank_statement_lines enable row level security;
alter table public.payment_clearances enable row level security;
alter table public.statement_line_notes enable row level security;
alter table public.supplier_statements enable row level security;
alter table public.reconciliation_items enable row level security;
alter table public.month_closes enable row level security;
alter table public.report_snapshots enable row level security;
create policy bank_balances_books on public.bank_balances for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy statement_lines_books on public.bank_statement_lines for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy clearances_follow on public.payment_clearances for select to authenticated using (exists (select 1 from public.documents d where d.id = payment_id));
create policy line_notes_follow on public.statement_line_notes for select to authenticated using (exists (select 1 from public.bank_statement_lines l where l.id = statement_line_id));
create policy supplier_statements_books on public.supplier_statements for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy recon_items_books on public.reconciliation_items for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy month_closes_managers on public.month_closes for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant', 'gm']::public.app_role[]));
create policy snapshots_books on public.report_snapshots for select to authenticated using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));

revoke all on public.bank_balances, public.bank_statement_lines, public.payment_clearances, public.statement_line_notes, public.supplier_statements,
  public.reconciliation_items, public.month_closes, public.report_snapshots from anon, authenticated;
grant select on public.bank_balances, public.bank_statement_lines, public.payment_clearances, public.statement_line_notes, public.supplier_statements,
  public.reconciliation_items, public.month_closes, public.report_snapshots to authenticated;
grant all on public.bank_balances, public.bank_statement_lines, public.payment_clearances, public.statement_line_notes, public.supplier_statements,
  public.reconciliation_items, public.month_closes, public.report_snapshots to service_role;
grant usage on all sequences in schema public to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.account_balance(uuid, text, date, uuid)', 'public.assert_books_keeper(uuid, uuid)',
    'public.record_bank_balance(uuid, uuid, date, bigint, text)', 'public.add_statement_lines(uuid, uuid, text, jsonb)',
    'public.match_statement_line(bigint, bigint, uuid)', 'public.note_statement_line(bigint, uuid, text)',
    'public.record_supplier_statement(uuid, uuid, uuid, date, bigint, text)', 'public.explain_item(bigint, uuid, text)',
    'public.month_gates(uuid, date)', 'public.sign_month(uuid, date, uuid, text, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
