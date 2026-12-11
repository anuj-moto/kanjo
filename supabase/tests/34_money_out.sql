-- Phase 2 of the finance back office: every rupee going out. Approvers in one place (the GM, or the owner where there is
-- no GM), the major amount (₹5,000: the GM only sends it on, with a note), staff handing in bills with a photo (own
-- pocket: owed to staff, 2210; or from the till), paying staff back from the till or the bank (a short till leaves it
-- owed), and a request marked done posting what it actually cost (at once within the limits, else after a decision).
-- Rolled back.
\set QUIET on
begin;
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = pg_my_temp_schema() loop
    execute format('drop function %s', f);
  end loop;
end $$;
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
set kanjo.test_clock = '2026-12-22 15:00+05:30';
select set_config('request.jwt.claim.sub', '', true);
create temp table ids (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from ids where k = p_key $$;
create temp table nums (k text primary key, n bigint);
create function pg_temp.n(p_key text) returns bigint language sql stable as $$ select n from nums where k = p_key $$;

-- Business A is the seed's (owner …01, accountant …02, GM …03). Andheri Station has the GM; Powai Lake has none (the
-- owner runs it). Each gets a staff member.
insert into ids values ('a', 'cccccccc-0000-0000-0000-000000000001'), ('a_owner', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('a_acct', 'aaaaaaaa-0000-0000-0000-000000000002'), ('a_gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('admin', gen_random_uuid());
insert into public.people (id, display_name) select id, 'Platform admin (phase 2)' from ids where k = 'admin';
insert into public.platform_admins (person_id) select id from ids where k = 'admin';
insert into ids values ('gm_out', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Andheri Station'));
insert into ids values ('no_gm', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('a'), 'Powai Lake'));
select public.set_access(pg_temp.id('a_gm'), pg_temp.id('gm_out'), pg_temp.id('a_owner'), 'gm', '{}');
insert into ids values ('ravi', public.add_person(pg_temp.id('gm_out'), pg_temp.id('a_owner'), 'Ravi Patil', 'staff', '{}', null, null));
insert into ids values ('sunita', public.add_person(pg_temp.id('no_gm'), pg_temp.id('a_owner'), 'Sunita Rao', 'staff', '{}', null, null));

-- Reading back, and the entries the server builds (core cost and staffRepayment).
create function pg_temp.posted(p_key text) returns text language sql as $$
  select string_agg(l.account_code || ':' || l.debit_kobo || ':' || l.credit_kobo, ',' order by l.id)
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = p_key
$$;
create function pg_temp.balance(p_outlet uuid, p_account text) returns bigint language sql as $$
  select coalesce(sum(l.debit_kobo - l.credit_kobo), 0)::bigint
  from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = p_outlet and l.account_code = p_account
$$;
create function pg_temp.entry(p_dr text, p_cr text, p_amount bigint) returns jsonb language sql as $$
  select jsonb_build_object('memo', 'Entry', 'rule_version', 'posting-1.1', 'lines',
    jsonb_build_array(jsonb_build_object('account', p_dr, 'debit', p_amount), jsonb_build_object('account', p_cr, 'credit', p_amount)))
$$;
create function pg_temp.cost_entry(p_cost bigint) returns jsonb language sql as $$
  select pg_temp.entry(head, case paid_by when 'bank' then '1020' when 'cash' then '1000' when 'staff' then '2210' else '2200' end, amount_kobo)
  from public.costs where id = p_cost
$$;
create function pg_temp.photo(p_seed text) returns jsonb language sql as $$
  select jsonb_build_object('path', 'x/' || md5(p_seed) || '.jpg', 'sha256', encode(sha256(convert_to(p_seed, 'utf8')), 'hex'), 'mime', 'image/jpeg', 'bytes', 1200)
$$;
create function pg_temp.cost(p_id bigint) returns text language sql as $$
  select status || '/' || waits_for || '/' || paid_by from public.costs where id = p_id
$$;
create function pg_temp.told(p_person uuid, p_title text) returns bigint language sql as $$
  select count(*) from public.notifications where person_id = p_person and title = p_title and outlet_id in (pg_temp.id('gm_out'), pg_temp.id('no_gm'))
$$;

-- ---------------------------------------------------------------- approvers in one place
select pg_temp.is('2210 Owed to staff is a liability in the chart', (select name || '/' || kind from public.accounts where code = '2210'), 'Owed to staff/liability');
select pg_temp.is('an outlet with a GM: the GM decides; one without: the owner (and the floor asks the same place)',
  public.approvers(pg_temp.id('gm_out'))::text || public.approvers(pg_temp.id('no_gm'))::text || public.floor_approvers(pg_temp.id('no_gm'))::text,
  '{gm}{owner}{owner}');
select public.submit_request(pg_temp.id('no_gm'), pg_temp.id('sunita'), 'operational', 'Mop heads', null, 60000, null);
select pg_temp.is('where there is no GM, a staff request rings the owner''s bell', pg_temp.told(pg_temp.id('a_owner'), 'New request to decide')::text, '1');
select public.submit_request(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'operational', 'Glass cleaner', null, 40000, null);
select pg_temp.is('where there is a GM, it rings the GM''s and not the owner''s',
  pg_temp.told(pg_temp.id('a_gm'), 'New request to decide') || '/' || pg_temp.told(pg_temp.id('a_owner'), 'New request to decide'), '1/1');

-- ---------------------------------------------------------------- the major amount
select pg_temp.is('the major amount starts at ₹5,000 for every business', public.policy_value(pg_temp.id('gm_out'), 'majorAmount')::text, '500000');
insert into nums select 'big_req', (public.submit_request(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'maintenance', 'New compressor', null, 850000, null)->>'request_id')::bigint;
select pg_temp.refused(format('select public.review_request(%s, %L, ''approve'')', pg_temp.n('big_req'), pg_temp.id('a_gm')),
  'at ₹5,000 or more the owner decides%', 'the GM can''t approve a request estimated at the major amount or more');
select pg_temp.refused(format('select public.review_request(%s, %L, ''escalate'')', pg_temp.n('big_req'), pg_temp.id('a_gm')),
  'say in a note why%', 'sending a major one on needs a note');
select public.review_request(pg_temp.n('big_req'), pg_temp.id('a_gm'), 'escalate', 'Cold room is failing, quote attached');
select public.review_request(pg_temp.n('big_req'), pg_temp.id('a_owner'), 'approve');
select pg_temp.is('the GM sends it on with a note and the owner approves it', (select status || '/' || note from public.requests where id = pg_temp.n('big_req')),
  'approved/Cold room is failing, quote attached');

-- ---------------------------------------------------------------- staff hand in bills
insert into nums select 'cloths', (public.submit_staff_spend(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'Cleaning cloths', 64000, '6800', 'staff', '2026-12-22', pg_temp.photo('cloths'))->>'cost_id')::bigint;
select pg_temp.is('a spend from Ravi''s own pocket waits for the GM, owed to him, its photo kept with it',
  pg_temp.cost(pg_temp.n('cloths')) || '/' || (select (owed_to = pg_temp.id('ravi'))::text from public.costs where id = pg_temp.n('cloths'))
  || '/' || (select kind from public.evidence where cost_id = pg_temp.n('cloths')), 'proposed/gm/staff/true/cost_photo');
select pg_temp.is('the GM hears about it', pg_temp.told(pg_temp.id('a_gm'), 'Spend to approve')::text, '1');
select pg_temp.refused(format('select public.submit_staff_spend(%L, %L, ''Cloths again'', 50000, ''6800'', ''staff'', ''2026-12-22'', %L)', pg_temp.id('gm_out'), pg_temp.id('ravi'), pg_temp.photo('cloths')),
  'this photo is already attached to another record', 'the same photo can''t stand behind two spends');
select pg_temp.refused(format('select public.submit_staff_spend(%L, %L, ''Cleaning cloths'', 64000, ''6800'', ''staff'', ''2026-12-22'', %L)', pg_temp.id('gm_out'), pg_temp.id('ravi'), pg_temp.photo('cloths-2')),
  'you already handed in ₹640 for %', 'the same amount for the same day again needs a word of why');
insert into nums select 'cloths2', (public.submit_staff_spend(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'Cleaning cloths', 64000, '6800', 'staff', '2026-12-22', pg_temp.photo('cloths-2'), 'Second shop, kitchen cloths')->>'cost_id')::bigint;
select pg_temp.is('with a note it goes in, marked as looking like the first',
  (select (looks_like = pg_temp.n('cloths'))::text from public.costs where id = pg_temp.n('cloths2')), 'true');
select pg_temp.refused(format('select public.submit_staff_spend(%L, %L, ''Cloths'', 10000, ''6800'', ''staff'', ''2026-12-22'', null)', pg_temp.id('gm_out'), pg_temp.id('ravi')),
  'add a photo of the bill', 'a spend needs a photo of the bill');
select pg_temp.refused(format('select public.submit_staff_spend(%L, %L, ''Cloths'', 10000, ''6800'', ''staff'', ''2026-12-01'', %L)', pg_temp.id('gm_out'), pg_temp.id('ravi'), pg_temp.photo('old')),
  'bills older than 7 days%', 'a bill older than the limits allow is refused');
select pg_temp.refused(format('select public.submit_staff_spend(%L, %L, ''Cloths'', 10000, ''6800'', ''bank'', ''2026-12-22'', %L)', pg_temp.id('gm_out'), pg_temp.id('ravi'), pg_temp.photo('bank')),
  'say whether you paid it yourself or from the cash counter', 'staff hand in their own money or the till''s, never the bank''s');

-- The GM approves the first and rejects the second; a refused spend posts nothing.
select public.decide_cost(pg_temp.n('cloths'), pg_temp.id('a_gm'), true, null, null, pg_temp.cost_entry(pg_temp.n('cloths')));
select pg_temp.is('approved by the GM, it posts to its head against Owed to staff', pg_temp.posted('cost:' || pg_temp.n('cloths')), '6800:64000:0,2210:0:64000');
select pg_temp.is('Ravi is told it''s owed to him', pg_temp.told(pg_temp.id('ravi'), 'Spend approved: owed to you')::text, '1');
select pg_temp.refused(format('select public.decide_cost(%s, %L, false, null)', pg_temp.n('cloths2'), pg_temp.id('a_gm')), 'say why in a note', 'a refusal needs a reason');
select public.decide_cost(pg_temp.n('cloths2'), pg_temp.id('a_gm'), false, 'Same bill as the first');
select pg_temp.is('a refused spend posts nothing', coalesce(pg_temp.posted('cost:' || pg_temp.n('cloths2')), 'nothing'), 'nothing');
select pg_temp.is('what the outlet owes staff', (select string_agg(owed_kobo || '/' || spends, ',') from public.owed_to_staff(pg_temp.id('gm_out'))), '64000/1');

-- ---------------------------------------------------------------- paying staff back
select pg_temp.refused(format('select public.repay_staff(%s, %L, ''cash'', %L)', pg_temp.n('cloths'), pg_temp.id('a_gm'), pg_temp.entry('2210', '1000', 64000)),
  'the cash counter holds only ₹0: it stays owed%', 'an empty till can''t pay it back: it stays owed');
select pg_temp.refused(format('select public.repay_staff(%s, %L, ''bank'', %L)', pg_temp.n('cloths'), pg_temp.id('a_gm'), pg_temp.entry('2210', '1020', 64000)),
  'only the owner pays back from the bank', 'the GM pays back from the till only');
select public.post_entry(pg_temp.id('gm_out'), '2026-12-22', 'opening', 'Float', 'opening:float', pg_temp.entry('1000', '3000', 200000)->'lines', 'posting-1.1', pg_temp.id('a_owner'));
select pg_temp.refused(format('select public.repay_staff(%s, %L, ''cash'', %L)', pg_temp.n('cloths'), pg_temp.id('a_gm'), pg_temp.entry('2210', '1000', 60000)),
  'the entry doesn''t match the repayment', 'the repayment entry must be the whole amount');
select public.repay_staff(pg_temp.n('cloths'), pg_temp.id('a_gm'), 'cash', pg_temp.entry('2210', '1000', 64000));
select pg_temp.is('paid back from the till: owed to staff clears and the till holds that much less',
  pg_temp.posted('repay:' || pg_temp.n('cloths')) || ' / ' || pg_temp.balance(pg_temp.id('gm_out'), '2210') || ' / ' || public.till_now(pg_temp.id('gm_out')),
  '2210:64000:0,1000:0:64000 / 0 / 136000');
select pg_temp.is('Ravi is told, and nothing more is owed', pg_temp.told(pg_temp.id('ravi'), 'Paid back')::text || '/' || (select count(*) from public.owed_to_staff(pg_temp.id('gm_out'))), '1/0');
select pg_temp.refused(format('select public.repay_staff(%s, %L, ''cash'', %L)', pg_temp.n('cloths'), pg_temp.id('a_owner'), pg_temp.entry('2210', '1000', 64000)),
  'this spend is already paid back', 'a spend is paid back once');
select pg_temp.refused(format('update public.staff_repayments set amount_kobo = 1 where cost_id = %s', pg_temp.n('cloths')), '%kept as written%', 'a repayment is kept as written');

-- ---------------------------------------------------------------- a major spend, and one from the till
insert into nums select 'pump', (public.submit_staff_spend(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'Water pump repair', 620000, '6300', 'staff', '2026-12-21', pg_temp.photo('pump'))->>'cost_id')::bigint;
select pg_temp.refused(format('select public.decide_cost(%s, %L, true, null, null, %L)', pg_temp.n('pump'), pg_temp.id('a_gm'), pg_temp.cost_entry(pg_temp.n('pump'))),
  'at ₹5,000 or more the owner decides%', 'the GM can''t approve a spend at the major amount or more');
select pg_temp.refused(format('select public.forward_cost(%s, %L, '' '')', pg_temp.n('pump'), pg_temp.id('a_gm')), 'say in a note why%', 'sending it on needs a note');
select public.forward_cost(pg_temp.n('pump'), pg_temp.id('a_gm'), 'Pump failed on Sunday, plumber''s bill');
select pg_temp.is('sent on, it waits for the owner, who is told', pg_temp.cost(pg_temp.n('pump')) || '/' || pg_temp.told(pg_temp.id('a_owner'), 'Cost sent on to you'), 'proposed/owner/staff/1');
select pg_temp.refused(format('select public.decide_cost(%s, %L, false, ''no'')', pg_temp.n('pump'), pg_temp.id('a_gm')), 'only the owner approves costs', 'once sent on, the GM can''t decide it');
select pg_temp.refused(format('select set_config(''kanjo.writer'', ''fn'', true); update public.costs set waits_for = ''gm'' where id = %s', pg_temp.n('pump')),
  'a cost goes up to the owner, never back', 'a cost never comes back down to the GM');
select public.decide_cost(pg_temp.n('pump'), pg_temp.id('a_owner'), true, null, null, pg_temp.cost_entry(pg_temp.n('pump')));
select pg_temp.is('the owner approves it', pg_temp.posted('cost:' || pg_temp.n('pump')), '6300:620000:0,2210:0:620000');
select public.repay_staff(pg_temp.n('pump'), pg_temp.id('a_owner'), 'bank', pg_temp.entry('2210', '1020', 620000));
select pg_temp.is('the owner pays it back by bank', pg_temp.posted('repay:' || pg_temp.n('pump')), '2210:620000:0,1020:0:620000');

insert into nums select 'auto', (public.submit_staff_spend(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'Auto to the market', 18000, '6600', 'cash', '2026-12-22', pg_temp.photo('auto'))->>'cost_id')::bigint;
select public.decide_cost(pg_temp.n('auto'), pg_temp.id('a_gm'), true, null, null, pg_temp.cost_entry(pg_temp.n('auto')));
select pg_temp.is('a spend from the till posts against the till: nothing is owed to staff',
  pg_temp.posted('cost:' || pg_temp.n('auto')) || ' / ' || pg_temp.balance(pg_temp.id('gm_out'), '2210'), '6600:18000:0,1000:0:18000 / 0');
select pg_temp.refused(format('select public.repay_staff(%s, %L, ''cash'', %L)', pg_temp.n('auto'), pg_temp.id('a_gm'), pg_temp.entry('2210', '1000', 18000)),
  'that isn''t a spend owed to staff', 'a till spend is never paid back');

insert into nums select 'gm_spend', (public.submit_staff_spend(pg_temp.id('gm_out'), pg_temp.id('a_gm'), 'Printer paper', 45000, '6800', 'staff', '2026-12-22', pg_temp.photo('paper'))->>'cost_id')::bigint;
select pg_temp.is('the GM''s own spend waits for the owner', pg_temp.cost(pg_temp.n('gm_spend')), 'proposed/owner/staff');
select pg_temp.refused(format('select public.decide_cost(%s, %L, true, null, null, %L)', pg_temp.n('gm_spend'), pg_temp.id('a_gm'), pg_temp.cost_entry(pg_temp.n('gm_spend'))),
  'only the owner approves costs', 'the GM never decides their own');
insert into nums select 'own', (public.submit_staff_spend(pg_temp.id('gm_out'), pg_temp.id('a_owner'), 'Flowers', 30000, '6500', 'staff', '2026-12-22', pg_temp.photo('flowers'), null,
  pg_temp.entry('6500', '2210', 30000))->>'cost_id')::bigint;
select pg_temp.is('the owner''s own spend posts at once, marked as theirs', pg_temp.cost(pg_temp.n('own')) || '/' || (select self_approved::text from public.costs where id = pg_temp.n('own')), 'posted/owner/staff/true');

-- At the outlet without a GM, the owner decides what would wait for the GM.
insert into nums select 'mops', (public.submit_staff_spend(pg_temp.id('no_gm'), pg_temp.id('sunita'), 'Mop heads', 55000, '6800', 'staff', '2026-12-22', pg_temp.photo('mops'))->>'cost_id')::bigint;
select pg_temp.is('without a GM, Sunita''s spend rings the owner''s bell (as the GM''s own did)', pg_temp.told(pg_temp.id('a_owner'), 'Spend to approve')::text, '2');
select public.decide_cost(pg_temp.n('mops'), pg_temp.id('a_owner'), true, null, null, pg_temp.cost_entry(pg_temp.n('mops')));
select pg_temp.is('and the owner decides it', pg_temp.posted('cost:' || pg_temp.n('mops')), '6800:55000:0,2210:0:55000');

-- ---------------------------------------------------------------- a request marked done posts what it cost
insert into nums select 'gas', (public.submit_request(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'operational', 'Gas cylinder refill', null, 200000, null)->>'request_id')::bigint;
select public.review_request(pg_temp.n('gas'), pg_temp.id('a_gm'), 'approve');
select pg_temp.refused(format('select public.complete_request(%s, %L, 190000, ''cash'', ''6100'', null, null)', pg_temp.n('gas'), pg_temp.id('ravi')),
  'add a photo of the bill', 'cash paid for a request needs a photo of the bill');
select pg_temp.refused(format('select public.complete_request(%s, %L, 190000, ''bank'', ''6100'', null, null)', pg_temp.n('gas'), pg_temp.id('ravi')),
  'only the owner pays by bank%', 'only the owner says it went by bank');
insert into nums select 'gas_cost', (public.complete_request(pg_temp.n('gas'), pg_temp.id('ravi'), 190000, 'staff', '6100', pg_temp.photo('gas'), null,
  pg_temp.entry('6100', '2210', 190000))->>'cost_id')::bigint;
select pg_temp.is('within its estimate, whoever asked marks it done and it posts at once, owed to them',
  (select status from public.requests where id = pg_temp.n('gas')) || ' / ' || pg_temp.cost(pg_temp.n('gas_cost')) || ' / ' || pg_temp.posted('cost:' || pg_temp.n('gas_cost')),
  'done / posted/owner/staff / 6100:190000:0,2210:0:190000');
select pg_temp.refused(format('select public.complete_request(%s, %L, 190000, ''accrued'', ''6100'', null, null)', pg_temp.n('gas'), pg_temp.id('a_gm')),
  'only an approved request can be marked done', 'a request is done once');

insert into nums select 'tiles', (public.submit_request(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'maintenance', 'Kitchen tiles', null, 200000, null)->>'request_id')::bigint;
select public.review_request(pg_temp.n('tiles'), pg_temp.id('a_gm'), 'approve');
insert into nums select 'tiles_cost', (public.complete_request(pg_temp.n('tiles'), pg_temp.id('ravi'), 230000, 'accrued', '6300', null, 'Two more tiles broke')->>'cost_id')::bigint;
select pg_temp.is('15% over its estimate, from staff: it waits for the GM, and nothing posts yet',
  pg_temp.cost(pg_temp.n('tiles_cost')) || ' / ' || coalesce(pg_temp.posted('cost:' || pg_temp.n('tiles_cost')), 'nothing') || ' / ' || pg_temp.told(pg_temp.id('a_gm'), 'Request cost to approve'),
  'proposed/gm/accrued / nothing / 1');
select public.decide_cost(pg_temp.n('tiles_cost'), pg_temp.id('a_gm'), true, null, null, pg_temp.cost_entry(pg_temp.n('tiles_cost')));
select pg_temp.is('the GM approves it into the books, owed to the supplier', pg_temp.posted('cost:' || pg_temp.n('tiles_cost')), '6300:230000:0,2200:0:230000');

insert into nums select 'fridge', (public.submit_request(pg_temp.id('gm_out'), pg_temp.id('ravi'), 'maintenance', 'Fridge gasket', null, 200000, null)->>'request_id')::bigint;
select public.review_request(pg_temp.n('fridge'), pg_temp.id('a_gm'), 'approve');
insert into nums select 'fridge_cost', (public.complete_request(pg_temp.n('fridge'), pg_temp.id('a_gm'), 250000, 'cash', '6300', pg_temp.photo('fridge'), null)->>'cost_id')::bigint;
select pg_temp.is('25% over its estimate: even the GM''s waits for the owner', pg_temp.cost(pg_temp.n('fridge_cost')), 'proposed/owner/cash');
select pg_temp.refused(format('select public.decide_cost(%s, %L, true, null, null, %L)', pg_temp.n('fridge_cost'), pg_temp.id('a_owner'), pg_temp.cost_entry(pg_temp.n('fridge_cost'))),
  'the cash counter should hold only%', 'more than the till holds needs a word on where the cash came from');
select public.decide_cost(pg_temp.n('fridge_cost'), pg_temp.id('a_owner'), true, 'Paid from the lunch takings', null, pg_temp.cost_entry(pg_temp.n('fridge_cost')));
select pg_temp.is('the owner approves it from the till', pg_temp.posted('cost:' || pg_temp.n('fridge_cost')), '6300:250000:0,1000:0:250000');

select public.complete_request(pg_temp.n('big_req'), pg_temp.id('a_owner'), 850000, 'bank', '6300', null, 'Paid the vendor', pg_temp.entry('6300', '1020', 850000));
select pg_temp.is('the owner marks the compressor done: it posts at once, by bank',
  pg_temp.posted('cost:' || (select id from public.costs where request_id = pg_temp.n('big_req'))), '6300:850000:0,1020:0:850000');

-- ---------------------------------------------------------------- who sees what
select pg_temp.is('the GM sees spends and request costs, not costs the owner typed (row-level security)',
  (select policyname from pg_policies where tablename = 'costs' and policyname = 'costs_gm'), 'costs_gm');
select pg_temp.is('every function here is the server''s only',
  (select string_agg(p.proname, ',' order by p.proname) from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname in ('approvers', 'submit_staff_spend', 'forward_cost', 'repay_staff', 'owed_to_staff', 'complete_request', 'attach_cost_photo')
     and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), null);

-- ---------------------------------------------------------------- the seal and the balance
select pg_temp.is('every outlet balances and its seal checks out',
  (select string_agg(o.k || '=' || (select (sum(l.debit_kobo) = sum(l.credit_kobo))::text from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.outlet_id = o.id)
                     || '/' || coalesce(public.verify_chain(o.id)::text, 'intact'), ',' order by o.k)
   from ids o where o.k in ('gm_out', 'no_gm')),
  'gm_out=true/intact,no_gm=true/intact');

rollback;
