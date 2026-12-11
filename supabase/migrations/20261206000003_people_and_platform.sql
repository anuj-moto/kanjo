-- Kanjō M1, part 3: people belong to one business, the platform console's functions, and signing in.
--
-- A person works for one business: every place they hold, live or ended, is at an outlet of the same business, and an
-- owner acts only on their own business's people. A phone number or email belongs to one person; when someone in the
-- same business already has it, the refusal names them, and when anyone else has it, the refusal names nobody. We run
-- the platform: platform admins hold no place at any outlet (so row-level security shows them no business's data), and
-- the console's functions create businesses, change their settings, suspend and reactivate them, add outlets and give a
-- locked-out owner a temporary PIN, each writing an audit row marked as the platform's. Signing in shares one PIN check
-- (lookup, lock and compare) between the restaurant app and the console, and a suspended business's people are told
-- their access is paused. New limits come into force only when two different people, an owner and an accountant, have
-- signed them.

-- ---------------------------------------------------------------- platform admins
-- The people who run the platform. Server only: row-level security is on with no policies, and only the server's key
-- reads or writes it.
create table public.platform_admins (
  person_id uuid primary key references public.people(id),
  added_by uuid references public.people(id),
  added_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;
grant all on public.platform_admins to service_role;

-- ---------------------------------------------------------------- helpers
-- The duties a staff member can hold. M2 adds kitchen and service.
create or replace function public.known_duties() returns text[]
language sql immutable as $$
  select array['receiving', 'ordering']::text[]
$$;

-- The one business a person has ever had a place in, live or ended, whatever that business's status: null for someone
-- with no place (a platform admin, for one).
create or replace function public.person_home_business(p_person uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select case when count(distinct o.business_id) = 1 then (array_agg(o.business_id))[1] end
  from public.memberships m join public.outlets o on o.id = m.outlet_id
  where m.person_id = p_person
$$;

-- An owner acts only on their own business's people: someone with a place (live or ended) at one of its outlets.
create or replace function public.assert_in_business(p_person uuid, p_business uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_business is null or not exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                                       where m.person_id = p_person and o.business_id = p_business) then
    raise exception 'that person isn''t part of this business';
  end if;
end $$;

-- A phone number or an email belongs to one person. Someone in this business has it: the refusal names them. Anyone
-- else has it (another business's person, or a platform admin): the refusal names nobody and no business.
create or replace function public.assert_contact_free(p_business uuid, p_phone text, p_email text, p_except uuid default null)
returns void
language plpgsql stable security definer set search_path = public as $$
declare other uuid;
begin
  if p_phone is not null then
    select id into other from public.people where phone = p_phone and id is distinct from p_except limit 1;
    if other is not null then
      if p_business is not null and exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                                            where m.person_id = other and o.business_id = p_business) then
        raise exception '% already uses that phone number', public.person_name(other);
      end if;
      raise exception 'That phone number can''t be used for a new account. Check it or use another';
    end if;
  end if;
  if p_email is not null then
    select id into other from public.people where lower(email) = lower(p_email) and id is distinct from p_except limit 1;
    if other is not null then
      if p_business is not null and exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                                            where m.person_id = other and o.business_id = p_business) then
        raise exception '% already uses that email address', public.person_name(other);
      end if;
      raise exception 'That email can''t be used for a new account. Check it or use another';
    end if;
  end if;
end $$;

-- A business's settings as the console sends them, checked and tidied: text trimmed with single spaces (blank or null
-- clears it, except the name, which can't be cleared), numbers in their ranges (null is refused). Only the keys sent are
-- returned, so only those change. The name is a setting only when p_with_name.
create or replace function public.checked_business_settings(p_settings jsonb, p_with_name boolean) returns jsonb
language plpgsql immutable as $$
declare
  s jsonb := coalesce(p_settings, '{}'::jsonb);
  res jsonb := '{}'::jsonb;
  k text;
  v text;
begin
  if jsonb_typeof(s) <> 'object' then raise exception 'the settings must be a JSON object'; end if;
  for k in select jsonb_object_keys(s) loop
    if k not in ('legal_name', 'gstin', 'address', 'state', 'gst_rate_bp', 'service_charge_bp', 'discount_limit_kobo')
       and not (p_with_name and k = 'name') then
      raise exception 'there is no setting called %', k;
    end if;
  end loop;
  if s ? 'name' then
    v := btrim(regexp_replace(coalesce(s->>'name', ''), '\s+', ' ', 'g'));
    if char_length(v) not between 2 and 80 then raise exception 'give the business a name of 2 to 80 characters'; end if;
    res := res || jsonb_build_object('name', v);
  end if;
  if s ? 'legal_name' then
    v := nullif(btrim(regexp_replace(coalesce(s->>'legal_name', ''), '\s+', ' ', 'g')), '');
    if char_length(v) > 120 then raise exception 'keep the legal name to 120 characters'; end if;
    res := res || jsonb_build_object('legal_name', v);
  end if;
  if s ? 'gstin' then
    v := nullif(upper(regexp_replace(coalesce(s->>'gstin', ''), '\s+', '', 'g')), '');
    if v !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
      raise exception 'a GSTIN is 15 letters and digits, like 29ABCDE1234F1ZW';
    end if;
    res := res || jsonb_build_object('gstin', v);
  end if;
  if s ? 'address' then
    v := nullif(btrim(regexp_replace(coalesce(s->>'address', ''), '\s+', ' ', 'g')), '');
    if char_length(v) > 200 then raise exception 'keep the address to 200 characters'; end if;
    res := res || jsonb_build_object('address', v);
  end if;
  if s ? 'state' then
    v := nullif(btrim(regexp_replace(coalesce(s->>'state', ''), '\s+', ' ', 'g')), '');
    if char_length(v) > 60 then raise exception 'keep the state to 60 characters'; end if;
    res := res || jsonb_build_object('state', v);
  end if;
  if s ? 'gst_rate_bp' then
    v := btrim(s->>'gst_rate_bp');
    if v is null or v !~ '^\d{1,9}$' then raise exception 'the GST rate is 5%% or 18%%'; end if;
    if v::int not in (500, 1800) then raise exception 'the GST rate is 5%% or 18%%'; end if;
    res := res || jsonb_build_object('gst_rate_bp', v::int);
  end if;
  if s ? 'service_charge_bp' then
    v := btrim(s->>'service_charge_bp');
    if v is null or v !~ '^\d{1,9}$' then raise exception 'the service charge is 0%% to 20%%'; end if;
    if v::int not between 0 and 2000 then raise exception 'the service charge is 0%% to 20%%'; end if;
    res := res || jsonb_build_object('service_charge_bp', v::int);
  end if;
  if s ? 'discount_limit_kobo' then
    v := btrim(s->>'discount_limit_kobo');
    if v is null or v !~ '^\d{1,15}$' then raise exception 'give the discount limit as an amount of zero or more'; end if;
    res := res || jsonb_build_object('discount_limit_kobo', v::bigint);
  end if;
  return res;
end $$;

-- Saves checked settings: only the keys given change.
create or replace function public.write_business_settings(p_business uuid, p_settings jsonb) returns void
language sql security definer set search_path = public as $$
  update public.businesses set
    name = case when p_settings ? 'name' then p_settings->>'name' else name end,
    legal_name = case when p_settings ? 'legal_name' then p_settings->>'legal_name' else legal_name end,
    gstin = case when p_settings ? 'gstin' then p_settings->>'gstin' else gstin end,
    address = case when p_settings ? 'address' then p_settings->>'address' else address end,
    state = case when p_settings ? 'state' then p_settings->>'state' else state end,
    gst_rate_bp = case when p_settings ? 'gst_rate_bp' then (p_settings->>'gst_rate_bp')::int else gst_rate_bp end,
    service_charge_bp = case when p_settings ? 'service_charge_bp' then (p_settings->>'service_charge_bp')::int else service_charge_bp end,
    discount_limit_kobo = case when p_settings ? 'discount_limit_kobo' then (p_settings->>'discount_limit_kobo')::bigint else discount_limit_kobo end
  where id = p_business
$$;

-- ---------------------------------------------------------------- one business per person
-- Every place a person holds, live or ended, is at an outlet of one business, and a platform admin holds none. Each
-- function that gives a place checks first and says why in its own words; this is the backstop for every path.
-- It holds at READ COMMITTED, the level PostgREST and the app use: the advisory lock makes a second insert for the same
-- person wait, and its check then sees the first one committed. A REPEATABLE READ caller (only hand-run SQL) keeps the
-- snapshot it started with and could slip a second business past it. To close that too, store business_id on
-- memberships (filled from the outlet) and add a constraint that a person's memberships share one business_id.
create or replace function public.memberships_one_business() returns trigger
language plpgsql security definer set search_path = public as $$
declare b uuid := public.outlet_business(new.outlet_id);
begin
  perform pg_advisory_xact_lock(hashtext('person-business:' || new.person_id::text));
  if exists (select 1 from public.platform_admins a where a.person_id = new.person_id) then
    raise exception 'a platform admin holds no place at an outlet';
  end if;
  if exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
             where m.person_id = new.person_id and o.business_id is distinct from b) then
    raise exception 'a person works for one business only';
  end if;
  return new;
end $$;
create trigger memberships_one_business before insert or update of person_id, outlet_id on public.memberships
  for each row execute function public.memberships_one_business();

create or replace function public.platform_admins_no_places() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('person-business:' || new.person_id::text));
  if exists (select 1 from public.memberships m where m.person_id = new.person_id) then
    raise exception 'a platform admin holds no place at an outlet';
  end if;
  return new;
