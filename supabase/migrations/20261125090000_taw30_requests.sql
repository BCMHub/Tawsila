-- TAW-30 (spec section 3, plan T2): seat requests, holds and cancellations; the
-- pilot_events change; the service_role revokes (O5, F25); no future cancellation time (3.6).

-- 3.6 first: refuse to migrate a database holding a future cancellation time, before any change.
-- The locks (series, then rides, as in 8.1) block writes from the scan until the triggers
-- below exist and the migration commits, so no future cancellation time can be committed in
-- between. Taken inside the block: the CLI's migration batch rejects a top-level LOCK.
do $$
begin
  lock table public.ride_series, public.rides in share row exclusive mode;
  if exists (select 1 from public.rides where cancelled_at > pg_catalog.clock_timestamp())
     or exists (select 1 from public.ride_series where cancelled_at > pg_catalog.clock_timestamp()) then
    raise exception 'future_cancelled_at_present';
  end if;
end
$$;

-- 3.1 One ride day each.
create table public.seat_requests (
  id uuid primary key default gen_random_uuid(),
  rider_id uuid not null references public.accounts(user_id) on delete no action,
  client_request_id uuid not null,
  series_id uuid not null references public.ride_series(id) on delete cascade,
  ride_id uuid not null references public.rides(id) on delete cascade,
  seats smallint not null check (seats between 1 and 8),
  pickup_text text check (pickup_text is null
    or (pickup_text = btrim(pickup_text) and char_length(pickup_text) between 1 and 80)),
  message text check (message is null
    or (message = btrim(message) and char_length(message) between 1 and 200)),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'expired', 'cancelled')),
  expired_cause text check (expired_cause in ('departed', 'ride_cancelled')),
  decided_at timestamptz,
  closed_at timestamptz,
  closed_by_side text check (closed_by_side in ('rider', 'owner', 'system')),
  created_at timestamptz not null,
  unique (rider_id, client_request_id),
  -- Each "exactly when" pairing of 3.1.
  check ((expired_cause is not null) = (status = 'expired')),
  check ((decided_at is not null) = (status in ('accepted', 'declined', 'cancelled'))),
  check ((closed_at is not null) = (status in ('declined', 'withdrawn', 'expired', 'cancelled'))),
  check ((closed_by_side is not null) = (closed_at is not null))
);
create index seat_requests_series_status on public.seat_requests (series_id, status);
create index seat_requests_pending_ride on public.seat_requests (ride_id) where status = 'pending';
create index seat_requests_rider_created on public.seat_requests (rider_id, created_at);
-- O2: the one-open-request-per-day backstop.
create unique index seat_requests_one_open_per_day on public.seat_requests (rider_id, ride_id)
  where status in ('pending', 'accepted');

-- 3.3 One row per cancelled ride day per action (before 3.2, which references it).
create table public.cancellations (
  id uuid primary key,
  action_id uuid not null,
  actor_id uuid not null references public.accounts(user_id) on delete no action,
  actor_side text not null check (actor_side in ('rider', 'owner')),
  series_id uuid not null references public.ride_series(id) on delete cascade,
  ride_id uuid references public.rides(id) on delete cascade,
  request_id uuid references public.seat_requests(id) on delete cascade,
  scope text not null check (scope in ('one_day', 'chosen_days', 'all')),
  reason text not null,
  created_at timestamptz not null,
  unique (action_id, ride_id),
  check ((request_id is not null) = (actor_side = 'rider')),
  check (actor_side <> 'rider' or scope = 'one_day'),
  check (ride_id is not null or (actor_side = 'owner' and scope = 'all')),
  check ((actor_side = 'rider'
          and reason in ('change_of_plans', 'found_another_ride', 'owner_changed_plan', 'something_else'))
      or (actor_side = 'owner'
          and reason in ('change_of_plans', 'car_not_available', 'not_enough_riders', 'something_else')))
);
create unique index cancellations_zero_day_action on public.cancellations (action_id) where ride_id is null;

-- 3.2 The seat of an accepted request.
create table public.seat_holds (
  id uuid primary key,
  request_id uuid not null unique references public.seat_requests(id) on delete cascade,
  ride_id uuid not null references public.rides(id) on delete cascade,
  seats smallint not null check (seats between 1 and 8),
  status text not null default 'held' check (status in ('held', 'cancelled')),
  cancellation_id uuid references public.cancellations(id) on delete no action,
  cancelled_at timestamptz,
  created_at timestamptz not null,
  check ((cancellation_id is not null) = (status = 'cancelled')),
  check ((cancelled_at is not null) = (status = 'cancelled'))
);
create index seat_holds_held_ride on public.seat_holds (ride_id) where status = 'held';

-- Section 14: RLS on, no policies, no privilege for any API role.
alter table public.seat_requests enable row level security;
alter table public.cancellations enable row level security;
alter table public.seat_holds enable row level security;
revoke all on public.seat_requests, public.cancellations, public.seat_holds
  from public, anon, authenticated, service_role;

