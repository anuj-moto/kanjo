-- Businesses never see each other. As each of business A's people, count the rows of every table with row-level
-- security and every view (read from the catalog, so a new table is covered without editing this file); then add a
-- business B with at least one row in every one of those tables, and count again: nothing changed. A platform admin
-- sees only their own person row and the chart of accounts, and every table in public has row-level security on. Then:
-- the owner's activity feed shows only their business, the emailed POS report finds only an outlet of its own business,
-- and limits and the audit log are kept per business. Everything here is rolled back.
\set QUIET on
begin;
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
set kanjo.test_clock = '2026-12-20 10:00+05:30';
select set_config('request.jwt.claim.sub', '', true);

-- ---------------------------------------------------------------- the switches only we set are not for signed-in eyes
select pg_temp.is('a signed-in person can''t read whether a business has POS email, why it was suspended, or which of us set it up',
  has_column_privilege('authenticated', 'public.businesses', 'pos_email_enabled', 'select')::text || ','
  || has_column_privilege('authenticated', 'public.businesses', 'suspended_reason', 'select') || ','
  || has_column_privilege('authenticated', 'public.businesses', 'created_by', 'select'), 'false,false,false');
select pg_temp.is('but can read its name and status', has_column_privilege('authenticated', 'public.businesses', 'name', 'select')::text || ','
  || has_column_privilege('authenticated', 'public.businesses', 'status', 'select'), 'true,true');

