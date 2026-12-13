-- Every staff member orders for the kitchen and receives deliveries and bills. These two duties are part of being staff,
-- not switched on one by one: a staff membership always holds them, whatever add_person, set_access or set_duties is
-- given. The floor's duties (kitchen, service) stay a choice. can_receive, can_order, has_duty and notify's 'receivers'
-- read the duties as before, so they follow without being redefined.

create or replace function public.memberships_staff_duties() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.role = 'staff' then
    new.duties := array(select distinct d from unnest(array['receiving', 'ordering']::text[] || coalesce(new.duties, '{}')) d order by d);
  end if;
  return new;
end $$;
revoke all on function public.memberships_staff_duties() from public, anon, authenticated;

create trigger memberships_staff_duties before insert or update of role, duties on public.memberships
  for each row execute function public.memberships_staff_duties();

-- Staff already on the books, past and present, get them too.
update public.memberships set duties = duties where role = 'staff';
