begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(382);

-- Resolve a T3 function before any assertions or T2 fixture writes.
do $$
begin
  perform 'public.can_request()'::regprocedure;
end
$$;

create role taw30_public_probe nologin noinherit;
grant taw30_public_probe to current_user with set true;
grant usage on schema public to taw30_public_probe;

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.privilege_cell(description text, object_name text, kind text,
  role_name text, privilege text, column_name text, allowed boolean)
returns text language plpgsql as $$
declare
  function_id oid := to_regprocedure('public.' || object_name);
  actor name := case when role_name = 'owner' then current_user else role_name::name end;
  actual boolean;
begin
  if role_name = 'PUBLIC' then
    select exists (
      select 1 from pg_proc p
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = function_id and a.grantee = 0 and a.privilege_type = privilege
    ) into actual;
  else
    actual := has_function_privilege(actor, function_id, privilege);
  end if;
  return ok(function_id is not null and actual = allowed, description);
end
$$;

-- BEGIN GENERATED PRIVILEGES
select pg_temp.privilege_cell(description, object_name, kind, role_name, privilege, column_name, allowed)
from (values
  ('cell:can_request:PUBLIC:EXECUTE expected false', 'can_request()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:can_request:anon:EXECUTE expected false', 'can_request()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:can_request:authenticated:EXECUTE expected true', 'can_request()', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:can_request:service_role:EXECUTE expected false', 'can_request()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:can_request:owner:EXECUTE expected true', 'can_request()', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:request_seat:PUBLIC:EXECUTE expected false', 'request_seat(uuid,uuid,integer,text,text)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:request_seat:anon:EXECUTE expected false', 'request_seat(uuid,uuid,integer,text,text)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:request_seat:authenticated:EXECUTE expected true', 'request_seat(uuid,uuid,integer,text,text)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:request_seat:service_role:EXECUTE expected false', 'request_seat(uuid,uuid,integer,text,text)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:request_seat:owner:EXECUTE expected true', 'request_seat(uuid,uuid,integer,text,text)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:withdraw_request:PUBLIC:EXECUTE expected false', 'withdraw_request(uuid)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:withdraw_request:anon:EXECUTE expected false', 'withdraw_request(uuid)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:withdraw_request:authenticated:EXECUTE expected true', 'withdraw_request(uuid)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:withdraw_request:service_role:EXECUTE expected false', 'withdraw_request(uuid)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:withdraw_request:owner:EXECUTE expected true', 'withdraw_request(uuid)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:decide_request:PUBLIC:EXECUTE expected false', 'decide_request(uuid,text)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:decide_request:anon:EXECUTE expected false', 'decide_request(uuid,text)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:decide_request:authenticated:EXECUTE expected true', 'decide_request(uuid,text)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:decide_request:service_role:EXECUTE expected false', 'decide_request(uuid,text)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:decide_request:owner:EXECUTE expected true', 'decide_request(uuid,text)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:cancel_my_seat:PUBLIC:EXECUTE expected false', 'cancel_my_seat(uuid,text)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:cancel_my_seat:anon:EXECUTE expected false', 'cancel_my_seat(uuid,text)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:cancel_my_seat:authenticated:EXECUTE expected true', 'cancel_my_seat(uuid,text)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:cancel_my_seat:service_role:EXECUTE expected false', 'cancel_my_seat(uuid,text)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:cancel_my_seat:owner:EXECUTE expected true', 'cancel_my_seat(uuid,text)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:cancel_my_ride:PUBLIC:EXECUTE expected false', 'cancel_my_ride(uuid,text,uuid[],text)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:cancel_my_ride:anon:EXECUTE expected false', 'cancel_my_ride(uuid,text,uuid[],text)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:cancel_my_ride:authenticated:EXECUTE expected true', 'cancel_my_ride(uuid,text,uuid[],text)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:cancel_my_ride:service_role:EXECUTE expected false', 'cancel_my_ride(uuid,text,uuid[],text)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:cancel_my_ride:owner:EXECUTE expected true', 'cancel_my_ride(uuid,text,uuid[],text)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:get_my_ride_status:PUBLIC:EXECUTE expected false', 'get_my_ride_status(uuid)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:get_my_ride_status:anon:EXECUTE expected false', 'get_my_ride_status(uuid)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:get_my_ride_status:authenticated:EXECUTE expected true', 'get_my_ride_status(uuid)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:get_my_ride_status:service_role:EXECUTE expected false', 'get_my_ride_status(uuid)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:get_my_ride_status:owner:EXECUTE expected true', 'get_my_ride_status(uuid)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:list_ride_requests:PUBLIC:EXECUTE expected false', 'list_ride_requests(uuid)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:list_ride_requests:anon:EXECUTE expected false', 'list_ride_requests(uuid)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:list_ride_requests:authenticated:EXECUTE expected true', 'list_ride_requests(uuid)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:list_ride_requests:service_role:EXECUTE expected false', 'list_ride_requests(uuid)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:list_ride_requests:owner:EXECUTE expected true', 'list_ride_requests(uuid)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:get_seat_request:PUBLIC:EXECUTE expected false', 'get_seat_request(uuid)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:get_seat_request:anon:EXECUTE expected false', 'get_seat_request(uuid)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:get_seat_request:authenticated:EXECUTE expected true', 'get_seat_request(uuid)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:get_seat_request:service_role:EXECUTE expected false', 'get_seat_request(uuid)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:get_seat_request:owner:EXECUTE expected true', 'get_seat_request(uuid)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:list_my_trips:PUBLIC:EXECUTE expected false', 'list_my_trips(text,timestamptz,text,integer)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:list_my_trips:anon:EXECUTE expected false', 'list_my_trips(text,timestamptz,text,integer)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:list_my_trips:authenticated:EXECUTE expected true', 'list_my_trips(text,timestamptz,text,integer)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:list_my_trips:service_role:EXECUTE expected false', 'list_my_trips(text,timestamptz,text,integer)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:list_my_trips:owner:EXECUTE expected true', 'list_my_trips(text,timestamptz,text,integer)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:get_request_by_client_id:PUBLIC:EXECUTE expected false', 'get_request_by_client_id(uuid)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:get_request_by_client_id:anon:EXECUTE expected false', 'get_request_by_client_id(uuid)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:get_request_by_client_id:authenticated:EXECUTE expected true', 'get_request_by_client_id(uuid)', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:get_request_by_client_id:service_role:EXECUTE expected false', 'get_request_by_client_id(uuid)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:get_request_by_client_id:owner:EXECUTE expected true', 'get_request_by_client_id(uuid)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:list_my_series:PUBLIC:EXECUTE expected false', 'list_my_series()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:list_my_series:anon:EXECUTE expected false', 'list_my_series()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:list_my_series:authenticated:EXECUTE expected true', 'list_my_series()', 'function', 'authenticated', 'EXECUTE', null, true),
  ('cell:list_my_series:service_role:EXECUTE expected false', 'list_my_series()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:list_my_series:owner:EXECUTE expected true', 'list_my_series()', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:expire_seat_requests:PUBLIC:EXECUTE expected false', 'expire_seat_requests()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:expire_seat_requests:anon:EXECUTE expected false', 'expire_seat_requests()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:expire_seat_requests:authenticated:EXECUTE expected false', 'expire_seat_requests()', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:expire_seat_requests:service_role:EXECUTE expected false', 'expire_seat_requests()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:expire_seat_requests:owner:EXECUTE expected true', 'expire_seat_requests()', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:request_limits:PUBLIC:EXECUTE expected false', 'request_limits()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:request_limits:anon:EXECUTE expected false', 'request_limits()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:request_limits:authenticated:EXECUTE expected false', 'request_limits()', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:request_limits:service_role:EXECUTE expected false', 'request_limits()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:request_limits:owner:EXECUTE expected true', 'request_limits()', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw30_request_state:PUBLIC:EXECUTE expected false', 'taw30_request_state(uuid,timestamptz)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw30_request_state:anon:EXECUTE expected false', 'taw30_request_state(uuid,timestamptz)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw30_request_state:authenticated:EXECUTE expected false', 'taw30_request_state(uuid,timestamptz)', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw30_request_state:service_role:EXECUTE expected false', 'taw30_request_state(uuid,timestamptz)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw30_request_state:owner:EXECUTE expected true', 'taw30_request_state(uuid,timestamptz)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw30_request_view:PUBLIC:EXECUTE expected false', 'taw30_request_view(uuid,uuid,timestamptz)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw30_request_view:anon:EXECUTE expected false', 'taw30_request_view(uuid,uuid,timestamptz)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw30_request_view:authenticated:EXECUTE expected false', 'taw30_request_view(uuid,uuid,timestamptz)', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw30_request_view:service_role:EXECUTE expected false', 'taw30_request_view(uuid,uuid,timestamptz)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw30_request_view:owner:EXECUTE expected true', 'taw30_request_view(uuid,uuid,timestamptz)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw30_person_view:PUBLIC:EXECUTE expected false', 'taw30_person_view(uuid)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw30_person_view:anon:EXECUTE expected false', 'taw30_person_view(uuid)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw30_person_view:authenticated:EXECUTE expected false', 'taw30_person_view(uuid)', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw30_person_view:service_role:EXECUTE expected false', 'taw30_person_view(uuid)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw30_person_view:owner:EXECUTE expected true', 'taw30_person_view(uuid)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw30_ride_projection:PUBLIC:EXECUTE expected false', 'taw30_ride_projection(uuid,uuid,timestamptz)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw30_ride_projection:anon:EXECUTE expected false', 'taw30_ride_projection(uuid,uuid,timestamptz)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw30_ride_projection:authenticated:EXECUTE expected false', 'taw30_ride_projection(uuid,uuid,timestamptz)', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw30_ride_projection:service_role:EXECUTE expected false', 'taw30_ride_projection(uuid,uuid,timestamptz)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw30_ride_projection:owner:EXECUTE expected true', 'taw30_ride_projection(uuid,uuid,timestamptz)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw30_open_at:PUBLIC:EXECUTE expected false', 'taw30_open_at(uuid,timestamptz)', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw30_open_at:anon:EXECUTE expected false', 'taw30_open_at(uuid,timestamptz)', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw30_open_at:authenticated:EXECUTE expected false', 'taw30_open_at(uuid,timestamptz)', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw30_open_at:service_role:EXECUTE expected false', 'taw30_open_at(uuid,timestamptz)', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw30_open_at:owner:EXECUTE expected true', 'taw30_open_at(uuid,timestamptz)', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw30_test_pause:PUBLIC:EXECUTE expected false', 'taw30_test_pause()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw30_test_pause:anon:EXECUTE expected false', 'taw30_test_pause()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw30_test_pause:authenticated:EXECUTE expected false', 'taw30_test_pause()', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw30_test_pause:service_role:EXECUTE expected false', 'taw30_test_pause()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw30_test_pause:owner:EXECUTE expected true', 'taw30_test_pause()', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:extend_weekday_series:PUBLIC:EXECUTE expected false', 'extend_weekday_series()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:extend_weekday_series:anon:EXECUTE expected false', 'extend_weekday_series()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:extend_weekday_series:authenticated:EXECUTE expected false', 'extend_weekday_series()', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:extend_weekday_series:service_role:EXECUTE expected false', 'extend_weekday_series()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:extend_weekday_series:owner:EXECUTE expected true', 'extend_weekday_series()', 'function', 'owner', 'EXECUTE', null, true),
  ('cell:taw29_new_share_code:PUBLIC:EXECUTE expected false', 'taw29_new_share_code()', 'function', 'PUBLIC', 'EXECUTE', null, false),
  ('cell:taw29_new_share_code:anon:EXECUTE expected false', 'taw29_new_share_code()', 'function', 'anon', 'EXECUTE', null, false),
  ('cell:taw29_new_share_code:authenticated:EXECUTE expected false', 'taw29_new_share_code()', 'function', 'authenticated', 'EXECUTE', null, false),
  ('cell:taw29_new_share_code:service_role:EXECUTE expected false', 'taw29_new_share_code()', 'function', 'service_role', 'EXECUTE', null, false),
  ('cell:taw29_new_share_code:owner:EXECUTE expected true', 'taw29_new_share_code()', 'function', 'owner', 'EXECUTE', null, true)
) v(description, object_name, kind, role_name, privilege, column_name, allowed);
-- END GENERATED PRIVILEGES

create function pg_temp.contract_state() returns jsonb language sql stable as $$
  select jsonb_build_array(
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.seat_requests r),
    (select jsonb_agg(to_jsonb(h) order by h.id) from public.seat_holds h),
    (select jsonb_agg(to_jsonb(c) order by c.id) from public.cancellations c),
    (select jsonb_agg(to_jsonb(r) order by r.id) from public.rides r),
    (select jsonb_agg(to_jsonb(s) order by s.id) from public.ride_series s),
    (select jsonb_agg(to_jsonb(e) order by e.id) from public.pilot_events e),
    (select jsonb_agg(to_jsonb(a) order by a.user_id) from public.accounts a));
$$;

-- Test the call under the actual database role. Inspect state as owner
-- before rolling back a successful probe so even unexpected writes are visible.
create function pg_temp.probe(description text, role_name text, invocation text,
  caller uuid default null, expected_state text default '42501',
  expected_message text default null, expected_result jsonb default null,
  exact_result boolean default false, unchanged boolean default true)
returns text language plpgsql as $$
declare
  before_state jsonb;
  observed_state text := '00000';
  observed_message text;
  result jsonb;
  state_unchanged boolean := true;
  passed boolean;
begin
  if unchanged then
    before_state := pg_temp.contract_state();
  end if;

  begin
    perform set_config('request.jwt.claims',
      case when caller is null then '{}' else
        jsonb_build_object('sub', caller, 'role', 'authenticated')::text end, true);
    if role_name <> 'owner' then
      execute format('set local role %I',
        case when role_name = 'PUBLIC' then 'taw30_public_probe' else role_name end);
    end if;
    if expected_result is null then
      execute 'select ' || invocation;
    else
      execute 'select to_jsonb(' || invocation || ')' into result;
    end if;
    reset role;
    if unchanged then
      state_unchanged := pg_temp.contract_state() is not distinct from before_state;
    end if;
    raise exception using errcode = 'PZ001', message = 'roll back successful probe';
  exception
    when sqlstate 'PZ001' then null;
    when others then
      get stacked diagnostics observed_state = returned_sqlstate, observed_message = message_text;
  end;

  passed := state_unchanged and observed_state = expected_state
    and (expected_message is null or observed_message is not distinct from expected_message)
    and (expected_result is null or case when exact_result then result = expected_result
      else result @> expected_result end);
  return ok(coalesce(passed, false), description) ||
    case when passed is true then '' else E'\n' || diag(format(
      'expected state %s (%s), result %s, unchanged %s; got state %s (%s), result %s, unchanged %s',
      expected_state, expected_message, expected_result, unchanged,
      observed_state, observed_message, result, state_unchanged)) end;
end
$$;

create function pg_temp.fixture_id(number integer) returns uuid language sql immutable as $$
  select ('a3000000-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid;
$$;

-- 1 = driver, 2 = verified rider, 3 = verified with incomplete profile,
-- 4 = completed but unverified, 5 = neither verified nor completed.
insert into auth.users(id) select pg_temp.fixture_id(n) from generate_series(1, 5) n;
insert into public.communities(id, name) values (pg_temp.fixture_id(10), 'TAW-30 privileges');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-privileges-v1', true), ('privacy', 'taw30-privileges-v1', true);

do $$
declare
  n integer;
begin
  for n in select unnest(array[1, 2, 3, 4]) loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fixture_id(n),
      'role', 'authenticated')::text, true);
    perform public.complete_profile(case when n = 1 then 'Driver' else 'Rider' end, 'Fixture',
      pg_temp.fixture_id(10), case when n = 1 then 'car_owner' else 'rider' end, true,
      'taw30-privileges-v1', 'taw30-privileges-v1');
    if n = 1 then
      perform public.submit_car(pg_temp.fixture_id(11), null, 'Fixture', null, 'Car',
        (select id from public.car_types where code = 'other'), 2020, 'ب131');
      perform public.review_item(pg_temp.fixture_id(1), 'car_owner', 1, 'approved', null);
    end if;
  end loop;
