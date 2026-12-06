\set QUIET on
-- Safe to run on a database the app's seed.sql already loaded: rows that exist are skipped.
-- One business holds both outlets, with Slack and the emailed POS report switched on (20_pos_email_slack uses both).
-- The owner, the walkthrough outlet and its four suppliers carry the same names as in seed.sql.
insert into public.businesses (id, name, slack_enabled, pos_email_enabled) values
  ('cccccccc-0000-0000-0000-000000000001', 'Test business', true, true) on conflict do nothing;
insert into public.outlets (id, name, business_id) values
  ('11111111-1111-1111-1111-111111111111', 'Bandra', 'cccccccc-0000-0000-0000-000000000001'),
  ('22222222-2222-2222-2222-222222222222', 'Test outlet (rules tests)', 'cccccccc-0000-0000-0000-000000000001') on conflict do nothing;
insert into public.people (id, display_name, slack_user_id) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Vikram Mehta (owner)', 'U_VIKRAM'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Accountant', 'U_ACCT'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'GM', 'U_GM'),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'Receiver', 'U_RECV'),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'Former receiver', 'U_FORMER') on conflict do nothing;
-- Places start and the former receiver's ends on fixed days before every test's clock, so no test depends on the day
-- it runs.
insert into public.memberships (person_id, outlet_id, role, duties, active_from, active_to) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'owner', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'owner', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'accountant', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'gm', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000003', '22222222-2222-2222-2222-222222222222', 'gm', '{}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'staff', '{receiving}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 'staff', '{receiving}', date '2025-10-01', null),
  ('aaaaaaaa-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', 'staff', '{receiving}', date '2025-10-01', date '2026-10-01') on conflict do nothing;
insert into public.suppliers (id, outlet_id, name) values
  ('bbbbbbbb-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Fresh Farm Vegetables'),
  ('bbbbbbbb-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'Konkan Coast Seafood'),
  ('bbbbbbbb-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', 'City Beverages'),
  ('bbbbbbbb-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', 'Vashi Grain Traders'),
  ('bbbbbbbb-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'Test supplier') on conflict do nothing;
\echo '  seed: 1 business, 2 outlets, 5 people, 5 suppliers'
