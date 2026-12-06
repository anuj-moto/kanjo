-- Bills typed by hand, general requests, suppliers with the owner's approval, orders sent to the supplier, due dates,
-- supplier payments, and who is told what. Uses the test outlet on days the other tests don't touch.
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

insert into public.people (id, display_name, slack_user_id) values ('aaaaaaaa-0000-0000-0000-000000000006', 'Head chef', 'U_CHEF') on conflict do nothing;
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 'staff', '{ordering}', date '2025-10-01') on conflict do nothing;

create temp table t (name text primary key, id bigint);
grant execute on function pg_temp.is(text, text, text) to authenticated;
grant all on t to authenticated;
create or replace function pg_temp.checks() returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('code', 'C', 'name', 'Complete', 'ok', true, 'detail', ''), jsonb_build_object('code', 'A', 'name', 'Adds up', 'ok', true, 'detail', ''),
                           jsonb_build_object('code', 'P', 'name', 'Makes sense', 'ok', true, 'detail', ''), jsonb_build_object('code', 'D', 'name', 'Not a duplicate', 'ok', true, 'detail', ''))
$$;
create or replace function pg_temp.typed(p_by text, p_key text, p_inv text, p_total bigint) returns jsonb language sql as $$
  select public.submit_typed_bill('22222222-2222-2222-2222-222222222222', p_by::uuid, p_key,
    jsonb_build_object('supplier_id', 'bbbbbbbb-0000-0000-0000-000000000005', 'invoice_no', p_inv, 'bill_date', '2026-11-20', 'mode', 'credit', 'amount_kobo', p_total),
    '[]', pg_temp.checks(), 'post', '{}', 'policy-1.0', 'checks-1.1', array['Typed in by hand: no photo yet'])
$$;

set ki.test_clock = '2026-11-20 10:00+05:30';

-- ---------------------------------------------------------------- bills typed by hand
insert into t values ('typed', (pg_temp.typed('aaaaaaaa-0000-0000-0000-000000000004', 'typed:one', 'TYP-1', 2500000)->>'document_id')::bigint);
select pg_temp.is('a typed bill never posts by itself: it waits for the GM, with no photo',
  (select d.status || ',' || x.kind || ',' || x.assigned_role || ',' || (select count(*) from public.evidence e where e.document_id = d.id)
   from public.documents d join public.exceptions x on x.document_id = d.id where d.id = (select id from t where name = 'typed')), 'exception,typed,gm,0');
select pg_temp.is('the GM''s typed bill waits for the owner',
  (pg_temp.typed('aaaaaaaa-0000-0000-0000-000000000003', 'typed:gm', 'TYP-2', 1000000))->>'assigned_role', 'owner');
select pg_temp.refused($q$select pg_temp.typed('aaaaaaaa-0000-0000-0000-000000000006', 'typed:chef', 'TYP-3', 1000000)$q$, '%can''t receive bills%', 'the chef can''t type a bill in');
select pg_temp.refused($q$select pg_temp.typed('aaaaaaaa-0000-0000-0000-000000000004', 'typed:again', 'TYP-1', 2500000)$q$, '%already in the books%', 'a typed bill can''t repeat an invoice already waiting');
select pg_temp.refused($q$select pg_temp.typed('aaaaaaaa-0000-0000-0000-000000000004', 'typed:one', 'TYP-9', 2500000)$q$, '%already sent%', 'the same typed bill sent twice is refused');

select public.add_bill_photo((select id from t where name = 'typed'), 'aaaaaaaa-0000-0000-0000-000000000004', 'bill_photo', 'test/typed.jpg', repeat('7', 64), 'image/jpeg', 900);
select pg_temp.is('whoever typed it adds the photo while it waits',
  (select count(*)::text from public.evidence where document_id = (select id from t where name = 'typed') and kind = 'bill_photo'), '1');
select pg_temp.refused($q$select public.add_bill_photo((select id from t where name = 'typed'), 'aaaaaaaa-0000-0000-0000-000000000006', 'goods_photo', 'x', repeat('8', 64), 'image/jpeg', 1)$q$,
  '%only whoever entered the bill%', 'someone else can''t add photos to it');

