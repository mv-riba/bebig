\set ON_ERROR_STOP 1
-- run after supabase-stub.sql and migrations 0001–0012 (early access still on, so the family has Plus)
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000a','o@x.fi'),('00000000-0000-0000-0000-00000000000c','c@x.fi');
create function pg_temp.as_user(u text, e text) returns void language plpgsql as $$ begin perform set_config('request.jwt.claims', json_build_object('sub',u,'email',e)::text, false); end $$;
create function pg_temp.calls(n integer) returns integer language plpgsql as $$
declare ok integer := 0; begin
  for i in 1..n loop if use_ai_quota('11111111-0000-0000-0000-000000000001') then ok := ok + 1; end if; end loop;
  return ok; end $$;
update app_settings set value = to_jsonb(now() + interval '30 days') where key = 'early_access_until';

set role authenticated; select pg_temp.as_user('00000000-0000-0000-0000-00000000000a','o@x.fi');
insert into baby_profiles (baby_id,name,date_of_birth,sex,timezone,created_by) values ('11111111-0000-0000-0000-000000000001','Baby','2026-10-01','female','Europe/Helsinki','00000000-0000-0000-0000-00000000000a');
insert into baby_access (access_id, baby_id, invited_email, role) values ('22222222-0000-0000-0000-000000000001','11111111-0000-0000-0000-000000000001','c@x.fi','caregiver');
update profiles set ai_consent_at = now() where user_id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c','c@x.fi');
select respond_invitation('22222222-0000-0000-0000-000000000001', true);
update profiles set ai_consent_at = now() where user_id = '00000000-0000-0000-0000-00000000000c';

-- tables are not reachable from the API
do $$ begin perform 1 from ai_usage_global; raise exception 'read FAIL';
exception when insufficient_privilege then raise notice 'usage tables blocked ok'; end $$;

-- per-user limit: 20 a day
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a','o@x.fi');
select 'user limit 20' as t, pg_temp.calls(25) = 20 as ok;
-- per-family limit: 40 a day across caregivers (owner used 20, caregiver gets the other 20)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c','c@x.fi');
select 'caregiver within family' as t, pg_temp.calls(20) = 20 as ok;

reset role;
select 'denied calls not counted' as t, (select requests from ai_usage_family where day = current_date) = 40
  and (select requests from ai_usage_global where day = current_date) = 40 as ok;

-- family limit bites before the user limit
update app_settings set value = value || '{"family_ai_per_day": 45}' where key = 'plus_limits';
update ai_usage set requests = 0;
set role authenticated; select pg_temp.as_user('00000000-0000-0000-0000-00000000000c','c@x.fi');
select 'family limit 45' as t, pg_temp.calls(10) = 5 as ok;

-- global budget bites before family/user limits
reset role;
update app_settings set value = value || '{"family_ai_per_day": 1000, "plus_ai_per_day": 1000}' where key = 'plus_limits';
update app_settings set value = '{"enabled": true, "global_per_day": 50}' where key = 'ai_controls';
set role authenticated; select pg_temp.as_user('00000000-0000-0000-0000-00000000000a','o@x.fi');
select 'global budget 50' as t, pg_temp.calls(10) = 5 as ok;

-- kill switch
reset role;
update app_settings set value = '{"enabled": false, "global_per_day": 100000}' where key = 'ai_controls';
set role authenticated; select pg_temp.as_user('00000000-0000-0000-0000-00000000000a','o@x.fi');
select 'kill switch off' as t, pg_temp.calls(3) = 0 as ok;
reset role;
delete from app_settings where key = 'ai_controls';
set role authenticated;
select 'missing controls = off' as t, pg_temp.calls(1) = 0 as ok;
