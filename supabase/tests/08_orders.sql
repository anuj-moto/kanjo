-- Orders and expected deliveries: who may order and decide, how an order moves, standing orders, "didn't come",
-- and a bill received against its order. Uses the test outlet on days the other tests don't touch.
\set QUIET on
create or replace function pg_temp.refused(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not like p_like then raise exception '% -> expected "%", got "%"', p_label, p_like, sqlerrm; end if;
    raise notice 'PASS  %', p_label; return;
  end;
  raise exception '% -> expected a refusal, but it was accepted', p_label;
end $$;
create or replace function pg_temp.is(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% -> expected %, got %', p_label, p_want, p_got; end if;
  raise notice 'PASS  %', p_label;
end $$;

-- The chef orders at the test outlet; a second supplier there to order from by mistake.
insert into public.people (id, display_name) values ('aaaaaaaa-0000-0000-0000-000000000006', 'Head chef') on conflict do nothing;
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 'staff', '{ordering}', date '2025-10-01') on conflict do nothing;
insert into public.suppliers (id, outlet_id, name) values ('bbbbbbbb-0000-0000-0000-000000000106', '22222222-2222-2222-2222-222222222222', 'Second test supplier') on conflict do nothing;

-- Two lines priced from the last approved prices: ₹36,000 + ₹32,500.
create or replace function pg_temp.lines() returns jsonb language sql as $$
  select '[{"item":"Tomatoes (basket)","item_key":"tomatoes basket","qty_milli":20000,"unit_price_kobo":180000,"amount_kobo":3600000},
           {"item":"Onions (bag)","item_key":"onions bag","qty_milli":5000,"unit_price_kobo":650000,"amount_kobo":3250000}]'::jsonb
$$;
create or replace function pg_temp.order(p_by text, p_for date, p_supplier text default 'bbbbbbbb-0000-0000-0000-000000000005') returns bigint language sql as $$
  select (public.submit_order('22222222-2222-2222-2222-222222222222', p_by::uuid, p_supplier::uuid, p_for, pg_temp.lines())->>'order_id')::bigint
$$;
create or replace function pg_temp.status(p_order bigint) returns text language sql as $$ select status::text from public.orders where id = p_order $$;

create temp table o (name text primary key, id bigint);
grant all on o to authenticated;

set kanjo.test_clock = '2026-11-09 20:00+05:30';

-- Who may order, and what an order must carry
select pg_temp.refused($q$select pg_temp.order('aaaaaaaa-0000-0000-0000-000000000002', '2026-11-10')$q$, '%can''t place orders%', 'someone who isn''t staff, the GM or the owner here can''t order');
select pg_temp.refused($q$select pg_temp.order('aaaaaaaa-0000-0000-0000-000000000006', '2026-11-10', 'bbbbbbbb-0000-0000-0000-000000000001')$q$,
  '%supplier from this outlet%', 'an order is to a supplier of the same outlet');
