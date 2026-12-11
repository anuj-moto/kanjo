-- Two connections out of the app's walls.
-- 1. The POS day-end report by email: each outlet has the name or code its POS prints on the report; an emailed report
--    that carries it lands at that outlet, for the GM to check and save on Close the day.
-- 2. Slack: every alert the app gives (the bell) is also queued once for Slack, with who it was for and so which team
--    channel may carry it: the owner's own, the managers', or the whole team's.

-- ---------------------------------------------------------------- the outlet's name on its POS report
alter table public.outlets add column pos_tag text check (length(pos_tag) between 2 and 60);
create unique index outlets_pos_tag on public.outlets (lower(pos_tag)) where pos_tag is not null;

-- The details, as before, plus the POS name: tidied, and refused in words if another outlet already uses it.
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
  taken text;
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
  if v_pos is not null and length(v_pos) not between 2 and 60 then raise exception 'the name on the POS report is 2 to 60 characters'; end if;
  select name into taken from public.outlets where lower(pos_tag) = lower(v_pos) and id <> p_outlet;
  if taken is not null then raise exception '% already uses that name on its POS report', taken; end if;
  update public.outlets set kind = v_kind, address = v_address, city = v_city, phone = v_phone, email = v_email, hours = v_hours,
    seats = v_seats::int, tax_id = v_tax, pos_tag = v_pos where id = p_outlet;
  insert into public.audit_log (actor, action, detail) values (p_by, 'outlet_details', jsonb_build_object('outlet', p_outlet));
end $$;

-- ---------------------------------------------------------------- POS reports that came by email
create table public.pos_emails (
  id bigint generated always as identity primary key,
  inbound_email_id bigint not null unique references public.inbound_emails(id),
  outlet_id uuid references public.outlets(id),          -- null: it named no outlet, or more than one
  business_date date not null,
  received_at timestamptz not null,
  subject text,
  file_name text,
  file jsonb,                                            -- the stored attachment: path, mime, bytes, sha256
  raw_text text,
  used_at timestamptz,
  used_by uuid references public.people(id)
);
create index pos_emails_waiting on public.pos_emails (outlet_id, business_date) where used_at is null;
alter table public.pos_emails enable row level security;
create policy pos_emails_managers on public.pos_emails for select to authenticated
  using (outlet_id is not null and public.has_role(outlet_id, array['gm', 'owner', 'accountant']::public.app_role[]));
revoke all on public.pos_emails from anon, authenticated;
grant select on public.pos_emails to authenticated;

