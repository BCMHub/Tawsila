begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- 69 single assertions plus 74 contact cases in each of two text fields.
select plan(217);

-- R-3, spec 8.2 scenarios 22, 26, 28, 29, 31 cover the held-lock
-- try_again cases in concurrency.sh.
select is(to_jsonb(public.request_limits()), '{"max_requests_per_24h":20,"max_pending":5}'::jsonb,
  'request:limits:values the writer limits match section 5.8');

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.request_id(n integer) returns uuid language sql immutable as $$
  select ('a30b0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Driver, primary rider, rider with existing holds, rate-limit rider,
-- pending-limit rider, account-loss rider, and verified incomplete rider.
insert into auth.users(id) select pg_temp.request_id(n) from generate_series(1, 7) n;
insert into public.communities(id, name) values (pg_temp.request_id(10), 'TAW-30 requests');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-request-v1', true), ('privacy', 'taw30-request-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.request_id(11), 'taw30-request', 'TAW-30 request car type', 4);
insert into public.places(id, name) values
  (pg_temp.request_id(12), 'TAW-30 request origin'), (pg_temp.request_id(13), 'TAW-30 request destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.request_id(14), pg_temp.request_id(12), pg_temp.request_id(13), 50);

do $$
begin
  for n in 1..6 loop
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', pg_temp.request_id(n), 'role', 'authenticated')::text, true);
    perform public.complete_profile('Request', 'Fixture', pg_temp.request_id(10),
      case when n = 1 then 'car_owner' else 'rider' end, true, 'taw30-request-v1', 'taw30-request-v1');
  end loop;
end
$$;
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000001","role":"authenticated"}';
select public.submit_car(pg_temp.request_id(15), null, 'Request brand', null, 'Request model',
  pg_temp.request_id(11), 2020, 'ب12');
set local "request.jwt.claims" = '{}';
select public.review_item(pg_temp.request_id(1), 'car_owner', 1, 'approved', null);
update public.accounts
set phone_e164 = '+20100300100' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.request_id(n) from generate_series(1, 7) n);

-- Days 101–112 are distinct service dates of the same weekday series.
-- 113 belongs to a stopped once series whose ride row is still scheduled.
create temp table request_dates as
select (100 + row_number() over (order by d))::integer as ride_number, d
from (
  select (now() at time zone 'Africa/Cairo')::date + n as d
  from generate_series(2, 24) n
  where extract(dow from (now() at time zone 'Africa/Cairo')::date + n) between 0 and 4
  order by n limit 13
) dates;
insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select pg_temp.request_id(v.series_number), pg_temp.request_id(1), pg_temp.request_id(v.series_number + 10),
  pg_temp.request_id(14), 'a_to_b', d, '07:00', 0, 4, v.repeat, pg_temp.request_id(ride_number), v.day_count
from (values (20, 101, 'weekdays', 12), (21, 113, 'once', 1)) v(series_number, first_ride, repeat, day_count)
join pg_temp.request_dates on ride_number = first_ride;
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select pg_temp.request_id(ride_number), pg_temp.request_id(case when ride_number = 113 then 21 else 20 end),
  pg_temp.request_id(1), pg_temp.request_id(14), 'a_to_b', d,
  (d + time '07:00') at time zone 'Africa/Cairo', 4, 'RQ' || lpad(ride_number::text, 6, '0')
from pg_temp.request_dates;
set constraints all immediate;

update public.ride_series set status = 'cancelled', cancelled_at = now() - interval '1 hour'
where id = pg_temp.request_id(21);
update public.rides set status = 'cancelled', cancelled_at = now() - interval '1 hour'
where id = pg_temp.request_id(105);
update public.rides
set ride_date = ((now() - interval '3 days') at time zone 'Africa/Cairo')::date,
  departs_at = now() - interval '3 days'
where id = pg_temp.request_id(106);

-- Consistent accepted/held fixtures give 101 two free seats and make 104 full.
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, decided_at)
select pg_temp.request_id(v.ride_number + 100), pg_temp.request_id(3),
  pg_temp.request_id(v.ride_number + 300), series_id, r.id, v.seats,
  'accepted', now() - interval '2 hours', now() - interval '1 hour'
