-- The platform console's side of the database: the first platform admin (once only), signing in to the console, a new
-- business with its outlet and owner, its settings, suspending and reactivating it, more outlets, where an outlet's
-- sales come from, a temporary PIN for a locked-out owner, and the audit rows the console shows (each marked as the
-- platform's, with its business). Everything here is rolled back.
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
grant execute on function pg_temp.is(text, text, text) to authenticated;
set kanjo.test_clock = '2026-12-20 10:00+05:30';
-- This transaction starts from a platform with no admin, whatever ran before it.
delete from public.platform_admins;
create temp table pf (k text primary key, id uuid);
create function pg_temp.id(p_key text) returns uuid language sql stable as $$ select id from pf where k = p_key $$;

-- ---------------------------------------------------------------- the first platform admin, once
insert into pf values ('admin', public.bootstrap_platform_admin('  Meera   Kapoor ', '+919811100001', '583920'));
select pg_temp.is('the first platform admin is a person with their own PIN and no place at any outlet',
  (select p.display_name || ',' || p.pin_temporary || ',' || public.is_platform_admin(p.id) || ','
          || (select count(*) from public.memberships m where m.person_id = p.id)
   from public.people p where p.id = pg_temp.id('admin')), 'Meera Kapoor,false,true,0');
select pg_temp.refused($q$select public.bootstrap_platform_admin('Second Admin', '+919811100002', '583920')$q$,
  '%a platform admin already exists%', 'the first platform admin is made once only');
select pg_temp.is('making them is logged as the platform''s',
  (select count(*)::text from public.audit_log where action = 'bootstrap_platform_admin' and actor = pg_temp.id('admin') and detail->>'platform' = 'true'), '1');

-- ---------------------------------------------------------------- signing in to the console
select pg_temp.is('the admin signs in to the console with their phone number and PIN',
  (select (r->>'ok') || ',' || (r->>'person_id' = pg_temp.id('admin')::text) || ',' || (r->>'session_version')
   from (select public.sign_in_platform('+919811100001', '583920') r) x), 'true,true,1');
select pg_temp.is('the answer says only that: ok, the person and their session version',
  (select string_agg(k, ',' order by k) from jsonb_object_keys(public.sign_in_platform('+919811100001', '583920')) k), 'ok,person_id,session_version');
select pg_temp.is('an unknown number and a wrong PIN get the same answer, and nothing else',
  (public.sign_in_platform('+919811199999', '583920')::text) || ' ' || (public.sign_in_platform('+919811100001', '583921')::text),
  '{"ok": false, "reason": "wrong"} {"ok": false, "reason": "wrong"}');
select pg_temp.is('the console''s sign-in is logged as the platform''s, about no business',
  (select count(*)::text || ',' || count(*) filter (where business_id is null) from public.audit_log
    where action = 'platform_sign_in' and actor = pg_temp.id('admin') and detail->>'platform' = 'true'), '2,2');
select pg_temp.is('a platform admin has no place in any restaurant, so the restaurant app won''t sign them in',
  public.sign_in_with_pin('+919811100001', '583920')->>'reason', 'no_access');

-- ---------------------------------------------------------------- a new business
select pg_temp.refused($q$select public.create_business('aaaaaaaa-0000-0000-0000-000000000001', 'Masala Junction', '{}', 'Andheri', 'Rohan Shah', '+919811100010', '640217')$q$,
  'only a platform admin can do that', 'only a platform admin creates a business');
create temp table made as
select public.create_business(pg_temp.id('admin'), '  Masala   Junction ',
  '{"legal_name": "  Masala Junction  Foods Private Limited ", "gstin": "27aapcm1234f1zd", "state": "Maharashtra", "gst_rate_bp": 500}',
  ' Andheri ', ' Rohan  Shah ', '+919811100010', '640217') as j;
insert into pf select 'business', (j->>'business_id')::uuid from made
  union all select 'outlet', (j->>'outlet_id')::uuid from made union all select 'owner', (j->>'owner_id')::uuid from made;
select pg_temp.is('create_business answers with the business, its outlet and its owner',
  (select string_agg(k, ',' order by k) from made, jsonb_object_keys(made.j) k), 'business_id,outlet_id,owner_id');
select pg_temp.is('the business keeps its name and legal name tidied, and the GSTIN in capitals',
  (select name || '|' || legal_name || '|' || gstin || '|' || state from public.businesses where id = pg_temp.id('business')),
  'Masala Junction|Masala Junction Foods Private Limited|27AAPCM1234F1ZD|Maharashtra');
select pg_temp.is('settings left out take the defaults: GST 5%, no service charge, ₹1,000 discount limit, active, made by the admin',
  (select gst_rate_bp || ',' || service_charge_bp || ',' || discount_limit_kobo || ',' || status || ',' || (created_by = pg_temp.id('admin'))
   from public.businesses where id = pg_temp.id('business')), '500,0,100000,active,true');
select pg_temp.is('its first outlet is its own, with sales from another POS''s report',
  (select name || ',' || (business_id = pg_temp.id('business')) || ',' || sales_source from public.outlets where id = pg_temp.id('outlet')),
  'Andheri,true,pos_report');
select pg_temp.is('the owner signs in with their phone number and a temporary PIN, kept only as a hash',
  (select display_name || ',' || phone || ',' || pin_temporary || ',' || (pin_hash like '$2a$10$%') from public.people where id = pg_temp.id('owner')),
  'Rohan Shah,+919811100010,true,true');
select pg_temp.is('and owns the outlet from today',
  (select string_agg(role || ':' || active_from, ',') from public.memberships where person_id = pg_temp.id('owner') and outlet_id = pg_temp.id('outlet')),
  'owner:2026-12-20');
select pg_temp.is('the business starts on India''s limits as its policy-1.0, proposed by nobody its people can see',
  (select string_agg(version || ',' || (body = public.default_policy_body()) || ',' || cardinality(signed_by) || ',' || (proposed_by is null), ' ') from public.policies where business_id = pg_temp.id('business')),
  'policy-1.0,true,0,true');
select pg_temp.is('the owner signs in to their own business, and is asked to choose their own PIN',
  (select (r->>'ok') || ',' || (r->>'temporary') || ',' || (r->>'business_id' = pg_temp.id('business')::text)
   from (select public.sign_in_with_pin('+919811100010', '640217') r) x), 'true,true,true');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{}', 'Fort', 'Kiran Joshi', '+919811100010', '640217')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'an owner phone number someone already has is refused, naming nobody');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{}', 'Fort', 'Kiran Joshi', '+919811100001', '640217')$q$,
  'That phone number can''t be used for a new account. Check it or use another', 'and so is a platform admin''s');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{"name": "Chai Point"}', 'Fort', 'Kiran Joshi', '+919811100011', '640217')$q$,
  'there is no setting called name', 'the name is its own argument, not a setting');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{"gst_rate_bp": null}', 'Fort', 'Kiran Joshi', '+919811100011', '640217')$q$,
  'the GST rate is 5% or 18%', 'a number sent empty is refused, not taken as the default');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'C', '{}', 'Fort', 'Kiran Joshi', '+919811100011', '640217')$q$,
  'give the business a name of 2 to 80 characters', 'a business needs a name of 2 to 80 characters');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{}', 'Fort', 'Kiran Joshi', '9811100011', '640217')$q$,
  '%phone number with its country code%', 'the owner''s phone number needs its country code');
