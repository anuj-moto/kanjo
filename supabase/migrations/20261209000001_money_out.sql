-- Kanjō Phase 2: every rupee going out is captured, and someone who can decide it always hears about it.
--
--  1. Approvers in one place: the outlet's GM, or its owner where no GM holds a live place. notify() sends what is meant
--     for the GM to the owner at such an outlet, so every request, order, delivery, stopped bill and spend reaches
--     someone who can decide it.
--  2. The major amount (policy, ₹5,000 to start): at or above it the GM doesn't decide a request or a spend; they send it
--     on to the owner with a note.
--  3. Staff hand in bills: a spend from their own pocket or from the till, with a photo. Approved, it posts to its cost
--     head against 2210 Owed to staff (or against the till); the GM or the owner repays it from the till or the owner
--     from the bank. A till that can't cover it leaves it owed.
--  4. A request marked done says what it actually cost and how it was paid, and that posts as a cost: at once within the
--     limits, otherwise after the owner looks (at or above the major amount, or more than 20% over the estimate).
--
-- Staff spends and request costs are rows in public.costs, so the owner, the accountant and the Costs screen see every
-- cost in one list; the column `source` says where each came from.

-- ---------------------------------------------------------------- 2210 Owed to staff
insert into public.accounts (code, name, kind, needs_supplier) values ('2210', 'Owed to staff', 'liability', false)
on conflict (code) do nothing;

-- ---------------------------------------------------------------- approvers in one place
-- Who decides what is meant for the GM at an outlet: its GM, or its owner where no GM holds a live place.
create or replace function public.approvers(p_outlet uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from public.memberships m
                           where m.outlet_id = p_outlet and m.role = 'gm'
                             and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))
              then '{gm}'::text[] else '{owner}'::text[] end
$$;

-- public.floor_approvers(uuid), from 20261207000002_floor_flow.sql: the same answer, from the one place.
create or replace function public.floor_approvers(p_outlet uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select public.approvers(p_outlet)
$$;

-- public.notify(uuid, text[], uuid[], text, text, text, text, uuid), from 20261207000004_remove_slack.sql: what is meant for
-- the GM goes to the owner where the outlet has no GM. Same signature, so its grants stay.
create or replace function public.notify(p_outlet uuid, p_roles text[], p_people uuid[], p_kind text, p_title text, p_body text,
  p_link text, p_actor uuid) returns void
language plpgsql security definer set search_path = public as $$
declare who uuid[]; roles text[] := coalesce(p_roles, '{}');
begin
  if 'gm' = any (roles) and public.approvers(p_outlet) = '{owner}' then roles := roles || '{owner}'::text[]; end if;
  select coalesce(array_agg(distinct x.person_id), '{}') into who
  from (
    select m.person_id from public.memberships m
    where m.outlet_id = p_outlet and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at)
      and (m.role::text = any (roles)
           or ('receivers' = any (roles) and m.role = 'staff' and 'receiving' = any (m.duties)))
    union
    select unnest(coalesce(p_people, '{}'))
  ) x
  where x.person_id is not null and x.person_id is distinct from p_actor;
  if cardinality(who) = 0 then return; end if;

  insert into public.notifications (outlet_id, person_id, kind, title, body, link)
  select p_outlet, w, p_kind, p_title, p_body, p_link from unnest(who) w;
end $$;

-- ---------------------------------------------------------------- the major amount
-- public.default_policy_body(), from 20261206000001_businesses.sql: majorAmount, ₹5,000. policy_value() falls back to it,
-- so every business has it without signing a new version.
create or replace function public.default_policy_body() returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'unitPriceTolerancePct', 10, 'ownerApprovalPricePct', 15, 'orderTotalTolerancePct', 5, 'noOrderLimit', 2500000,
    'maxBillAgeDays', 7, 'lineRounding', 100, 'cashTolerance', 50000, 'cashGmLimit', 200000,
    'duplicateWindowMinutes', 10, 'cutoffHour', 6, 'lockHour', 11, 'majorAmount', 500000)
$$;

-- A request's actual cost more than this share over its estimate goes to the owner before it posts.
create or replace function public.over_estimate(p_actual bigint, p_estimate bigint) returns boolean
language sql immutable as $$
  select p_estimate is not null and p_actual * 100 > p_estimate * 120
$$;