from (values (101, 2), (104, 4)) v(ride_number, seats)
join public.rides r on r.id = pg_temp.request_id(v.ride_number);
insert into public.seat_holds(id, request_id, ride_id, seats, created_at)
select pg_temp.request_id(500 + n), id, ride_id, seats, decided_at
from (values (201), (204)) v(n)
join public.seat_requests on id = pg_temp.request_id(n);
update public.rides set seats_taken = case when id = pg_temp.request_id(101) then 2 else 4 end
where id in (pg_temp.request_id(101), pg_temp.request_id(104));

create function pg_temp.seat_invariant() returns boolean language sql stable as $$
  select not exists (
    select from public.rides r
    where r.seats_taken not between 0 and r.seats_offered
      or r.seats_taken <> coalesce((
        select sum(h.seats) from public.seat_holds h where h.ride_id = r.id and h.status = 'held'
      ), 0)
  )
$$;

-- Typed literals also make the required-argument probes unambiguous.
create function pg_temp.request_sql(p_key integer, p_ride integer, p_seats integer,
  p_pickup text default null, p_message text default null) returns text language sql as $$
  select format('select public.request_seat(%L::uuid, %L::uuid, %L::int, %L::text, %L::text)',
    pg_temp.request_id(p_key), pg_temp.request_id(p_ride), p_seats, p_pickup, p_message)
$$;

-- Execute as the client and roll back the call before emitting any TAP result.
-- This lets all benign contact probes share a ride without building up history.
create function pg_temp.isolated_send(statement text, fixture_sql text default null)
returns jsonb language plpgsql as $$
declare
  response jsonb;
  stored_at timestamptz;
begin
  if fixture_sql is not null then
    execute fixture_sql;
  end if;
  set local role authenticated;
  execute statement into response;
  reset role;
  select created_at into stored_at from public.seat_requests
  where id = (response->>'request_id')::uuid and rider_id = auth.uid() and status = 'pending';
  if stored_at is null or response->'replayed' is distinct from 'false'::jsonb then
    raise exception 'isolated send did not create the returned pending request';
  end if;
  if not pg_temp.seat_invariant() then
    raise exception 'isolated send violated the seat invariant';
  end if;
  raise sqlstate 'ZX001'; -- Roll back the successful send, retaining its return value.
exception
  when sqlstate 'ZX001' then return jsonb_build_object('response', response, 'created_at', stored_at);
  when raise_exception then return jsonb_build_object('error', sqlerrm);
end
$$;

set local role authenticated;
select throws_ok(pg_temp.request_sql(null, null, null), 'P0001', 'not_authenticated',
  'request:gate:no-caller authentication precedes required arguments');
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000007","role":"authenticated"}';
select throws_ok(pg_temp.request_sql(901, 999, 1), 'P0001', 'profile_incomplete',
  'request:gate:incomplete incomplete profile is refused before ride lookup');
reset role;
update public.accounts set phone_verified = false where user_id = pg_temp.request_id(7);
set local role authenticated;
select throws_ok(pg_temp.request_sql(901, 999, 1), 'P0001', 'phone_unverified',
  'request:gate:unverified phone gate precedes the profile gate and ride lookup');
reset role;

-- Simulate deletion after a successful precheck but before the account lock.
-- An account absent at entry would instead fail the real phone gate.
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000006","role":"authenticated"}';
select is(pg_temp.isolated_send(pg_temp.request_sql(901, 101, 1), $fixture$
  create or replace function public.can_request_rides() returns boolean
  language plpgsql volatile security definer set search_path = '' as $gate$
  begin
    delete from auth.users where id = 'a30b0000-0000-4000-8000-000000000006';
    return true;
  end
  $gate$
$fixture$)->>'error', 'account_missing',
  'request:gate:account-missing account lost after the gate is reported at the lock');
select ok(exists (select from public.accounts where user_id = pg_temp.request_id(6)),
  'request:gate:account-restored isolated account-loss fixture rolls back');

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_ok(pg_temp.request_sql(901, 101, 1), 'P0001', 'own_ride',
  'request:ride:own owner cannot request their own ride');

set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000002","role":"authenticated"}';
select throws_ok(pg_temp.request_sql(null, 101, 1), 'P0001', 'missing_argument',
  'request:required:key client request id is required');
