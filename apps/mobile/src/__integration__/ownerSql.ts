/// <reference types="node" />

import { execFileSync } from 'node:child_process';
import './environment';

// Same loopback-guarded owner connection as supabase/tests/taw30/integration.sh.
// Keep SQL on stdin and capture both output streams so failures expose no raw
// commands, rows, or connection details to Jest.
function ownerSql(sql: string): string {
  try {
    return execFileSync('docker', [
      'exec', '-i', 'supabase_db_tawsila', 'psql', '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-A', '-t',
    ], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 });
  } catch {
    throw Error('Local database owner SQL failed (output omitted)');
  }
}

function uuidLiteral(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw Error('Invalid integration fixture id');
  }
  return `'${id}'::uuid`;
}

function rows<T>(query: string): T[] {
  const output = ownerSql(`
    select coalesce(json_agg(result), '[]'::json) from (${query}) as result;
  `);
  try {
    return JSON.parse(output) as T[];
  } catch {
    throw Error('Invalid local database owner SQL result (output omitted)');
  }
}

export function verifyFixturePhone(userId: string): void {
  const id = uuidLiteral(userId);
  const digits = userId.replace(/\D/g, '').padEnd(9, '0');
  const phone = `+201${['0', '1', '2', '5'][Number(digits[0]) % 4]}${digits.slice(1, 9)}`;
  const updated = ownerSql(`
    update public.accounts set phone_verified = true, phone_e164 = '${phone}'
    where user_id = ${id} returning user_id;
  `).trim();
  if (updated !== userId.toLowerCase()) throw Error('Local fixture account missing during phone verification');
}

export function readRideEvents(rideId: string) {
  return rows<{ event_type: string; user_id: string | null }>(`
    select event_type, user_id, source, ride_state, repeat, ride_count
    from public.pilot_events where ride_id = ${uuidLiteral(rideId)}
    order by id
  `);
}

export function readRequestEvents(seriesId: string) {
  return rows(`
    select event_type, user_id, series_id, ride_id, request_id, seats, scope, reason, day_count, cause,
      event_day = (occurred_at at time zone 'Africa/Cairo')::date as cairo_event_day
    from public.pilot_events where series_id = ${uuidLiteral(seriesId)}
    order by id
  `);
}

export function readRequestFixtureState(seriesId: string, rideId: string, riderIds: string[]) {
  const series = uuidLiteral(seriesId);
  const ride = uuidLiteral(rideId);
  const riders = riderIds.map(uuidLiteral).join(', ');
  return rows<{ request_count: number; event_count: number }>(`
    select (select count(*) from public.seat_requests
        where series_id = ${series} or ride_id = ${ride} or rider_id = any(array[${riders}]::uuid[])) as request_count,
      (select count(*) from public.pilot_events
        where series_id = ${series} or ride_id = ${ride} or user_id = any(array[${riders}]::uuid[])) as event_count
  `)[0];
}

export function readFixtureHolds(seriesId: string) {
  return rows(`
    select h.request_id, h.status, c.id is not null as has_cancellation
    from public.seat_holds h
    join public.rides r on r.id = h.ride_id
    left join public.cancellations c on c.id = h.cancellation_id
    where r.series_id = ${uuidLiteral(seriesId)}
  `);
}

export function cleanupRequestFixtures(owners: readonly string[], riders: readonly string[]): void {
  if (owners.length === 0 && riders.length === 0) return;
  const ownerIds = owners.map(uuidLiteral).join(', ');
  const riderIds = riders.map(uuidLiteral).join(', ');
  const fixtureIds = [...owners, ...riders].map(uuidLiteral).join(', ');
  ownerSql(`
    begin;
    select pg_advisory_xact_lock(hashtext('taw30-expire'));
    delete from auth.users where id = any(array[${ownerIds}]::uuid[]);
    delete from auth.users where id = any(array[${riderIds}]::uuid[]);
    do $$
    begin
      if exists (
        select from auth.users where id = any(array[${fixtureIds}]::uuid[])
      ) then
        raise exception 'request_fixture_users_not_deleted';
      end if;
      if exists (
        select from public.rides r
        where r.seats_taken <> coalesce((
          select sum(h.seats) from public.seat_holds h
          where h.ride_id = r.id and h.status = 'held'
        ), 0)
      ) then
        raise exception 'request_fixture_seat_invariant_failed';
      end if;
    end
    $$;
    commit;
  `);
}

/** Keep auth records in Postgres. The test receives existence and row equality evidence. */
export function readLogoutFixture(userId: string, sessionIds: readonly string[]) {
  const user = uuidLiteral(userId);
  const sessions = sessionIds.map(uuidLiteral);
  const state = rows<{
    sessions: boolean[];
    user_hash: string | null;
    account_hash: string | null;
    profile_hash: string | null;
  }>(`
    select array[${sessions.map(id => `exists(
      select 1 from auth.sessions s where s.id = ${id} and s.user_id = ${user}
    )`).join(', ')}]::boolean[] as sessions,
      (select md5(row_to_json(u)::text) from auth.users u where u.id = ${user}) as user_hash,
      (select md5(row_to_json(a)::text) from public.accounts a where a.user_id = ${user}) as account_hash,
      (select md5(row_to_json(p)::text) from public.profiles p where p.user_id = ${user}) as profile_hash
  `)[0];
  if (!state) throw Error('Local logout fixture SQL returned no result (output omitted)');
  return state;
}