select pg_temp.refused($q$select public.create_business(pg_temp.id('admin'), 'Chai Point', '{}', 'Fort', 'Kiran Joshi', '+919811100011', '123456')$q$,
  '%easy to guess%', 'the temporary PIN can''t be easy to guess');
select pg_temp.is('a refused business leaves nothing behind', (select count(*)::text from public.businesses where name = 'Chai Point'), '0');

-- ---------------------------------------------------------------- settings
select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'),
  '{"name": "  Masala  Junction   Andheri  ", "service_charge_bp": 750, "discount_limit_kobo": 250000}');
select pg_temp.is('a padded name is saved trimmed, and only the settings sent change',
  (select name || '|' || service_charge_bp || '|' || discount_limit_kobo || '|' || gst_rate_bp || '|' || gstin || '|' || legal_name
   from public.businesses where id = pg_temp.id('business')), 'Masala Junction Andheri|750|250000|500|27AAPCM1234F1ZD|Masala Junction Foods Private Limited');
select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"legal_name": null, "gstin": "", "address": "   "}');
select pg_temp.is('a text setting sent empty or blank is cleared',
  (select coalesce(legal_name, '-') || ',' || coalesce(gstin, '-') || ',' || coalesce(address, '-') || ',' || state
   from public.businesses where id = pg_temp.id('business')), '-,-,-,Maharashtra');
