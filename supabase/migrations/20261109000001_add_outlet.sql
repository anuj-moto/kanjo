-- The owner adds an outlet: another restaurant or branch, with them as its owner. Its team, suppliers and opening balances
-- are added from the app afterwards, the same way as for the first outlet. Money limits are shared by every outlet.

create or replace function public.add_outlet(p_by uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare o uuid := gen_random_uuid(); n text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')); taken text;
begin
  if not exists (select 1 from public.memberships m where m.person_id = p_by and m.role = 'owner'
                 and public.membership_live(m.active_from, m.active_to, m.ended_at)) then
    raise exception 'only the owner adds an outlet';
  end if;
  if length(n) < 2 or length(n) > 60 then raise exception 'give the outlet a name of 2 to 60 characters'; end if;
  select name into taken from public.outlets where lower(name) = lower(n);
  if taken is not null then raise exception 'there is already an outlet called %', taken; end if;
  insert into public.outlets (id, name) values (o, n);
  insert into public.memberships (person_id, outlet_id, role, active_from) values (p_by, o, 'owner', current_date);
  insert into public.audit_log (actor, action, detail) values (p_by, 'add_outlet', jsonb_build_object('outlet', o, 'name', n));
  return o;
end $$;

revoke execute on function public.add_outlet(uuid, text) from public, anon, authenticated;
grant execute on function public.add_outlet(uuid, text) to service_role;