-- ---------------------------------------------------------------- counting what each person sees
-- Every table with row-level security and every view, as each person in a round, counted as a signed-in user would
-- (null: a signed-in user can't read it at all). And every such table's rows in total, seen by the database owner.
create temp table viewers (round text, who text, person uuid);
create temp table seen (round text, who text, rel text, n bigint, primary key (round, who, rel));
create temp table total (round text, rel text, n bigint, primary key (round, rel));
create function pg_temp.look(p_round text) returns void language plpgsql as $$
declare v record; r record; n bigint;
begin
  for v in select who, person from viewers where round = p_round loop
    for r in select c.oid, c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
             where s.nspname = 'public' and ((c.relkind = 'r' and c.relrowsecurity) or c.relkind = 'v') loop
      n := null;
      if has_any_column_privilege('authenticated', r.oid, 'select') then
        perform set_config('request.jwt.claim.sub', v.person::text, true);
        set local role authenticated;
        execute format('select count(*) from public.%I', r.relname) into n;
        reset role;
      end if;
      insert into seen values (p_round, v.who, r.relname, n);
    end loop;
  end loop;
  perform set_config('request.jwt.claim.sub', '', true);
end $$;
create function pg_temp.count_all(p_round text) returns void language plpgsql as $$
declare r record; n bigint;
begin
  for r in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
           where s.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity loop
    execute format('select count(*) from public.%I', r.relname) into n;
    insert into total values (p_round, r.relname, n);
  end loop;
end $$;

insert into viewers (round, who, person)
select rd, who, person::uuid from (values ('owner', 'aaaaaaaa-0000-0000-0000-000000000001'), ('accountant', 'aaaaaaaa-0000-0000-0000-000000000002'),
  ('gm', 'aaaaaaaa-0000-0000-0000-000000000003'), ('receiver', 'aaaaaaaa-0000-0000-0000-000000000004'),
  ('former receiver', 'aaaaaaaa-0000-0000-0000-000000000005')) p(who, person), (values ('before'), ('after')) r(rd);
select pg_temp.look('before');
select pg_temp.count_all('before');

-- ---------------------------------------------------------------- business B, with a row in every table
-- Made the way the platform makes a business, with a GM, an accountant and a receiver of its own; then one row in each
-- table, written directly (as the functions would) so that every table is covered.
select gen_random_uuid() as admin \gset
insert into public.people (id, display_name) values (:'admin', 'Platform admin (tenancy)');
insert into public.platform_admins (person_id) values (:'admin');
select j->>'business_id' as b, j->>'outlet_id' as b_outlet, j->>'owner_id' as b_owner
from (select public.create_business(:'admin', 'Second Business', '{"state": "Karnataka"}', 'Second Outlet', 'Neha Iyer', '+919833300001', '640217') j) x \gset
select public.add_person(:'b_outlet', :'b_owner', 'Arjun Menon', 'gm', '{}', null, '+919833300002') as b_gm \gset
select public.add_person(:'b_outlet', :'b_owner', 'Sneha Pillai', 'accountant', '{}', null, null) as b_acct \gset
select public.add_person(:'b_outlet', :'b_owner', 'Ravi Shetty', 'staff', '{receiving}', null, null) as b_staff \gset

select public.post_entry(:'b_outlet', '2026-12-20', 'cost', 'Gas cylinder', 'tenancy-b:cost',
  '[{"account":"6100","debit":150000},{"account":"1000","credit":150000}]', 'posting-1.0', :'b_owner') as b_entry \gset
select public.post_entry(:'b_outlet', '2026-12-20', 'purchase', 'Vegetables, paid in cash', 'tenancy-b:purchase',
  '[{"account":"5000","debit":80000},{"account":"1000","credit":80000}]', 'posting-1.0', :'b_staff') as b_entry2 \gset

select set_config('kanjo.writer', 'fn', true);
insert into public.suppliers (outlet_id, name, payment_terms_days) values (:'b_outlet', 'Fresh Farm Vegetables', 7) returning id as b_supplier \gset
insert into public.supplier_aliases (outlet_id, supplier_id, alias, created_by) values (:'b_outlet', :'b_supplier', 'FRESH FARM VEG PVT LTD', :'b_owner');
insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, invoice_no, bill_date, mode, amount_kobo, created_by, submitted_at)
values (:'b_outlet', 'bill', 'tenancy-b:bill', 'posted', '2026-12-20', :'b_supplier', 'FF-101', '2026-12-20', 'credit', 250000, :'b_staff', now())
returning id as b_bill \gset
insert into public.documents (outlet_id, doc_type, doc_key, status, business_date, supplier_id, method, amount_kobo, created_by)
values (:'b_outlet', 'payment', 'tenancy-b:payment', 'posted', '2026-12-20', :'b_supplier', 'bank', 250000, :'b_owner') returning id as b_payment \gset
insert into public.document_lines (document_id, revision, line_no, item, item_key, qty_milli, unit_price_kobo, amount_kobo, source)
values (:b_bill, 1, 1, 'Onions', 'onions', 10000, 25000, 250000, 'typed');
insert into public.check_runs (document_id, run_no, revision, code, name, ok, verdict, rule_version, policy_version, run_by)
values (:b_bill, 1, 1, 'C', 'Prices', true, 'post', 'checks-1.0', 'policy-1.0', :'b_owner');
insert into public.evidence (outlet_id, document_id, kind, storage_path, sha256, mime, bytes, uploaded_by)
values (:'b_outlet', :b_bill, 'bill_photo', 'tenancy/bill.jpg', repeat('a', 64), 'image/jpeg', 1000, :'b_staff') returning id as b_evidence \gset
insert into public.extractions (evidence_id, task, read_no, model, prompt_version, schema_version, outcome)
values (:b_evidence, 'bill', 1, 'test-model', 'prompt-1', 'schema-1', 'ok');
insert into public.bill_due_dates (document_id, due_date, set_by) values (:b_bill, '2026-12-27', :'b_owner');
insert into public.exceptions (outlet_id, document_id, kind, reasons, assigned_role, opened_by)
values (:'b_outlet', :b_bill, 'price', '{The price went up}', 'gm', :'b_staff');
insert into public.payment_allocations (payment_id, bill_id, amount_kobo) values (:b_payment, :b_bill, 250000);
insert into public.bank_statement_lines (outlet_id, line_date, description, amount_kobo, source, entered_by)
values (:'b_outlet', '2026-12-20', 'NEFT FRESH FARM', -250000, 'typed', :'b_acct') returning id as b_line \gset
insert into public.payment_clearances (payment_id, statement_line_id, cleared_by) values (:b_payment, :b_line, :'b_acct');
insert into public.statement_line_notes (statement_line_id, note, noted_by) values (:b_line, 'Paid the vegetable bill', :'b_acct');
insert into public.bank_balances (outlet_id, as_of, balance_kobo, book_kobo, entered_by) values (:'b_outlet', '2026-12-20', 1000000, 1000000, :'b_acct');
insert into public.reconciliation_items (outlet_id, kind, source_id, period_end, title, difference_kobo)
values (:'b_outlet', 'bank_balance', 1, '2026-12-20', 'Bank balance', 100);
insert into public.supplier_statements (outlet_id, supplier_id, period_end, balance_kobo, ledger_kobo, entered_by)
values (:'b_outlet', :'b_supplier', '2026-12-20', 250000, 250000, :'b_acct');
insert into public.orders (outlet_id, supplier_id, for_date, status, created_by, decided_by, decided_at)
values (:'b_outlet', :'b_supplier', '2026-12-21', 'approved', :'b_staff', :'b_owner', now()) returning id as b_order \gset
insert into public.order_lines (order_id, revision, line_no, item, item_key, qty_milli) values (:b_order, 1, 1, 'Onions', 'onions', 10000);
insert into public.order_deliveries (order_id, delivery_date, status, marked_by) values (:b_order, '2026-12-21', 'received', :'b_staff');
insert into public.order_requests (outlet_id, created_by, text, reader) values (:'b_outlet', :'b_staff', '10 kg onions for tomorrow', 'off');
insert into public.requests (outlet_id, kind, title, created_by) values (:'b_outlet', 'maintenance', 'Fix the cold room door', :'b_staff');
insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, proposed_by)
values (:'b_outlet', '2026-12-20', 'Diesel 1,500', 'Diesel', 150000, '6100', 'person', 'cash', :'b_gm');
-- A spend a staff member paid from their own pocket, posted, then paid back from the till (the entry is borrowed: only the
-- row matters here).
insert into public.costs (outlet_id, business_date, line, what, amount_kobo, head, head_source, paid_by, proposed_by, source, owed_to, status,
                          decided_by, decided_at)
