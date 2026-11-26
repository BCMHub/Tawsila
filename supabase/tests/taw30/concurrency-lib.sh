# shellcheck shell=bash
# TAW-30 spec 8.2: shared harness for concurrency.sh and concurrency-mutations.sh.
# Sourced, never run. Bash 3.2 compatible (macOS): no associative arrays.
#
# Sessions are long-lived psql processes reading from a FIFO, so a scenario can
# open a transaction, take locks, observe other sessions and commit later:
#   sess_open NAME            start session NAME (application_name taw30c_NAME)
#   sess_send NAME SQL        send without waiting
#   sess_sync NAME [SECS]     wait until everything sent so far has run (default 30 s)
#   sess_q NAME SQL [SECS]    send, sync, print the output of SQL; an ERROR in the
#                             output is a harness error (exit status 2)
#   sess_qe NAME SQL [SECS]   sess_q that allows an expected error (read it with sess_error)
#   sess_fast NAME SQL        sess_q with a 1-second bound and no lock wait observed
#   sess_waiting NAME [HOLDER] true when NAME waits on a lock (held by HOLDER)
#   wait_until_waiting NAME [HOLDER]  poll up to 10 s for that
#   sess_close_all            quit every session
# Sync marks are counted in a file per session, so a call made inside a command
# substitution (a subshell) still advances the count seen by the parent shell.
# Fixture ids: id SCN N -> uuid a3SSNNNN-0000-4000-8000-<run nonce>; order by N is
# the uuid order within a scenario.

container=supabase_db_tawsila
db=(docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d postgres)
q() { "${db[@]}" -c "$1"; }
qf() { "${db[@]}"; }

