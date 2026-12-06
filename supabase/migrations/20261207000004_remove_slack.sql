-- Kanjō no longer has a Slack integration: the owner's decision, 2026-12-06. Nothing is live, so it simply goes:
-- its queue, its event log, its columns and its functions; notify() keeps only the bell; the connection check loses its
-- Slack source.

-- public.notify(uuid, text[], uuid[], text, text, text, text, uuid), from 20261206000002_business_scoped_functions.sql:
-- the same people told, in the bell, as before; nothing is queued for Slack. Same signature, so its grants stay.
create or replace function public.notify(p_outlet uuid, p_roles text[], p_people uuid[], p_kind text, p_title text, p_body text,
  p_link text, p_actor uuid) returns void
language plpgsql security definer set search_path = public as $$
declare who uuid[];
begin
  select coalesce(array_agg(distinct x.person_id), '{}') into who
  from (
    select m.person_id from public.memberships m
    where m.outlet_id = p_outlet and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
      and (m.role::text = any (coalesce(p_roles, '{}'))
           or ('receivers' = any (coalesce(p_roles, '{}')) and m.role = 'staff' and 'receiving' = any (m.duties)))
    union
    select unnest(coalesce(p_people, '{}'))
  ) x
  where x.person_id is not null and x.person_id is distinct from p_actor;
  if cardinality(who) = 0 then return; end if;

  insert into public.notifications (outlet_id, person_id, kind, title, body, link)
  select p_outlet, w, p_kind, p_title, p_body, p_link from unnest(who) w;
end $$;

-- The Slack-only functions, then the tables and columns they used.
drop function public.claim_slack_outbox(int);
drop function public.finish_slack_outbox(bigint, boolean, text);
drop function public.link_slack_user(uuid, text);
drop table public.slack_outbox;
drop table public.slack_events;
alter table public.businesses drop column slack_enabled;
alter table public.people drop column slack_user_id;

-- The connection check: the database, Claude, the emailed POS report and the scheduled check. Slack's rows go with it.
delete from public.connection_tests where source = 'slack';
alter table public.connection_tests drop constraint connection_tests_source_check;
alter table public.connection_tests add constraint connection_tests_source_check check (source in ('app', 'email', 'cron', 'claude'));