end
$$;
set local "request.jwt.claims" = '{}';

update public.accounts set phone_e164 = '+20100000030' || right(user_id::text, 1), phone_verified = true
where user_id in (pg_temp.fixture_id(1), pg_temp.fixture_id(2), pg_temp.fixture_id(3));
update public.accounts set profile_completed_at = null where user_id = pg_temp.fixture_id(3);

insert into public.places(id, name) values
  (pg_temp.fixture_id(12), 'TAW-30 privileges A'), (pg_temp.fixture_id(13), 'TAW-30 privileges B');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.fixture_id(14), pg_temp.fixture_id(12), pg_temp.fixture_id(13), 30);

-- Keep a missing weekday within the job window and every other eligible
-- weekday present. The once rides serve the client and expiry probes.
create temporary table fixture_days on commit drop as
select d, (d - (now() at time zone 'Africa/Cairo')::date) as day_offset
from (
  select (now() at time zone 'Africa/Cairo')::date + n as d
  from generate_series(2, public.ride_window_days() - 1) n
) days
where extract(dow from d) between 0 and 4;

insert into public.ride_series(id, owner_id, request_id, route_id, direction,
  first_date, departure_time, flex_minutes, seats_offered, repeat,
  published_ride_id, published_ride_count)
select pg_temp.fixture_id(series), pg_temp.fixture_id(1), pg_temp.fixture_id(series + 10),
  pg_temp.fixture_id(14), 'a_to_b', first_date, '07:00', 0, 2, repeat,
  pg_temp.fixture_id(anchor), 1