values (:'b_outlet', '2026-12-20', 'Cleaning cloths', 'Cleaning cloths', 150000, '6800', 'person', 'staff', :'b_staff', 'staff', :'b_staff', 'posted',
        :'b_gm', now()) returning id as b_spend \gset
insert into public.staff_repayments (outlet_id, cost_id, person_id, amount_kobo, paid_from, paid_by, entry_id)
values (:'b_outlet', :b_spend, :'b_staff', 150000, 'cash', :'b_gm', :b_entry2);
insert into public.business_days (outlet_id, business_date) values (:'b_outlet', '2026-12-19') on conflict do nothing;
-- Closed, so the switch to the tables below goes through (an unclosed day with a report would stop it).
insert into public.day_closes (outlet_id, business_date, closed_at) values (:'b_outlet', '2026-12-19', now());
insert into public.pos_reports (outlet_id, business_date, source, gross_kobo, created_by) values (:'b_outlet', '2026-12-19', 'typed', 1000000, :'b_gm')
returning id as b_report \gset
insert into public.day_voids (report_id, line_no, item, amount_kobo) values (:b_report, 1, 'Paneer tikka', 30000) returning id as b_void \gset
insert into public.void_reasons (void_id, reason, given_by) values (:b_void, 'The guest changed the order', :'b_gm');
insert into public.inbound_emails (sender, subject, sha256, raw) values ('reports@pos.test', 'Report', 'tenancy-b-row', '{}') returning id as b_mail \gset
-- Money in: a card settlement for the closed day, a Swiggy payout with one order, and the platform's terms (entries are
-- borrowed: only the rows matter here).
insert into public.settlements (outlet_id, channel, paid_on, reference, gross_kobo, fee_kobo, fee_gst_kobo, net_kobo, source, created_by)
values (:'b_outlet', 'card', '2026-12-20', 'TENANCY-B-SETTLE', 100000, 2000, 360, 97640, 'typed', :'b_acct') returning id as b_settlement \gset
insert into public.settlement_days (settlement_id, business_date, amount_kobo) values (:b_settlement, '2026-12-19', 100000);
insert into public.platform_terms (outlet_id, platform, commission_bp, effective_from, set_by) values (:'b_outlet', 'swiggy', 2200, '2026-12-01', :'b_owner');
insert into public.platform_payouts (outlet_id, platform, paid_on, utr, orders_kobo, commission_kobo, net_kobo, source, created_by)
values (:'b_outlet', 'swiggy', '2026-12-20', 'TENANCY-B-UTR', 50000, 11000, 39000, 'typed', :'b_acct') returning id as b_payout \gset
insert into public.platform_payout_orders (payout_id, outlet_id, platform, order_ref, order_date, order_kobo)
values (:b_payout, :'b_outlet', 'swiggy', 'TB-1', '2026-12-19', 50000);
insert into public.pos_emails (inbound_email_id, outlet_id, business_date, received_at) values (:b_mail, :'b_outlet', '2026-12-19', now());
-- Reports (Phase 4): a bill's GST, a stock count, the owner's morning summary, and a Tally ledger name.
insert into public.bill_gst (outlet_id, document_id, taxable_kobo, cgst_kobo, sgst_kobo, claimed, entered_by) values (:'b_outlet', :b_bill, 200000, 5000, 5000, false, :'b_acct');
insert into public.stock_counts (outlet_id, month, counted, value_kobo, book_kobo, counted_by) values (:'b_outlet', '2026-11-01', true, 500000, 0, :'b_gm');
insert into public.daily_summaries (outlet_id, business_date, title, body, figures) values (:'b_outlet', '2026-12-19', 'B, Saturday', 'Nothing much', '{}');
insert into public.tally_ledgers (outlet_id, account_code, ledger_name, set_by) values (:'b_outlet', '5000', 'Purchase A/c', :'b_acct');
insert into public.day_lock_rules (outlet_id, from_date, auto, lock_time, set_by, set_at) values (:'b_outlet', '2026-11-01', true, '09:30', :'b_gm', public.kanjo_now());
insert into public.month_closes (outlet_id, month) values (:'b_outlet', '2026-11-01');
insert into public.parallel_sheets (outlet_id, month, csv, sha256, lines, entered_by)
values (:'b_outlet', '2026-11-01', 'date,amount', repeat('b', 64), 1, :'b_acct') returning id as b_sheet \gset
insert into public.parallel_days (outlet_id, day, sheet_id, sheet_credit_kobo, sheet_cash_kobo) values (:'b_outlet', '2026-11-02', :b_sheet, 0, 0);
insert into public.parallel_signoffs (outlet_id, clean_days, through_day, signed_by) values (:'b_outlet', 30, '2026-11-30', :'b_owner');
insert into public.report_snapshots (outlet_id, month, kind, content, sha256, created_by)
values (:'b_outlet', '2026-11-01', 'purchases_sheet', 'sheet', repeat('c', 64), :'b_acct');
insert into public.adjustment_requests (outlet_id, proposed_by, reason) values (:'b_outlet', :'b_acct', 'A bill was typed twice')
returning id as b_adjustment \gset
insert into public.legacy_tax_splits (outlet_id, business_date, sales_entry_id, moved_kobo, cgst_kobo, sgst_kobo, vat_kobo, service_kobo, source, adjustment_id, created_by)
values (:'b_outlet', '2026-12-19', :b_entry, 5000, 2500, 2500, 0, 0, 'typed', :b_adjustment, :'b_acct');
insert into public.entry_confirmations (entry_id, confirmed_by) values (:b_entry, :'b_acct');
insert into public.notifications (outlet_id, person_id, kind, title) values (:'b_outlet', :'b_owner', 'account', 'Welcome');
insert into public.connection_tests (source, note) values ('app', 'tenancy');
-- The floor: B's outlet takes its sales from its tables (its floor settings and two stations come with that), then one
-- row in each floor table.
select public.platform_set_outlet_setting(:'admin', :'b_outlet', 'sales_source', 'tables');
insert into public.menu_categories (outlet_id, name) values (:'b_outlet', 'Starters') returning id as b_category \gset
insert into public.dishes (outlet_id, category_id, name, price_kobo, prep_minutes, station_id)
values (:'b_outlet', :'b_category', 'Paneer Tikka', 32000, 15, (select id from public.stations where outlet_id = :'b_outlet' and kind = 'kitchen'))
returning id as b_dish, station_id as b_station \gset
insert into public.dining_tables (outlet_id, label) values (:'b_outlet', '1') returning id as b_table \gset
insert into public.visits (outlet_id, table_id, business_date, covers, opened_by) values (:'b_outlet', :'b_table', '2026-12-20', 2, :'b_gm')
returning id as b_visit \gset
insert into public.invoice_series (outlet_id, fy) values (:'b_outlet', '2026-27');
insert into public.visit_devices (device_id, table_id, visit_id) values (gen_random_uuid(), :'b_table', :'b_visit');
insert into public.table_orders (outlet_id, table_id, visit_id, source, placed_by, status) values (:'b_outlet', :'b_table', :'b_visit', 'staff', :'b_gm', 'accepted')
returning id as b_table_order \gset
insert into public.station_tickets (outlet_id, order_id, station_id) values (:'b_outlet', :b_table_order, :'b_station') returning id as b_ticket \gset
insert into public.table_order_lines (order_id, outlet_id, visit_id, dish_id, name, price_kobo, prep_minutes, station_id, status, ticket_id)
values (:b_table_order, :'b_outlet', :'b_visit', :'b_dish', 'Paneer Tikka', 32000, 15, :'b_station', 'new', :b_ticket) returning id as b_dish_line \gset
insert into public.line_voids (line_id, visit_id, requested_by, reason) values (:b_dish_line, :'b_visit', :'b_gm', 'Sent to the wrong table');
insert into public.bill_discounts (visit_id, amount_kobo, reason, requested_by) values (:'b_visit', 5000, 'A regular guest', :'b_gm');
insert into public.bill_payments (visit_id, outlet_id, method, amount_kobo, taken_by, taken_at, payment_key)
values (:'b_visit', :'b_outlet', 'card', 33600, :'b_gm', now(), gen_random_uuid());
select set_config('kanjo.writer', '', true);

