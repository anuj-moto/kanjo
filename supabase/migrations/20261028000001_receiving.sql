-- Kanjō, app phase 1: receiving.
-- A bill becomes a document with its photos, Claude's readings, the checks it was given and, when a check stops it,
-- an exception that someone other than its author clears. The journal is untouched: a document posts through post_entry,
-- so the seal, the 11:00 lock and idempotency hold exactly as before.

create type public.doc_type as enum ('bill', 'credit_note', 'payment', 'cost', 'sales_day', 'cash_count', 'settlement', 'stock_count', 'adjustment');
create type public.doc_status as enum ('draft', 'exception', 'posted', 'rejected', 'reversed');

-- ---------------------------------------------------------------- limits, versioned; every check run cites one
create table public.policies (
  version text primary key,
  body jsonb not null,
  signed_by uuid[] not null default '{}',
  effective_from date not null default current_date,
  created_at timestamptz not null default now()
);
insert into public.policies (version, body) values ('policy-1.0', jsonb_build_object(
  'unitPriceTolerancePct', 10, 'ownerApprovalPricePct', 15, 'orderTotalTolerancePct', 5, 'noOrderLimit', 10000000,
  'maxBillAgeDays', 7, 'lineRounding', 100, 'cashTolerance', 500000, 'cashGmLimit', 2000000,
  'duplicateWindowMinutes', 10, 'cutoffHour', 6, 'lockHour', 11));

-- ---------------------------------------------------------------- documents: what was handed in, and where it stands
create table public.documents (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  doc_type public.doc_type not null,
  doc_key text not null unique,            -- the one-time key the phone made; a resend finds the same document
  status public.doc_status not null default 'draft',
  business_date date,
  supplier_id uuid references public.suppliers(id),
  printed_supplier text,                   -- the name as the bill prints it
  invoice_no text,
  no_invoice_no boolean not null default false,
  bill_date date,
  mode text check (mode in ('credit', 'cash')),
  blind_total_kobo bigint check (blind_total_kobo > 0),   -- typed from the paper before any reading is shown; set once
  blind_total_at timestamptz,
  amount_kobo bigint check (amount_kobo > 0),
  revision int not null default 0,
  reader text not null default 'off' check (reader in ('on', 'off', 'failed')),
  duplicate_override boolean not null default false,
  self_approved boolean not null default false,  -- The owner cleared their own bill; listed for the accountant
  created_by uuid not null references public.people(id),
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  entry_id bigint unique references public.journal_entries(id),
  reverses_document_id bigint references public.documents(id)
);
create index documents_outlet_status on public.documents (outlet_id, status);
create index documents_created_by on public.documents (created_by);
-- One live bill per supplier and invoice number. A rejected bill can be entered again; the owner's override is the only way past.
create unique index documents_one_live_invoice on public.documents (outlet_id, supplier_id, upper(invoice_no))
  where doc_type = 'bill' and status in ('posted', 'exception') and invoice_no is not null and not duplicate_override;

create table public.document_lines (
  document_id bigint not null references public.documents(id),
  revision int not null,                   -- a fix writes a new revision; earlier ones stay
  line_no int not null,
  item text not null,
  item_key text not null,
  qty_milli bigint not null check (qty_milli > 0),   -- whole thousandths: 4.5 kg is 4500
  unit_price_kobo bigint not null check (unit_price_kobo >= 0),
  amount_kobo bigint not null check (amount_kobo >= 0),
  source text not null check (source in ('read', 'typed', 'fixed')),
  primary key (document_id, revision, line_no)
);

-- ---------------------------------------------------------------- evidence and what Claude read off it
create table public.evidence (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  document_id bigint not null references public.documents(id),
  kind text not null check (kind in ('bill_photo', 'goods_photo', 'slip_photo', 'email', 'message')),
  storage_path text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  mime text not null,
  bytes int not null check (bytes > 0),
  uploaded_by uuid not null references public.people(id),
  uploaded_at timestamptz not null default now(),
  unique (outlet_id, sha256)               -- the same photo can't stand behind two bills
);
create index evidence_document on public.evidence (document_id);