-- 3.4 pilot_events: drop the two TAW-29 checks by the names read from pg_constraint (V8):
-- the event_type column check and the table check. The repeat and ride_count checks stay.
do $$
declare
  v_type_check name;
  v_table_check name;
begin
  select c.conname into strict v_type_check
  from pg_catalog.pg_constraint c
  join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
  where c.conrelid = 'public.pilot_events'::regclass and c.contype = 'c' and a.attname = 'event_type';
  select c.conname into strict v_table_check
  from pg_catalog.pg_constraint c
  where c.conrelid = 'public.pilot_events'::regclass and c.contype = 'c' and pg_catalog.cardinality(c.conkey) > 1;
  execute format('alter table public.pilot_events drop constraint %I', v_type_check);
  execute format('alter table public.pilot_events drop constraint %I', v_table_check);
end
$$;

alter table public.pilot_events
  add column request_id uuid references public.seat_requests(id) on delete set null,
  add column seats smallint check (seats between 1 and 8),
  add column scope text check (scope in ('one_day', 'chosen_days', 'all')),
  add column reason text,
  add column day_count smallint check (day_count >= 0),
  add column cause text check (cause in ('departed', 'ride_cancelled'));
alter table public.pilot_events alter column user_id drop not null;

-- Named explicitly: unnamed checks would reuse the dropped TAW-29 names.
alter table public.pilot_events
  add constraint pilot_events_type_check check (event_type in ('ride_posted', 'ride_viewed', 'request_created', 'request_accepted',
    'request_declined', 'request_withdrawn', 'seat_cancelled', 'ride_cancelled', 'request_expired')),
  add constraint pilot_events_shape_check check (
    -- The two TAW-29 branches as before (with the user now stated), the six new columns null.
    (event_type = 'ride_posted' and user_id is not null and source is null and ride_state is null
      and repeat is not null and ride_count is not null
      and request_id is null and seats is null and scope is null and reason is null
      and day_count is null and cause is null)
    or (event_type = 'ride_viewed' and user_id is not null and source is not null
      and source in ('list', 'link', 'published')
      and ride_state is not null and ride_state in ('available', 'full', 'departed', 'cancelled', 'withdrawn')
      and request_id is null and seats is null and scope is null and reason is null
      and day_count is null and cause is null)
    -- The TAW-30 types: key columns (series_id, ride_id, request_id) are free (on delete set null).
    or (event_type in ('request_created', 'request_accepted') and user_id is not null and seats is not null
      and source is null and ride_state is null and repeat is null and ride_count is null
      and scope is null and reason is null and day_count is null and cause is null)
    or (event_type in ('request_declined', 'request_withdrawn') and user_id is not null
      and source is null and ride_state is null and repeat is null and ride_count is null
      and seats is null and scope is null and reason is null and day_count is null and cause is null)
    or (event_type = 'seat_cancelled' and user_id is not null and reason is not null
      and reason in ('change_of_plans', 'found_another_ride', 'owner_changed_plan', 'something_else')
      and source is null and ride_state is null and repeat is null and ride_count is null
      and seats is null and scope is null and day_count is null and cause is null)
    or (event_type = 'ride_cancelled' and user_id is not null and scope is not null and day_count is not null
      and reason is not null
      and reason in ('change_of_plans', 'car_not_available', 'not_enough_riders', 'something_else')
      and source is null and ride_state is null and repeat is null and ride_count is null
      and seats is null and cause is null)
    -- F80: the expiry carries no user; the rider is reachable through request_id.
    or (event_type = 'request_expired' and user_id is null and cause is not null
      and source is null and ride_state is null and repeat is null and ride_count is null
      and seats is null and scope is null and reason is null and day_count is null)
  );

-- F25: no API role reads raw event rows; re-assert TAW-29's sequence revoke (F88).
revoke select on public.pilot_events from service_role;
revoke all on sequence public.pilot_events_id_seq from public, anon, authenticated, service_role;

-- O5: service_role keeps only SELECT on accounts (table and column privileges).
revoke insert, update, delete, truncate, references, trigger, maintain on public.accounts from service_role;
do $$
declare
  v_column name;
begin
  for v_column in
    select a.attname from pg_catalog.pg_attribute a
    where a.attrelid = 'public.accounts'::regclass and a.attnum > 0 and not a.attisdropped
  loop
    execute format('revoke insert (%1$I), update (%1$I), references (%1$I) on public.accounts from service_role',
      v_column);
  end loop;
end
$$;

-- 3.6 The guard: owner-only, empty search path, on rides and ride_series.
create function public.taw30_no_future_cancel() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.cancelled_at > pg_catalog.clock_timestamp() then
    raise exception 'future_cancelled_at';
  end if;
  return new;
end
$$;
revoke all on function public.taw30_no_future_cancel() from public, anon, authenticated, service_role;

create trigger taw30_no_future_cancel
  before insert or update of status, cancelled_at on public.rides
  for each row execute function public.taw30_no_future_cancel();
create trigger taw30_no_future_cancel
  before insert or update of status, cancelled_at on public.ride_series
  for each row execute function public.taw30_no_future_cancel();
