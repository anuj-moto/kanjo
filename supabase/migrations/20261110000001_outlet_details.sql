-- An outlet's own details: what kind of place it is, where it is, how to reach it, its opening hours, seats and tax
-- number. Only the owner sets them; everyone at the outlet can read them (the outlets policy already covers members).

alter table public.outlets
  add column kind text check (kind in ('restaurant', 'bar', 'lounge', 'cafe')),
  add column address text check (length(address) between 1 and 200),
  add column city text check (length(city) between 1 and 100),
  add column phone text check (phone ~ '^\+\d{8,15}$'),
  add column email text check (length(email) <= 120 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add column hours text check (length(hours) between 1 and 120),
  add column seats integer check (seats between 1 and 5000),
  add column tax_id text check (length(tax_id) between 1 and 40);

-- Sets every detail at once from what the form sent: a blank field clears it. Checked here, in words the owner reads.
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
begin
  if not public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]) then raise exception 'only the owner changes an outlet''s details'; end if;
  if v_kind is not null and v_kind not in ('restaurant', 'bar', 'lounge', 'cafe') then raise exception 'pick restaurant, bar, lounge or cafe'; end if;
  if length(v_address) > 200 then raise exception 'keep the address under 200 characters'; end if;
  if length(v_city) > 100 then raise exception 'keep the area and city under 100 characters'; end if;
  if v_phone is not null and v_phone !~ '^\+\d{8,15}$' then raise exception 'give the phone number with its country code'; end if;
  if v_email is not null and (length(v_email) > 120 or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'the email address looks wrong'; end if;
  if length(v_hours) > 120 then raise exception 'keep the opening hours under 120 characters'; end if;
  if v_seats is not null and (v_seats !~ '^\d{1,4}$' or v_seats::int not between 1 and 5000) then raise exception 'seats are a number from 1 to 5,000'; end if;
  if length(v_tax) > 40 then raise exception 'keep the tax number under 40 characters'; end if;
  update public.outlets set kind = v_kind, address = v_address, city = v_city, phone = v_phone, email = v_email, hours = v_hours,
    seats = v_seats::int, tax_id = v_tax where id = p_outlet;
  insert into public.audit_log (actor, action, detail) values (p_by, 'outlet_details', jsonb_build_object('outlet', p_outlet));
end $$;

-- A new outlet with its details in one go: if any detail is wrong, nothing is added.
create or replace function public.add_outlet(p_by uuid, p_name text, p_details jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare o uuid;
begin
  o := public.add_outlet(p_by, p_name);
  perform public.set_outlet_details(p_by, o, p_details);
  return o;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.set_outlet_details(uuid, uuid, jsonb)', 'public.add_outlet(uuid, text, jsonb)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