select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"gst_rate_bp": 1800, "service_charge_bp": 2000, "discount_limit_kobo": 0}');
select pg_temp.is('18% GST, a 20% service charge and no discount limit are all allowed',
  (select gst_rate_bp || ',' || service_charge_bp || ',' || discount_limit_kobo from public.businesses where id = pg_temp.id('business')), '1800,2000,0');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"name": "   "}')$q$,
  'give the business a name of 2 to 80 characters', 'the name can''t be cleared');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"name": null}')$q$,
  'give the business a name of 2 to 80 characters', 'not even by sending it empty');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), json_build_object('name', repeat('a', 81))::jsonb)$q$,
  'give the business a name of 2 to 80 characters', 'a name of 81 characters is too long');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"gstin": "27AAPCM1234F1Z"}')$q$,
  'a GSTIN is 15 letters and digits, like 29ABCDE1234F1ZW', 'a GSTIN must have its shape');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"gst_rate_bp": 1200}')$q$,
  'the GST rate is 5% or 18%', 'GST is 5% or 18%');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"gst_rate_bp": null}')$q$,
  'the GST rate is 5% or 18%', 'the GST rate can''t be sent empty');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"service_charge_bp": 2001}')$q$,
  'the service charge is 0% to 20%', 'the service charge is at most 20%');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"service_charge_bp": null}')$q$,
  'the service charge is 0% to 20%', 'the service charge can''t be sent empty');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"discount_limit_kobo": -1}')$q$,
  'give the discount limit as an amount of zero or more', 'the discount limit can''t be below zero');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"discount_limit_kobo": null}')$q$,
  'give the discount limit as an amount of zero or more', 'the discount limit can''t be sent empty');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('admin'), pg_temp.id('business'), '{"colour": "green"}')$q$,
  'there is no setting called colour', 'a setting that doesn''t exist is refused');
select pg_temp.refused($q$select public.update_business_settings(pg_temp.id('owner'), pg_temp.id('business'), '{"name": "Mine now"}')$q$,
  'only a platform admin can do that', 'the owner doesn''t change the settings the platform keeps');
select pg_temp.refused($q$update public.businesses set name = ' Masala ' where id = pg_temp.id('business')$q$,
  '%businesses_name_check%', 'and a padded name can''t be saved by any other way');
select pg_temp.is('the refused changes changed nothing',
  (select name || ',' || gst_rate_bp || ',' || service_charge_bp || ',' || discount_limit_kobo from public.businesses where id = pg_temp.id('business')),
  'Masala Junction Andheri,1800,2000,0');

-- ---------------------------------------------------------------- suspended
select pg_temp.refused($q$select public.set_business_status(pg_temp.id('admin'), pg_temp.id('business'), 'suspended', '  ')$q$,
  'say why the business is being suspended', 'suspending needs a reason');
select pg_temp.refused($q$select public.set_business_status(pg_temp.id('admin'), pg_temp.id('business'), 'paused', 'Unpaid')$q$,
  'the status is active or suspended', 'a business is active or suspended');
