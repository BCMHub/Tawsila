begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- Spec 13 item 8 (readers, AC5). 81 = 16 throws_ok rows from the three gate
-- tables (6 + 5 + 5), 10 single throws_ok, 51 single ok/is and 4 expiry rows.
-- Written by Claude under owner ruling R-5 (Codex reviews after its reset).
select plan(81);

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.reader_id(n integer) returns uuid language sql immutable strict as $$
  select ('a3010000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

create function pg_temp.reader_claims(actor integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when actor is null then '{}'
    else jsonb_build_object('sub', pg_temp.reader_id(actor), 'role', 'authenticated')::text end, true)
$$;

-- 1 owns the main series, 2 and 3 are riders, 4 owns the ineligible
-- series and can view unrelated rides, and 5 supplies another pending request.
insert into auth.users(id) select pg_temp.reader_id(n) from generate_series(1, 5) n;
insert into public.communities(id, name) values (pg_temp.reader_id(6), 'SECRET COMMUNITY');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-readers-v1', true), ('privacy', 'taw30-readers-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.reader_id(7), 'taw30-readers', 'Safe car type', 4);
insert into public.places(id, name, area_label) values
  (pg_temp.reader_id(8), 'Readers origin', 'Origin area'),
  (pg_temp.reader_id(9), 'Readers destination', 'Destination area');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.reader_id(10), pg_temp.reader_id(8), pg_temp.reader_id(9), 50);

do $$
begin
  for actor in 1..5 loop
    perform pg_temp.reader_claims(actor);
    perform public.complete_profile(
      (array['Private', 'Viewing', 'Other', 'Ineligible', 'Waiting'])[actor],
      (array['Sharqawi', 'Sallamy', 'Sennary', 'Sobhany', 'Sayyadi'])[actor], pg_temp.reader_id(6),
      case when actor in (1, 4) then 'car_owner' else 'rider' end,
      true, 'taw30-readers-v1', 'taw30-readers-v1');
  end loop;
  perform pg_temp.reader_claims(1);
  perform public.submit_car(pg_temp.reader_id(20), null, 'PRIVATE BRAND +201099988877',
    null, 'PRIVATE MODEL ب9876', pg_temp.reader_id(7), 2024, 'ب ٩٨٧٦');
  perform pg_temp.reader_claims(null);
  perform public.review_item(pg_temp.reader_id(1), 'car_owner', 1, 'approved', 'PRIVATE REVIEW NOTE');
end
$$;

update public.accounts
set phone_e164 = '+20109998887' || right(user_id::text, 1), phone_verified = user_id <> pg_temp.reader_id(4)
where user_id in (select pg_temp.reader_id(n) from generate_series(1, 5) n);
update public.accounts
set created_at = now() - interval '90 days', profile_completed_at = now() - interval '90 days'
where user_id = pg_temp.reader_id(4);

create temp table reader_days as
with offsets as (
  select (now() at time zone 'Africa/Cairo')::date as today,
    (select array_agg(d order by d) from generate_series(1, 120) d
     where extract(dow from (now() at time zone 'Africa/Cairo')::date + d) between 0 and 4) as weekdays
),
days(ride_no, series_no, actor, ride_date, seats_taken, kind) as (
  select v.ride_no, v.series_no, v.actor, today + coalesce(v.fixed_day, weekdays[v.weekday]),
    v.seats_taken, v.kind
  from offsets cross join (values
    (100, 11, 1,   1, null, 0, 'weekdays'), -- direct R1
    (101, 11, 1,   2, null, 3, 'weekdays'), -- cancellation and replacement
    (102, 11, 1,   3, null, 4, 'weekdays'), -- full
    (103, 11, 1,   4, null, 0, 'weekdays'), -- declined
    (104, 16, 1,   5, null, 0, 'weekdays'), -- ride cancelled earlier than series
    (105, 16, 1,   6, null, 2, 'weekdays'), -- recovery: scheduled on stopped series
    (106, 16, 1, null,  -1, 1, 'weekdays'), -- series-stop tie
    (107, 11, 1,   7, null, 1, 'weekdays'), -- next after 101 cancellation
    (108, 14, 1, null, -29, 0, 'once'),
    (109, 15, 1,   8, null, 0, 'once'),    -- crosses departure
    (110, 17, 1, null, -31, 0, 'once'),
    (111, 11, 1,   9, null, 0, 'weekdays'), -- 47h after closing
    (112, 11, 1,  10, null, 0, 'weekdays'), -- 49h after closing, with replacement
    (113, 12, 1, null, -45, 0, 'weekdays'), -- old active series
    (114, 13, 4, null, -60, 0, 'weekdays'), -- long-ineligible owner's series
    (115, 18, 1, null, -46, 0, 'weekdays'), -- second old active series
    (116, 11, 1,  11, null, 0, 'weekdays'), -- cancelled on active series
    (117, 16, 1, null,  -2, 0, 'weekdays')  -- departure wins before the series stop
  ) v(ride_no, series_no, actor, weekday, fixed_day, seats_taken, kind)
  union all
  select n, 11, 1, today + weekdays[n - 989], 0, 'weekdays'
  from offsets cross join generate_series(1001, 1051) n
)
select *, (ride_date + time '12:00') at time zone 'Africa/Cairo' as departs_at from days;

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, pickup_note, notes, created_at,
  published_ride_id, published_ride_count)
select pg_temp.reader_id(series_no), pg_temp.reader_id(actor), pg_temp.reader_id(series_no + 30),
  pg_temp.reader_id(10), 'a_to_b', min(ride_date), time '12:00', 0, 4, kind,
  'Safe driver pickup', 'Safe ride notes',
  now() - case when series_no in (12, 13) then interval '80 days' else interval '70 days' end,
  (array_agg(pg_temp.reader_id(ride_no) order by ride_date))[1], count(*)::smallint
from pg_temp.reader_days
group by series_no, actor, kind;

insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, seats_taken, share_code)
select pg_temp.reader_id(ride_no), pg_temp.reader_id(series_no), pg_temp.reader_id(actor),
  pg_temp.reader_id(10), 'a_to_b', ride_date, departs_at, 4, seats_taken, 'RD' || lpad(ride_no::text, 6, '0')
from pg_temp.reader_days;
set constraints all immediate;

update public.ride_series
set status = 'cancelled', cancelled_at = (select departs_at from pg_temp.reader_days where ride_no = 106)
where id = pg_temp.reader_id(16);
update public.rides
set status = 'cancelled', cancelled_at = case when id = pg_temp.reader_id(104)
  then (select departs_at - interval '1 hour' from pg_temp.reader_days where ride_no = 106)
  else now() - interval '1 hour' end
where id in (pg_temp.reader_id(104), pg_temp.reader_id(116));

insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id,
  seats, status, created_at, decided_at, closed_at, closed_by_side, pickup_text, message)
select pg_temp.reader_id(request_no), pg_temp.reader_id(v.actor), pg_temp.reader_id(request_no + 500),
  pg_temp.reader_id(d.series_no), pg_temp.reader_id(v.ride_no), v.seats, v.status, v.created_at,
  case when v.status in ('accepted', 'declined') then coalesce(v.closed_at, v.created_at + interval '1 hour') end,
  v.closed_at, case v.status when 'declined' then 'owner' when 'withdrawn' then 'rider' end,
  case when request_no = 201 then 'RIDER PICKUP SECRET' end,
  case when request_no = 201 then 'RIDER MESSAGE SECRET' end