select pg_temp.look('after');
select pg_temp.count_all('after');
insert into viewers values ('b', 'owner', :'b_owner'), ('b', 'receiver', :'b_staff'), ('platform', 'admin', :'admin');
select pg_temp.look('b');
select pg_temp.look('platform');

select pg_temp.is('every table in public has row-level security on (no exceptions)',
  (select coalesce(string_agg(c.relname, ', ' order by c.relname), 'none') from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity), 'none');
select pg_temp.is('the catalog scan takes in the tables and views that matter most, by name',
  (select coalesce(string_agg(t, ', ' order by t), 'none')
     from unnest(array['audit_log', 'businesses', 'documents', 'journal_entries', 'journal_lines', 'memberships', 'orders', 'outlets',
                       'people', 'policies', 'pos_reports', 'suppliers', 'supplier_balances', 'trial_balance']) t
    where not exists (select 1 from seen where round = 'before' and who = 'owner' and rel = t)), 'none');
select pg_temp.is('business B has at least one row in every table with row-level security (the shared chart of accounts aside)',
  (select coalesce(string_agg(b.rel, ', ' order by b.rel), 'none') from total b join total a on a.rel = b.rel and a.round = 'after'
    where b.round = 'before' and b.rel <> 'accounts' and a.n <= b.n), 'none');