select throws_ok(pg_temp.request_sql(901, null, 1), 'P0001', 'missing_argument',
  'request:required:ride ride id is required');
select throws_ok(pg_temp.request_sql(901, 101, null), 'P0001', 'missing_argument',
  'request:required:seats seat count is required');
select throws_ok(pg_temp.request_sql(901, 999, 1), 'P0001', 'ride_not_found',
  'request:ride:missing eligible caller gets ride_not_found for an unknown ride');
select throws_ok(pg_temp.request_sql(901, 104, 1), 'P0001', 'ride_unavailable',
  'request:ride:full full day is unavailable before seat arithmetic');
select throws_ok(pg_temp.request_sql(901, 105, 1), 'P0001', 'ride_unavailable',
  'request:ride:cancelled cancelled day is unavailable');
select throws_ok(pg_temp.request_sql(901, 106, 1), 'P0001', 'ride_unavailable',
  'request:ride:departed departed day is unavailable');
select throws_ok(pg_temp.request_sql(901, 113, 1), 'P0001', 'ride_unavailable',
  'request:ride:cancelled-series a scheduled day on a stopped series is unavailable');
reset role;
update public.accounts set phone_verified = false where user_id = pg_temp.request_id(1);
set local role authenticated;
select throws_ok(pg_temp.request_sql(901, 101, 1), 'P0001', 'ride_unavailable',
  'request:ride:withdrawn future day is unavailable after driver verification is revoked');
reset role;
update public.accounts set phone_verified = true where user_id = pg_temp.request_id(1);
select ok(pg_temp.seat_invariant()
  and (select count(*) from public.seat_requests where series_id in (pg_temp.request_id(20), pg_temp.request_id(21))) = 2
  and not exists (select from public.pilot_events where series_id in (pg_temp.request_id(20), pg_temp.request_id(21))),
  'request:ride:refusals-no-writes gate and availability refusals preserve the fixtures');

set local role authenticated;
select throws_ok(pg_temp.request_sql(901, 101, 0), 'P0001', 'invalid_seats',
  'request:seats:zero zero seats is invalid');
select throws_ok(pg_temp.request_sql(901, 101, 5), 'P0001', 'invalid_seats',
  'request:seats:offered-plus-one a request above seats_offered is invalid');
select throws_ok(pg_temp.request_sql(901, 101, 3), 'P0001', 'not_enough_seats',
  'request:seats:left-plus-one a count within seats_offered can exceed the two seats left');
select throws_ok(pg_temp.request_sql(901, 101, 1, repeat('ب', 81)), 'P0001', 'invalid_pickup_text',
  'request:text:pickup-81 81 pickup characters are rejected');
select throws_ok(pg_temp.request_sql(901, 101, 1, null, repeat('ب', 201)), 'P0001', 'invalid_message',
  'request:text:message-201 201 message characters are rejected');
reset role;
select is(pg_temp.isolated_send(pg_temp.request_sql(902, 101, 2)) #>> '{response,state}', 'pending',
  'request:seats:seats-left requesting exactly the two free seats succeeds');

create temp table request_results(probe text primary key, response jsonb);
grant insert on pg_temp.request_results to authenticated;
set local role authenticated;
insert into pg_temp.request_results values ('created',
  public.request_seat(pg_temp.request_id(903), pg_temp.request_id(101), 1,
    '  ' || repeat('ب', 80) || '  ', '  ' || repeat('ب', 200) || '  '));
insert into pg_temp.request_results values ('replay',
  public.request_seat(pg_temp.request_id(903), pg_temp.request_id(101), 1, repeat('ب', 80), repeat('ب', 200)));
select throws_ok(pg_temp.request_sql(903, 101, 2, repeat('ب', 80), repeat('ب', 200)), 'P0001', 'request_conflict',
  'request:conflict:seats the same key cannot change the seat count');
select throws_ok(pg_temp.request_sql(903, 101, 1, 'Other gate', repeat('ب', 200)), 'P0001', 'request_conflict',
  'request:conflict:pickup the same key cannot change pickup');
select throws_ok(pg_temp.request_sql(903, 101, 1, repeat('ب', 80), 'Other message'), 'P0001', 'request_conflict',
  'request:conflict:message the same key cannot change message');