from (values
  (201, 2, 101, 2, 'accepted',  now() - interval '4 days',  null::timestamptz),
  (202, 3, 101, 1, 'accepted',  now() - interval '4 days',  null),
  (204, 5, 101, 1, 'pending',   now() - interval '3 days',  null),
  (205, 5, 101, 1, 'withdrawn', now() - interval '2 days',  now() - interval '2 hours'),
  (206, 3, 102, 4, 'accepted',  now() - interval '4 days',  null),
  (207, 2, 103, 1, 'declined',  now() - interval '3 days',  now() - interval '3 hours'),
  (208, 2, 104, 1, 'pending',   now() - interval '4 days',  null),
  (209, 2, 105, 1, 'pending',   now() - interval '4 days',  null),
  (210, 3, 105, 2, 'accepted',  now() - interval '4 days',  null),
  (211, 2, 106, 1, 'pending',   now() - interval '4 days',  null),
  (212, 3, 106, 1, 'accepted',  now() - interval '4 days',  null),
  (213, 2, 107, 1, 'accepted',  now() - interval '4 days',  null),
  (214, 2, 108, 1, 'declined',  now() - interval '31 days', now() - interval '30 days'),
  (215, 2, 109, 1, 'pending',   now() - interval '4 days',  null),
  (216, 2, 110, 1, 'declined',  now() - interval '33 days', now() - interval '32 days'),
  (217, 2, 111, 1, 'withdrawn', now() - interval '4 days',  now() - interval '47 hours'),
  (218, 2, 112, 1, 'withdrawn', now() - interval '4 days',  now() - interval '49 hours'),
  (219, 2, 112, 1, 'pending',   now() - interval '1 day',   null),
  (220, 2, 117, 1, 'pending',   now() - interval '4 days',  null)
) v(request_no, actor, ride_no, seats, status, created_at, closed_at)
join pg_temp.reader_days d using (ride_no);

insert into public.seat_holds(id, request_id, ride_id, seats, status, created_at)
select pg_temp.reader_id(5000 + v.request_no), q.id, q.ride_id, q.seats, 'held', q.decided_at
from (values (201), (202), (206), (210), (212), (213)) v(request_no)
join public.seat_requests q on q.id = pg_temp.reader_id(v.request_no);

create function pg_temp.reader_call(actor integer, statement text) returns jsonb language plpgsql as $$
declare response jsonb;
begin
  perform pg_temp.reader_claims(actor);
  set local role authenticated;
  execute statement into response;
  reset role;
  perform pg_temp.reader_claims(null);
  return response;
end
$$;

create function pg_temp.reader_status(actor integer, ride_no integer) returns jsonb language sql as $$
  select pg_temp.reader_call(actor, format('select public.get_my_ride_status(%L::uuid)', pg_temp.reader_id(ride_no)))
$$;
create function pg_temp.reader_list(actor integer, ride_no integer) returns jsonb language sql as $$
  select pg_temp.reader_call(actor, format('select public.list_ride_requests(%L::uuid)', pg_temp.reader_id(ride_no)))
$$;
create function pg_temp.reader_request(actor integer, request_no integer) returns jsonb language sql as $$
  select pg_temp.reader_call(actor, format('select public.get_seat_request(%L::uuid)', pg_temp.reader_id(request_no)))
$$;
create function pg_temp.reader_lookup(actor integer, request_no integer) returns jsonb language sql as $$
  select pg_temp.reader_call(actor, format('select public.get_request_by_client_id(%L::uuid)', pg_temp.reader_id(request_no + 500)))
$$;
create function pg_temp.reader_trips(actor integer, tab text, after_at timestamptz default null,
  after_key text default null, page_limit integer default 50) returns jsonb language sql as $$
  select pg_temp.reader_call(actor, format('select public.list_my_trips(%L::text, %L::timestamptz, %L::text, %L::int)',
    tab, after_at, after_key, page_limit))
$$;
create function pg_temp.reader_series(actor integer) returns jsonb language sql as $$
  select pg_temp.reader_call(actor, 'select public.list_my_series()')
$$;

create function pg_temp.reader_snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'accounts', (select jsonb_agg(to_jsonb(a) order by a.user_id) from public.accounts a),
    'requests', (select jsonb_agg(to_jsonb(q) order by q.id) from public.seat_requests q),
    'holds', (select jsonb_agg(to_jsonb(h) order by h.id) from public.seat_holds h),
    'rides', (select jsonb_agg(to_jsonb(r) order by r.id) from public.rides r),
    'series', (select jsonb_agg(to_jsonb(s) order by s.id) from public.ride_series s),
    'cancellations', (select jsonb_agg(to_jsonb(c) order by c.id) from public.cancellations c),
    'events', (select jsonb_agg(to_jsonb(e) order by e.id) from public.pilot_events e))
$$;

create temp table reader_observed(name text primary key, response jsonb not null);
create function pg_temp.reader_result(label text) returns jsonb language sql stable as $$
  select response from pg_temp.reader_observed where name = label
$$;

-- Array helpers preserve response order and distinguish null from an empty list.
create function pg_temp.reader_keys(v jsonb, expected text[]) returns boolean language sql immutable as $$
  select coalesce(jsonb_typeof(v) = 'object' and
    (select array_agg(k order by k) from jsonb_object_keys(case when jsonb_typeof(v) = 'object' then v end) k)
      = (select array_agg(k order by k) from unnest(expected) k), false)
$$;
create function pg_temp.reader_values(v jsonb, field text) returns text[] language sql immutable strict as $$
  select coalesce(array_agg(item->>field order by position), array[]::text[])
  from jsonb_array_elements(v) with ordinality as items(item, position)
$$;
create function pg_temp.reader_ids(variadic ids integer[]) returns text[] language sql immutable as $$
  select array(select pg_temp.reader_id(n)::text from unnest(ids) with ordinality v(n, position) order by position)
$$;
create function pg_temp.reader_item(v jsonb, key text) returns jsonb language sql immutable strict as $$
  select item from jsonb_array_elements(v->'items') item where item->>'item_key' = key
$$;
create function pg_temp.reader_projection_keys(v jsonb) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array[
    'ride_id','share_code','route_id','direction','from_name','from_area','to_name','to_area','duration_minutes',
    'ride_date','departure_time','departs_at','flex_minutes','seats_offered','seats_left','repeat','pickup_note',
    'notes','created_at','state','is_own','owner_display','owner_initials','owner_member_since',
    'owner_phone_verified','car_label'])
$$;
create function pg_temp.reader_person_keys(v jsonb) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array['display','initials','member_since','phone_verified'])
$$;
create function pg_temp.reader_request_keys(v jsonb, viewer text) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array[
    'request_id','seats','state','expired_cause','closed_by_side','created_at','decided_at','closed_at',
    'ride_id','ride_date','pickup_text','message','role','ride','day_state','series_id','series_repeat',
    'series_status','hold','last_cancel_reason'] ||
    case viewer when 'rider' then array['client_request_id','driver','cancellable'] else array['rider'] end)
    and v->>'role' = viewer
    and pg_temp.reader_person_keys(v->case viewer when 'rider' then 'driver' else 'rider' end)
    and pg_temp.reader_projection_keys(v->'ride')
    and (v->'hold' = 'null'::jsonb or pg_temp.reader_keys(v->'hold', array['state','by','cancelled_at']))
$$;
create function pg_temp.reader_status_keys(v jsonb, owner boolean) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array['ride','is_owner','day_state','seats_left','can_request','requests','owner'])
    and pg_temp.reader_projection_keys(v->'ride') and v->'is_owner' = to_jsonb(owner)
    and case when owner then pg_temp.reader_keys(v->'owner',
      array['series_id','series_repeat','series_status','pending_count','riders_count'])
      else v->'owner' = 'null'::jsonb end
    and jsonb_typeof(v->'requests') = 'array'
    and not exists (select from jsonb_array_elements(v->'requests') item
      where pg_temp.reader_request_keys(item, 'rider') is distinct from true)
$$;
create function pg_temp.reader_day_keys(v jsonb) returns boolean language sql immutable as $$
  select jsonb_typeof(v) = 'array' and not exists (select from jsonb_array_elements(v) item
    where not pg_temp.reader_keys(item, array['ride_id','ride_date','departure_time','seats_taken']))