select pg_temp.is('business A''s people see something to compare: the owner sees their one business and its outlets',
  (select string_agg(rel || '=' || n, ',' order by rel) from seen where round = 'before' and who = 'owner' and rel in ('businesses', 'outlets')),
  'businesses=1,outlets=2');
select pg_temp.is('as each of business A''s people, every table and view shows the same rows after business B arrived',
  (select coalesce(string_agg(b.who || ' ' || b.rel || ' ' || coalesce(b.n::text, '-') || '->' || coalesce(a.n::text, '-'), ', ' order by b.who, b.rel), 'none')
     from seen b join seen a on a.who = b.who and a.rel = b.rel and a.round = 'after'
    where b.round = 'before' and a.n is distinct from b.n), 'none');
select pg_temp.is('while business B''s owner sees B: its business, its outlet, both entries and both documents',
  (select string_agg(rel || '=' || n, ',' order by rel) from seen where round = 'b' and who = 'owner' and rel in ('businesses', 'outlets', 'journal_entries', 'documents')),
  'businesses=1,documents=2,journal_entries=2,outlets=1');
select pg_temp.is('and B''s receiver sees the approved order they will receive', (select n::text from seen where round = 'b' and who = 'receiver' and rel = 'orders'), '1');
select pg_temp.is('a platform admin sees only their own person row and the chart of accounts',
  (select string_agg(rel || '=' || case when rel = 'accounts' and n = (select count(*) from public.accounts) then 'all' else n::text end, ',' order by rel)
     from seen where round = 'platform' and n > 0), 'accounts=all,people=1');