end $$;
create trigger platform_admins_no_places before insert or update of person_id on public.platform_admins
  for each row execute function public.platform_admins_no_places();

-- An outlet never moves to another business: its people's places would then span two.
create or replace function public.outlets_keep_business() returns trigger
language plpgsql as $$
begin
  if new.business_id is distinct from old.business_id then raise exception 'an outlet stays with its business'; end if;
  return new;
end $$;
create trigger outlets_keep_business before update of business_id on public.outlets
  for each row execute function public.outlets_keep_business();

-- ---------------------------------------------------------------- businesses: the name is saved trimmed
update public.businesses set name = btrim(name) where name <> btrim(name);
alter table public.businesses drop constraint businesses_name_check;
alter table public.businesses add constraint businesses_name_check check (name = btrim(name) and char_length(name) between 2 and 80);

-- ---------------------------------------------------------------- the chart of accounts, in India's words
-- Nothing posts to either account.
update public.accounts set name = 'GST input credit' where code = '1300';
update public.accounts set name = 'Other taxes payable' where code = '2100';

-- ---------------------------------------------------------------- the audit log keeps its business
-- public.audit_scope(), from 20261206000001_businesses.sql: runs with its owner's rights, and finds the business of
-- whoever acted even while that business is suspended (their places are not live then), so rows written while
-- suspended, the suspension's own included, still say whose business they are about.
create or replace function public.audit_scope() returns trigger
language plpgsql security definer set search_path = public as $$
declare uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if new.outlet_id is null and new.detail->>'outlet' ~* uuid_re then new.outlet_id := (new.detail->>'outlet')::uuid; end if;
  if new.business_id is null then new.business_id := public.outlet_business(new.outlet_id); end if;
  if new.business_id is null and new.detail->>'business' ~* uuid_re then new.business_id := (new.detail->>'business')::uuid; end if;
  if new.business_id is null and new.actor is not null then new.business_id := public.person_business(new.actor); end if;
  if new.business_id is null and new.actor is not null then new.business_id := public.person_home_business(new.actor); end if;
  return new;
end $$;

-- ---------------------------------------------------------------- limits need two different people
-- public.policy_in_force(uuid, date), from 20261206000001_businesses.sql: a new version is in force only once an owner
-- and an accountant of the business who are not the same person have both signed it. Someone who holds both roles
-- can't bring limits into force alone; their business stays on the limits it has.
create or replace function public.policy_in_force(p_business uuid, p_on date) returns public.policies
language sql stable security definer set search_path = public as $$
  select p.* from public.policies p
  where p.business_id = p_business and (p.version = 'policy-1.0' or (
      p.effective_from <= p_on
      and exists (select 1
                  from public.memberships mo join public.outlets oo on oo.id = mo.outlet_id,
                       public.memberships ma join public.outlets oa on oa.id = ma.outlet_id
                  where oo.business_id = p_business and mo.role = 'owner' and mo.person_id = any (p.signed_by)
                    and oa.business_id = p_business and ma.role = 'accountant' and ma.person_id = any (p.signed_by)
                    and mo.person_id <> ma.person_id)))
  order by (p.version <> 'policy-1.0') desc, p.effective_from desc, p.created_at desc limit 1
