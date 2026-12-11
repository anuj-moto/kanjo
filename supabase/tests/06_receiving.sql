-- Receiving: photos, the blind total, documents, checks and exceptions. Every rule the database must hold on its own.
-- Uses the test outlet (from 01_seed) on days the other tests don't touch, so nothing else moves.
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

-- A bill with both photos and its blind total, by one person. Returns the document id.
create or replace function pg_temp.bill(p_key text, p_by uuid, p_total bigint) returns bigint language plpgsql as $$
declare o uuid := '22222222-2222-2222-2222-222222222222'; r jsonb;
begin
  r := public.record_evidence(o, p_by, p_key, 'bill_photo', 'test/' || p_key || '-b.jpg', encode(sha256(convert_to(p_key || ':bill', 'UTF8')), 'hex'), 'image/jpeg', 1000);
  perform public.record_evidence(o, p_by, p_key, 'goods_photo', 'test/' || p_key || '-g.jpg', encode(sha256(convert_to(p_key || ':goods', 'UTF8')), 'hex'), 'image/jpeg', 1000);
  perform public.record_blind_total((r->>'document_id')::bigint, p_by, p_total);
  return (r->>'document_id')::bigint;
end $$;
create or replace function pg_temp.checks(p_ok boolean) returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('code', 'C', 'name', 'Complete', 'ok', true, 'detail', ''),
    jsonb_build_object('code', 'A', 'name', 'Adds up', 'ok', true, 'detail', ''),
    jsonb_build_object('code', 'P', 'name', 'Makes sense', 'ok', p_ok, 'detail', case when p_ok then '' else 'Tomatoes at ₹2,000 is 11.1% above the last approved ₹1,800' end),
    jsonb_build_object('code', 'D', 'name', 'Not a duplicate', 'ok', true, 'detail', ''))
$$;
create or replace function pg_temp.fields(p_inv text, p_total bigint) returns jsonb language sql as $$
  select jsonb_build_object('supplier_id', 'bbbbbbbb-0000-0000-0000-000000000005', 'invoice_no', p_inv, 'bill_date', '2026-11-05',
                            'mode', 'credit', 'amount_kobo', p_total, 'reader', 'off')
$$;
create or replace function pg_temp.entry(p_inv text, p_total bigint) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Purchase bill, Test supplier ' || p_inv, 'rule_version', 'posting-1.0', 'lines', jsonb_build_array(
    jsonb_build_object('account', '5000', 'debit', p_total, 'credit', 0),
    jsonb_build_object('account', '2000', 'debit', 0, 'credit', p_total, 'supplier', 'bbbbbbbb-0000-0000-0000-000000000005')))
$$;
create or replace function pg_temp.send(p_doc bigint, p_by uuid, p_inv text, p_total bigint, p_ok boolean, p_verdict text) returns jsonb language sql as $$
  select public.submit_bill(p_doc, p_by, pg_temp.fields(p_inv, p_total), '[]'::jsonb, pg_temp.checks(p_ok), p_verdict,
    case when p_ok then '{}'::text[] else '{price}'::text[] end, 'policy-1.0', 'checks-1.1', pg_temp.entry(p_inv, p_total))
$$;

set kanjo.test_clock = '2026-11-05 09:00+05:30';

-- Who may hand in a bill, and what a photo can stand behind
select pg_temp.refused($q$select public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000002', 'rcv:acct', 'bill_photo', 'p', repeat('a', 64), 'image/jpeg', 1)$q$,
  '%can''t receive bills%', 'someone without the receiving duty can''t hand in a bill');
select pg_temp.refused($q$select public.record_evidence('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000005', 'rcv:former', 'bill_photo', 'p', repeat('b', 64), 'image/jpeg', 1)$q$,
  '%can''t receive bills%', 'a former receiver can''t hand in a bill');
do $$ begin perform pg_temp.bill('rcv:one', 'aaaaaaaa-0000-0000-0000-000000000004', 4500000); end $$;
select pg_temp.refused($q$select public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'rcv:two', 'bill_photo', 'p', encode(sha256(convert_to('rcv:one:bill', 'UTF8')), 'hex'), 'image/jpeg', 1)$q$,
  '%already on bill%', 'the same photo can''t stand behind two bills');