from (values
  (20, (now() at time zone 'Africa/Cairo')::date + 1, 'once', 40),
  (21, (now() at time zone 'Africa/Cairo')::date - 1, 'once', 41),
  (22, (select min(d) from fixture_days), 'weekdays',
    (select 100 + min(day_offset) from fixture_days))
) v(series, first_date, repeat, anchor);

insert into public.rides(id, series_id, owner_id, route_id, direction,
  ride_date, departs_at, seats_offered, seats_taken, share_code)
select pg_temp.fixture_id(ride), pg_temp.fixture_id(series), pg_temp.fixture_id(1),
  pg_temp.fixture_id(14), 'a_to_b', d, (d + time '07:00') at time zone 'Africa/Cairo',
  2, taken, 'A3' || lpad(ride::text, 6, '0')
from (
  select 40 as ride, 20 as series, (now() at time zone 'Africa/Cairo')::date + 1 as d, 0 as taken
  union all
  select 41, 21, (now() at time zone 'Africa/Cairo')::date - 1, 0
  union all
  select 100 + day_offset, 22, d,
    (d = (select min(d) from fixture_days))::integer
  from fixture_days where d < (select max(d) from fixture_days)
) fixture_rides;
set constraints all immediate;

insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, expired_cause, created_at, decided_at, closed_at, closed_by_side)
select pg_temp.fixture_id(n), pg_temp.fixture_id(rider), pg_temp.fixture_id(n + 20),
  pg_temp.fixture_id(series), pg_temp.fixture_id(ride), 1, status, cause, created_at,
  decided_at, closed_at, closed_by_side
from (values
  (50, 2, 20, 40, 'pending', null, now() - interval '2 hours', null::timestamptz, null::timestamptz, null),
  (51, 2, 22, (select 100 + min(day_offset) from fixture_days), 'accepted', null, now() - interval '2 hours', now() - interval '1 hour', null, null),
  (52, 2, 21, 41, 'pending', null, now() - interval '3 days', null, null, null),
  (53, 3, 20, 40, 'withdrawn', null, now() - interval '2 hours', null, now() - interval '1 hour', 'rider'),
  (54, 4, 21, 41, 'expired', 'departed', now() - interval '3 days', null,
    (select departs_at from public.rides where id = pg_temp.fixture_id(41)), 'system'),
  (55, 2, 20, 40, 'declined', null, now() - interval '2 hours', now() - interval '1 hour',
    now() - interval '1 hour', 'owner'),
  (56, 2, 20, 40, 'cancelled', null, now() - interval '2 hours', now() - interval '1 hour',
    now() - interval '30 minutes', 'rider')
) v(n, rider, series, ride, status, cause, created_at, decided_at, closed_at, closed_by_side);

insert into public.seat_holds(id, request_id, ride_id, seats, created_at)
values (pg_temp.fixture_id(57), pg_temp.fixture_id(51), (select pg_temp.fixture_id(100 + min(day_offset)) from fixture_days), 1,
  now() - interval '1 hour');

insert into public.cancellations(id, action_id, actor_id, actor_side, series_id, ride_id,
  request_id, scope, reason, created_at)
values (pg_temp.fixture_id(58), pg_temp.fixture_id(60), pg_temp.fixture_id(2), 'rider',
  pg_temp.fixture_id(20), pg_temp.fixture_id(40), pg_temp.fixture_id(56), 'one_day',
  'change_of_plans', now() - interval '30 minutes');

insert into public.seat_holds(id, request_id, ride_id, seats, status, cancellation_id, cancelled_at, created_at)
values (pg_temp.fixture_id(59), pg_temp.fixture_id(56), pg_temp.fixture_id(40), 1, 'cancelled',
  pg_temp.fixture_id(58), now() - interval '30 minutes', now() - interval '1 hour');

-- The migration's definers are always owned by the database owner.
select ok(checks.passed, checks.description)
from (values
  ('public.can_request()',
    'privileges:metadata:can_request:definer function is SECURITY DEFINER',
    'privileges:metadata:can_request:search-path search path has only the empty setting',
    'privileges:metadata:can_request:owner function belongs to the database owner'),
  ('public.request_seat(uuid,uuid,integer,text,text)',
    'privileges:metadata:request_seat:definer function is SECURITY DEFINER',
    'privileges:metadata:request_seat:search-path search path has only the empty setting',
    'privileges:metadata:request_seat:owner function belongs to the database owner'),
  ('public.withdraw_request(uuid)',
    'privileges:metadata:withdraw_request:definer function is SECURITY DEFINER',
    'privileges:metadata:withdraw_request:search-path search path has only the empty setting',
    'privileges:metadata:withdraw_request:owner function belongs to the database owner'),
  ('public.decide_request(uuid,text)',
    'privileges:metadata:decide_request:definer function is SECURITY DEFINER',
    'privileges:metadata:decide_request:search-path search path has only the empty setting',
    'privileges:metadata:decide_request:owner function belongs to the database owner'),
  ('public.cancel_my_seat(uuid,text)',
    'privileges:metadata:cancel_my_seat:definer function is SECURITY DEFINER',
    'privileges:metadata:cancel_my_seat:search-path search path has only the empty setting',
    'privileges:metadata:cancel_my_seat:owner function belongs to the database owner'),
  ('public.cancel_my_ride(uuid,text,uuid[],text)',
    'privileges:metadata:cancel_my_ride:definer function is SECURITY DEFINER',
    'privileges:metadata:cancel_my_ride:search-path search path has only the empty setting',
    'privileges:metadata:cancel_my_ride:owner function belongs to the database owner'),
  ('public.get_my_ride_status(uuid)',
    'privileges:metadata:get_my_ride_status:definer function is SECURITY DEFINER',
    'privileges:metadata:get_my_ride_status:search-path search path has only the empty setting',
    'privileges:metadata:get_my_ride_status:owner function belongs to the database owner'),
  ('public.list_ride_requests(uuid)',
    'privileges:metadata:list_ride_requests:definer function is SECURITY DEFINER',
    'privileges:metadata:list_ride_requests:search-path search path has only the empty setting',
    'privileges:metadata:list_ride_requests:owner function belongs to the database owner'),
  ('public.get_seat_request(uuid)',
    'privileges:metadata:get_seat_request:definer function is SECURITY DEFINER',
    'privileges:metadata:get_seat_request:search-path search path has only the empty setting',
    'privileges:metadata:get_seat_request:owner function belongs to the database owner'),
  ('public.list_my_trips(text,timestamptz,text,integer)',
    'privileges:metadata:list_my_trips:definer function is SECURITY DEFINER',
    'privileges:metadata:list_my_trips:search-path search path has only the empty setting',
    'privileges:metadata:list_my_trips:owner function belongs to the database owner'),
  ('public.get_request_by_client_id(uuid)',
    'privileges:metadata:get_request_by_client_id:definer function is SECURITY DEFINER',
    'privileges:metadata:get_request_by_client_id:search-path search path has only the empty setting',
    'privileges:metadata:get_request_by_client_id:owner function belongs to the database owner'),
  ('public.list_my_series()',
    'privileges:metadata:list_my_series:definer function is SECURITY DEFINER',
    'privileges:metadata:list_my_series:search-path search path has only the empty setting',
    'privileges:metadata:list_my_series:owner function belongs to the database owner'),
  ('public.expire_seat_requests()',
    'privileges:metadata:expire_seat_requests:definer function is SECURITY DEFINER',
    'privileges:metadata:expire_seat_requests:search-path search path has only the empty setting',
    'privileges:metadata:expire_seat_requests:owner function belongs to the database owner'),
  ('public.request_limits()',
    'privileges:metadata:request_limits:definer function is SECURITY DEFINER',
    'privileges:metadata:request_limits:search-path search path has only the empty setting',
    'privileges:metadata:request_limits:owner function belongs to the database owner'),
  ('public.taw30_request_state(uuid,timestamptz)',
    'privileges:metadata:taw30_request_state:definer function is SECURITY DEFINER',
    'privileges:metadata:taw30_request_state:search-path search path has only the empty setting',
    'privileges:metadata:taw30_request_state:owner function belongs to the database owner'),
  ('public.taw30_request_view(uuid,uuid,timestamptz)',
    'privileges:metadata:taw30_request_view:definer function is SECURITY DEFINER',
    'privileges:metadata:taw30_request_view:search-path search path has only the empty setting',
    'privileges:metadata:taw30_request_view:owner function belongs to the database owner'),
  ('public.taw30_person_view(uuid)',
    'privileges:metadata:taw30_person_view:definer function is SECURITY DEFINER',
    'privileges:metadata:taw30_person_view:search-path search path has only the empty setting',
    'privileges:metadata:taw30_person_view:owner function belongs to the database owner'),
  ('public.taw30_ride_projection(uuid,uuid,timestamptz)',
    'privileges:metadata:taw30_ride_projection:definer function is SECURITY DEFINER',
    'privileges:metadata:taw30_ride_projection:search-path search path has only the empty setting',
    'privileges:metadata:taw30_ride_projection:owner function belongs to the database owner'),
  ('public.taw30_open_at(uuid,timestamptz)',
    'privileges:metadata:taw30_open_at:definer function is SECURITY DEFINER',
    'privileges:metadata:taw30_open_at:search-path search path has only the empty setting',
    'privileges:metadata:taw30_open_at:owner function belongs to the database owner'),
  ('public.taw30_test_pause()',
    'privileges:metadata:taw30_test_pause:definer function is SECURITY DEFINER',
    'privileges:metadata:taw30_test_pause:search-path search path has only the empty setting',
    'privileges:metadata:taw30_test_pause:owner function belongs to the database owner'),
  ('public.extend_weekday_series()',
    'privileges:metadata:extend_weekday_series:definer function is SECURITY DEFINER',
    'privileges:metadata:extend_weekday_series:search-path search path has only the empty setting',
    'privileges:metadata:extend_weekday_series:owner function belongs to the database owner'),
  ('public.taw29_new_share_code()',
    'privileges:metadata:taw29_new_share_code:definer function is SECURITY DEFINER',
    'privileges:metadata:taw29_new_share_code:search-path search path has only the empty setting',
    'privileges:metadata:taw29_new_share_code:owner function belongs to the database owner')
) v(signature, definer_id, search_path_id, owner_id)
left join pg_proc p on p.oid = to_regprocedure(v.signature)
cross join pg_database db
cross join lateral (values
  (v.definer_id, p.prosecdef is true),
  (v.search_path_id, p.proconfig is not distinct from array['search_path=""']),
  (v.owner_id, p.proowner is not distinct from db.datdba)
) checks(description, passed)
where db.datname = current_database();

