-- The POS report by email, and the Slack outbox. An outlet's POS name is unique within its business; an emailed report
-- finds its outlet by that name and is dated to the business day (India time) it arrived in; the GM and the owner are
-- told, or the owner alone when it names no outlet and theirs is the only business taking reports by email; only
-- managers read emailed reports. Every alert is queued once for Slack, with the most open channel everyone told may
-- share, and a queued alert is claimed once. Everything here is rolled back.
\set QUIET on
begin;
-- Only the test business takes reports by email here, whatever else the database holds (seed.sql adds a second business).
update public.businesses set pos_email_enabled = false where id <> 'cccccccc-0000-0000-0000-000000000001';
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

-- The outlets' POS names.
select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '{"pos_tag":"  BANDRA   WEST "}');
select pg_temp.is('an outlet''s POS name is kept, tidied', (select pos_tag from public.outlets where id = '11111111-1111-1111-1111-111111111111'), 'BANDRA WEST');
select pg_temp.refused($$select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', '{"pos_tag":"bandra west"}')$$,
  'another outlet already uses that name on its POS report', 'two outlets of a business can''t share a POS name, whatever its case');
select public.set_outlet_details('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', '{"pos_tag":"TEST OUTLET POS"}');

-- An emailed report naming Bandra West, sent at 23:40: tonight's. One sent at 01:30: still last night's.
create temp table mail (id bigint, filed jsonb);
with kept as (insert into public.inbound_emails (sender, subject, sha256, raw) values ('reports@pos.test', 'Manager''s report', 'sha-a', '{}') returning id)
insert into mail (id) select id from kept;
update mail set filed = public.record_pos_email(id, '2026-11-02 23:40+05:30', 'Manager''s report', 'Bandra   West' || chr(10) || 'Gross Sales 5,00,000.00', 'report.pdf', '{"path":"inbox/pos/x.pdf","mime":"application/pdf","bytes":10,"sha256":"x"}');
select pg_temp.is('a report that carries an outlet''s POS name lands at that outlet, dated to the night it was sent',
  (select filed->>'outlet' || ' ' || (filed->>'business_date') from mail), '11111111-1111-1111-1111-111111111111 2026-11-02');
select pg_temp.is('the GM and the owner are told it came',
  (select string_agg(n.person_id::text, ',' order by n.person_id) from public.notifications n where n.kind = 'pos' and n.outlet_id = '11111111-1111-1111-1111-111111111111'),
  'aaaaaaaa-0000-0000-0000-000000000001,aaaaaaaa-0000-0000-0000-000000000003');
insert into public.inbound_emails (sender, subject, sha256, raw) values ('reports@pos.test', 'Late one', 'sha-b', '{}');
select pg_temp.is('one sent after midnight still belongs to the night before',
  (select public.record_pos_email((select id from public.inbound_emails where sha256 = 'sha-b'), '2026-11-03 01:30+05:30', 'Late one', 'BANDRA WEST', null, null)->>'business_date'), '2026-11-02');

-- One that names no outlet is kept, and the owner is told once.
insert into public.inbound_emails (sender, subject, sha256, raw) values ('reports@pos.test', 'Who am I', 'sha-c', '{}');
select pg_temp.is('a report that names no outlet is kept without one',
  (select coalesce(public.record_pos_email((select id from public.inbound_emails where sha256 = 'sha-c'), '2026-11-02 23:00+05:30', 'Who am I', 'Gross Sales 1.00', null, null)->>'outlet', 'none')), 'none');
select pg_temp.is('and the owner is told, once',
  (select count(*)::text from public.notifications where kind = 'pos' and title like '%for no outlet%'), '1');

-- Who reads them: the outlet's managers, not staff.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000003';
select pg_temp.is('the GM reads the emailed reports for their outlet', (select count(*)::text from public.pos_emails where outlet_id = '11111111-1111-1111-1111-111111111111'), '2');
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000004';
select pg_temp.is('the receiver reads none', (select count(*)::text from public.pos_emails), '0');
select pg_temp.refused($$select public.claim_slack_outbox(10)$$, 'permission denied%', 'a signed-in app user can''t take Slack''s queue');
reset role;

-- Used once.
select pg_temp.refused($$select public.use_pos_email((select id from mail), 'aaaaaaaa-0000-0000-0000-000000000004')$$, 'only the GM or the owner enters the sales report', 'only the GM or the owner uses an emailed report');
select public.use_pos_email((select id from public.pos_emails where inbound_email_id = (select id from mail)), 'aaaaaaaa-0000-0000-0000-000000000003');
select pg_temp.is('once used, it no longer waits', (select (used_at is not null)::text from public.pos_emails where inbound_email_id = (select id from mail)), 'true');

-- Slack: one queued message per alert, in the most open channel everyone told may share.
delete from public.slack_outbox;
select public.notify('11111111-1111-1111-1111-111111111111', '{owner}', null, 'test', 'For the owner', null, null, null);
select public.notify('11111111-1111-1111-1111-111111111111', '{gm,owner,accountant}', null, 'test', 'For the managers', null, null, null);
select public.notify('11111111-1111-1111-1111-111111111111', '{receivers,gm}', null, 'test', 'For the team', null, null, null);
select public.notify('11111111-1111-1111-1111-111111111111', '{owner}', null, 'test', 'The owner told about their own act', null, null, 'aaaaaaaa-0000-0000-0000-000000000001');
select pg_temp.is('each alert is queued once, with its channel by who was told, and nothing when nobody is told',
  (select string_agg(title || ':' || audience || ':' || cardinality(recipients), ', ' order by id) from public.slack_outbox),
  'For the owner:owner:1, For the managers:managers:3, For the team:team:2');
select pg_temp.is('a queued alert is claimed once', (select count(*)::text from public.claim_slack_outbox(10)), '3');
select pg_temp.is('and not again while it''s being sent', (select count(*)::text from public.claim_slack_outbox(10)), '0');
select public.finish_slack_outbox(id, true, null) from public.slack_outbox;
select pg_temp.is('once sent it''s done', (select count(*)::text from public.slack_outbox where posted_at is null), '0');
rollback;
