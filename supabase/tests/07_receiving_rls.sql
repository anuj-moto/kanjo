-- Who sees which bills, photos, readings and exceptions. Each block runs as a signed-in app user, as the app would.
-- Counts are on the test outlet, after 06_receiving.
\set QUIET on
create or replace function pg_temp.sees(p_label text, p_expected int, p_sql text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql into n;
  if n <> p_expected then raise exception '% -> expected %, saw %', p_label, p_expected, n; end if;
  raise notice 'PASS  %', p_label;
end $$;
grant execute on function pg_temp.sees(text, int, text) to authenticated;

-- A bill whose photo Claude has read, but whose receiver hasn't typed the total yet.
set kanjo.test_clock = '2026-11-05 10:00+05:30';
do $$
declare r jsonb;
begin
  r := public.record_evidence('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000004', 'rcv:hidden', 'bill_photo',
         'test/hidden.jpg', encode(sha256(convert_to('rcv:hidden', 'UTF8')), 'hex'), 'image/jpeg', 1000);
  perform public.record_extraction((r->>'evidence_id')::bigint, 'bill_read', 1, 'test-model', 'bill_read.a@1', 'bill@1', 'ok', '{"total":{"value":"44,000"}}', '{}');
end $$;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('receiver sees only the bills they handed in', 8, $q$select count(*) from public.documents where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('receiver sees only exceptions on their own bills', 5, $q$select count(*) from public.exceptions where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('receiver sees the photos of their own bills', 15, $q$select count(*) from public.evidence where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('receiver can''t see Claude''s reading before typing the total', 0, $q$select count(*) from public.extractions x join public.evidence e on e.id = x.evidence_id where e.storage_path = 'test/hidden.jpg'$q$);
do $$ begin
  begin
    perform public.submit_bill(1, 'aaaaaaaa-0000-0000-0000-000000000004', '{}', '[]', '[]', 'post', '{}', 'policy-1.0', 'checks-1.1', '{}');
    raise exception 'submit_bill was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t call the sending function (server only)';
  end;
  begin
    perform public.resolve_exception(1, 'aaaaaaaa-0000-0000-0000-000000000004', 'accept', 'x');
    raise exception 'resolve_exception was callable';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t call the clearing function (server only)';
  end;
  begin
    insert into public.documents (outlet_id, doc_type, doc_key, created_by) values ('22222222-2222-2222-2222-222222222222', 'bill', 'rls:direct', 'aaaaaaaa-0000-0000-0000-000000000004');
    raise exception 'direct insert was accepted';
  exception when insufficient_privilege then raise notice 'PASS  an app user can''t write a document directly';
  end;
end $$;
commit;

do $$ begin perform public.record_blind_total((select id from public.documents where doc_key = 'rcv:hidden'), 'aaaaaaaa-0000-0000-0000-000000000004', 4400000); end $$;
begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.sees('once the total is typed, the receiver sees the reading', 1, $q$select count(*) from public.extractions x join public.evidence e on e.id = x.evidence_id where e.storage_path = 'test/hidden.jpg'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.sees('GM sees every bill at the outlet', 10, $q$select count(*) from public.documents where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('GM sees every exception at the outlet, his own and the owner''s queue too', 7, $q$select count(*) from public.exceptions where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
select pg_temp.sees('GM sees Claude''s readings of other people''s bills', 1, $q$select count(*) from public.extractions x join public.evidence e on e.id = x.evidence_id where e.storage_path = 'test/hidden.jpg'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_temp.sees('the owner sees every bill at the outlet', 10, $q$select count(*) from public.documents where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000002';
select pg_temp.sees('accountant sees no bills from an outlet they are not on', 0, $q$select count(*) from public.documents where outlet_id = '22222222-2222-2222-2222-222222222222'$q$);
commit;

begin; set local role authenticated; set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000005';
select pg_temp.sees('a former receiver sees no bills', 0, $q$select count(*) from public.documents$q$);
select pg_temp.sees('a former receiver sees no photos', 0, $q$select count(*) from public.evidence$q$);
commit;

begin; set local role anon;
do $$ begin
  begin
    perform 1 from public.documents limit 1;
    raise exception 'someone not signed in could read bills';
  exception when insufficient_privilege then raise notice 'PASS  someone not signed in can''t read bills';
  end;
end $$;
commit;
reset kanjo.test_clock;