-- ---------------------------------------------------------------- requests: the GM sends a major one on
-- public.review_request(bigint, uuid, text, text), from 20261206000002_business_scoped_functions.sql: at or above the major
-- amount the GM doesn't approve; they send it on to the owner with a note.
create or replace function public.review_request(p_request bigint, p_by uuid, p_action text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.requests%rowtype; is_owner boolean; is_gm boolean; self boolean; v_note text := nullif(btrim(coalesce(p_note, '')), '');
        major bigint;
begin
  select * into r from public.requests where id = p_request for update;
  if not found or r.status not in ('submitted', 'escalated') then raise exception 'this request is already decided'; end if;
  is_owner := public.member_has_role(r.outlet_id, p_by, array['owner']::public.app_role[]);
  is_gm := public.member_has_role(r.outlet_id, p_by, array['gm']::public.app_role[]);
  if not (is_owner or is_gm) then raise exception 'only the GM or the owner decides requests'; end if;
  if r.status = 'escalated' and not is_owner then raise exception 'this one waits for the owner'; end if;
  self := p_by = r.created_by;
  if self and not is_owner then raise exception 'you asked for this, so the owner decides it'; end if;
  if p_action not in ('approve', 'escalate', 'reject') then raise exception 'unknown action %', p_action; end if;
  if p_action = 'reject' and v_note is null then raise exception 'say why in a note'; end if;
  if p_action = 'escalate' and (r.status <> 'submitted' or is_owner) then raise exception 'only the GM sends a request on to the owner'; end if;
  major := public.policy_value(r.outlet_id, 'majorAmount');
  if not is_owner and coalesce(r.estimate_kobo, 0) >= major then
    if p_action = 'approve' then
      raise exception 'at % or more the owner decides: send it on with a note', public.money_text(major);
    end if;
    if p_action = 'escalate' and v_note is null then raise exception 'say in a note why it should go ahead'; end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_action = 'escalate' then
    update public.requests set status = 'escalated', escalated_by = p_by, escalated_at = public.kanjo_now(), note = coalesce(v_note, note) where id = r.id;
  else
    update public.requests set status = case p_action when 'approve' then 'approved' else 'rejected' end, decided_by = p_by,
      decided_at = public.kanjo_now(), self_approved = self, note = coalesce(v_note, note)
    where id = r.id;
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('status', case p_action when 'approve' then 'approved' when 'escalate' then 'escalated' else 'rejected' end);
end $$;

-- ---------------------------------------------------------------- costs learn staff spends and request costs
alter table public.costs drop constraint costs_paid_by_check;
alter table public.costs add constraint costs_paid_by_check check (paid_by in ('bank', 'cash', 'accrued', 'staff'));
alter table public.costs
  add column source text not null default 'typed' check (source in ('typed', 'staff', 'request')),
  add column owed_to uuid references public.people(id),              -- who paid from their own pocket (paid_by 'staff')
  add column request_id bigint unique references public.requests(id),
  add column spent_on date,                                          -- the date on the bill
  add column waits_for text not null default 'owner' check (waits_for in ('gm', 'owner')),
  add column forwarded_by uuid references public.people(id),
  add column forwarded_at timestamptz,
  add column looks_like bigint references public.costs(id),          -- an earlier spend with the same amount and date
  add constraint costs_owed_to_staff check ((paid_by = 'staff') = (owed_to is not null)),
  add constraint costs_request_source check ((source = 'request') = (request_id is not null));

-- public.guard_costs(), from 20261101000001_owners_money.sql: who is owed, where it came from and the bill's date stay as
-- written; while it waits it may be sent on to the owner.
create or replace function public.guard_costs() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception 'costs change only through their database functions'; end if;
  if tg_op = 'DELETE' then raise exception 'costs are never deleted'; end if;
  if tg_op = 'UPDATE' then
    if new.amount_kobo <> old.amount_kobo or new.proposed_by <> old.proposed_by or new.paid_by <> old.paid_by
       or new.source <> old.source or new.owed_to is distinct from old.owed_to or new.request_id is distinct from old.request_id
       or new.spent_on is distinct from old.spent_on then
      raise exception 'a cost keeps its amount, author and how it was paid';
    end if;
    if new.waits_for <> old.waits_for and not (old.status = 'proposed' and old.waits_for = 'gm' and new.waits_for = 'owner') then
      raise exception 'a cost goes up to the owner, never back';
    end if;
    -- Once decided, the only change left is linking the entry it posted.
    if old.status <> 'proposed' and (new.status <> old.status or new.head <> old.head or old.entry_id is not null) then
      raise exception 'a decided cost is frozen';
    end if;
  end if;
  return coalesce(new, old);
end $$;

-- The GM sees the costs that come to them (staff spends and request costs) and their own.
create policy costs_gm on public.costs for select to authenticated
  using (public.has_role(outlet_id, array['gm']::public.app_role[]) and source in ('staff', 'request'));
create policy costs_owed_to_me on public.costs for select to authenticated using (owed_to = auth.uid());

-- Photos behind a cost: the evidence store keeps them beside the bill photos, so the same photo can't stand behind a
-- supplier bill and a spend.
alter table public.evidence alter column document_id drop not null;
alter table public.evidence add column cost_id bigint references public.costs(id);
alter table public.evidence add constraint evidence_one_record check (num_nonnulls(document_id, cost_id) = 1);
alter table public.evidence drop constraint evidence_kind_check;
alter table public.evidence add constraint evidence_kind_check
  check (kind in ('bill_photo', 'goods_photo', 'slip_photo', 'payment_proof', 'email', 'message', 'cost_photo'));
create index evidence_cost on public.evidence (cost_id);
create policy evidence_follows_cost on public.evidence for select to authenticated
  using (cost_id is not null and exists (select 1 from public.costs c where c.id = cost_id));

-- A photo for a cost: a JPEG, PNG, WebP or HEIC the server stored under its fingerprint, never one already on file.
create or replace function public.attach_cost_photo(c public.costs, p_photo jsonb, p_by uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare eid bigint;
begin
  if p_photo is null then return null; end if;
  if coalesce(p_photo->>'sha256', '') !~ '^[0-9a-f]{64}$' or coalesce(p_photo->>'path', '') = ''
     or coalesce(p_photo->>'mime', '') not in ('image/jpeg', 'image/png', 'image/webp', 'image/heic')
     or coalesce((p_photo->>'bytes')::int, 0) <= 0 then
    raise exception 'the photo didn''t arrive whole: take it again';
  end if;
  if exists (select 1 from public.evidence where outlet_id = c.outlet_id and sha256 = p_photo->>'sha256') then
    raise exception 'this photo is already attached to another record';
  end if;
  insert into public.evidence (outlet_id, cost_id, kind, storage_path, sha256, mime, bytes, uploaded_by)
  values (c.outlet_id, c.id, 'cost_photo', p_photo->>'path', p_photo->>'sha256', p_photo->>'mime', (p_photo->>'bytes')::int, p_by)
  returning id into eid;
  return eid;
end $$;

-- public.post_cost(costs, jsonb), from 20261101000001_owners_money.sql: paid by staff credits 2210 Owed to staff.
create or replace function public.post_cost(c public.costs, p_entry jsonb) returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare l jsonb := p_entry->'lines';
begin
  if p_entry is null or jsonb_typeof(l) <> 'array' or jsonb_array_length(l) <> 2 or public.entry_side(l, c.head, 'debit') <> c.amount_kobo
     or public.entry_side(l, case c.paid_by when 'bank' then '1020' when 'cash' then '1000' when 'staff' then '2210' else '2200' end, 'credit') <> c.amount_kobo then
    raise exception 'the entry doesn''t match the cost';
  end if;
  return public.post_entry(c.outlet_id, public.business_date_for(public.kanjo_now()), 'cost', p_entry->>'memo', 'cost:' || c.id, l, p_entry->>'rule_version', c.proposed_by);
end $$;

-- How a cost was paid, in words for a notice.
create or replace function public.paid_words(p_paid_by text) returns text
language sql immutable as $$
  select case p_paid_by when 'cash' then ' from the till' when 'bank' then ' by bank' when 'staff' then ', paid from their own pocket' else ', still owed' end
$$;

-- ---------------------------------------------------------------- staff hand in bills
-- Anyone working at the outlet hands in what they spent on its behalf, with a photo of the bill: from their own pocket
-- (owed back to them) or from the till. The owner's own posts at once; the GM's waits for the owner; anyone else's waits
-- for the GM (the owner where there is no GM), who sends one at or above the major amount on to the owner.
-- The same photo twice is refused; the same person handing in the same amount for the same day again must say why.
create or replace function public.submit_staff_spend(p_outlet uuid, p_by uuid, p_what text, p_amount bigint, p_head text, p_paid_by text,
  p_spent_on date, p_photo jsonb, p_note text default null, p_entry jsonb default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; owner boolean := public.member_has_role(p_outlet, p_by, array['owner']::public.app_role[]);
        gm boolean := public.member_has_role(p_outlet, p_by, array['gm']::public.app_role[]); eid bigint; twin bigint;
        v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), ''); today date := public.business_date_for(public.kanjo_now());
        oldest int := public.policy_value(p_outlet, 'maxBillAgeDays');
begin
  if not public.member_has_role(p_outlet, p_by, array['staff', 'gm', 'owner']::public.app_role[]) then raise exception 'this person doesn''t work at this outlet'; end if;
  if char_length(btrim(coalesce(p_what, ''))) < 2 then raise exception 'say what it was for'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'the amount must be more than zero'; end if;
  if p_head is null or p_head not in ('6100', '6200', '6300', '6400', '6500', '6600', '6700', '6800') then raise exception 'pick the kind of cost'; end if;
  if p_paid_by not in ('staff', 'cash') then raise exception 'say whether you paid it yourself or from the till'; end if;
  if p_spent_on is null or p_spent_on > today then raise exception 'pick the day on the bill, today or earlier'; end if;
  if p_spent_on < today - oldest then raise exception 'bills older than % days aren''t accepted: give it to the owner', oldest; end if;
  if p_photo is null then raise exception 'add a photo of the bill'; end if;
  perform pg_advisory_xact_lock(hashtext('spend:' || p_outlet));   -- two taps at once: the second sees the first
  select id into twin from public.costs
  where outlet_id = p_outlet and source = 'staff' and proposed_by = p_by and amount_kobo = p_amount and spent_on = p_spent_on and status <> 'rejected'
  order by id limit 1;
  if twin is not null and v_note is null then
    raise exception 'you already handed in % for %: if this is another bill, say so in a note', public.money_text(p_amount), public.day_label(p_spent_on);
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, status, proposed_by, decided_by, decided_at,
                            self_approved, source, owed_to, spent_on, waits_for, looks_like, note)
  values (p_outlet, today, btrim(p_what), btrim(p_what), p_amount, p_head, 'person', p_paid_by,
          case when owner then 'posted' else 'proposed' end, p_by, case when owner then p_by end, case when owner then public.kanjo_now() end,
          owner, 'staff', case when p_paid_by = 'staff' then p_by end, p_spent_on, case when gm or owner then 'owner' else 'gm' end, twin, v_note)
  returning * into c;
  perform public.attach_cost_photo(c, p_photo, p_by);
  if owner then
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    perform public.notify(p_outlet, case when gm then '{owner}' else '{gm}' end::text[], null, 'cost', 'Spend to approve',
      public.person_name(p_by) || ': ' || c.what || ', ' || public.money_text(c.amount_kobo) || public.paid_words(c.paid_by)
      || case when twin is not null then '. Same amount and day as an earlier one: ' || v_note else '' end, '/costs', p_by);
  end if;
  perform set_config('kanjo.writer', '', true);
  return jsonb_build_object('cost_id', c.id, 'status', c.status, 'entry_id', eid, 'looks_like', twin);