select pg_temp.refused($q$select public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'rcv:one', 'goods_photo', 'p', repeat('c', 64), 'image/jpeg', 1)$q$,
  '%belongs to someone else%', 'nobody adds photos to someone else''s bill');

-- Kept as written
select pg_temp.refused($q$update public.evidence set bytes = 2 where storage_path like 'test/rcv:one%'$q$, '%kept as written%', 'a stored photo record can''t be edited');
select pg_temp.refused($q$update public.documents set amount_kobo = 1 where doc_key = 'rcv:one'$q$, '%only through their database functions%', 'a document can''t be edited directly');
select pg_temp.refused($q$delete from public.documents where doc_key = 'rcv:one'$q$, '%only through their database functions%', 'a document can''t be deleted');

-- The blind total
select pg_temp.refused($q$select public.record_blind_total((select id from public.documents where doc_key = 'rcv:one'), 'aaaaaaaa-0000-0000-0000-000000000004', 5400000)$q$,
  '%already typed%', 'the total typed from the paper is set once');
select pg_temp.refused($q$select public.record_blind_total((select id from public.documents where doc_key = 'rcv:one'), 'aaaaaaaa-0000-0000-0000-000000000003', 4500000)$q$,
  '%only whoever is entering%', 'only whoever enters the bill types its total');

-- Posting
do $$
declare d bigint := (select id from public.documents where doc_key = 'rcv:one'); r jsonb; e public.journal_entries%rowtype;
begin
  r := pg_temp.send(d, 'aaaaaaaa-0000-0000-0000-000000000004', 'T-100', 4500000, true, 'post');
  select * into e from public.journal_entries where id = (r->>'entry_id')::bigint;
  assert r->>'status' = 'posted' and e.idempotency_key = 'doc:' || d and e.posted_by = 'aaaaaaaa-0000-0000-0000-000000000004', 'clean bill did not post';
  assert (select status from public.documents where id = d) = 'posted';
  assert public.verify_chain('22222222-2222-2222-2222-222222222222') is null, 'seal broken';
  raise notice 'PASS  a clean bill posts once, through post_entry, and the seal holds';
end $$;
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('rcv:fail', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-101', 4400000, false, 'post')$q$,
  '%only when every check passes%', 'a bill with a failed check can''t post');
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('rcv:amt', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-102', 4500000, true, 'post')$q$,
  '%total typed from the paper%', 'the amount must be the total typed from the paper');
select pg_temp.refused($q$select public.submit_bill(
    (public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'rcv:nogoods', 'bill_photo', 'p', repeat('d', 64), 'image/jpeg', 1)->>'document_id')::bigint,
    'aaaaaaaa-0000-0000-0000-000000000004', pg_temp.fields('T-103', 100), '[]', pg_temp.checks(true), 'post', '{}', 'policy-1.0', 'checks-1.1', pg_temp.entry('T-103', 100))$q$,
  '%type the total%', 'a bill without its blind total can''t be sent');
