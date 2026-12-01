-- TAW-30 (spec sections 4, 5, 8.3, 8.4 and 14; plan T3): request functions, readers and jobs.
-- Every function is security definer with an empty search path. Writers check the isolation
-- contract first (5.0), lock in the order of 8.1, then take v_now (section 4).
-- Mutation markers (-- taw30:mutation:<region>:start/end) delimit the regions that
-- supabase/tests/taw30/mutation.sh and concurrency-mutations.sh rewrite (rulings R-6, R-7).

-- 3.5 (owner decisions 2026-11-25, ruling R-10): a NO ACTION check runs before the deeper cascades
-- of the same delete, so deleting an owner failed on the owner's own cancellation rows (actor) and
-- then on the holds that point to them. Both references cascade. The contract holds: a rider's
-- cancellation always has a request and seat_requests.rider_id stays NO ACTION, so deleting a rider
-- who requested is still refused; a cancellation row is removed only by a cascade that also removes
-- its holds' ride or request, so no hold of a surviving ride is ever deleted (3.2).
alter table public.cancellations
  drop constraint cancellations_actor_id_fkey,
  add constraint cancellations_actor_id_fkey foreign key (actor_id)
    references public.accounts(user_id) on delete cascade;
alter table public.seat_holds
  drop constraint seat_holds_cancellation_id_fkey,
  add constraint seat_holds_cancellation_id_fkey foreign key (cancellation_id)
    references public.cancellations(id) on delete cascade;

-- 5.8 Limits (Proposal values).
create function public.request_limits() returns jsonb
language sql immutable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('max_requests_per_24h', 20, 'max_pending', 5);
$$;

-- 5.2 step 3: test-only pause point; the production body is empty.
create function public.taw30_test_pause() returns void
language plpgsql security definer set search_path = '' as $$
begin
end;
$$;