-- Include the inherited stable functions named in spec 4.
select is(p.provolatile::text, v.volatility, v.description)
from (values
  ('privileges:metadata:can_request:volatility function is stable',
    'public.can_request()', 's'),
  ('privileges:metadata:request_seat:volatility function is volatile',
    'public.request_seat(uuid,uuid,integer,text,text)', 'v'),
  ('privileges:metadata:withdraw_request:volatility function is volatile',
    'public.withdraw_request(uuid)', 'v'),
  ('privileges:metadata:decide_request:volatility function is volatile',
    'public.decide_request(uuid,text)', 'v'),
  ('privileges:metadata:cancel_my_seat:volatility function is volatile',
    'public.cancel_my_seat(uuid,text)', 'v'),
  ('privileges:metadata:cancel_my_ride:volatility function is volatile',
    'public.cancel_my_ride(uuid,text,uuid[],text)', 'v'),
  ('privileges:metadata:get_my_ride_status:volatility function is stable',
    'public.get_my_ride_status(uuid)', 's'),
  ('privileges:metadata:list_ride_requests:volatility function is stable',
    'public.list_ride_requests(uuid)', 's'),
  ('privileges:metadata:get_seat_request:volatility function is stable',
    'public.get_seat_request(uuid)', 's'),
  ('privileges:metadata:list_my_trips:volatility function is stable',
    'public.list_my_trips(text,timestamptz,text,integer)', 's'),
  ('privileges:metadata:get_request_by_client_id:volatility function is stable',
    'public.get_request_by_client_id(uuid)', 's'),
  ('privileges:metadata:list_my_series:volatility function is stable',
    'public.list_my_series()', 's'),
  ('privileges:metadata:expire_seat_requests:volatility function is volatile',
    'public.expire_seat_requests()', 'v'),
  ('privileges:metadata:request_limits:volatility function is immutable',
    'public.request_limits()', 'i'),
  ('privileges:metadata:taw30_request_state:volatility function is stable',
    'public.taw30_request_state(uuid,timestamptz)', 's'),
  ('privileges:metadata:taw30_request_view:volatility function is stable',
    'public.taw30_request_view(uuid,uuid,timestamptz)', 's'),
  ('privileges:metadata:taw30_person_view:volatility function is stable',
    'public.taw30_person_view(uuid)', 's'),
  ('privileges:metadata:taw30_ride_projection:volatility function is stable',
    'public.taw30_ride_projection(uuid,uuid,timestamptz)', 's'),
  ('privileges:metadata:taw30_open_at:volatility function is stable',
    'public.taw30_open_at(uuid,timestamptz)', 's'),
  ('privileges:metadata:extend_weekday_series:volatility function is volatile',
    'public.extend_weekday_series()', 'v'),
  ('privileges:metadata:taw29_new_share_code:volatility function is volatile',
    'public.taw29_new_share_code()', 'v'),
  ('privileges:metadata:taw29_ride_offerable:volatility function is stable',
    'public.taw29_ride_offerable(uuid,integer)', 's'),
  ('privileges:metadata:taw29_post_eligible:volatility function is stable',
    'public.taw29_post_eligible(uuid)', 's'),
  ('privileges:metadata:can_request_rides:volatility function is stable',
    'public.can_request_rides()', 's'),
  ('privileges:metadata:is_phone_verified:volatility function is stable',
    'public.is_phone_verified()', 's')
) v(description, signature, volatility)
left join pg_proc p on p.oid = to_regprocedure(v.signature);

-- Calls in the denial matrix use valid arguments and existing fixture ids.
-- Role and JWT claims are set separately so a forged claim never changes role.
create temporary table privilege_calls on commit drop as
select * from (values
  ('can_request', $call$public.can_request()$call$, pg_temp.fixture_id(2)),
  ('request_seat', format($call$public.request_seat(%L::uuid, %L::uuid, 1, null, null)$call$,
    pg_temp.fixture_id(90), (select pg_temp.fixture_id(100 + day_offset) from fixture_days order by d offset 1 limit 1)), pg_temp.fixture_id(2)),
  ('withdraw_request', format($call$public.withdraw_request(%L::uuid)$call$,
    pg_temp.fixture_id(50)), pg_temp.fixture_id(2)),
  ('decide_request', format($call$public.decide_request(%L::uuid, 'accept')$call$,
    pg_temp.fixture_id(50)), pg_temp.fixture_id(1)),
  ('cancel_my_seat', format($call$public.cancel_my_seat(%L::uuid, 'change_of_plans')$call$,
    pg_temp.fixture_id(51)), pg_temp.fixture_id(2)),
  ('cancel_my_ride', format($call$public.cancel_my_ride(%L::uuid, 'all', null, 'change_of_plans')$call$,
    pg_temp.fixture_id(20)), pg_temp.fixture_id(1)),
  ('get_my_ride_status', format($call$public.get_my_ride_status(%L::uuid)$call$,
    pg_temp.fixture_id(40)), pg_temp.fixture_id(2)),
  ('list_ride_requests', format($call$public.list_ride_requests(%L::uuid)$call$,
    pg_temp.fixture_id(40)), pg_temp.fixture_id(1)),
  ('get_seat_request', format($call$public.get_seat_request(%L::uuid)$call$,
    pg_temp.fixture_id(50)), pg_temp.fixture_id(2)),
  ('list_my_trips', $call$public.list_my_trips('upcoming', null, null, 50)$call$, pg_temp.fixture_id(2)),
  ('get_request_by_client_id', format($call$public.get_request_by_client_id(%L::uuid)$call$,
    pg_temp.fixture_id(70)), pg_temp.fixture_id(2)),
  ('list_my_series', $call$public.list_my_series()$call$, pg_temp.fixture_id(1)),
  ('expire_seat_requests', $call$public.expire_seat_requests()$call$, null),
  ('request_limits', $call$public.request_limits()$call$, null),
  ('taw30_request_state', format($call$public.taw30_request_state(%L::uuid, now())$call$,
    pg_temp.fixture_id(50)), null),
  ('taw30_request_view', format($call$public.taw30_request_view(%L::uuid, %L::uuid, now())$call$,
    pg_temp.fixture_id(50), pg_temp.fixture_id(2)), null),
  ('taw30_person_view', format($call$public.taw30_person_view(%L::uuid)$call$,
    pg_temp.fixture_id(2)), null),
  ('taw30_ride_projection', format($call$public.taw30_ride_projection(%L::uuid, %L::uuid, now())$call$,
    pg_temp.fixture_id(40), pg_temp.fixture_id(2)), null),
  ('taw30_open_at', format($call$public.taw30_open_at(%L::uuid, now())$call$,
    pg_temp.fixture_id(50)), null),
  ('taw30_test_pause', $call$public.taw30_test_pause()$call$, null),
  ('extend_weekday_series', $call$public.extend_weekday_series()$call$, null),
  ('taw29_new_share_code', $call$public.taw29_new_share_code()$call$, null)
) v(function_name, invocation, caller);