select pg_temp.is('the chart of accounts carries the India names of 1300 and 2100',
  (select string_agg(code || ' ' || name, ', ' order by code) from public.accounts where code in ('1300', '2100')),
  '1300 GST input credit, 2100 Other taxes payable');

-- ---------------------------------------------------------------- the owner's activity feed stays in its business
-- Business B's GM signs in (a row with no outlet, placed by the person's business) and B's owner switches someone off
-- at B's outlet; business A's GM signs in too, the control that A's own rows do show.
insert into public.audit_log (actor, action, detail) values
  (:'b_gm', 'sign_in', '{"how": "tenancy feed B"}'),
  (:'b_owner', 'switch_off', jsonb_build_object('outlet', :'b_outlet', 'person', :'b_staff', 'reason', 'tenancy feed B')),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'sign_in', '{"how": "tenancy feed A"}');
create temp table a_feed as
select * from public.activity_feed('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000001', null, '2000-01-01', 100000);
select pg_temp.is('business A''s owner''s activity feed shows nothing done by business B''s people',
  (select count(*)::text from a_feed where person_id in (:'b_owner', :'b_gm', :'b_acct', :'b_staff', :'admin') or detail like '%tenancy feed B%'), '0');
select pg_temp.is('while A''s own sign-in is there', (select count(*)::text from a_feed
  where person_id = 'aaaaaaaa-0000-0000-0000-000000000003' and title = 'Signed in' and detail = 'tenancy feed A'), '1');

-- ---------------------------------------------------------------- the emailed POS report finds only its own business
-- Business A alone takes its POS report by email (we switch it on for one business at a time).
update public.businesses set pos_email_enabled = (id = 'cccccccc-0000-0000-0000-000000000001');
create temp table mails (k text primary key, id bigint);
create function pg_temp.mail(p_key text, p_text text) returns jsonb language plpgsql as $$
declare i bigint; r jsonb;
begin
  insert into public.inbound_emails (sender, subject, sha256, raw) values ('reports@pos.test', 'Report ' || p_key, 'pos-' || p_key, '{}') returning id into i;
  r := public.record_pos_email(i, '2026-12-19 23:00+05:30', 'Report ' || p_key, p_text, null, null);
  insert into mails values (p_key, (r->>'id')::bigint);
  return r;
end $$;
update public.outlets set pos_tag = 'BANDRA POS' where id = '11111111-1111-1111-1111-111111111111';

select pg_temp.is('a report that names no outlet is kept without one', coalesce(pg_temp.mail('a', 'Gross 1')->>'outlet', 'none'), 'none');
select pg_temp.is('when one business alone takes reports by email, its owner is told, once',
  (select count(*)::text from public.notifications where title like '%for no outlet%' and body like 'Report a.%'), '1');
select pg_temp.is('a report that names an outlet lands on it', pg_temp.mail('a2', 'bandra pos gross 1')->>'outlet', '11111111-1111-1111-1111-111111111111');
-- A second business takes reports by email too, though it is suspended.
insert into public.businesses (id, name, pos_email_enabled, status, suspended_at)
values ('dddddddd-0000-0000-0000-00000000000b', 'Suspended business', true, 'suspended', now());
insert into public.outlets (id, name, business_id, pos_tag) values ('dddddddd-0000-0000-0000-0000000000b1', 'Suspended outlet', 'dddddddd-0000-0000-0000-00000000000b', 'SUSP POS');
select pg_temp.is('with two businesses taking reports, an unnamed report is kept without an outlet', coalesce(pg_temp.mail('b', 'Gross 2')->>'outlet', 'none'), 'none');
select pg_temp.is('and nobody is told: it might be either''s', (select count(*)::text from public.notifications where body like 'Report b.%'), '0');
select pg_temp.is('the audit log keeps it instead, counting both businesses',
  (select detail->>'businesses' from public.audit_log where action = 'pos_email_unmatched' and (detail->>'pos_email')::bigint = (select id from mails where k = 'b')), '2');