select throws_ok(pg_temp.request_sql(903, 102, 1, repeat('ب', 80), repeat('ب', 200)), 'P0001', 'request_conflict',
  'request:conflict:ride the same key cannot be used on another day of the series');
-- A key used nowhere else, so a mutant that lets this send succeed cannot abort later steps.
select throws_ok(pg_temp.request_sql(950, 101, 1), 'P0001', 'already_requested',
  'request:duplicate:pending a different key cannot open another request on the same day');
reset role;

create temp table first_request as
select * from public.seat_requests where rider_id = pg_temp.request_id(2) and client_request_id = pg_temp.request_id(903);
grant select on pg_temp.first_request to authenticated;
select is((select response from pg_temp.request_results where probe = 'created'),
  (select jsonb_build_object('request_id', id, 'state', 'pending', 'replayed', false) from pg_temp.first_request),
  'request:create:shape one seat succeeds and returns exactly request_id state and replayed');
select is((select response from pg_temp.request_results where probe = 'replay'),
  (select jsonb_build_object('request_id', id, 'state', 'pending', 'replayed', true) from pg_temp.first_request),
  'request:replay:pending replay uses the same id and matches normalized inputs');
select ok((select count(*) = 1 and bool_and(
    ride_id = pg_temp.request_id(101) and series_id = pg_temp.request_id(20)
    and status = 'pending' and seats = 1 and pickup_text = repeat('ب', 80) and message = repeat('ب', 200))
  from pg_temp.first_request),
  'request:create:stored the row stores one seat and trimmed 80 and 200 character texts');
select is((select count(*) from public.pilot_events
  where series_id in (pg_temp.request_id(20), pg_temp.request_id(21))),
  1::bigint, 'request:create:event-once create writes one event and replays and conflicts write none');
select ok(exists (
  select from public.pilot_events e join pg_temp.first_request r on r.id = e.request_id
  where e.event_type = 'request_created' and e.user_id = r.rider_id and e.ride_id = r.ride_id
    and e.series_id = r.series_id and e.seats = r.seats and e.occurred_at = r.created_at
    and e.event_day = (r.created_at at time zone 'Africa/Cairo')::date
), 'request:create:event-payload event links the rider and request and uses the same decision time');
select ok(pg_temp.seat_invariant() and (select seats_taken = 2 from public.rides where id = pg_temp.request_id(101)),
  'request:create:no-hold sending and replaying do not reserve seats');

-- Match TAW-29's contact matrix in both fields: 4 scripts x 8 separators x
-- 2 lengths, plus 10 addresses, links and benign text cases.
create temp table contact_cases(id text primary key, value text not null, bad boolean not null);
with scripts(name, digits) as (values
  ('ascii', '1234567'), ('arabic-indic', '١٢٣٤٥٦٧'),
  ('extended-arabic-indic', '۱۲۳۴۵۶۷'), ('fullwidth', '１２３４５６７')),
separators(name, sep, wrap) as (values
  ('contiguous', '', false), ('spaces', ' ', false), ('dots', '.', false),
  ('dashes', '-', false), ('slashes', '/', false), ('parentheses', ')(', true),
  ('plus', '+', false), ('tatweel', 'ـ', false)),
lengths(n, bad) as (values (6, false), (7, true))
insert into pg_temp.contact_cases
select scripts.name || '-' || lengths.n || '-' || separators.name,
  case when separators.wrap then '(' else '' end ||
  string_agg(substr(scripts.digits, g.i, 1), separators.sep order by g.i) ||
  case when separators.wrap then ')' else '' end, lengths.bad
from scripts cross join separators cross join lengths
cross join lateral generate_series(1, lengths.n) as g(i)
group by scripts.name, scripts.digits, separators.name, separators.sep, separators.wrap, lengths.n, lengths.bad;
insert into pg_temp.contact_cases values
  ('email-basic', 'a@example.com', true), ('email-case', 'A.B@Example.co.uk', true),
  ('email-fullwidth-at', 'a＠example.com', true), ('https', 'https://example.com', true),
  ('http-case', 'HTTP://x.y', true), ('www', 'www.example.com', true),
  ('whatsapp', 'wa.me/123', true), ('telegram', 't.me/x', true),
  ('benign-zone', 'Main gate, Industrial Zone 1', false), ('benign-time', 'Leaves 7:30, gate 2.', false);