select pg_temp.refused($q$select pg_temp.order('aaaaaaaa-0000-0000-0000-000000000006', '2026-11-08')$q$, '%today or a later day%', 'an order is never for a day already gone');
select pg_temp.refused($q$select public.submit_order('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000006', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-11-10', '[]')$q$,
  '%at least one item%', 'an order needs at least one item');

-- Where each new order waits
insert into o values ('chef', pg_temp.order('aaaaaaaa-0000-0000-0000-000000000006', '2026-11-10'));
insert into o values ('chef2', pg_temp.order('aaaaaaaa-0000-0000-0000-000000000006', '2026-11-10'));
insert into o values ('chef3', pg_temp.order('aaaaaaaa-0000-0000-0000-000000000006', '2026-11-11'));
insert into o values ('gm', pg_temp.order('aaaaaaaa-0000-0000-0000-000000000003', '2026-11-11'));
insert into o values ('owner', pg_temp.order('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-11'));
select pg_temp.is('the chef''s order waits for the GM', pg_temp.status((select id from o where name = 'chef')), 'submitted');
select pg_temp.is('the GM''s own order waits for the owner', pg_temp.status((select id from o where name = 'gm')), 'escalated');
select pg_temp.is('the owner''s own order stands at once, marked self-approved',
  (select status || ',' || self_approved from public.orders where id = (select id from o where name = 'owner')), 'approved,true');

-- Kept as written; moved only through the functions
select pg_temp.refused($q$update public.orders set status = 'approved' where id = (select id from o where name = 'chef')$q$, '%only through their database functions%', 'an order can''t be approved by editing it');
select pg_temp.refused($q$update public.order_lines set qty_milli = 1 where order_id = (select id from o where name = 'chef')$q$, '%kept as written%', 'order lines can''t be edited');
select pg_temp.refused($q$delete from public.orders where id = (select id from o where name = 'chef')$q$, '%only through their database functions%', 'an order can''t be deleted');

-- Who decides
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000006', 'approve')$q$,
  '%only the GM or the owner%', 'the chef can''t approve their own order');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000004', 'approve')$q$,
  '%only the GM or the owner%', 'a receiver can''t approve an order');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'gm'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve')$q$,
  '%waits for the owner%', 'the GM can''t approve the order he placed');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000003', 'reject')$q$,
  '%say why%', 'a rejection needs a note');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve', '[]')$q$,
  '%at least one item%', 'trimming every item away is a rejection, not an approval');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef2'), 'aaaaaaaa-0000-0000-0000-000000000001', 'escalate')$q$,
  '%only the GM sends%', 'the owner doesn''t send an order on to themselves');

-- The GM trims the chef's order and approves it: a new revision, priced again
select public.review_order((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve',
  '[{"item":"Tomatoes (basket)","item_key":"tomatoes basket","qty_milli":15000,"unit_price_kobo":180000,"amount_kobo":2700000}]');
select pg_temp.is('a trimmed order is approved as its second revision, by the GM',
  (select status || ',' || revision || ',' || (decided_by = 'aaaaaaaa-0000-0000-0000-000000000003') from public.orders where id = (select id from o where name = 'chef')), 'approved,2,true');
select pg_temp.is('the first revision is kept beside the trim',
  (select count(*)::text from public.order_lines where order_id = (select id from o where name = 'chef')), '3');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000001', 'reject', null, null, 'no')$q$,
  '%already decided%', 'a decided order isn''t decided again');