select pg_temp.is('a suspended business''s outlet is never matched', coalesce(pg_temp.mail('b2', 'susp pos gross 3')->>'outlet', 'none'), 'none');
-- Only the suspended business takes reports now.
update public.businesses set pos_email_enabled = false where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.is('when only a suspended business takes reports, an unnamed one is kept without an outlet', coalesce(pg_temp.mail('c', 'Gross 4')->>'outlet', 'none'), 'none');
select pg_temp.is('nobody is told', (select count(*)::text from public.notifications where body like 'Report c.%'), '0');
select pg_temp.is('and the audit log keeps it', (select count(*)::text from public.audit_log where action = 'pos_email_unmatched' and (detail->>'pos_email')::bigint = (select id from mails where k = 'c')), '1');
select pg_temp.is('a business with POS email off isn''t matched either', coalesce(pg_temp.mail('c2', 'bandra pos gross 5')->>'outlet', 'none'), 'none');

-- ---------------------------------------------------------------- limits and the audit log, per business
-- A third business with its own owner and two accountants.
insert into public.businesses (id, name) values ('eeeeeeee-0000-0000-0000-00000000000b', 'Third Business');
insert into public.outlets (id, name, business_id) values ('eeeeeeee-0000-0000-0000-0000000000b1', 'Third Outlet', 'eeeeeeee-0000-0000-0000-00000000000b');
insert into public.people (id, display_name) values
  ('eeeeeeee-0000-0000-0000-0000000000f1', 'Meera Joshi (owner)'), ('eeeeeeee-0000-0000-0000-0000000000f2', 'Ravi Desai (accountant)'),
  ('eeeeeeee-0000-0000-0000-0000000000f3', 'Kiran Rao (accountant)');
insert into public.memberships (person_id, outlet_id, role, duties, active_from) values
  ('eeeeeeee-0000-0000-0000-0000000000f1', 'eeeeeeee-0000-0000-0000-0000000000b1', 'owner', '{}', '2026-01-01'),
  ('eeeeeeee-0000-0000-0000-0000000000f2', 'eeeeeeee-0000-0000-0000-0000000000b1', 'accountant', '{}', '2026-01-01'),
  ('eeeeeeee-0000-0000-0000-0000000000f3', 'eeeeeeee-0000-0000-0000-0000000000b1', 'accountant', '{}', '2026-01-01');
create temp table a_limits as
select (public.policy_in_force('cccccccc-0000-0000-0000-000000000001', '2026-12-20')).version as version,
       public.policy_value('22222222-2222-2222-2222-222222222222', 'cashTolerance') as cash;

select pg_temp.refused($q$insert into public.memberships (person_id, outlet_id, role, duties, active_from)
  values ('eeeeeeee-0000-0000-0000-0000000000f3', '22222222-2222-2222-2222-222222222222', 'accountant', '{}', '2026-01-01')$q$,
  'a person works for one business only', 'someone in one business can''t also be given a place in another');
select pg_temp.is('a new business starts on India''s limits',
  (select version || ' ' || (body->>'cashTolerance') || ' ' || (body->>'cutoffHour') || ' ' || (body->>'lockHour')
     from public.policies where business_id = 'eeeeeeee-0000-0000-0000-00000000000b'), 'policy-1.0 50000 6 11');
select pg_temp.is('a person''s business is the one business of their places',
  public.person_business('eeeeeeee-0000-0000-0000-0000000000f3')::text, 'eeeeeeee-0000-0000-0000-00000000000b');
select pg_temp.is('someone with no place, like a platform admin, has none', coalesce(public.person_business(:'admin')::text, 'none'), 'none');
select pg_temp.refused($q$select public.propose_policy((select person_id from public.platform_admins limit 1), 'policy-9.9', '{}', '2026-12-20')$q$,
  '%only the owner or the accountant%', 'so they can''t propose limits to any business');
-- Both businesses propose a policy-8.1: version names are per business. The third business's lacks most keys.
select public.propose_policy('eeeeeeee-0000-0000-0000-0000000000f2', 'policy-8.1', '{"cashTolerance": 70000}', '2026-12-20', 'Test');
select public.propose_policy('aaaaaaaa-0000-0000-0000-000000000001', 'policy-8.1',
  (public.policy_in_force('cccccccc-0000-0000-0000-000000000001', '2026-12-20')).body || '{"cashTolerance": 90000}', '2026-12-20', 'Test');