select pg_temp.refused($q$select public.set_business_status(pg_temp.id('owner'), pg_temp.id('business'), 'suspended', 'Unpaid')$q$,
  'only a platform admin can do that', 'only a platform admin suspends a business');
select public.set_business_status(pg_temp.id('admin'), pg_temp.id('business'), 'suspended', '  Unpaid   invoice ');
select pg_temp.is('the business is suspended, with when and why',
  (select status || ',' || (suspended_at = public.kanjo_now()) || ',' || suspended_reason from public.businesses where id = pg_temp.id('business')),
  'suspended,true,Unpaid invoice');
select pg_temp.refused($q$select public.set_business_status(pg_temp.id('admin'), pg_temp.id('business'), 'suspended', 'Again')$q$,
  'this business is already suspended', 'suspending it twice is refused');
select pg_temp.is('its owner''s right PIN answers that the business is suspended, and which',
  (select (r->>'ok') || ',' || (r->>'reason') || ',' || (r->>'business_id' = pg_temp.id('business')::text)
   from (select public.sign_in_with_pin('+919811100010', '640217') r) x), 'false,suspended,true');
select set_config('t.outlet', pg_temp.id('outlet')::text, true), set_config('request.jwt.claim.sub', pg_temp.id('owner')::text, true);
set local role authenticated;
select pg_temp.is('signed in, they hold no role at its outlet', public.has_role(current_setting('t.outlet')::uuid, array['owner']::public.app_role[])::text, 'false');
select pg_temp.is('so row-level security shows them none of its outlets, nor the business', (select count(*) from public.outlets)::text || ',' || (select count(*) from public.businesses), '0,0');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select pg_temp.refused($q$select public.add_person(pg_temp.id('outlet'), pg_temp.id('owner'), 'Sneha Pillai', 'staff', '{}', null, null)$q$,
  'only the owner manages people', 'and they change nothing: adding a person is refused');
select pg_temp.refused($q$select public.set_outlet_details(pg_temp.id('owner'), pg_temp.id('outlet'), '{"city": "Mumbai"}')$q$,
  'only the owner changes an outlet''s details', 'and so are the outlet''s details');
-- What they can still do to their own account is still logged against their business.
select public.sign_out_everywhere(pg_temp.id('owner'), pg_temp.id('owner'));
select pg_temp.is('rows written while suspended still carry the business: the suspension''s own and the owner''s',
  (select string_agg(action || ':' || (business_id = pg_temp.id('business')), ',' order by action) from public.audit_log
    where action in ('set_business_status', 'sign_out_everywhere') and (actor = pg_temp.id('admin') or actor = pg_temp.id('owner'))),
  'set_business_status:true,sign_out_everywhere:true');

-- ---------------------------------------------------------------- reactivated
select public.set_business_status(pg_temp.id('admin'), pg_temp.id('business'), 'active', null);
select pg_temp.is('reactivated, the business is active with no suspension kept',
  (select status || ',' || coalesce(suspended_at::text, '-') || ',' || coalesce(suspended_reason, '-') from public.businesses where id = pg_temp.id('business')),
  'active,-,-');
select pg_temp.is('and its owner signs in again', public.sign_in_with_pin('+919811100010', '640217')->>'ok', 'true');
select pg_temp.refused($q$select public.set_business_status(pg_temp.id('admin'), pg_temp.id('business'), 'active', null)$q$,
  'this business is already active', 'reactivating an active business is refused');

-- ---------------------------------------------------------------- more outlets
select pg_temp.refused($q$select public.platform_add_outlet(pg_temp.id('owner'), pg_temp.id('business'), 'Juhu')$q$,
  'only a platform admin can do that', 'only a platform admin adds an outlet from the console');
select pg_temp.refused($q$select public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('business'), ' ANDHERI ')$q$,
  'there is already an outlet called Andheri', 'outlet names are unique within the business, whatever their case');
