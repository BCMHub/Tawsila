begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- 33 single assertions plus 12 client RPCs under each of three role/claim combinations.
select plan(69);

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

-- Keep the first T3 reference untrapped so the tests-first run stops here.
select is(public.can_request(), 'phone_unverified',
  'auth:can-request:no-caller no caller is unverified');

create function pg_temp.auth_id(n integer) returns uuid language sql immutable as $$
  select ('a30a0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- 1: driver, 2: unverified rider, 3: verified incomplete rider,
-- 4: disposable Auth user, 5: valid auth.users key for the denied insert.
insert into auth.users(id) select pg_temp.auth_id(n) from generate_series(1, 5) n;
select ok(exists (select from public.accounts where user_id = pg_temp.auth_id(4)
                  and not phone_verified and profile_completed_at is null),
  'auth:accounts:signup Auth insert provisions an unverified incomplete account');
delete from auth.users where id = pg_temp.auth_id(4);
select is((select count(*) from public.accounts where user_id = pg_temp.auth_id(4)), 0::bigint,
  'auth:accounts:delete Auth deletion cascades to the account');
delete from public.accounts where user_id = pg_temp.auth_id(5);

insert into public.communities(id, name) values (pg_temp.auth_id(10), 'TAW-30 authorisation');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-auth-v1', true), ('privacy', 'taw30-auth-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.auth_id(11), 'taw30-auth', 'TAW-30 auth car type', 4);
insert into public.places(id, name) values
  (pg_temp.auth_id(12), 'TAW-30 auth origin'), (pg_temp.auth_id(13), 'TAW-30 auth destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.auth_id(14), pg_temp.auth_id(12), pg_temp.auth_id(13), 50);

set local "request.jwt.claims" = '{"sub":"a30a0000-0000-4000-8000-000000000001","role":"authenticated"}';
select public.complete_profile('Auth', 'Driver', pg_temp.auth_id(10), 'car_owner',
  true, 'taw30-auth-v1', 'taw30-auth-v1');
select public.submit_car(pg_temp.auth_id(15), null, 'Auth brand', null, 'Auth model',
  pg_temp.auth_id(11), 2020, 'ب12');
set local "request.jwt.claims" = '{}';
select public.review_item(pg_temp.auth_id(1), 'car_owner', 1, 'approved', null);
update public.accounts
set phone_e164 = '+20100300000' || right(user_id::text, 1), phone_verified = true
where user_id in (pg_temp.auth_id(1), pg_temp.auth_id(3));
-- Give the unverified rider a number so attempts to set just the flag have valid data.
update public.accounts set phone_e164 = '+201003000002' where user_id = pg_temp.auth_id(2);

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
values (pg_temp.auth_id(20), pg_temp.auth_id(1), pg_temp.auth_id(21), pg_temp.auth_id(14),
  'a_to_b', (now() at time zone 'Africa/Cairo')::date + 2, '07:00', 0, 4, 'once',
  pg_temp.auth_id(22), 1);
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select published_ride_id, id, owner_id, route_id, direction, first_date,
  (first_date + departure_time) at time zone 'Africa/Cairo', seats_offered, 'A30A0001'
from public.ride_series where id = pg_temp.auth_id(20);
set constraints all immediate;

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30a0000-0000-4000-8000-000000000002","role":"authenticated","phone_verified":true}';
select is(public.can_request(), 'phone_unverified',
  'auth:can-request:gate-order phone gate wins over incomplete profile even with a verified claim');
select lives_ok($call$
  select public.complete_profile('Auth', 'Rider', pg_temp.auth_id(10), 'rider',
    true, 'taw30-auth-v1', 'taw30-auth-v1')
$call$, 'auth:complete-profile:call rider can complete their profile');
select throws_ok($call$update public.accounts set phone_verified = true
  where user_id = pg_temp.auth_id(2)$call$, '42501', null,
  'auth:accounts:authenticated:phone rider cannot self-verify');
select throws_ok($call$update public.accounts set profile_completed_at = now()
  where user_id = pg_temp.auth_id(2)$call$, '42501', null,
  'auth:accounts:authenticated:profile rider cannot directly write profile completion');
select is(public.can_request(), 'phone_unverified',
  'auth:can-request:unverified completed profile still requires the account flag');
select throws_ok($call$select public.request_seat(pg_temp.auth_id(30), pg_temp.auth_id(22), 1, null, null)$call$,
  'P0001', 'phone_unverified', 'auth:request:unverified:known unverified rider is refused on a known ride');
select throws_ok($call$select public.request_seat(pg_temp.auth_id(30), pg_temp.auth_id(99), 1, null, null)$call$,
  'P0001', 'phone_unverified', 'auth:request:unverified:unknown unverified rider gets the same code on an unknown ride');
reset role;
select ok((select profile_completed_at is not null and not phone_verified
           from public.accounts where user_id = pg_temp.auth_id(2)),
  'auth:complete-profile:flag complete_profile sets completion and leaves verification false');

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30a0000-0000-4000-8000-000000000003","role":"authenticated"}';
select is(public.can_request(), 'profile_incomplete',
  'auth:can-request:incomplete verified caller still needs a completed profile');
select throws_ok($call$select public.request_seat(pg_temp.auth_id(30), pg_temp.auth_id(22), 1, null, null)$call$,
  'P0001', 'profile_incomplete', 'auth:request:incomplete:known incomplete rider is refused on a known ride');
select throws_ok($call$select public.request_seat(pg_temp.auth_id(30), pg_temp.auth_id(99), 1, null, null)$call$,
  'P0001', 'profile_incomplete', 'auth:request:incomplete:unknown incomplete rider gets the same code on an unknown ride');
reset role;
select ok(not exists (select from public.seat_requests where ride_id = pg_temp.auth_id(22))
  and not exists (select from public.pilot_events where ride_id = pg_temp.auth_id(22)),
  'auth:request:refusals:no-writes gate refusals leave no requests or events');

set local "request.jwt.claims" = '{}';
set local role anon;
select throws_ok($call$select phone_verified from public.accounts where user_id = pg_temp.auth_id(2)$call$,
  '42501', null, 'auth:accounts:anon:select anon cannot read the verification flag');
select throws_ok($call$update public.accounts set phone_verified = true where user_id = pg_temp.auth_id(2)$call$,
  '42501', null, 'auth:accounts:anon:update anon cannot write the verification flag');
reset role;

set local role service_role;
select is((select phone_verified from public.accounts where user_id = pg_temp.auth_id(2)), false,
  'auth:accounts:service-role:select service_role can read the verification flag');
select throws_ok($call$update public.accounts set phone_verified = true where user_id = pg_temp.auth_id(2)$call$,
  '42501', null, 'auth:accounts:service-role:phone service_role cannot set verification');
select throws_ok($call$update public.accounts set profile_completed_at = now() where user_id = pg_temp.auth_id(3)$call$,
  '42501', null, 'auth:accounts:service-role:profile service_role cannot set profile completion');
select throws_ok($call$insert into public.accounts(user_id) values (pg_temp.auth_id(5))$call$,
  '42501', null, 'auth:accounts:service-role:insert service_role cannot insert an account');
select throws_ok($call$delete from public.accounts where user_id = pg_temp.auth_id(3)$call$,
  '42501', null, 'auth:accounts:service-role:delete service_role cannot delete an account');
select throws_ok($call$truncate public.accounts$call$,
  '42501', null, 'auth:accounts:service-role:truncate service_role cannot truncate accounts');
reset role;

-- O5 manual path. Snapshot both before and after each owner-only change.
update public.accounts set phone_verified = true where user_id = pg_temp.auth_id(2);
create temp table auth_accounts_before as
select ctid as row_location, * from public.accounts;

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30a0000-0000-4000-8000-000000000002","role":"authenticated","phone_verified":false}';
select is(public.can_request(), 'ok',
  'auth:can-request:ok owner verification enables a completed rider even with a stale JWT claim');
select lives_ok($call$select public.request_seat(pg_temp.auth_id(30), pg_temp.auth_id(22), 1, null, null)$call$,
  'auth:request:verified rider can send after owner verification');
reset role;
select is((select count(*) from public.seat_requests
           where rider_id = pg_temp.auth_id(2) and client_request_id = pg_temp.auth_id(30)
             and ride_id = pg_temp.auth_id(22) and status = 'pending'), 1::bigint,
  'auth:request:verified:created successful send creates a pending request for this rider');
select results_eq(
  $$select ctid, * from public.accounts order by user_id$$,
  $$select * from pg_temp.auth_accounts_before order by user_id$$,
  'auth:accounts:verified:no-writes can_request and a successful request leave accounts unchanged');

set local "request.jwt.claims" = '{}';
update public.accounts set phone_verified = false where user_id = pg_temp.auth_id(2);
truncate pg_temp.auth_accounts_before;
insert into pg_temp.auth_accounts_before
select ctid, * from public.accounts;
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30a0000-0000-4000-8000-000000000002","role":"authenticated","phone_verified":true}';
select is(public.can_request(), 'phone_unverified',
  'auth:can-request:revoked owner revocation takes effect despite a stale verified claim');
select throws_ok($call$select public.request_seat(pg_temp.auth_id(31), pg_temp.auth_id(22), 1, null, null)$call$,
  'P0001', 'phone_unverified', 'auth:request:revoked:send a new send is refused after revocation');
select throws_ok($call$select public.request_seat(pg_temp.auth_id(30), pg_temp.auth_id(22), 1, null, null)$call$,
  'P0001', 'phone_unverified', 'auth:request:revoked:replay the original key is refused after revocation');

-- The EXECUTE gate must win even when the JWT names an eligible fixture.
reset role;
create temp table auth_client_calls as
select * from (values
  ('can_request', 'public.can_request()'),
  ('request_seat', 'public.request_seat(pg_temp.auth_id(32), pg_temp.auth_id(22), 1, null, null)'),
  ('withdraw_request', 'public.withdraw_request(pg_temp.auth_id(98))'),
  ('decide_request', 'public.decide_request(pg_temp.auth_id(98), ''accept'')'),
  ('cancel_my_seat', 'public.cancel_my_seat(pg_temp.auth_id(98), ''change_of_plans'')'),
  ('cancel_my_ride', 'public.cancel_my_ride(pg_temp.auth_id(20), ''all'', null, ''change_of_plans'')'),
  ('get_my_ride_status', 'public.get_my_ride_status(pg_temp.auth_id(22))'),
  ('list_ride_requests', 'public.list_ride_requests(pg_temp.auth_id(22))'),
  ('get_seat_request', 'public.get_seat_request(pg_temp.auth_id(98))'),
  ('list_my_trips', 'public.list_my_trips(''upcoming'', null, null, 1)'),
  ('get_request_by_client_id', 'public.get_request_by_client_id(pg_temp.auth_id(30))'),
  ('list_my_series', 'public.list_my_series()')
) calls(name, invocation);
grant select on pg_temp.auth_client_calls to anon, service_role;

set local "request.jwt.claims" = '{}';
set local role anon;
select throws_ok('select ' || invocation, '42501', null,
  'auth:execute:anon:' || name || ' anon cannot execute the client function')
from pg_temp.auth_client_calls order by name;
reset role;

set local role service_role;
select throws_ok('select ' || invocation, '42501', null,
  'auth:execute:service-role:' || name || ' service_role cannot execute the client function')
from pg_temp.auth_client_calls order by name;
set local "request.jwt.claims" = '{"sub":"a30a0000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_ok('select ' || invocation, '42501', null,
  'auth:execute:service-role-forged:' || name || ' forged claims do not grant EXECUTE')
from pg_temp.auth_client_calls order by name;
reset role;
set local "request.jwt.claims" = '{}';

select is((select count(*) from public.seat_requests where ride_id = pg_temp.auth_id(22)), 1::bigint,
  'auth:request:refusals:no-extra-requests refusals leave only the first successful request');
select is((select count(*) from public.pilot_events where ride_id = pg_temp.auth_id(22)), 1::bigint,
  'auth:request:refusals:no-extra-events refusals leave only the event from the successful request');
select results_eq(
  $$select ctid, * from public.accounts order by user_id$$,
  $$select * from pg_temp.auth_accounts_before order by user_id$$,
  'auth:accounts:refusals:no-writes gate refusals and denied roles leave accounts unchanged');

select * from finish();
rollback;
