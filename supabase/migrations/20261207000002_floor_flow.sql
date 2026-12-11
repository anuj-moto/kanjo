-- Kanjō M2, part 2: a table's night, from the first order to the paid bill.
--
-- The functions that move a table through its night at an outlet that runs tables (outlets.sales_source = 'tables'):
--   - the guest's side, from the QR code (the table's token) and the phone's own id: the guest page's whole state in one
--     read (guest_view), placing an order (it waits for a waiter, within rate limits), cancelling it while it waits, and
--     asking for the bill once the phone has joined the table's visit;
--   - the waiter's side: accepting a guest's order (which opens the table's visit, or adds to it, and joins the phone to
--     it) or declining it with a reason, taking an order at the table (straight to the stations), serving dishes,
--     cancelling a dish before the kitchen starts it, asking for a void after, asking for a discount, and taking the
--     payment in parts (cash, card, UPI) with tips, which gives the bill the outlet's next GST invoice number;
--   - the kitchen's and the bar's side: starting a ticket (one order at one station) and marking it ready;
--   - the managers' side: deciding voids and discounts, and reopening a paid bill until the day's till is counted.
-- Every function is the server's alone (the service key), checks who is asking (p_by) or the table's token first, locks
-- the visit before changing it or anything on it, is safe to repeat (a key, or the state it finds), bumps the visit's
-- and the outlet's rev, and answers the live-update channels to ping. The bill maths stays in bill_totals (part 1).
-- An outlet's sales source can't change while it has an open table or a business day that isn't closed.

-- ---------------------------------------------------------------- the rates a bill was paid at
-- The GST invoice shows the rates in force when the bill was paid, not today's: they are snapshotted with the totals at
-- payment (and cleared with them on a reopen). Signed-in people read them as they read the rest of the visit.
alter table public.visits
  add column gst_rate_bp int check (gst_rate_bp in (500, 1800)),
  add column service_charge_bp int check (service_charge_bp between 0 and 2000);
grant select (gst_rate_bp, service_charge_bp) on public.visits to authenticated;

-- ---------------------------------------------------------------- shared pieces
-- The table a guest's QR token opens: an active table at an outlet that runs tables, of an active business. All nulls
-- otherwise: an unknown or replaced token, a table switched off, an outlet back on the POS report, a suspended business.
create or replace function public.floor_guest_table(p_token text) returns public.dining_tables
language sql stable security definer set search_path = public as $$
  select t.* from public.dining_tables t
  join public.outlets o on o.id = t.outlet_id
  join public.businesses b on b.id = o.business_id
  where t.token = p_token and t.active and o.sales_source = 'tables' and b.status = 'active'
$$;

-- A table's name as the screens show it (tableName in the app): "Table 5" for a number, else the label itself.
create or replace function public.floor_table_name(p_table uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when btrim(label) ~ '^[0-9]+$' then 'Table ' || btrim(label) else label end from public.dining_tables where id = p_table
$$;

-- Whose bell a waiter's void, or discount within the limit, rings: the outlet's GM, or its owner where no GM holds a live
-- place (an owner-run restaurant), so a request that holds up the bill always reaches someone who can decide it.
create or replace function public.floor_approvers(p_outlet uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from public.memberships m
                           where m.outlet_id = p_outlet and m.role = 'gm'
                             and public.membership_live(m.outlet_id, m.active_from, m.active_to, m.ended_at))
              then '{gm}'::text[] else '{owner}'::text[] end
$$;

-- A reason someone gives (a decline, a cancel, a void, a discount, a reopen): spaces tidied, 3 to 200 characters.
create or replace function public.floor_reason(p_reason text) returns text
language plpgsql immutable as $$
declare r text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
begin
  if char_length(r) not between 3 and 200 then raise exception 'give a reason of 3 to 200 characters'; end if;
  return r;
end $$;

-- An optional note: spaces tidied, blank is none, at most p_max characters.
create or replace function public.floor_note(p_note text, p_max int) returns text
language plpgsql immutable as $$
declare n text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
  if char_length(n) > p_max then raise exception 'keep the note to % characters', p_max; end if;
  return n;
end $$;

-- The dishes of an order as sent, checked for shape: 1 to 30 items of {dish_id, qty 1–20, note up to 120 characters},
-- 40 units at most in all. Answers them tidied ([{dish_id, qty, note}], in the order sent). Prices and names are never
-- read from here: they are copied from the menu.
create or replace function public.floor_items(p_lines jsonb) returns jsonb
language plpgsql immutable as $$
declare
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  it jsonb; d text; q text; n text;
  items jsonb := '[]';
  units int := 0;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'add at least one dish to the order';
  end if;
  if jsonb_array_length(p_lines) > 30 then raise exception 'an order can have at most 30 items'; end if;
  for it in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(it) <> 'object' then raise exception 'each item of the order is a dish and how many'; end if;
    d := lower(btrim(coalesce(it->>'dish_id', '')));
    if d !~ uuid_re then raise exception 'pick the dishes from the menu'; end if;
    q := btrim(coalesce(it->>'qty', ''));
    if q !~ '^[0-9]{1,2}$' or q::int not between 1 and 20 then raise exception 'order 1 to 20 of each dish'; end if;
    n := nullif(btrim(regexp_replace(coalesce(it->>'note', ''), '\s+', ' ', 'g')), '');
    if char_length(n) > 120 then raise exception 'keep each dish''s note to 120 characters'; end if;
    units := units + q::int;
    items := items || jsonb_build_array(jsonb_build_object('dish_id', d, 'qty', q::int, 'note', n));
  end loop;
  if units > 40 then raise exception 'an order can have at most 40 dishes in all'; end if;
  return items;
end $$;

-- Every dish of the order is on the outlet's menu (active, in an active category) and not sold out.
create or replace function public.floor_items_check(p_outlet uuid, p_items jsonb) returns void
language plpgsql stable security definer set search_path = public as $$
declare bad record;
begin
  select d.name, (d.id is null or not d.active or not c.active) as gone into bad
  from jsonb_array_elements(p_items) e
  left join public.dishes d on d.id = (e->>'dish_id')::uuid and d.outlet_id = p_outlet
  left join public.menu_categories c on c.id = d.category_id
  where d.id is null or not d.active or not c.active or not d.available
  order by 2 desc
  limit 1;
  if found then
    if bad.gone then raise exception 'one of the dishes isn''t on the menu any more'; end if;
    raise exception '% is sold out', bad.name;
  end if;
end $$;

-- What an order holds, for telling a repeat from a different order under the same key: per dish and note, how many.
create or replace function public.floor_items_key(p_items jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_array(x.dish_id, x.note, x.qty) order by x.dish_id, x.note), '[]'::jsonb)
  from (select (e->>'dish_id')::uuid as dish_id, e->>'note' as note, sum((e->>'qty')::int) as qty
        from jsonb_array_elements(p_items) e group by 1, 2) x
$$;

create or replace function public.floor_order_key(p_order bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(x.dish_id, x.note, x.qty) order by x.dish_id, x.note), '[]'::jsonb)
  from (select l.dish_id, l.note, count(*) as qty from public.table_order_lines l where l.order_id = p_order group by 1, 2) x
$$;