-- Section 4: the effective request state at p_at.
create function public.taw30_request_state(p_request uuid, p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_status text;
  v_cause text;
  v_side text;
  v_closed timestamptz;
  v_departs timestamptz;
  v_ride_cancel timestamptz;
  v_series_cancel timestamptz;
  v_dep timestamptz;
  v_can timestamptz;
begin
  if p_request is null or p_at is null then raise exception 'missing_argument'; end if;
  select q.status, q.expired_cause, q.closed_by_side, q.closed_at, r.departs_at, r.cancelled_at, s.cancelled_at
    into v_status, v_cause, v_side, v_closed, v_departs, v_ride_cancel, v_series_cancel
  from public.seat_requests q
  join public.rides r on r.id = q.ride_id
  join public.ride_series s on s.id = q.series_id
  where q.id = p_request;
  if not found then return null; end if;

  if v_status = 'pending' then
    v_dep := case when v_departs <= p_at then v_departs end;
    v_can := case
      when v_ride_cancel <= p_at and v_series_cancel <= p_at then least(v_ride_cancel, v_series_cancel)
      when v_ride_cancel <= p_at then v_ride_cancel
      when v_series_cancel <= p_at then v_series_cancel
    end;
    if v_dep is null and v_can is null then
      return pg_catalog.jsonb_build_object('state', 'pending', 'expired_cause', null,
        'closed_by_side', null, 'closed_at', null);
    end if;
    -- The earlier trigger wins; a tie is ride_cancelled.
    if v_can is not null and (v_dep is null or v_can <= v_dep) then
      return pg_catalog.jsonb_build_object('state', 'expired', 'expired_cause', 'ride_cancelled',
        'closed_by_side', 'owner', 'closed_at', v_can);
    end if;
    return pg_catalog.jsonb_build_object('state', 'expired', 'expired_cause', 'departed',
      'closed_by_side', 'system', 'closed_at', v_dep);
  end if;
  return pg_catalog.jsonb_build_object('state', v_status, 'expired_cause', v_cause,
    'closed_by_side', v_side, 'closed_at', v_closed);
end;
$$;

-- 5.2 step 9: was the request open at p_at?
create function public.taw30_open_at(p_request uuid, p_at timestamptz) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_status text;
  v_created timestamptz;
  v_closed timestamptz;
begin
  if p_request is null or p_at is null then raise exception 'missing_argument'; end if;
  select q.status, q.created_at, q.closed_at into v_status, v_created, v_closed
  from public.seat_requests q where q.id = p_request;
  if not found or v_created > p_at then return false; end if;
  if v_status in ('pending', 'accepted') then
    return public.taw30_request_state(p_request, p_at)->>'state' <> 'expired';
  end if;
  return v_closed > p_at;
end;
$$;

-- 5.7 Person view: no user id, last name, phone or community.
create function public.taw30_person_view(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_user is null then raise exception 'missing_argument'; end if;
  return (select pg_catalog.jsonb_build_object(
    'display', p.first_name || ' ' || pg_catalog.left(p.last_name, 1) || '.',
    'initials', pg_catalog.upper(pg_catalog.left(p.first_name, 1) || pg_catalog.left(p.last_name, 1)),
    'member_since', pg_catalog.to_char(a.created_at at time zone 'Africa/Cairo', 'Mon YYYY'),
    'phone_verified', a.phone_verified)
  from public.accounts a join public.profiles p on p.user_id = a.user_id
  where a.user_id = p_user);
end;
$$;

-- 5.7 The TAW-29 26-key projection of get_ride, evaluated at p_at, without view logging.
create function public.taw30_ride_projection(p_ride uuid, p_caller uuid, p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_ride is null or p_caller is null or p_at is null then raise exception 'missing_argument'; end if;
  return (select pg_catalog.jsonb_build_object(
    'ride_id', r.id, 'share_code', r.share_code, 'route_id', r.route_id,
    'direction', r.direction,
    'from_name', case when r.direction = 'a_to_b' then a.name else b.name end,
    'from_area', case when r.direction = 'a_to_b' then a.area_label else b.area_label end,
    'to_name', case when r.direction = 'a_to_b' then b.name else a.name end,
    'to_area', case when r.direction = 'a_to_b' then b.area_label else a.area_label end,
    'duration_minutes', rt.duration_minutes,
    'ride_date', r.ride_date,
    'departure_time', (r.departs_at at time zone 'Africa/Cairo')::time,
    'departs_at', r.departs_at, 'flex_minutes', s.flex_minutes,
    'seats_offered', r.seats_offered, 'seats_left', r.seats_offered - r.seats_taken,
    'repeat', s.repeat, 'pickup_note', s.pickup_note, 'notes', s.notes,
    'created_at', r.created_at,
    'state', case
      when r.status = 'cancelled' or s.status = 'cancelled' then 'cancelled'
      when not public.taw29_ride_offerable(r.owner_id, r.seats_offered) then 'withdrawn'
      when r.departs_at <= p_at then 'departed'
      when r.seats_taken >= r.seats_offered then 'full'
      else 'available' end,
    'is_own', r.owner_id = p_caller,
    'owner_display', p.first_name || ' ' || pg_catalog.left(p.last_name, 1) || '.',
    'owner_initials', pg_catalog.upper(pg_catalog.left(p.first_name, 1) || pg_catalog.left(p.last_name, 1)),
    'owner_member_since', pg_catalog.to_char(ac.created_at at time zone 'Africa/Cairo', 'Mon YYYY'),
    'owner_phone_verified', public.taw29_post_eligible(r.owner_id),
    'car_label', case when not public.taw29_post_eligible(r.owner_id) then null
      when v.brand_id is null then ct.name
      when v.model_id is null then cb.name || ' · ' || ct.name
      else cb.name || ' ' || cm.name || ' · ' || ct.name end
  )
  from public.rides r
  join public.ride_series s on s.id = r.series_id
  join public.routes rt on rt.id = r.route_id
  join public.places a on a.id = rt.place_a_id
  join public.places b on b.id = rt.place_b_id
  join public.accounts ac on ac.user_id = r.owner_id
  join public.profiles p on p.user_id = r.owner_id
  left join public.vehicles v on v.user_id = r.owner_id
  left join public.car_types ct on ct.id = v.type_id
  left join public.car_brands cb on cb.id = v.brand_id
  left join public.car_models cm on cm.id = v.model_id and cm.brand_id = v.brand_id
  where r.id = p_ride);
end;
$$;

-- 5.7 Request view for the rider or the series owner; anyone else gets request_not_found.
create function public.taw30_request_view(p_request uuid, p_caller uuid, p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  q public.seat_requests%rowtype;
  r public.rides%rowtype;
  s public.ride_series%rowtype;
  h public.seat_holds%rowtype;
  v_has_hold boolean;
  v_state jsonb;
  v_role text;
  v_day text;
  v_hold jsonb := null;
  v_hold_by text;
  v_hold_state text;
  v_reason text;
  v_view jsonb;
begin
  if p_request is null or p_caller is null or p_at is null then raise exception 'missing_argument'; end if;
  select * into q from public.seat_requests where id = p_request;
  if not found then raise exception 'request_not_found'; end if;
  select * into r from public.rides where id = q.ride_id;
  select * into s from public.ride_series where id = q.series_id;
  -- Anyone else gets the same response as a missing id.
  if p_caller = q.rider_id then v_role := 'rider';
  elsif p_caller = s.owner_id then v_role := 'owner';
  else raise exception 'request_not_found';
  end if;

  v_state := public.taw30_request_state(q.id, p_at);
  -- Section 4 day state.
  v_day := case
    when r.status = 'cancelled' or (s.status = 'cancelled' and r.departs_at > s.cancelled_at) then 'cancelled'
    when r.departs_at <= p_at then 'departed'
    when not public.taw29_ride_offerable(r.owner_id, r.seats_offered) then 'withdrawn'
    when r.seats_taken >= r.seats_offered then 'full'
    else 'available' end;

  select * into h from public.seat_holds where request_id = q.id;
  v_has_hold := found;
  if v_has_hold then
    select c.actor_side into v_hold_by from public.cancellations c where c.id = h.cancellation_id;
    v_hold_state := case
      when h.status = 'cancelled' then 'cancelled'
      when v_day = 'departed' then 'departed'
      when v_day in ('withdrawn', 'cancelled') then 'unavailable'
      else 'confirmed' end;
    v_hold := pg_catalog.jsonb_build_object('state', v_hold_state, 'by', v_hold_by,
      'cancelled_at', h.cancelled_at);
  end if;

  -- The reason of the other side's cancellation that closed this request or its hold.
  if v_has_hold and h.status = 'cancelled' and v_hold_by is distinct from v_role then
    select c.reason into v_reason from public.cancellations c where c.id = h.cancellation_id;
  elsif v_role = 'rider' and v_state->>'closed_by_side' = 'owner'
      and v_state->>'state' in ('expired', 'cancelled') then
    select c.reason into v_reason from public.cancellations c
    where c.series_id = q.series_id and c.actor_side = 'owner'
      and c.created_at = (v_state->>'closed_at')::timestamptz
    order by (c.ride_id is not distinct from q.ride_id) desc, c.id
    limit 1;
  end if;

  v_view := pg_catalog.jsonb_build_object(
    'request_id', q.id, 'seats', q.seats, 'state', v_state->>'state',
    'expired_cause', v_state->>'expired_cause', 'closed_by_side', v_state->>'closed_by_side',
    'created_at', q.created_at, 'decided_at', q.decided_at,
    'closed_at', (v_state->>'closed_at')::timestamptz,
    'ride_id', q.ride_id, 'ride_date', r.ride_date,
    'pickup_text', q.pickup_text, 'message', q.message, 'role', v_role,
    'ride', public.taw30_ride_projection(q.ride_id, p_caller, p_at), 'day_state', v_day,
    'series_id', s.id, 'series_repeat', s.repeat, 'series_status', s.status,
    'hold', v_hold, 'last_cancel_reason', v_reason);
  if v_role = 'rider' then
    return v_view || pg_catalog.jsonb_build_object(
      'client_request_id', q.client_request_id,
      'driver', public.taw30_person_view(s.owner_id),
      'cancellable', q.status = 'accepted' and v_has_hold and h.status = 'held'
        and r.status = 'scheduled' and s.status = 'active' and r.departs_at > p_at);
  end if;
  return v_view || pg_catalog.jsonb_build_object('rider', public.taw30_person_view(q.rider_id));
end;
$$;

-- 5.1
create function public.can_request() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when not public.is_phone_verified() then 'phone_unverified'
    when not public.can_request_rides() then 'profile_incomplete'
    else 'ok'
  end;
$$;

-- 5.2
create function public.request_seat(
  p_client_request_id uuid, p_ride_id uuid, p_seats int, p_pickup_text text, p_message text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_series_id uuid;
  v_owner uuid;
  v_found boolean;
  v_ride public.rides%rowtype;
  v_series public.ride_series%rowtype;
  v_existing public.seat_requests%rowtype;
  v_now timestamptz;
  v_pickup text;
  v_message text;
  v_limits jsonb := public.request_limits();
  v_id uuid;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  -- 1.
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_client_request_id is null or p_ride_id is null or p_seats is null then
    raise exception 'missing_argument';
  end if;

  -- 2. Gate pre-check before any ride lookup (F34).
  perform public.require_phone_verified();
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;

  -- 3. Locate the ride, then lock in the order of 8.1.
  select r.series_id, r.owner_id into v_series_id, v_owner from public.rides r where r.id = p_ride_id;
  if not found then raise exception 'ride_not_found'; end if;

  -- Level 1: caller and owner for share in user_id order; only the first may wait (F92).
  -- taw30:mutation:second-account:start
  if v_user = v_owner then
    perform 1 from public.accounts a where a.user_id = v_user for share;
    v_found := found;
  elsif v_user < v_owner then
    perform 1 from public.accounts a where a.user_id = v_user for share;
    v_found := found;
    begin
      perform 1 from public.accounts a where a.user_id = v_owner for share nowait;
    exception when lock_not_available then raise exception 'try_again';
    end;
  else
    perform 1 from public.accounts a where a.user_id = v_owner for share;
    begin
      perform 1 from public.accounts a where a.user_id = v_user for share nowait;
      v_found := found;
    exception when lock_not_available then raise exception 'try_again';
    end;
  end if;
  -- taw30:mutation:second-account:end
  if not v_found then raise exception 'account_missing'; end if;

  -- The gate again, under the caller's lock (F15).
  perform public.require_phone_verified();
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;

  -- Level 2: relation guard (F85).
  -- taw30:mutation:guard:start
  begin
    lock table public.car_types, public.car_brands, public.car_models, public.places, public.routes
      in row exclusive mode nowait;
  exception when lock_not_available then raise exception 'try_again';
  end;
  -- taw30:mutation:guard:end

  -- Level 2: the owner's offerability rows, never waiting (F61, F85).
  -- taw30:mutation:level2:start
  begin
    perform 1 from public.verification_items i
      where i.user_id = v_owner and i.kind = 'car_owner' for share nowait;
    perform 1 from public.vehicles v where v.user_id = v_owner for share nowait;
    perform 1 from public.car_types t
      where t.id = (select v.type_id from public.vehicles v where v.user_id = v_owner) for share nowait;
  exception when lock_not_available then raise exception 'try_again';
  end;
  -- taw30:mutation:level2:end

  -- Level 3, level 5 (the caller's open requests on this ride, F104), level 6.
  perform 1 from public.ride_series s where s.id = v_series_id for share;
  perform 1 from public.seat_requests q
    where q.rider_id = v_user and q.ride_id = p_ride_id and q.status in ('pending', 'accepted')
    order by q.id for no key update of q;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('taw30-rider'), pg_catalog.hashtext(v_user::text));

  v_now := pg_catalog.clock_timestamp();
  perform public.taw30_test_pause();

  -- Reload under the locks (F53).
  select * into v_ride from public.rides r where r.id = p_ride_id;
  select * into v_series from public.ride_series s where s.id = v_series_id;

  -- 4. Idempotency on the normalised inputs.
  v_pickup := nullif(pg_catalog.btrim(p_pickup_text), '');
  v_message := nullif(pg_catalog.btrim(p_message), '');
  select * into v_existing from public.seat_requests q
    where q.rider_id = v_user and q.client_request_id = p_client_request_id;
  if found then
    if v_existing.ride_id = p_ride_id and v_existing.seats = p_seats
        and v_existing.pickup_text is not distinct from v_pickup
        and v_existing.message is not distinct from v_message then
      return pg_catalog.jsonb_build_object('request_id', v_existing.id,
        'state', public.taw30_request_state(v_existing.id, v_now)->>'state', 'replayed', true);
    end if;
    raise exception 'request_conflict';
  end if;

  -- 5. One decision point (F61).
  if v_series.owner_id = v_user then raise exception 'own_ride'; end if;
  if not (v_ride.status = 'scheduled' and v_series.status = 'active' and v_ride.departs_at > v_now
      and v_ride.seats_taken < v_ride.seats_offered
      and public.taw29_ride_offerable(v_series.owner_id, v_ride.seats_offered)) then
    raise exception 'ride_unavailable';
  end if;

  -- 6. Seats, then texts.
  if p_seats < 1 or p_seats > v_ride.seats_offered then raise exception 'invalid_seats'; end if;
  if p_seats > v_ride.seats_offered - v_ride.seats_taken then raise exception 'not_enough_seats'; end if;
  if pg_catalog.char_length(v_pickup) > 80 then raise exception 'invalid_pickup_text'; end if;
  if pg_catalog.char_length(v_message) > 200 then raise exception 'invalid_message'; end if;
  if public.taw29_has_contact(v_pickup) or public.taw29_has_contact(v_message) then
    raise exception 'contact_details_not_allowed';
  end if;

  -- 7. Limits (F26), under the rider advisory lock.
  if (select pg_catalog.count(*) from public.seat_requests q
      where q.rider_id = v_user and q.created_at > v_now - interval '24 hours')
    >= (v_limits->>'max_requests_per_24h')::int then
    raise exception 'rate_limited';
  end if;
  if (select pg_catalog.count(*) from public.seat_requests q
      where q.rider_id = v_user and public.taw30_open_at(q.id, v_now)
        -- taw30:mutation:accepted-at-v-now:start
        and not (q.status in ('accepted', 'cancelled') and q.decided_at <= v_now)
        -- taw30:mutation:accepted-at-v-now:end
      ) >= (v_limits->>'max_pending')::int then
    raise exception 'too_many_pending';
  end if;

  -- 8.
  if exists (select 1 from public.seat_requests q
      where q.rider_id = v_user and q.ride_id = p_ride_id and q.status = 'declined') then
    raise exception 'already_declined';
  end if;

  -- 9. One open request per day (O2, F104).
  -- taw30:mutation:open-request:start
  if exists (select 1 from public.seat_requests q
      where q.rider_id = v_user and q.ride_id = p_ride_id and public.taw30_open_at(q.id, v_now)) then
    raise exception 'already_requested';
  end if;
  -- taw30:mutation:open-request:end

  -- 10.
  v_id := pg_catalog.gen_random_uuid();
  insert into public.seat_requests (id, rider_id, client_request_id, series_id, ride_id, seats,
    pickup_text, message, created_at)
  values (v_id, v_user, p_client_request_id, v_series.id, p_ride_id, p_seats, v_pickup, v_message, v_now);
  insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, seats,
    event_day, occurred_at)
  values ('request_created', v_user, v_series.id, p_ride_id, v_id, p_seats,
    (v_now at time zone 'Africa/Cairo')::date, v_now);
  return pg_catalog.jsonb_build_object('request_id', v_id, 'state', 'pending', 'replayed', false);
end;
$$;

-- 5.3
create function public.withdraw_request(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_req public.seat_requests%rowtype;
  v_now timestamptz;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_request_id is null then raise exception 'missing_argument'; end if;

  -- Ownership before any lock on the request's rows (F42).
  select * into v_req from public.seat_requests q where q.id = p_request_id;
  if not found or v_req.rider_id <> v_user then raise exception 'request_not_found'; end if;

  perform 1 from public.accounts a where a.user_id = v_user for share;
  if not found then raise exception 'account_missing'; end if;
  -- taw30:mutation:guard:start
  begin
    lock table public.car_types, public.car_brands, public.car_models, public.places, public.routes
      in row exclusive mode nowait;
  exception when lock_not_available then raise exception 'try_again';
  end;
  -- taw30:mutation:guard:end
  perform 1 from public.ride_series s where s.id = v_req.series_id for share;
  select * into v_req from public.seat_requests q where q.id = p_request_id for no key update of q;
  v_now := pg_catalog.clock_timestamp();

  if v_req.rider_id <> v_user then raise exception 'request_not_found'; end if;
  if public.taw30_request_state(v_req.id, v_now)->>'state' <> 'pending' then
    raise exception 'request_not_pending';
  end if;

  update public.seat_requests
    set status = 'withdrawn', closed_at = v_now, closed_by_side = 'rider'
    where id = v_req.id;
  insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, event_day, occurred_at)
  values ('request_withdrawn', v_user, v_req.series_id, v_req.ride_id, v_req.id,
    (v_now at time zone 'Africa/Cairo')::date, v_now);
  return public.taw30_request_view(v_req.id, v_user, v_now);
end;
$$;

-- 5.4
create function public.decide_request(p_request_id uuid, p_decision text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_req public.seat_requests%rowtype;
  v_owner uuid;
  v_ride public.rides%rowtype;
  v_series public.ride_series%rowtype;
  v_now timestamptz;
  v_rider_verified boolean;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  -- 1.
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_request_id is null or p_decision is null then raise exception 'missing_argument'; end if;
  if p_decision not in ('accept', 'decline') then raise exception 'invalid_decision'; end if;

  -- 2. Unlocked read; a non-owner sees the same response as a missing id.
  select q.* into v_req from public.seat_requests q where q.id = p_request_id;
  if found then
    select s.owner_id into v_owner from public.ride_series s where s.id = v_req.series_id;
  end if;
  if v_owner is distinct from v_user then raise exception 'request_not_found'; end if;

  -- 3. Level 1: owner and rider in user_id order; only the first may wait (F92).
  -- taw30:mutation:second-account:start
  if v_user < v_req.rider_id then
    perform 1 from public.accounts a where a.user_id = v_user for share;
    if not found then raise exception 'account_missing'; end if;
    begin
      perform 1 from public.accounts a where a.user_id = v_req.rider_id for share nowait;
    exception when lock_not_available then raise exception 'try_again';
    end;
  else
    perform 1 from public.accounts a where a.user_id = v_req.rider_id for share;
    begin
      perform 1 from public.accounts a where a.user_id = v_user for share nowait;
      if not found then raise exception 'account_missing'; end if;
    exception when lock_not_available then raise exception 'try_again';
    end;
  end if;
  -- taw30:mutation:second-account:end

  -- taw30:mutation:guard:start
  begin
    lock table public.car_types, public.car_brands, public.car_models, public.places, public.routes
      in row exclusive mode nowait;
  exception when lock_not_available then raise exception 'try_again';
  end;
  -- taw30:mutation:guard:end

  begin
    perform 1 from public.verification_items i
      where i.user_id = v_user and i.kind = 'car_owner' for share nowait;
    perform 1 from public.vehicles v where v.user_id = v_user for share nowait;
    perform 1 from public.car_types t
      where t.id = (select v.type_id from public.vehicles v where v.user_id = v_user) for share nowait;
  exception when lock_not_available then raise exception 'try_again';
  end;

  select * into v_series from public.ride_series s where s.id = v_req.series_id for no key update;
  select * into v_ride from public.rides r where r.id = v_req.ride_id for no key update;
  select * into v_req from public.seat_requests q where q.id = p_request_id for no key update of q;
  v_now := pg_catalog.clock_timestamp();

  -- 4.
  if public.taw30_request_state(v_req.id, v_now)->>'state' <> 'pending' then
    raise exception 'request_not_pending';
  end if;

  -- 5. Decline.
  if p_decision = 'decline' then
    update public.seat_requests
      set status = 'declined', decided_at = v_now, closed_at = v_now, closed_by_side = 'owner'
      where id = v_req.id;
    insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, event_day, occurred_at)
    values ('request_declined', v_user, v_req.series_id, v_req.ride_id, v_req.id,
      (v_now at time zone 'Africa/Cairo')::date, v_now);
    return pg_catalog.jsonb_build_object('result', 'declined',
      'request', public.taw30_request_view(v_req.id, v_user, v_now));
  end if;

  -- 6.1 Open for seats, on the locked rows (F67, F82).
  -- taw30:mutation:open-for-seats:start
  if not (v_ride.status = 'scheduled' and v_series.status = 'active' and v_ride.departs_at > v_now
      and public.taw29_ride_offerable(v_series.owner_id, v_ride.seats_offered)) then
    raise exception 'ride_unavailable';
  end if;
  -- taw30:mutation:open-for-seats:end

  -- 6.2 The rider, under the share lock.
  select a.phone_verified into v_rider_verified from public.accounts a where a.user_id = v_req.rider_id;
  if not coalesce(v_rider_verified, false) then raise exception 'requester_unavailable'; end if;

  -- 6.3 Seat check: no writes and no exception on failure (AC4, R6).
  -- taw30:mutation:seat-check:start
  if v_ride.seats_offered - v_ride.seats_taken < v_req.seats then
    return pg_catalog.jsonb_build_object('result', 'seats_unavailable',
      'request', public.taw30_request_view(v_req.id, v_user, v_now),
      'seats_left', v_ride.seats_offered - v_ride.seats_taken);
  end if;
  -- taw30:mutation:seat-check:end

  -- 6.4-6.5
  insert into public.seat_holds (id, request_id, ride_id, seats, created_at)
  values (pg_catalog.gen_random_uuid(), v_req.id, v_req.ride_id, v_req.seats, v_now);
  update public.rides set seats_taken = seats_taken + v_req.seats where id = v_req.ride_id;
  update public.seat_requests set status = 'accepted', decided_at = v_now where id = v_req.id;
  insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, seats,
    event_day, occurred_at)
  values ('request_accepted', v_user, v_req.series_id, v_req.ride_id, v_req.id, v_req.seats,
    (v_now at time zone 'Africa/Cairo')::date, v_now);
  return pg_catalog.jsonb_build_object('result', 'accepted',
    'request', public.taw30_request_view(v_req.id, v_user, v_now));
end;
$$;

-- 5.5
create function public.cancel_my_seat(p_request_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_req public.seat_requests%rowtype;
  v_ride public.rides%rowtype;
  v_series public.ride_series%rowtype;
  v_hold public.seat_holds%rowtype;
  v_now timestamptz;
  v_cancellation uuid;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  -- 1.
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_request_id is null or p_reason is null then raise exception 'missing_argument'; end if;
  if p_reason not in ('change_of_plans', 'found_another_ride', 'owner_changed_plan', 'something_else') then
    raise exception 'invalid_reason';
  end if;

  -- 2. (F42)
  select * into v_req from public.seat_requests q where q.id = p_request_id;
  if not found or v_req.rider_id <> v_user then raise exception 'request_not_found'; end if;

  -- 3.
  perform 1 from public.accounts a where a.user_id = v_user for share;
  if not found then raise exception 'account_missing'; end if;
  -- taw30:mutation:guard:start
  begin
    lock table public.car_types, public.car_brands, public.car_models, public.places, public.routes
      in row exclusive mode nowait;
  exception when lock_not_available then raise exception 'try_again';
  end;
  -- taw30:mutation:guard:end
  select * into v_series from public.ride_series s where s.id = v_req.series_id for no key update;
  select * into v_ride from public.rides r where r.id = v_req.ride_id for no key update;
  select * into v_req from public.seat_requests q where q.id = p_request_id for no key update of q;
  v_now := pg_catalog.clock_timestamp();

  -- 4. One refusal for every non-cancellable seat (F65).
  select * into v_hold from public.seat_holds h where h.request_id = v_req.id;
  if v_req.status <> 'accepted' or not found or v_hold.status <> 'held'
      or not (v_ride.status = 'scheduled' and v_series.status = 'active' and v_ride.departs_at > v_now) then
    raise exception 'request_not_cancellable';
  end if;

  -- 5.
  v_cancellation := pg_catalog.gen_random_uuid();
  insert into public.cancellations (id, action_id, actor_id, actor_side, series_id, ride_id, request_id,
    scope, reason, created_at)
  values (v_cancellation, pg_catalog.gen_random_uuid(), v_user, 'rider', v_req.series_id, v_req.ride_id,
    v_req.id, 'one_day', p_reason, v_now);
  update public.seat_holds
    set status = 'cancelled', cancelled_at = v_now, cancellation_id = v_cancellation
    where id = v_hold.id;
  update public.rides set seats_taken = seats_taken - v_hold.seats where id = v_req.ride_id;
  update public.seat_requests
    set status = 'cancelled', closed_at = v_now, closed_by_side = 'rider'
    where id = v_req.id;

  -- 6.
  insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, reason,
    event_day, occurred_at)
  values ('seat_cancelled', v_user, v_req.series_id, v_req.ride_id, v_req.id, p_reason,
    (v_now at time zone 'Africa/Cairo')::date, v_now);
  return public.taw30_request_view(v_req.id, v_user, v_now);
end;
$$;

-- 5.6
create function public.cancel_my_ride(
  p_series_id uuid, p_scope text, p_ride_ids uuid[], p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_owner uuid;
  v_series public.ride_series%rowtype;
  v_now timestamptz;
  v_cancellable uuid[];
  v_affected uuid[];
  v_pending uuid[];
  v_day uuid;
  v_request uuid;
  v_state jsonb;
  v_action uuid := pg_catalog.gen_random_uuid();
  v_cancellation uuid;
  v_valid boolean;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  -- 1.
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_series_id is null or p_scope is null or p_reason is null then raise exception 'missing_argument'; end if;
  if p_scope not in ('one_day', 'chosen_days', 'all') then raise exception 'invalid_scope'; end if;
  if p_reason not in ('change_of_plans', 'car_not_available', 'not_enough_riders', 'something_else') then
    raise exception 'invalid_reason';
  end if;

  -- 2.
  select s.owner_id into v_owner from public.ride_series s where s.id = p_series_id;
  if v_owner is distinct from v_user then raise exception 'series_not_found'; end if;

  -- 3. Levels 1, 3, 4, 5.
  perform 1 from public.accounts a where a.user_id = v_user for share;
  if not found then raise exception 'account_missing'; end if;
  select * into v_series from public.ride_series s where s.id = p_series_id for no key update;
  perform 1 from public.rides r where r.series_id = p_series_id and r.status = 'scheduled'
    order by r.ride_date, r.id for no key update;
  perform 1 from public.seat_requests q where q.series_id = p_series_id and q.status in ('pending', 'accepted')
    order by q.id for no key update of q;
  v_now := pg_catalog.clock_timestamp();

  -- 4. Series status first (F65).
  if v_series.status = 'cancelled' then raise exception 'series_not_active'; end if;

  -- 5. Cancellable and affected days.
  select coalesce(pg_catalog.array_agg(r.id order by r.ride_date, r.id), '{}') into v_cancellable
  from public.rides r where r.series_id = p_series_id and r.status = 'scheduled' and r.departs_at > v_now;

  if p_ride_ids is not null and pg_catalog.array_ndims(p_ride_ids) is distinct from 1
      and pg_catalog.cardinality(p_ride_ids) > 0 then
    raise exception 'invalid_days';
  end if;
  if p_scope = 'all' then
    v_valid := p_ride_ids is null;
    v_affected := v_cancellable;
  else
    v_valid := p_ride_ids is not null and pg_catalog.cardinality(p_ride_ids) >= 1
      and pg_catalog.array_position(p_ride_ids, null) is null
      and (select pg_catalog.count(distinct d) from pg_catalog.unnest(p_ride_ids) d) = pg_catalog.cardinality(p_ride_ids)
      and p_ride_ids <@ v_cancellable
      and (p_scope <> 'one_day' or pg_catalog.cardinality(p_ride_ids) = 1)
      and (p_scope <> 'chosen_days' or v_series.repeat = 'weekdays');
    if v_valid then
      select pg_catalog.array_agg(r.id order by r.ride_date, r.id) into v_affected
      from public.rides r where r.id = any (p_ride_ids);
    end if;
  end if;
  if v_valid and v_series.repeat = 'once'
      and (p_scope <> 'all' or pg_catalog.cardinality(v_affected) <> 1) then
    v_valid := false;
  end if;
  if v_valid and pg_catalog.cardinality(v_affected) = 0
      and not (p_scope = 'all' and v_series.repeat = 'weekdays') then
    v_valid := false;
  end if;
  if not v_valid then raise exception 'invalid_days'; end if;

  -- 6. One action; one row per affected day; holds point to their own day's row (F29).
  foreach v_day in array v_affected loop
    v_cancellation := pg_catalog.gen_random_uuid();
    insert into public.cancellations (id, action_id, actor_id, actor_side, series_id, ride_id, request_id,
      scope, reason, created_at)
    values (v_cancellation, v_action, v_user, 'owner', p_series_id, v_day, null, p_scope, p_reason, v_now);
    update public.seat_holds
      set status = 'cancelled', cancelled_at = v_now, cancellation_id = v_cancellation
      where ride_id = v_day and status = 'held';
    update public.rides
      set status = 'cancelled', cancelled_at = v_now, seats_taken = 0
      where id = v_day;
  end loop;
  if pg_catalog.cardinality(v_affected) = 0 then
    insert into public.cancellations (id, action_id, actor_id, actor_side, series_id, ride_id, request_id,
      scope, reason, created_at)
    values (pg_catalog.gen_random_uuid(), v_action, v_user, 'owner', p_series_id, null, null, p_scope,
      p_reason, v_now);
  end if;

  -- 7.
  if p_scope = 'all' then
    update public.ride_series set status = 'cancelled', cancelled_at = v_now where id = p_series_id;
  end if;

  -- 8. Store the effective expiry of the locked pending requests this action affects: those on
  -- the affected days, or every one on a stopped series (owner decision 2026-11-25, ruling R-10).
  -- Departed days of a series that stays active are left to the sweep.
  select coalesce(pg_catalog.array_agg(q.id order by q.id), '{}') into v_pending
  from public.seat_requests q where q.series_id = p_series_id and q.status = 'pending'
    and (p_scope = 'all' or q.ride_id = any (v_affected));
  foreach v_request in array v_pending loop
    v_state := public.taw30_request_state(v_request, v_now);
    if v_state->>'state' = 'expired' then
      update public.seat_requests
        set status = 'expired', expired_cause = v_state->>'expired_cause',
          closed_at = (v_state->>'closed_at')::timestamptz, closed_by_side = v_state->>'closed_by_side'
        where id = v_request;
      insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, cause,
        event_day, occurred_at)
      select 'request_expired', null, q.series_id, q.ride_id, q.id, v_state->>'expired_cause',
        (v_now at time zone 'Africa/Cairo')::date, v_now
      from public.seat_requests q where q.id = v_request;
    end if;
  end loop;

  -- 9. Accepted requests on affected days; departed days keep their history (F28).
  update public.seat_requests
    set status = 'cancelled', closed_at = v_now, closed_by_side = 'owner'
    where series_id = p_series_id and status = 'accepted' and ride_id = any (v_affected);

  -- 10.
  insert into public.pilot_events (event_type, user_id, series_id, ride_id, scope, reason, day_count,
    event_day, occurred_at)
  values ('ride_cancelled', v_user, p_series_id, v_affected[1], p_scope, p_reason,
    pg_catalog.cardinality(v_affected), (v_now at time zone 'Africa/Cairo')::date, v_now);
  return pg_catalog.jsonb_build_object('series_id', p_series_id,
    'series_status', case when p_scope = 'all' then 'cancelled' else v_series.status end,
    'cancelled_ride_ids', pg_catalog.to_jsonb(v_affected));
end;
$$;

-- 5.7 Readers.
create function public.get_my_ride_status(p_ride_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_at timestamptz;
  r public.rides%rowtype;
  s public.ride_series%rowtype;
  v_is_owner boolean;
  v_day text;
  v_can text;
  v_open uuid;
  v_latest uuid;
  v_requests jsonb := '[]'::jsonb;
  v_owner jsonb := null;
  v_pending int;
begin
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_ride_id is null then raise exception 'missing_argument'; end if;
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;
  v_at := pg_catalog.clock_timestamp();

  select * into r from public.rides where id = p_ride_id;
  if not found then raise exception 'ride_not_found'; end if;
  select * into s from public.ride_series where id = r.series_id;
  v_is_owner := s.owner_id = v_user;
  v_day := case
    when r.status = 'cancelled' or (s.status = 'cancelled' and r.departs_at > s.cancelled_at) then 'cancelled'
    when r.departs_at <= v_at then 'departed'
    when not public.taw29_ride_offerable(r.owner_id, r.seats_offered) then 'withdrawn'
    when r.seats_taken >= r.seats_offered then 'full'
    else 'available' end;

  if v_is_owner then
    v_can := 'own_ride';
  else
    v_can := public.can_request();
    if v_can = 'ok' then
      if not (r.status = 'scheduled' and s.status = 'active' and r.departs_at > v_at
          and public.taw29_ride_offerable(r.owner_id, r.seats_offered))
          or r.seats_offered - r.seats_taken <= 0 then
        v_can := 'ride_unavailable';
      elsif exists (select 1 from public.seat_requests q
          where q.rider_id = v_user and q.ride_id = p_ride_id and q.status = 'declined') then
        v_can := 'already_declined';
      elsif exists (select 1 from public.seat_requests q
          where q.rider_id = v_user and q.ride_id = p_ride_id and public.taw30_open_at(q.id, v_at)) then
        v_can := 'already_requested';
      end if;
    end if;
  end if;

  -- The caller's open request (effective pending or stored accepted), then the latest if different.
  select q.id into v_open from public.seat_requests q
  where q.rider_id = v_user and q.ride_id = p_ride_id
    and (q.status = 'accepted' or public.taw30_request_state(q.id, v_at)->>'state' = 'pending')
  order by q.created_at desc, q.id desc limit 1;
  select q.id into v_latest from public.seat_requests q
  where q.rider_id = v_user and q.ride_id = p_ride_id
  order by q.created_at desc, q.id desc limit 1;
  if v_open is not null then
    v_requests := v_requests || pg_catalog.jsonb_build_array(public.taw30_request_view(v_open, v_user, v_at));
  end if;
  if v_latest is not null and v_latest is distinct from v_open then
    v_requests := v_requests || pg_catalog.jsonb_build_array(public.taw30_request_view(v_latest, v_user, v_at));
  end if;

  if v_is_owner then
    if r.status = 'scheduled' and r.departs_at > v_at then
      select pg_catalog.count(*) into v_pending from public.seat_requests q
      where q.ride_id = p_ride_id and q.status = 'pending'
        and public.taw30_request_state(q.id, v_at)->>'state' = 'pending';
    else
      v_pending := 0;
    end if;
    v_owner := pg_catalog.jsonb_build_object('series_id', s.id, 'series_repeat', s.repeat,
      'series_status', s.status, 'pending_count', v_pending,
      'riders_count', (select pg_catalog.count(*) from public.seat_holds h
        where h.ride_id = p_ride_id and h.status = 'held'));
  end if;

  return pg_catalog.jsonb_build_object(
    'ride', public.taw30_ride_projection(p_ride_id, v_user, v_at),
    'is_owner', v_is_owner, 'day_state', v_day, 'seats_left', r.seats_offered - r.seats_taken,
    'can_request', v_can, 'requests', v_requests, 'owner', v_owner);
end;
$$;

create function public.list_ride_requests(p_ride_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_at timestamptz;
  r public.rides%rowtype;
  s public.ride_series%rowtype;
  v_day text;
  v_pending jsonb;
  v_recent jsonb;
  v_riders jsonb;
  v_days jsonb;
begin
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_ride_id is null then raise exception 'missing_argument'; end if;
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;
  v_at := pg_catalog.clock_timestamp();

  select * into r from public.rides where id = p_ride_id;
  if found then select * into s from public.ride_series where id = r.series_id; end if;
  if s.owner_id is distinct from v_user then raise exception 'ride_not_found'; end if;
  v_day := case
    when r.status = 'cancelled' or (s.status = 'cancelled' and r.departs_at > s.cancelled_at) then 'cancelled'
    when r.departs_at <= v_at then 'departed'
    when not public.taw29_ride_offerable(r.owner_id, r.seats_offered) then 'withdrawn'
    when r.seats_taken >= r.seats_offered then 'full'
    else 'available' end;

  -- Effective-pending requests, only while the day is scheduled and not departed; oldest first.
  select coalesce(pg_catalog.jsonb_agg(public.taw30_request_view(q.id, v_user, v_at)
      order by q.created_at, q.id), '[]'::jsonb) into v_pending
  from public.seat_requests q
  where q.ride_id = p_ride_id and q.status = 'pending'
    and r.status = 'scheduled' and r.departs_at > v_at
    and public.taw30_request_state(q.id, v_at)->>'state' = 'pending';

  -- Closed within the last 48 hours (Proposal), without actions.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('request_id', x.id,
      'rider', public.taw30_person_view(x.rider_id), 'seats', x.seats, 'state', x.st->>'state',
      'closed_by_side', x.st->>'closed_by_side', 'closed_at', (x.st->>'closed_at')::timestamptz)
      order by (x.st->>'closed_at')::timestamptz desc, x.id), '[]'::jsonb) into v_recent
  from (select q.id, q.rider_id, q.seats, public.taw30_request_state(q.id, v_at) as st
        from public.seat_requests q where q.ride_id = p_ride_id) x
  where x.st->>'state' in ('declined', 'withdrawn', 'expired', 'cancelled')
    and (x.st->>'closed_at')::timestamptz > v_at - interval '48 hours';

  -- Every hold: held first, then cancelled ones with who cancelled and when.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('request_id', h.request_id,
      'rider', public.taw30_person_view(q.rider_id), 'seats', h.seats,
      'hold_state', case
        when h.status = 'cancelled' then 'cancelled'
        when v_day = 'departed' then 'departed'
        when v_day in ('withdrawn', 'cancelled') then 'unavailable'
        else 'confirmed' end,
      'by', c.actor_side, 'cancelled_at', h.cancelled_at)
      order by (h.status = 'held') desc, coalesce(h.cancelled_at, h.created_at), h.id), '[]'::jsonb)
    into v_riders
  from public.seat_holds h
  join public.seat_requests q on q.id = h.request_id
  left join public.cancellations c on c.id = h.cancellation_id
  where h.ride_id = p_ride_id;

  -- 5.6 step 5 at call time.
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('ride_id', d.id,
      'ride_date', d.ride_date, 'departure_time', (d.departs_at at time zone 'Africa/Cairo')::time,
      'seats_taken', d.seats_taken) order by d.ride_date, d.id), '[]'::jsonb) into v_days
  from public.rides d
  where d.series_id = s.id and s.status = 'active' and d.status = 'scheduled' and d.departs_at > v_at;

  return pg_catalog.jsonb_build_object(
    'ride', public.taw30_ride_projection(p_ride_id, v_user, v_at), 'day_state', v_day,
    'series', pg_catalog.jsonb_build_object('series_id', s.id, 'repeat', s.repeat, 'status', s.status),
    'pending', v_pending, 'recent', v_recent, 'riders', v_riders, 'cancellable_days', v_days);