$$;

-- Gate probes use owner execution without JWT claims to reach the function
-- body, and authenticated callers for the profile and argument checks.
create temp table reader_rpc(name text primary key, statement text not null, null_statement text);
insert into pg_temp.reader_rpc values
  ('status', format('select public.get_my_ride_status(%L::uuid)', pg_temp.reader_id(101)),
    'select public.get_my_ride_status(null)'),
  ('list', format('select public.list_ride_requests(%L::uuid)', pg_temp.reader_id(101)),
    'select public.list_ride_requests(null)'),
  ('request', format('select public.get_seat_request(%L::uuid)', pg_temp.reader_id(201)),
    'select public.get_seat_request(null)'),
  ('lookup', format('select public.get_request_by_client_id(%L::uuid)', pg_temp.reader_id(701)),
    'select public.get_request_by_client_id(null)'),
  ('series', 'select public.list_my_series()', null),
  ('trips', 'select public.list_my_trips(''upcoming'')', 'select public.list_my_trips(null)');
grant select on pg_temp.reader_rpc to authenticated;

insert into pg_temp.reader_observed values ('before-direct', pg_temp.reader_snapshot());
insert into pg_temp.reader_observed values ('direct', pg_temp.reader_status(2, 100));

select is(pg_temp.reader_snapshot(), pg_temp.reader_result('before-direct'),
  'readers:f68:no-event direct R1 leaves ride_viewed and all other rows unchanged');
insert into pg_temp.reader_observed values ('legacy-ride', pg_temp.reader_call(2,
  format('select public.get_ride(%L::uuid, %L)', pg_temp.reader_id(100), 'list')));
select ok(pg_temp.reader_status_keys(pg_temp.reader_result('direct'), false)
  and pg_temp.reader_result('direct')->'requests' = '[]'::jsonb
  and pg_temp.reader_result('direct')->>'can_request' = 'ok'
  and pg_temp.reader_result('direct')->>'day_state' = 'available'
  and pg_temp.reader_result('direct')->'seats_left' = '4'::jsonb,
  'readers:f68:direct-shape direct status has the full projection and empty rider requests');
select ok(pg_temp.reader_result('direct')->'ride' = pg_temp.reader_result('legacy-ride')
  and pg_temp.reader_result('direct')->'ride' @>
    '{"from_name":"Readers origin","to_name":"Readers destination","repeat":"weekdays",
      "departure_time":"12:00:00","pickup_note":"Safe driver pickup","car_label":"Safe car type",
      "owner_display":"Private S.","owner_phone_verified":true}'::jsonb,
  'readers:f68:direct-summary direct status matches get_ride including the route time repeat and pickup');

insert into pg_temp.reader_observed values ('before-initial-reads', pg_temp.reader_snapshot());

select throws_ok(coalesce(rpc.null_statement, rpc.statement), 'P0001', 'not_authenticated', v.description)
from (values
  ('status',  'readers:auth:status status authenticates before required argument validation'),
  ('list',    'readers:auth:list request list authenticates before required argument validation'),
  ('request', 'readers:auth:request request detail authenticates before required argument validation'),
  ('lookup',  'readers:auth:lookup reconciliation still requires authentication'),
  ('series',  'readers:auth:series series list requires authentication'),
  ('trips',   'readers:auth:trips trips authenticate before required argument validation')
) v(name, description)
join pg_temp.reader_rpc rpc using (name);

select pg_temp.reader_claims(2);
set local role authenticated;
select throws_ok(rpc.null_statement, 'P0001', 'missing_argument', v.description)
from (values
  ('status',  'readers:argument:status ride id is required'),
  ('list',    'readers:argument:list owner ride id is required'),
  ('request', 'readers:argument:request request id is required'),
  ('lookup',  'readers:argument:lookup client request id is required'),
  ('trips',   'readers:argument:trips tab is required')
) v(name, description) join pg_temp.reader_rpc rpc using (name);
select throws_ok('select public.list_my_trips(''other'')', 'P0001', 'invalid_tab',
  'readers:argument:tab unknown trips tab is refused');
select throws_ok('select public.list_my_trips(''upcoming'', now(), null)', 'P0001', 'invalid_cursor',
  'readers:argument:cursor-no-key cursor timestamp requires a key');
select throws_ok('select public.list_my_trips(''upcoming'', null, ''trip:x'')', 'P0001', 'invalid_cursor',
  'readers:argument:cursor-no-time cursor key requires a timestamp');
select throws_ok('select public.list_my_trips(''upcoming'', null, null, 0)', 'P0001', 'invalid_limit',
  'readers:argument:limit-low limit zero is refused');
select throws_ok('select public.list_my_trips(''upcoming'', null, null, 51)', 'P0001', 'invalid_limit',
  'readers:argument:limit-high limit above 50 is refused');
reset role;

select pg_temp.reader_claims(4);
set local role authenticated;
select throws_ok(format('select public.get_seat_request(%L::uuid)', pg_temp.reader_id(201)),
  'P0001', 'request_not_found', 'readers:outsider:request-existing unrelated rider cannot read a real request');
select throws_ok(format('select public.get_seat_request(%L::uuid)', pg_temp.reader_id(999)),
  'P0001', 'request_not_found', 'readers:outsider:request-missing missing request gives the same error');
select throws_ok(format('select public.list_ride_requests(%L::uuid)', pg_temp.reader_id(101)),
  'P0001', 'ride_not_found', 'readers:outsider:list-existing foreign ride request list is hidden');
select throws_ok(format('select public.list_ride_requests(%L::uuid)', pg_temp.reader_id(999)),
  'P0001', 'ride_not_found', 'readers:outsider:list-missing missing ride list gives the same error');
select throws_ok(format('select public.get_my_ride_status(%L::uuid)', pg_temp.reader_id(999)),
  'P0001', 'ride_not_found', 'readers:outsider:status-missing unknown ride status is refused');
reset role;
select pg_temp.reader_claims(null);

insert into pg_temp.reader_observed values
  ('outsider', pg_temp.reader_status(4, 101)),
  ('owner-before', pg_temp.reader_status(1, 101)),
  ('list-before', pg_temp.reader_list(1, 101)),
  ('rider-open', pg_temp.reader_status(2, 101)),
  ('rider-both', pg_temp.reader_status(5, 101)),
  ('rider-closed', pg_temp.reader_status(2, 103)),
  ('full', pg_temp.reader_status(2, 102)),
  ('detail-rider', pg_temp.reader_request(2, 201)),
  ('detail-owner', pg_temp.reader_request(1, 201)),
  ('lookup-foreign', pg_temp.reader_lookup(4, 201)),
  ('lookup-unknown', pg_temp.reader_lookup(4, 999));

select ok(pg_temp.reader_status_keys(pg_temp.reader_result('outsider'), false)
  and pg_temp.reader_result('outsider')->'requests' = '[]'::jsonb
  and pg_temp.reader_result('outsider')->>'can_request' = 'phone_unverified',
  'readers:outsider:shared-status eligible profile can read the shared summary without private requests');
select ok(pg_temp.reader_status_keys(pg_temp.reader_result('owner-before'), true)
  and pg_temp.reader_result('owner-before')->'requests' = '[]'::jsonb
  and pg_temp.reader_result('owner-before')->>'can_request' = 'own_ride'
  and pg_temp.reader_result('owner-before')->'owner' @> jsonb_build_object(
    'series_id', pg_temp.reader_id(11), 'series_repeat', 'weekdays', 'series_status', 'active',
    'pending_count', 1, 'riders_count', 2),
  'readers:status:owner exact owner status reports two held riders occupying three seats');