select pg_temp.probe(v.description, v.role_name, c.invocation, case when v.forged then c.caller end)
from (values
  ('grant:can_request:PUBLIC:execute execution is denied without a change to contract tables', 'can_request', 'PUBLIC', false),
  ('grant:can_request:anon:execute execution is denied without a change to contract tables', 'can_request', 'anon', false),
  ('grant:can_request:service_role:execute execution is denied without a change to contract tables', 'can_request', 'service_role', false),
  ('bypass:can_request:service_role:execute execution is denied without a change to contract tables', 'can_request', 'service_role', false),
  ('bypass:can_request:service_role:execute-forged forged authenticated claims cannot execute or write', 'can_request', 'service_role', true),
  ('grant:request_seat:PUBLIC:execute execution is denied without a change to contract tables', 'request_seat', 'PUBLIC', false),
  ('grant:request_seat:anon:execute execution is denied without a change to contract tables', 'request_seat', 'anon', false),
  ('grant:request_seat:service_role:execute execution is denied without a change to contract tables', 'request_seat', 'service_role', false),
  ('bypass:request_seat:service_role:execute execution is denied without a change to contract tables', 'request_seat', 'service_role', false),
  ('bypass:request_seat:service_role:execute-forged forged authenticated claims cannot execute or write', 'request_seat', 'service_role', true),
  ('grant:withdraw_request:PUBLIC:execute execution is denied without a change to contract tables', 'withdraw_request', 'PUBLIC', false),
  ('grant:withdraw_request:anon:execute execution is denied without a change to contract tables', 'withdraw_request', 'anon', false),
  ('grant:withdraw_request:service_role:execute execution is denied without a change to contract tables', 'withdraw_request', 'service_role', false),
  ('bypass:withdraw_request:service_role:execute execution is denied without a change to contract tables', 'withdraw_request', 'service_role', false),
  ('bypass:withdraw_request:service_role:execute-forged forged authenticated claims cannot execute or write', 'withdraw_request', 'service_role', true),
  ('grant:decide_request:PUBLIC:execute execution is denied without a change to contract tables', 'decide_request', 'PUBLIC', false),
  ('grant:decide_request:anon:execute execution is denied without a change to contract tables', 'decide_request', 'anon', false),
  ('grant:decide_request:service_role:execute execution is denied without a change to contract tables', 'decide_request', 'service_role', false),
  ('bypass:decide_request:service_role:execute execution is denied without a change to contract tables', 'decide_request', 'service_role', false),
  ('bypass:decide_request:service_role:execute-forged forged authenticated claims cannot execute or write', 'decide_request', 'service_role', true),
  ('grant:cancel_my_seat:PUBLIC:execute execution is denied without a change to contract tables', 'cancel_my_seat', 'PUBLIC', false),
  ('grant:cancel_my_seat:anon:execute execution is denied without a change to contract tables', 'cancel_my_seat', 'anon', false),
  ('grant:cancel_my_seat:service_role:execute execution is denied without a change to contract tables', 'cancel_my_seat', 'service_role', false),
  ('bypass:cancel_my_seat:service_role:execute execution is denied without a change to contract tables', 'cancel_my_seat', 'service_role', false),
  ('bypass:cancel_my_seat:service_role:execute-forged forged authenticated claims cannot execute or write', 'cancel_my_seat', 'service_role', true),
  ('grant:cancel_my_ride:PUBLIC:execute execution is denied without a change to contract tables', 'cancel_my_ride', 'PUBLIC', false),
  ('grant:cancel_my_ride:anon:execute execution is denied without a change to contract tables', 'cancel_my_ride', 'anon', false),
  ('grant:cancel_my_ride:service_role:execute execution is denied without a change to contract tables', 'cancel_my_ride', 'service_role', false),
  ('bypass:cancel_my_ride:service_role:execute execution is denied without a change to contract tables', 'cancel_my_ride', 'service_role', false),
  ('bypass:cancel_my_ride:service_role:execute-forged forged authenticated claims cannot execute or write', 'cancel_my_ride', 'service_role', true),
  ('grant:get_my_ride_status:PUBLIC:execute execution is denied without a change to contract tables', 'get_my_ride_status', 'PUBLIC', false),
  ('grant:get_my_ride_status:anon:execute execution is denied without a change to contract tables', 'get_my_ride_status', 'anon', false),
  ('grant:get_my_ride_status:service_role:execute execution is denied without a change to contract tables', 'get_my_ride_status', 'service_role', false),
  ('bypass:get_my_ride_status:service_role:execute execution is denied without a change to contract tables', 'get_my_ride_status', 'service_role', false),
  ('bypass:get_my_ride_status:service_role:execute-forged forged authenticated claims cannot execute or write', 'get_my_ride_status', 'service_role', true),
  ('grant:list_ride_requests:PUBLIC:execute execution is denied without a change to contract tables', 'list_ride_requests', 'PUBLIC', false),
  ('grant:list_ride_requests:anon:execute execution is denied without a change to contract tables', 'list_ride_requests', 'anon', false),
  ('grant:list_ride_requests:service_role:execute execution is denied without a change to contract tables', 'list_ride_requests', 'service_role', false),
  ('bypass:list_ride_requests:service_role:execute execution is denied without a change to contract tables', 'list_ride_requests', 'service_role', false),
  ('bypass:list_ride_requests:service_role:execute-forged forged authenticated claims cannot execute or write', 'list_ride_requests', 'service_role', true),
  ('grant:get_seat_request:PUBLIC:execute execution is denied without a change to contract tables', 'get_seat_request', 'PUBLIC', false),
  ('grant:get_seat_request:anon:execute execution is denied without a change to contract tables', 'get_seat_request', 'anon', false),
  ('grant:get_seat_request:service_role:execute execution is denied without a change to contract tables', 'get_seat_request', 'service_role', false),
  ('bypass:get_seat_request:service_role:execute execution is denied without a change to contract tables', 'get_seat_request', 'service_role', false),
  ('bypass:get_seat_request:service_role:execute-forged forged authenticated claims cannot execute or write', 'get_seat_request', 'service_role', true),
  ('grant:list_my_trips:PUBLIC:execute execution is denied without a change to contract tables', 'list_my_trips', 'PUBLIC', false),
  ('grant:list_my_trips:anon:execute execution is denied without a change to contract tables', 'list_my_trips', 'anon', false),
  ('grant:list_my_trips:service_role:execute execution is denied without a change to contract tables', 'list_my_trips', 'service_role', false),
  ('bypass:list_my_trips:service_role:execute execution is denied without a change to contract tables', 'list_my_trips', 'service_role', false),
  ('bypass:list_my_trips:service_role:execute-forged forged authenticated claims cannot execute or write', 'list_my_trips', 'service_role', true),
  ('grant:get_request_by_client_id:PUBLIC:execute execution is denied without a change to contract tables', 'get_request_by_client_id', 'PUBLIC', false),
  ('grant:get_request_by_client_id:anon:execute execution is denied without a change to contract tables', 'get_request_by_client_id', 'anon', false),
  ('grant:get_request_by_client_id:service_role:execute execution is denied without a change to contract tables', 'get_request_by_client_id', 'service_role', false),
  ('bypass:get_request_by_client_id:service_role:execute execution is denied without a change to contract tables', 'get_request_by_client_id', 'service_role', false),
  ('bypass:get_request_by_client_id:service_role:execute-forged forged authenticated claims cannot execute or write', 'get_request_by_client_id', 'service_role', true),
  ('grant:list_my_series:PUBLIC:execute execution is denied without a change to contract tables', 'list_my_series', 'PUBLIC', false),
  ('grant:list_my_series:anon:execute execution is denied without a change to contract tables', 'list_my_series', 'anon', false),
  ('grant:list_my_series:service_role:execute execution is denied without a change to contract tables', 'list_my_series', 'service_role', false),
  ('bypass:list_my_series:service_role:execute execution is denied without a change to contract tables', 'list_my_series', 'service_role', false),
  ('bypass:list_my_series:service_role:execute-forged forged authenticated claims cannot execute or write', 'list_my_series', 'service_role', true),
  ('grant:expire_seat_requests:PUBLIC:execute execution is denied without a change to contract tables', 'expire_seat_requests', 'PUBLIC', false),
  ('grant:expire_seat_requests:anon:execute execution is denied without a change to contract tables', 'expire_seat_requests', 'anon', false),
  ('grant:expire_seat_requests:authenticated:execute execution is denied without a change to contract tables', 'expire_seat_requests', 'authenticated', false),
  ('grant:expire_seat_requests:service_role:execute execution is denied without a change to contract tables', 'expire_seat_requests', 'service_role', false),
  ('grant:request_limits:PUBLIC:execute execution is denied without a change to contract tables', 'request_limits', 'PUBLIC', false),
  ('grant:request_limits:anon:execute execution is denied without a change to contract tables', 'request_limits', 'anon', false),
  ('grant:request_limits:authenticated:execute execution is denied without a change to contract tables', 'request_limits', 'authenticated', false),
  ('grant:request_limits:service_role:execute execution is denied without a change to contract tables', 'request_limits', 'service_role', false),
  ('grant:taw30_request_state:PUBLIC:execute execution is denied without a change to contract tables', 'taw30_request_state', 'PUBLIC', false),
  ('grant:taw30_request_state:anon:execute execution is denied without a change to contract tables', 'taw30_request_state', 'anon', false),
  ('grant:taw30_request_state:authenticated:execute execution is denied without a change to contract tables', 'taw30_request_state', 'authenticated', false),
  ('grant:taw30_request_state:service_role:execute execution is denied without a change to contract tables', 'taw30_request_state', 'service_role', false),
  ('grant:taw30_request_view:PUBLIC:execute execution is denied without a change to contract tables', 'taw30_request_view', 'PUBLIC', false),
  ('grant:taw30_request_view:anon:execute execution is denied without a change to contract tables', 'taw30_request_view', 'anon', false),
  ('grant:taw30_request_view:authenticated:execute execution is denied without a change to contract tables', 'taw30_request_view', 'authenticated', false),
  ('grant:taw30_request_view:service_role:execute execution is denied without a change to contract tables', 'taw30_request_view', 'service_role', false),
  ('grant:taw30_person_view:PUBLIC:execute execution is denied without a change to contract tables', 'taw30_person_view', 'PUBLIC', false),
  ('grant:taw30_person_view:anon:execute execution is denied without a change to contract tables', 'taw30_person_view', 'anon', false),
  ('grant:taw30_person_view:authenticated:execute execution is denied without a change to contract tables', 'taw30_person_view', 'authenticated', false),
  ('grant:taw30_person_view:service_role:execute execution is denied without a change to contract tables', 'taw30_person_view', 'service_role', false),
  ('grant:taw30_ride_projection:PUBLIC:execute execution is denied without a change to contract tables', 'taw30_ride_projection', 'PUBLIC', false),
  ('grant:taw30_ride_projection:anon:execute execution is denied without a change to contract tables', 'taw30_ride_projection', 'anon', false),
  ('grant:taw30_ride_projection:authenticated:execute execution is denied without a change to contract tables', 'taw30_ride_projection', 'authenticated', false),
  ('grant:taw30_ride_projection:service_role:execute execution is denied without a change to contract tables', 'taw30_ride_projection', 'service_role', false),
  ('grant:taw30_open_at:PUBLIC:execute execution is denied without a change to contract tables', 'taw30_open_at', 'PUBLIC', false),
  ('grant:taw30_open_at:anon:execute execution is denied without a change to contract tables', 'taw30_open_at', 'anon', false),
  ('grant:taw30_open_at:authenticated:execute execution is denied without a change to contract tables', 'taw30_open_at', 'authenticated', false),
  ('grant:taw30_open_at:service_role:execute execution is denied without a change to contract tables', 'taw30_open_at', 'service_role', false),
  ('grant:taw30_test_pause:PUBLIC:execute execution is denied without a change to contract tables', 'taw30_test_pause', 'PUBLIC', false),
  ('grant:taw30_test_pause:anon:execute execution is denied without a change to contract tables', 'taw30_test_pause', 'anon', false),
  ('grant:taw30_test_pause:authenticated:execute execution is denied without a change to contract tables', 'taw30_test_pause', 'authenticated', false),
  ('grant:taw30_test_pause:service_role:execute execution is denied without a change to contract tables', 'taw30_test_pause', 'service_role', false),
  ('grant:extend_weekday_series:PUBLIC:execute execution is denied without a change to contract tables', 'extend_weekday_series', 'PUBLIC', false),
  ('grant:extend_weekday_series:anon:execute execution is denied without a change to contract tables', 'extend_weekday_series', 'anon', false),
  ('grant:extend_weekday_series:authenticated:execute execution is denied without a change to contract tables', 'extend_weekday_series', 'authenticated', false),
  ('grant:extend_weekday_series:service_role:execute execution is denied without a change to contract tables', 'extend_weekday_series', 'service_role', false),
  ('grant:taw29_new_share_code:PUBLIC:execute execution is denied without a change to contract tables', 'taw29_new_share_code', 'PUBLIC', false),
  ('grant:taw29_new_share_code:anon:execute execution is denied without a change to contract tables', 'taw29_new_share_code', 'anon', false),
  ('grant:taw29_new_share_code:authenticated:execute execution is denied without a change to contract tables', 'taw29_new_share_code', 'authenticated', false),
  ('grant:taw29_new_share_code:service_role:execute execution is denied without a change to contract tables', 'taw29_new_share_code', 'service_role', false)
) v(description, function_name, role_name, forged)
join privilege_calls c using (function_name);