SESS_NAMES=() SESS_FDS=() SESS_PIDS=()
NONCE=${TAW30_CONC_NONCE:-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')}

id() { printf 'a3%02x%04x-0000-4000-8000-%s' "$1" "$2" "$NONCE"; }

sess_index() {
  local i
  for i in "${!SESS_NAMES[@]}"; do [[ ${SESS_NAMES[$i]} == "$1" ]] && { echo "$i"; return 0; }; done
  echo "no session $1" >&2; return 1
}

sess_open() {
  local name=$1 i fd pid
  i=${#SESS_NAMES[@]}; fd=$((i + 10))
  ((fd < 60)) || { echo 'too many sessions' >&2; return 1; }
  mkfifo "$tmp_dir/$name.in"
  : > "$tmp_dir/$name.out"
  # stderr is merged inside the container: docker carries the two streams separately, so a
  # host-side 2>&1 can place an ERROR line after the next batch's sync mark.
  docker exec -i "$container" sh -c 'exec psql -X -q -A -t -v ON_ERROR_STOP=0 -U postgres -d postgres 2>&1' \
    < "$tmp_dir/$name.in" >> "$tmp_dir/$name.out" 2>&1 &
  pid=$!
  eval "exec $fd>\"$tmp_dir/$name.in\""
  SESS_NAMES+=("$name") SESS_FDS+=("$fd") SESS_PIDS+=("$pid")
  echo 0 > "$tmp_dir/$name.mark"
  sess_send "$name" "set application_name = 'taw30c_$name';" || return 1
  sess_sync "$name" 10
}

sess_send() {
  local i fd
  i=$(sess_index "$1") || return 1; fd=${SESS_FDS[$i]}
  printf '%s\n' "$2" >&"$fd"
}

# next_mark NAME: advance NAME's mark counter and print the new value.
next_mark() { local n; n=$(($(cat "$tmp_dir/$1.mark") + 1)); echo "$n" > "$tmp_dir/$1.mark"; echo "$n"; }
# last_batch NAME N: set SESS_LAST to the output between marks N-1 and N.
last_batch() {
  local out="$tmp_dir/$1.out" start
  start=$(grep -nx "SYNC_${1}_$(($2 - 1))" "$out" | cut -d: -f1 || true)
  SESS_LAST=$(awk -v s="${start:-0}" -v m="SYNC_${1}_$2" 'NR > s && $0 != m' "$out" | sed '/^SYNC_/d')
}

# The output of the last synced command batch is in $SESS_LAST.
sess_sync() {
  local name=$1 limit=${2:-30} i fd n mark out deadline
  i=$(sess_index "$name") || return 1; fd=${SESS_FDS[$i]}
  n=$(next_mark "$name"); mark="SYNC_${name}_$n"
  out="$tmp_dir/$name.out"
  printf '\\echo %s\n' "$mark" >&"$fd"
  deadline=$(($(date +%s) + limit))
  while ! grep -qx "$mark" "$out"; do
    if ! kill -0 "${SESS_PIDS[$i]}" 2>/dev/null; then echo "session $name exited" >&2; sed 's/^/    /' "$out" >&2; return 1; fi
    (($(date +%s) <= deadline)) || { echo "session $name timed out after ${limit}s" >&2; return 1; }
    sleep 0.02
  done
  last_batch "$name" "$n"
}

sess_qe() { sess_send "$1" "$2" && sess_sync "$1" "${3:-30}" && printf '%s\n' "$SESS_LAST"; }
sess_q() {
  sess_send "$1" "$2" && sess_sync "$1" "${3:-30}" || return 1
  if printf '%s\n' "$SESS_LAST" | grep -q 'ERROR:  '; then
    echo "  harness: unexpected error in session $1: $(sess_error)" >&2; return 2
  fi
  printf '%s\n' "$SESS_LAST"
}

# The error message of the last synced batch, or empty.
sess_error() { printf '%s\n' "$SESS_LAST" | sed -n 's/.*ERROR:  \(.*\)$/\1/p' | head -n 1; }

sess_waiting() {
  local holder=${2:-}
  [[ $(q "select exists (select 1 from pg_stat_activity w where w.application_name = 'taw30c_$1'
    and w.wait_event_type = 'Lock' and ('$holder' = '' or exists (select 1 from pg_stat_activity h
      where h.application_name = 'taw30c_$holder' and h.pid = any (pg_blocking_pids(w.pid)))))") == t ]]
}

wait_until_waiting() {
  local i
  for i in $(seq 1 500); do sess_waiting "$1" "${2:-}" && return 0; sleep 0.02; done
  echo "session $1 was never observed waiting${2:+ on $2}" >&2; return 1
}

# Send SQL and require it to finish within 1 second with no lock wait observed.
sess_fast() {
  local name=$1 sql=$2 i fd n mark out deadline_ns now
  sess_send "$name" "$sql" || return 1
  i=$(sess_index "$name"); fd=${SESS_FDS[$i]}
  n=$(next_mark "$name"); mark="SYNC_${name}_$n"
  out="$tmp_dir/$name.out"
  printf '\\echo %s\n' "$mark" >&"$fd"
  deadline_ns=$(($(perl -MTime::HiRes=time -e 'printf "%d", time()*1000') + 1000))
  while ! grep -qx "$mark" "$out"; do
    if sess_waiting "$name"; then echo "session $name waited on a lock" >&2; echo "SYMPTOM:wait:$name"; return 1; fi
    now=$(perl -MTime::HiRes=time -e 'printf "%d", time()*1000')
    ((now <= deadline_ns)) || { echo "session $name did not return within 1 second" >&2; echo "SYMPTOM:wait:$name"; return 1; }
    sleep 0.02
  done
  last_batch "$name" "$n"
}

sess_close_all() {
  local i
  for i in "${!SESS_NAMES[@]}"; do
    printf '\\q\n' >&"${SESS_FDS[$i]}" 2>/dev/null || true
    eval "exec ${SESS_FDS[$i]}>&-" 2>/dev/null || true
  done
  for i in "${!SESS_PIDS[@]}"; do
    ( sleep 5; kill "${SESS_PIDS[$i]}" 2>/dev/null ) & wait "${SESS_PIDS[$i]}" 2>/dev/null || true
  done
  SESS_NAMES=() SESS_FDS=() SESS_PIDS=()
  rm -f "$tmp_dir"/*.in "$tmp_dir"/*.mark
}

# Actor setup inside a session: API role and claims (as PostgREST does), silently.
claims_do() { printf "do \$c\$ begin perform set_config('request.jwt.claims', '%s', false); end \$c\$;" "$1"; }
claims_json() { printf '{"sub":"%s","role":"%s"}' "$1" "$2"; }
as_user() { local j; j=$(claims_json "$1" authenticated); printf 'reset role; %s set role authenticated;' "$(claims_do "$j")"; }
as_owner_sql() { printf 'reset role; %s' "$(claims_do '')"; }
as_service() { local j; j=$(claims_json "${1:-00000000-0000-0000-0000-000000000000}" service_role); printf 'reset role; %s set role service_role;' "$(claims_do "$j")"; }

check() { local what=$1; shift; "$@" || { echo "  check failed: $what" >&2; return 1; }; }
expect_eq() { [[ $2 == "$3" ]] || { echo "  $1: got [$2], expected [$3]" >&2; return 1; }; }

# Install the SQL helpers (owner-only schema in the disposable database).
install_helpers() {
  qf >/dev/null <<'SQL'
create schema if not exists taw30_conc;
revoke all on schema taw30_conc from public;
create table if not exists taw30_conc.shared(k text primary key, v uuid not null);

create or replace function taw30_conc.weekday(k int) returns date language sql stable as $$
  select d from (select (now() at time zone 'Africa/Cairo')::date + n as d from generate_series(2, 40) n) x
  where extract(dow from d) between 0 and 4 order by d offset k - 1 limit 1
$$;

-- Shared fixtures: a community, current legal documents and one route (idempotent).
create or replace function taw30_conc.shared_setup() returns void language plpgsql as $$
begin
  if not exists (select 1 from taw30_conc.shared where k = 'community') then
    insert into public.communities(name, sort_order, active) values ('TAW-30 concurrency', 3001, true);
    insert into taw30_conc.shared values ('community', (select id from public.communities where name = 'TAW-30 concurrency'));
    insert into public.places(name, active, sort_order) values ('TAW-30 concurrency A', true, 3001), ('TAW-30 concurrency B', true, 3002);
    insert into public.routes(place_a_id, place_b_id, duration_minutes, active, sort_order)
    select a.id, b.id, 40, true, 3001 from public.places a, public.places b
    where a.name = 'TAW-30 concurrency A' and b.name = 'TAW-30 concurrency B';
    insert into taw30_conc.shared values ('route', (select r.id from public.routes r join public.places a on a.id = r.place_a_id
      where a.name = 'TAW-30 concurrency A'));
  end if;
  if not exists (select 1 from public.legal_documents where kind = 'terms' and is_current) then
    insert into public.legal_documents(kind, version, is_current) values ('terms', 'taw30-conc-v1', true);
  end if;
  if not exists (select 1 from public.legal_documents where kind = 'privacy' and is_current) then
    insert into public.legal_documents(kind, version, is_current) values ('privacy', 'taw30-conc-v1', true);
  end if;
end
$$;
create or replace function taw30_conc.route() returns uuid language sql stable as $$
  select v from taw30_conc.shared where k = 'route'
$$;

create or replace function taw30_conc.car_type(p_id uuid, p_seats int) returns void language sql as $$
  insert into public.car_types(id, code, name, passenger_seats) values (p_id, 'c-' || left(p_id::text, 8) || right(p_id::text, 4),
    'TAW-30 concurrency ' || left(p_id::text, 8), p_seats)
$$;

-- A user with a completed profile and a verified phone; an owner also has an approved car.
drop function if exists taw30_conc.user(uuid, uuid, boolean);
create or replace function taw30_conc.user(p_id uuid, p_owner_type uuid default null, p_verified boolean default true,
  p_approve boolean default true)
returns void language plpgsql as $$
begin
  insert into auth.users(id) values (p_id);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform public.complete_profile('Conc', case when p_owner_type is null then 'Rider' else 'Owner' end,
    (select v from taw30_conc.shared where k = 'community'), case when p_owner_type is null then 'rider' else 'car_owner' end,
    true, (select version from public.legal_documents where kind = 'terms' and is_current),
    (select version from public.legal_documents where kind = 'privacy' and is_current));
  if p_owner_type is not null then
    perform public.submit_car(gen_random_uuid(), null, 'Conc brand', null, 'Conc model', p_owner_type, 2020,
      'ب' || (1000 + (('x' || right(replace(p_id::text, '-', ''), 3))::bit(12)::int % 9000))::text);
    perform set_config('request.jwt.claims', '', true);
    if p_approve then perform public.review_item(p_id, 'car_owner', 1, 'approved', null); end if;
  end if;
  perform set_config('request.jwt.claims', '', true);
  -- Unique per fixture: hex digits 3-8 of the id are the scenario and user numbers
  -- (id() above), so no two users of one run share a verified phone.
  update public.accounts set phone_e164 = '+2010' || lpad((('x' || substr(p_id::text, 3, 6))::bit(24)::int)::text, 8, '0'),
    phone_verified = p_verified where user_id = p_id;
end
$$;

-- A series with one ride per (id, date); departure time p_time; seats p_seats.
create or replace function taw30_conc.series(p_series uuid, p_owner uuid, p_repeat text, p_time time,
  p_rides uuid[], p_dates date[], p_seats int default 3, p_direction text default 'a_to_b') returns void language sql as $$
  insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date, departure_time,
    flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
  values (p_series, p_owner, gen_random_uuid(), taw30_conc.route(), p_direction, (select min(d) from unnest(p_dates) d),
    p_time, 0, p_seats, p_repeat, p_rides[1], cardinality(p_rides));
  insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at, seats_offered, share_code)
  select r, p_series, p_owner, taw30_conc.route(), p_direction, d, (d + p_time) at time zone 'Africa/Cairo', p_seats,
    upper(substr(translate(md5(r::text), 'ilou', '0123'), 1, 8))
  from unnest(p_rides, p_dates) x(r, d);
$$;

-- Move a ride (and, for a one-ride series, its series) to depart p_seconds from now.
create or replace function taw30_conc.depart_in(p_ride uuid, p_seconds numeric) returns timestamptz language plpgsql as $$
declare t timestamptz := clock_timestamp() + p_seconds * interval '1 second';
begin
  -- The date follows the departure unless another day of the series already has it
  -- (unique (series_id, ride_date)); no rule ties ride_date to departs_at.
  update public.rides r set departs_at = t, ride_date = case when exists (
      select 1 from public.rides o where o.series_id = r.series_id and o.id <> r.id
        and o.ride_date = (t at time zone 'Africa/Cairo')::date)
    then r.ride_date else (t at time zone 'Africa/Cairo')::date end
  where r.id = p_ride;
  return t;
end
$$;

-- Committed setup calls through the client functions (claims of p_actor).
create or replace function taw30_conc.call(p_actor uuid, p_sql text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  execute p_sql into r;
  perform set_config('request.jwt.claims', '', true);
  return r;
end
$$;
create or replace function taw30_conc.request(p_rider uuid, p_key uuid, p_ride uuid, p_seats int default 1) returns uuid
language sql as $$
  select (taw30_conc.call(p_rider, format('select public.request_seat(%L::uuid, %L::uuid, %s, null::text, null::text)',
    p_key, p_ride, p_seats))->>'request_id')::uuid
$$;
create or replace function taw30_conc.accept(p_owner uuid, p_request uuid) returns jsonb language sql as $$
  select taw30_conc.call(p_owner, format('select public.decide_request(%L::uuid, %L)', p_request, 'accept'))
$$;

-- Invariants over every ride (seat invariant, capacity) and request/hold coherence.
create or replace function taw30_conc.invariant() returns boolean language sql stable as $$
  select not exists (select 1 from public.rides r
      where r.seats_taken > r.seats_offered or r.seats_taken <> coalesce((select sum(h.seats) from public.seat_holds h
        where h.ride_id = r.id and h.status = 'held'), 0))
    and not exists (select 1 from public.seat_holds h join public.rides r on r.id = h.ride_id
      where h.status = 'held' and r.status = 'cancelled')
    and not exists (select 1 from public.seat_holds h join public.seat_requests q on q.id = h.request_id
      where (h.status = 'held') <> (q.status = 'accepted') or h.ride_id <> q.ride_id or h.seats <> q.seats)
    and not exists (select 1 from public.seat_requests q where q.status = 'accepted'
      and (select count(*) from public.seat_holds h where h.request_id = q.id and h.status = 'held') <> 1)
$$;
-- Event counts of the given series as type=n pairs, ordered by type.
create or replace function taw30_conc.events(p_series uuid[]) returns text language sql stable as $$
  select coalesce(string_agg(event_type || '=' || n, ',' order by event_type), '')
  from (select event_type, count(*) n from public.pilot_events where series_id = any (p_series) group by 1) x
$$;
create or replace function taw30_conc.state(p_request uuid) returns text language sql stable as $$
  select status || coalesce('/' || expired_cause, '') from public.seat_requests where id = p_request
$$;

-- Maintenance deletion (spec 3.5): owners first, then the rest, under the expiry lock.
create or replace function taw30_conc.cleanup(p_prefix text) returns void language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('taw30-expire'));
  delete from auth.users u where u.id::text like p_prefix || '%'
    and exists (select 1 from public.ride_series s where s.owner_id = u.id);
  delete from auth.users u where u.id::text like p_prefix || '%';
  delete from public.car_types t where t.id::text like p_prefix || '%';
end
$$;
select taw30_conc.shared_setup();
SQL
}

# The prefix of one scenario's ids in this run (for cleanup).
scn_prefix() { printf 'a3%02x' "$1"; }
cleanup_scn() { q "select taw30_conc.cleanup('$(scn_prefix "$1")')" >/dev/null; }
# Nonce-specific cleanup: only this run's rows of the scenario.
cleanup_run() {
  # Series first: a fixture user may be an owner and also a rider on another fixture series,
  # and a NO ACTION rider reference is checked before a sibling owner's series cascade.
  q "select pg_advisory_xact_lock(hashtext('taw30-expire'));
     delete from public.ride_series s where s.owner_id::text like '$(scn_prefix "$1")%-$NONCE';
     delete from auth.users u where u.id::text like '$(scn_prefix "$1")%-$NONCE'
       and exists (select 1 from public.ride_series s where s.owner_id = u.id);
     delete from auth.users u where u.id::text like '$(scn_prefix "$1")%-$NONCE';
     delete from public.car_types t where t.id::text like '$(scn_prefix "$1")%-$NONCE';" >/dev/null
}

# End-of-scenario assertions common to every scenario (spec 8.2).
common_end() {
  local scn=$1 series_csv=$2 expected_events=$3 got
  [[ $(q 'select taw30_conc.invariant()') == t ]] || { echo '  seat invariant, capacity or hold coherence broken' >&2; return 1; }
  got=$(q "select taw30_conc.events(array[$series_csv]::uuid[])")
  expect_eq 'event counts' "$got" "$expected_events"
}

# fx SCN SERIES_N REPEAT DAYS SEATS [TIME] [OWNER_N] [DIRECTION]
# Creates (once per owner) the owner OWNER_N (default 1) with car type 2 (4 seats),
# then series SERIES_N with DAYS rides on weekdays 1..DAYS (ride ids SERIES_N*100+k).
# Sets O (owner), T (car type), S (series) and D (0-based ride ids).
fx() {
  local s=$1 sn=$2 repeat=$3 days=$4 seats=$5 time=${6:-07:00} on=${7:-1} dir=${8:-a_to_b} k rides='' dates=''
  O=$(id "$s" "$on"); T=$(id "$s" 2); S=$(id "$s" "$sn"); D=()
  for k in $(seq 1 "$days"); do
    D[$((k - 1))]=$(id "$s" $((sn * 100 + k)))
    rides="$rides'${D[$((k - 1))]}',"; dates="${dates}taw30_conc.weekday($k),"
  done
  qf >/dev/null <<SQL
do \$f\$ begin
  if not exists (select 1 from public.car_types where id = '$T') then perform taw30_conc.car_type('$T', 4); end if;
  if not exists (select 1 from auth.users where id = '$O') then perform taw30_conc.user('$O', '$T'); end if;
end \$f\$;
select taw30_conc.series('$S', '$O', '$repeat', '$time', array[${rides%,}]::uuid[], array[${dates%,}], $seats, '$dir');
SQL
}
# riders SCN FIRST_N COUNT: create riders FIRST_N.. and set R (0-based).
riders() {
  local s=$1 first=$2 count=$3 k
  R=()
  for k in $(seq 0 $((count - 1))); do
    R[$k]=$(id "$s" $((first + k)))
    q "select taw30_conc.user('${R[$k]}')" >/dev/null
  done
}
req() { q "select taw30_conc.request('$1', '$2', '$3', ${4:-1})"; }
accept_now() { q "select taw30_conc.accept('$1', '$2')->>'result'"; }
st() { q "select taw30_conc.state('$1')"; }