select pg_temp.is('the same version name lives in both businesses', (select count(*)::text from public.policies where version = 'policy-8.1'), '2');
select pg_temp.refused($q$select public.sign_policy('policy-8.1', 'eeeeeeee-0000-0000-0000-0000000000f2')$q$, '%already signed%', 'the proposer doesn''t sign twice');
select public.sign_policy('policy-8.1', 'eeeeeeee-0000-0000-0000-0000000000f1');
select pg_temp.is('signed by its owner and its accountant, the third business''s limits are in force there',
  (public.policy_in_force('eeeeeeee-0000-0000-0000-00000000000b', '2026-12-20')).version || ' ' || public.policy_value('eeeeeeee-0000-0000-0000-0000000000b1', 'cashTolerance'),
  'policy-8.1 70000');
select pg_temp.is('business A is untouched: its policy-8.1 is signed by its owner only',
  (public.policy_in_force('cccccccc-0000-0000-0000-000000000001', '2026-12-20')).version, (select version from a_limits));
select pg_temp.is('and its outlets still read business A''s limits',
  public.policy_value('22222222-2222-2222-2222-222222222222', 'cashTolerance')::text, (select cash::text from a_limits));
select pg_temp.is('a limit the version in force doesn''t name reads as India''s starting value',
  public.policy_value('eeeeeeee-0000-0000-0000-0000000000b1', 'lockHour')::text, '11');
select pg_temp.is('and a limit nobody knows reads as empty', public.policy_value('eeeeeeee-0000-0000-0000-0000000000b1', 'noSuchKey')::text, null);
-- The audit log says whose business each row is about.
insert into public.audit_log (actor, action, detail) values ('eeeeeeee-0000-0000-0000-0000000000f1', 'test_outlet', jsonb_build_object('outlet', 'eeeeeeee-0000-0000-0000-0000000000b1'));
insert into public.audit_log (actor, action, detail) values (null, 'test_business', jsonb_build_object('business', 'eeeeeeee-0000-0000-0000-00000000000b'));
insert into public.audit_log (actor, action, detail) values ('eeeeeeee-0000-0000-0000-0000000000f1', 'test_actor', '{}');
insert into public.audit_log (actor, action, detail) values (:'admin', 'test_nobody', jsonb_build_object('outlet', 'not-a-uuid'));
select pg_temp.is('audit rows are scoped by their outlet, their business, or the business of whoever acted',
  (select string_agg(action || ':' || coalesce(business_id::text, '-') || ':' || coalesce(outlet_id::text, '-'), ' ' order by action) from public.audit_log where action like 'test\_%'),
  'test_actor:eeeeeeee-0000-0000-0000-00000000000b:- test_business:eeeeeeee-0000-0000-0000-00000000000b:- '
  || 'test_nobody:-:- test_outlet:eeeeeeee-0000-0000-0000-00000000000b:eeeeeeee-0000-0000-0000-0000000000b1');

-- ---------------------------------------------------------------- the day's purchases answer only an outlet's owner and accountant
-- system_purchases is security definer: the person asking is read from the sign-in, and only the owner or accountant of
-- that outlet gets the figures; anyone else gets zeros.
select public.post_entry('11111111-1111-1111-1111-111111111111', '2026-12-20', 'purchase', 'Vegetables, part on credit', 'tenancy-a:purchase',
  '[{"account":"5000","debit":100000},{"account":"2000","credit":60000,"supplier":"bbbbbbbb-0000-0000-0000-000000000001"},{"account":"1000","credit":40000}]', 'posting-1.0',
  'aaaaaaaa-0000-0000-0000-000000000001');
create function pg_temp.purchases_as(p_person uuid) returns text language plpgsql as $$
declare t text;
begin
  perform set_config('request.jwt.claim.sub', p_person::text, true);
  set local role authenticated;
  select credit_kobo || '/' || cash_kobo into t from public.system_purchases('11111111-1111-1111-1111-111111111111', '2026-12-20');
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  return t;
end $$;
select pg_temp.is('business A''s owner gets the day''s purchases: 60,000 on credit, 40,000 in cash',
  pg_temp.purchases_as('aaaaaaaa-0000-0000-0000-000000000001'), '60000/40000');
select pg_temp.is('and so does its accountant', pg_temp.purchases_as('aaaaaaaa-0000-0000-0000-000000000002'), '60000/40000');
select pg_temp.is('its GM gets zeros', pg_temp.purchases_as('aaaaaaaa-0000-0000-0000-000000000003'), '0/0');
select pg_temp.is('so does a person from business B', pg_temp.purchases_as(:'b_owner'), '0/0');

reset kanjo.test_clock;
rollback;