select pg_temp.refused($q$select pg_temp.send(pg_temp.bill('rcv:dup', 'aaaaaaaa-0000-0000-0000-000000000004', 4500000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-100', 4500000, false, 'exception')$q$,
  '%already in the books%', 'the same invoice from the same supplier can''t be live twice');
select pg_temp.refused($q$select public.submit_bill((select id from public.documents where doc_key = 'rcv:one'), 'aaaaaaaa-0000-0000-0000-000000000004', pg_temp.fields('T-100', 4500000), '[]', pg_temp.checks(true), 'post', '{}', 'policy-1.0', 'checks-1.1', pg_temp.entry('T-100', 4500000))$q$,
  '%already sent%', 'a bill is sent once');

-- Who gets the exception
do $$
declare staff jsonb; gm jsonb; owner jsonb;
begin
  staff := pg_temp.send(pg_temp.bill('rcv:x-staff', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-200', 4400000, false, 'exception');
  gm := pg_temp.send(pg_temp.bill('rcv:x-gm', 'aaaaaaaa-0000-0000-0000-000000000003', 4400000), 'aaaaaaaa-0000-0000-0000-000000000003', 'T-201', 4400000, false, 'exception');
  owner := pg_temp.send(pg_temp.bill('rcv:x-owner', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-202', 4400000, false, 'owner');
  assert staff->>'assigned_role' = 'gm' and gm->>'assigned_role' = 'owner' and owner->>'assigned_role' = 'owner',
    format('routing %s %s %s', staff->>'assigned_role', gm->>'assigned_role', owner->>'assigned_role');
  raise notice 'PASS  a stopped bill goes to the GM; the GM''s own bills and anything over a limit go to the owner';
end $$;

-- Clearing exceptions: never by whoever entered the bill
select pg_temp.refused($q$select public.resolve_exception((select x.id from public.exceptions x join public.documents d on d.id = x.document_id where d.doc_key = 'rcv:x-staff'), 'aaaaaaaa-0000-0000-0000-000000000004', 'accept', 'looks fine')$q$,
  '%only the GM or the owner%', 'a receiver can''t clear their own bill');
select pg_temp.refused($q$select public.resolve_exception((select x.id from public.exceptions x join public.documents d on d.id = x.document_id where d.doc_key = 'rcv:x-gm'), 'aaaaaaaa-0000-0000-0000-000000000003', 'accept', 'mine is fine')$q$,
  '%waits for the owner%', 'the GM can''t clear a bill he entered');
select pg_temp.refused($q$select public.resolve_exception((select x.id from public.exceptions x join public.documents d on d.id = x.document_id where d.doc_key = 'rcv:x-owner'), 'aaaaaaaa-0000-0000-0000-000000000003', 'approve', 'ok')$q$,
  '%waits for the owner%', 'the GM can''t approve what is over a limit');
select pg_temp.refused($q$select public.resolve_exception((select x.id from public.exceptions x join public.documents d on d.id = x.document_id where d.doc_key = 'rcv:x-staff'), 'aaaaaaaa-0000-0000-0000-000000000003', 'accept', '  ')$q$,
  '%say why in a note%', 'marking a bill correct needs a note');
do $$
declare x bigint := (select x.id from public.exceptions x join public.documents d on d.id = x.document_id where d.doc_key = 'rcv:x-staff'); r jsonb;
begin
  r := public.resolve_exception(x, 'aaaaaaaa-0000-0000-0000-000000000003', 'accept', 'Price confirmed with the supplier', pg_temp.entry('T-200', 4400000));
  assert r->>'status' = 'posted';
  assert (select resolution from public.exceptions where id = x) = 'accepted' and (select resolved_by from public.exceptions where id = x) = 'aaaaaaaa-0000-0000-0000-000000000003';
  raise notice 'PASS  the GM marks a receiver''s bill correct with a note, and it posts';
end $$;
select pg_temp.refused($q$select public.resolve_exception((select x.id from public.exceptions x join public.documents d on d.id = x.document_id where d.doc_key = 'rcv:x-staff'), 'aaaaaaaa-0000-0000-0000-000000000001', 'approve', 'again')$q$,
  '%already settled%', 'an exception is settled once');

-- The owner approves their own, marked
do $$
declare d bigint; x bigint;
begin
  perform pg_temp.send(pg_temp.bill('rcv:x-self', 'aaaaaaaa-0000-0000-0000-000000000001', 4400000), 'aaaaaaaa-0000-0000-0000-000000000001', 'T-203', 4400000, false, 'exception');
  select xx.id, dd.id into x, d from public.exceptions xx join public.documents dd on dd.id = xx.document_id where dd.doc_key = 'rcv:x-self';
  assert (select assigned_role from public.exceptions where id = x) = 'owner', 'the owner''s own bill should wait for the owner';
  begin
    perform public.resolve_exception(x, 'aaaaaaaa-0000-0000-0000-000000000001', 'approve', null, pg_temp.entry('T-203', 4400000));
    raise exception 'self-approval without a note was accepted';
  exception when others then
    if sqlerrm not like '%needs a note%' then raise; end if;
  end;
  perform public.resolve_exception(x, 'aaaaaaaa-0000-0000-0000-000000000001', 'approve', 'Bought it myself at the market', pg_temp.entry('T-203', 4400000));
  assert (select self_approved from public.exceptions where id = x) and (select self_approved from public.documents where id = d), 'self-approval not marked';
  raise notice 'PASS  the owner clears their own bill only with a note, and it is marked self-approved';
end $$;

-- Sending on, rejecting
do $$
declare d bigint; x bigint;
begin
  perform pg_temp.send(pg_temp.bill('rcv:x-send', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-204', 4400000, false, 'exception');
  select xx.id, dd.id into x, d from public.exceptions xx join public.documents dd on dd.id = xx.document_id where dd.doc_key = 'rcv:x-send';
  perform public.resolve_exception(x, 'aaaaaaaa-0000-0000-0000-000000000003', 'escalate', 'Price looks high to me');
  assert (select assigned_role from public.exceptions where id = x) = 'owner';
  perform public.resolve_exception(x, 'aaaaaaaa-0000-0000-0000-000000000001', 'reject', 'Returned to the supplier');
  assert (select status from public.documents where id = d) = 'rejected' and (select status from public.exceptions where id = x) = 'rejected';
  raise notice 'PASS  the GM sends a bill on to the owner, who rejects it with a note';
end $$;
do $$
begin
  assert pg_temp.send(pg_temp.bill('rcv:again', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-204', 4400000, true, 'post')->>'status' = 'posted';
  raise notice 'PASS  a rejected invoice can be entered again, correctly';
end $$;

-- A fix re-checks everything and posts as a new revision
do $$
declare d bigint; x bigint; r jsonb;
begin
  perform pg_temp.send(pg_temp.bill('rcv:x-fix', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-205', 4400000, false, 'exception');
  select xx.id, dd.id into x, d from public.exceptions xx join public.documents dd on dd.id = xx.document_id where dd.doc_key = 'rcv:x-fix';
  r := public.fix_bill(d, 'aaaaaaaa-0000-0000-0000-000000000003', pg_temp.fields('T-205', 4000000), '[]', pg_temp.checks(true), 'post', '{}',
                       'policy-1.0', 'checks-1.1', pg_temp.entry('T-205', 4000000));
  assert r->>'status' = 'posted' and (select revision from public.documents where id = d) = 2 and (select resolution from public.exceptions where id = x) = 'fixed';
  assert (select count(distinct run_no) from public.check_runs where document_id = d) = 2, 'both check runs kept';
  raise notice 'PASS  the GM fixes a bill from the paper; every check runs again and it posts as a new revision';
end $$;

-- Approved after the 11:00 lock, a bill posts to today, linked back to the day it belongs to
do $$
declare d bigint; x bigint; e public.journal_entries%rowtype;
begin
  perform pg_temp.send(pg_temp.bill('rcv:x-late', 'aaaaaaaa-0000-0000-0000-000000000004', 4400000), 'aaaaaaaa-0000-0000-0000-000000000004', 'T-206', 4400000, false, 'exception');
  select xx.id, dd.id into x, d from public.exceptions xx join public.documents dd on dd.id = xx.document_id where dd.doc_key = 'rcv:x-late';
  perform set_config('kanjo.test_clock', '2026-11-06 12:00+05:30', false);
  perform public.resolve_exception(x, 'aaaaaaaa-0000-0000-0000-000000000003', 'accept', 'Price confirmed with the supplier', pg_temp.entry('T-206', 4400000));
  select * into e from public.journal_entries where id = (select entry_id from public.documents where id = d);
  assert e.business_date = '2026-11-06' and e.linked_business_date = '2026-11-05', format('posted to %s linked %s', e.business_date, e.linked_business_date);
  perform set_config('kanjo.test_clock', '2026-11-05 09:00+05:30', false);
  raise notice 'PASS  approved after the 11:00 lock, a bill posts to today, linked back to its day';
end $$;
reset kanjo.test_clock;