select pg_temp.refused($q$select public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('business'), 'Juhu', 'drive_through')$q$,
  'the sales source is pos_report or tables', 'sales come from the POS report or the tables');
select pg_temp.refused($q$select public.platform_add_outlet(pg_temp.id('admin'), gen_random_uuid(), 'Juhu')$q$,
  'there is no such business', 'an outlet needs a business that exists');
insert into pf values ('outlet2', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('business'), '  Juhu   Beach '));
select pg_temp.is('the new outlet is the business''s, with sales from the POS report',
  (select name || ',' || (business_id = pg_temp.id('business')) || ',' || sales_source from public.outlets where id = pg_temp.id('outlet2')),
  'Juhu Beach,true,pos_report');
select pg_temp.is('and the business''s owner owns it from today',
  (select string_agg(person_id::text || ':' || role || ':' || active_from, ',') from public.memberships where outlet_id = pg_temp.id('outlet2')),
  pg_temp.id('owner')::text || ':owner:2026-12-20');
insert into pf values ('outlet3', public.platform_add_outlet(pg_temp.id('admin'), pg_temp.id('business'),
  (select name from public.outlets where id = '11111111-1111-1111-1111-111111111111'), 'pos_report'));
select pg_temp.is('another business''s outlet name is no clash: names are unique within a business only',
  (select count(distinct business_id)::text from public.outlets
    where lower(name) = (select lower(name) from public.outlets where id = '11111111-1111-1111-1111-111111111111')), '2');

-- ---------------------------------------------------------------- where an outlet's sales come from
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('outlet2'), 'colour', 'green')$q$,
  'there is no outlet setting called colour', 'an outlet setting that doesn''t exist is refused');
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('outlet2'), 'sales_source', 'drive_through')$q$,
  'the sales source is pos_report or tables', 'and so is a sales source that doesn''t exist');
select pg_temp.refused($q$select public.platform_set_outlet_setting(pg_temp.id('owner'), pg_temp.id('outlet2'), 'sales_source', 'tables')$q$,
  'only a platform admin can do that', 'only a platform admin changes where sales come from');
select public.platform_set_outlet_setting(pg_temp.id('admin'), pg_temp.id('outlet2'), 'sales_source', 'tables');
select pg_temp.is('the outlet now takes its sales from the tables', (select sales_source from public.outlets where id = pg_temp.id('outlet2')), 'tables');
select pg_temp.is('the change is logged with what it was',
  (select detail->>'key' || ',' || (detail->>'was') || ',' || (detail->>'value') || ',' || (outlet_id = pg_temp.id('outlet2'))
   from public.audit_log where action = 'platform_set_outlet_setting' and actor = pg_temp.id('admin')), 'sales_source,pos_report,tables,true');

-- ---------------------------------------------------------------- a temporary PIN for a locked-out owner
-- The console and the restaurant app share one wrong-PIN count: four wrong here and one there lock the account.
do $$ begin for i in 1..4 loop perform public.sign_in_with_pin('+919811100010', '000001'); end loop; end $$;
select pg_temp.is('the fifth wrong PIN, on the console, locks the account and says until when',
  (select string_agg(k, ',' order by k) || ':' || (r->>'reason') from (select public.sign_in_platform('+919811100010', '000001') r) x, jsonb_object_keys(x.r) k group by r),
  'ok,reason,until:locked');
select pg_temp.is('while locked, even the right PIN waits', public.sign_in_with_pin('+919811100010', '640217')->>'reason', 'locked');
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('owner'), pg_temp.id('owner'), '719305')$q$,
  'only a platform admin can do that', 'only a platform admin gives a temporary PIN from the console');
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('admin'), 'aaaaaaaa-0000-0000-0000-000000000002', '719305')$q$,
  'the platform sets a PIN only for a business''s owner', 'the platform gives temporary PINs to owners only');
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('admin'), pg_temp.id('admin'), '719305')$q$,
  'the platform sets a PIN only for a business''s owner', 'not to a platform admin either');
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('admin'), pg_temp.id('owner'), '111111')$q$,
  '%easy to guess%', 'a temporary PIN can''t be easy to guess');