select is(case when c.bad then probe.result->>'error' else probe.result #>> '{response,state}' end,
  case when c.bad then 'contact_details_not_allowed' else 'pending' end,
  'request:contact:' || f.field || ':' || c.id || ' contact filter for ' || f.field || ' ' || c.id)
from pg_temp.contact_cases c
cross join lateral (values ('pickup', c.value, null::text), ('message', null::text, c.value)) f(field, pickup, message)
cross join lateral (select pg_temp.isolated_send(pg_temp.request_sql(905, 110, 1, f.pickup, f.message)) result) probe
order by f.field, c.id;
select ok(pg_temp.seat_invariant(), 'request:contact:invariant contact probes preserve the seat invariant');

-- Distinct days may be pending together, and an accepted day still blocks
-- only itself. Use actual rider/driver transitions for the re-request cases.
set local role authenticated;
select is(public.request_seat(pg_temp.request_id(904), pg_temp.request_id(102), 1, '   ', null)->>'state', 'pending',
  'request:duplicate:second-day a second day of the same series succeeds while the first is pending');
insert into pg_temp.request_results values ('blank-replay',
  public.request_seat(pg_temp.request_id(904), pg_temp.request_id(102), 1, null, '   '));
select is(public.request_seat(pg_temp.request_id(905), pg_temp.request_id(103), 1, null, null)->>'state', 'pending',
  'request:duplicate:third-day a third day succeeds while the first two are pending');
reset role;
select is((select count(*) from public.seat_requests where rider_id = pg_temp.request_id(2)
           and series_id = pg_temp.request_id(20) and status = 'pending'), 3::bigint,
  'request:duplicate:other-days all three days remain pending');
select is((select response from pg_temp.request_results where probe = 'blank-replay'),
  (select jsonb_build_object('request_id', id, 'state', 'pending', 'replayed', true)
    from public.seat_requests where rider_id = pg_temp.request_id(2) and client_request_id = pg_temp.request_id(904)
      and pickup_text is null and message is null),
  'request:text:blank-as-null trimmed empty input stores null and replays with null');
select ok(pg_temp.seat_invariant(), 'request:duplicate:pending-days-invariant multiple pending days reserve no seats');
create temp table third_request as
select id from public.seat_requests where rider_id = pg_temp.request_id(2) and client_request_id = pg_temp.request_id(905);
grant select on pg_temp.third_request to authenticated;

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000001","role":"authenticated"}';
select is(public.decide_request((select id from pg_temp.first_request), 'accept')->>'result', 'accepted',
  'request:duplicate:accept driver accepts the first day with one seat still left');
reset role;
select ok(pg_temp.seat_invariant(), 'request:duplicate:accepted-invariant the accepted day has a matching hold');
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000002","role":"authenticated"}';
-- A key used nowhere else (see request:duplicate:pending).
select throws_ok(pg_temp.request_sql(951, 101, 1), 'P0001', 'already_requested',
  'request:duplicate:accepted an accepted request blocks a second request on its day even with seats left');
select lives_ok($call$select public.withdraw_request((select id from pg_temp.third_request))$call$,
  'request:duplicate:withdraw rider withdraws the third day');
select is(public.request_seat(pg_temp.request_id(906), pg_temp.request_id(103), 1, null, null)->>'state', 'pending',
  'request:duplicate:after-withdrawal third day can reopen while the first is accepted and the second is pending');
select lives_ok($call$select public.cancel_my_seat((select id from pg_temp.first_request), 'change_of_plans')$call$,
  'request:duplicate:cancel-seat rider cancels the accepted seat');
select is(public.request_seat(pg_temp.request_id(907), pg_temp.request_id(101), 1, null, null)->>'state', 'pending',
  'request:duplicate:after-seat-cancel a new request succeeds on the still-open day');
reset role;
select ok(pg_temp.seat_invariant() and (select seats_taken = 2 from public.rides where id = pg_temp.request_id(101)),
  'request:duplicate:closed-invariant re-requests leave only the other rider holding seats');

