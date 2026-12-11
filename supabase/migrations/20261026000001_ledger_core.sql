-- Kanjō, Phase 1: ledger core.
-- The database is the last line of defence: every rule below holds even if application code is wrong.
-- Money is bigint kobo. Business dates are local business days.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create type public.app_role as enum ('staff', 'gm', 'owner', 'accountant');
create type public.day_state as enum ('open', 'shift_closed', 'locked', 'final');

-- ---------------------------------------------------------------- people, outlets, suppliers
create table public.outlets (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);

create table public.people (
  id uuid primary key,                 -- equals auth.users.id for app sign-in
  display_name text not null,
  slack_user_id text unique,           -- Slack identity, matched on every message
  created_at timestamptz not null default now()
);

create table public.memberships (
  person_id uuid not null references public.people(id),
  outlet_id uuid not null references public.outlets(id),
  role public.app_role not null,
  duties text[] not null default '{}', -- e.g. {receiving}, {ordering}
  active_from date not null default current_date,
  active_to date,                      -- set when someone leaves; access ends the same day
  primary key (person_id, outlet_id, role)
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.outlets(id),
  name text not null,
  active boolean not null default true,
  unique (outlet_id, name)
);

create table public.accounts (
  code text primary key,
  name text not null,
  kind text not null check (kind in ('asset','liability','equity','revenue','contra_revenue','cost_of_sales','expense')),
  needs_supplier boolean not null default false
);

insert into public.accounts (code, name, kind, needs_supplier) values
  ('1000','Cash on hand','asset',false), ('1010','Card clearing','asset',false), ('1020','Bank','asset',false),
  ('1100','Guest credit','asset',false), ('1200','Inventory at cost','asset',false), ('1300','VAT receivable','asset',false),
  ('1400','Supplier advances','asset',true), ('2000','Accounts payable','liability',true), ('2100','VAT payable','liability',false),
  ('2200','Accrued expenses','liability',false), ('2300','Taxes and service charge','liability',false),
  ('3000','Owner capital','equity',false), ('3900','Retained earnings','equity',false),
  ('4000','Food and beverage sales','revenue',false), ('4100','Service charge income','revenue',false),
  ('4900','Sales discounts','contra_revenue',false), ('5000','Purchases','cost_of_sales',false),
  ('5100','Stock change','cost_of_sales',false), ('5200','Waste and spoilage','cost_of_sales',false),
  ('6100','Utilities, gas and fuel','expense',false), ('6200','Salaries and wages','expense',false),
  ('6300','Repairs and maintenance','expense',false), ('6400','Rent','expense',false), ('6500','Marketing','expense',false),
  ('6600','Transport and logistics','expense',false), ('6700','Bank and card charges','expense',false),
  ('6800','Other operating','expense',false), ('6900','Cash over and short','expense',false);

-- ---------------------------------------------------------------- business days
create table public.business_days (
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  state public.day_state not null default 'open',
  closed_by uuid references public.people(id),
  closed_at timestamptz,
  unlocked_until timestamptz,
  unlock_reason text,
  primary key (outlet_id, business_date)
);

-- ---------------------------------------------------------------- the journal (insert-only)
create table public.journal_entries (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  business_date date not null,
  entry_type text not null check (entry_type in ('opening','purchase','credit_note','payment','advance','cost','sales','settlement','cash_count','adjustment','reversal')),
  memo text not null,
  idempotency_key text not null unique,
  rule_version text not null,
  reverses_entry_id bigint references public.journal_entries(id),
  linked_business_date date,           -- a late entry posted to today points back to the day it belongs to
  posted_by uuid references public.people(id),
  posted_at timestamptz not null default now(),
  prev_hash text,
  hash text not null
);

create table public.journal_lines (
  id bigint generated always as identity primary key,
  entry_id bigint not null references public.journal_entries(id),
  account_code text not null references public.accounts(code),
  supplier_id uuid references public.suppliers(id),
  debit_kobo bigint not null default 0 check (debit_kobo >= 0),
  credit_kobo bigint not null default 0 check (credit_kobo >= 0),
  constraint one_sided check ((debit_kobo = 0) <> (credit_kobo = 0))
);
create index journal_lines_entry on public.journal_lines (entry_id);
create index journal_lines_account_supplier on public.journal_lines (account_code, supplier_id);
create index journal_entries_outlet_date on public.journal_entries (outlet_id, business_date);