-- The order's lines, one per unit, waiting: the dish's name, price, preparation time and station copied from the menu.
create or replace function public.floor_add_lines(p_order bigint, p_outlet uuid, p_visit uuid, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare prev text := current_setting('kanjo.writer', true);
begin
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.table_order_lines (order_id, outlet_id, visit_id, dish_id, name, price_kobo, prep_minutes, station_id, note, status, created_at)
  select p_order, p_outlet, p_visit, d.id, d.name, d.price_kobo, d.prep_minutes, d.station_id, e.item->>'note', 'waiting', public.kanjo_now()
  from jsonb_array_elements(p_items) with ordinality e(item, k)
  join public.dishes d on d.id = (e.item->>'dish_id')::uuid and d.outlet_id = p_outlet
  cross join lateral generate_series(1, (e.item->>'qty')::int) u(n)
  order by e.k, u.n;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
end $$;

-- An accepted order goes on: its waiting lines join the visit, each new (or ready at once when it takes no
-- preparation), and each station gets one ticket for the order's dishes it makes.
create or replace function public.floor_accept_lines(p_order bigint, p_visit uuid) returns void
language plpgsql security definer set search_path = public as $$
declare at_ timestamptz := public.kanjo_now(); prev text := current_setting('kanjo.writer', true);
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.table_order_lines
  set visit_id = p_visit, status = case when prep_minutes = 0 then 'ready' else 'new' end,
      ready_at = case when prep_minutes = 0 then at_ end
  where order_id = p_order and status = 'waiting';
  insert into public.station_tickets (outlet_id, order_id, station_id, created_at)
  select distinct l.outlet_id, l.order_id, l.station_id, at_ from public.table_order_lines l
  where l.order_id = p_order and l.status = 'new' and l.ticket_id is null
  on conflict (order_id, station_id) do nothing;
  update public.table_order_lines l set ticket_id = s.id
  from public.station_tickets s
  where l.order_id = p_order and l.status = 'new' and l.ticket_id is null and s.order_id = l.order_id and s.station_id = l.station_id;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
end $$;

-- After dishes of a visit are served, cancelled or voided: a discount still asked for on a dish that is gone is refused
-- (it can't count any more, and it mustn't hold up the payment), and a ticket with nothing left to make or serve is
-- closed (served), so it leaves the station screens.
create or replace function public.floor_settle(p_visit uuid, p_lines bigint[]) returns void
language plpgsql security definer set search_path = public as $$
declare prev text := current_setting('kanjo.writer', true);
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.bill_discounts d set status = 'refused', decided_at = public.kanjo_now(), note = 'the dish was removed'
  where d.visit_id = p_visit and d.line_id = any (p_lines) and d.status = 'requested'
    and exists (select 1 from public.table_order_lines l where l.id = d.line_id and l.status in ('cancelled', 'voided'));
  update public.station_tickets s set status = 'served'
  where s.id in (select l.ticket_id from public.table_order_lines l where l.id = any (p_lines) and l.ticket_id is not null)
    and s.status <> 'served'
    and not exists (select 1 from public.table_order_lines l where l.ticket_id = s.id and l.status in ('new', 'preparing', 'ready'));
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
end $$;

-- Something on a visit changed: its rev goes up; the answer is the channel its joined phones listen to.
create or replace function public.bump_visit(p_visit uuid) returns text
language plpgsql security definer set search_path = public as $$
declare k text; prev text := current_setting('kanjo.writer', true);
begin
  perform set_config('kanjo.writer', 'fn', true);
  update public.visits set rev = rev + 1 where id = p_visit returning live_key into k;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return 'visit:' || k;
end $$;

-- Channels by name, without changing anything: the outlet's staff screens, a visit's phones, one phone's own orders at a
-- table (each left out when not given). A repeated request answers these (nothing changes, but the first answer may have
-- been lost before its pings went out); a change adds the phone's channel to the ones its bumps answered.
create or replace function public.floor_pings(p_outlet uuid, p_visit uuid, p_device uuid, p_table uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select jsonb_build_array('floor:' || live_key) from public.floor_settings where outlet_id = p_outlet), '[]'::jsonb)
         || coalesce((select jsonb_build_array('visit:' || live_key) from public.visits where id = p_visit), '[]'::jsonb)
         || coalesce((select jsonb_build_array('device:' || live_key) from public.visit_devices where device_id = p_device and table_id = p_table), '[]'::jsonb)
$$;

-- Each part of a payment gets its own key from the payment's: the same payment sent again finds the same parts.
create or replace function public.floor_part_key(p_key uuid, p_part int) returns uuid
language sql immutable as $$
  select md5(p_key::text || ':' || p_part)::uuid
$$;

-- The parts of a payment as sent, checked for shape: each {method cash / card / upi_transfer, amount_kobo > 0, tip_kobo
-- ≥ 0 (none is 0), tendered_kobo (cash only, at least the part and its tip)}, 20 parts at most. Answers them tidied, with
-- each cash part's change (tendered less the part and its tip).
create or replace function public.floor_parts(p_parts jsonb) returns jsonb
language plpgsql immutable as $$
declare
  part jsonb; m text; a text; tip text; tend text;
  parts jsonb := '[]';
begin
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' then raise exception 'give the payment as a list of parts'; end if;
  if jsonb_array_length(p_parts) > 20 then raise exception 'split a bill into at most 20 parts'; end if;
  for part in select value from jsonb_array_elements(p_parts) loop
    if jsonb_typeof(part) <> 'object' then raise exception 'each part of the payment is a method and an amount'; end if;
    m := lower(btrim(coalesce(part->>'method', '')));
    if m not in ('cash', 'card', 'upi_transfer') then raise exception 'each part is paid by cash, card or UPI'; end if;
    a := btrim(coalesce(part->>'amount_kobo', ''));
    if a !~ '^[0-9]{1,12}$' or a::bigint = 0 then raise exception 'each part needs an amount above zero, in whole paise'; end if;
    tip := btrim(coalesce(part->>'tip_kobo', '0'));
    if tip ~ '^-' then raise exception 'a tip can''t be negative'; end if;
    if tip !~ '^[0-9]{1,12}$' then raise exception 'give the tip in whole paise'; end if;
    tend := nullif(btrim(coalesce(part->>'tendered_kobo', '')), '');
    if tend is not null then
      if m <> 'cash' then raise exception 'only a cash part has an amount tendered'; end if;
      if tend !~ '^[0-9]{1,12}$' then raise exception 'give the cash tendered in whole paise'; end if;
      if tend::bigint < a::bigint + tip::bigint then raise exception 'the cash tendered is less than the part and its tip'; end if;
    end if;
    parts := parts || jsonb_build_array(jsonb_build_object('method', m, 'amount_kobo', a::bigint, 'tip_kobo', tip::bigint,
      'tendered_kobo', tend::bigint, 'change_kobo', case when tend is not null then tend::bigint - a::bigint - tip::bigint end));
  end loop;
  return parts;
end $$;

-- ---------------------------------------------------------------- the guest page
-- Everything the guest page shows, in one read (it is read every few seconds): the restaurant (the outlet's name, else
-- the business's), its colour and logo, the table, whether guests may order, the revs, the channels this phone listens
-- to, and the orders: this phone's own of the last 12 hours that wait, were declined or were cancelled, and, once the
-- phone has joined the table's open visit, every accepted order of that visit (mine says whose) with the running total.
-- Null for an unknown or switched-off token (the page answers 404). A read writes nothing, for any caller: the phone's
-- row at the table is made by its first order (place_guest_order), and its own channel is answered only once that row
-- exists. A request with no phone yet (null, or the nil uuid the page sends before the browser has its device cookie)
-- sees the page as a newcomer: not joined, no orders, and only the menu's channel.
create or replace function public.guest_view(p_token text, p_device uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.dining_tables%rowtype;
  f public.floor_settings%rowtype;
  v public.visits%rowtype;
  dev public.visit_devices%rowtype;
  o_name text;
  joined boolean;
  total bigint;
  orders jsonb;
  since timestamptz := public.kanjo_now() - interval '12 hours';
  no_phone constant boolean := p_device is null or p_device = '00000000-0000-0000-0000-000000000000'::uuid;
begin
  t := public.floor_guest_table(p_token);
  if t.id is null then return null; end if;
  select * into f from public.floor_settings where outlet_id = t.outlet_id;
  select coalesce(nullif(btrim(o.name), ''), b.name) into o_name
  from public.outlets o join public.businesses b on b.id = o.business_id where o.id = t.outlet_id;
  if no_phone then
    return jsonb_build_object(
      'outlet', jsonb_build_object('id', t.outlet_id, 'name', o_name, 'brand_colour', f.brand_colour, 'logo_path', f.logo_path),
      'table', jsonb_build_object('label', t.label), 'guest_ordering', f.guest_ordering, 'rev', f.rev || '.' || f.menu_rev,
      'menu_rev', f.menu_rev, 'channels', jsonb_build_array('menu:' || f.menu_key), 'joined', false, 'bill_asked', false,
      'total_kobo', null, 'orders', '[]'::jsonb);
  end if;
  select * into dev from public.visit_devices where device_id = p_device and table_id = t.id;
  select * into v from public.visits where table_id = t.id and status = 'open';
  joined := coalesce(dev.visit_id = v.id, false);
  if joined then select b.total_kobo into total from public.bill_totals(v.id) b; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id, 'status', o.status, 'mine', o.device_id is not distinct from p_device, 'placed_at', o.created_at,
           'decline_reason', o.decline_reason,
           'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                               'id', l.id, 'name', l.name, 'price_kobo', l.price_kobo, 'note', l.note, 'status', l.status,
                               'prep_minutes', l.prep_minutes, 'started_at', l.started_at, 'due_at', s.due_at,
                               'ready_at', l.ready_at, 'served_at', l.served_at) order by l.id), '[]'::jsonb)
                     from public.table_order_lines l left join public.station_tickets s on s.id = l.ticket_id
                     where l.order_id = o.id))
         order by o.created_at, o.id), '[]'::jsonb)
  into orders
  from (select * from public.table_orders
        where table_id = t.id and device_id = p_device and status in ('waiting', 'declined', 'cancelled') and created_at > since
        union all
        select * from public.table_orders where joined and visit_id = v.id and status = 'accepted') o;

  return jsonb_build_object(
    'outlet', jsonb_build_object('id', t.outlet_id, 'name', o_name, 'brand_colour', f.brand_colour, 'logo_path', f.logo_path),
    'table', jsonb_build_object('label', t.label),
    'guest_ordering', f.guest_ordering,
    'rev', f.rev || '.' || f.menu_rev,
    'menu_rev', f.menu_rev,
    'channels', case when dev.device_id is not null then jsonb_build_array('device:' || dev.live_key) else '[]'::jsonb end
                || jsonb_build_array('menu:' || f.menu_key)
                || case when joined then jsonb_build_array('visit:' || v.live_key) else '[]'::jsonb end,
    'joined', joined,
    'bill_asked', joined and v.bill_asked_at is not null,
    'total_kobo', total,
    'orders', orders);