end;
$$;

create function public.get_seat_request(p_request_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_request_id is null then raise exception 'missing_argument'; end if;
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;
  return public.taw30_request_view(p_request_id, v_user, pg_catalog.clock_timestamp());
end;
$$;

-- F15: no phone or profile gate; only the caller's own key.
create function public.get_request_by_client_id(p_client_request_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_client_request_id is null then raise exception 'missing_argument'; end if;
  select q.id into v_id from public.seat_requests q
    where q.rider_id = v_user and q.client_request_id = p_client_request_id;
  return pg_catalog.jsonb_build_object('request',
    case when v_id is null then null
      else public.taw30_request_view(v_id, v_user, pg_catalog.clock_timestamp()) end);
end;
$$;

create function public.list_my_series() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_at timestamptz;
  v_series jsonb;
begin
  if v_user is null then raise exception 'not_authenticated'; end if;
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;
  v_at := pg_catalog.clock_timestamp();

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'series_id', s.id, 'repeat', s.repeat, 'status', s.status,
      'from_name', case when s.direction = 'a_to_b' then a.name else b.name end,
      'to_name', case when s.direction = 'a_to_b' then b.name else a.name end,
      'direction', s.direction, 'departure_time', s.departure_time, 'first_date', s.first_date,
      'seats_offered', s.seats_offered,
      'riders_upcoming', (select pg_catalog.count(*) from public.seat_holds h
        join public.rides d on d.id = h.ride_id
        where d.series_id = s.id and h.status = 'held'
          and d.status = 'scheduled' and d.departs_at > v_at),
      'next_ride_id', (select d.id from public.rides d
        where d.series_id = s.id and d.status = 'scheduled' and d.departs_at > v_at
          and public.taw29_ride_offerable(d.owner_id, d.seats_offered)
        order by d.departs_at, d.id limit 1),
      'cancellable_days', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'ride_id', d.id, 'ride_date', d.ride_date,
          'departure_time', (d.departs_at at time zone 'Africa/Cairo')::time,
          'seats_taken', d.seats_taken) order by d.ride_date, d.id), '[]'::jsonb)
        from public.rides d
        where d.series_id = s.id and d.status = 'scheduled' and d.departs_at > v_at))
      order by s.created_at, s.id), '[]'::jsonb) into v_series
  from public.ride_series s
  join public.routes rt on rt.id = s.route_id
  join public.places a on a.id = rt.place_a_id
  join public.places b on b.id = rt.place_b_id
  where s.owner_id = v_user and s.repeat = 'weekdays' and s.status = 'active';

  return pg_catalog.jsonb_build_object('series', v_series);