-- ---------------------------------------------------------------- approvals, audit, inbound
create table public.adjustment_requests (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  proposed_by uuid not null references public.people(id),
  approved_by uuid references public.people(id),
  reason text not null check (length(trim(reason)) > 0),
  created_at timestamptz not null default now(),
  approved_at timestamptz,
  constraint proposer_cannot_approve check (approved_by is null or approved_by <> proposed_by)
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  detail jsonb not null default '{}'
);

create table public.slack_events (       -- each Slack event id is stored once; resends stop here
  event_id text primary key,
  received_at timestamptz not null default now(),
  payload jsonb not null
);

create table public.inbound_emails (     -- the POS day-end report only
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  sender text not null,
  subject text,
  sha256 text not null unique,
  raw jsonb not null
);

create table public.connection_tests (   -- Phase 0: proves app form -> database -> reply
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  source text not null check (source in ('slack','app','email','cron','claude')),
  note text
);

-- ---------------------------------------------------------------- clock and day rules
-- kanjo_now() is now(), unless a test session sets kanjo.test_clock. Production never sets it.
create or replace function public.kanjo_now() returns timestamptz
language sql stable as $$
  select coalesce(nullif(current_setting('kanjo.test_clock', true), '')::timestamptz, now())
$$;

-- A business day locks at 11:00 local time the next morning.
create or replace function public.lock_instant(p_date date) returns timestamptz
language sql stable as $$
  select ((p_date + 1)::timestamp + time '11:00') at time zone 'Asia/Kolkata'
$$;

create or replace function public.day_accepts_entries(p_outlet uuid, p_date date) returns boolean
language plpgsql stable as $$
declare d public.business_days%rowtype; t timestamptz := public.kanjo_now();
begin
  select * into d from public.business_days where outlet_id = p_outlet and business_date = p_date;
  if found and d.unlocked_until is not null and t < d.unlocked_until then return true; end if;
  if found and d.state in ('locked', 'final') then return false; end if;
  return t < public.lock_instant(p_date);
end $$;

-- ---------------------------------------------------------------- guards
create or replace function public.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'ledger is append-only: % on % refused; post a reversal instead', tg_op, tg_table_name;
end $$;

create trigger journal_entries_append_only before update or delete on public.journal_entries
  for each row execute function public.forbid_change();
create trigger journal_lines_append_only before update or delete on public.journal_lines
  for each row execute function public.forbid_change();
create trigger journal_entries_no_truncate before truncate on public.journal_entries
  for each statement execute function public.forbid_change();
create trigger journal_lines_no_truncate before truncate on public.journal_lines
  for each statement execute function public.forbid_change();

create or replace function public.check_entry_day() returns trigger
language plpgsql as $$
begin
  if not public.day_accepts_entries(new.outlet_id, new.business_date) then
    raise exception 'business day % is locked; post to today and link it to %', new.business_date, new.business_date;
  end if;
  return new;
end $$;
create trigger journal_entries_day_open before insert on public.journal_entries
  for each row execute function public.check_entry_day();

create or replace function public.check_line() returns trigger
language plpgsql as $$
declare a public.accounts%rowtype; e_outlet uuid; s_outlet uuid; owed bigint;
begin
  select * into a from public.accounts where code = new.account_code;
  if a.needs_supplier and new.supplier_id is null then
    raise exception 'account % needs a supplier on every line', new.account_code;
  end if;
  if not a.needs_supplier and new.supplier_id is not null then
    raise exception 'account % does not take a supplier', new.account_code;
  end if;
  if new.supplier_id is not null then
    select outlet_id into e_outlet from public.journal_entries where id = new.entry_id;
    select outlet_id into s_outlet from public.suppliers where id = new.supplier_id;
    if s_outlet <> e_outlet then raise exception 'supplier belongs to another outlet'; end if;
  end if;
  if new.account_code = '2000' and new.debit_kobo > 0 then
    select coalesce(sum(credit_kobo - debit_kobo), 0) into owed
      from public.journal_lines where account_code = '2000' and supplier_id = new.supplier_id;
    if new.debit_kobo > owed then
      raise exception 'payable for this supplier is % kobo; % kobo would overpay (the owner must authorise an advance)', owed, new.debit_kobo;
    end if;
  end if;
  return new;
end $$;
create trigger journal_lines_check before insert on public.journal_lines
  for each row execute function public.check_line();