end $$;

-- ---------------------------------------------------------------- the guest orders
-- A guest's order from the table's QR code. It waits for a waiter: its lines are waiting, one per unit, copied from the
-- menu. It belongs to the table's open visit only if this phone has already joined it. Limits, so a phone or a
-- connection can't flood the floor: one waiting order per phone at this outlet (placed in the last 12 hours: the device
-- cookie is shared by every restaurant on the domain), 6 orders per phone in an hour, 3 waiting orders not yet on a visit
-- per table, 60 orders per connection (IP) in an hour at this outlet (a dining room's Wi-Fi, or a carrier's shared
-- address, puts many phones and other restaurants behind one IP). The same key answers the same order.
create or replace function public.place_guest_order(p_token text, p_device uuid, p_ip inet, p_lines jsonb, p_note text, p_key uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.dining_tables%rowtype;
  v public.visits%rowtype;
  dev public.visit_devices%rowtype;
  had public.table_orders%rowtype;
  n text;
  items jsonb;
  bound uuid;
  o_id bigint;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  t := public.floor_guest_table(p_token);
  if t.id is null then raise exception 'this table''s code no longer works'; end if;
  if p_device is null or p_device = '00000000-0000-0000-0000-000000000000'::uuid then raise exception 'open this table''s page again'; end if;
  n := public.floor_note(p_note, 200);
  items := public.floor_items(p_lines);
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtext('table-order:' || p_key::text));
    select * into had from public.table_orders where idem_key = p_key;
    if found then
      if had.source <> 'guest' or had.table_id <> t.id or had.device_id is distinct from p_device or had.note is distinct from n
         or public.floor_items_key(items) <> public.floor_order_key(had.id) then
        raise exception 'this order was already sent with different dishes';
      end if;
      return jsonb_build_object('order_id', had.id, 'pings', public.floor_pings(t.outlet_id, null, p_device, t.id));
    end if;
  end if;
  if not (select guest_ordering from public.floor_settings where outlet_id = t.outlet_id) then
    raise exception 'ordering from the table is switched off here: please ask your waiter';
  end if;
  perform public.floor_items_check(t.outlet_id, items);

  -- One guest order at a time per table, so the limits hold however fast the taps come.
  perform 1 from public.dining_tables where id = t.id for no key update;
  select * into v from public.visits where table_id = t.id and status = 'open' for update;
  select * into dev from public.visit_devices where device_id = p_device and table_id = t.id;
  bound := case when v.id is not null and dev.visit_id = v.id then v.id end;
  if exists (select 1 from public.table_orders where device_id = p_device and outlet_id = t.outlet_id and status = 'waiting'
             and created_at > public.kanjo_now() - interval '12 hours') then
    raise exception 'your last order is still waiting for the waiter';
  end if;
  if (select count(*) from public.table_orders where device_id = p_device and created_at > public.kanjo_now() - interval '1 hour') >= 6 then
    raise exception 'that''s a lot of orders from this phone in an hour: please ask your waiter';
  end if;
  if bound is null and (select count(*) from public.table_orders where table_id = t.id and status = 'waiting' and visit_id is null) >= 3 then
    raise exception 'orders from this table are already waiting for the waiter: please wait a moment';
  end if;
  if p_ip is not null and (select count(*) from public.table_orders
                           where ip = p_ip and outlet_id = t.outlet_id and created_at > public.kanjo_now() - interval '1 hour') >= 60 then
    raise exception 'too many orders from this connection: please ask your waiter';
  end if;

  perform set_config('kanjo.writer', 'fn', true);
  insert into public.visit_devices (device_id, table_id, outlet_id, last_ip, last_seen)
  values (p_device, t.id, t.outlet_id, p_ip, public.kanjo_now())
  on conflict (device_id, table_id) do update set last_ip = coalesce(excluded.last_ip, visit_devices.last_ip), last_seen = excluded.last_seen
  returning * into dev;
  insert into public.table_orders (outlet_id, table_id, visit_id, source, device_id, status, note, ip, idem_key, created_at)
  values (t.outlet_id, t.id, bound, 'guest', p_device, 'waiting', n, p_ip, p_key, public.kanjo_now())
  returning id into o_id;
  perform public.floor_add_lines(o_id, t.outlet_id, bound, items);
  if bound is not null then pv := public.bump_visit(bound); end if;
  pf := public.bump_floor(t.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('order_id', o_id, 'pings', jsonb_build_array(pf, 'device:' || dev.live_key));
end $$;

-- The guest takes back their own order while it still waits for the waiter.
create or replace function public.cancel_guest_order(p_token text, p_device uuid, p_order bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.dining_tables%rowtype;
  ord public.table_orders%rowtype;
  pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  t := public.floor_guest_table(p_token);
  if t.id is null then raise exception 'this table''s code no longer works'; end if;
  if p_device is null or p_device = '00000000-0000-0000-0000-000000000000'::uuid then raise exception 'open this table''s page again'; end if;
  select * into ord from public.table_orders where id = p_order;
  if not found or ord.table_id <> t.id or ord.device_id is distinct from p_device then raise exception 'that order isn''t yours to cancel'; end if;
  if ord.visit_id is not null then perform 1 from public.visits where id = ord.visit_id for update; end if;
  select * into ord from public.table_orders where id = p_order for update;
  if ord.status = 'cancelled' then
    return jsonb_build_object('pings', public.floor_pings(t.outlet_id, null, p_device, t.id));
  end if;
  if ord.status = 'accepted' then raise exception 'the waiter has already accepted this order'; end if;
  if ord.status = 'declined' then raise exception 'the waiter couldn''t take this order'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.table_orders set status = 'cancelled' where id = ord.id;
  update public.table_order_lines set status = 'cancelled', cancel_reason = 'cancelled by the guest' where order_id = ord.id and status = 'waiting';
  if ord.visit_id is not null then perform public.bump_visit(ord.visit_id); end if;
  pf := public.bump_floor(t.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('pings', jsonb_build_array(pf) || public.floor_pings(null, null, p_device, t.id));
end $$;

-- A phone that has joined the table's open visit asks for the bill (once; asking again changes nothing).
create or replace function public.ask_for_bill(p_token text, p_device uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.dining_tables%rowtype;
  v public.visits%rowtype;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  t := public.floor_guest_table(p_token);
  if t.id is null then raise exception 'this table''s code no longer works'; end if;
  if p_device is null or p_device = '00000000-0000-0000-0000-000000000000'::uuid then raise exception 'open this table''s page again'; end if;
  select * into v from public.visits where table_id = t.id and status = 'open' for update;
  if v.id is null or not exists (select 1 from public.visit_devices where device_id = p_device and table_id = t.id and visit_id = v.id) then
    raise exception 'your waiter hasn''t accepted an order from this phone yet';
  end if;
  if v.bill_asked_at is not null then
    return jsonb_build_object('pings', public.floor_pings(t.outlet_id, v.id, null, null));
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.visits set bill_asked_at = public.kanjo_now() where id = v.id;
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(t.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- ---------------------------------------------------------------- the waiter's decisions on guest orders
-- The waiter accepts a guest's order: it joins the table's open visit, or opens one (how many guests are at the table is
-- needed then; the visit's business day is fixed now, tables_day), its dishes go to the stations, and the phone that
-- sent it joins the visit (from now on it sees the whole table's orders and the bill).
create or replace function public.accept_guest_order(p_order bigint, p_by uuid, p_covers int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter accepts orders';
  ord public.table_orders%rowtype;
  v public.visits%rowtype;
  dev_key text;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into ord from public.table_orders where id = p_order;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(ord.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  perform 1 from public.outlets where id = ord.outlet_id for key share;
  perform 1 from public.dining_tables where id = ord.table_id for no key update;
  select * into v from public.visits where table_id = ord.table_id and status = 'open' for update;
  select * into ord from public.table_orders where id = p_order for update;
  if ord.status = 'accepted' then
    return jsonb_build_object('visit_id', ord.visit_id, 'pings', public.floor_pings(ord.outlet_id, ord.visit_id, ord.device_id, ord.table_id));
  end if;
  if ord.status = 'declined' then raise exception 'this order was declined'; end if;
  if ord.status = 'cancelled' then raise exception 'the guest cancelled this order'; end if;
  if ord.visit_id is not null and ord.visit_id is distinct from v.id then raise exception 'this order belongs to a bill that is closed'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  if v.id is null then
    if p_covers is null or p_covers not between 1 and 99 then raise exception 'say how many guests are at the table (1 to 99)'; end if;
    if not (select active from public.dining_tables where id = ord.table_id) then raise exception 'this table is switched off'; end if;
    insert into public.visits (outlet_id, table_id, business_date, covers, opened_by, created_at)
    values (ord.outlet_id, ord.table_id, public.tables_day(ord.outlet_id, public.kanjo_now()), p_covers, p_by, public.kanjo_now())
    returning * into v;
  end if;
  update public.table_orders set status = 'accepted', decided_by = p_by, decided_at = public.kanjo_now(), visit_id = v.id where id = ord.id;
  perform public.floor_accept_lines(ord.id, v.id);
  if ord.device_id is not null then
    insert into public.visit_devices (device_id, table_id, outlet_id, visit_id, last_seen)
    values (ord.device_id, ord.table_id, ord.outlet_id, v.id, public.kanjo_now())
    on conflict (device_id, table_id) do update set visit_id = excluded.visit_id
    returning live_key into dev_key;
  end if;
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(ord.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('visit_id', v.id, 'pings',
    jsonb_build_array(pf, pv) || case when dev_key is not null then jsonb_build_array('device:' || dev_key) else '[]'::jsonb end);
end $$;

-- The waiter declines a guest's order, with a reason the guest sees; its dishes are cancelled.
create or replace function public.decline_guest_order(p_order bigint, p_by uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter declines orders';
  ord public.table_orders%rowtype;
  r text;
  pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into ord from public.table_orders where id = p_order;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(ord.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  r := public.floor_reason(p_reason);
  if ord.visit_id is not null then perform 1 from public.visits where id = ord.visit_id for update; end if;
  select * into ord from public.table_orders where id = p_order for update;
  if ord.status = 'declined' then
    return jsonb_build_object('pings', public.floor_pings(ord.outlet_id, null, ord.device_id, ord.table_id));
  end if;
  if ord.status = 'accepted' then raise exception 'this order was already accepted'; end if;
  if ord.status = 'cancelled' then raise exception 'the guest cancelled this order'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.table_orders set status = 'declined', decided_by = p_by, decided_at = public.kanjo_now(), decline_reason = r where id = ord.id;
  update public.table_order_lines set status = 'cancelled', cancel_reason = r where order_id = ord.id and status = 'waiting';
  if ord.visit_id is not null then
    perform public.floor_settle(ord.visit_id, array(select id from public.table_order_lines where order_id = ord.id));
    perform public.bump_visit(ord.visit_id);
  end if;
  pf := public.bump_floor(ord.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'decline_guest_order', jsonb_build_object('outlet', ord.outlet_id, 'order', ord.id, 'table', ord.table_id, 'reason', r));
  return jsonb_build_object('pings', jsonb_build_array(pf) || public.floor_pings(null, null, ord.device_id, ord.table_id));
end $$;

-- ---------------------------------------------------------------- the waiter's own orders
-- The waiter takes an order at the table: it is accepted at once and goes straight to the stations, on the table's open
-- visit, or a new one (how many guests are at the table is needed then). The same key answers the same order.
create or replace function public.place_staff_order(p_table uuid, p_by uuid, p_lines jsonb, p_covers int, p_note text, p_key uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter takes orders';
  t public.dining_tables%rowtype;
  v public.visits%rowtype;
  had public.table_orders%rowtype;
  n text;
  items jsonb;
  o_id bigint;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into t from public.dining_tables where id = p_table;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(t.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  n := public.floor_note(p_note, 200);
  items := public.floor_items(p_lines);
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtext('table-order:' || p_key::text));
    select * into had from public.table_orders where idem_key = p_key;
    if found then
      if had.source <> 'staff' or had.table_id <> t.id or had.placed_by is distinct from p_by or had.note is distinct from n
         or public.floor_items_key(items) <> public.floor_order_key(had.id) then
        raise exception 'this order was already sent with different dishes';
      end if;
      return jsonb_build_object('order_id', had.id, 'visit_id', had.visit_id, 'pings', public.floor_pings(t.outlet_id, had.visit_id, null, null));
    end if;
  end if;
  perform public.floor_items_check(t.outlet_id, items);
  perform 1 from public.outlets where id = t.outlet_id for key share;
  perform 1 from public.dining_tables where id = t.id for no key update;
  select * into v from public.visits where table_id = t.id and status = 'open' for update;
  perform set_config('kanjo.writer', 'fn', true);
  if v.id is null then
    if p_covers is null or p_covers not between 1 and 99 then raise exception 'say how many guests are at the table (1 to 99)'; end if;
    if not t.active then raise exception 'this table is switched off'; end if;
    insert into public.visits (outlet_id, table_id, business_date, covers, opened_by, created_at)
    values (t.outlet_id, t.id, public.tables_day(t.outlet_id, public.kanjo_now()), p_covers, p_by, public.kanjo_now())
    returning * into v;
  end if;
  insert into public.table_orders (outlet_id, table_id, visit_id, source, placed_by, status, note, decided_by, decided_at, idem_key, created_at)
  values (t.outlet_id, t.id, v.id, 'staff', p_by, 'accepted', n, p_by, public.kanjo_now(), p_key, public.kanjo_now())
  returning id into o_id;
  perform public.floor_add_lines(o_id, t.outlet_id, v.id, items);
  perform public.floor_accept_lines(o_id, v.id);
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(t.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('order_id', o_id, 'visit_id', v.id, 'pings', jsonb_build_array(pf, pv));
end $$;

-- ---------------------------------------------------------------- the stations
-- The kitchen (or the bar) starts a ticket: its dishes are being made, and it is due when the longest of them is done.
-- Starting a ticket already started changes nothing; a ticket whose dishes were all cancelled can't be started.
create or replace function public.start_ticket(p_ticket bigint, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or the kitchen starts tickets';
  s public.station_tickets%rowtype;
  v public.visits%rowtype;
  at_ timestamptz := public.kanjo_now();
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into s from public.station_tickets where id = p_ticket;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(s.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'kitchen', refusal);
  select * into v from public.visits where id = (select visit_id from public.table_orders where id = s.order_id) for update;
  select * into s from public.station_tickets where id = p_ticket for update;
  if s.status = 'served' and s.started_at is null then raise exception 'this ticket was cancelled'; end if;
  if s.status <> 'new' then
    return jsonb_build_object('pings', public.floor_pings(s.outlet_id, v.id, null, null));
  end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.station_tickets set status = 'preparing', started_at = at_, started_by = p_by,
    due_at = at_ + make_interval(mins => (select coalesce(max(prep_minutes), 0) from public.table_order_lines where ticket_id = s.id and status = 'new'))
  where id = s.id;
  update public.table_order_lines set status = 'preparing', started_at = at_ where ticket_id = s.id and status = 'new';
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(s.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- The ticket's dishes are ready to take to the table. Marking it ready again changes nothing; a ticket not started yet
-- is refused (Start comes first), and so is a cancelled one.
create or replace function public.ready_ticket(p_ticket bigint, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or the kitchen marks tickets ready';
  s public.station_tickets%rowtype;
  v public.visits%rowtype;
  at_ timestamptz := public.kanjo_now();
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into s from public.station_tickets where id = p_ticket;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(s.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'kitchen', refusal);
  select * into v from public.visits where id = (select visit_id from public.table_orders where id = s.order_id) for update;
  select * into s from public.station_tickets where id = p_ticket for update;
  if s.status = 'served' and s.started_at is null then raise exception 'this ticket was cancelled'; end if;
  if s.status = 'new' then raise exception 'start this ticket first'; end if;
  if s.status <> 'preparing' then
    return jsonb_build_object('pings', public.floor_pings(s.outlet_id, v.id, null, null));
  end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.station_tickets set status = 'ready', ready_at = at_, ready_by = p_by where id = s.id;
  update public.table_order_lines set status = 'ready', ready_at = at_ where ticket_id = s.id and status = 'preparing';
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(s.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- ---------------------------------------------------------------- serving and taking dishes off
-- The waiter serves ready dishes, all of one table's open visit. Dishes already served are left as they are; a ticket
-- whose dishes are all served (or gone) is done.
create or replace function public.serve_lines(p_lines bigint[], p_by uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter serves dishes';
  ids bigint[] := array(select distinct x from unnest(coalesce(p_lines, '{}'::bigint[])) x where x is not null);
  o uuid; visit uuid; outlets_ int; visits_ int; found_ int; unbound int;
  v public.visits%rowtype;
  st text[];
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  if cardinality(ids) = 0 then raise exception 'pick the dishes to serve'; end if;
  if cardinality(ids) > 200 then raise exception 'serve at most 200 dishes at a time'; end if;
  select count(*), count(distinct outlet_id), count(distinct visit_id), count(*) filter (where visit_id is null),
         min(outlet_id::text)::uuid, min(visit_id::text)::uuid
  into found_, outlets_, visits_, unbound, o, visit
  from public.table_order_lines where id = any (ids);
  if found_ <> cardinality(ids) or outlets_ <> 1 then raise exception '%', refusal; end if;
  perform public.floor_gate(o, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  if unbound > 0 then raise exception 'accept the order first'; end if;
  if visits_ <> 1 then raise exception 'serve the dishes of one table at a time'; end if;
  select * into v from public.visits where id = visit for update;
  select array_agg(status order by id) into st from (select id, status from public.table_order_lines where id = any (ids) order by id for update) x;
  if 'waiting' = any (st) then raise exception 'accept the order first'; end if;
  if st && array['cancelled', 'voided'] then raise exception 'one of these dishes was taken off the bill'; end if;
  if st && array['new', 'preparing'] then raise exception 'only dishes that are ready can be served'; end if;
  if not ('ready' = any (st)) then
    return jsonb_build_object('pings', public.floor_pings(o, v.id, null, null));
  end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.table_order_lines set status = 'served', served_at = public.kanjo_now(), served_by = p_by where id = any (ids) and status = 'ready';
  perform public.floor_settle(v.id, ids);
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(o);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- The waiter takes a dish off the bill before the kitchen starts it, with a reason. Once the kitchen has started it, it
-- takes a void instead, and once it is served, only a discount.
create or replace function public.cancel_line(p_line bigint, p_by uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter cancels dishes';
  l public.table_order_lines%rowtype;
  v public.visits%rowtype;
  r text;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into l from public.table_order_lines where id = p_line;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(l.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  r := public.floor_reason(p_reason);
  if l.visit_id is null then raise exception 'accept or decline the order first'; end if;
  select * into v from public.visits where id = l.visit_id for update;
  select * into l from public.table_order_lines where id = p_line for update;
  if l.status = 'cancelled' then
    return jsonb_build_object('pings', public.floor_pings(l.outlet_id, v.id, null, null));
  end if;
  if l.status = 'waiting' then raise exception 'accept or decline the order first'; end if;
  if l.status = 'voided' then raise exception 'this dish was already voided'; end if;
  if l.status = 'served' then raise exception 'a served dish can only be discounted'; end if;
  if l.status <> 'new' then raise exception 'only a dish the kitchen hasn''t started can be cancelled: ask for a void instead'; end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.table_order_lines set status = 'cancelled', cancel_reason = r where id = l.id;
  perform public.floor_settle(v.id, array[l.id]);
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(l.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- ---------------------------------------------------------------- voids
-- A void takes a dish the kitchen has started but not yet served off the bill, with a reason; a served dish can only be
-- discounted (where the business's limit applies). One open request per dish; the owner's or the GM's own request is
-- approved at once, anyone else's waits for them, and the GMs get a bell notification (the owner, at an outlet with no
-- GM: floor_approvers). Asking again for the same dish
-- answers the request already made.
create or replace function public.request_void(p_line bigint, p_by uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter asks for a void';
  l public.table_order_lines%rowtype;
  v public.visits%rowtype;
  had public.line_voids%rowtype;
  r text;
  manager boolean;
  void_id bigint;
  pings jsonb;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into l from public.table_order_lines where id = p_line;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(l.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  r := public.floor_reason(p_reason);
  if l.visit_id is null then raise exception 'accept or decline the order first'; end if;
  select * into v from public.visits where id = l.visit_id for update;
  select * into l from public.table_order_lines where id = p_line for update;
  select * into had from public.line_voids where line_id = l.id and status in ('requested', 'approved') order by (status = 'requested') desc, id desc limit 1;
  if had.id is not null and (had.status = 'requested' or l.status = 'voided') then
    return jsonb_build_object('void_id', had.id, 'status', had.status,
      'pings', public.floor_pings(l.outlet_id, case when had.status = 'approved' then v.id end, null, null));
  end if;
  if l.status = 'waiting' then raise exception 'accept or decline the order first'; end if;
  if l.status = 'new' then raise exception 'the kitchen hasn''t started this dish: cancel it instead'; end if;
  if l.status in ('cancelled', 'voided') then raise exception 'this dish was already taken off the bill'; end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  if l.status = 'served' then raise exception 'a served dish can only be discounted'; end if;
  manager := public.floor_member(l.outlet_id, p_by, array['owner', 'gm']::public.app_role[]);
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.line_voids (line_id, visit_id, outlet_id, requested_by, reason, status, decided_by, decided_at, created_at)
  values (l.id, v.id, l.outlet_id, p_by, r, case when manager then 'approved' else 'requested' end,
          case when manager then p_by end, case when manager then public.kanjo_now() end, public.kanjo_now())
  returning id into void_id;
  if manager then
    update public.table_order_lines set status = 'voided' where id = l.id;
    perform public.floor_settle(v.id, array[l.id]);
  end if;
  pings := jsonb_build_array(public.bump_visit(v.id));
  pings := jsonb_build_array(public.bump_floor(l.outlet_id)) || case when manager then pings else '[]'::jsonb end;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'request_void', jsonb_build_object('outlet', l.outlet_id, 'visit', v.id, 'line', l.id, 'void', void_id, 'dish', l.name,
                                                   'price_kobo', l.price_kobo, 'reason', r, 'status', case when manager then 'approved' else 'requested' end));
  if not manager then
    perform public.notify(l.outlet_id, public.floor_approvers(l.outlet_id), null, 'floor', 'Void to approve at ' || public.floor_table_name(v.table_id),
      public.person_name(p_by) || ': ' || l.name || ', ' || public.money_text(l.price_kobo) || '. ' || r, '/floor/visit/' || v.id, p_by);
  end if;
  return jsonb_build_object('void_id', void_id, 'status', case when manager then 'approved' else 'requested' end, 'pings', pings);
end $$;

-- The owner or the GM approves a void (the dish comes off the bill) or refuses it (the dish stays). A dish served since
-- the request can't be voided: refuse the void and discount the dish instead. Deciding the same way again changes
-- nothing; the other way is refused.
create or replace function public.decide_void(p_void bigint, p_by uuid, p_approve boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner or the GM decides voids';
  d public.line_voids%rowtype;
  v public.visits%rowtype;
  n text;
  pings jsonb;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into d from public.line_voids where id = p_void;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(d.outlet_id, p_by, array['owner', 'gm']::public.app_role[], null, refusal);
  if p_approve is null then raise exception 'say whether the void is approved'; end if;
  n := public.floor_note(p_note, 200);
  select * into v from public.visits where id = d.visit_id for update;
  select * into d from public.line_voids where id = p_void for update;
  perform 1 from public.table_order_lines where id = d.line_id for update;
  if d.status <> 'requested' then
    if (d.status = 'approved') = p_approve then
      return jsonb_build_object('pings', public.floor_pings(d.outlet_id, case when p_approve then v.id end, null, null));
    end if;
    raise exception 'this void was already %', d.status;
  end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  if p_approve and exists (select 1 from public.table_order_lines where id = d.line_id and status = 'served') then
    raise exception 'a served dish can only be discounted';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.line_voids set status = case when p_approve then 'approved' else 'refused' end, decided_by = p_by,
    decided_at = public.kanjo_now(), note = n
  where id = d.id;
  if p_approve then
    update public.table_order_lines set status = 'voided' where id = d.line_id and status in ('preparing', 'ready');
    perform public.floor_settle(v.id, array[d.line_id]);
  end if;
  pings := jsonb_build_array(public.bump_visit(v.id));
  pings := jsonb_build_array(public.bump_floor(d.outlet_id)) || case when p_approve then pings else '[]'::jsonb end;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'decide_void', jsonb_build_object('outlet', d.outlet_id, 'visit', v.id, 'line', d.line_id, 'void', d.id,
                                                  'approved', p_approve, 'note', n));
  return jsonb_build_object('pings', pings);
end $$;

-- ---------------------------------------------------------------- discounts
-- A discount on the open visit, on one dish still on the bill (up to its price) or on the whole bill (up to the dishes'
-- total), with a reason. The business's discount limit binds the bill: a request needs the owner when the visit's
-- approved and waiting discounts plus this one come to more than the limit. The owner's own request is approved at
-- once; the GM's too unless it needs the owner; anyone else's waits, and a bell notification goes to the GMs (or to the
-- owner when it needs the owner, or when the outlet has no GM: floor_approvers). The same request sent again (same dish or whole bill, amount, reason and person,
-- still asked for or approved) answers the one already made, so a double tap can't give the discount twice.
create or replace function public.request_discount(p_visit uuid, p_by uuid, p_line bigint, p_amount_kobo bigint, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter asks for a discount';
  o uuid := (select outlet_id from public.visits where id = p_visit);
  v public.visits%rowtype;
  l public.table_order_lines%rowtype;
  had public.bill_discounts%rowtype;
  r text;
  dishes bigint;
  needs_owner boolean;
  approved boolean;
  disc_id bigint;
  pings jsonb;
  prev text := current_setting('kanjo.writer', true);
begin
  if o is null then raise exception '%', refusal; end if;
  perform public.floor_gate(o, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  if p_amount_kobo is null or p_amount_kobo <= 0 then raise exception 'give the discount an amount above zero'; end if;
  r := public.floor_reason(p_reason);
  select * into v from public.visits where id = p_visit for update;
  select * into had from public.bill_discounts
  where visit_id = v.id and line_id is not distinct from p_line and amount_kobo = p_amount_kobo and reason = r and requested_by = p_by
    and status in ('requested', 'approved')
  order by id desc limit 1;
  if found then
    return jsonb_build_object('discount_id', had.id, 'status', had.status, 'needs_owner', had.needs_owner,
      'pings', public.floor_pings(o, case when had.status = 'approved' then v.id end, null, null));
  end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  if p_line is not null then
    select * into l from public.table_order_lines where id = p_line and visit_id = v.id for update;
    if not found or l.status = 'waiting' then raise exception 'that dish isn''t on this bill'; end if;
    if l.status in ('cancelled', 'voided') then raise exception 'that dish was taken off the bill'; end if;
    if p_amount_kobo > l.price_kobo then raise exception 'a discount on a dish can''t be more than its price, %', public.money_text(l.price_kobo); end if;
  else
    select b.dishes_kobo into dishes from public.bill_totals(v.id) b;
    if p_amount_kobo > dishes then raise exception 'a discount can''t be more than the dishes'' total, %', public.money_text(dishes); end if;
  end if;
  needs_owner := p_amount_kobo + (select coalesce(sum(x.amount_kobo), 0) from public.bill_discounts x
                                  where x.visit_id = v.id and x.status in ('requested', 'approved'))
                 > (select b.discount_limit_kobo from public.outlets x join public.businesses b on b.id = x.business_id where x.id = o);
  approved := public.floor_member(o, p_by, array['owner']::public.app_role[])
              or (not needs_owner and public.floor_member(o, p_by, array['gm']::public.app_role[]));
  perform set_config('kanjo.writer', 'fn', true);
  insert into public.bill_discounts (visit_id, outlet_id, line_id, amount_kobo, reason, requested_by, status, needs_owner, decided_by, decided_at, created_at)
  values (v.id, o, p_line, p_amount_kobo, r, p_by, case when approved then 'approved' else 'requested' end, needs_owner,
          case when approved then p_by end, case when approved then public.kanjo_now() end, public.kanjo_now())
  returning id into disc_id;
  pings := jsonb_build_array(public.bump_visit(v.id));
  pings := jsonb_build_array(public.bump_floor(o)) || case when approved then pings else '[]'::jsonb end;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'request_discount', jsonb_build_object('outlet', o, 'visit', v.id, 'line', p_line, 'discount', disc_id, 'amount_kobo', p_amount_kobo,
                                                       'reason', r, 'needs_owner', needs_owner, 'status', case when approved then 'approved' else 'requested' end));
  if not approved then
    perform public.notify(o, case when needs_owner then '{owner}'::text[] else public.floor_approvers(o) end, null, 'floor',
      'Discount to approve at ' || public.floor_table_name(v.table_id),
      public.person_name(p_by) || ': ' || public.money_text(p_amount_kobo)
        || case when p_line is not null then ' off ' || l.name else ' off the bill' end
        || case when needs_owner then ', over the limit' else '' end || '. ' || r,
      '/floor/visit/' || v.id, p_by);
  end if;
  return jsonb_build_object('discount_id', disc_id, 'status', case when approved then 'approved' else 'requested' end, 'needs_owner', needs_owner,
                            'pings', pings);
end $$;

-- The owner or the GM approves or refuses a discount; one over the business's limit only the owner approves, though the
-- GM may refuse it (so a table's bill isn't held up until the owner opens the app). Deciding the same way again changes
-- nothing; the other way is refused.
create or replace function public.decide_discount(p_discount bigint, p_by uuid, p_approve boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner or the GM decides discounts';
  d public.bill_discounts%rowtype;
  v public.visits%rowtype;
  n text;
  pings jsonb;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into d from public.bill_discounts where id = p_discount;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(d.outlet_id, p_by, array['owner', 'gm']::public.app_role[], null, refusal);
  if p_approve is null then raise exception 'say whether the discount is approved'; end if;
  if p_approve and d.needs_owner and not public.floor_member(d.outlet_id, p_by, array['owner']::public.app_role[]) then
    raise exception 'only the owner approves a discount over the limit';
  end if;
  n := public.floor_note(p_note, 200);
  select * into v from public.visits where id = d.visit_id for update;
  select * into d from public.bill_discounts where id = p_discount for update;
  if d.status <> 'requested' then
    if (d.status = 'approved') = p_approve then
      return jsonb_build_object('pings', public.floor_pings(d.outlet_id, case when p_approve then v.id end, null, null));
    end if;
    raise exception 'this discount was already %', d.status;
  end if;
  if v.status <> 'open' then raise exception 'this bill is already closed'; end if;
  if p_approve and d.line_id is not null
     and not exists (select 1 from public.table_order_lines where id = d.line_id and status in ('new', 'preparing', 'ready', 'served')) then
    raise exception 'that dish was taken off the bill';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.bill_discounts set status = case when p_approve then 'approved' else 'refused' end, decided_by = p_by,
    decided_at = public.kanjo_now(), note = n
  where id = d.id;
  pings := jsonb_build_array(public.bump_visit(v.id));
  pings := jsonb_build_array(public.bump_floor(d.outlet_id)) || case when p_approve then pings else '[]'::jsonb end;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'decide_discount', jsonb_build_object('outlet', d.outlet_id, 'visit', v.id, 'discount', d.id, 'amount_kobo', d.amount_kobo,
                                                      'approved', p_approve, 'note', n));
  return jsonb_build_object('pings', pings);
end $$;

-- The person who asked for a discount still waiting withdraws it (say, one over the limit while the owner is away). It is
-- kept like a refused one, with who withdrew it and when, and the note 'withdrawn'. Withdrawing it again changes
-- nothing; a discount already decided can't be withdrawn.
create or replace function public.withdraw_discount(p_discount bigint, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the person who asked for a discount withdraws it';
  d public.bill_discounts%rowtype;
  v public.visits%rowtype;
  prev text := current_setting('kanjo.writer', true);
  pf text;
begin
  select * into d from public.bill_discounts where id = p_discount;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(d.outlet_id, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  if d.requested_by <> p_by then raise exception '%', refusal; end if;
  select * into v from public.visits where id = d.visit_id for update;
  select * into d from public.bill_discounts where id = p_discount for update;
  if d.status <> 'requested' then
    if d.status = 'refused' and d.decided_by = p_by and d.note = 'withdrawn' then
      return jsonb_build_object('pings', public.floor_pings(d.outlet_id, null, null, null));
    end if;
    raise exception 'this discount was already %', d.status;
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.bill_discounts set status = 'refused', decided_by = p_by, decided_at = public.kanjo_now(), note = 'withdrawn' where id = d.id;
  perform public.bump_visit(v.id);
  pf := public.bump_floor(d.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'withdraw_discount', jsonb_build_object('outlet', d.outlet_id, 'visit', v.id, 'discount', d.id, 'amount_kobo', d.amount_kobo));
  return jsonb_build_object('pings', jsonb_build_array(pf));
end $$;

-- ---------------------------------------------------------------- the payment
-- The waiter takes the payment for the open visit, in parts (cash, card, UPI), each with its own tip; cash parts may say
-- what was tendered, and the change is worked out. Refused when the bill changed since it was shown (p_rev), an order
-- waits at the table (on the visit or not), a void or a discount waits for a decision, a dish isn't served yet, or the
-- parts don't add up exactly to bill_totals' total. The bill gets the outlet's next invoice number in its financial year
-- (from the visit's business day): <invoice code>/<yy-yy>/<6 digits>, at most 16 characters, taken under the series
-- row's lock, so numbers have no gaps and no repeats however many payments run at once (a payment that fails takes its
-- number back with it). A reopened bill keeps its number. The totals are snapshotted on the visit; the discount
-- snapshotted is the part of the approved discounts that counted (never more than the dishes), so dishes + service +
-- GST − discounts = total. A visit with nothing on it (no live dish, total 0) closes as empty with no parts and no
-- number; but a bill that already has a number (paid, reopened, then every dish voided) closes as paid with zero totals
-- and no parts, so its number stays among the day's bills. The same key answers the same payment.
create or replace function public.take_payment(p_visit uuid, p_by uuid, p_rev bigint, p_parts jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner, the GM or a waiter takes payment';
  o uuid := (select outlet_id from public.visits where id = p_visit);
  parts jsonb;
  n int;
  keys uuid[];
  v public.visits%rowtype;
  bt record;
  rates record;
  served int;
  closes_empty boolean;
  amount bigint; tips bigint; change bigint;
  v_fy text; seq int; code text; inv text;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  if o is null then raise exception '%', refusal; end if;
  perform public.floor_gate(o, p_by, array['owner', 'gm']::public.app_role[], 'service', refusal);
  parts := public.floor_parts(p_parts);
  n := jsonb_array_length(parts);
  amount := coalesce((select sum((x->>'amount_kobo')::bigint) from jsonb_array_elements(parts) x), 0);
  tips := coalesce((select sum((x->>'tip_kobo')::bigint) from jsonb_array_elements(parts) x), 0);
  change := coalesce((select sum((x->>'change_kobo')::bigint) from jsonb_array_elements(parts) x), 0);

  -- The same payment sent again: the same parts under the same key.
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtext('bill-payment:' || p_key::text));
    keys := array(select public.floor_part_key(p_key, k) from generate_series(1, n) k);
    if exists (select 1 from public.bill_payments where payment_key = public.floor_part_key(p_key, 1)) then
      if n = 0
         or exists (select 1 from public.bill_payments where payment_key = public.floor_part_key(p_key, n + 1))
         or exists (select 1 from jsonb_array_elements(parts) with ordinality e(x, k)
                    where not exists (select 1 from public.bill_payments b
                                      where b.payment_key = public.floor_part_key(p_key, k::int) and b.visit_id = p_visit
                                        and b.method = e.x->>'method' and b.amount_kobo = (e.x->>'amount_kobo')::bigint
                                        and b.tip_kobo = (e.x->>'tip_kobo')::bigint
                                        and b.tendered_kobo is not distinct from (e.x->>'tendered_kobo')::bigint)) then
        raise exception 'this payment was already taken with different amounts';
      end if;
      if exists (select 1 from public.bill_payments where payment_key = any (keys) and reversed_at is not null) then
        raise exception 'this payment was reversed when the bill was reopened: take it again';
      end if;
      select * into v from public.visits where id = p_visit;
      return jsonb_build_object('status', v.status, 'invoice_no', v.invoice_no, 'total_kobo', v.total_kobo, 'change_kobo', change,
                                'pings', public.floor_pings(o, v.id, null, null));
    end if;
  end if;

  select * into v from public.visits where id = p_visit for update;
  if v.status <> 'open' then
    -- Closing an empty table (or a bill of nothing) again changes nothing.
    if n = 0 and (v.status = 'empty' or (v.total_kobo = 0 and not exists (select 1 from public.bill_payments where visit_id = v.id and reversed_at is null))) then
      return jsonb_build_object('status', v.status, 'invoice_no', v.invoice_no, 'total_kobo', coalesce(v.total_kobo, 0), 'change_kobo', 0,
                                'pings', public.floor_pings(o, v.id, null, null));
    end if;
    if v.status = 'empty' then raise exception 'this table was closed with nothing to pay'; end if;
    raise exception 'this bill is already paid';
  end if;
  if p_rev is distinct from v.rev then raise exception 'the bill changed — show it again'; end if;
  if exists (select 1 from public.table_orders where table_id = v.table_id and status = 'waiting') then
    raise exception 'an order is waiting at this table: accept or decline it first';
  end if;
  if exists (select 1 from public.line_voids where visit_id = v.id and status = 'requested') then
    raise exception 'a void is waiting for the owner or the GM';
  end if;
  if exists (select 1 from public.bill_discounts where visit_id = v.id and status = 'requested') then
    raise exception 'a discount is waiting for the owner or the GM';
  end if;
  if exists (select 1 from public.table_order_lines where visit_id = v.id and status in ('new', 'preparing', 'ready')) then
    raise exception 'serve every dish before taking payment';
  end if;
  select * into bt from public.bill_totals(v.id);
  served := (select count(*) from public.table_order_lines where visit_id = v.id and status = 'served');
  closes_empty := served = 0 and v.invoice_no is null;
  if served = 0 and bt.total_kobo = 0 and n > 0 then raise exception 'there is nothing to pay: close the table with no payment'; end if;
  if amount <> bt.total_kobo then
    raise exception 'the payment adds up to % but the bill is %', public.money_text(amount), public.money_text(bt.total_kobo);
  end if;

  -- The rates bill_totals just used, kept with the totals for the invoice.
  select b.gst_rate_bp, b.service_charge_bp into rates
  from public.outlets x join public.businesses b on b.id = x.business_id where x.id = o;

  perform set_config('kanjo.writer', 'fn', true);
  if closes_empty then
    -- Nothing was eaten and no number was ever issued: the table closes as empty, without an invoice number.
    update public.visits set status = 'empty', paid_at = public.kanjo_now(), paid_by = p_by, dishes_kobo = 0, discounts_kobo = 0, service_kobo = 0,
      cgst_kobo = 0, sgst_kobo = 0, total_kobo = 0, tips_kobo = 0, gst_rate_bp = rates.gst_rate_bp, service_charge_bp = rates.service_charge_bp
    where id = v.id;
    pv := public.bump_visit(v.id);
    pf := public.bump_floor(o);
  else
    inv := v.invoice_no;
    if inv is null then
      v_fy := public.invoice_fy(v.business_date);
      insert into public.invoice_series (outlet_id, fy, next_seq) values (o, v_fy, 2)
      on conflict (outlet_id, fy) do update set next_seq = invoice_series.next_seq + 1
      returning next_seq - 1 into seq;
      if seq > 999999 then raise exception 'this outlet has used every invoice number of the year'; end if;
    end if;
    -- The floor's rev goes up here, under its row lock, so the invoice code read with it can't change before this commits.
    update public.floor_settings set rev = rev + 1 where outlet_id = o returning 'floor:' || live_key, invoice_code into pf, code;
    if inv is null then inv := code || '/' || substr(v_fy, 3) || '/' || lpad(seq::text, 6, '0'); end if;
    update public.visits set status = 'paid', paid_at = public.kanjo_now(), paid_by = p_by,
      invoice_fy = coalesce(invoice_fy, v_fy), invoice_seq = coalesce(invoice_seq, seq), invoice_no = inv,
      dishes_kobo = bt.dishes_kobo, discounts_kobo = bt.dishes_kobo - bt.base_kobo, service_kobo = bt.service_kobo,
      cgst_kobo = bt.cgst_kobo, sgst_kobo = bt.sgst_kobo, total_kobo = bt.total_kobo, tips_kobo = tips,
      gst_rate_bp = rates.gst_rate_bp, service_charge_bp = rates.service_charge_bp
    where id = v.id;
    insert into public.bill_payments (visit_id, outlet_id, method, amount_kobo, tip_kobo, tendered_kobo, change_kobo, taken_by, taken_at, payment_key, created_at)
    select v.id, o, e.x->>'method', (e.x->>'amount_kobo')::bigint, (e.x->>'tip_kobo')::bigint, (e.x->>'tendered_kobo')::bigint,
           (e.x->>'change_kobo')::bigint, p_by, public.kanjo_now(),
           case when p_key is not null then public.floor_part_key(p_key, e.k::int) else gen_random_uuid() end, public.kanjo_now()
    from jsonb_array_elements(parts) with ordinality e(x, k)
    order by e.k;
    pv := public.bump_visit(v.id);
  end if;
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'take_payment', jsonb_build_object('outlet', o, 'visit', v.id, 'status', case when closes_empty then 'empty' else 'paid' end,
                                                   'invoice_no', inv, 'total_kobo', bt.total_kobo, 'tips_kobo', tips,
                                                   'parts', (select coalesce(jsonb_agg(x - 'change_kobo'), '[]'::jsonb) from jsonb_array_elements(parts) x)));
  return jsonb_build_object('status', case when closes_empty then 'empty' else 'paid' end, 'invoice_no', inv, 'total_kobo', bt.total_kobo,
                            'change_kobo', change, 'pings', jsonb_build_array(pf, pv));
end $$;

-- ---------------------------------------------------------------- reopening a bill
-- The owner or the GM reopens a paid bill, with a reason, until that day's till is counted, and only while the table has
-- no other open visit. Its payments are reversed (kept, marked), its snapshot cleared; it keeps its invoice number and is
-- paid again under it. Reopening a bill already reopened changes nothing.
create or replace function public.reopen_bill(p_visit uuid, p_by uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  refusal constant text := 'only the owner or the GM reopens a bill';
  v public.visits%rowtype;
  r text;
  pv text; pf text;
  prev text := current_setting('kanjo.writer', true);
begin
  select * into v from public.visits where id = p_visit;
  if not found then raise exception '%', refusal; end if;
  perform public.floor_gate(v.outlet_id, p_by, array['owner', 'gm']::public.app_role[], null, refusal);
  r := public.floor_reason(p_reason);
  perform 1 from public.outlets where id = v.outlet_id for key share;
  perform 1 from public.dining_tables where id = v.table_id for no key update;
  select * into v from public.visits where id = p_visit for update;
  if v.status = 'open' then
    if v.reopened_count > 0 then return jsonb_build_object('pings', public.floor_pings(v.outlet_id, v.id, null, null)); end if;
    raise exception 'this bill isn''t paid yet';
  end if;
  if v.status = 'empty' then raise exception 'only a paid bill can be reopened'; end if;
  if public.till_counted(v.outlet_id, v.business_date) then raise exception 'that day''s till is counted: the bill can''t be reopened'; end if;
  if exists (select 1 from public.visits where table_id = v.table_id and status = 'open' and id <> v.id) then
    raise exception 'this table has another open bill: settle it first';
  end if;
  perform set_config('kanjo.writer', 'fn', true);
  update public.bill_payments set reversed_at = public.kanjo_now(), reversed_by = p_by, reverse_reason = r where visit_id = v.id and reversed_at is null;
  update public.visits set status = 'open', reopened_count = reopened_count + 1, paid_at = null, paid_by = null, dishes_kobo = null,
    discounts_kobo = null, service_kobo = null, cgst_kobo = null, sgst_kobo = null, total_kobo = null, tips_kobo = null,
    gst_rate_bp = null, service_charge_bp = null
  where id = v.id;
  pv := public.bump_visit(v.id);
  pf := public.bump_floor(v.outlet_id);
  perform set_config('kanjo.writer', coalesce(prev, ''), true);
  insert into public.audit_log (actor, action, detail)
  values (p_by, 'reopen_bill', jsonb_build_object('outlet', v.outlet_id, 'visit', v.id, 'invoice_no', v.invoice_no, 'total_kobo', v.total_kobo,
                                                  'reason', r));
  return jsonb_build_object('pings', jsonb_build_array(pf, pv));
end $$;

-- ---------------------------------------------------------------- switching an outlet off the tables
-- As in part 3 of M1, and: an outlet with an open table can't go back to the POS report (its bills would be stranded);
-- and the sales source doesn't change, either way, while the outlet has a business day with a sales report, a cash count
-- or paid bills that isn't closed (the day's report would be replaced by one from the other source, or the day stuck).
-- The earliest such day is named; once it is closed, the switch goes through.
create or replace function public.platform_set_outlet_setting(p_by uuid, p_outlet uuid, p_key text, p_value text) returns void
language plpgsql security definer set search_path = public as $$
declare b uuid; was text; v text := btrim(coalesce(p_value, '')); open_day date;
begin
  perform public.assert_platform_admin(p_by);
  select business_id, sales_source into b, was from public.outlets where id = p_outlet for update;
  if b is null then raise exception 'there is no such outlet'; end if;
  if p_key is distinct from 'sales_source' then raise exception 'there is no outlet setting called %', coalesce(p_key, ''); end if;
  if v not in ('pos_report', 'tables') then raise exception 'the sales source is pos_report or tables'; end if;
  if was = 'tables' and v <> 'tables' and exists (select 1 from public.visits where outlet_id = p_outlet and status = 'open') then
    raise exception 'this outlet has open tables; take their payment first';
  end if;
  if v is distinct from was then
    select min(u.d) into open_day from (
      select r.business_date as d from public.pos_reports r where r.outlet_id = p_outlet
      union all
      select c.business_date from public.day_closes c where c.outlet_id = p_outlet and c.counted_at is not null
      union all
      select x.business_date from public.visits x where x.outlet_id = p_outlet and x.status = 'paid'
    ) u
    where not exists (select 1 from public.day_closes c where c.outlet_id = p_outlet and c.business_date = u.d and c.closed_at is not null);
    if open_day is not null then
      raise exception 'this outlet''s day of % isn''t closed; close it first', public.day_label(open_day);
    end if;
  end if;
  update public.outlets set sales_source = v where id = p_outlet;
  insert into public.audit_log (actor, action, business_id, detail)
  values (p_by, 'platform_set_outlet_setting', b, jsonb_build_object('platform', true, 'business', b, 'outlet', p_outlet, 'key', p_key, 'value', v, 'was', was));
end $$;

-- ---------------------------------------------------------------- privileges: the server only
do $$
declare f text;
begin
  foreach f in array array[
    'public.floor_guest_table(text)', 'public.floor_table_name(uuid)', 'public.floor_approvers(uuid)', 'public.floor_reason(text)', 'public.floor_note(text, integer)', 'public.floor_items(jsonb)',
    'public.floor_items_check(uuid, jsonb)', 'public.floor_items_key(jsonb)', 'public.floor_order_key(bigint)',
    'public.floor_add_lines(bigint, uuid, uuid, jsonb)', 'public.floor_accept_lines(bigint, uuid)', 'public.floor_settle(uuid, bigint[])',
    'public.bump_visit(uuid)', 'public.floor_pings(uuid, uuid, uuid, uuid)', 'public.floor_part_key(uuid, integer)', 'public.floor_parts(jsonb)',
    'public.guest_view(text, uuid)', 'public.place_guest_order(text, uuid, inet, jsonb, text, uuid)', 'public.cancel_guest_order(text, uuid, bigint)',
    'public.ask_for_bill(text, uuid)', 'public.accept_guest_order(bigint, uuid, integer)', 'public.decline_guest_order(bigint, uuid, text)',
    'public.place_staff_order(uuid, uuid, jsonb, integer, text, uuid)', 'public.start_ticket(bigint, uuid)', 'public.ready_ticket(bigint, uuid)',
    'public.serve_lines(bigint[], uuid)', 'public.cancel_line(bigint, uuid, text)', 'public.request_void(bigint, uuid, text)',
    'public.decide_void(bigint, uuid, boolean, text)', 'public.request_discount(uuid, uuid, bigint, bigint, text)',
    'public.decide_discount(bigint, uuid, boolean, text)', 'public.withdraw_discount(bigint, uuid)',
    'public.take_payment(uuid, uuid, bigint, jsonb, uuid)',
    'public.reopen_bill(uuid, uuid, text)', 'public.platform_set_outlet_setting(uuid, uuid, text, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