end;
$$;

create function public.list_my_trips(
  p_tab text, p_after_sort_at timestamptz default null, p_after_key text default null,
  p_limit int default 50
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_at timestamptz;
  v_upcoming boolean;
  v_sorts timestamptz[];
  v_keys text[];
  v_items jsonb[];
  v_page jsonb := '[]'::jsonb;
  v_count int := 0;
  v_last int;
  v_next jsonb := null;
  v_after boolean;
begin
  if v_user is null then raise exception 'not_authenticated'; end if;
  if p_tab is null then raise exception 'missing_argument'; end if;
  if not public.can_request_rides() then raise exception 'profile_incomplete'; end if;
  if p_tab not in ('upcoming', 'past') then raise exception 'invalid_tab'; end if;
  if (p_after_sort_at is null) <> (p_after_key is null) then raise exception 'invalid_cursor'; end if;
  if p_limit is null or p_limit not between 1 and 50 then raise exception 'invalid_limit'; end if;
  v_at := pg_catalog.clock_timestamp();
  v_upcoming := p_tab = 'upcoming';

  with trips as (
    select r.departs_at as sort_at, 'trip:' || q.id::text as item_key,
      pg_catalog.jsonb_build_object('type', 'trip', 'item_key', 'trip:' || q.id::text,
        'sort_at', r.departs_at, 'request', public.taw30_request_view(q.id, v_user, v_at)) as item,
      false as is_next_candidate
    from public.seat_requests q
    join public.rides r on r.id = q.ride_id
    cross join lateral (select public.taw30_request_state(q.id, v_at) as st) e
    where q.rider_id = v_user and case when v_upcoming then
        r.departs_at > v_at and (e.st->>'state' = 'pending' or q.status = 'accepted'
          or (e.st->>'closed_at')::timestamptz > v_at - interval '48 hours')
      else r.departs_at <= v_at and r.departs_at > v_at - interval '30 days' end
  ),
  drives as (
    select r.departs_at as sort_at, 'drive:' || r.id::text as item_key,
      pg_catalog.jsonb_build_object('type', 'drive', 'item_key', 'drive:' || r.id::text,
        'sort_at', r.departs_at, 'ride', public.taw30_ride_projection(r.id, v_user, v_at),
        'series_id', r.series_id, 'day_state', d.day_state, 'seats_taken', r.seats_taken,
        'seats_offered', r.seats_offered,
        'pending_count', case when r.status = 'scheduled' and r.departs_at > v_at then
          (select pg_catalog.count(*) from public.seat_requests q
           where q.ride_id = r.id and q.status = 'pending'
             and public.taw30_request_state(q.id, v_at)->>'state' = 'pending') else 0 end) as item,
      d.day_state in ('available', 'full') as is_next_candidate
    from public.rides r
    join public.ride_series s on s.id = r.series_id
    cross join lateral (select case
      when r.status = 'cancelled' or (s.status = 'cancelled' and r.departs_at > s.cancelled_at) then 'cancelled'
      when r.departs_at <= v_at then 'departed'
      when not public.taw29_ride_offerable(r.owner_id, r.seats_offered) then 'withdrawn'
      when r.seats_taken >= r.seats_offered then 'full'
      else 'available' end as day_state) d
    where r.owner_id = v_user and case when v_upcoming then r.departs_at > v_at
      else r.departs_at <= v_at and r.departs_at > v_at - interval '30 days' end
  ),
  items as (
    select t.sort_at, t.item_key, t.item,
      (t.item#>>'{request,state}' = 'accepted' and t.item#>>'{request,hold,state}' = 'confirmed') as is_next
    from trips t
    union all
    select d.sort_at, d.item_key, d.item, d.is_next_candidate from drives d
  )
  select pg_catalog.array_agg(i.sort_at order by i.sort_at, i.item_key collate "C"),
    pg_catalog.array_agg(i.item_key order by i.sort_at, i.item_key collate "C"),
    pg_catalog.array_agg(i.item order by i.sort_at, i.item_key collate "C"),
    (pg_catalog.array_agg(i.item order by i.sort_at, i.item_key collate "C") filter (where i.is_next))[1]
    into v_sorts, v_keys, v_items, v_next
  from items i;

  if not v_upcoming then v_next := null; end if;
  if v_items is null then
    return pg_catalog.jsonb_build_object('items', '[]'::jsonb, 'next_cursor', null, 'next', v_next);
  end if;

  -- Upcoming ascends and past descends by (sort_at, item_key), strictly after the cursor.
  for v_i in 1..pg_catalog.cardinality(v_items) loop
    v_last := case when v_upcoming then v_i else pg_catalog.cardinality(v_items) + 1 - v_i end;
    if p_after_sort_at is null then
      v_after := true;
    elsif v_upcoming then
      v_after := v_sorts[v_last] > p_after_sort_at
        or (v_sorts[v_last] = p_after_sort_at and v_keys[v_last] collate "C" > p_after_key collate "C");
    else
      v_after := v_sorts[v_last] < p_after_sort_at
        or (v_sorts[v_last] = p_after_sort_at and v_keys[v_last] collate "C" < p_after_key collate "C");
    end if;
    if v_after then
      v_page := v_page || pg_catalog.jsonb_build_array(v_items[v_last]);
      v_count := v_count + 1;
      exit when v_count >= p_limit;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object('items', v_page,
    'next_cursor', case when v_count = 0 then null else pg_catalog.jsonb_build_object(
      'sort_at', v_page#>'{-1,sort_at}', 'item_key', v_page#>'{-1,item_key}') end,
    'next', v_next);
end;
$$;

-- 8.1 Share-code reservation (F23): same signature, grants and format as TAW-29.
create or replace function public.taw29_new_share_code() returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_bytes bytea;
  v_code text;
  v_alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
begin
  for v_attempt in 1..5 loop
    v_bytes := extensions.gen_random_bytes(8);
    v_code := '';
    for v_i in 0..7 loop
      -- 256 is divisible by 32: each character has five unbiased random bits.
      v_code := v_code || pg_catalog.substr(v_alphabet,
        (pg_catalog.get_byte(v_bytes, v_i) % 32) + 1, 1);
    end loop;
    if not exists (select 1 from public.rides r where r.share_code = v_code) then
      -- No two uncommitted transactions hold the same candidate.
      -- Unqualified on purpose: search_path is '' so pg_catalog is searched first, and the
      -- share-code-no-reservation concurrency mutation rewrites this exact call (T4).
      -- taw30:mutation:share-code-reservation:start
      if pg_try_advisory_xact_lock(pg_catalog.hashtext('taw-share-code'), pg_catalog.hashtext(v_code)) then
        return v_code;
      end if;
      -- taw30:mutation:share-code-reservation:end
    end if;
  end loop;
  raise exception 'share_code_unavailable';
end;
$$;

-- 8.3 The weekday job: locking and time handling replaced; semantics kept.
create or replace function public.extend_weekday_series() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_candidates uuid[];
  v_owners uuid[];
  v_locked uuid[] := '{}';
  v_items uuid[];
  v_vehicles uuid[];
  v_types uuid[];
  v_series_id uuid;
  v_series public.ride_series%rowtype;
  v_today date := (pg_catalog.now() at time zone 'Africa/Cairo')::date;
  v_last date := v_today + public.ride_window_days() - 1;
  v_date date;
  v_departure timestamptz;
  v_now timestamptz;
  v_code text;
  v_constraint text;
  v_table text;
  v_schema text;
  v_inserted int;
  v_total int := 0;
  v_duplicate_minutes int := (public.ride_limits()->>'duplicate_window_minutes')::int;
begin
  -- 1. Isolation contract, then the run lock (F78).
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtext('taw29-extend-weekday-series')::bigint) then return 0; end if;

  -- 2. Unlocked candidate scan; owners for share in user_id order, the first may wait (F92).
  select pg_catalog.array_agg(s.id order by s.id) into v_candidates
  from public.ride_series s where s.status = 'active' and s.repeat = 'weekdays';
  if v_candidates is null then return 0; end if;
  select pg_catalog.array_agg(distinct s.owner_id order by s.owner_id) into v_owners
  from public.ride_series s where s.id = any (v_candidates);

  -- taw30:mutation:job-accounts:start
  for v_i in 1..pg_catalog.cardinality(v_owners) loop
    if v_i = 1 then
      perform 1 from public.accounts a where a.user_id = v_owners[v_i] for share;
    else
      perform 1 from public.accounts a where a.user_id = v_owners[v_i] for share skip locked;
    end if;
    if found then v_locked := v_locked || v_owners[v_i]; end if;
  end loop;
  -- taw30:mutation:job-accounts:end

  -- Relation guard (F85): not granted means no insert in this run.
  -- taw30:mutation:guard:start
  begin
    lock table public.car_types, public.car_brands, public.car_models, public.places, public.routes
      in row exclusive mode nowait;
  exception when lock_not_available then return 0;
  end;
  -- taw30:mutation:guard:end

  -- Level 2 rows, never waiting (F66): items in user_id order, vehicles, then car types by id.
  -- taw30:mutation:job-level2:start
  select pg_catalog.array_agg(x.user_id) into v_items from (
    select i.user_id from public.verification_items i
    where i.user_id = any (v_locked) and i.kind = 'car_owner'
    order by i.user_id for share skip locked) x;
  select pg_catalog.array_agg(x.user_id) into v_vehicles from (
    select v.user_id from public.vehicles v
    where v.user_id = any (v_locked)
    order by v.user_id for share skip locked) x;
  select pg_catalog.array_agg(x.id) into v_types from (
    select t.id from public.car_types t
    where t.id in (select v.type_id from public.vehicles v where v.user_id = any (v_locked))
    order by t.id for share skip locked) x;
  -- taw30:mutation:job-level2:end

  -- 3. Per series in id order.
  -- Only series whose owner's level-1 and level-2 rows were all locked are locked here.
  foreach v_series_id in array v_candidates loop
    if not exists (select 1 from public.ride_series c
        join public.vehicles v on v.user_id = c.owner_id
        where c.id = v_series_id and c.owner_id = any (v_locked)
          and c.owner_id = any (coalesce(v_items, '{}')) and c.owner_id = any (coalesce(v_vehicles, '{}'))
          and v.type_id = any (coalesce(v_types, '{}'))) then
      continue;
    end if;
    -- taw30:mutation:job-series:start
    select * into v_series from public.ride_series s where s.id = v_series_id
      for no key update skip locked;
    -- taw30:mutation:job-series:end
    if not found then continue; end if;
    if v_series.status <> 'active' or v_series.repeat <> 'weekdays' then continue; end if;
    -- Authorisation point on the locked rows; never auth.uid() from the cron context.
    if not public.taw29_ride_offerable(v_series.owner_id, v_series.seats_offered) then continue; end if;

    for v_date in select v_today + g.n from pg_catalog.generate_series(0, v_last - v_today) g(n)
      where v_today + g.n >= v_series.first_date
        and extract(dow from v_today + g.n) in (0, 1, 2, 3, 4) order by g.n
    loop
      v_departure := (v_date + v_series.departure_time) at time zone 'Africa/Cairo';
      -- A cancelled day remains present and must never be regenerated.
      if exists (select 1 from public.rides r
        where r.series_id = v_series.id and r.ride_date = v_date) then continue; end if;
      if exists (select 1 from public.rides r
        where r.owner_id = v_series.owner_id and r.route_id = v_series.route_id
          and r.direction = v_series.direction and r.status = 'scheduled'
          and r.departs_at between v_departure - v_duplicate_minutes * interval '1 minute'
            and v_departure + v_duplicate_minutes * interval '1 minute') then continue; end if;

      for v_attempt in 1..5 loop
        v_code := public.taw29_new_share_code();
        -- Decision time immediately before each insert attempt (section 4, 8.3).
        v_now := pg_catalog.clock_timestamp();
        exit when v_departure <= v_now;
        begin
          insert into public.rides (series_id, owner_id, route_id, direction,
            ride_date, departs_at, seats_offered, share_code, created_at)
          values (v_series.id, v_series.owner_id, v_series.route_id, v_series.direction,
            v_date, v_departure, v_series.seats_offered, v_code, v_now)
          on conflict (series_id, ride_date) do nothing;
          get diagnostics v_inserted = row_count;
          v_total := v_total + v_inserted;
          exit;
        exception when unique_violation then
          get stacked diagnostics v_constraint = constraint_name,
            v_table = table_name, v_schema = schema_name;
          if v_constraint is distinct from 'rides_share_code_key'
            or v_table is distinct from 'rides' or v_schema is distinct from 'public' then
            raise;
          end if;
          if v_attempt = 5 then raise exception 'share_code_unavailable'; end if;
        end;
      end loop;
    end loop;
  end loop;
  return v_total;
end;
$$;

-- 8.4 The expiry sweep: the recovery path.
create function public.expire_seat_requests() returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_t timestamptz;
  v_now timestamptz;
  v_ids uuid[];
  v_id uuid;
  v_after uuid := null;
  v_state jsonb;
  v_total int := 0;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('taw30-expire')) then return 0; end if;

  loop
    v_t := pg_catalog.clock_timestamp();
    select pg_catalog.array_agg(x.id order by x.id) into v_ids from (
      select q.id from public.seat_requests q
      join public.rides r on r.id = q.ride_id
      join public.ride_series s on s.id = q.series_id
      where q.status = 'pending'
        and (r.departs_at <= v_t or r.cancelled_at <= v_t or s.cancelled_at <= v_t)
        and (v_after is null or q.id > v_after)
      order by q.id limit 100
      for no key update of q skip locked) x;
    exit when v_ids is null;
    v_now := pg_catalog.clock_timestamp();
    foreach v_id in array v_ids loop
      v_state := public.taw30_request_state(v_id, v_now);
      if v_state->>'state' = 'expired' then
        update public.seat_requests
          set status = 'expired', expired_cause = v_state->>'expired_cause',
            closed_at = (v_state->>'closed_at')::timestamptz, closed_by_side = v_state->>'closed_by_side'
          where id = v_id and status = 'pending';
        if found then
          insert into public.pilot_events (event_type, user_id, series_id, ride_id, request_id, cause,
            event_day, occurred_at)
          select 'request_expired', null, q.series_id, q.ride_id, q.id, v_state->>'expired_cause',
            (v_now at time zone 'Africa/Cairo')::date, v_now
          from public.seat_requests q where q.id = v_id;
          v_total := v_total + 1;
        end if;
      end if;
    end loop;
    v_after := v_ids[pg_catalog.cardinality(v_ids)];
  end loop;
  return v_total;
end;
$$;

-- Section 14: default EXECUTE never opens an API path; then the exact grants.
revoke all on function
  public.request_limits(), public.taw30_test_pause(),
  public.taw30_request_state(uuid,timestamptz), public.taw30_open_at(uuid,timestamptz),
  public.taw30_person_view(uuid), public.taw30_ride_projection(uuid,uuid,timestamptz),
  public.taw30_request_view(uuid,uuid,timestamptz),
  public.can_request(), public.request_seat(uuid,uuid,integer,text,text),
  public.withdraw_request(uuid), public.decide_request(uuid,text), public.cancel_my_seat(uuid,text),
  public.cancel_my_ride(uuid,text,uuid[],text),
  public.get_my_ride_status(uuid), public.list_ride_requests(uuid), public.get_seat_request(uuid),
  public.get_request_by_client_id(uuid), public.list_my_series(),
  public.list_my_trips(text,timestamptz,text,integer),
  public.taw29_new_share_code(), public.extend_weekday_series(), public.expire_seat_requests(),
  public.taw30_no_future_cancel()
from public, anon, authenticated, service_role;

grant execute on function
  public.can_request(), public.request_seat(uuid,uuid,integer,text,text),
  public.withdraw_request(uuid), public.decide_request(uuid,text), public.cancel_my_seat(uuid,text),
  public.cancel_my_ride(uuid,text,uuid[],text),
  public.get_my_ride_status(uuid), public.list_ride_requests(uuid), public.get_seat_request(uuid),
  public.get_request_by_client_id(uuid), public.list_my_series(),
  public.list_my_trips(text,timestamptz,text,integer)
to authenticated;

-- 8.4: replace only this job, so scheduling is safe to repeat.
select cron.unschedule(j.jobid) from cron.job j where j.jobname = 'taw30-expire-seat-requests';
select cron.schedule('taw30-expire-seat-requests', '*/5 * * * *', 'select public.expire_seat_requests()');
