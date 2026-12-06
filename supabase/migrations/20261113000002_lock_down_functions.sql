-- Server-only functions stay server-only.
--
-- The week-test fixes (20261112000001) dropped and recreated pay_bills, pay_advance and submit_cost with a new till-note
-- argument. A new function can be run by everyone until told otherwise, so all three became callable by anyone holding
-- the public key, signed in or not: a payment or a cost could be posted without going through the app's server. Found by
-- the stability run on 2 December 2026. They go back to the server only, as every other money function is.
revoke execute on function public.pay_bills(uuid, uuid, text, uuid, text, text, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
revoke execute on function public.pay_advance(uuid, uuid, text, uuid, text, text, bigint, jsonb, jsonb, text) from public, anon, authenticated;
revoke execute on function public.submit_cost(uuid, uuid, text, text, bigint, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.pay_bills(uuid, uuid, text, uuid, text, text, jsonb, jsonb, jsonb, text) to service_role;
grant execute on function public.pay_advance(uuid, uuid, text, uuid, text, text, bigint, jsonb, jsonb, text) to service_role;
grant execute on function public.submit_cost(uuid, uuid, text, text, bigint, text, text, text, jsonb, text) to service_role;

-- Two older helpers were also open to anyone. The limits in force are read by the server only; the purchases per day
-- are read by the parallel-run view as the signed-in person, so they stay open to signed-in people only.
revoke execute on function public.policy_in_force(date) from public, anon, authenticated;
grant execute on function public.policy_in_force(date) to service_role;
revoke execute on function public.system_purchases(uuid, date) from public, anon;
grant execute on function public.system_purchases(uuid, date) to authenticated, service_role;
