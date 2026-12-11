-- Kanjō M1, part 1: businesses, India time and money, and limits per business.
--
-- Every outlet now belongs to a business: the restaurant company that is our customer. Outlet names and POS names are
-- unique within a business; the money limits are kept per business; the audit log says which business and outlet each
-- row is about. Days run on India Standard Time (Asia/Kolkata, UTC+05:30, no daylight saving): a business day turns at
-- 06:00 and the day before locks at 11:00. Amounts people read are written in rupees with Indian grouping (₹1,23,456).
-- A database that already has outlets keeps all of them, in one business named after its first outlet.

-- ---------------------------------------------------------------- businesses
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  legal_name text,
  gstin text check (gstin is null or gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  address text,
  state text,
  gst_rate_bp int not null default 500 check (gst_rate_bp in (500, 1800)),             -- 5% or 18%
  service_charge_bp int not null default 0 check (service_charge_bp between 0 and 2000),
  discount_limit_kobo bigint not null default 100000 check (discount_limit_kobo >= 0), -- ₹1,000
  status text not null default 'active' check (status in ('active', 'suspended')),
  suspended_at timestamptz,
  suspended_reason text,
  slack_enabled boolean not null default false,
  pos_email_enabled boolean not null default false,
  created_by uuid references public.people(id),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- each outlet belongs to one
alter table public.outlets
  add column business_id uuid references public.businesses(id),
  add column sales_source text not null default 'pos_report' check (sales_source in ('pos_report', 'tables'));

-- The limits belong to a business; the audit log says whose business and outlet each row is about.
alter table public.policies add column business_id uuid references public.businesses(id);
alter table public.audit_log add column business_id uuid, add column outlet_id uuid;

-- ---------------------------------------------------------------- what is already here: one business holds it all
-- On a database with outlets, one business takes every outlet, every set of limits and every audit row; it is named
-- after the first outlet and keeps Slack and the emailed POS report working as they did. A fresh database has no
-- outlets, so its starting limits belong to nobody: they go, and each business gets its own when it is added.
do $$
declare b uuid; first_name text;
begin
  if exists (select 1 from public.outlets) then
    select btrim(name) into first_name from public.outlets order by created_at, id limit 1;
    insert into public.businesses (name, slack_enabled, pos_email_enabled)
    values (case when char_length(first_name) >= 2 then left(first_name, 80) else 'My business' end, true, true)
    returning id into b;
    update public.outlets set business_id = b;
    update public.policies set business_id = b;
    update public.audit_log set business_id = b,
      outlet_id = case when detail->>'outlet' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (detail->>'outlet')::uuid end;
  else
    delete from public.policies where business_id is null;
  end if;
end $$;

alter table public.outlets alter column business_id set not null;

-- Outlet names and POS names are unique within a business, whatever their case.
alter table public.outlets drop constraint outlets_name_key;
create unique index outlets_business_name on public.outlets (business_id, lower(name));
drop index public.outlets_pos_tag;
create unique index outlets_business_pos_tag on public.outlets (business_id, lower(pos_tag)) where pos_tag is not null;

-- Limits are keyed by business and version. A check run names its version; record_checks makes sure that version is
-- one of the document's business (a foreign key can't, now that a version name is used by every business).
do $$
declare fk text;
begin
  for fk in select c.conname from pg_constraint c
            where c.conrelid = 'public.check_runs'::regclass and c.contype = 'f' and c.confrelid = 'public.policies'::regclass loop
    execute format('alter table public.check_runs drop constraint %I', fk);
  end loop;
end $$;
alter table public.policies drop constraint policies_pkey;
alter table public.policies alter column business_id set not null;
alter table public.policies add primary key (business_id, version);

create index audit_log_business on public.audit_log (business_id, at desc);
create index audit_log_outlet on public.audit_log (outlet_id, at desc);