select ok(pg_temp.reader_status_keys(pg_temp.reader_result('rider-open'), false)
  and pg_temp.reader_values(pg_temp.reader_result('rider-open')->'requests', 'request_id') = pg_temp.reader_ids(201)
  and pg_temp.reader_result('rider-open')->>'can_request' = 'already_requested',
  'readers:status:open the open latest request occurs exactly once and blocks requesting on this day');
select ok(pg_temp.reader_status_keys(pg_temp.reader_result('rider-both'), false)
  and pg_temp.reader_values(pg_temp.reader_result('rider-both')->'requests', 'request_id') = pg_temp.reader_ids(204, 205)
  and pg_temp.reader_values(pg_temp.reader_result('rider-both')->'requests', 'state') = array['pending','withdrawn']
  and pg_temp.reader_result('rider-both')->>'can_request' = 'already_requested',
  'readers:status:both open request precedes a different newer closed request');
select ok(pg_temp.reader_status_keys(pg_temp.reader_result('rider-closed'), false)
  and pg_temp.reader_values(pg_temp.reader_result('rider-closed')->'requests', 'request_id') = pg_temp.reader_ids(207)
  and pg_temp.reader_result('rider-closed')->>'can_request' = 'already_declined',
  'readers:status:closed the latest declined request stays reachable and blocks a new request');
select ok(pg_temp.reader_status_keys(pg_temp.reader_result('full'), false)
  and pg_temp.reader_result('full') @>
    '{"day_state":"full","seats_left":0,"can_request":"ride_unavailable","requests":[]}'::jsonb,
  'readers:f73:full a full open ride reports zero seats and cannot be requested');

select ok(pg_temp.reader_request_keys(pg_temp.reader_result('detail-rider'), 'rider')
  and pg_temp.reader_result('detail-rider') @> jsonb_build_object(
    'client_request_id', pg_temp.reader_id(701), 'state', 'accepted', 'cancellable', true,
    'hold', '{"state":"confirmed","by":null,"cancelled_at":null}'::jsonb, 'last_cancel_reason', null),
  'readers:keys:request-rider exact rider request includes own key and cancellable confirmed hold');
select ok(pg_temp.reader_request_keys(pg_temp.reader_result('detail-owner'), 'owner')
  and pg_temp.reader_result('detail-owner') @> '{"state":"accepted","hold":{"state":"confirmed"}}'::jsonb,
  'readers:keys:request-owner exact owner request includes the rider person view');
select ok(pg_temp.reader_result('detail-rider')->'driver' = jsonb_build_object(
    'display', 'Private S.', 'initials', 'PS', 'phone_verified', true,
    'member_since', (select to_char(created_at at time zone 'Africa/Cairo', 'Mon YYYY')
      from public.accounts where user_id = pg_temp.reader_id(1)))
  and pg_temp.reader_result('detail-owner')->'rider' = jsonb_build_object(
    'display', 'Viewing S.', 'initials', 'VS', 'phone_verified', true,
    'member_since', (select to_char(created_at at time zone 'Africa/Cairo', 'Mon YYYY')
      from public.accounts where user_id = pg_temp.reader_id(2))),
  'readers:person:values persons expose initials abbreviated names membership month and verification');

select is(pg_temp.reader_result('lookup-foreign'), '{"request":null}'::jsonb,
  'readers:lookup:foreign foreign client key returns a null request');
select is(pg_temp.reader_result('lookup-unknown'), pg_temp.reader_result('lookup-foreign'),
  'readers:lookup:unknown missing and foreign client keys have identical envelopes');
select is(pg_temp.reader_snapshot(), pg_temp.reader_result('before-initial-reads'),
  'readers:writes:initial status request detail list lookup and failed probes preserve rows and counts');

-- Reconcile a committed send with each gate disabled independently.
update public.accounts set phone_verified = false where user_id = pg_temp.reader_id(2);
insert into pg_temp.reader_observed values
  ('lookup-unverified', pg_temp.reader_lookup(2, 201)),
  ('status-unverified', pg_temp.reader_status(2, 101));
select ok(pg_temp.reader_keys(pg_temp.reader_result('lookup-unverified'), array['request'])
  and pg_temp.reader_result('lookup-unverified')->'request' = pg_temp.reader_result('detail-rider')
  and pg_temp.reader_result('status-unverified')->>'can_request' = 'phone_unverified',
  'readers:lookup:phone no phone gate on reconciliation and status disables new requests');

update public.accounts set phone_verified = true, profile_completed_at = null
where user_id = pg_temp.reader_id(2);
insert into pg_temp.reader_observed values ('lookup-incomplete', pg_temp.reader_lookup(2, 201));
select ok(pg_temp.reader_keys(pg_temp.reader_result('lookup-incomplete'), array['request'])
  and pg_temp.reader_result('lookup-incomplete')->'request' = pg_temp.reader_result('detail-rider'),
  'readers:lookup:profile no profile gate on reconciliation');
select pg_temp.reader_claims(2);
set local role authenticated;
select throws_ok(rpc.statement, 'P0001', 'profile_incomplete', v.description)
from (values
  ('status',  'readers:profile:status incomplete profile cannot read ride status'),
  ('list',    'readers:profile:list profile gate precedes owner ride lookup'),
  ('request', 'readers:profile:request incomplete profile cannot read request detail'),
  ('series',  'readers:profile:series incomplete profile cannot list series'),
  ('trips',   'readers:profile:trips incomplete profile cannot list trips')
) v(name, description) join pg_temp.reader_rpc rpc using (name);
reset role;
select pg_temp.reader_claims(null);
update public.accounts set profile_completed_at = now() where user_id = pg_temp.reader_id(2);

-- Run the real rider cancellation before inserting the replacement as owner.
-- The bulk requests are owner fixtures so write rate limits do not mask paging.
insert into pg_temp.reader_observed values ('rider-cancel', pg_temp.reader_call(2,
  format('select public.cancel_my_seat(%L::uuid, %L)', pg_temp.reader_id(201), 'change_of_plans')));
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id,
  seats, created_at)
select pg_temp.reader_id(v.request_no), pg_temp.reader_id(2), pg_temp.reader_id(v.request_no + 500),
  pg_temp.reader_id(d.series_no), pg_temp.reader_id(d.ride_no), 1, clock_timestamp()
from (
  select 203 as request_no, 101 as ride_no
  union all select n + 2000, n from generate_series(1001, 1051) n
) v join pg_temp.reader_days d using (ride_no);

create function pg_temp.reader_list_keys(v jsonb) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array['ride','day_state','series','pending','recent','riders','cancellable_days'])
    and pg_temp.reader_projection_keys(v->'ride')
    and pg_temp.reader_keys(v->'series', array['series_id','repeat','status'])
    and pg_temp.reader_day_keys(v->'cancellable_days')
    and jsonb_typeof(v->'pending') = 'array' and not exists (
      select from jsonb_array_elements(v->'pending') item
      where pg_temp.reader_request_keys(item, 'owner') is distinct from true)
    and jsonb_typeof(v->'recent') = 'array' and not exists (
      select from jsonb_array_elements(v->'recent') item where
      not (pg_temp.reader_keys(item, array['request_id','rider','seats','state','closed_by_side','closed_at'])
      and pg_temp.reader_person_keys(item->'rider')))
    and jsonb_typeof(v->'riders') = 'array' and not exists (
      select from jsonb_array_elements(v->'riders') item where
      not (pg_temp.reader_keys(item, array['request_id','rider','seats','hold_state','by','cancelled_at'])
      and pg_temp.reader_person_keys(item->'rider')))
$$;
create function pg_temp.reader_series_keys(v jsonb) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array['series']) and jsonb_typeof(v->'series') = 'array'
    and not exists (select from jsonb_array_elements(v->'series') item
      where (pg_temp.reader_keys(item, array['series_id','repeat','status','from_name','to_name','direction',
        'departure_time','first_date','seats_offered','riders_upcoming','next_ride_id','cancellable_days'])
        and pg_temp.reader_day_keys(item->'cancellable_days')) is distinct from true)