-- Move the second day and its pending request into a consistent history.
-- Leave the stored state pending to ensure replay reads effective state.
update public.rides
set ride_date = ((now() - interval '1 day') at time zone 'Africa/Cairo')::date,
  departs_at = now() - interval '1 day'
where id = pg_temp.request_id(102);
update public.seat_requests set created_at = now() - interval '2 days'
where rider_id = pg_temp.request_id(2) and client_request_id = pg_temp.request_id(904);
update public.pilot_events set occurred_at = now() - interval '2 days',
  event_day = ((now() - interval '2 days') at time zone 'Africa/Cairo')::date
where event_type = 'request_created' and ride_id = pg_temp.request_id(102) and user_id = pg_temp.request_id(2);
set local role authenticated;
insert into pg_temp.request_results values ('expired-replay',
  public.request_seat(pg_temp.request_id(904), pg_temp.request_id(102), 1, null, null));
select throws_ok(pg_temp.request_sql(908, 102, 1), 'P0001', 'ride_unavailable',
  'request:expiry:departed-no-reopen a new key cannot reopen an expired request on a departed day');
reset role;
select is((select response from pg_temp.request_results where probe = 'expired-replay'),
  (select jsonb_build_object('request_id', id, 'state', 'expired', 'replayed', true)
    from public.seat_requests where rider_id = pg_temp.request_id(2) and client_request_id = pg_temp.request_id(904)),
  'request:replay:expired replay returns effective expiry with the original id');
select is((select status from public.seat_requests where rider_id = pg_temp.request_id(2)
           and client_request_id = pg_temp.request_id(904)), 'pending',
  'request:replay:expired-no-materialize replay leaves the stored state pending');
select is((select count(*) from public.pilot_events
           where ride_id = pg_temp.request_id(102) and user_id = pg_temp.request_id(2)), 1::bigint,
  'request:replay:expired-event-once replay after departure writes no event');

-- Historical outcomes and point-in-time fixtures for step 9.
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, decided_at, closed_at, closed_by_side, expired_cause)
values
  (pg_temp.request_id(207), pg_temp.request_id(2), pg_temp.request_id(407), pg_temp.request_id(20), pg_temp.request_id(107), 1,
    'declined', now() - interval '2 hours', now() - interval '1 hour', now() - interval '1 hour', 'owner', null),
  (pg_temp.request_id(205), pg_temp.request_id(2), pg_temp.request_id(405), pg_temp.request_id(20), pg_temp.request_id(105), 1,
    'pending', now() - interval '2 hours', null, null, null, null),
  (pg_temp.request_id(206), pg_temp.request_id(3), pg_temp.request_id(406), pg_temp.request_id(20), pg_temp.request_id(106), 1,
    'expired', now() - interval '4 days', null, now() - interval '3 days', 'system', 'departed'),
  (pg_temp.request_id(211), pg_temp.request_id(3), pg_temp.request_id(411), pg_temp.request_id(20), pg_temp.request_id(111), 1,
    'withdrawn', now() - interval '2 hours', null, now() - interval '1 hour' + interval '1 second', 'rider', null),
  (pg_temp.request_id(212), pg_temp.request_id(3), pg_temp.request_id(412), pg_temp.request_id(20), pg_temp.request_id(112), 1,
    'pending', now() - interval '1 hour' + interval '1 second', null, null, null, null);

select is(to_jsonb(public.taw30_request_state(pg_temp.request_id(205), now()))->>'state', 'expired',
  'request:expiry:cancelled-state the cancelled day has an effectively expired request');
set local role authenticated;
select throws_ok(pg_temp.request_sql(908, 105, 1), 'P0001', 'ride_unavailable',
  'request:expiry:cancelled-no-reopen a new key cannot reopen an expired request on a cancelled day');
select throws_ok(pg_temp.request_sql(908, 107, 1), 'P0001', 'already_declined',
  'request:declined a past decline blocks a new request on that same day');
reset role;
select ok(pg_temp.seat_invariant(), 'request:expiry:invariant expiry and decline refusals preserve seats');

select is(public.taw30_open_at(pg_temp.request_id(206), now() - interval '3 days 1 second'), true,
  'request:open-at:before-departure a stored expiry was open one second before departure');