-- ---------------------------------------------------------------- the POS report: how its gross was read
-- Indian day-end reports print "gross" either including GST and service charge or as a subtotal before them. A report is
-- saved with gross in the including-tax form (core readGross), so the close and the books read it one way; these say
-- which reading the app used, and the round-off (up to lineRounding) it took into sales. Null: the payments fit neither.
alter table public.pos_reports
  add column gross_read text check (gross_read in ('with_tax', 'before_tax')),
  add column round_off_kobo bigint not null default 0;

-- ---------------------------------------------------------------- the chart of accounts, in India's words
update public.accounts set name = 'Card clearing' where code = '1010';
update public.accounts set name = 'GST and VAT payable' where code = '2300';  -- a bar's alcohol carries state VAT, outside GST

-- ---------------------------------------------------------------- India time
-- Before 06:00 India time an entry still belongs to the night before (core businessDateFor).
create or replace function public.business_date_for(p_at timestamptz) returns date
language sql stable as $$
  select case when extract(hour from p_at at time zone 'Asia/Kolkata') < 6
              then (p_at at time zone 'Asia/Kolkata')::date - 1
              else (p_at at time zone 'Asia/Kolkata')::date end
$$;

-- A business day locks at 11:00 India time the next morning.
create or replace function public.lock_instant(p_date date) returns timestamptz
language sql stable as $$
  select ((p_date + 1)::timestamp + time '11:00') at time zone 'Asia/Kolkata'
$$;

-- ---------------------------------------------------------------- helpers
-- An amount as people read it, exactly as core formatRupees writes it: ₹1,23,456 or ₹1,23,456.50 (paise only when not
-- zero), Indian grouping (the last three digits, then pairs), and −₹500 (a true minus sign) below zero.
create or replace function public.money_text(p_minor bigint) returns text
language sql immutable as $$
  select case when p_minor < 0 then '−' else '' end || '₹'
         || case when length(w) <= 3 then w
                 else regexp_replace(left(w, length(w) - 3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(w, 3) end
         || case when f <> 0 then '.' || lpad(f::text, 2, '0') else '' end
  from (select trunc(abs(p_minor::numeric) / 100)::text as w, abs(p_minor::numeric) % 100 as f) x
$$;

-- India's starting limits (core DEFAULT_POLICY, value for value). Money in paise.
create or replace function public.default_policy_body() returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'unitPriceTolerancePct', 10, 'ownerApprovalPricePct', 15, 'orderTotalTolerancePct', 5, 'noOrderLimit', 2500000,
    'maxBillAgeDays', 7, 'lineRounding', 100, 'cashTolerance', 50000, 'cashGmLimit', 200000,
    'duplicateWindowMinutes', 10, 'cutoffHour', 6, 'lockHour', 11)
$$;

create or replace function public.outlet_business(p_outlet uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select business_id from public.outlets where id = p_outlet
$$;

-- A place is live on today's business date (India time), until the minute it was switched off, and only while its
-- outlet's business is active: a suspended business's people can do nothing.
create or replace function public.membership_live(p_outlet uuid, p_from date, p_to date, p_ended timestamptz) returns boolean
language sql stable as $$
  select p_from <= public.business_date_for(public.kanjo_now())
     and (p_to is null or p_to >= public.business_date_for(public.kanjo_now()))
     and (p_ended is null or p_ended > public.kanjo_now())
     and exists (select 1 from public.outlets o join public.businesses b on b.id = o.business_id
                 where o.id = p_outlet and b.status = 'active')
$$;

-- The business a person works for: the one business of their live places (none if they have none, or places in more
-- than one business).
create or replace function public.person_business(p_person uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select case when count(distinct o.business_id) = 1 then (array_agg(o.business_id))[1] end
  from public.memberships m join public.outlets o on o.id = m.outlet_id
  where m.person_id = p_person and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
$$;

-- ---------------------------------------------------------------- limits per business
-- The limits in force at a business on a day: the latest version an owner and an accountant of that business have both
-- signed, from its date; until then the business's starting set, policy-1.0, which is always in force.
create or replace function public.policy_in_force(p_business uuid, p_on date) returns public.policies
language sql stable security definer set search_path = public as $$
  select p.* from public.policies p
  where p.business_id = p_business and (p.version = 'policy-1.0' or (
      p.effective_from <= p_on
      and exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                  where o.business_id = p_business and m.person_id = any (p.signed_by) and m.role = 'owner')
      and exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                  where o.business_id = p_business and m.person_id = any (p.signed_by) and m.role = 'accountant')))
  order by (p.version <> 'policy-1.0') desc, p.effective_from desc, p.created_at desc limit 1
$$;

-- One limit for an outlet today, from its business's limits in force. A limit the version doesn't name is India's
-- starting value, never empty: an empty cash tolerance once let a short count close without a note.
create or replace function public.policy_value(p_outlet uuid, p_key text) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select (p.body->>p_key)::bigint
     from public.policy_in_force(public.outlet_business(p_outlet), public.business_date_for(public.kanjo_now())) p),
    (public.default_policy_body()->>p_key)::bigint)