-- The owner has EXECUTE, but a client entry point still requires a caller.
select pg_temp.probe(v.description, 'owner', c.invocation, expected_state => v.state,
  expected_message => v.message, expected_result => v.result, exact_result => true)
from (values
  ('privileges:owner:can_request:no-caller database owner has no JWT caller',
    'can_request', '00000', null, '"phone_unverified"'::jsonb),
  ('privileges:owner:request_seat:no-caller database owner has no JWT caller',
    'request_seat', 'P0001', 'not_authenticated', null),
  ('privileges:owner:withdraw_request:no-caller database owner has no JWT caller',
    'withdraw_request', 'P0001', 'not_authenticated', null),
  ('privileges:owner:decide_request:no-caller database owner has no JWT caller',
    'decide_request', 'P0001', 'not_authenticated', null),
  ('privileges:owner:cancel_my_seat:no-caller database owner has no JWT caller',
    'cancel_my_seat', 'P0001', 'not_authenticated', null),
  ('privileges:owner:cancel_my_ride:no-caller database owner has no JWT caller',
    'cancel_my_ride', 'P0001', 'not_authenticated', null),
  ('privileges:owner:get_my_ride_status:no-caller database owner has no JWT caller',
    'get_my_ride_status', 'P0001', 'not_authenticated', null),
  ('privileges:owner:list_ride_requests:no-caller database owner has no JWT caller',
    'list_ride_requests', 'P0001', 'not_authenticated', null),
  ('privileges:owner:get_seat_request:no-caller database owner has no JWT caller',
    'get_seat_request', 'P0001', 'not_authenticated', null),
  ('privileges:owner:list_my_trips:no-caller database owner has no JWT caller',
    'list_my_trips', 'P0001', 'not_authenticated', null),
  ('privileges:owner:get_request_by_client_id:no-caller database owner has no JWT caller',
    'get_request_by_client_id', 'P0001', 'not_authenticated', null),
  ('privileges:owner:list_my_series:no-caller database owner has no JWT caller',
    'list_my_series', 'P0001', 'not_authenticated', null)
) v(description, function_name, state, message, result)
join privilege_calls c using (function_name);

-- Section 14's authenticated outcomes, including the can_request gate order.
select pg_temp.probe(v.description, 'authenticated', c.invocation, pg_temp.fixture_id(v.actor),
  expected_state => '00000', expected_result => v.result, exact_result => true)
from (values
  ('privileges:authenticated:can-request:neither phone check precedes profile check', 5, '"phone_unverified"'::jsonb),
  ('privileges:authenticated:can-request:unverified completed profile does not bypass phone check', 4, '"phone_unverified"'),
  ('privileges:authenticated:can-request:incomplete verified caller still needs a completed profile', 3, '"profile_incomplete"'),
  ('privileges:authenticated:can-request:ok verified caller with a completed profile is eligible', 2, '"ok"')
) v(description, actor, result)
cross join privilege_calls c
where c.function_name = 'can_request';

select pg_temp.probe(v.description, 'authenticated', c.invocation, c.caller,
  expected_state => '00000', expected_result => v.result, unchanged => false)
from (values
  ('privileges:authenticated:request-seat:created eligible rider can request a seat',
    'request_seat', '{"state":"pending","replayed":false}'::jsonb),
  ('privileges:authenticated:withdraw-request:own rider can withdraw a pending request',
    'withdraw_request', '{"state":"withdrawn"}'),
  ('privileges:authenticated:decide-request:own driver can accept a pending request',
    'decide_request', '{"result":"accepted","request":{"state":"accepted"}}'),
  ('privileges:authenticated:cancel-my-seat:own rider can cancel an accepted seat',
    'cancel_my_seat', '{"state":"cancelled"}'),
  ('privileges:authenticated:cancel-my-ride:own driver can stop the once series',
    'cancel_my_ride', jsonb_build_object('series_id', pg_temp.fixture_id(20), 'series_status', 'cancelled',
      'cancelled_ride_ids', jsonb_build_array(pg_temp.fixture_id(40))))
) v(description, function_name, result)
join privilege_calls c using (function_name);

select pg_temp.probe(v.description, 'authenticated', c.invocation, pg_temp.fixture_id(v.actor),
  expected_state => 'P0001', expected_message => v.message)
