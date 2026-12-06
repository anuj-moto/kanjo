-- Ki Control: real sign-in with a phone number and a PIN. The PIN is kept only as a bcrypt hash. Five wrong PINs lock
-- the account for 15 minutes and tell the owner. The owner sets temporary PINs; each person picks their own at first sign-in.

-- Phone numbers are kept one way (+91…), so the number typed at sign-in finds the account.
update public.people set phone = case
    when regexp_replace(phone, '\D', '', 'g') ~ '^0\d{10}$' then '+91' || substr(regexp_replace(phone, '\D', '', 'g'), 2)
    when regexp_replace(phone, '\D', '', 'g') ~ '^91\d{10}$' then '+' || regexp_replace(phone, '\D', '', 'g')
    when phone ~ '^\s*\+' then '+' || regexp_replace(phone, '\D', '', 'g')
    else null end
where phone is not null;
alter table public.people add constraint people_phone_format check (phone is null or phone ~ '^\+\d{8,15}$');
create unique index people_phone on public.people (phone) where phone is not null;

alter table public.people
  add column pin_hash text,
  add column pin_set_at timestamptz,
  add column pin_temporary boolean not null default false,
  add column failed_pins int not null default 0,
  add column locked_until timestamptz;

-- Nobody reads a PIN hash or the lock counters through the API, not even their own.
revoke select on public.people from anon, authenticated;
grant select (id, display_name, slack_user_id, created_at, email, phone, session_version, updated_at, pin_set_at, pin_temporary) on public.people to authenticated;

-- The same rules the app applies (core pinProblem), held again here.
create or replace function public.pin_ok(p_pin text) returns boolean
language sql immutable as $$
  select p_pin ~ '^\d{6}$' and p_pin !~ '^(\d)\1+$' and p_pin not in ('012345', '123456', '234567', '345678', '456789', '987654', '876543', '765432', '654321', '543210')
         and p_pin !~ '^(\d\d)\1\1$' and p_pin !~ '^(\d{3})\1$'
$$;

-- The owner sets a PIN on someone's account (temporary: they must pick their own at sign-in). Their open sessions end.
create or replace function public.set_pin(p_person uuid, p_by uuid, p_pin text, p_temporary boolean default true) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.assert_manages(p_person, p_by);
  if p_person <> p_by and not exists (select 1 from public.memberships m where m.person_id = p_by and m.role = 'owner' and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner sets someone else''s PIN';
  end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  if (select phone from public.people where id = p_person) is null then raise exception 'add their phone number first: it is how they sign in'; end if;
  update public.people set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), pin_set_at = now(), pin_temporary = p_temporary,
    failed_pins = 0, locked_until = null, session_version = session_version + case when p_person <> p_by then 1 else 0 end, updated_at = now()
  where id = p_person;
  insert into public.audit_log (actor, action, detail) values (p_by, 'set_pin', jsonb_build_object('person', p_person, 'temporary', p_temporary));
end $$;

-- A person changes their own PIN, knowing the one they have.
create or replace function public.change_pin(p_person uuid, p_old text, p_new text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare h text;
begin
  select pin_hash into h from public.people where id = p_person;
  if h is null or extensions.crypt(coalesce(p_old, ''), h) <> h then raise exception 'your current PIN is wrong'; end if;
  if not public.pin_ok(p_new) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  if p_new = p_old then raise exception 'pick a PIN different from the one you have'; end if;
  update public.people set pin_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), pin_set_at = now(), pin_temporary = false, updated_at = now()
  where id = p_person;
  insert into public.audit_log (actor, action, detail) values (p_person, 'change_pin', '{}');
end $$;

-- Signing in. Never raises for a wrong PIN (that would undo the count); answers with a reason instead, worded the same
-- whether the number is unknown or the PIN is wrong, so nobody learns which numbers have accounts.
create or replace function public.sign_in_with_pin(p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p public.people%rowtype; t timestamptz := public.ki_now(); fails int;
begin
  select * into p from public.people where phone = p_phone;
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
  if not exists (select 1 from public.memberships m where m.person_id = p.id and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    return jsonb_build_object('ok', false, 'reason', 'no_access');
  end if;
  update public.people set failed_pins = 0, locked_until = null where id = p.id;
  insert into public.audit_log (actor, action, detail) values (p.id, 'sign_in', jsonb_build_object('how', 'pin'));
  return jsonb_build_object('ok', true, 'person_id', p.id, 'session_version', p.session_version, 'temporary', p.pin_temporary);
end $$;

-- A fresh live database: the first outlet and the owner's account, once. Refused as soon as any outlet exists.
create or replace function public.bootstrap_owner(p_outlet_name text, p_owner_name text, p_phone text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare o uuid := gen_random_uuid(); p uuid := gen_random_uuid();
begin
  if exists (select 1 from public.outlets) then raise exception 'this database is already set up; add people from the app'; end if;
  if length(btrim(coalesce(p_outlet_name, ''))) < 2 or length(btrim(coalesce(p_owner_name, ''))) < 2 then raise exception 'give the outlet''s and the owner''s names'; end if;
  if p_phone !~ '^\+\d{8,15}$' then raise exception 'give the owner''s phone number with its country code'; end if;
  if not public.pin_ok(p_pin) then raise exception 'pick a 6-digit PIN that isn''t easy to guess'; end if;
  insert into public.outlets (id, name) values (o, btrim(p_outlet_name));
  insert into public.people (id, display_name, phone, pin_hash, pin_set_at) values (p, btrim(p_owner_name), p_phone, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), now());
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p, o, 'owner', current_date);
  insert into public.audit_log (actor, action, detail) values (p, 'bootstrap', jsonb_build_object('outlet', o));
  return jsonb_build_object('outlet_id', o, 'person_id', p);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.set_pin(uuid, uuid, text, boolean)', 'public.change_pin(uuid, text, text)', 'public.sign_in_with_pin(text, text)',
                           'public.bootstrap_owner(text, text, text, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