-- The GM sends one on; only the owner decides it then
select public.review_order((select id from o where name = 'chef3'), 'aaaaaaaa-0000-0000-0000-000000000003', 'escalate', null, null, 'Much bigger than usual');
select pg_temp.is('the GM sends the chef''s order on to the owner', pg_temp.status((select id from o where name = 'chef3')), 'escalated');
select pg_temp.refused($q$select public.review_order((select id from o where name = 'chef3'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve')$q$,
  '%waits for the owner%', 'once sent on, the GM can''t approve it');
select public.review_order((select id from o where name = 'chef3'), 'aaaaaaaa-0000-0000-0000-000000000001', 'approve');
select pg_temp.is('the owner approves what the GM sent on', pg_temp.status((select id from o where name = 'chef3')), 'approved');
select public.review_order((select id from o where name = 'gm'), 'aaaaaaaa-0000-0000-0000-000000000001', 'reject', null, null, 'We have stock');
select pg_temp.is('the owner rejects the GM''s order with a note',
  (select status || ':' || note from public.orders where id = (select id from o where name = 'gm')), 'rejected:We have stock');
select pg_temp.refused($q$select public.set_standing((select id from o where name = 'gm'), 'aaaaaaaa-0000-0000-0000-000000000001', true)$q$,
  '%only an approved order%', 'a rejected order can''t repeat');

-- Standing orders: expected every day until stopped; stopping keeps today's delivery
select public.set_standing((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000003', true);
select pg_temp.is('a standing order is expected on later days',
  (select public.expected_on(x, '2026-11-14')::text from public.orders x where id = (select id from o where name = 'chef')), 'true');
select pg_temp.refused($q$select public.set_standing((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000006', false)$q$,
  '%only the GM or the owner%', 'the chef can''t stop a standing order');

set kanjo.test_clock = '2026-11-12 09:00+05:30';
select public.set_standing((select id from o where name = 'chef'), 'aaaaaaaa-0000-0000-0000-000000000003', false);
select pg_temp.is('a stopped standing order is still expected the day it stops, and not after',
  (select public.expected_on(x, '2026-11-12')::text || ',' || public.expected_on(x, '2026-11-13')::text from public.orders x where id = (select id from o where name = 'chef')), 'true,false');

-- Didn't come: recorded once, by someone who receives, only for a day the order was expected
select pg_temp.refused($q$select public.mark_didnt_come((select id from o where name = 'chef'), '2026-11-12', 'aaaaaaaa-0000-0000-0000-000000000002')$q$,
  '%can''t receive deliveries%', 'the accountant doesn''t mark deliveries');
select pg_temp.refused($q$select public.mark_didnt_come((select id from o where name = 'chef3'), '2026-11-12', 'aaaaaaaa-0000-0000-0000-000000000004')$q$,
  '%isn''t expected that day%', 'a delivery can''t be missed on a day it wasn''t expected');
select pg_temp.refused($q$select public.mark_didnt_come((select id from o where name = 'chef'), '2026-11-08', 'aaaaaaaa-0000-0000-0000-000000000004')$q$,
  '%isn''t expected that day%', 'a standing order isn''t missed before it started');
select public.mark_didnt_come((select id from o where name = 'chef'), '2026-11-12', 'aaaaaaaa-0000-0000-0000-000000000004', 'Driver called: tomorrow');
select pg_temp.is('the missed delivery shows in the day''s list, with its note',
  (select status || ':' || note from public.expected_deliveries('22222222-2222-2222-2222-222222222222', '2026-11-12') where order_id = (select id from o where name = 'chef')),
  'didnt_come:Driver called: tomorrow');
select pg_temp.refused($q$select public.mark_didnt_come((select id from o where name = 'chef'), '2026-11-12', 'aaaaaaaa-0000-0000-0000-000000000003')$q$,
  '%already marked%', 'a delivery is marked only once');

-- A bill received against its order
create or replace function pg_temp.bill(p_key text, p_total bigint) returns bigint language plpgsql as $$
declare r jsonb;
begin
  r := public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', p_key, 'bill_photo', 'test/' || p_key || '-b.jpg',
         encode(sha256(convert_to(p_key || ':bill', 'UTF8')), 'hex'), 'image/jpeg', 1000);
  perform public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', p_key, 'goods_photo', 'test/' || p_key || '-g.jpg',
         encode(sha256(convert_to(p_key || ':goods', 'UTF8')), 'hex'), 'image/jpeg', 1000);
  perform public.record_blind_total((r->>'document_id')::bigint, 'aaaaaaaa-0000-0000-0000-000000000004', p_total);
  return (r->>'document_id')::bigint;
end $$;
create or replace function pg_temp.send(p_doc bigint, p_inv text, p_total bigint, p_order bigint, p_supplier text default 'bbbbbbbb-0000-0000-0000-000000000005') returns jsonb language sql as $$
  select public.submit_bill(p_doc, 'aaaaaaaa-0000-0000-0000-000000000004',
    jsonb_build_object('supplier_id', p_supplier, 'invoice_no', p_inv, 'bill_date', '2026-11-12', 'mode', 'credit', 'amount_kobo', p_total, 'reader', 'off', 'order_id', p_order),
    '[]', jsonb_build_array(jsonb_build_object('code', 'C', 'name', 'Complete', 'ok', true, 'detail', ''), jsonb_build_object('code', 'A', 'name', 'Adds up', 'ok', true, 'detail', ''),
                            jsonb_build_object('code', 'P', 'name', 'Makes sense', 'ok', true, 'detail', ''), jsonb_build_object('code', 'D', 'name', 'Not a duplicate', 'ok', true, 'detail', '')),
    'post', '{}', 'policy-1.0', 'checks-1.1',
    jsonb_build_object('memo', 'Purchase bill ' || p_inv, 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
      jsonb_build_object('account', '5000', 'debit', p_total, 'credit', 0),
      jsonb_build_object('account', '2000', 'debit', 0, 'credit', p_total, 'supplier', p_supplier))))
$$;

select public.review_order((select id from o where name = 'chef2'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve');   -- for 11-10: gone
insert into o values ('today', (public.submit_order('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000006',
  'bbbbbbbb-0000-0000-0000-000000000005', '2026-11-12', pg_temp.lines())->>'order_id')::bigint);
insert into o values ('pending', pg_temp.order('aaaaaaaa-0000-0000-0000-000000000006', '2026-11-12'));
select public.review_order((select id from o where name = 'today'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve');

select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('ord:other', 6850000), 'ORD-1', 6850000, (select id from o where name = 'today'), 'bbbbbbbb-0000-0000-0000-000000000106')$q$,
  '%isn''t the order''s supplier%', 'a bill can''t be received against another supplier''s order');
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('ord:pending', 6850000), 'ORD-2', 6850000, (select id from o where name = 'pending'))$q$,
  '%isn''t approved%', 'a bill can''t be received against an order nobody approved');
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('ord:old', 6850000), 'ORD-3', 6850000, (select id from o where name = 'chef2'))$q$,
  '%isn''t expected today%', 'a bill can''t be received against an order for another day');
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('ord:missed', 2700000), 'ORD-4', 2700000, (select id from o where name = 'chef'))$q$,
  '%already marked%', 'a delivery marked as didn''t come can''t also be received');

