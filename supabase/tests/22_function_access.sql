-- Who may run the database's own functions. Anything that writes or reads money is for the server only; nobody without
-- a sign-in may run any function that bypasses row-level security, except the role checks the policies themselves use.
-- A function recreated with a new signature loses its old grants, so this catches one left open.
\set QUIET on
do $$
declare open_to_anyone text; open_to_users text;
begin
  select string_agg(p.proname, ', ' order by p.proname) into open_to_anyone
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
    and p.prorettype <> 'trigger'::regtype
    and p.proname not in ('has_role', 'has_duty');
  if open_to_anyone is not null then raise exception 'functions anyone can run without signing in: %', open_to_anyone; end if;
  raise notice 'PASS  no function that bypasses the rules runs without a sign-in, beyond the role checks';

  select string_agg(p.proname, ', ' order by p.proname) into open_to_users
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
    and p.prorettype <> 'trigger'::regtype
    and p.proname not in ('has_role', 'has_duty', 'ledger_by_day', 'system_purchases');
  if open_to_users is not null then raise exception 'functions a signed-in person can run directly: %', open_to_users; end if;
  raise notice 'PASS  a signed-in person runs only the read helpers directly; everything else goes through the server';
end $$;

-- Every function the app calls through rpc (apps/web/server, app, lib and scripts, bootstrap.mjs included) still exists
-- with the arguments the app sends. A migration that changes a signature by mistake fails here, not in production.
-- When the app calls a new function, add it here.
do $$
declare f text; missing text[] := '{}';
begin
  foreach f in array array[
    'public.account_balance(uuid, text, date, uuid)',
    'public.activity_feed(uuid, uuid, uuid, timestamp with time zone, integer)',
    'public.add_alias(uuid, uuid, text)',
    'public.add_bill_photo(bigint, uuid, text, text, text, text, integer)',
    'public.add_outlet(uuid, text, jsonb)',
    'public.add_person(uuid, uuid, text, public.app_role, text[], text, text)',
    'public.add_statement_lines(uuid, uuid, text, jsonb)',
    'public.add_supplier(uuid, uuid, text, text, text, text, integer)',
    'public.apply_advance(bigint, bigint, uuid, bigint, jsonb)',
    'public.approve_cash(uuid, date, uuid)',
    'public.bootstrap_platform_admin(text, text, text)',
    'public.change_pin(uuid, text, text)',
    'public.claim_slack_outbox(integer)',
    'public.close_business_day(uuid, date, uuid, jsonb, jsonb, jsonb)',
    'public.close_request(bigint, uuid, text)',
    'public.create_business(uuid, text, jsonb, text, text, text, text)',
    'public.decide_adjustment(bigint, uuid, boolean, text)',
    'public.decide_cost(bigint, uuid, boolean, text, text, jsonb)',
    'public.decide_supplier(uuid, uuid, boolean, text)',
    'public.expected_cash(uuid, date)',
    'public.expected_deliveries(uuid, date)',
    'public.explain_cash(uuid, date, uuid, text)',
    'public.explain_item(bigint, uuid, text)',
    'public.explain_parallel_day(uuid, date, uuid, text)',
    'public.explain_void(bigint, uuid, text)',
    'public.finish_slack_outbox(bigint, boolean, text)',
    'public.fix_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb)',
    'public.ledger_by_day(uuid, date, date)',
    'public.link_slack_user(uuid, text)',
    'public.log_sign_in(uuid, text)',
    'public.mark_didnt_come(bigint, date, uuid, text)',
    'public.mark_order_sent(bigint, uuid, date, text)',
    'public.match_statement_line(bigint, bigint, uuid)',
    'public.month_gates(uuid, date)',
    'public.note_statement_line(bigint, uuid, text)',
    'public.pay_advance(uuid, uuid, text, uuid, text, text, bigint, jsonb, jsonb, text)',
    'public.pay_bills(uuid, uuid, text, uuid, text, text, jsonb, jsonb, jsonb, text)',
    'public.person_business(uuid)',
    'public.platform_add_outlet(uuid, uuid, text, text)',
    'public.platform_set_pin(uuid, uuid, text)',
    'public.policy_in_force(uuid, date)',
    'public.propose_adjustment(uuid, uuid, text, jsonb, text)',
    'public.propose_policy(uuid, text, jsonb, date, text)',
    'public.read_notifications(uuid, bigint[])',
    'public.record_bank_balance(uuid, uuid, date, bigint, text)',
    'public.record_banking(uuid, date, uuid, bigint, text)',
    'public.record_blind_total(bigint, uuid, bigint)',
    'public.record_cash_count(uuid, date, uuid, bigint)',
    'public.record_evidence(uuid, uuid, text, text, text, text, text, integer)',
    'public.record_extraction(bigint, text, integer, text, text, text, text, jsonb, jsonb)',
    'public.record_order_request(uuid, uuid, text, text, text, text, text, text, jsonb)',
    'public.record_pos_email(bigint, timestamp with time zone, text, text, text, jsonb)',
    'public.record_slip(uuid, date, uuid, bigint)',
    'public.record_supplier_statement(uuid, uuid, uuid, date, bigint, text)',
    'public.remove_alias(bigint, uuid)',
    'public.resolve_exception(bigint, uuid, text, text, jsonb)',
    'public.review_order(bigint, uuid, text, jsonb, boolean, text)',
    'public.review_request(bigint, uuid, text, text)',
    'public.save_parallel_sheet(uuid, uuid, date, text, text, integer, jsonb)',
    'public.save_pos_report(uuid, uuid, date, text, text, text, text, jsonb, jsonb, jsonb)',
    'public.set_access(uuid, uuid, uuid, public.app_role, text[], boolean)',
    'public.set_business_status(uuid, uuid, text, text)',
    'public.set_due_date(bigint, uuid, date, text)',
    'public.set_duties(uuid, uuid, uuid, text[])',
    'public.set_outlet_details(uuid, uuid, jsonb)',
    'public.set_pin(uuid, uuid, text, boolean)',
    'public.set_standing(bigint, uuid, boolean)',
    'public.set_supplier_active(uuid, uuid, boolean)',
    'public.sign_in_platform(text, text)',
    'public.sign_in_with_pin(text, text)',
    'public.sign_month(uuid, date, uuid, text, text)',
    'public.sign_out_everywhere(uuid, uuid)',
    'public.sign_parallel_run(uuid, uuid, integer, text)',
    'public.sign_policy(text, uuid)',
    'public.submit_bill(bigint, uuid, jsonb, jsonb, jsonb, text, text[], text, text, jsonb, boolean, boolean)',
    'public.submit_cost(uuid, uuid, text, text, bigint, text, text, text, jsonb, text)',
    'public.submit_order(uuid, uuid, uuid, date, jsonb, bigint, text)',
    'public.submit_request(uuid, uuid, text, text, text, bigint, date)',
    'public.submit_settlement(uuid, date, uuid, bigint, bigint, text, jsonb)',
    'public.submit_typed_bill(uuid, uuid, text, jsonb, jsonb, jsonb, text, text[], text, text, text[])',
    'public.switch_off(uuid, uuid, uuid, text)',
    'public.switch_on(uuid, uuid, uuid, text)',
    'public.till_now(uuid)',
    'public.unlock_business_day(uuid, date, uuid, text)',
    'public.update_business_settings(uuid, uuid, jsonb)',
    'public.update_person(uuid, uuid, text, text, text)',
    'public.update_supplier(uuid, uuid, text, text, text, integer)',
    'public.use_pos_email(bigint, uuid)',
    'public.verify_chain(uuid)'
  ] loop
    if to_regprocedure(f) is null then
      raise warning 'MISSING  %: the app calls it, but no function has these arguments', f;
      missing := missing || f;
    end if;
  end loop;
  if array_length(missing, 1) > 0 then raise exception 'functions the app calls are missing or changed: %', array_to_string(missing, ', '); end if;
  raise notice 'PASS  all 89 functions the app calls exist with the arguments it sends';
end $$;