-- An owner no more: with every owner place switched off, or not started yet, the platform gives them no PIN.
savepoint not_owner;
update public.memberships set ended_at = public.kanjo_now() - interval '1 minute' where person_id = pg_temp.id('owner') and role = 'owner';
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('admin'), pg_temp.id('owner'), '719305')$q$,
  'the platform sets a PIN only for a business''s owner', 'an owner whose places are all switched off gets no temporary PIN');
update public.memberships set ended_at = null, active_from = public.business_date_for(public.kanjo_now()) + 1 where person_id = pg_temp.id('owner') and role = 'owner';
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('admin'), pg_temp.id('owner'), '719305')$q$,
  'the platform sets a PIN only for a business''s owner', 'nor one whose places start only tomorrow');
update public.memberships set active_from = public.business_date_for(public.kanjo_now()) - 30, active_to = public.business_date_for(public.kanjo_now()) - 1
  where person_id = pg_temp.id('owner') and role = 'owner';
select pg_temp.refused($q$select public.platform_set_pin(pg_temp.id('admin'), pg_temp.id('owner'), '719305')$q$,
  'the platform sets a PIN only for a business''s owner', 'nor one whose places ended yesterday');
rollback to savepoint not_owner;
create temp table before_pin as select session_version from public.people where id = pg_temp.id('owner');
select public.platform_set_pin(pg_temp.id('admin'), pg_temp.id('owner'), '719305');
select pg_temp.is('the temporary PIN lifts the lock, ends their sessions and must be changed at sign-in',
  (select (p.locked_until is null) || ',' || (p.session_version = b.session_version + 1) || ',' || p.pin_temporary
   from public.people p, before_pin b where p.id = pg_temp.id('owner')), 'true,true,true');
select pg_temp.is('the owner signs in with it', (select (r->>'ok') || ',' || (r->>'temporary') from (select public.sign_in_with_pin('+919811100010', '719305') r) x), 'true,true');
select pg_temp.is('a right PIN from someone who is not a platform admin is refused by the console as such, and nothing more',
  public.sign_in_platform('+919811100010', '719305')::text, '{"ok": false, "reason": "not_admin"}');

-- ---------------------------------------------------------------- no place for a platform admin
select pg_temp.refused($q$insert into public.memberships (person_id, outlet_id, role) values (pg_temp.id('admin'), pg_temp.id('outlet'), 'staff')$q$,
  'a platform admin holds no place at an outlet', 'a platform admin can''t be given a place at an outlet');
select pg_temp.refused($q$insert into public.platform_admins (person_id) values (pg_temp.id('owner'))$q$,
  'a platform admin holds no place at an outlet', 'and someone with a place can''t be made a platform admin');

-- ---------------------------------------------------------------- what the console shows
select pg_temp.is('every change the console made is logged as the platform''s, against the business',
  (select string_agg(distinct action, ',' order by action) from public.audit_log
    where business_id = pg_temp.id('business') and detail->>'platform' = 'true' and actor = pg_temp.id('admin')),
  'create_business,platform_add_outlet,platform_set_outlet_setting,platform_set_pin,set_business_status,update_business_settings');
select pg_temp.is('none of them is missing its business or its mark',
  (select count(*)::text from public.audit_log
    where actor = pg_temp.id('admin') and action in ('create_business', 'update_business_settings', 'set_business_status', 'platform_add_outlet',
                                                      'platform_set_outlet_setting', 'platform_set_pin')
      and (business_id is distinct from pg_temp.id('business') or detail->>'platform' is distinct from 'true')), '0');
select pg_temp.is('the owner''s activity feed is their own business''s people, not the platform''s changes',
  (select count(*)::text from public.activity_feed(pg_temp.id('outlet'), pg_temp.id('owner'), pg_temp.id('admin'), now() - interval '1 year', 500)), '0');

reset kanjo.test_clock;
rollback;