-- Files an emailed report: finds its outlet by the POS name printed on it (or the only outlet there is), dates it to
-- the local business day it arrived in, and tells the GM and the owner. A report that names no outlet is kept, and the owner is
-- told once, at their first outlet, so they can set the name.
create or replace function public.record_pos_email(p_inbound bigint, p_received timestamptz, p_subject text, p_text text,
  p_file_name text, p_file jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  haystack text := regexp_replace(lower(coalesce(p_subject, '') || ' ' || coalesce(p_text, '')), '\s+', ' ', 'g');
  matches uuid[]; o uuid; day date := public.business_date_for(p_received); id bigint; r record;
begin
  select coalesce(array_agg(x.id), '{}') into matches from public.outlets x
  where x.pos_tag is not null and position(regexp_replace(lower(x.pos_tag), '\s+', ' ', 'g') in haystack) > 0;
  if cardinality(matches) = 1 then o := matches[1];
  elsif cardinality(matches) = 0 and (select count(*) from public.outlets) = 1 then select x.id into o from public.outlets x;
  end if;
  insert into public.pos_emails (inbound_email_id, outlet_id, business_date, received_at, subject, file_name, file, raw_text)
  values (p_inbound, o, day, p_received, p_subject, p_file_name, p_file, p_text)
  returning pos_emails.id into id;
  if o is not null then
    perform public.notify(o, '{gm,owner}', null, 'pos', 'The POS report came by email',
      'For ' || to_char(day, 'FMDy FMDD FMMon') || '. Check the figures and save it on Close the day.', '/close?date=' || day, null);
  else
    for r in select distinct on (m.person_id) m.person_id, m.outlet_id from public.memberships m join public.outlets x on x.id = m.outlet_id
             where m.role = 'owner' and public.membership_live(m.active_from, m.active_to, m.ended_at) order by m.person_id, x.name loop
      perform public.notify(r.outlet_id, null, array[r.person_id], 'pos', 'A POS report came by email for no outlet',
        coalesce(p_subject, 'No subject') || '. Put the name the POS prints on the report on each outlet’s details, so the next one finds its outlet.', '/outlet', null);
    end loop;
  end if;
  return jsonb_build_object('id', id, 'outlet', o, 'business_date', day, 'matches', cardinality(matches));
end $$;

-- The GM used an emailed report: it no longer waits on Close the day.
create or replace function public.use_pos_email(p_email bigint, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare e public.pos_emails%rowtype;
begin
  select * into e from public.pos_emails where id = p_email for update;
  if not found or e.outlet_id is null then raise exception 'that emailed report isn''t for this outlet'; end if;
  if not public.member_has_role(e.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner enters the sales report'; end if;
  update public.pos_emails set used_at = coalesce(used_at, public.kanjo_now()), used_by = coalesce(used_by, p_by) where id = p_email;
end $$;

-- ---------------------------------------------------------------- Slack: one queued message per alert
create table public.slack_outbox (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  kind text not null,
  title text not null,
  body text,
  link text,
  recipients uuid[] not null,
  audience text not null check (audience in ('owner', 'managers', 'team')),   -- the most open channel everyone told may share
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  attempts int not null default 0,
  posted_at timestamptz,
  last_error text
);
create index slack_outbox_waiting on public.slack_outbox (id) where posted_at is null;
alter table public.slack_outbox enable row level security; -- no policies: only the server reads it
revoke all on public.slack_outbox from anon, authenticated;

-- The bell, as before; and the same alert queued once for Slack. Its channel follows who was told: only owners, the owner's
-- channel; only owners, GMs and accountants, the managers' channel; anyone else, the team's.
create or replace function public.notify(p_outlet uuid, p_roles text[], p_people uuid[], p_kind text, p_title text, p_body text,
  p_link text, p_actor uuid) returns void
language plpgsql security definer set search_path = public as $$
declare who uuid[]; aud text;
begin
  select coalesce(array_agg(distinct x.person_id), '{}') into who
  from (
    select m.person_id from public.memberships m
    where m.outlet_id = p_outlet and public.membership_live(m.active_from, m.active_to, m.ended_at)
      and (m.role::text = any (coalesce(p_roles, '{}'))
           or ('receivers' = any (coalesce(p_roles, '{}')) and m.role = 'staff' and 'receiving' = any (m.duties)))
    union
    select unnest(coalesce(p_people, '{}'))
  ) x
  where x.person_id is not null and x.person_id is distinct from p_actor;
  if cardinality(who) = 0 then return; end if;

  insert into public.notifications (outlet_id, person_id, kind, title, body, link)
  select p_outlet, w, p_kind, p_title, p_body, p_link from unnest(who) w;

  select case
    when bool_and(exists (select 1 from public.memberships m where m.person_id = w and m.outlet_id = p_outlet and m.role = 'owner'
                          and public.membership_live(m.active_from, m.active_to, m.ended_at))) then 'owner'
    when bool_and(exists (select 1 from public.memberships m where m.person_id = w and m.outlet_id = p_outlet and m.role in ('owner', 'gm', 'accountant')
                          and public.membership_live(m.active_from, m.active_to, m.ended_at))) then 'managers'
    else 'team' end into aud
  from unnest(who) w;
  insert into public.slack_outbox (outlet_id, kind, title, body, link, recipients, audience) values (p_outlet, p_kind, p_title, p_body, p_link, who, aud);
end $$;

-- Takes the next alerts to send, so two senders never post the same one. Only the last day's: setting Slack up later
-- doesn't flood the channels with old news. A claim that didn't finish is tried again after five minutes, five times at most.
create or replace function public.claim_slack_outbox(p_limit int default 25) returns setof public.slack_outbox
language sql security definer set search_path = public as $$
  update public.slack_outbox o set claimed_at = now(), attempts = o.attempts + 1
  where o.id in (
    select id from public.slack_outbox
    where posted_at is null and attempts < 5 and created_at > now() - interval '1 day'
      and (claimed_at is null or claimed_at < now() - interval '5 minutes')
    order by id limit p_limit for update skip locked)
  returning o.*;
$$;

create or replace function public.finish_slack_outbox(p_id bigint, p_ok boolean, p_error text) returns void
language sql security definer set search_path = public as $$
  update public.slack_outbox set posted_at = case when p_ok then now() end, claimed_at = case when p_ok then claimed_at end,
    last_error = case when p_ok then null else left(p_error, 500) end
  where id = p_id;
$$;

-- A person's Slack account, found by their email, remembered for mentions.
create or replace function public.link_slack_user(p_person uuid, p_slack text) returns void
language sql security definer set search_path = public as $$
  update public.people set slack_user_id = p_slack where id = p_person and slack_user_id is distinct from p_slack
    and not exists (select 1 from public.people x where x.slack_user_id = p_slack and x.id <> p_person);
$$;

do $$
declare f text;
begin
  foreach f in array array['public.set_outlet_details(uuid, uuid, jsonb)', 'public.record_pos_email(bigint, timestamptz, text, text, text, jsonb)',
    'public.use_pos_email(bigint, uuid)', 'public.claim_slack_outbox(int)', 'public.finish_slack_outbox(bigint, boolean, text)',
    'public.link_slack_user(uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