select pg_temp.send(pg_temp.bill('ord:ok', 6850000), 'ORD-5', 6850000, (select id from o where name = 'today'));
select pg_temp.is('the bill posts, tied to its order, and the delivery is marked received with it',
  (select d.status || ',' || (d.order_id = x.order_id) || ',' || x.status || ',' || (x.document_id = d.id)
   from public.documents d join public.order_deliveries x on x.order_id = d.order_id and x.delivery_date = d.delivery_date where d.doc_key = 'ord:ok'),
  'posted,true,received,true');
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('ord:twice', 6850000), 'ORD-6', 6850000, (select id from o where name = 'today'))$q$,
  '%already marked%', 'a second bill can''t be received against the same delivery');

-- Who sees which orders, as the app would ask
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('a receiver sees only approved orders, prices included', 0,
  $q$select count(*) from public.orders where outlet_id = '22222222-2222-2222-2222-222222222222' and status <> 'approved'$q$);
select pg_temp.sees('a receiver sees the lines of the approved orders', 1,
  $q$select count(distinct order_id) from public.order_lines where order_id = (select id from o where name = 'today') and amount_kobo is not null$q$);
select pg_temp.sees('a receiver sees the day''s expected deliveries', 2,
  $q$select count(*) from public.expected_deliveries('22222222-2222-2222-2222-222222222222', '2026-11-12')$q$);
do $$ begin
  begin
    perform public.submit_order('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-11-12', '[]');
    raise exception 'submit_order was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t call the ordering function (server only)';
  end;
  begin
    perform public.mark_didnt_come(1, '2026-11-12', 'aaaaaaaa-0000-0000-0000-000000000004');
    raise exception 'mark_didnt_come was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t call "didn''t come" directly (server only)';
  end;
  begin
    insert into public.orders (outlet_id, supplier_id, for_date, created_by) values ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-11-12', 'aaaaaaaa-0000-0000-0000-000000000004');
    raise exception 'orders took a direct insert';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t write an order directly';
  end;
end $$;
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000006';
-- Every staff member receives, so the chef also sees the approved orders others placed: the deliveries to take.
select pg_temp.sees('the chef sees every order they placed, decided or not, and every approved one', 6,
  $q$select count(*) from public.orders where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('the GM sees every order at the outlet', 7,
  $q$select count(*) from public.orders where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
commit;

reset kanjo.test_clock;