end $$;

-- The GM sends a cost waiting for them on to the owner, with a note: the only thing they can do at or above the major
-- amount.
create or replace function public.forward_cost(p_cost bigint, p_by uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare c public.costs%rowtype; v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
  select * into c from public.costs where id = p_cost for update;
  if not found or c.status <> 'proposed' then raise exception 'this cost is already decided'; end if;
  if not public.member_has_role(c.outlet_id, p_by, array['gm']::public.app_role[]) then raise exception 'only the GM sends a cost on to the owner'; end if;
  if c.waits_for <> 'gm' then raise exception 'this one already waits for the owner'; end if;
  if v_note is null then raise exception 'say in a note why it should go ahead'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.costs set waits_for = 'owner', forwarded_by = p_by, forwarded_at = public.kanjo_now(), note = v_note where id = c.id;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(c.outlet_id, '{owner}', null, 'cost', 'Cost sent on to you',
    public.person_name(p_by) || ' sent on ' || c.what || ', ' || public.money_text(c.amount_kobo) || ': ' || v_note, '/costs', p_by);
  perform public.notify(c.outlet_id, null, array[c.proposed_by], 'cost', 'Your spend went to the owner', c.what || ', ' || public.money_text(c.amount_kobo), '/costs', p_by);
end $$;

-- public.decide_cost(bigint, uuid, boolean, text, text, jsonb), from 20261206000002_business_scoped_functions.sql: a cost
-- waiting for the GM is decided by the GM (below the major amount, never their own) or the owner; one waiting for the
-- owner, by the owner. The person owed is told too.
create or replace function public.decide_cost(p_cost bigint, p_by uuid, p_approve boolean, p_note text default null, p_head text default null, p_entry jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; eid bigint; v_note text := nullif(btrim(coalesce(p_note, '')), ''); tnote text; major bigint;
        owner boolean; gm boolean;
begin
  select * into c from public.costs where id = p_cost for update;
  if not found or c.status <> 'proposed' then raise exception 'this cost is already decided'; end if;
  owner := public.member_has_role(c.outlet_id, p_by, array['owner']::public.app_role[]);
  gm := public.member_has_role(c.outlet_id, p_by, array['gm']::public.app_role[]);
  if not owner then
    if c.waits_for <> 'gm' or not gm then raise exception 'only the owner approves costs'; end if;
    if p_by = c.proposed_by then raise exception 'you handed this in, so the owner decides it'; end if;
    major := public.policy_value(c.outlet_id, 'majorAmount');
    if p_approve and c.amount_kobo >= major then
      raise exception 'at % or more the owner decides: send it on with a note', public.money_text(major);
    end if;
  end if;
  if not p_approve and v_note is null then raise exception 'say why in a note'; end if;
  if p_head is not null and p_head not in ('6100', '6200', '6300', '6400', '6500', '6600', '6700', '6800') then raise exception 'pick the kind of cost'; end if;
  if p_approve and c.paid_by = 'cash' and public.check_till(c.outlet_id, c.amount_kobo, v_note) then tnote := v_note; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if p_approve then
    update public.costs set head = coalesce(p_head, head), head_source = case when p_head is not null and p_head <> head then 'person' else head_source end,
      status = 'posted', decided_by = p_by, decided_at = public.kanjo_now(), note = coalesce(v_note, note), till_note = tnote
    where id = c.id returning * into c;
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  else
    update public.costs set status = 'rejected', decided_by = p_by, decided_at = public.kanjo_now(), note = v_note where id = c.id;
  end if;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(c.outlet_id, null, array[c.proposed_by, c.owed_to, c.forwarded_by], 'cost',
    case when p_approve then case when c.paid_by = 'staff' then 'Spend approved: owed to you' else 'Cost approved' end else 'Cost not approved' end,
    c.what || ', ' || public.money_text(c.amount_kobo) || coalesce(': ' || v_note, '.'), '/costs', p_by);
  return jsonb_build_object('status', case when p_approve then 'posted' else 'rejected' end, 'entry_id', eid);
end $$;

-- ---------------------------------------------------------------- paying staff back
create table public.staff_repayments (
  id bigint generated always as identity primary key,
  outlet_id uuid not null references public.outlets(id),
  cost_id bigint not null unique references public.costs(id),
  person_id uuid not null references public.people(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  paid_from text not null check (paid_from in ('cash', 'bank')),
  paid_by uuid not null references public.people(id),
  entry_id bigint not null unique references public.journal_entries(id),
  created_at timestamptz not null default now()
);
create index staff_repayments_person on public.staff_repayments (outlet_id, person_id);
create or replace function public.guard_staff_repayments() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('kanjo.writer', true), '') <> 'fn' then raise exception 'repayments are recorded only through their database function'; end if;
  return new;
end $$;
create trigger staff_repayments_guard before insert on public.staff_repayments for each row execute function public.guard_staff_repayments();
create trigger staff_repayments_kept before update or delete on public.staff_repayments for each row execute function public.forbid_edit();
create trigger staff_repayments_no_truncate before truncate on public.staff_repayments for each statement execute function public.forbid_edit();
alter table public.staff_repayments enable row level security;
create policy repayments_managers on public.staff_repayments for select to authenticated
  using (public.has_role(outlet_id, array['owner', 'accountant', 'gm']::public.app_role[]));
create policy repayments_mine on public.staff_repayments for select to authenticated using (person_id = auth.uid());
revoke all on public.staff_repayments from anon, authenticated;
grant select on public.staff_repayments to authenticated;
grant all on public.staff_repayments to service_role;

-- A posted spend owed to someone is paid back whole: from the till by the GM or the owner (only what the till holds:
-- short, it stays owed), or from the bank by the owner. Dr 2210, Cr the till or the bank, posted like every cash movement.
create or replace function public.repay_staff(p_cost bigint, p_by uuid, p_paid_from text, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c public.costs%rowtype; l jsonb := p_entry->'lines'; eid bigint; rid bigint;
begin
  select * into c from public.costs where id = p_cost for update;
  if not found or c.paid_by <> 'staff' then raise exception 'that isn''t a spend owed to staff'; end if;
  if c.status <> 'posted' then raise exception 'only an approved spend is paid back'; end if;
  if exists (select 1 from public.staff_repayments where cost_id = c.id) then raise exception 'this spend is already paid back'; end if;
  if p_paid_from not in ('cash', 'bank') then raise exception 'say whether it was paid from the till or the bank'; end if;
  if p_paid_from = 'bank' and not public.member_has_role(c.outlet_id, p_by, array['owner']::public.app_role[]) then
    raise exception 'only the owner pays back from the bank';
  end if;
  if not public.member_has_role(c.outlet_id, p_by, array['gm', 'owner']::public.app_role[]) then raise exception 'only the GM or the owner pays staff back'; end if;
  if p_entry is null or jsonb_typeof(l) <> 'array' or jsonb_array_length(l) <> 2 or public.entry_side(l, '2210', 'debit') <> c.amount_kobo
     or public.entry_side(l, case p_paid_from when 'bank' then '1020' else '1000' end, 'credit') <> c.amount_kobo then
    raise exception 'the entry doesn''t match the repayment';
  end if;
  if p_paid_from = 'cash' then
    perform pg_advisory_xact_lock(hashtext('till:' || c.outlet_id));
    if c.amount_kobo > public.till_now(c.outlet_id) then   -- short: refused, it stays owed
      raise exception 'the till holds only %: it stays owed until there is cash, or the owner pays it by bank', public.money_text(greatest(public.till_now(c.outlet_id), 0));
    end if;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  eid := public.post_entry(c.outlet_id, public.business_date_for(public.kanjo_now()), 'payment', p_entry->>'memo', 'repay:' || c.id, l, p_entry->>'rule_version', p_by);
  insert into public.staff_repayments (outlet_id, cost_id, person_id, amount_kobo, paid_from, paid_by, entry_id)
  values (c.outlet_id, c.id, c.owed_to, c.amount_kobo, p_paid_from, p_by, eid) returning id into rid;
  perform set_config('kanjo.writer', '', true);
  perform public.notify(c.outlet_id, null, array[c.owed_to], 'cost', 'Paid back',
    c.what || ', ' || public.money_text(c.amount_kobo) || case p_paid_from when 'cash' then ' from the till.' else ' by bank.' end, '/spends', p_by);
  return jsonb_build_object('repayment_id', rid, 'entry_id', eid);
end $$;

-- What the outlet owes each person for spends approved and not yet paid back.
create or replace function public.owed_to_staff(p_outlet uuid) returns table (person_id uuid, owed_kobo bigint, spends int)
language sql stable security definer set search_path = public as $$
  select c.owed_to, sum(c.amount_kobo)::bigint, count(*)::int
  from public.costs c
  where c.outlet_id = p_outlet and c.paid_by = 'staff' and c.status = 'posted'
    and not exists (select 1 from public.staff_repayments r where r.cost_id = c.id)
  group by c.owed_to
$$;

-- ---------------------------------------------------------------- a request marked done posts what it cost
-- Whoever asked, the GM or the owner marks an approved request done and says what it actually cost, how it was paid
-- (from the till, by bank, still owed to the supplier, or from their own pocket) and the kind of cost, with a photo of the
-- bill for cash or a pocket spend. Nothing spent: close_request. It posts at once when the owner marks it, or when the
-- actual is below the major amount and no more than 20% over the estimate and the GM marks it, or whoever asked marks it
-- within an estimate. Otherwise it waits: for the owner when it is at or above the major amount or more than 20% over,
-- else for the GM.
create or replace function public.complete_request(p_request bigint, p_by uuid, p_actual bigint, p_paid_by text, p_head text,
  p_photo jsonb, p_note text, p_entry jsonb default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.requests%rowtype; c public.costs%rowtype; owner boolean; gm boolean; major bigint; big boolean; posts boolean; eid bigint;
        v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), ''); tnote text; waits text;
begin
  select * into r from public.requests where id = p_request for update;
  if not found or r.status <> 'approved' then raise exception 'only an approved request can be marked done'; end if;
  owner := public.member_has_role(r.outlet_id, p_by, array['owner']::public.app_role[]);
  gm := public.member_has_role(r.outlet_id, p_by, array['gm']::public.app_role[]);
  if p_by <> r.created_by and not (owner or gm) then raise exception 'only whoever asked, the GM or the owner marks it done'; end if;
  if p_actual is null or p_actual <= 0 then raise exception 'type what it actually cost'; end if;
  if p_paid_by not in ('cash', 'bank', 'accrued', 'staff') then raise exception 'say how it was paid'; end if;
  if p_paid_by = 'bank' and not owner then raise exception 'only the owner pays by bank: pick how it was really paid'; end if;
  if p_head is null or p_head not in ('6100', '6200', '6300', '6400', '6500', '6600', '6700', '6800') then raise exception 'pick the kind of cost'; end if;
  if p_paid_by in ('cash', 'staff') and p_photo is null then raise exception 'add a photo of the bill'; end if;
  major := public.policy_value(r.outlet_id, 'majorAmount');
  big := p_actual >= major or public.over_estimate(p_actual, r.estimate_kobo);
  posts := owner or (not big and (gm or (r.estimate_kobo is not null and p_actual <= r.estimate_kobo)));
  waits := case when big then 'owner' else 'gm' end;
  if posts and p_paid_by = 'cash' and public.check_till(r.outlet_id, p_actual, v_note) then tnote := v_note; end if;
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, status, proposed_by, decided_by, decided_at,
                            self_approved, source, owed_to, request_id, waits_for, note, till_note)
  values (r.outlet_id, public.business_date_for(public.kanjo_now()), r.title, r.title, p_actual, p_head, 'person', p_paid_by,
          case when posts then 'posted' else 'proposed' end, p_by, case when posts then p_by end, case when posts then public.kanjo_now() end,
          posts, 'request', case when p_paid_by = 'staff' then p_by end, r.id, case when posts then 'owner' else waits end, v_note, tnote)
  returning * into c;
  perform public.attach_cost_photo(c, p_photo, p_by);
  if posts then
    eid := public.post_cost(c, p_entry);
    update public.costs set entry_id = eid where id = c.id;
  end if;
  update public.requests set status = 'done', done_by = p_by, done_at = public.kanjo_now(), note = coalesce(v_note, note) where id = r.id;
  perform set_config('kanjo.writer', '', true);
  if not posts then
    perform public.notify(r.outlet_id, array[waits], null, 'cost', 'Request cost to approve',
      public.person_name(p_by) || ': “' || r.title || '” cost ' || public.money_text(p_actual) || public.paid_words(p_paid_by)
      || case when r.estimate_kobo is not null then ' (estimate ' || public.money_text(r.estimate_kobo) || ')' else '' end
      || coalesce('. ' || v_note, ''), '/costs', p_by);
  end if;
  return jsonb_build_object('cost_id', c.id, 'status', c.status, 'entry_id', eid, 'waits_for', case when posts then null else waits end);
end $$;

-- ---------------------------------------------------------------- privileges
do $$
declare f text;
begin
  foreach f in array array[
    'public.approvers(uuid)', 'public.attach_cost_photo(public.costs, jsonb, uuid)',
    'public.submit_staff_spend(uuid, uuid, text, bigint, text, text, date, jsonb, text, jsonb)', 'public.forward_cost(bigint, uuid, text)',
    'public.repay_staff(bigint, uuid, text, jsonb)', 'public.owed_to_staff(uuid)',
    'public.complete_request(bigint, uuid, bigint, text, text, jsonb, text, jsonb)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
