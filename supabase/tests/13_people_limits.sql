-- People, supplier names and limits: switching someone off ends access at that minute, and new limits apply only
-- once the owner and the accountant of the business have both signed them.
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
drop table if exists t;
create temp table t (name text primary key, id uuid);
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'accountant', '{}', date '2025-10-01') on conflict do nothing;

set kanjo.test_clock = '2027-01-10 14:00+05:30';

-- ---------------------------------------------------------------- people
select pg_temp.refused($q$select public.add_person('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000003', 'New cook', 'staff', '{receiving}')$q$,
  '%only the owner%', 'the GM doesn''t add people');
select pg_temp.refused($q$select public.add_person('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'Partner', 'owner', '{}')$q$,
  '%one owner%', 'there is one owner');
insert into t values ('cook', public.add_person('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'Anjali (cook)', 'staff', '{receiving}'));
select pg_temp.is('a new receiver can receive at once', public.can_receive('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'))::text, 'true');
select public.set_duties('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'), 'aaaaaaaa-0000-0000-0000-000000000001', '{ordering}');
select pg_temp.is('every staff member still orders and receives, whatever duties are set',
  public.can_receive('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'))::text || ',' || public.can_order('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook')), 'true,true');
select pg_temp.refused($q$select public.switch_off('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Testing')$q$,
  '%yourself%', 'the owner can''t switch themselves off');
select public.switch_off('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'), 'aaaaaaaa-0000-0000-0000-000000000001', 'Left on 10 January');
set kanjo.test_clock = '2027-01-10 14:01+05:30';
select pg_temp.is('a minute after being switched off, they can do nothing',
  public.can_order('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'))::text, 'false');
select pg_temp.refused($q$select public.submit_order('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'), 'bbbbbbbb-0000-0000-0000-000000000005', '2027-01-11', '[{"item":"x","item_key":"x","qty_milli":1000}]')$q$,
  '%can''t place orders%', 'and an order from them is refused');
select pg_temp.is('the switch-off is in the audit log', (select count(*)::text from public.audit_log where action = 'switch_off' and detail->>'person' = (select id from t where name = 'cook')::text), '1');
select public.switch_on('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'), 'aaaaaaaa-0000-0000-0000-000000000001', 'Back from leave');
select pg_temp.is('switched back on, they can order again', public.can_order('22222222-2222-2222-2222-222222222222', (select id from t where name = 'cook'))::text, 'true');

-- ---------------------------------------------------------------- supplier names and switching a supplier off
select public.add_alias('bbbbbbbb-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000003', 'TEST SUPPLIER PVT LTD');
select pg_temp.refused($q$select public.add_alias('bbbbbbbb-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000003', 'test supplier pvt. ltd')$q$,
  '%already known%', 'the same printed name isn''t added twice');
select pg_temp.refused($q$select public.set_supplier_active('bbbbbbbb-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000003', false)$q$,
  '%only the owner%', 'only the owner stops buying from a supplier');
select public.set_supplier_active('bbbbbbbb-0000-0000-0000-000000000106', 'aaaaaaaa-0000-0000-0000-000000000001', false);
select pg_temp.refused($q$select public.submit_order('22222222-2222-2222-2222-222222222222', 'aaaaaaaa-0000-0000-0000-000000000006', 'bbbbbbbb-0000-0000-0000-000000000106', '2027-01-11', '[{"item":"x","item_key":"x","qty_milli":1000}]')$q$,
  '%supplier from this outlet%', 'a switched-off supplier can''t be ordered from');

-- ---------------------------------------------------------------- limits
select pg_temp.refused($q$select public.propose_policy('aaaaaaaa-0000-0000-0000-000000000003', 'policy-1.1', '{}', '2027-01-10')$q$, '%only the owner or the accountant%', 'the GM doesn''t change the limits');
select public.propose_policy('aaaaaaaa-0000-0000-0000-000000000002', 'policy-1.1',
  (select body || '{"cashTolerance": 1000000}' from public.policies where business_id = 'cccccccc-0000-0000-0000-000000000001' and version = 'policy-1.0'), '2027-01-10', 'Busier tills');
select pg_temp.is('proposed and signed by one is not yet in force', (public.policy_in_force('cccccccc-0000-0000-0000-000000000001', '2027-01-10')).version, 'policy-1.0');
select pg_temp.refused($q$select public.sign_policy('policy-1.1', 'aaaaaaaa-0000-0000-0000-000000000002')$q$, '%already signed%', 'nobody signs twice');
select public.sign_policy('policy-1.1', 'aaaaaaaa-0000-0000-0000-000000000001');
select pg_temp.is('signed by both, it is in force and the close uses its cash limit',
  (public.policy_in_force('cccccccc-0000-0000-0000-000000000001', '2027-01-10')).version || ',' || public.policy_value('22222222-2222-2222-2222-222222222222', 'cashTolerance'), 'policy-1.1,1000000');
select pg_temp.refused($q$select public.propose_policy('aaaaaaaa-0000-0000-0000-000000000001', 'policy-1.1', '{}', '2027-02-01')$q$, '%already exists%', 'a version name is used once');
reset kanjo.test_clock;
