-- Every rule the database must refuse to break. Uses the test outlet so the walkthrough books stay exact.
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

set kanjo.test_clock = '2026-10-27 09:00+05:30';

do $$
declare o uuid := '22222222-2222-2222-2222-222222222222'; s uuid := 'bbbbbbbb-0000-0000-0000-000000000005'; a bigint; b bigint; n int;
begin
  a := public.post_entry(o, '2026-10-27', 'purchase', 'Rules: credit bill', 'rules:bill1',
        jsonb_build_array(jsonb_build_object('account','5000','debit',100000), jsonb_build_object('account','2000','supplier',s,'credit',100000)), 'test');
  assert a is not null; raise notice 'PASS  a balanced entry posts';

  b := public.post_entry(o, '2026-10-27', 'purchase', 'Rules: credit bill', 'rules:bill1',
        jsonb_build_array(jsonb_build_object('account','5000','debit',100000), jsonb_build_object('account','2000','supplier',s,'credit',100000)), 'test');
  select count(*) into n from public.journal_entries where idempotency_key = 'rules:bill1';
  assert a = b and n = 1; raise notice 'PASS  the same request twice is posted once';
end $$;

select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','x','rules:unbal','[{"account":"6800","debit":500},{"account":"1020","credit":400}]','t')$q$, '%does not balance%', 'an unbalanced entry is refused');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','x','rules:one','[{"account":"6800","debit":0}]','t')$q$, '%does not balance%', 'a one-line entry is refused');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','x','rules:twosided','[{"account":"6800","debit":500,"credit":500},{"account":"1020","credit":0,"debit":0}]','t')$q$, '%one_sided%', 'a line that is both debit and credit is refused');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','purchase','x','rules:nosup','[{"account":"5000","debit":500},{"account":"2000","credit":500}]','t')$q$, '%needs a supplier%', 'a payable line without a supplier is refused');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','x','rules:strays','[{"account":"6800","debit":500,"supplier":"bbbbbbbb-0000-0000-0000-000000000005"},{"account":"1020","credit":500}]','t')$q$, '%does not take a supplier%', 'a supplier on a non-supplier account is refused');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','purchase','x','rules:otheroutlet','[{"account":"5000","debit":500},{"account":"2000","credit":500,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"}]','t')$q$, '%another outlet%', 'another outlet''s supplier is refused');
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','payment','x','rules:overpay','[{"account":"2000","debit":150000,"supplier":"bbbbbbbb-0000-0000-0000-000000000005"},{"account":"1020","credit":150000}]','t')$q$, '%would overpay%', 'paying more than is owed is refused');
select pg_temp.refused($q$update public.journal_lines set debit_kobo = 1 where id = (select min(id) from public.journal_lines)$q$, '%append-only%', 'editing a posted line is refused');
select pg_temp.refused($q$delete from public.journal_entries where idempotency_key = 'rules:bill1'$q$, '%append-only%', 'deleting a posted entry is refused');
select pg_temp.refused($q$truncate public.journal_lines$q$, '%append-only%', 'emptying the journal is refused');
select pg_temp.refused($q$insert into public.adjustment_requests (outlet_id, proposed_by, approved_by, reason) values ('22222222-2222-2222-2222-222222222222','aaaaaaaa-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000003','test')$q$, '%proposer_cannot_approve%', 'the person who proposes a correction cannot approve it');

do $$
declare eid bigint;
begin
  begin
    insert into public.journal_entries (outlet_id, business_date, entry_type, memo, idempotency_key, rule_version, hash)
      values ('22222222-2222-2222-2222-222222222222', '2026-10-27', 'adjustment', 'direct insert', 'rules:direct', 't', 'x') returning id into eid;
    insert into public.journal_lines (entry_id, account_code, debit_kobo) values (eid, '6800', 100);
    set constraints all immediate;
    raise exception 'should not get here';
  exception when others then
    assert sqlerrm like '%does not balance%', sqlerrm;
  end;
  raise notice 'PASS  an unbalanced entry slipped in by any other route is refused at commit';
end $$;

-- payment of exactly what is owed is fine
do $$ begin
  perform public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','payment','Rules: pay in full','rules:payfull',
    '[{"account":"2000","debit":100000,"supplier":"bbbbbbbb-0000-0000-0000-000000000005"},{"account":"1020","credit":100000}]','t');
  raise notice 'PASS  paying exactly what is owed posts';
end $$;

-- the lock: at 11:30 (India time) on the 28th, the 27th refuses entries; only a logged unlock by the owner reopens it, briefly
set kanjo.test_clock = '2026-10-28 11:30+05:30';
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','late','rules:late','[{"account":"6800","debit":500},{"account":"1020","credit":500}]','t')$q$, '%is locked%', 'after 11:00 the next day, a business day refuses entries');
select pg_temp.refused($q$select public.unlock_day('22222222-2222-2222-2222-222222222222','2026-10-27','aaaaaaaa-0000-0000-0000-000000000003','GM wants in')$q$, '%only the owner%', 'the GM cannot unlock a day');
select pg_temp.refused($q$select public.unlock_day('22222222-2222-2222-2222-222222222222','2026-10-27','aaaaaaaa-0000-0000-0000-000000000001','  ')$q$, '%needs a reason%', 'an unlock without a reason is refused');
do $$ declare n int; begin
  perform public.unlock_day('22222222-2222-2222-2222-222222222222','2026-10-27','aaaaaaaa-0000-0000-0000-000000000001','Supplier bill found in the office', 60);
  perform public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','late, under unlock','rules:late2','[{"account":"6800","debit":500},{"account":"1020","credit":500}]','t');
  select count(*) into n from public.audit_log where action = 'unlock_day';
  assert n = 1; raise notice 'PASS  the owner''s unlock (with reason, logged) lets the late entry in';
end $$;
set kanjo.test_clock = '2026-10-28 12:31+05:30';
select pg_temp.refused($q$select public.post_entry('22222222-2222-2222-2222-222222222222','2026-10-27','cost','late','rules:late3','[{"account":"6800","debit":500},{"account":"1020","credit":500}]','t')$q$, '%is locked%', 'when the unlock expires, the day is locked again');

-- day states only move forward; only the GM or the owner closes
set kanjo.test_clock = '2026-10-28 23:50+05:30';
select pg_temp.refused($q$select public.close_day('22222222-2222-2222-2222-222222222222','2026-10-28','aaaaaaaa-0000-0000-0000-000000000004')$q$, '%only the GM or the owner%', 'staff cannot close a day');
do $$ begin perform public.close_day('22222222-2222-2222-2222-222222222222','2026-10-28','aaaaaaaa-0000-0000-0000-000000000003'); raise notice 'PASS  the GM closes the shift'; end $$;
select pg_temp.refused($q$update public.business_days set state = 'open' where business_date = '2026-10-28'$q$, '%only moves forward%', 'a closed day cannot be reopened by editing it');

do $$ begin
  assert public.verify_chain('22222222-2222-2222-2222-222222222222') is null;
  raise notice 'PASS  the seal on every entry checks out';
end $$;
reset kanjo.test_clock;