create table public.extractions (
  id bigint generated always as identity primary key,
  evidence_id bigint not null references public.evidence(id),
  task text not null,                      -- bill_read, later order_parse, cost_classify, settlement_read
  read_no smallint not null check (read_no in (1, 2)),
  model text not null,
  prompt_version text not null,
  schema_version text not null,
  outcome text not null check (outcome in ('ok', 'refused', 'truncated', 'invalid')),
  fields jsonb,
  usage jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (evidence_id, task, read_no, prompt_version)   -- a stored reading is reused, never bought twice
);

create table public.check_runs (
  id bigint generated always as identity primary key,
  document_id bigint not null references public.documents(id),
  run_no int not null,
  revision int not null,
  code text not null check (code in ('C', 'A', 'P', 'D')),
  name text not null,
  ok boolean not null,
  detail text,
  verdict text not null check (verdict in ('post', 'exception', 'owner', 'question', 'blocked')),
  flags text[] not null default '{}',
  rule_version text not null,
  policy_version text not null references public.policies(version),
  run_by uuid not null references public.people(id),
  at timestamptz not null default now(),
  unique (document_id, run_no, code)
);

-- ---------------------------------------------------------------- exceptions: a stopped bill and who clears it
create table public.exceptions (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  document_id bigint not null references public.documents(id),
  kind text not null,
  reasons text[] not null default '{}',
  assigned_role public.app_role not null check (assigned_role in ('gm', 'owner')),
  status text not null default 'open' check (status in ('open', 'resolved', 'rejected')),
  opened_by uuid not null references public.people(id),
  opened_at timestamptz not null default now(),
  escalated_by uuid references public.people(id),
  escalated_at timestamptz,
  resolved_by uuid references public.people(id),
  resolved_at timestamptz,
  resolution text check (resolution in ('fixed', 'accepted', 'approved', 'rejected')),
  note text,
  self_approved boolean not null default false,
  constraint resolver_is_not_creator check (resolved_by is null or resolved_by <> opened_by or self_approved),
  constraint judged_with_a_note check (resolution is null or resolution in ('fixed', 'approved') or length(btrim(coalesce(note, ''))) > 0)
);
create unique index exceptions_one_open on public.exceptions (document_id) where status = 'open';
create index exceptions_outlet_open on public.exceptions (outlet_id) where status = 'open';

create table public.supplier_aliases (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  supplier_id uuid not null references public.suppliers(id),
  alias text not null,
  alias_key text generated always as (btrim(regexp_replace(lower(alias), '[^a-z0-9]+', ' ', 'g'))) stored,  -- core itemKey()
  created_by uuid references public.people(id),
  created_at timestamptz not null default now(),
  unique (outlet_id, alias_key)
);

-- The last approved price of each item from each supplier: what the price check compares against. Server only.
create view public.last_unit_prices as
select distinct on (d.outlet_id, d.supplier_id, l.item_key)
       d.outlet_id, d.supplier_id, l.item_key, l.item, l.unit_price_kobo, d.id as document_id, d.business_date
from public.documents d
join public.document_lines l on l.document_id = d.id and l.revision = d.revision
where d.doc_type = 'bill' and d.status = 'posted'
order by d.outlet_id, d.supplier_id, l.item_key, d.business_date desc, d.id desc;

-- ---------------------------------------------------------------- guards
create or replace function public.forbid_edit() returns trigger
language plpgsql as $$
begin
  raise exception '% rows are kept as written: % refused', tg_table_name, tg_op;