from (values
  ('privileges:authenticated:request-seat:unverified phone gate refuses the send',
    'request_seat', 4, 'phone_unverified'),
  ('privileges:authenticated:request-seat:incomplete profile gate refuses the send',
    'request_seat', 3, 'profile_incomplete'),
  ('privileges:authenticated:withdraw-request:foreign request is private',
    'withdraw_request', 4, 'request_not_found'),
  ('privileges:authenticated:decide-request:foreign only the series owner can decide',
    'decide_request', 2, 'request_not_found'),
  ('privileges:authenticated:cancel-my-seat:foreign only the rider can cancel their seat',
    'cancel_my_seat', 4, 'request_not_found'),
  ('privileges:authenticated:cancel-my-ride:foreign only the owner can cancel the ride',
    'cancel_my_ride', 2, 'series_not_found'),
  ('privileges:authenticated:list-ride-requests:foreign only the owner sees the request list',
    'list_ride_requests', 2, 'ride_not_found'),
  ('privileges:authenticated:get-seat-request:foreign outsiders cannot read the request',
    'get_seat_request', 4, 'request_not_found'),
  ('privileges:authenticated:get-my-ride-status:incomplete profile gate refuses status',
    'get_my_ride_status', 3, 'profile_incomplete'),
  ('privileges:authenticated:list-ride-requests:incomplete profile gate refuses the owner list',
    'list_ride_requests', 3, 'profile_incomplete'),
  ('privileges:authenticated:get-seat-request:incomplete profile gate refuses detail',
    'get_seat_request', 3, 'profile_incomplete'),
  ('privileges:authenticated:list-my-trips:incomplete profile gate refuses trips',
    'list_my_trips', 3, 'profile_incomplete'),
  ('privileges:authenticated:list-my-series:incomplete profile gate refuses series',
    'list_my_series', 3, 'profile_incomplete')
) v(description, function_name, actor, message)
join privilege_calls c using (function_name);

select pg_temp.probe('privileges:authenticated:withdraw-request:missing missing and foreign have the same refusal',
  'authenticated', format('public.withdraw_request(%L::uuid)', pg_temp.fixture_id(99)),
  pg_temp.fixture_id(2), 'P0001', 'request_not_found');

select pg_temp.probe(v.description, 'authenticated', c.invocation, pg_temp.fixture_id(v.actor),
  expected_state => '00000', expected_result => v.result, exact_result => v.exact_result)
from (values
  ('privileges:authenticated:get-my-ride-status:rider completed rider sees their own request',
    'get_my_ride_status', 2, jsonb_build_object('is_owner', false,
      'requests', jsonb_build_array(jsonb_build_object('request_id', pg_temp.fixture_id(50), 'role', 'rider'))), false),
  ('privileges:authenticated:list-ride-requests:owner completed owner sees the pending request',
    'list_ride_requests', 1, jsonb_build_object('pending',
      jsonb_build_array(jsonb_build_object('request_id', pg_temp.fixture_id(50), 'role', 'owner'))), false),
  ('privileges:authenticated:get-seat-request:rider rider gets their own view',
    'get_seat_request', 2, jsonb_build_object('request_id', pg_temp.fixture_id(50), 'role', 'rider'), false),
  ('privileges:authenticated:get-seat-request:owner driver gets the owner view',
    'get_seat_request', 1, jsonb_build_object('request_id', pg_temp.fixture_id(50), 'role', 'owner'), false),
  ('privileges:authenticated:list-my-trips:rider completed rider sees their own trip',
    'list_my_trips', 2, jsonb_build_object('items',
      jsonb_build_array(jsonb_build_object('item_key', 'trip:' || pg_temp.fixture_id(50), 'type', 'trip'))), false),
  ('privileges:authenticated:list-my-trips:outsider outsider sees no upcoming trips',
    'list_my_trips', 4, '{"items":[],"next_cursor":null,"next":null}', true),
  ('privileges:authenticated:list-my-series:outsider rider cannot list the driver series',
    'list_my_series', 2, '{"series":[]}', true),
  ('privileges:authenticated:get-request-by-client-id:own own key returns the rider view',
    'get_request_by_client_id', 2, jsonb_build_object('request',
      jsonb_build_object('request_id', pg_temp.fixture_id(50), 'client_request_id', pg_temp.fixture_id(70), 'role', 'rider')), false),
  ('privileges:authenticated:get-request-by-client-id:foreign foreign key returns JSON null',
    'get_request_by_client_id', 4, '{"request":null}', true)
) v(description, function_name, actor, result, exact_result)
join privilege_calls c using (function_name);

select pg_temp.probe('privileges:authenticated:get-my-ride-status:outsider outsider sees no party data',
  'authenticated', format($call$(select jsonb_build_array(status->'is_owner', status->'owner', status->'requests')
    from public.get_my_ride_status(%L::uuid) status)$call$, pg_temp.fixture_id(40)),
  pg_temp.fixture_id(4), '00000', expected_result => '[false,null,[]]', exact_result => true);

select pg_temp.probe('privileges:authenticated:list-my-series:owner owner sees only their active weekday series',
  'authenticated', $call$jsonb_path_query_array(public.list_my_series(), '$.series[*].series_id')$call$,
  pg_temp.fixture_id(1), '00000', expected_result => jsonb_build_array(pg_temp.fixture_id(22)), exact_result => true);

select pg_temp.probe(v.description, 'authenticated',
  format('public.get_request_by_client_id(%L::uuid)', pg_temp.fixture_id(v.request_key)),
  pg_temp.fixture_id(v.actor), '00000', expected_result => v.result, exact_result => v.exact_result)
from (values
  ('privileges:authenticated:get-request-by-client-id:unknown unknown key matches foreign key',
    2, 99, '{"request":null}'::jsonb, true),
  ('privileges:authenticated:get-request-by-client-id:unverified unverified rider can reconcile their own key',
    4, 74, jsonb_build_object('request', jsonb_build_object('request_id', pg_temp.fixture_id(54),
      'client_request_id', pg_temp.fixture_id(74), 'state', 'expired', 'role', 'rider')), false),
  ('privileges:authenticated:get-request-by-client-id:incomplete incomplete rider can reconcile their own key',
    3, 73, jsonb_build_object('request', jsonb_build_object('request_id', pg_temp.fixture_id(53),
      'client_request_id', pg_temp.fixture_id(73), 'state', 'withdrawn', 'role', 'rider')), false)
) v(description, actor, request_key, result, exact_result);

-- Owner-only helpers run with empty claims. Snapshot comparisons include the
-- events table so a projection that logs a view fails the same assertion.
select pg_temp.probe('privileges:owner:request-limits:value limits match the proposal exactly', 'owner',
  'public.request_limits()', expected_state => '00000',
  expected_result => '{"max_requests_per_24h":20,"max_pending":5}', exact_result => true);

select pg_temp.probe('privileges:owner:test-pause:no-effects pause returns without changing data', 'owner',
  'public.taw30_test_pause()', expected_state => '00000');
select ok(p.prorettype = 'void'::regtype and strpos(definition, '$function$') > 0
    and regexp_replace(lower(regexp_replace(split_part(definition, '$function$', 2),
      '--[^\n]*', '', 'g')), '[[:space:]]', '', 'g')
      ~ '^(|begin(null;|return;)?end;?|selectnull::(pg_catalog[.])?void;?)$',
  'privileges:owner:test-pause:empty-body the production pause is a void no-op')
from pg_proc p
cross join lateral (select pg_get_functiondef(p.oid) as definition) d
where p.oid = 'public.taw30_test_pause()'::regprocedure;

select pg_temp.probe(v.description, 'owner',
  format('public.taw30_open_at(%L::uuid, %L::timestamptz)', pg_temp.fixture_id(v.request_number), v.at),
  expected_state => '00000', expected_result => to_jsonb(v.is_open), exact_result => true)
from (values
  ('privileges:owner:open-at:expired-before-departure stored expired request was open before departure',
    54, (select departs_at - interval '1 second' from public.rides where id = pg_temp.fixture_id(41)), true),
  ('privileges:owner:open-at:expired-at-departure request is closed at departure',
    54, (select departs_at from public.rides where id = pg_temp.fixture_id(41)), false),
  ('privileges:owner:open-at:before-withdrawal request was open before its withdrawal',
    53, now() - interval '1 hour 1 second', true),
  ('privileges:owner:open-at:at-withdrawal request is closed at its withdrawal',
    53, now() - interval '1 hour', false),
  ('privileges:owner:open-at:accepted accepted request is open', 51, now(), true),
  ('privileges:owner:open-at:before-creation request is closed before it exists', 50, now() - interval '3 hours', false)
) v(description, request_number, at, is_open);

create function pg_temp.state_matches(description text, request_number integer, at_time timestamptz,
  expected_state text, expected_cause text, expected_side text, expected_closed_at timestamptz)
returns text language plpgsql as $$
declare
  before_state jsonb := pg_temp.contract_state();
  result jsonb;