-- ---------------------------------------------------------------- requests
insert into t values ('ask', (public.submit_request('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'operational', 'Gas cylinder refill', null, 4500000, null)->>'request_id')::bigint);
insert into t values ('gmask', (public.submit_request('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'maintenance', 'Freezer repair', null, 15000000, null)->>'request_id')::bigint);
insert into t values ('ownerask', (public.submit_request('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'other', 'New menu boards', null, null, null)->>'request_id')::bigint);
select pg_temp.is('requests wait where orders do: staff with the GM, the GM''s with the owner, the owner''s own stand marked',
  (select string_agg(status || case when self_approved then '*' else '' end, ',' order by id) from public.requests where id in (select id from t where name in ('ask', 'gmask', 'ownerask'))),
  'submitted,escalated,approved*');
select pg_temp.is('the GM is told about the staff request; the person who asked is not',
  (select string_agg(person_id::text, ',') from public.notifications where link = '/requests/' || (select id from t where name = 'ask')), 'aaaaaaaa-0000-0000-0000-000000000003');
select pg_temp.refused($q$select public.submit_request('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'other', 'x', null, null, null)$q$,
  '%requests_title_check%', 'a request says what it''s for');
select pg_temp.refused($q$select public.review_request((select id from t where name = 'ask'), 'aaaaaaaa-0000-0000-0000-000000000004', 'approve')$q$, '%only the GM or the owner%', 'staff don''t decide requests');
select pg_temp.refused($q$select public.review_request((select id from t where name = 'gmask'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve')$q$, '%waits for the owner%', 'the GM can''t approve the GM''s own request');
select pg_temp.refused($q$select public.review_request((select id from t where name = 'ask'), 'aaaaaaaa-0000-0000-0000-000000000003', 'reject')$q$, '%say why%', 'rejecting a request needs a note');
select public.review_request((select id from t where name = 'ask'), 'aaaaaaaa-0000-0000-0000-000000000003', 'escalate', 'Over the petty cash limit');
select public.review_request((select id from t where name = 'ask'), 'aaaaaaaa-0000-0000-0000-000000000001', 'approve');
select pg_temp.is('when the owner approves, whoever asked and the GM who sent it on are told; the owner is not',
  (select string_agg(person_id::text, ',' order by person_id) from public.notifications where link = '/requests/' || (select id from t where name = 'ask') and title = 'Request approved'),
  'aaaaaaaa-0000-0000-0000-000000000003,aaaaaaaa-0000-0000-0000-000000000004');
select pg_temp.refused($q$select public.close_request((select id from t where name = 'gmask'), 'aaaaaaaa-0000-0000-0000-000000000003')$q$, '%only an approved request%', 'only an approved request is marked done');
select public.close_request((select id from t where name = 'ask'), 'aaaaaaaa-0000-0000-0000-000000000004', 'Refilled at the gas agency');
select pg_temp.is('whoever asked marks it done', (select status from public.requests where id = (select id from t where name = 'ask')), 'done');
select pg_temp.refused($q$update public.requests set status = 'approved' where id = (select id from t where name = 'gmask')$q$, '%only through their database functions%', 'a request can''t be approved by editing it');

-- ---------------------------------------------------------------- suppliers
select public.add_supplier('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'Gas Co', '+919820000001', 'Imran', 'Gas', 7);
select public.add_supplier('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'Fish Co', null, null, null, null);
select pg_temp.is('a supplier the GM adds waits for the owner, and can''t be used yet',
  (select approval || ',' || active from public.suppliers where name = 'Gas Co'), 'pending,false');
select pg_temp.is('a supplier the owner adds is live at once',
  (select approval || ',' || active from public.suppliers where name = 'Fish Co'), 'approved,true');
create or replace function pg_temp.sees_supplier(p_name text) returns int language sql as $$ select count(*)::int from public.suppliers where name = p_name $$;
grant execute on function pg_temp.sees_supplier(text) to authenticated;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.is('staff don''t see a supplier until the owner approves it', pg_temp.sees_supplier('Gas Co')::text, '0');
commit;
select pg_temp.refused($q$select public.add_supplier('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'Any Co', null, null, null, null)$q$, '%only the GM or the owner%', 'staff don''t add suppliers');
select pg_temp.refused($q$select public.add_supplier('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'gas co', null, null, null, null)$q$, '%already a supplier%', 'the same name isn''t added twice');
select pg_temp.refused($q$select public.decide_supplier((select id from public.suppliers where name = 'Gas Co'), 'aaaaaaaa-0000-0000-0000-000000000003', true)$q$, '%only the owner%', 'the GM can''t approve the supplier he proposed');
select pg_temp.refused($q$select public.decide_supplier((select id from public.suppliers where name = 'Gas Co'), 'aaaaaaaa-0000-0000-0000-000000000001', false)$q$, '%say why%', 'turning a supplier down needs a note');
select public.decide_supplier((select id from public.suppliers where name = 'Gas Co'), 'aaaaaaaa-0000-0000-0000-000000000001', true);
select pg_temp.is('once the owner approves, the supplier is live and the GM is told',
  (select s.active || ',' || (select count(*) from public.notifications n where n.person_id = 'aaaaaaaa-0000-0000-0000-000000000003' and n.title = 'Supplier approved')
   from public.suppliers s where s.name = 'Gas Co'), 'true,1');

-- ---------------------------------------------------------------- orders sent to the supplier
create or replace function pg_temp.lines() returns jsonb language sql as $$
  select '[{"item":"Tomatoes (basket)","item_key":"tomatoes basket","qty_milli":10000,"unit_price_kobo":180000,"amount_kobo":1800000}]'::jsonb
$$;
insert into t values ('order', (public.submit_order('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000006', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-11-21', pg_temp.lines())->>'order_id')::bigint);
select pg_temp.refused($q$select public.mark_order_sent((select id from t where name = 'order'), 'aaaaaaaa-0000-0000-0000-000000000003')$q$, '%only an approved order%', 'an order goes to the supplier only once approved');
select public.review_order((select id from t where name = 'order'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve');
select pg_temp.is('the chef is told the GM approved it', (select count(*)::text from public.notifications where person_id = 'aaaaaaaa-0000-0000-0000-000000000006'
  and link = '/orders/' || (select id from t where name = 'order') and title = 'Order approved'), '1');
select pg_temp.refused($q$select public.mark_order_sent((select id from t where name = 'order'), 'aaaaaaaa-0000-0000-0000-000000000004')$q$, '%only the GM or the owner%', 'a receiver doesn''t send orders to suppliers');
select pg_temp.refused($q$select public.mark_order_sent((select id from t where name = 'order'), 'aaaaaaaa-0000-0000-0000-000000000003', '2026-11-19')$q$, '%can''t be in the past%', 'the confirmed day can''t be in the past');
select public.mark_order_sent((select id from t where name = 'order'), 'aaaaaaaa-0000-0000-0000-000000000003', '2026-11-22', 'Confirmed for Sunday');
select pg_temp.is('the supplier''s day stands, and receivers and the owner are told it''s coming',
  (select o.for_date || ',' || (select string_agg(n.person_id::text, ',' order by n.person_id) from public.notifications n where n.link = '/orders/' || o.id and n.title = 'Order confirmed with the supplier')
   from public.orders o where o.id = (select id from t where name = 'order')),
  '2026-11-22,aaaaaaaa-0000-0000-0000-000000000001,aaaaaaaa-0000-0000-0000-000000000004,aaaaaaaa-0000-0000-0000-000000000006');

-- ---------------------------------------------------------------- due dates and payments
do $$
declare r jsonb; d bigint;
begin
  r := public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'pay:bill', 'bill_photo', 'test/pay-b.jpg', repeat('5', 64), 'image/jpeg', 900);
  perform public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'pay:bill', 'goods_photo', 'test/pay-g.jpg', repeat('6', 64), 'image/jpeg', 900);
  d := (r->>'document_id')::bigint;
  perform public.record_blind_total(d, 'aaaaaaaa-0000-0000-0000-000000000004', 6850000);
  perform public.submit_bill(d, 'aaaaaaaa-0000-0000-0000-000000000004',
    jsonb_build_object('supplier_id', 'bbbbbbbb-0000-0000-0000-000000000005', 'invoice_no', 'PAY-1', 'bill_date', '2026-11-20', 'mode', 'credit', 'amount_kobo', 6850000, 'reader', 'off'),
    '[]', pg_temp.checks(), 'post', '{}', 'policy-1.0', 'checks-1.1',
    jsonb_build_object('memo', 'Purchase bill PAY-1', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
      jsonb_build_object('account', '5000', 'debit', 6850000, 'credit', 0), jsonb_build_object('account', '2000', 'debit', 0, 'credit', 6850000, 'supplier', 'bbbbbbbb-0000-0000-0000-000000000005'))));
  insert into t values ('bill', d);
end $$;
create or replace function pg_temp.pay(p_by text, p_key text, p_amount bigint, p_entry_amount bigint default null, p_proof jsonb default null) returns jsonb language sql as $$
  select public.pay_bills('22222222-2222-2222-2222-222222222222', p_by::uuid, p_key, 'bbbbbbbb-0000-0000-0000-000000000005', 'bank', 'NEFT-0001',
    jsonb_build_array(jsonb_build_object('document_id', (select id from t where name = 'bill'), 'amount_kobo', p_amount)),
    jsonb_build_object('memo', 'Payment to Test supplier, NEFT-0001', 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
      jsonb_build_object('account', '2000', 'debit', coalesce(p_entry_amount, p_amount), 'credit', 0, 'supplier', 'bbbbbbbb-0000-0000-0000-000000000005'),
      jsonb_build_object('account', '1020', 'debit', 0, 'credit', coalesce(p_entry_amount, p_amount)))), p_proof)
$$;

select pg_temp.refused($q$select public.set_due_date((select id from t where name = 'bill'), 'aaaaaaaa-0000-0000-0000-000000000004', '2026-11-27')$q$, '%only the GM or the owner%', 'staff don''t set due dates');
select pg_temp.refused($q$select public.set_due_date((select id from t where name = 'bill'), 'aaaaaaaa-0000-0000-0000-000000000003', '2026-11-19')$q$, '%before it was received%', 'a bill isn''t due before it arrived');
select pg_temp.refused($q$select public.set_due_date((select id from t where name = 'typed'), 'aaaaaaaa-0000-0000-0000-000000000003', '2026-11-27')$q$, '%credit bills in the books%', 'a bill still waiting has no due date');
select public.set_due_date((select id from t where name = 'bill'), 'aaaaaaaa-0000-0000-0000-000000000003', '2026-11-21', 'Agreed by phone');

select pg_temp.refused($q$select pg_temp.pay('aaaaaaaa-0000-0000-0000-000000000003', 'pay:gm', 1000000)$q$, '%only the owner pays%', 'the GM can''t pay a supplier');
select pg_temp.refused($q$select pg_temp.pay('aaaaaaaa-0000-0000-0000-000000000001', 'pay:over', 6850001)$q$, '%owes only%', 'a payment never exceeds what a bill owes');
select pg_temp.refused($q$select pg_temp.pay('aaaaaaaa-0000-0000-0000-000000000001', 'pay:mismatch', 3000000, 3100000)$q$, '%doesn''t match the payment%', 'the entry must match the payment');
select pg_temp.pay('aaaaaaaa-0000-0000-0000-000000000001', 'pay:part', 3000000);
select pg_temp.is('a part payment posts as a payment entry and leaves the rest owed',
  (select public.outstanding((select id from t where name = 'bill'))::text || ',' || e.entry_type
   from public.documents p join public.journal_entries e on e.id = p.entry_id where p.doc_key = 'pay:part'), '3850000,payment');
select pg_temp.pay('aaaaaaaa-0000-0000-0000-000000000001', 'pay:rest', 3850000, null, '{"path":"test/proof.png","sha256":"4444444444444444444444444444444444444444444444444444444444444444","mime":"image/png","bytes":1200}');
select pg_temp.is('the rest is paid with the transfer screenshot kept beside it',
  (select public.outstanding((select id from t where name = 'bill'))::text || ',' || (select kind from public.evidence where document_id = p.id)
   from public.documents p where p.doc_key = 'pay:rest'), '0,payment_proof');
select pg_temp.refused($q$select pg_temp.pay('aaaaaaaa-0000-0000-0000-000000000001', 'pay:again', 100)$q$, '%owes only%', 'a paid bill takes no more payments');
select pg_temp.is('the GM and the accountant are told about each payment, the owner is not',
  (select count(distinct person_id)::text || ',' || bool_or(person_id = 'aaaaaaaa-0000-0000-0000-000000000001') from public.notifications where kind = 'payment' and outlet_id = '22222222-2222-2222-2222-222222222222'), '1,false');

-- ---------------------------------------------------------------- who sees what
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('the GM sees supplier payments, read only', 2, $q$select count(*) from public.documents where doc_type = 'payment' and outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('the GM sees what each bill still owes and when it''s due', 1,
  $q$select count(*) from public.bill_dues where document_id = (select id from t where name = 'bill') and paid_kobo = 6850000 and due_date = '2026-11-21'$q$);
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('a receiver sees no supplier payments', 0, $q$select count(*) from public.documents where doc_type = 'payment'$q$);
select pg_temp.sees('a receiver sees no dues', 0, $q$select count(*) from public.bill_dues$q$);
select pg_temp.sees('each person sees only their own notifications', 0, $q$select count(*) from public.notifications where person_id <> 'aaaaaaaa-0000-0000-0000-000000000004'$q$);
select pg_temp.sees('staff see their own requests only', 1, $q$select count(*) from public.requests where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
do $$ begin
  begin
    perform public.pay_bills('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'x', 'bbbbbbbb-0000-0000-0000-000000000005', 'bank', 'x', '[]', '{}');
    raise exception 'pay_bills was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t call the payment function (server only)';
  end;
  begin
    perform public.submit_typed_bill('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'x', '{}', '[]', '[]', 'post', '{}', 'policy-1.0', 'checks-1.1', '{}');
    raise exception 'submit_typed_bill was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t send a typed bill directly (server only)';
  end;
end $$;
commit;

reset ki.test_clock;