$$;

-- ---------------------------------------------------------------- people, within one business
-- public.assert_manages(uuid, uuid), from 20261206000002_business_scoped_functions.sql: everyone manages their own
-- account; an owner manages the accounts of their own business's people, and no one else's.
create or replace function public.assert_manages(p_person uuid, p_by uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare b uuid := public.person_business(p_by);
begin
  if p_person = p_by then return; end if;
  if b is null or not exists (select 1 from public.memberships m join public.outlets o on o.id = m.outlet_id
                              where m.person_id = p_by and m.role = 'owner' and o.business_id = b
                                and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner manages accounts';
  end if;
  perform public.assert_in_business(p_person, b);
end $$;

-- public.update_person(uuid, uuid, text, text, text), from 20261106000001_admin.sql: a phone number or email someone
-- else has is refused by who has it (named when they are in this business, neutral otherwise), not always as an email.
create or replace function public.update_person(p_person uuid, p_by uuid, p_name text, p_email text, p_phone text) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text; v_phone text := nullif(btrim(coalesce(p_phone, '')), ''); c text;
begin
  perform public.assert_manages(p_person, p_by);
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'give the person''s name'; end if;
  if v_phone is not null and v_phone !~ '^\+\d{8,15}$' then raise exception 'give the phone number with its country code'; end if;
  v_email := public.clean_email(p_email);
  perform public.assert_contact_free(public.person_home_business(p_person), v_phone, v_email, p_person);
  update public.people set display_name = btrim(p_name), email = v_email, phone = v_phone, updated_at = now()
  where id = p_person;
  insert into public.audit_log (actor, action, detail) values (p_by, 'update_person', jsonb_build_object('person', p_person));
exception when unique_violation then
  -- Only a race gets here: the number or email was taken after assert_contact_free looked. The neutral sentence is
  -- deliberate even when the clash is with someone in this business: it names nobody, and it is still true.
  get stacked diagnostics c = constraint_name;
  if c = 'people_phone' then raise exception 'That phone number can''t be used for a new account. Check it or use another'; end if;
  if c = 'people_email' then raise exception 'That email can''t be used for a new account. Check it or use another'; end if;
  raise;
end $$;

-- public.switch_on(uuid, uuid, uuid, text), from 20261112000001_week_test_fixes.sql: only for the owner's own
-- business's people.
create or replace function public.switch_on(p_outlet uuid, p_person uuid, p_by uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  perform public.assert_in_business(p_person, public.outlet_business(p_outlet));
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'say why, for the record'; end if;
  update public.memberships set ended_at = null, ended_by = null, end_reason = null, active_to = null
  where person_id = p_person and outlet_id = p_outlet and (ended_at is not null or active_to < public.business_date_for(public.kanjo_now()));
  if not found then raise exception 'this person already has access'; end if;
  insert into public.audit_log (actor, action, detail) values (p_by, 'switch_on', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'reason', btrim(p_reason)));
end $$;

-- public.set_access(uuid, uuid, uuid, public.app_role, text[], boolean), from 20261112000001_week_test_fixes.sql: the
-- person must already be one of the business's people (the outlet is the owner's, so in the owner's business), and
-- duties are checked against known_duties().
create or replace function public.set_access(p_person uuid, p_outlet uuid, p_by uuid, p_role public.app_role, p_duties text[], p_replace boolean default true)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  if p_person = p_by then raise exception 'you can''t change your own role'; end if;
  perform public.assert_in_business(p_person, public.outlet_business(p_outlet));
  if p_role = 'owner' then raise exception 'there is one owner'; end if;
  if p_role <> 'staff' and coalesce(array_length(p_duties, 1), 0) > 0 then raise exception 'duties are for staff'; end if;
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d is null or d <> all (public.known_duties())) then raise exception 'unknown duty'; end if;
  if p_replace then
    update public.memberships set ended_at = public.kanjo_now(), ended_by = p_by, end_reason = 'Role changed to ' || p_role
    where person_id = p_person and outlet_id = p_outlet and role <> p_role and role <> 'owner' and ended_at is null;
  end if;
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p_person, p_outlet, p_role, coalesce(p_duties, '{}'), public.business_date_for(public.kanjo_now()))
  on conflict (person_id, outlet_id, role) do update set duties = excluded.duties, ended_at = null, ended_by = null, end_reason = null, active_to = null;
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'set_access', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
end $$;

-- public.set_duties(uuid, uuid, uuid, text[]), from 20261103000001_people_limits.sql: only for the owner's own
-- business's people; duties checked against known_duties().
create or replace function public.set_duties(p_outlet uuid, p_person uuid, p_by uuid, p_duties text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_owner(p_outlet, p_by);
  perform public.assert_in_business(p_person, public.outlet_business(p_outlet));
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d is null or d <> all (public.known_duties())) then raise exception 'unknown duty'; end if;
  update public.memberships set duties = coalesce(p_duties, '{}') where person_id = p_person and outlet_id = p_outlet and role = 'staff' and ended_at is null;
  if not found then raise exception 'duties are for staff who are still working here'; end if;
  insert into public.audit_log (actor, action, detail) values (p_by, 'set_duties', jsonb_build_object('person', p_person, 'outlet', p_outlet, 'duties', p_duties));
end $$;