-- Backstop for any insert path: checked at commit, after all lines are in.
create or replace function public.check_entry_balanced() returns trigger
language plpgsql as $$
declare dr bigint; cr bigint; n int; eid bigint;
begin
  if tg_table_name = 'journal_entries' then eid := new.id; else eid := new.entry_id; end if;
  select coalesce(sum(debit_kobo), 0), coalesce(sum(credit_kobo), 0), count(*) into dr, cr, n
    from public.journal_lines where entry_id = eid;
  if n < 2 or dr <> cr then
    raise exception 'journal entry % does not balance (debits %, credits %, % lines)', eid, dr, cr, n;
  end if;
  return null;
end $$;
create constraint trigger journal_entries_balanced after insert on public.journal_entries
  deferrable initially deferred for each row execute function public.check_entry_balanced();
create constraint trigger journal_lines_balanced after insert on public.journal_lines
  deferrable initially deferred for each row execute function public.check_entry_balanced();

create or replace function public.check_day_transition() returns trigger
language plpgsql as $$
declare o int; n int;
begin
  o := array_position(array['open','shift_closed','locked','final']::public.day_state[], old.state);
  n := array_position(array['open','shift_closed','locked','final']::public.day_state[], new.state);
  if n < o then raise exception 'a day only moves forward (% to % refused)', old.state, new.state; end if;
  return new;
end $$;
create trigger business_days_forward before update on public.business_days
  for each row execute function public.check_day_transition();

-- ---------------------------------------------------------------- the only way to post
create or replace function public.entry_canonical(p_outlet uuid, p_date date, p_type text, p_memo text, p_key text, p_rule text, p_reverses bigint, p_lines text)
returns text language sql immutable as $$
  select concat_ws('|', p_outlet::text, p_date::text, p_type, p_memo, p_key, p_rule, coalesce(p_reverses::text, ''), p_lines)
$$;

create or replace function public.post_entry(
  p_outlet uuid, p_business_date date, p_type text, p_memo text, p_idempotency_key text,
  p_lines jsonb, p_rule_version text, p_posted_by uuid default null,
  p_reverses bigint default null, p_linked_date date default null)
returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare existing bigint; prev text; new_id bigint; lines_text text; h text; l jsonb; dr bigint; cr bigint;
begin
  perform pg_advisory_xact_lock(hashtext(p_outlet::text));          -- one poster per outlet at a time
  select id into existing from public.journal_entries where idempotency_key = p_idempotency_key;
  if found then return existing; end if;                              -- same request twice, same result

  select coalesce(sum(coalesce((x->>'debit')::bigint, 0)), 0), coalesce(sum(coalesce((x->>'credit')::bigint, 0)), 0)
    into dr, cr from jsonb_array_elements(p_lines) x;
  if jsonb_array_length(p_lines) < 2 or dr <> cr then
    raise exception 'journal entry does not balance (debits %, credits %)', dr, cr;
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

-- Recomputes the seal for an outlet. Returns the first entry whose seal does not match, or null when intact.
create or replace function public.verify_chain(p_outlet uuid) returns bigint
language plpgsql stable security definer set search_path = public, extensions as $$
declare r record; prev text := null; lines_text text; h text;
begin
  for r in select * from public.journal_entries where outlet_id = p_outlet order by id loop
    select string_agg(concat_ws(':', account_code, coalesce(supplier_id::text, ''), debit_kobo::text, credit_kobo::text), ',' order by id)
      into lines_text from public.journal_lines where entry_id = r.id;
    h := encode(extensions.digest(coalesce(prev, '') || public.entry_canonical(r.outlet_id, r.business_date, r.entry_type, r.memo, r.idempotency_key, r.rule_version, r.reverses_entry_id, lines_text), 'sha256'), 'hex');
    if h <> r.hash or coalesce(r.prev_hash, '') <> coalesce(prev, '') then return r.id; end if;
    prev := r.hash;
  end loop;
  return null;
end $$;

create or replace function public.close_day(p_outlet uuid, p_date date, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.outlet_id = p_outlet
                 and m.role in ('gm', 'owner') and (m.active_to is null or m.active_to >= current_date)) then
    raise exception 'only the GM or the owner can close a day';
  end if;
  insert into public.business_days (outlet_id, business_date, state, closed_by, closed_at)
  values (p_outlet, p_date, 'shift_closed', p_by, public.kanjo_now())
  on conflict (outlet_id, business_date) do update set state = 'shift_closed', closed_by = excluded.closed_by, closed_at = excluded.closed_at
    where public.business_days.state = 'open';
end $$;

create or replace function public.unlock_day(p_outlet uuid, p_date date, p_by uuid, p_reason text, p_minutes int default 60) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.outlet_id = p_outlet
                 and m.role = 'owner' and (m.active_to is null or m.active_to >= current_date)) then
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