end $$;
create trigger evidence_insert_only before update or delete on public.evidence for each row execute function public.forbid_edit();
create trigger extractions_insert_only before update or delete on public.extractions for each row execute function public.forbid_edit();
create trigger document_lines_insert_only before update or delete on public.document_lines for each row execute function public.forbid_edit();
create trigger check_runs_insert_only before update or delete on public.check_runs for each row execute function public.forbid_edit();
create trigger evidence_no_truncate before truncate on public.evidence for each statement execute function public.forbid_edit();
create trigger extractions_no_truncate before truncate on public.extractions for each statement execute function public.forbid_edit();
create trigger document_lines_no_truncate before truncate on public.document_lines for each statement execute function public.forbid_edit();
create trigger check_runs_no_truncate before truncate on public.check_runs for each statement execute function public.forbid_edit();
create trigger documents_no_truncate before truncate on public.documents for each statement execute function public.forbid_edit();
create trigger exceptions_no_truncate before truncate on public.exceptions for each statement execute function public.forbid_edit();

-- Documents and exceptions change only inside the functions below, which raise a flag for their own transaction.
create or replace function public.guard_documents() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then
    raise exception 'documents change only through their database functions';
  end if;
  if tg_op = 'DELETE' then raise exception 'documents are never deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.outlet_id <> old.outlet_id or new.doc_key <> old.doc_key or new.created_by <> old.created_by or new.doc_type <> old.doc_type then
      raise exception 'a document keeps its outlet, key, type and author';
    end if;
    if old.blind_total_kobo is not null and new.blind_total_kobo is distinct from old.blind_total_kobo then
      raise exception 'the total typed from the paper is set once';
    end if;
    if old.status in ('posted', 'rejected', 'reversed') and not (old.status = 'posted' and new.status = 'reversed') then
      raise exception 'a % document is frozen', old.status;
    end if;
    if new.status <> old.status and old.status::text || '>' || new.status::text not in
       ('draft>exception', 'draft>posted', 'draft>rejected', 'exception>posted', 'exception>rejected', 'posted>reversed') then
      raise exception 'a document moves from % to %: refused', old.status, new.status;
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger documents_guard before insert or update or delete on public.documents for each row execute function public.guard_documents();

create or replace function public.guard_exceptions() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then
    raise exception 'exceptions change only through their database functions';
  end if;
  if tg_op = 'DELETE' then raise exception 'exceptions are never deleted'; end if;
  return coalesce(new, old);
end $$;
create trigger exceptions_guard before insert or update or delete on public.exceptions for each row execute function public.guard_exceptions();

-- ---------------------------------------------------------------- who may do what, asked for a named person
create or replace function public.member_has_role(p_outlet uuid, p_person uuid, p_roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    where m.person_id = p_person and m.outlet_id = p_outlet and m.role = any (p_roles)
      and m.active_from <= current_date and (m.active_to is null or m.active_to >= current_date))
$$;

create or replace function public.can_receive(p_outlet uuid, p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    where m.person_id = p_person and m.outlet_id = p_outlet
      and m.active_from <= current_date and (m.active_to is null or m.active_to >= current_date)
      and (m.role in ('gm', 'owner') or (m.role = 'staff' and 'receiving' = any (m.duties))))
$$;

-- Before 06:00 local time an entry still belongs to the night before (core businessDateFor).
create or replace function public.business_date_for(p_at timestamptz) returns date
language sql stable as $$
  select case when extract(hour from p_at at time zone 'Asia/Kolkata') < 6
              then (p_at at time zone 'Asia/Kolkata')::date - 1
              else (p_at at time zone 'Asia/Kolkata')::date end
$$;

