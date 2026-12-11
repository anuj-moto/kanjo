-- The database functions are the same for every business: none names a person, a bank or a city, or writes naira.
-- Who acted is read from the data (person_name), the owner is "the owner", and days run on India time. The helpers
-- that knew only one business are gone, and no function still calls them: a function's body is only checked when it
-- runs, so a call to a dropped helper would fail in front of someone. Nothing here writes; it is rolled back all the same.
\set QUIET on
begin;
create or replace function pg_temp.is(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% -> expected %, got %', p_label, p_want, p_got; end if;
  raise notice 'PASS  %', p_label;
end $$;
-- The public functions whose body matches a pattern, or 'none'.
create or replace function pg_temp.bodies_matching(p_pattern text) returns text language sql as $$
  select coalesce(string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', ', ' order by p.proname), 'none')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosrc ~* p_pattern
$$;
-- The old client's details are base64-encoded, so they don't appear in the repository.
create or replace function pg_temp.decoded(p_b64 text) returns text language sql as $$
  select convert_from(decode(p_b64, 'base64'), 'UTF8')
$$;

select pg_temp.is('no function body in public names the old client (its owner, bank, city, district, restaurant or phone code) or the product it was forked from, writes ₦, or calls naira()',
  pg_temp.bodies_matching('(' || pg_temp.decoded('cmFodWx8emVuaXRofGxhZ29z') || '|' || pg_temp.decoded('a2kgY29udHJvbA==') || '|'
    || pg_temp.decoded('a2kgYmFyfHZpY3RvcmlhIGlzbGFuZHxcKzIzNA==') || '|naira\s*\(|₦)'), 'none');
select pg_temp.is('no function body uses the fork''s old internal names (its clock and its settings)',
  pg_temp.bodies_matching(pg_temp.decoded('XG1raVtfLl0=')), 'none');
select pg_temp.is('the one-business helpers are gone: naira, the three-argument membership_live, policy_value(key), policy_in_force(date)',
  concat_ws(', ', to_regprocedure('public.naira(bigint)')::text, to_regprocedure('public.membership_live(date, date, timestamptz)')::text,
            to_regprocedure('public.policy_value(text)')::text, to_regprocedure('public.policy_in_force(date)')::text), '');
select pg_temp.is('no function named naira is left in public, whatever its arguments',
  (select count(*)::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'naira'), '0');
select pg_temp.is('and so is bootstrap_owner: the platform makes businesses now',
  coalesce(to_regprocedure('public.bootstrap_owner(text, text, text, text)')::text, 'gone'), 'gone');

-- Calls by the old signatures, counted by their arguments. An argument may hold one level of brackets (a call such as
-- coalesce(a, b) counts as one argument).
select pg_temp.is('no function calls membership_live with three arguments (it takes the outlet first now)',
  pg_temp.bodies_matching('membership_live\s*\(\s*(?:[^,()]|\([^()]*\))+,(?:[^,()]|\([^()]*\))+,(?:[^,()]|\([^()]*\))+\)'), 'none');
select pg_temp.is('no function calls policy_value with one argument (it takes the outlet first now)',
  pg_temp.bodies_matching('policy_value\s*\(\s*(?:[^,()]|\([^()]*\))+\)'), 'none');
select pg_temp.is('no function calls policy_in_force with one argument (it takes the business first now)',
  pg_temp.bodies_matching('policy_in_force\s*\(\s*(?:[^,()]|\([^()]*\))+\)'), 'none');
select pg_temp.is('no function calls bootstrap_owner', pg_temp.bodies_matching('bootstrap_owner\s*\('), 'none');
-- The scan itself finds an old call when there is one.
select pg_temp.is('the argument count tells a three-argument call from a four-argument one',
  ('select public.membership_live(m.active_from, m.active_to, m.ended_at)' ~* 'membership_live\s*\(\s*(?:[^,()]|\([^()]*\))+,(?:[^,()]|\([^()]*\))+,(?:[^,()]|\([^()]*\))+\)')::text
  || ',' || ('select public.membership_live(m.outlet_id, m.active_from, coalesce(m.active_to, d), m.ended_at)' ~* 'membership_live\s*\(\s*(?:[^,()]|\([^()]*\))+,(?:[^,()]|\([^()]*\))+,(?:[^,()]|\([^()]*\))+\)')::text,
  'true,false');
select pg_temp.is('and the patterns catch what they are for: a ₦ amount, naira (), a one-argument policy_value',
  ('raise exception ''over ₦500''' ~* ('(' || pg_temp.decoded('cmFodWx8emVuaXRofGxhZ29z') || '|naira\s*\(|₦)'))::text || ','
  || ('select naira (x)' ~* ('(' || pg_temp.decoded('cmFodWx8emVuaXRofGxhZ29z') || '|naira\s*\(|₦)'))::text || ','
  || ('select public.policy_value(''cashTolerance'')' ~* 'policy_value\s*\(\s*(?:[^,()]|\([^()]*\))+\)')::text || ','
  || ('select public.policy_value(o.id, ''cashTolerance'')' ~* 'policy_value\s*\(\s*(?:[^,()]|\([^()]*\))+\)')::text,
  'true,true,true,false');

rollback;