select is(public.taw30_open_at(pg_temp.request_id(206), now() - interval '3 days'), false,
  'request:open-at:at-departure a stored expiry is closed at departure');
select is(public.taw30_open_at(pg_temp.request_id(211), now() - interval '1 hour'), true,
  'request:open-at:before-withdrawal a request withdrawn at t plus one second was open at t');
select is(public.taw30_open_at(pg_temp.request_id(211), now() - interval '1 hour' + interval '1 second'), false,
  'request:open-at:at-withdrawal a withdrawn request is closed at its closing time');
select is(public.taw30_open_at(pg_temp.request_id(201), now()), true,
  'request:open-at:accepted an accepted request is open');
select is(public.taw30_open_at(pg_temp.request_id(212), now() - interval '1 hour'), false,
  'request:open-at:before-creation a request created after t is closed at t');

-- Terminal rows consume the 24-hour budget while leaving the pending budget free.
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, closed_at, closed_by_side)
select pg_temp.request_id(220 + n), pg_temp.request_id(4), pg_temp.request_id(420 + n),
  pg_temp.request_id(20), pg_temp.request_id(108), 1, 'withdrawn',
  now() - interval '2 hours', now() - interval '1 hour', 'rider'
from generate_series(1, (public.request_limits()->>'max_requests_per_24h')::int - 1) n;

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000004","role":"authenticated"}';
select is(public.request_seat(pg_temp.request_id(910), pg_temp.request_id(108), 1, null, null)->>'state', 'pending',
  'request:rate:twentieth 19 in-window requests allow the 20th');
select throws_ok(pg_temp.request_sql(911, 109, 1), 'P0001', 'rate_limited',
  'request:rate:twenty-first 20 in-window requests refuse the 21st on a different ride');
reset role;

-- Only the exact-boundary probe pins time. Patch the one clock read in
-- the installed definition and roll it back in the same isolated block.
create function pg_temp.exact_rate_cutoff() returns boolean language plpgsql as $$
declare
  decision_time timestamptz := clock_timestamp();
  definition text := pg_get_functiondef('public.request_seat(uuid,uuid,integer,text,text)'::regprocedure);
  clock_call text := '(pg_catalog\.)?clock_timestamp\s*\(\s*\)';
  result jsonb;
begin
  if regexp_count(definition, clock_call, 1, 'i') <> 1 then
    raise exception 'exact cutoff fixture requires one request_seat clock_timestamp() call';
  end if;
  result := pg_temp.isolated_send(pg_temp.request_sql(911, 109, 1),
    format('update public.seat_requests set created_at = %L::timestamptz - interval ''24 hours'' where id = %L::uuid;',
      decision_time, pg_temp.request_id(221))
    || regexp_replace(definition, clock_call, format('%L::timestamptz', decision_time), 'i'));
  return result #>> '{response,state}' = 'pending'
    and (result->>'created_at')::timestamptz = decision_time;
end
$$;
select ok(pg_temp.exact_rate_cutoff(),
  'request:rate:exact-cutoff a request created exactly 24 hours before v_now does not count');
select ok(pg_temp.seat_invariant(), 'request:rate:invariant rate probes preserve the seat invariant');

-- Seed four pending days so that the fifth goes through the real writer.
-- Use another rider here to separate the two limiting predicates.
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at)
select pg_temp.request_id(250 + n), pg_temp.request_id(5), pg_temp.request_id(450 + n),
  pg_temp.request_id(20), pg_temp.request_id(v.ride_number), 1, 'pending', now() - interval '1 hour'
from (values (1, 101), (2, 103), (3, 107), (4, 108)) v(n, ride_number)
where n < (public.request_limits()->>'max_pending')::int;
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"a30b0000-0000-4000-8000-000000000005","role":"authenticated"}';
select is(public.request_seat(pg_temp.request_id(912), pg_temp.request_id(109), 1, null, null)->>'state', 'pending',
  'request:pending:fifth four pending requests allow a fifth');
select throws_ok(pg_temp.request_sql(913, 110, 1), 'P0001', 'too_many_pending',
  'request:pending:sixth five pending requests refuse the sixth');
reset role;
select ok(pg_temp.seat_invariant(), 'request:pending:invariant pending limit probes preserve the seat invariant');

select * from finish();
rollback;