-- ---------------------------------------------------------------- who sees what (row-level security)
create or replace function public.has_role(p_outlet uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    where m.person_id = auth.uid() and m.outlet_id = p_outlet and m.role = any (p_roles)
      and m.active_from <= current_date and (m.active_to is null or m.active_to >= current_date))
$$;

alter table public.outlets enable row level security;
alter table public.people enable row level security;
alter table public.memberships enable row level security;
alter table public.suppliers enable row level security;
alter table public.accounts enable row level security;
alter table public.business_days enable row level security;
alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;
alter table public.adjustment_requests enable row level security;
alter table public.audit_log enable row level security;
alter table public.slack_events enable row level security;
alter table public.inbound_emails enable row level security;
alter table public.connection_tests enable row level security;

create policy outlets_members on public.outlets for select to authenticated
  using (public.has_role(id, array['staff','gm','owner','accountant']::public.app_role[]));
create policy people_self on public.people for select to authenticated using (id = auth.uid());
create policy memberships_self on public.memberships for select to authenticated using (person_id = auth.uid());
create policy suppliers_members on public.suppliers for select to authenticated
  using (public.has_role(outlet_id, array['staff','gm','owner','accountant']::public.app_role[]));
create policy accounts_all on public.accounts for select to authenticated using (true);
create policy days_managers on public.business_days for select to authenticated
  using (public.has_role(outlet_id, array['gm','owner','accountant']::public.app_role[]));

-- The owner and the accountant see the whole journal; the GM sees purchases, sales and cash counts for the outlet;
-- staff see only the bills they posted. Nobody below the owner sees salaries, payments or profit.
create policy journal_owner_accountant on public.journal_entries for select to authenticated
  using (public.has_role(outlet_id, array['owner','accountant']::public.app_role[]));
create policy journal_gm on public.journal_entries for select to authenticated
  using (public.has_role(outlet_id, array['gm']::public.app_role[]) and entry_type in ('purchase','credit_note','sales','cash_count'));
create policy journal_staff_own on public.journal_entries for select to authenticated
  using (posted_by = auth.uid() and entry_type = 'purchase' and public.has_role(outlet_id, array['staff']::public.app_role[]));
create policy lines_follow_entry on public.journal_lines for select to authenticated
  using (exists (select 1 from public.journal_entries e where e.id = entry_id));
create policy adjustments_owner_accountant on public.adjustment_requests for select to authenticated
  using (public.has_role(outlet_id, array['owner','accountant']::public.app_role[]));
-- audit_log, slack_events, inbound_emails, connection_tests: no policies, server only.

-- Totals are only shown to people allowed to see all of their parts, so nobody sees a misleading partial total.
create view public.supplier_balances as
select s.outlet_id, s.id as supplier_id, s.name,
       coalesce(sum(l.credit_kobo - l.debit_kobo) filter (where l.account_code = '2000'), 0)::bigint as owed_kobo
from public.suppliers s
left join public.journal_lines l on l.supplier_id = s.id
where public.has_role(s.outlet_id, array['owner','accountant']::public.app_role[])
group by s.outlet_id, s.id, s.name;

create view public.trial_balance as
select e.outlet_id, l.account_code, a.name, sum(l.debit_kobo)::bigint as debit_kobo, sum(l.credit_kobo)::bigint as credit_kobo
from public.journal_lines l
join public.journal_entries e on e.id = l.entry_id
join public.accounts a on a.code = l.account_code
where public.has_role(e.outlet_id, array['owner','accountant']::public.app_role[])
group by e.outlet_id, l.account_code, a.name;

-- ---------------------------------------------------------------- privileges
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
revoke execute on function public.post_entry(uuid, date, text, text, text, jsonb, text, uuid, bigint, date) from public, anon, authenticated;
revoke execute on function public.close_day(uuid, date, uuid) from public, anon, authenticated;
revoke execute on function public.unlock_day(uuid, date, uuid, text, int) from public, anon, authenticated;
revoke execute on function public.verify_chain(uuid) from public, anon, authenticated;
grant execute on function public.post_entry(uuid, date, text, text, text, jsonb, text, uuid, bigint, date) to service_role;
grant execute on function public.close_day(uuid, date, uuid) to service_role;
grant execute on function public.unlock_day(uuid, date, uuid, text, int) to service_role;
grant execute on function public.verify_chain(uuid) to service_role;