$$;

-- A new business starts with India's limits as its policy-1.0, proposed by nobody in the business: it comes from us,
-- and the platform admin who set the business up is not named to its people.
create or replace function public.business_starting_limits() returns trigger
language plpgsql as $$
begin
  insert into public.policies (business_id, version, body, signed_by, proposed_by)
  values (new.id, 'policy-1.0', public.default_policy_body(), '{}', null)
  on conflict (business_id, version) do nothing;
  return null;
end $$;
create trigger businesses_starting_limits after insert on public.businesses
  for each row execute function public.business_starting_limits();

-- The business already here keeps the limits it had; if it somehow had no starting set, it gets India's.
insert into public.policies (business_id, version, body, signed_by)
select b.id, 'policy-1.0', public.default_policy_body(), '{}' from public.businesses b
on conflict (business_id, version) do nothing;

-- ---------------------------------------------------------------- the audit log says whose business it is about
-- From the outlet the row names, else the business it names, else the business of whoever did it.
create or replace function public.audit_scope() returns trigger
language plpgsql as $$
declare uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if new.outlet_id is null and new.detail->>'outlet' ~* uuid_re then new.outlet_id := (new.detail->>'outlet')::uuid; end if;
  if new.business_id is null then new.business_id := public.outlet_business(new.outlet_id); end if;
  if new.business_id is null and new.detail->>'business' ~* uuid_re then new.business_id := (new.detail->>'business')::uuid; end if;
  if new.business_id is null and new.actor is not null then new.business_id := public.person_business(new.actor); end if;
  return new;
end $$;
create trigger audit_log_scope before insert on public.audit_log for each row execute function public.audit_scope();

-- ---------------------------------------------------------------- who sees what
-- Everyone at any of a business's outlets reads its row, except the switches only we set and why it was suspended.
alter table public.businesses enable row level security;
create policy businesses_members on public.businesses for select to authenticated
  using (exists (select 1 from public.outlets o where o.business_id = businesses.id
                 and public.has_role(o.id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[])));

-- The limits: each business's people read their own business's, and no one else's.
drop policy policies_all on public.policies;
create policy policies_members on public.policies for select to authenticated
  using (exists (select 1 from public.outlets o where o.business_id = policies.business_id
                 and public.has_role(o.id, array['staff', 'gm', 'owner', 'accountant']::public.app_role[])));

-- ---------------------------------------------------------------- privileges
-- Not created_by: that is the platform admin who set the business up, ours to know and not its people's.
revoke all on public.businesses from anon, authenticated;
grant select (id, name, legal_name, gstin, address, state, gst_rate_bp, service_charge_bp, discount_limit_kobo, status, suspended_at,
              created_at) on public.businesses to authenticated;
grant all on public.businesses to service_role;

do $$
declare f text;
begin
  foreach f in array array['public.outlet_business(uuid)', 'public.person_business(uuid)', 'public.policy_in_force(uuid, date)',
                           'public.policy_value(uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