$$;
create function pg_temp.reader_trip_item_keys(v jsonb) returns boolean language sql immutable as $$
  select case v->>'type'
    when 'trip' then pg_temp.reader_keys(v, array['type','item_key','sort_at','request'])
      and pg_temp.reader_request_keys(v->'request', 'rider')
      and v->>'item_key' = 'trip:' || (v#>>'{request,request_id}')
      and v->'sort_at' = v#>'{request,ride,departs_at}'
    when 'drive' then pg_temp.reader_keys(v, array['type','item_key','sort_at','ride','series_id',
      'day_state','seats_taken','seats_offered','pending_count'])
      and pg_temp.reader_projection_keys(v->'ride')
      and v->>'item_key' = 'drive:' || (v#>>'{ride,ride_id}')
      and v->'sort_at' = v#>'{ride,departs_at}'
    else false end
$$;
create function pg_temp.reader_page_keys(v jsonb) returns boolean language sql immutable as $$
  select pg_temp.reader_keys(v, array['items','next_cursor','next'])
    and jsonb_typeof(v->'items') = 'array' and not exists (
      select from jsonb_array_elements(v->'items') item
      where pg_temp.reader_trip_item_keys(item) is distinct from true)
    and case when v->'items' = '[]'::jsonb then v->'next_cursor' = 'null'::jsonb
      else v->'next_cursor' = jsonb_build_object(
        'sort_at', v#>'{items,-1,sort_at}', 'item_key', v#>'{items,-1,item_key}') end
    and (v->'next' = 'null'::jsonb or pg_temp.reader_trip_item_keys(v->'next'))
$$;
create function pg_temp.reader_after(actor integer, tab text, label text, page_limit integer default 50)
returns jsonb language sql as $$
  select pg_temp.reader_trips(actor, tab, (v#>>'{next_cursor,sort_at}')::timestamptz,
    v#>>'{next_cursor,item_key}', page_limit)
  from (select pg_temp.reader_result(label) as v) page
$$;

insert into pg_temp.reader_observed values ('before-page-reads', pg_temp.reader_snapshot());
insert into pg_temp.reader_observed values
  ('owner-after', pg_temp.reader_status(1, 101)),
  ('list-after', pg_temp.reader_list(1, 101)),
  ('lookup-cancelled', pg_temp.reader_lookup(2, 201)),
  ('lookup-old', pg_temp.reader_lookup(2, 218)),
  ('lookup-replacement', pg_temp.reader_lookup(2, 219)),
  ('list-47h', pg_temp.reader_list(1, 111)),
  ('list-49h', pg_temp.reader_list(1, 112)),
  ('boundary-1', pg_temp.reader_trips(2, 'upcoming', null, null, 1)),
  ('boundary-2', pg_temp.reader_trips(2, 'upcoming', (select departs_at from pg_temp.reader_days where ride_no = 101),
    'trip:' || pg_temp.reader_id(201), 1)),
  ('page-1', pg_temp.reader_call(2, 'select public.list_my_trips(''upcoming'')')),
  ('drive-page', pg_temp.reader_trips(1, 'upcoming')),
  ('series-owner', pg_temp.reader_series(1)),
  ('series-ineligible', pg_temp.reader_series(4)),
  ('series-rider', pg_temp.reader_series(2));
insert into pg_temp.reader_observed values ('page-2', pg_temp.reader_after(2, 'upcoming', 'page-1'));
insert into pg_temp.reader_observed values ('page-end', pg_temp.reader_after(2, 'upcoming', 'page-2'));

select ok(pg_temp.reader_list_keys(pg_temp.reader_result('list-after'))
  and pg_temp.reader_values(pg_temp.reader_result('list-after')->'pending', 'request_id') = pg_temp.reader_ids(204, 203)
  and pg_temp.reader_result('list-after')->'series' =
    jsonb_build_object('series_id', pg_temp.reader_id(11), 'repeat', 'weekdays', 'status', 'active')
  and (pg_temp.reader_result('owner-after')#>>'{owner,pending_count}')::integer
    = jsonb_array_length(pg_temp.reader_result('list-after')->'pending'),
  'readers:keys:list exact owner list and nested keys with oldest pending first and matching count');
select ok(pg_temp.reader_result('list-after')->'recent' @> jsonb_build_array(
  jsonb_build_object('request_id', pg_temp.reader_id(201), 'state', 'cancelled', 'closed_by_side', 'rider'),
  jsonb_build_object('request_id', pg_temp.reader_id(205), 'state', 'withdrawn', 'closed_by_side', 'rider')),
  'readers:list:recent recent includes both cancellation and withdrawal history');
select ok(pg_temp.reader_values(pg_temp.reader_result('list-47h')->'recent', 'request_id') = pg_temp.reader_ids(217)
  and pg_temp.reader_result('list-49h')->'recent' = '[]'::jsonb,
  'readers:list:recent-window recently closed requests are visible inside 48 hours only');
select ok(pg_temp.reader_result('owner-after')->'owner' @> '{"riders_count":1}'::jsonb
  and pg_temp.reader_result('owner-after')->'seats_left' = '3'::jsonb
  and pg_temp.reader_values(pg_temp.reader_result('list-after')->'riders', 'request_id') = pg_temp.reader_ids(202, 201)
  and pg_temp.reader_values(pg_temp.reader_result('list-after')->'riders', 'hold_state') = array['confirmed','cancelled']
  and pg_temp.reader_result('list-after')->'riders'->1 @> '{"by":"rider"}'::jsonb
  and pg_temp.reader_result('list-after')#>'{riders,1,cancelled_at}' =
    pg_temp.reader_result('lookup-cancelled')#>'{request,hold,cancelled_at}',
  'readers:f91:riders-count cancelling two seats removes one held rider and preserves cancellation history');
select ok(pg_temp.reader_request_keys(pg_temp.reader_result('lookup-cancelled')->'request', 'rider')
  and pg_temp.reader_result('lookup-cancelled')->'request' @> jsonb_build_object(
    'request_id', pg_temp.reader_id(201), 'state', 'cancelled', 'cancellable', false,
    'hold', '{"state":"cancelled","by":"rider"}'::jsonb, 'last_cancel_reason', null)
  and pg_temp.reader_result('lookup-cancelled')->'request' = pg_temp.reader_request(2, 201)
  and pg_temp.reader_request(1, 201)->>'last_cancel_reason' = 'change_of_plans',
  'readers:lookup:cancelled cancelled key remains reachable and only the other side sees the reason');
select ok(pg_temp.reader_keys(pg_temp.reader_result('lookup-old'), array['request'])
  and pg_temp.reader_request_keys(pg_temp.reader_result('lookup-old')->'request', 'rider')
  and pg_temp.reader_result('lookup-old')->'request' @> jsonb_build_object(
    'request_id', pg_temp.reader_id(218), 'client_request_id', pg_temp.reader_id(718), 'state', 'withdrawn')
  and pg_temp.reader_result('lookup-replacement')->'request' @> jsonb_build_object(
    'request_id', pg_temp.reader_id(219), 'client_request_id', pg_temp.reader_id(719), 'state', 'pending')
  and (pg_temp.reader_result('lookup-old')#>>'{request,closed_at}')::timestamptz < clock_timestamp() - interval '48 hours',
  'readers:lookup:withdrawn original withdrawn key reconciles after replacement and after 48 hours');

select ok(pg_temp.reader_page_keys(pg_temp.reader_result('boundary-1'))
  and pg_temp.reader_page_keys(pg_temp.reader_result('boundary-2'))
  and pg_temp.reader_after(2, 'upcoming', 'boundary-1', 1) = pg_temp.reader_result('boundary-2')
  and pg_temp.reader_values(pg_temp.reader_result('boundary-1')->'items', 'item_key') =
    array['trip:' || pg_temp.reader_id(201)]
  and pg_temp.reader_values(pg_temp.reader_result('boundary-2')->'items', 'item_key') =
    array['trip:' || pg_temp.reader_id(203)]
  and pg_temp.reader_result('boundary-1')#>'{items,0,sort_at}' =
    pg_temp.reader_result('boundary-2')#>'{items,0,sort_at}',
  'readers:f69:same-day limit one and the returned cursor split two distinct trip keys at the same instant');
select ok(pg_temp.reader_page_keys(pg_temp.reader_result('page-1'))
  and pg_temp.reader_page_keys(pg_temp.reader_result('page-2'))
  and pg_temp.reader_page_keys(pg_temp.reader_result('page-end'))
  and jsonb_array_length(pg_temp.reader_result('page-1')->'items') = 50
  and pg_temp.reader_result('page-end')->'items' = '[]'::jsonb
  and pg_temp.reader_values((pg_temp.reader_result('page-1')->'items') ||
    (pg_temp.reader_result('page-2')->'items'), 'item_key') =
      array(select 'trip:' || id from unnest(pg_temp.reader_ids(201, 203, 207, 208, 209, 213, 215, 217, 219)) id)
      || array(select 'trip:' || pg_temp.reader_id(n) from generate_series(3001, 3051) n order by n),
  'readers:f69:over-fifty complete traversal yields every expected key once in order across the default limit');
select ok(pg_temp.reader_result('boundary-1')->'next' =
    pg_temp.reader_item(pg_temp.reader_result('page-1'), 'trip:' || pg_temp.reader_id(213))
  and pg_temp.reader_result('boundary-1')->'next' = pg_temp.reader_result('boundary-2')->'next'
  and pg_temp.reader_result('boundary-1')->'next' = pg_temp.reader_result('page-1')->'next'
  and pg_temp.reader_result('boundary-1')->'next' = pg_temp.reader_result('page-2')->'next'
  and pg_temp.reader_result('boundary-1')->'next' = pg_temp.reader_result('page-end')->'next',
  'readers:f69:global-next the eligible confirmed trip is Next on every page including an empty page');

select ok(pg_temp.reader_page_keys(pg_temp.reader_result('drive-page'))
  and pg_temp.reader_result('drive-page')->'next' = pg_temp.reader_result('drive-page')#>'{items,0}'
  and pg_temp.reader_result('drive-page')#>>'{items,0,item_key}' = 'drive:' || pg_temp.reader_id(100)
  and pg_temp.reader_item(pg_temp.reader_result('drive-page'), 'drive:' || pg_temp.reader_id(101)) @>
    '{"day_state":"available","seats_taken":1,"seats_offered":4,"pending_count":2}'::jsonb
  and pg_temp.reader_item(pg_temp.reader_result('drive-page'), 'drive:' || pg_temp.reader_id(105))->>'day_state' = 'cancelled',
  'readers:trips:drive exact drive items use ride keys and keep future cancelled days in Upcoming');

select ok(pg_temp.reader_series_keys(pg_temp.reader_result('series-owner'))
  and pg_temp.reader_values(pg_temp.reader_result('series-owner')->'series', 'series_id') = pg_temp.reader_ids(12, 11, 18)
  and pg_temp.reader_result('series-owner')#>'{series,0}' @>
    '{"repeat":"weekdays","status":"active","cancellable_days":[],"next_ride_id":null,"riders_upcoming":0}'::jsonb
  and pg_temp.reader_result('series-owner')#>'{series,1}' @> jsonb_build_object(
    'repeat', 'weekdays', 'status', 'active', 'from_name', 'Readers origin', 'to_name', 'Readers destination',
    'direction', 'a_to_b', 'departure_time', '12:00:00', 'seats_offered', 4, 'riders_upcoming', 3,
    'next_ride_id', pg_temp.reader_id(100), 'first_date', (select ride_date from pg_temp.reader_days where ride_no = 100))
  and pg_temp.reader_result('series-rider') = '{"series":[]}'::jsonb,
  'readers:series:active exact active owned weekday items include old series and sort by creation then id');
select ok(pg_temp.reader_series_keys(pg_temp.reader_result('series-ineligible'))
  and pg_temp.reader_values(pg_temp.reader_result('series-ineligible')->'series', 'series_id') = pg_temp.reader_ids(13)
  and pg_temp.reader_result('series-ineligible')#>'{series,0}' @>
    '{"repeat":"weekdays","status":"active","cancellable_days":[],"next_ride_id":null,"riders_upcoming":0}'::jsonb,
  'readers:series:ineligible long-ineligible owner still sees a zero-day active series');

select ok((select array_agg(item->>'ride_id' order by item->>'ride_id')
    from jsonb_array_elements(pg_temp.reader_result('list-after')->'cancellable_days') item)
    = array(select pg_temp.reader_id(ride_no)::text from pg_temp.reader_days
      where series_no = 11 and ride_no <> 116 order by ride_no)
  and (select jsonb_agg(item order by item->>'ride_id')
    from jsonb_array_elements(pg_temp.reader_result('list-after')->'cancellable_days') item)
    = (select jsonb_agg(item order by item->>'ride_id')
      from jsonb_array_elements(pg_temp.reader_result('series-owner')#>'{series,1,cancellable_days}') item)
  and pg_temp.reader_result('list-after')->'cancellable_days' @> jsonb_build_array(jsonb_build_object(
    'ride_id', pg_temp.reader_id(101), 'departure_time', '12:00:00', 'seats_taken', 1,
    'ride_date', (select ride_date from pg_temp.reader_days where ride_no = 101))),
  'readers:cancel:days both lists use only the scheduled future days in the active series');
select is(pg_temp.reader_snapshot(), pg_temp.reader_result('before-page-reads'),
  'readers:writes:pages paging lists series status and lookups leave rows and counts unchanged');

insert into pg_temp.reader_observed values ('zero-day-stop', pg_temp.reader_call(4,
  format('select public.cancel_my_ride(%L::uuid, %L, null, %L)', pg_temp.reader_id(13), 'all', 'change_of_plans')));
select ok(pg_temp.reader_result('zero-day-stop') @> jsonb_build_object(
    'series_id', pg_temp.reader_id(13), 'series_status', 'cancelled')
  and pg_temp.reader_result('zero-day-stop')->'cancelled_ride_ids' = '[]'::jsonb
  and pg_temp.reader_series(4) = '{"series":[]}'::jsonb,
  'readers:series:stop-zero-days All rides succeeds for the listed zero-day series and removes it');

-- Revocation changes offerability and Next, but it does not change the
-- cancellable predicate. The same held seat on a stopped series differs.
update public.accounts set phone_verified = false where user_id = pg_temp.reader_id(1);
insert into pg_temp.reader_observed values ('before-withdrawn-reads', pg_temp.reader_snapshot());
insert into pg_temp.reader_observed values
  ('withdrawn-status', pg_temp.reader_status(2, 107)),
  ('withdrawn-rider-trips', pg_temp.reader_trips(2, 'upcoming')),
  ('withdrawn-drive-trips', pg_temp.reader_trips(1, 'upcoming')),
  ('withdrawn-series', pg_temp.reader_series(1)),
  ('withdrawn-list', pg_temp.reader_list(1, 107));
select ok(pg_temp.reader_result('withdrawn-status') @>
    '{"day_state":"withdrawn","can_request":"ride_unavailable",
      "ride":{"state":"withdrawn","car_label":null,"owner_phone_verified":false}}'::jsonb
  and pg_temp.reader_result('withdrawn-status')#>'{requests,0}' @>
    '{"state":"accepted","day_state":"withdrawn","hold":{"state":"unavailable"},"cancellable":true,
      "driver":{"phone_verified":false}}'::jsonb
  and pg_temp.reader_result('withdrawn-list')#>'{riders,0}' @> '{"hold_state":"unavailable"}'::jsonb,
  'readers:hold:withdrawn an unavailable hold on a withdrawn day remains cancellable with cars redacted');
select ok(pg_temp.reader_result('withdrawn-series')#>'{series,1}' @>
    '{"next_ride_id":null,"riders_upcoming":3}'::jsonb
  and pg_temp.reader_result('withdrawn-series')#>'{series,1,cancellable_days}' =
    pg_temp.reader_result('series-owner')#>'{series,1,cancellable_days}'
  and pg_temp.reader_result('withdrawn-rider-trips')->'next' = 'null'::jsonb
  and pg_temp.reader_result('withdrawn-drive-trips')->'next' = 'null'::jsonb,
  'readers:cancel:withdrawn offerability removes Next but keeps held riders and cancellable days');
select is(pg_temp.reader_snapshot(), pg_temp.reader_result('before-withdrawn-reads'),
  'readers:writes:withdrawn reads after revocation leave rows and counts unchanged');
update public.accounts set phone_verified = true where user_id = pg_temp.reader_id(1);

-- Capture Upcoming on the same pending request before its day leaves.
insert into pg_temp.reader_observed values ('before-clock-reads', pg_temp.reader_snapshot());
insert into pg_temp.reader_observed values
  ('clock-upcoming-before', pg_temp.reader_trips(2, 'upcoming')),
  ('clock-drive-before', pg_temp.reader_trips(1, 'upcoming'));
select ok(pg_temp.reader_item(pg_temp.reader_result('clock-upcoming-before'), 'trip:' || pg_temp.reader_id(215))
    ->'request' @> '{"state":"pending","day_state":"available","expired_cause":null,"cancellable":false}'::jsonb
  and pg_temp.reader_item(pg_temp.reader_result('clock-drive-before'), 'drive:' || pg_temp.reader_id(109))
    @> '{"pending_count":1,"day_state":"available"}'::jsonb,
  'readers:f74:before pending rider item and owner day are Upcoming before departure');
select is(pg_temp.reader_snapshot(), pg_temp.reader_result('before-clock-reads'),
  'readers:writes:before-departure Upcoming refresh leaves rows and counts unchanged');

-- Put the fixture at one second before wall time but after the transaction
-- timestamp. No production clock seam is needed, and a reader using now()
-- at any layer will disagree with the expected post-departure response.
select pg_sleep_until(transaction_timestamp() + interval '2 seconds');
with departure as (select clock_timestamp() - interval '1 second' as at)
update public.rides r set departs_at = d.at, ride_date = (d.at at time zone 'Africa/Cairo')::date
from departure d where r.id = pg_temp.reader_id(109);
update public.ride_series s set first_date = r.ride_date,
  departure_time = date_trunc('minute', r.departs_at at time zone 'Africa/Cairo')::time
from public.rides r where r.id = pg_temp.reader_id(109) and s.id = r.series_id;

insert into pg_temp.reader_observed values ('before-effective-reads', pg_temp.reader_snapshot());
insert into pg_temp.reader_observed values
  ('clock-upcoming-after', pg_temp.reader_trips(2, 'upcoming')),
  ('clock-past', pg_temp.reader_trips(2, 'past')),
  ('clock-past-limit', pg_temp.reader_trips(2, 'past', null, null, 1)),
  ('clock-drive-after', pg_temp.reader_trips(1, 'upcoming')),
  ('clock-drive-past', pg_temp.reader_trips(1, 'past')),
  ('clock-status', pg_temp.reader_status(2, 109)),
  ('clock-list', pg_temp.reader_list(1, 109)),
  ('clock-owner', pg_temp.reader_request(1, 215)),
  ('clock-lookup', pg_temp.reader_lookup(2, 215)),
  ('cancelled-list', pg_temp.reader_list(1, 104)),
  ('stopped-list', pg_temp.reader_list(1, 105)),
  ('stopped-hold', pg_temp.reader_request(3, 210)),
  ('tie-hold', pg_temp.reader_request(3, 212)),
  ('tie-list', pg_temp.reader_list(1, 106));
insert into pg_temp.reader_observed values ('clock-past-rest', pg_temp.reader_after(2, 'past', 'clock-past-limit'));

select ok(pg_temp.reader_item(pg_temp.reader_result('clock-upcoming-after'), 'trip:' || pg_temp.reader_id(215)) is null
  and pg_temp.reader_item(pg_temp.reader_result('clock-past'), 'trip:' || pg_temp.reader_id(215))
    ->'request' @> '{"state":"expired","expired_cause":"departed","day_state":"departed"}'::jsonb
  and pg_temp.reader_item(pg_temp.reader_result('clock-drive-after'), 'drive:' || pg_temp.reader_id(109)) is null
  and pg_temp.reader_item(pg_temp.reader_result('clock-drive-past'), 'drive:' || pg_temp.reader_id(109))
    @> '{"day_state":"departed","pending_count":0}'::jsonb
  and pg_temp.reader_result('clock-past')->'next' = 'null'::jsonb,
  'readers:f74:after the same items leave Upcoming and reach Past on the first post-departure refresh');
select ok(pg_temp.reader_page_keys(pg_temp.reader_result('clock-past'))
  and pg_temp.reader_page_keys(pg_temp.reader_result('clock-past-limit'))
  and pg_temp.reader_page_keys(pg_temp.reader_result('clock-past-rest'))
  and pg_temp.reader_values(pg_temp.reader_result('clock-past')->'items', 'item_key') =
    array(select 'trip:' || id from unnest(pg_temp.reader_ids(215, 211, 220, 214)) id)
  and ((pg_temp.reader_result('clock-past-limit')->'items') ||
       (pg_temp.reader_result('clock-past-rest')->'items')) = pg_temp.reader_result('clock-past')->'items'
  and pg_temp.reader_item(pg_temp.reader_result('clock-past'), 'trip:' || pg_temp.reader_id(214))
    #>>'{request,state}' = 'declined',
  'readers:f74:past-window descending traversal includes the 29-day decline and excludes the 31-day decline');

select ok((select departs_at > transaction_timestamp() and departs_at <= clock_timestamp()
    from public.rides where id = pg_temp.reader_id(109))
  and (select status = 'pending' and closed_at is null from public.seat_requests where id = pg_temp.reader_id(215))
  and pg_temp.reader_status_keys(pg_temp.reader_result('clock-status'), false)
  and pg_temp.reader_result('clock-status') @>
    '{"day_state":"departed","can_request":"ride_unavailable","ride":{"state":"departed"}}'::jsonb
  and pg_temp.reader_result('clock-status')#>'{requests,0}' =
    pg_temp.reader_result('clock-lookup')->'request'
  and pg_temp.reader_result('clock-lookup')->'request' @> jsonb_build_object(
    'request_id', pg_temp.reader_id(215), 'state', 'expired', 'expired_cause', 'departed',
    'closed_by_side', 'system', 'closed_at', (select departs_at from public.rides where id = pg_temp.reader_id(109)),
    'day_state', 'departed', 'ride', '{"state":"departed"}'::jsonb)
  and pg_temp.reader_result('clock-owner') @>
    '{"role":"owner","state":"expired","expired_cause":"departed","closed_by_side":"system","day_state":"departed",
      "ride":{"state":"departed"}}'::jsonb,
  'readers:f39:one-instant post-departure responses use wall time consistently without storing an expiry');


-- Stored-pending requests read through reconciliation: the earlier trigger
-- supplies cause, side and time; a tie is ride_cancelled (spec 4, F87, F94).
insert into pg_temp.reader_observed values
  ('expiry-ride', pg_temp.reader_lookup(2, 208)),
  ('expiry-series', pg_temp.reader_lookup(2, 209)),
  ('expiry-tie', pg_temp.reader_lookup(2, 211)),
  ('expiry-departed', pg_temp.reader_lookup(2, 220));

select ok(pg_temp.reader_request_keys(pg_temp.reader_result(v.label)->'request', 'rider')
    and pg_temp.reader_result(v.label)->'request' @> jsonb_build_object(
      'request_id', pg_temp.reader_id(v.request_no), 'state', 'expired', 'expired_cause', v.cause,
      'closed_by_side', v.side, 'closed_at', v.closed_at, 'day_state', v.day_state, 'cancellable', false)
    and (select status = 'pending' and closed_at is null
      from public.seat_requests where id = pg_temp.reader_id(v.request_no)),
  v.description)
from (values
  (208, 'expiry-ride', 'ride_cancelled', 'owner',
    (select cancelled_at from public.rides where id = pg_temp.reader_id(104)), 'cancelled',
    'readers:effective:earliest-ride an earlier ride cancellation supplies the cause side and time'),
  (209, 'expiry-series', 'ride_cancelled', 'owner',
    (select cancelled_at from public.ride_series where id = pg_temp.reader_id(16)), 'cancelled',
    'readers:effective:stopped-series a scheduled day on a stopped series expires at the series stop'),
  (211, 'expiry-tie', 'ride_cancelled', 'owner',
    (select departs_at from pg_temp.reader_days where ride_no = 106), 'departed',
    'readers:effective:tie cancellation wins the expiry tie and the day still reads departed'),
  (220, 'expiry-departed', 'departed', 'system',
    (select departs_at from pg_temp.reader_days where ride_no = 117), 'departed',
    'readers:effective:earliest-departure departure wins over a later series stop')
) v(request_no, label, cause, side, closed_at, day_state, description);

-- Owner lists on departed, cancelled, recovery and tie days have no pending
-- entries and no cancellable days; holds keep their history (spec 4, 5.7).
select ok(pg_temp.reader_list_keys(pg_temp.reader_result('clock-list'))
    and pg_temp.reader_result('clock-list')->>'day_state' = 'departed'
    and pg_temp.reader_result('clock-list')->'pending' = '[]'::jsonb
    and pg_temp.reader_result('clock-list')->'cancellable_days' = '[]'::jsonb,
  'readers:list:departed a departed day lists no pending request and no cancellable day');
select ok(pg_temp.reader_list_keys(pg_temp.reader_result('cancelled-list'))
    and pg_temp.reader_result('cancelled-list')->>'day_state' = 'cancelled'
    and pg_temp.reader_result('cancelled-list')->'pending' = '[]'::jsonb
    and pg_temp.reader_result('cancelled-list')->'cancellable_days' = '[]'::jsonb
    and pg_temp.reader_result('cancelled-list')->'series' =
      jsonb_build_object('series_id', pg_temp.reader_id(16), 'repeat', 'weekdays', 'status', 'cancelled'),
  'readers:list:cancelled a cancelled day lists no pending request and no cancellable day');
select ok(pg_temp.reader_list_keys(pg_temp.reader_result('stopped-list'))
    and pg_temp.reader_result('stopped-list')->>'day_state' = 'cancelled'
    and pg_temp.reader_result('stopped-list')->'pending' = '[]'::jsonb
    and pg_temp.reader_result('stopped-list')->'cancellable_days' = '[]'::jsonb
    and pg_temp.reader_values(pg_temp.reader_result('stopped-list')->'riders', 'request_id') = pg_temp.reader_ids(210)
    and pg_temp.reader_values(pg_temp.reader_result('stopped-list')->'riders', 'hold_state') = array['unavailable'],
  'readers:list:recovery a scheduled day on a stopped series shows its held rider as unavailable');
select ok(pg_temp.reader_list_keys(pg_temp.reader_result('tie-list'))
    and pg_temp.reader_result('tie-list')->>'day_state' = 'departed'
    and pg_temp.reader_result('tie-list')->'pending' = '[]'::jsonb
    and pg_temp.reader_result('tie-list')->'cancellable_days' = '[]'::jsonb
    and pg_temp.reader_values(pg_temp.reader_result('tie-list')->'riders', 'request_id') = pg_temp.reader_ids(212)
    and pg_temp.reader_values(pg_temp.reader_result('tie-list')->'riders', 'hold_state') = array['departed'],
  'readers:list:tie a day departing at the series stop keeps its held rider as departed');
select ok(pg_temp.reader_request_keys(pg_temp.reader_result('stopped-hold'), 'rider')
    and pg_temp.reader_result('stopped-hold') @>
      '{"state":"accepted","day_state":"cancelled","cancellable":false,
        "hold":{"state":"unavailable","by":null,"cancelled_at":null},"series_status":"cancelled"}'::jsonb,
  'readers:hold:recovery a held seat on a stopped series is unavailable and not cancellable');
select ok(pg_temp.reader_request_keys(pg_temp.reader_result('tie-hold'), 'rider')
    and pg_temp.reader_result('tie-hold') @>
      '{"state":"accepted","day_state":"departed","cancellable":false,
        "hold":{"state":"departed","by":null,"cancelled_at":null}}'::jsonb,
  'readers:hold:tie an accepted seat on the tie day stays accepted with a departed hold');
select is(pg_temp.reader_snapshot(), pg_temp.reader_result('before-effective-reads'),
  'readers:writes:effective post-departure and effective-expiry reads store nothing');

-- Value-level disclosure (spec 5.7, 12): the rider's texts reach only the
-- rider's and the owner's request views; no output carries a user id, last
-- name, phone, plate, community or TAW-4 free text.
create temp table reader_forbidden(term text primary key);
insert into pg_temp.reader_forbidden
select pg_temp.reader_id(n)::text from generate_series(1, 6) n
union all select unnest(array['Sharqawi', 'Sallamy', 'Sennary', 'Sobhany', 'Sayyadi',
  'SECRET COMMUNITY', 'PRIVATE REVIEW NOTE', 'PRIVATE BRAND', 'PRIVATE MODEL',
  '09998887', 'ب9876', 'ب ٩٨٧٦', '٩٨٧٦']);

select is((select array_agg(o.name || ' ' || f.term order by o.name, f.term)
    from pg_temp.reader_observed o cross join pg_temp.reader_forbidden f
    where o.name not like 'before-%' and strpos(o.response::text, f.term) > 0),
  null::text[],
  'readers:privacy:no-identity no reader output contains a user id last name phone plate community or TAW-4 free text');
select ok(strpos(pg_temp.reader_result('detail-rider')::text, 'RIDER PICKUP SECRET') > 0
    and strpos(pg_temp.reader_result('detail-rider')::text, 'RIDER MESSAGE SECRET') > 0
    and strpos(pg_temp.reader_result('detail-owner')::text, 'RIDER PICKUP SECRET') > 0
    and strpos(pg_temp.reader_result('detail-owner')::text, 'RIDER MESSAGE SECRET') > 0,
  'readers:privacy:texts-parties the rider and the owner request views carry the rider texts');
select is((select array_agg(o.name order by o.name) from pg_temp.reader_observed o
    where o.name in ('outsider', 'rider-both', 'lookup-foreign', 'lookup-unknown', 'series-ineligible',
      'zero-day-stop', 'stopped-hold', 'tie-hold', 'owner-before', 'owner-after', 'drive-page',
      'series-owner', 'legacy-ride', 'direct')
      and (strpos(o.response::text, 'RIDER PICKUP SECRET') > 0 or strpos(o.response::text, 'RIDER MESSAGE SECRET') > 0)),
  null::text[],
  'readers:privacy:texts-others no other caller and no owner summary carries the rider texts');
select ok(strpos((pg_temp.reader_result('list-after')->'recent')::text, 'SECRET') = 0
    and strpos((pg_temp.reader_result('list-after')->'riders')::text, 'SECRET') = 0,
  'readers:privacy:list-history recent and riders entries carry no rider text');

select * from finish();
rollback;