begin
  -- Convert the result row to JSON to compare the section 4 field values.
  select to_jsonb(public.taw30_request_state(pg_temp.fixture_id(request_number), at_time)) into result;
  return ok(result is not null and coalesce(result->>'state', result->>'status') = expected_state
    and (result->>'expired_cause') is not distinct from expected_cause
    and (result->>'closed_by_side') is not distinct from expected_side
    and (result->>'closed_at')::timestamptz is not distinct from expected_closed_at
    and pg_temp.contract_state() is not distinct from before_state, description);
end
$$;

select pg_temp.state_matches(v.description, v.request_number, v.at, v.state, v.cause, v.side, v.closed_at)
from public.rides r
cross join lateral (values
  ('privileges:owner:request-state:pending before departure a pending row remains pending',
    52, r.departs_at - interval '1 second', 'pending', null, null, null::timestamptz),
  ('privileges:owner:request-state:departure departure expires a pending row as system',
    52, r.departs_at, 'expired', 'departed', 'system', r.departs_at),
  ('privileges:owner:request-state:accepted accepted rows retain their stored state',
    51, now(), 'accepted', null, null, null),
  ('privileges:owner:request-state:withdrawn withdrawn rows retain their stored closure',
    53, now(), 'withdrawn', null, 'rider', now() - interval '1 hour'),
  ('privileges:owner:request-state:expired expired rows retain their stored cause and closure',
    54, now(), 'expired', 'departed', 'system', r.departs_at),
  ('privileges:owner:request-state:declined declined rows retain their stored closure',
    55, now(), 'declined', null, 'owner', now() - interval '1 hour'),
  ('privileges:owner:request-state:cancelled cancelled rows retain their stored closure',
    56, now(), 'cancelled', null, 'rider', now() - interval '30 minutes')
) v(description, request_number, at, state, cause, side, closed_at)
where r.id = pg_temp.fixture_id(41);

-- Exercise both stored cancellation sources and precedence against departure.
update public.ride_series s set status = 'cancelled', cancelled_at = r.departs_at - interval '1 minute'
from public.rides r where s.id = r.series_id and r.id = pg_temp.fixture_id(41);
select pg_temp.state_matches('privileges:owner:request-state:series-first earlier series cancellation wins',
  52, now(), 'expired', 'ride_cancelled', 'owner', r.departs_at - interval '1 minute')
from public.rides r where r.id = pg_temp.fixture_id(41);

update public.rides set status = 'cancelled', cancelled_at = departs_at - interval '2 minutes'
where id = pg_temp.fixture_id(41);
select pg_temp.state_matches('privileges:owner:request-state:ride-first earliest ride cancellation wins',
  52, now(), 'expired', 'ride_cancelled', 'owner', r.departs_at - interval '2 minutes')
from public.rides r where r.id = pg_temp.fixture_id(41);

update public.rides set status = 'scheduled', cancelled_at = null where id = pg_temp.fixture_id(41);
update public.ride_series s set cancelled_at = r.departs_at
from public.rides r where s.id = r.series_id and r.id = pg_temp.fixture_id(41);
select pg_temp.state_matches('privileges:owner:request-state:tie cancellation wins the tie with departure',
  52, now(), 'expired', 'ride_cancelled', 'owner', r.departs_at)
from public.rides r where r.id = pg_temp.fixture_id(41);

update public.ride_series s set cancelled_at = r.departs_at + interval '1 minute'
from public.rides r where s.id = r.series_id and r.id = pg_temp.fixture_id(41);
select pg_temp.state_matches('privileges:owner:request-state:departure-first earlier departure wins over a series stop',
  52, now(), 'expired', 'departed', 'system', r.departs_at)
from public.rides r where r.id = pg_temp.fixture_id(41);

-- Check exact helper key sets within the same no-write probe.
create function pg_temp.json_keys(value jsonb) returns jsonb language sql immutable as $$
  select jsonb_agg(key order by key) from jsonb_object_keys(value) key;
$$;

select pg_temp.probe(v.description, 'owner', 'pg_temp.json_keys(' || c.invocation || ')',
  expected_state => '00000', expected_result => pg_temp.json_keys(v.shape), exact_result => true)
from (values
  ('privileges:owner:person-view:shape person helper exposes only its four fields',
    'taw30_person_view', '{"display":null,"initials":null,"member_since":null,"phone_verified":null}'::jsonb),
  ('privileges:owner:ride-projection:shape ride helper keeps the 26 projection fields without logging',
    'taw30_ride_projection', '{"ride_id":null,"share_code":null,"route_id":null,"direction":null,"from_name":null,
     "from_area":null,"to_name":null,"to_area":null,"duration_minutes":null,"ride_date":null,"departure_time":null,
     "departs_at":null,"flex_minutes":null,"seats_offered":null,"seats_left":null,"repeat":null,"pickup_note":null,
     "notes":null,"created_at":null,"state":null,"is_own":null,"owner_display":null,"owner_initials":null,
     "owner_member_since":null,"owner_phone_verified":null,"car_label":null}'),
  ('privileges:owner:request-view:rider-shape rider helper includes the own key and driver view',
    'taw30_request_view', '{"request_id":null,"seats":null,"state":null,"expired_cause":null,"closed_by_side":null,
     "created_at":null,"decided_at":null,"closed_at":null,"ride_id":null,"ride_date":null,"pickup_text":null,
     "message":null,"client_request_id":null,"role":null,"driver":null,"ride":null,"day_state":null,
     "series_id":null,"series_repeat":null,"series_status":null,"hold":null,"cancellable":null,"last_cancel_reason":null}')
) v(description, function_name, shape)
join privilege_calls c using (function_name);

select pg_temp.probe('privileges:owner:request-view:owner-shape owner helper includes rider view and omits the private key',
  'owner', format('pg_temp.json_keys(public.taw30_request_view(%L::uuid,%L::uuid,now()))',
    pg_temp.fixture_id(50), pg_temp.fixture_id(1)), expected_state => '00000', exact_result => true,
  expected_result => pg_temp.json_keys('{"request_id":null,"seats":null,"state":null,"expired_cause":null,
    "closed_by_side":null,"created_at":null,"decided_at":null,"closed_at":null,"ride_id":null,"ride_date":null,
    "pickup_text":null,"message":null,"role":null,"rider":null,"ride":null,"day_state":null,"series_id":null,
    "series_repeat":null,"series_status":null,"hold":null,"last_cancel_reason":null}'));
select pg_temp.probe('privileges:owner:request-view:unrelated helper refuses unrelated viewers',
  'owner', format('public.taw30_request_view(%L::uuid,%L::uuid,now())', pg_temp.fixture_id(50), pg_temp.fixture_id(4)),
  expected_state => 'P0001', expected_message => 'request_not_found');

create function pg_temp.share_code_reserved(description text)
returns text language plpgsql as $$
declare
  before_state jsonb := pg_temp.contract_state();
  code text;
begin
  code := public.taw29_new_share_code();
  return ok(code ~ '^[0-9A-HJKMNP-TV-Z]{8}$' and not exists (
    select 1 from public.rides where share_code = code
  ) and exists (
    select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
      and classid::bigint = (hashtext('taw-share-code')::bigint & 4294967295)
      and objid::bigint = (hashtext(code)::bigint & 4294967295) and objsubid = 2
      and mode = 'ExclusiveLock' and granted
  ) and pg_temp.contract_state() is not distinct from before_state, description);
end
$$;
select pg_temp.share_code_reserved(
  'privileges:owner:share-code:reservation generator returns a fresh Crockford code with its advisory reservation');

-- Run the jobs in separate statements so the second calls see the first writes.
select is(public.expire_seat_requests(), 1, 'privileges:owner:expire:count first sweep closes the departed pending request');
select ok(exists (
    select 1 from public.seat_requests q join public.rides r on r.id = q.ride_id
    where q.id = pg_temp.fixture_id(52) and q.status = 'expired' and q.expired_cause = 'departed'
      and q.closed_at = r.departs_at and q.closed_by_side = 'system'
  ) and (select count(*) from public.pilot_events where request_id = pg_temp.fixture_id(52)
      and event_type = 'request_expired' and user_id is null) = 1,
  'privileges:owner:expire:stored sweep stores the effective state and emits one expiry event');
select pg_temp.probe('privileges:owner:expire:repeat an immediate second sweep is a no-op', 'owner',
  'public.expire_seat_requests()', expected_state => '00000', expected_result => '0', exact_result => true);

select is(public.extend_weekday_series(), 1,
  'privileges:owner:extend:count extension creates the single missing weekday');
select ok(exists (
    select 1 from public.rides r where r.series_id = pg_temp.fixture_id(22)
      and r.ride_date = (select max(d) from fixture_days) and r.seats_taken = 0
      and not exists (select 1 from public.seat_holds h where h.ride_id = r.id)
  ), 'privileges:owner:extend:created extension inserts the missing day without a seat hold');
select pg_temp.probe('privileges:owner:extend:repeat an immediate second extension is a no-op', 'owner',
  'public.extend_weekday_series()', expected_state => '00000', expected_result => '0', exact_result => true);

select * from finish();
rollback;