-- ---------------------------------------------------------------- receiving, step by step
create or replace function public.record_evidence(p_outlet uuid, p_by uuid, p_doc_key text, p_kind text,
  p_path text, p_sha256 text, p_mime text, p_bytes int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype; e public.evidence%rowtype;
begin
  if not public.can_receive(p_outlet, p_by) then raise exception 'this person can''t receive bills at this outlet'; end if;
  if p_kind not in ('bill_photo', 'goods_photo') then raise exception 'a bill takes a bill photo and a goods photo'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.documents (outlet_id, doc_type, doc_key, created_by) values (p_outlet, 'bill', p_doc_key, p_by)
    on conflict (doc_key) do nothing;
  select * into d from public.documents where doc_key = p_doc_key for update;
  if d.created_by <> p_by or d.outlet_id <> p_outlet then raise exception 'this bill belongs to someone else'; end if;
  if d.status <> 'draft' then raise exception 'this bill was already sent; start a new one'; end if;
  select * into e from public.evidence where outlet_id = p_outlet and sha256 = p_sha256;
  if found then
    if e.document_id <> d.id then raise exception 'this photo is already on bill %', e.document_id; end if;
    if e.kind <> p_kind then raise exception 'take a separate photo of the goods'; end if;
  else
    insert into public.evidence (outlet_id, document_id, kind, storage_path, sha256, mime, bytes, uploaded_by)
    values (p_outlet, d.id, p_kind, p_path, p_sha256, p_mime, p_bytes, p_by) returning * into e;
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('document_id', d.id, 'evidence_id', e.id);
end $$;

create or replace function public.record_extraction(p_evidence bigint, p_task text, p_read_no int, p_model text,
  p_prompt text, p_schema text, p_outcome text, p_fields jsonb, p_usage jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare x bigint;
begin
  insert into public.extractions (evidence_id, task, read_no, model, prompt_version, schema_version, outcome, fields, usage)
  values (p_evidence, p_task, p_read_no, p_model, p_prompt, p_schema, p_outcome, p_fields, coalesce(p_usage, '{}'))
  on conflict (evidence_id, task, read_no, prompt_version) do nothing
  returning id into x;
  if x is null then
    select id into x from public.extractions
    where evidence_id = p_evidence and task = p_task and read_no = p_read_no and prompt_version = p_prompt;
  end if;
  return x;
end $$;

-- The blind total: typed from the paper by whoever enters the bill, before any reading is shown to them, and never changed.
create or replace function public.record_blind_total(p_document bigint, p_by uuid, p_total bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d public.documents%rowtype;
begin
  select * into d from public.documents where id = p_document for update;
  if not found then raise exception 'no such bill'; end if;
  if d.created_by <> p_by then raise exception 'only whoever is entering the bill types its total'; end if;
  if d.status <> 'draft' then raise exception 'this bill was already sent'; end if;
  if p_total is null or p_total <= 0 then raise exception 'a total must be more than zero'; end if;
  if d.blind_total_kobo is not null then
    if d.blind_total_kobo = p_total then return; end if;
    raise exception 'the total was already typed as % kobo; it can''t change once the reading is shown', d.blind_total_kobo;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.documents set blind_total_kobo = p_total, blind_total_at = public.kanjo_now() where id = d.id;
  perform set_config('kanjo.writer', '', true);
end $$;

create or replace function public.record_checks(p_document bigint, p_run int, p_revision int, p_checks jsonb, p_verdict text,
  p_flags text[], p_rule text, p_policy text, p_by uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.check_runs (document_id, run_no, revision, code, name, ok, detail, verdict, flags, rule_version, policy_version, run_by)
  select p_document, p_run, p_revision, c->>'code', c->>'name', (c->>'ok')::boolean, nullif(c->>'detail', ''),
         p_verdict, coalesce(p_flags, '{}'), p_rule, p_policy, p_by
  from jsonb_array_elements(p_checks) c
$$;

-- Posts a bill's purchase through post_entry. The entry is built by the code's posting rules; this re-asserts it is
-- exactly the document: Purchases debited, and the supplier's payable (credit) or cash (cash) credited, both its amount.
-- A day already locked takes the entry on today, linked back to the day it belongs to.
create or replace function public.post_document(p_document bigint, p_entry jsonb) returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; lines jsonb := p_entry->'lines'; target date; linked date; eid bigint;
begin
  select * into d from public.documents where id = p_document;
  if jsonb_typeof(lines) <> 'array' or jsonb_array_length(lines) <> 2
     or not exists (select 1 from jsonb_array_elements(lines) x
                    where x->>'account' = '5000' and (x->>'debit')::bigint = d.amount_kobo and coalesce((x->>'credit')::bigint, 0) = 0)
     or not exists (select 1 from jsonb_array_elements(lines) x
                    where coalesce((x->>'debit')::bigint, 0) = 0 and (x->>'credit')::bigint = d.amount_kobo
                      and case d.mode when 'credit' then x->>'account' = '2000' and (x->>'supplier')::uuid = d.supplier_id
                                      when 'cash' then x->>'account' = '1000' and nullif(x->>'supplier', '') is null
                                      else false end) then
    raise exception 'the entry doesn''t match bill %', d.id;
  end if;
  target := d.business_date;
  if not public.day_accepts_entries(d.outlet_id, target) then
    linked := target;
    target := public.business_date_for(public.kanjo_now());
  end if;
  eid := public.post_entry(d.outlet_id, target, 'purchase', p_entry->>'memo', 'doc:' || d.id, lines,
                           p_entry->>'rule_version', d.created_by, null, linked);
  update public.documents set status = 'posted', entry_id = eid where id = d.id;
  return eid;
end $$;

-- Sends a bill. The verdict comes from the code's checks; the database holds the lines that never bend:
-- the author, both photos, the blind total, every check passing before anything posts, and who gets the exception.
create or replace function public.submit_bill(p_document bigint, p_by uuid, p_bill jsonb, p_lines jsonb, p_checks jsonb,
  p_verdict text, p_flags text[], p_policy text, p_rule text, p_entry jsonb,
  p_send_to_reviewer boolean default false, p_duplicate_override boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; eid bigint; xid bigint; route public.app_role; all_ok boolean; why text[];
begin
  select * into d from public.documents where id = p_document for update;
  if not found then raise exception 'no such bill'; end if;
  if d.created_by <> p_by then raise exception 'only whoever entered the bill sends it'; end if;
  if d.status <> 'draft' then raise exception 'this bill was already sent'; end if;
  if not public.can_receive(d.outlet_id, p_by) then raise exception 'this person can''t receive bills at this outlet'; end if;
  if d.blind_total_kobo is null then raise exception 'type the total from the paper first'; end if;
  if (p_bill->>'amount_kobo')::bigint is distinct from d.blind_total_kobo then raise exception 'the amount must be the total typed from the paper'; end if;
  if not exists (select 1 from public.evidence where document_id = d.id and kind = 'bill_photo')
     or not exists (select 1 from public.evidence where document_id = d.id and kind = 'goods_photo') then
    raise exception 'a bill needs its bill photo and its goods photo';
  end if;
  if p_verdict not in ('post', 'exception', 'owner', 'question', 'blocked') then raise exception 'unknown verdict %', p_verdict; end if;
  if p_verdict in ('question', 'blocked') and not (p_send_to_reviewer or p_duplicate_override) then
    raise exception 'nothing to send: fix the bill first';
  end if;
  if p_duplicate_override and p_verdict <> 'blocked' then raise exception 'only a bill already in the books needs an override'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  update public.documents set
    supplier_id = nullif(p_bill->>'supplier_id', '')::uuid,
    printed_supplier = nullif(p_bill->>'printed_supplier', ''),
    invoice_no = nullif(upper(btrim(coalesce(p_bill->>'invoice_no', ''))), ''),
    no_invoice_no = coalesce((p_bill->>'no_invoice_no')::boolean, false),
    bill_date = nullif(p_bill->>'bill_date', '')::date,
    mode = nullif(p_bill->>'mode', ''),
    amount_kobo = d.blind_total_kobo,
    reader = coalesce(nullif(p_bill->>'reader', ''), 'off'),
    revision = 1,
    duplicate_override = p_duplicate_override,
    business_date = public.business_date_for(public.kanjo_now()),
    submitted_at = public.kanjo_now()
  where id = d.id returning * into d;
  insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
  select d.id, 1, t.ord, t.x->>'item', t.x->>'item_key', (t.x->>'qty_milli')::bigint, (t.x->>'unit_price_kobo')::bigint,
         (t.x->>'amount_kobo')::bigint, coalesce(t.x->>'source', 'typed')
  from jsonb_array_elements(coalesce(p_lines, '[]')) with ordinality as t(x, ord);
  perform public.record_checks(d.id, 1, 1, p_checks, p_verdict, p_flags, p_rule, p_policy, p_by);
  select bool_and((c->>'ok')::boolean) into all_ok from jsonb_array_elements(p_checks) c;

  if p_verdict = 'post' and not p_send_to_reviewer then
    if not coalesce(all_ok, false) then raise exception 'a bill posts only when every check passes'; end if;
    eid := public.post_document(d.id, p_entry);
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'posted', 'entry_id', eid, 'document_id', d.id);
  end if;

  -- Nobody clears their own exception: the GM's own bills, and anything over a limit, go to the owner.
  route := case when p_verdict in ('owner', 'blocked') or public.member_has_role(d.outlet_id, p_by, array['gm', 'owner']::public.app_role[])
                then 'owner' else 'gm' end;
  select coalesce(array_agg(c->>'detail') filter (where not (c->>'ok')::boolean), '{}') into why from jsonb_array_elements(p_checks) c;
  update public.documents set status = 'exception' where id = d.id;
  insert into public.exceptions (outlet_id, document_id, kind, reasons, assigned_role, opened_by)
  values (d.outlet_id, d.id, coalesce(p_flags[1], p_verdict), why, route, p_by) returning id into xid;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', 'exception', 'exception_id', xid, 'assigned_role', route, 'document_id', d.id);
exception when unique_violation then
  raise exception 'this invoice is already in the books for this supplier';
end $$;

-- The GM or the owner corrects a stopped bill. Every check runs again on the new revision; it posts only if all pass.
create or replace function public.fix_bill(p_document bigint, p_by uuid, p_bill jsonb, p_lines jsonb, p_checks jsonb,
  p_verdict text, p_flags text[], p_policy text, p_rule text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d public.documents%rowtype; x public.exceptions%rowtype; is_owner boolean; is_gm boolean; run int; eid bigint;
        all_ok boolean; why text[]; self boolean;
begin
  select * into d from public.documents where id = p_document for update;
  if not found or d.status <> 'exception' then raise exception 'only a bill stopped by a check can be fixed'; end if;
  select * into x from public.exceptions where document_id = d.id and status = 'open' for update;
  is_owner := public.member_has_role(d.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(d.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner fixes a bill'; end if;
  if x.assigned_role = 'owner' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = x.opened_by;
  if self and not is_owner then raise exception 'you entered this bill, so someone else must clear it'; end if;
  if p_verdict not in ('post', 'exception', 'owner') then raise exception 'the bill still has something missing or already in the books'; end if;
  if coalesce((p_bill->>'amount_kobo')::bigint, 0) <= 0 then raise exception 'a bill needs its total'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  update public.documents set
    supplier_id = nullif(p_bill->>'supplier_id', '')::uuid,
    invoice_no = nullif(upper(btrim(coalesce(p_bill->>'invoice_no', ''))), ''),
    no_invoice_no = coalesce((p_bill->>'no_invoice_no')::boolean, false),
    bill_date = nullif(p_bill->>'bill_date', '')::date,
    mode = nullif(p_bill->>'mode', ''),
    amount_kobo = (p_bill->>'amount_kobo')::bigint,
    revision = d.revision + 1
  where id = d.id returning * into d;
  insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
  select d.id, d.revision, t.ord, t.x->>'item', t.x->>'item_key', (t.x->>'qty_milli')::bigint, (t.x->>'unit_price_kobo')::bigint,
         (t.x->>'amount_kobo')::bigint, 'fixed'
  from jsonb_array_elements(coalesce(p_lines, '[]')) with ordinality as t(x, ord);
  select coalesce(max(run_no), 0) + 1 into run from public.check_runs where document_id = d.id;
  perform public.record_checks(d.id, run, d.revision, p_checks, p_verdict, p_flags, p_rule, p_policy, p_by);
  select bool_and((c->>'ok')::boolean) into all_ok from jsonb_array_elements(p_checks) c;

  if p_verdict = 'post' then
    if not coalesce(all_ok, false) then raise exception 'a bill posts only when every check passes'; end if;
    if self then update public.documents set self_approved = true where id = d.id; end if;
    eid := public.post_document(d.id, p_entry);
    update public.exceptions set status = 'resolved', resolution = 'fixed', resolved_by = p_by, resolved_at = public.kanjo_now(), self_approved = self
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'posted', 'entry_id', eid, 'document_id', d.id);
  end if;

  select coalesce(array_agg(c->>'detail') filter (where not (c->>'ok')::boolean), '{}') into why from jsonb_array_elements(p_checks) c;
  update public.exceptions set reasons = why, kind = coalesce(p_flags[1], p_verdict),
    assigned_role = case when p_verdict = 'owner' then 'owner'::public.app_role else assigned_role end,
    escalated_by = case when p_verdict = 'owner' and assigned_role = 'gm' then p_by else escalated_by end,
    escalated_at = case when p_verdict = 'owner' and assigned_role = 'gm' then public.kanjo_now() else escalated_at end
  where id = x.id returning * into x;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', 'exception', 'exception_id', x.id, 'assigned_role', x.assigned_role, 'document_id', d.id);
exception when unique_violation then
  raise exception 'this invoice is already in the books for this supplier';
end $$;

-- Accept (GM: the bill really says this), approve (the owner), send to the owner, or reject. Never by whoever entered the bill,
-- except the owner, whose own clearances are marked self-approved and need a note.
create or replace function public.resolve_exception(p_exception bigint, p_by uuid, p_action text, p_note text, p_entry jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare x public.exceptions%rowtype; d public.documents%rowtype; is_owner boolean; is_gm boolean; self boolean; eid bigint;
        v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into x from public.exceptions where id = p_exception for update;
  if not found or x.status <> 'open' then raise exception 'this exception is already settled'; end if;
  select * into d from public.documents where id = x.document_id for update;
  is_owner := public.member_has_role(x.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(x.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner acts on exceptions'; end if;
  if x.assigned_role = 'owner' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = x.opened_by;
  if self and not is_owner then raise exception 'you entered this bill, so someone else must clear it'; end if;
  if p_action in ('accept', 'reject') and v_note is null then raise exception 'say why in a note'; end if;
  if self and p_action in ('accept', 'approve') and v_note is null then raise exception 'clearing your own bill needs a note; it is listed for the accountant'; end if;
  if p_action = 'approve' and not is_owner then raise exception 'only the owner approves'; end if;

  perform set_config('kanjo.writer', 'fn', true);
  if p_action = 'escalate' then
    if x.assigned_role = 'owner' then raise exception 'this is already with the owner'; end if;
    update public.exceptions set assigned_role = 'owner', escalated_by = p_by, escalated_at = public.kanjo_now(), note = coalesce(v_note, x.note)
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'exception', 'assigned_role', 'owner');
  elsif p_action in ('accept', 'approve') then
    if self then update public.documents set self_approved = true where id = d.id; end if;
    eid := public.post_document(d.id, p_entry);
    update public.exceptions set status = 'resolved', resolution = case p_action when 'approve' then 'approved' else 'accepted' end,
      resolved_by = p_by, resolved_at = public.kanjo_now(), note = v_note, self_approved = self
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'posted', 'entry_id', eid, 'document_id', d.id);
  elsif p_action = 'reject' then
    update public.documents set status = 'rejected' where id = d.id;
    update public.exceptions set status = 'rejected', resolution = 'rejected', resolved_by = p_by, resolved_at = public.kanjo_now(),
      note = v_note, self_approved = self
    where id = x.id;
    perform set_config('kanjo.writer', '', true);
    return jsonb_build_object('status', 'rejected', 'document_id', d.id);
  end if;
  raise exception 'unknown action %', p_action;
end $$;

-- ---------------------------------------------------------------- who sees what
alter table public.policies enable row level security;
alter table public.documents enable row level security;
alter table public.document_lines enable row level security;
alter table public.evidence enable row level security;
alter table public.extractions enable row level security;
alter table public.check_runs enable row level security;
alter table public.exceptions enable row level security;
alter table public.supplier_aliases enable row level security;

create policy policies_all on public.policies for select to authenticated using (true);
-- The owner and the accountant see every document; the GM sees the outlet's bills; everyone sees what they handed in.
create policy documents_owner_accountant on public.documents for select to authenticated
  using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy documents_gm on public.documents for select to authenticated
  using (public.has_role(outlet_id, array['gm']::public.app_role[]) and doc_type in ('bill', 'credit_note'));
create policy documents_own on public.documents for select to authenticated
  using (created_by = auth.uid() and public.has_role(outlet_id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[]));
create policy lines_follow_document on public.document_lines for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id));
create policy checks_follow_document on public.check_runs for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id));
create policy evidence_follows_document on public.evidence for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id));
-- What Claude read stays hidden from whoever is entering the bill until they have typed the total from the paper.
create policy extractions_after_blind_total on public.extractions for select to authenticated
  using (exists (select 1 from public.evidence e join public.documents d on d.id = e.document_id
                 where e.id = evidence_id and (d.created_by <> auth.uid() or d.blind_total_kobo is not null)));
create policy exceptions_owner_accountant on public.exceptions for select to authenticated
  using (public.has_role(outlet_id, array['owner', 'accountant']::public.app_role[]));
create policy exceptions_gm on public.exceptions for select to authenticated
  using (public.has_role(outlet_id, array['gm']::public.app_role[]));
create policy exceptions_own on public.exceptions for select to authenticated
  using (opened_by = auth.uid() and public.has_role(outlet_id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[]));
create policy aliases_members on public.supplier_aliases for select to authenticated
  using (public.has_role(outlet_id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[]));

-- ---------------------------------------------------------------- privileges (Supabase would otherwise expose new objects)
revoke all on public.policies, public.documents, public.document_lines, public.evidence, public.extractions, public.check_runs,
  public.exceptions, public.supplier_aliases, public.last_unit_prices from anon, authenticated;
grant select on public.policies, public.documents, public.document_lines, public.evidence, public.extractions, public.check_runs,
  public.exceptions, public.supplier_aliases to authenticated;
grant all on public.policies, public.documents, public.document_lines, public.evidence, public.extractions, public.check_runs,
  public.exceptions, public.supplier_aliases, public.last_unit_prices to service_role;
grant usage on all sequences in schema public to service_role;

revoke execute on function public.member_has_role(uuid, uuid, public.app_role[]) from public, anon, authenticated;
revoke execute on function public.can_receive(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.record_evidence(uuid, uuid, text, text, text, text, text, int) from public, anon, authenticated;
revoke execute on function public.record_extraction(bigint, text, int, text, text, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.record_blind_total(bigint, uuid, bigint) from public, anon, authenticated;
revoke execute on function public.record_checks(bigint, int, int, jsonb, text, text[], text, text, uuid) from public, anon, authenticated;
revoke execute on function public.post_document(bigint, jsonb) from public, anon, authenticated;
revoke execute on function public.submit_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.fix_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.resolve_exception(bigint, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.member_has_role(uuid, uuid, public.app_role[]) to service_role;
grant execute on function public.can_receive(uuid, uuid) to service_role;
grant execute on function public.record_evidence(uuid, uuid, text, text, text, text, text, int) to service_role;
grant execute on function public.record_extraction(bigint, text, int, text, text, text, text, jsonb, jsonb) to service_role;
grant execute on function public.record_blind_total(bigint, uuid, bigint) to service_role;
grant execute on function public.submit_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb, boolean, boolean) to service_role;
grant execute on function public.fix_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb) to service_role;
grant execute on function public.resolve_exception(bigint, uuid, text, text, jsonb) to service_role;