-- public.add_person(uuid, uuid, text, public.app_role, text[], text, text), from 20261112000001_week_test_fixes.sql:
-- a phone number or email someone else has is refused by who has it (named when they are in this business, neutral
-- otherwise), and each clash says which it was; the phone needs its country code; duties checked against known_duties().
create or replace function public.add_person(p_outlet uuid, p_by uuid, p_name text, p_role public.app_role, p_duties text[], p_email text default null, p_phone text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare p uuid := gen_random_uuid(); v_email text; v_phone text := nullif(btrim(coalesce(p_phone, '')), ''); c text;
begin
  perform public.assert_owner(p_outlet, p_by);
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'give the person''s name'; end if;
  if p_role = 'owner' then raise exception 'there is one owner'; end if;
  if p_role <> 'staff' and coalesce(array_length(p_duties, 1), 0) > 0 then raise exception 'duties are for staff'; end if;
  if exists (select 1 from unnest(coalesce(p_duties, '{}')) d where d is null or d <> all (public.known_duties())) then raise exception 'unknown duty'; end if;
  if v_phone is not null and v_phone !~ '^\+\d{8,15}$' then raise exception 'give the phone number with its country code'; end if;
  v_email := public.clean_email(p_email);
  perform public.assert_contact_free(public.outlet_business(p_outlet), v_phone, v_email);
  insert into public.people (id, display_name, email, phone) values (p, btrim(p_name), v_email, v_phone);
  insert into public.memberships (person_id, outlet_id, role, duties, active_from) values (p, p_outlet, p_role, coalesce(p_duties, '{}'), public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_person', jsonb_build_object('person', p, 'outlet', p_outlet, 'role', p_role, 'duties', p_duties));
  return p;
exception when unique_violation then
  -- Only a race gets here: the number or email was taken after assert_contact_free looked. The neutral sentence is
  -- deliberate even when the clash is with someone in this business: it names nobody, and it is still true.
  get stacked diagnostics c = constraint_name;
  if c = 'people_phone' then raise exception 'That phone number can''t be used for a new account. Check it or use another'; end if;
  if c = 'people_email' then raise exception 'That email can''t be used for a new account. Check it or use another'; end if;
  raise;
end $$;

-- ---------------------------------------------------------------- outlets, within one business
-- public.add_outlet(uuid, text), from 20261206000002_business_scoped_functions.sql: the outlet is the owner's
-- business's; its name is unique within that business, and a refusal names only that business's own outlet (two
-- owners adding the same name at once get a refusal that names none). The three-argument add_outlet calls this one.
create or replace function public.add_outlet(p_by uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare o uuid := gen_random_uuid(); n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')); taken text;
        b uuid := public.person_business(p_by); c text;
begin
  if b is null or not exists (select 1 from public.memberships m join public.outlets x on x.id = m.outlet_id
                              where m.person_id = p_by and m.role = 'owner' and x.business_id = b
                                and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner adds an outlet';
  end if;
  if length(n) < 2 or length(n) > 60 then raise exception 'give the outlet a name of 2 to 60 characters'; end if;
  select name into taken from public.outlets where business_id = b and lower(name) = lower(n);
  if taken is not null then raise exception 'there is already an outlet called %', taken; end if;
  insert into public.outlets (id, name, business_id) values (o, n, b);
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p_by, o, 'owner', public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_outlet', jsonb_build_object('outlet', o, 'name', n));
  return o;
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'outlets_business_name' then raise exception 'there is already an outlet with that name'; end if;
  raise;
end $$;

-- public.set_outlet_details(uuid, uuid, jsonb), from 20261206000002_business_scoped_functions.sql: the name on the POS
-- report is unique within the outlet's business only, and a clash names no outlet.
create or replace function public.set_outlet_details(p_by uuid, p_outlet uuid, p_details jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  d jsonb := coalesce(p_details, '{}');
  v_kind text := nullif(btrim(coalesce(d->>'kind', '')), '');
  v_address text := nullif(btrim(regexp_replace(coalesce(d->>'address', ''), '\s+', ' ', 'g')), '');
  v_city text := nullif(btrim(regexp_replace(coalesce(d->>'city', ''), '\s+', ' ', 'g')), '');
  v_phone text := nullif(btrim(coalesce(d->>'phone', '')), '');
  v_email text := nullif(lower(btrim(coalesce(d->>'email', ''))), '');
  v_hours text := nullif(btrim(regexp_replace(coalesce(d->>'hours', ''), '\s+', ' ', 'g')), '');
  v_seats text := nullif(btrim(coalesce(d->>'seats', '')), '');
  v_tax text := nullif(upper(btrim(coalesce(d->>'tax_id', ''))), '');
  v_pos text := nullif(btrim(regexp_replace(coalesce(d->>'pos_tag', ''), '\s+', ' ', 'g')), '');
  c text;
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner changes an outlet''s details'; end if;
  if v_kind is not null and v_kind not in ('restaurant', 'bar', 'lounge', 'cafe') then raise exception 'pick restaurant, bar, lounge or cafe'; end if;
  if length(v_address) > 200 then raise exception 'keep the address under 200 characters'; end if;
  if length(v_city) > 100 then raise exception 'keep the area and city under 100 characters'; end if;
  if v_phone is not null and v_phone !~ '^\+\d{8,15}$' then raise exception 'give the phone number with its country code'; end if;
  if v_email is not null and (length(v_email) > 120 or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'the email address looks wrong'; end if;
  if length(v_hours) > 120 then raise exception 'keep the opening hours under 120 characters'; end if;
  if v_seats is not null and (v_seats !~ '^\d{1,4}$' or v_seats::int not between 1 and 5000) then raise exception 'seats are a number from 1 to 5,000'; end if;
  if length(v_tax) > 40 then raise exception 'keep the licence number under 40 characters'; end if;
  if v_pos is not null and length(v_pos) not between 2 and 60 then raise exception 'the name on the POS report is 2 to 60 characters'; end if;
  if v_pos is not null and exists (select 1 from public.outlets
                                   where business_id = public.outlet_business(p_outlet) and lower(pos_tag) = lower(v_pos) and id <> p_outlet) then
    raise exception 'another outlet already uses that name on its POS report';
  end if;
  update public.outlets set kind = v_kind, address = v_address, city = v_city, phone = v_phone, email = v_email, hours = v_hours,
    seats = v_seats::int, tax_id = v_tax, pos_tag = v_pos where id = p_outlet;
  insert into public.audit_log (actor, action, detail) values (p_by, 'outlet_details', jsonb_build_object('outlet', p_outlet));
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'outlets_business_pos_tag' then raise exception 'another outlet already uses that name on its POS report'; end if;
  raise;
end $$;

-- ---------------------------------------------------------------- activity
-- public.activity_feed(uuid, uuid, uuid, timestamptz, integer), from 20261206000002_business_scoped_functions.sql: the
-- account rows are the outlet's business's own (audit_log.business_id), never the platform's, whatever anyone's
-- places elsewhere.
create or replace function public.activity_feed(p_outlet uuid, p_by uuid, p_person uuid default null, p_since timestamptz default now() - interval '7 days', p_limit int default 200)
returns table (at timestamptz, person_id uuid, kind text, title text, detail text, amount_kobo bigint, link text)
language plpgsql stable security definer set search_path = public as $$
declare v_business uuid := public.outlet_business(p_outlet);
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner sees everyone''s activity'; end if;
  return query
  select * from (
    select e.posted_at, e.posted_by, 'entry'::text, case e.entry_type when 'purchase' then 'Bill posted' when 'sales' then 'Sales posted' when 'payment' then 'Supplier paid'
             when 'cost' then 'Cost posted' when 'banking' then 'Cash banked' when 'cash_count' then 'Cash difference posted' when 'settlement' then 'Settlement posted'
             else initcap(replace(e.entry_type, '_', ' ')) || ' posted' end, e.memo,
           (select sum(l.debit_kobo) from public.journal_lines l where l.entry_id = e.id)::bigint, '/entries'
    from public.journal_entries e where e.outlet_id = p_outlet and e.posted_by is not null
    union all
    select d.submitted_at, d.created_by, 'bill', case when d.status = 'exception' then 'Bill sent for review' when d.status = 'rejected' then 'Bill sent (later rejected)' else 'Bill sent' end,
           coalesce((select s.name from public.suppliers s where s.id = d.supplier_id), d.printed_supplier, 'Bill') || coalesce(' ' || d.invoice_no, ''), d.amount_kobo, '/bills'
    from public.documents d where d.outlet_id = p_outlet and d.doc_type = 'bill' and d.submitted_at is not null and d.status <> 'posted'
    union all
    select x.resolved_at, x.resolved_by, 'decision', case x.resolution when 'rejected' then 'Rejected a bill' when 'approved' then 'Approved a bill' when 'accepted' then 'Marked a bill correct' else 'Fixed a bill' end,
           coalesce(x.note, x.reasons[1]), null::bigint, '/exceptions/' || x.id
    from public.exceptions x where x.outlet_id = p_outlet and x.resolved_at is not null
    union all
    select o.created_at, o.created_by, 'order', 'Ordered', (select s.name from public.suppliers s where s.id = o.supplier_id) || ' for ' || public.day_label(o.for_date), null, '/orders/' || o.id
    from public.orders o where o.outlet_id = p_outlet
    union all
    select o.decided_at, o.decided_by, 'decision', case o.status when 'rejected' then 'Rejected an order' else 'Approved an order' end,
           (select s.name from public.suppliers s where s.id = o.supplier_id), null, '/orders/' || o.id
    from public.orders o where o.outlet_id = p_outlet and o.decided_at is not null
    union all
    select o.sent_at, o.sent_by, 'order', 'Sent an order to the supplier', (select s.name from public.suppliers s where s.id = o.supplier_id), null, '/orders/' || o.id
    from public.orders o where o.outlet_id = p_outlet and o.sent_at is not null
    union all
    select dd.marked_at, dd.marked_by, 'delivery', case dd.status when 'didnt_come' then 'Marked a delivery as didn''t come' else 'Received a delivery' end,
           (select s.name from public.suppliers s join public.orders o on o.supplier_id = s.id where o.id = dd.order_id), null, '/orders/' || dd.order_id
    from public.order_deliveries dd join public.orders o2 on o2.id = dd.order_id where o2.outlet_id = p_outlet
    union all
    select r.created_at, r.created_by, 'request', 'Asked for something', r.title, r.estimate_kobo, '/requests/' || r.id from public.requests r where r.outlet_id = p_outlet
    union all
    select r.decided_at, r.decided_by, 'decision', case r.status when 'rejected' then 'Rejected a request' else 'Approved a request' end, r.title, null, '/requests/' || r.id
    from public.requests r where r.outlet_id = p_outlet and r.decided_at is not null
    union all
    select c.created_at, c.proposed_by, 'cost', 'Recorded a cost', c.what, c.amount_kobo, '/costs' from public.costs c where c.outlet_id = p_outlet
    union all
    select dc.closed_at, dc.closed_by, 'day', 'Closed the day', public.day_label(dc.business_date), null, '/close?date=' || dc.business_date
    from public.day_closes dc where dc.outlet_id = p_outlet and dc.closed_at is not null
    union all
    select dc.counted_at, dc.counted_by, 'day', 'Counted the cash', public.day_label(dc.business_date), dc.counted_kobo, '/close?date=' || dc.business_date
    from public.day_closes dc where dc.outlet_id = p_outlet and dc.counted_at is not null
    union all
    select s.requested_at, s.requested_by, 'supplier', 'Proposed a supplier', s.name, null, '/suppliers' from public.suppliers s where s.outlet_id = p_outlet and s.requested_at is not null and s.approval <> 'approved'
    union all
    select a.at, a.actor, 'account', case a.action when 'sign_in' then 'Signed in' when 'add_person' then 'Added a person' when 'switch_off' then 'Switched someone off'
             when 'switch_on' then 'Switched someone back on' when 'set_access' then 'Changed someone''s access' when 'set_duties' then 'Changed someone''s duties'
             when 'update_person' then 'Edited an account' when 'sign_out_everywhere' then 'Signed someone out everywhere' when 'unlock_day' then 'Unlocked a day'
             when 'sign_policy' then 'Signed new limits' when 'view_as' then 'Viewed the app as someone' else initcap(replace(a.action, '_', ' ')) end,
           coalesce((select pp.display_name from public.people pp where pp.id::text = coalesce(a.detail->>'person', a.detail->>'target')), a.detail->>'reason', a.detail->>'how', a.detail->>'version'), null, null
    from public.audit_log a
    where a.actor is not null and a.business_id = v_business and coalesce(a.detail->>'platform', '') <> 'true'
      and (a.detail->>'outlet' = p_outlet::text
           or (a.detail->>'outlet' is null and exists (select 1 from public.memberships m where m.person_id = a.actor and m.outlet_id = p_outlet)))
    union all
    select b.entered_at, b.entered_by, 'books', 'Entered the bank balance', public.day_label(b.as_of)
             || case when b.balance_kobo = b.book_kobo then ', agrees with the books' else ', ' || public.money_text(abs(b.balance_kobo - b.book_kobo)) || ' different' end,
           b.balance_kobo, '/reconcile/bank'
    from public.bank_balances b where b.outlet_id = p_outlet
    union all
    select min(sl.entered_at), sl.entered_by, 'books', case min(sl.source) when 'csv' then 'Imported the bank statement' else 'Pasted the bank statement' end,
           count(*) || case when count(*) = 1 then ' line' else ' lines' end, null::bigint, '/reconcile/bank'
    from public.bank_statement_lines sl where sl.outlet_id = p_outlet group by sl.entered_by, sl.entered_at
    union all
    select pc.cleared_at, pc.cleared_by, 'books', 'Matched a payment to the bank statement',
           coalesce((select s.name from public.suppliers s where s.id = d.supplier_id), 'Payment') || coalesce(' ' || d.invoice_no, ''), d.amount_kobo, '/reconcile/bank'
    from public.payment_clearances pc join public.documents d on d.id = pc.payment_id where d.outlet_id = p_outlet
    union all
    select n.noted_at, n.noted_by, 'books', 'Explained a bank statement line', n.note, sl.amount_kobo, '/reconcile/bank'
    from public.statement_line_notes n join public.bank_statement_lines sl on sl.id = n.statement_line_id where sl.outlet_id = p_outlet
    union all
    select ss.entered_at, ss.entered_by, 'books', 'Entered a supplier statement', (select s.name from public.suppliers s where s.id = ss.supplier_id)
             || case when ss.balance_kobo = ss.ledger_kobo then ', agrees with the books' else ', ' || public.money_text(abs(ss.balance_kobo - ss.ledger_kobo)) || ' different' end,
           ss.balance_kobo, '/reconcile/statements'
    from public.supplier_statements ss where ss.outlet_id = p_outlet
    union all
    select ri.explained_at, ri.explained_by, 'books', 'Explained a difference', ri.title || ': ' || ri.explanation, ri.difference_kobo, '/reconcile'
    from public.reconciliation_items ri where ri.outlet_id = p_outlet and ri.explained_at is not null
    union all
    select ar.created_at, ar.proposed_by, 'books', case when ar.self_approved then 'Posted an adjustment' else 'Proposed an adjustment' end, ar.reason, null::bigint, '/adjustments'
    from public.adjustment_requests ar where ar.outlet_id = p_outlet
    union all
    select ar.approved_at, ar.approved_by, 'decision', 'Approved an adjustment', ar.reason, null::bigint, '/adjustments'
    from public.adjustment_requests ar where ar.outlet_id = p_outlet and ar.approved_at is not null and not ar.self_approved
  ) f(at, person_id, kind, title, detail, amount_kobo, link)
  where f.at is not null and f.at >= p_since and (p_person is null or f.person_id = p_person)
  order by f.at desc
  limit p_limit;
end $$;

-- ---------------------------------------------------------------- signing in
-- The PIN check both sign-ins share: find the phone, refuse while locked, compare the PIN. Five wrong PINs in a row lock
-- the account for 15 minutes and tell the owners where the person works. A right PIN clears the count. An unknown
-- phone takes as long as a wrong PIN and gets the same answer.
create or replace function public.pin_attempt(p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p public.people%rowtype; t timestamptz := public.kanjo_now(); fails int;
begin
  select * into p from public.people where phone = p_phone for update;
  if not found or p.pin_hash is null then
    perform extensions.crypt(coalesce(p_pin, ''), extensions.gen_salt('bf', 10));   -- take the same time either way
    return jsonb_build_object('ok', false, 'reason', 'wrong');
  end if;
  if p.locked_until is not null and p.locked_until > t then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'until', p.locked_until);
  end if;
  if extensions.crypt(coalesce(p_pin, ''), p.pin_hash) <> p.pin_hash then
    fails := p.failed_pins + 1;
    update public.people set failed_pins = case when fails >= 5 then 0 else fails end,
      locked_until = case when fails >= 5 then t + interval '15 minutes' end where id = p.id;
    if fails >= 5 then
      insert into public.audit_log (actor, action, detail) values (p.id, 'pin_locked', jsonb_build_object('person', p.id));
      perform public.notify(m.outlet_id, '{owner}', null, 'account', 'Account locked',
                            public.person_name(p.id) || ': five wrong PINs in a row. It opens again in 15 minutes, or reset their PIN.', '/people/' || p.id, p.id)
      from (select distinct outlet_id from public.memberships where person_id = p.id) m;
      return jsonb_build_object('ok', false, 'reason', 'locked', 'until', t + interval '15 minutes');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'wrong', 'left', 5 - fails);
  end if;
  if p.failed_pins <> 0 or p.locked_until is not null then
    update public.people set failed_pins = 0, locked_until = null where id = p.id;
  end if;
  return jsonb_build_object('ok', true, 'person_id', p.id, 'session_version', p.session_version, 'temporary', p.pin_temporary);
end $$;

-- public.sign_in_with_pin(text, text), from 20261206000002_business_scoped_functions.sql: the PIN check is pin_attempt;
-- a right PIN signs in only with a live place, and the answer says which business (business_id). A place that would
-- be live but for its business being suspended answers `suspended`; no place at all, `no_access`.
create or replace function public.sign_in_with_pin(p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb := public.pin_attempt(p_phone, p_pin); p uuid; b uuid;
begin
  if not coalesce((r->>'ok')::boolean, false) then return r; end if;
  p := (r->>'person_id')::uuid;
  if not exists (select 1 from public.memberships m where m.person_id = p and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)) then
    -- The date rule below mirrors membership_live(uuid, date, date, timestamptz) (started by today's business date, not
    -- past active_to, not switched off), without its active-business test: a place it would accept but for the
    -- suspension. Change one, change the other.
    select o.business_id into b
    from public.memberships m join public.outlets o on o.id = m.outlet_id join public.businesses x on x.id = o.business_id
    where m.person_id = p and x.status = 'suspended'
      and m.active_from <= public.business_date_for(public.kanjo_now())
      and (m.active_to is null or m.active_to >= public.business_date_for(public.kanjo_now()))
      and (m.ended_at is null or m.ended_at > public.kanjo_now())
    limit 1;
    if b is not null then return jsonb_build_object('ok', false, 'reason', 'suspended', 'business_id', b); end if;
    return jsonb_build_object('ok', false, 'reason', 'no_access');
  end if;
  insert into public.audit_log (actor, action, detail) values (p, 'sign_in', jsonb_build_object('how', 'pin'));
  return r || jsonb_build_object('business_id', public.person_business(p));
end $$;

-- ---------------------------------------------------------------- the platform
create or replace function public.is_platform_admin(p_person uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where person_id = p_person)
$$;

create or replace function public.assert_platform_admin(p_person uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if p_person is null or not public.is_platform_admin(p_person) then raise exception 'only a platform admin can do that'; end if;
end $$;

-- The first platform admin, on an empty platform (npm run bootstrap). Refused once any platform admin exists.
create or replace function public.bootstrap_platform_admin(p_name text, p_phone text, p_pin text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare p uuid := gen_random_uuid(); n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
        v_phone text := nullif(btrim(coalesce(p_phone, '')), ''); c text;
begin
  perform pg_advisory_xact_lock(hashtext('bootstrap_platform_admin'));
  if exists (select 1 from public.platform_admins) then raise exception 'a platform admin already exists'; end if;
  if char_length(n) not between 2 and 80 then raise exception 'give the admin''s name'; end if;
  if v_phone is null or v_phone !~ '^\+\d{8,15}$' then raise exception 'give the phone number with its country code'; end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  perform public.assert_contact_free(null, v_phone, null);
  insert into public.people (id, display_name, phone, pin_hash, pin_set_at, pin_temporary)
  values (p, n, v_phone, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), now(), false);
  insert into public.platform_admins (person_id, added_by) values (p, p);
  insert into public.audit_log (actor, action, detail) values (p, 'bootstrap_platform_admin', jsonb_build_object('platform', true, 'person', p));
  return p;
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'people_phone' then raise exception 'That phone number can''t be used for a new account. Check it or use another'; end if;
  raise;
end $$;

-- The console's sign-in. The same PIN check as the restaurant app's, wrong-PIN count and lock included; a right PIN
-- from someone who is not a platform admin answers `not_admin`.
create or replace function public.sign_in_platform(p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb := public.pin_attempt(p_phone, p_pin); p uuid;
begin
  if not coalesce((r->>'ok')::boolean, false) then
    return jsonb_strip_nulls(jsonb_build_object('ok', false, 'reason', r->>'reason', 'until', r->'until'));
  end if;
  p := (r->>'person_id')::uuid;
  if not public.is_platform_admin(p) then return jsonb_build_object('ok', false, 'reason', 'not_admin'); end if;
  insert into public.audit_log (actor, action, detail) values (p, 'platform_sign_in', jsonb_build_object('platform', true, 'how', 'pin'));
  return jsonb_build_object('ok', true, 'person_id', p, 'session_version', (r->>'session_version')::int);
end $$;

-- A new business: the business (its limits come from the businesses_starting_limits trigger), its first outlet (sales
-- from another POS's report in M1), and its owner, who signs in with the phone number and a temporary PIN and owns the
-- outlet from today. Settings left out take the columns' defaults. An owner phone number anyone already has is refused
-- with a message that names nobody.
create or replace function public.create_business(p_by uuid, p_name text, p_settings jsonb, p_outlet_name text, p_owner_name text,
  p_owner_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  o_name text := btrim(regexp_replace(coalesce(p_outlet_name, ''), '\s+', ' ', 'g'));
  w_name text := btrim(regexp_replace(coalesce(p_owner_name, ''), '\s+', ' ', 'g'));
  v_phone text := nullif(btrim(coalesce(p_owner_phone, '')), '');
  s jsonb;
  b uuid := gen_random_uuid(); o uuid := gen_random_uuid(); p uuid := gen_random_uuid(); c text;
begin
  perform public.assert_platform_admin(p_by);
  if char_length(n) not between 2 and 80 then raise exception 'give the business a name of 2 to 80 characters'; end if;
  s := public.checked_business_settings(p_settings, false);
  if char_length(o_name) not between 2 and 60 then raise exception 'give the outlet a name of 2 to 60 characters'; end if;
  if char_length(w_name) not between 2 and 80 then raise exception 'give the owner''s name'; end if;
  if v_phone is null or v_phone !~ '^\+\d{8,15}$' then raise exception 'give the owner''s phone number with its country code'; end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  perform public.assert_contact_free(null, v_phone, null);
  insert into public.businesses (id, name, created_by) values (b, n, p_by);
  perform public.write_business_settings(b, s);
  insert into public.outlets (id, name, business_id, sales_source) values (o, o_name, b, 'pos_report');
  insert into public.people (id, display_name, phone, pin_hash, pin_set_at, pin_temporary)
  values (p, w_name, v_phone, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), now(), true);
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p, o, 'owner', public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'create_business', b, jsonb_build_object('platform', true, 'business', b, 'outlet', o, 'owner', p, 'name', n));
  return jsonb_build_object('business_id', b, 'outlet_id', o, 'owner_id', p);
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'people_phone' then raise exception 'That phone number can''t be used for a new account. Check it or use another'; end if;
  raise;
end $$;

-- A business's settings: only the keys sent change (see checked_business_settings).
create or replace function public.update_business_settings(p_by uuid, p_business uuid, p_settings jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare s jsonb;
begin
  perform public.assert_platform_admin(p_by);
  if not exists (select 1 from public.businesses where id = p_business) then raise exception 'there is no such business'; end if;
  s := public.checked_business_settings(p_settings, true);
  perform public.write_business_settings(p_business, s);
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'update_business_settings', p_business, jsonb_build_object('platform', true, 'business', p_business, 'settings', s));
end $$;

-- Suspends a business (with the reason) or reactivates it. While suspended, none of its places is live: its people
-- can't sign in, read or change anything (membership_live), and their open sessions stop at the next request.
create or replace function public.set_business_status(p_by uuid, p_business uuid, p_status text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare cur text; r text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
begin
  perform public.assert_platform_admin(p_by);
  if p_status is null or p_status not in ('active', 'suspended') then raise exception 'the status is active or suspended'; end if;
  select status into cur from public.businesses where id = p_business for update;
  if cur is null then raise exception 'there is no such business'; end if;
  if cur = p_status then raise exception 'this business is already %', p_status; end if;
  if char_length(r) > 300 then raise exception 'keep the reason to 300 characters'; end if;
  if p_status = 'suspended' then
    if char_length(coalesce(r, '')) < 3 then raise exception 'say why the business is being suspended'; end if;
    update public.businesses set status = 'suspended', suspended_at = public.kanjo_now(), suspended_reason = r where id = p_business;
  else
    update public.businesses set status = 'active', suspended_at = null, suspended_reason = null where id = p_business;
  end if;
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'set_business_status', p_business, jsonb_build_object('platform', true, 'business', p_business, 'status', p_status, 'reason', r));
end $$;

-- Another outlet for a business. Its name is unique within the business; the business's owners own it from today (no
-- one else could reach it otherwise).
create or replace function public.platform_add_outlet(p_by uuid, p_business uuid, p_name text, p_sales_source text default 'pos_report')
returns uuid
language plpgsql security definer set search_path = public as $$
declare o uuid := gen_random_uuid(); n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')); taken text;
        src text := coalesce(nullif(btrim(p_sales_source), ''), 'pos_report'); c text;
begin
  perform public.assert_platform_admin(p_by);
  if not exists (select 1 from public.businesses where id = p_business) then raise exception 'there is no such business'; end if;
  if char_length(n) not between 2 and 60 then raise exception 'give the outlet a name of 2 to 60 characters'; end if;
  if src not in ('pos_report', 'tables') then raise exception 'the sales source is pos_report or tables'; end if;
  select name into taken from public.outlets where business_id = p_business and lower(name) = lower(n);
  if taken is not null then raise exception 'there is already an outlet called %', taken; end if;
  insert into public.outlets (id, name, business_id, sales_source) values (o, n, p_business, src);
  insert into public.memberships (person_id, outlet_id, role, active_from)
  select distinct m.person_id, o, 'owner'::public.app_role, public.business_date_for(public.kanjo_now())
  from public.memberships m join public.outlets x on x.id = m.outlet_id
  where x.business_id = p_business and m.role = 'owner' and x.id <> o
    and (m.ended_at is null or m.ended_at > public.kanjo_now())
    and (m.active_to is null or m.active_to >= public.business_date_for(public.kanjo_now()));
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'platform_add_outlet', p_business, jsonb_build_object('platform', true, 'business', p_business, 'outlet', o, 'name', n, 'sales_source', src));
  return o;
exception when unique_violation then
  get stacked diagnostics c = constraint_name;
  if c = 'outlets_business_name' then raise exception 'there is already an outlet with that name'; end if;
  raise;
end $$;

-- One setting of an outlet that only the platform changes. M1 has one: where its sales come from.
create or replace function public.platform_set_outlet_setting(p_by uuid, p_outlet uuid, p_key text, p_value text) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid; was text; v text := btrim(coalesce(p_value, ''));
begin
  perform public.assert_platform_admin(p_by);
  select business_id, sales_source into b, was from public.outlets where id = p_outlet for update;
  if b is null then raise exception 'there is no such outlet'; end if;
  if p_key is distinct from 'sales_source' then raise exception 'there is no outlet setting called %', coalesce(p_key, ''); end if;
  if v not in ('pos_report', 'tables') then raise exception 'the sales source is pos_report or tables'; end if;
  update public.outlets set sales_source = v where id = p_outlet;
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'platform_set_outlet_setting', b, jsonb_build_object('platform', true, 'business', b, 'outlet', p_outlet, 'key', p_key, 'value', v, 'was', was));
end $$;

-- A temporary PIN for a business's owner who is locked out or lost theirs: it clears the lock, ends their sessions, and
-- they choose their own PIN at the next sign-in.
create or replace function public.platform_set_pin(p_by uuid, p_person uuid, p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare b uuid;
begin
  perform public.assert_platform_admin(p_by);
  if not exists (select 1 from public.people where id = p_person) then raise exception 'there is no such person'; end if;
  -- Only a current owner: an owner place whose dates are live today and that isn't switched off (membership_live's date
  -- rule; a suspended business still counts, so its owner can be let back in before it is reactivated).
  if not exists (select 1 from public.memberships m
                 where m.person_id = p_person and m.role = 'owner'
                   and m.active_from <= public.business_date_for(public.kanjo_now())
                   and (m.active_to is null or m.active_to >= public.business_date_for(public.kanjo_now()))
                   and (m.ended_at is null or m.ended_at > public.kanjo_now())) then
    raise exception 'the platform sets a PIN only for a business''s owner';
  end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  if (select phone from public.people where id = p_person) is null then raise exception 'add their phone number first: it is how they sign in'; end if;
  b := public.person_home_business(p_person);
  update public.people set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), pin_set_at = now(), pin_temporary = true,
    failed_pins = 0, locked_until = null, session_version = session_version + 1, updated_at = now()
  where id = p_person;
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'platform_set_pin', b, jsonb_build_object('platform', true, 'business', b, 'person', p_person, 'temporary', true));
end $$;

-- ---------------------------------------------------------------- gone
-- The first account is now a platform admin (bootstrap_platform_admin); businesses come from the console.
drop function public.bootstrap_owner(text, text, text, text);

-- ---------------------------------------------------------------- privileges: the server only
do $$
declare f text;
begin
  foreach f in array array[
    'public.person_home_business(uuid)', 'public.assert_in_business(uuid, uuid)', 'public.assert_contact_free(uuid, text, text, uuid)',
    'public.write_business_settings(uuid, jsonb)', 'public.checked_business_settings(jsonb, boolean)',
    'public.policy_in_force(uuid, date)', 'public.assert_manages(uuid, uuid)', 'public.update_person(uuid, uuid, text, text, text)',
    'public.switch_on(uuid, uuid, uuid, text)', 'public.set_access(uuid, uuid, uuid, public.app_role, text[], boolean)',
    'public.set_duties(uuid, uuid, uuid, text[])', 'public.add_person(uuid, uuid, text, public.app_role, text[], text, text)',
    'public.add_outlet(uuid, text)', 'public.set_outlet_details(uuid, uuid, jsonb)',
    'public.activity_feed(uuid, uuid, uuid, timestamptz, integer)', 'public.pin_attempt(text, text)', 'public.sign_in_with_pin(text, text)',
    'public.is_platform_admin(uuid)', 'public.assert_platform_admin(uuid)', 'public.bootstrap_platform_admin(text, text, text)',
    'public.sign_in_platform(text, text)', 'public.create_business(uuid, text, jsonb, text, text, text, text)',
    'public.update_business_settings(uuid, uuid, jsonb)', 'public.set_business_status(uuid, uuid, text, text)',
    'public.platform_add_outlet(uuid, uuid, text, text)', 'public.platform_set_outlet_setting(uuid, uuid, text, text)',
    'public.platform_set_pin(uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------- guard
-- What is already here keeps the rule: nobody has places in two businesses, and nothing calls the function dropped above.
do $$
declare bad text;
begin
  select string_agg(person_id::text, ', ' order by person_id) into bad
  from (select m.person_id from public.memberships m join public.outlets o on o.id = m.outlet_id
        group by m.person_id having count(distinct o.business_id) > 1) x;
  if bad is not null then raise exception 'these people have places in more than one business: %', bad; end if;
  select string_agg(p.proname, ', ' order by p.proname) into bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosrc ~* 'bootstrap_owner\s*\(';
  if bad is not null then raise exception 'functions still call bootstrap_owner: %', bad; end if;
end $$;
