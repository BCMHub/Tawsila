/* eslint-disable @typescript-eslint/no-require-imports -- Load the real host and SDK in the active isolate. */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import type { AuthHost } from '../../features/auth/host';
import {
  clearPendingAttempts, getPendingAttempt, reconcilePendingAttempt, savePendingAttempt, sendPendingAttempt,
  type AttemptClientMaker, type AttemptRpcResponse, type AttemptSession, type PendingAttemptInput,
} from '../../features/requests/pendingAttempt';
import { setHostForTests } from '../../lib/supabase';
import { createTestHost } from '../auth/host/testHost';

type Owner = NonNullable<ReturnType<AuthHost['ownerHandle']>>;
const ownerA = Object.freeze({});
const sessionA: AttemptSession = { userId: 'user-a', owner: ownerA };
const sessionB: AttemptSession = { userId: 'user-b', owner: ownerA };
const attemptInput: PendingAttemptInput = { rideId: 'ride-1', clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null };
const seatArgs = ['request_seat', { p_client_request_id: 'key-1', p_ride_id: 'ride-1', p_seats: 2, p_pickup_text: 'Corner of 9th', p_message: null }];
const person = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const projection = { ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b', from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45, ride_date: '2026-11-26', departure_time: '07:30', departs_at: '2026-11-26T07:30:00+02:00', flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2', notes: null, created_at: '2026-11-20T09:00:00+02:00', state: 'available', is_own: false, owner_display: 'Sherif E.', owner_initials: 'SE', owner_member_since: 'Oct 2026', owner_phone_verified: true, car_label: 'Catalogue car · Sedan' };
const riderView = { request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null, created_at: '2026-11-25T18:00:00+02:00', decided_at: null, closed_at: null, ride_id: 'ride-1', ride_date: '2026-11-26', pickup_text: 'Corner of 9th', message: null, client_request_id: 'key-1', role: 'rider', driver: person, ride: projection, day_state: 'available', series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null, cancellable: false, last_cancel_reason: null };

function sendFixture() {
  let response: AttemptRpcResponse = { data: null, error: null, status: 200 };
  let thrown: unknown;
  const calls: unknown[][] = [];
  const owners: Owner[] = [];
  const makeClient: AttemptClientMaker = owner => { owners.push(owner); return { rpc: async (name: string, args?: Record<string, unknown>) => { calls.push([name, args]); if (thrown) throw thrown; return response; } }; };
  return { makeClient, calls, owners, reply: (next: AttemptRpcResponse) => { response = next; }, fail: (error: unknown) => { thrown = error; } };
}

let settlementHost: AuthHost;

beforeEach(() => {
  settlementHost = createTestHost().host;
  setHostForTests({
    ...settlementHost,
    snapshot: () => ({ ...settlementHost.snapshot(), state: 'signedIn' }),
    isOwner: owner => owner === ownerA,
    sessionStatus: owner => owner === ownerA ? 'ok' : 'none',
  });
});

afterEach(() => {
  clearPendingAttempts();
  settlementHost.dispose();
  setHostForTests();
  jest.restoreAllMocks();
});

test('7: the store is keyed by the signed-in user and the ride', () => {
  savePendingAttempt(attemptInput, sessionA);
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ userId: 'user-a', owner: ownerA, rideId: 'ride-1', clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null });
  expect(getPendingAttempt(sessionA, 'ride-2')).toBeNull();
  expect(getPendingAttempt(sessionB, 'ride-1')).toBeNull();
  savePendingAttempt({ ...attemptInput, rideId: 'ride-2', clientRequestId: 'key-2', seats: 1, pickupText: null, message: 'Good morning' }, sessionA);
  expect(getPendingAttempt(sessionA, 'ride-2')).toMatchObject({ clientRequestId: 'key-2' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7: the store is cleared on sign-out and on a change of the signed-in user', () => {
  savePendingAttempt(attemptInput, sessionA);
  savePendingAttempt({ ...attemptInput, rideId: 'ride-2' }, sessionB);
  clearPendingAttempts();
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
  expect(getPendingAttempt(sessionB, 'ride-2')).toBeNull();
});

test('7: a send or lookup without a saved attempt does nothing', async () => {
  const f = sendFixture();
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'none' });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'none' });
  expect(f.calls).toEqual([]);
});

test('7 settlement: a created request settles the attempt and returns the typed result', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request_id: 'req-1', state: 'pending', replayed: false }, error: null, status: 200 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'created', requestId: 'req-1', state: 'pending', replayed: false });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
  expect(f.calls).toEqual([seatArgs]);
  expect(f.owners).toEqual([ownerA]);
});

test('7 settlement: a replayed request settles the attempt', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request_id: 'req-1', state: 'accepted', replayed: true }, error: null, status: 200 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'created', requestId: 'req-1', state: 'accepted', replayed: true });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
});

test('7 settlement: request_conflict settles the attempt', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'request_conflict' }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'refused', code: 'request_conflict' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
});

test.each(['own_ride', 'ride_unavailable', 'invalid_seats', 'not_enough_seats', 'invalid_pickup_text', 'invalid_message', 'contact_details_not_allowed', 'rate_limited', 'too_many_pending', 'already_declined', 'already_requested'] as const)('7 settlement: the 5.2 steps 5–9 code %s is raised after the key lookup and settles', async code => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'refused', code });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
});

test.each(['phone_unverified', 'profile_incomplete'] as const)('7 settlement: the gate error %s proves nothing about the key and does not settle', async code => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'gate', code });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test.each(['try_again', 'not_authenticated', 'missing_argument', 'ride_not_found', 'account_missing', 'unsupported_isolation'] as const)('7 settlement: the before-lookup error %s does not settle', async code => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test.each([undefined, 0, 401, 408, 429, 500, 503])('7 settlement: transport status %s does not settle', async status => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'private request payload' }, status });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7 settlement: a thrown network error does not settle', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture(); f.fail(Error('synthetic private value'));
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7 settlement: an unknown code does not settle', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'mystery_code' }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7: every send and every lookup goes through its own attempt-bound client', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'try_again' }, status: 400 });
  await sendPendingAttempt('ride-1', sessionA, f.makeClient);
  await sendPendingAttempt('ride-1', sessionA, f.makeClient);
  f.reply({ data: { request: null }, error: null, status: 200 });
  await reconcilePendingAttempt('ride-1', sessionA, f.makeClient);
  expect(f.calls).toEqual([seatArgs, seatArgs, ['get_request_by_client_id', { p_client_request_id: 'key-1' }]]);
  expect(f.owners).toEqual([ownerA, ownerA, ownerA]);
});

test('7 F45: a send under a different signed-in user discards the attempt unsent', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  await expect(sendPendingAttempt('ride-1', sessionB, f.makeClient)).resolves.toEqual({ kind: 'discarded' });
  await expect(reconcilePendingAttempt('ride-1', sessionB, f.makeClient)).resolves.toEqual({ kind: 'discarded' });
  expect(f.calls).toEqual([]);
  expect(f.owners).toEqual([]);
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
});

test('7: an account switch while a send is paused discards the response', async () => {
  savePendingAttempt(attemptInput, sessionA);
  let release: (response: AttemptRpcResponse) => void = () => {};
  const gate = new Promise<AttemptRpcResponse>(resolve => { release = resolve; });
  const makeClient: AttemptClientMaker = () => ({ rpc: () => gate });
  const pending = sendPendingAttempt('ride-1', sessionA, makeClient);
  clearPendingAttempts();
  release({ data: { request_id: 'req-1', state: 'pending', replayed: false }, error: null, status: 200 });
  await expect(pending).resolves.toEqual({ kind: 'discarded' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
  expect(getPendingAttempt(sessionB, 'ride-1')).toBeNull();
});

test('7: an account switch while a lookup is paused discards its response too', async () => {
  savePendingAttempt(attemptInput, sessionA);
  let release: (response: AttemptRpcResponse) => void = () => {};
  const gate = new Promise<AttemptRpcResponse>(resolve => { release = resolve; });
  const makeClient: AttemptClientMaker = () => ({ rpc: () => gate });
  const pending = reconcilePendingAttempt('ride-1', sessionA, makeClient);
  clearPendingAttempts();
  release({ data: { request: riderView }, error: null, status: 200 });
  await expect(pending).resolves.toEqual({ kind: 'discarded' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
});

test('7 reconciliation: a found lookup settles the attempt as that request', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request: riderView }, error: null, status: 200 });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'found', request: riderView });
  expect(getPendingAttempt(sessionA, 'ride-1')).toBeNull();
  expect(f.calls).toEqual([['get_request_by_client_id', { p_client_request_id: 'key-1' }]]);
});

test('7 reconciliation / 6.2: a not-found lookup keeps the attempt saved for one re-send of the same key and payload', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request: null }, error: null, status: 200 });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'not_found' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
  f.reply({ data: { request_id: 'req-2', state: 'pending', replayed: false }, error: null, status: 200 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'created', requestId: 'req-2', state: 'pending', replayed: false });
  expect(f.calls[1]).toEqual(seatArgs);
});

test.each([undefined, 0, 401, 408, 429, 500, 503])('7 reconciliation: a failed lookup (status %s) keeps the attempt unsettled', async status => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'private request payload' }, status });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'failed' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7 reconciliation: a thrown lookup error keeps the attempt unsettled', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture(); f.fail(Error('synthetic private value'));
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'failed' });
  expect(getPendingAttempt(sessionA, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});


const dataUrl = 'https://seat-unit.example';
const signOut = { id: 'seat-test', kind: 'signout', phase: 'requested' };
const created = { request_id: 'req-1', state: 'pending', replayed: false };
const rideStatus = {
  ride: projection, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [],
};

function withSeatHost(run: (fixture: ReturnType<typeof seatHostFixture>) => Promise<void>) {
  return jest.isolateModulesAsync(async () => {
    const fixture = seatHostFixture();
    try {
      await run(fixture);
    } finally {
      fixture.dispose();
    }
  });
}

function seatHostFixture() {
  const { createTestHost } = require('../auth/host/testHost') as typeof import('../auth/host/testHost');
  const { createAppStateSource } = require('../auth/host/host2Harness') as typeof import('../auth/host/host2Harness');
  const { sessionJson, tokenResponse } = require('../auth/host/harness') as typeof import('../auth/host/harness');
  const { setHostForTests } = require('../../lib/supabase') as typeof import('../../lib/supabase');
  const lookup = require('../../features/requests/attemptSession') as typeof import('../../features/requests/attemptSession');
  const api = require('../../features/requests/api') as typeof import('../../features/requests/api');
  const store = require('../../features/requests/pendingAttempt') as typeof import('../../features/requests/pendingAttempt');
  const transportCalls: { url: string; init?: RequestInit }[] = [];
  let respond: (url: string) => Response | Promise<Response> = () => Response.json(created);
  const transport: typeof fetch = async (input, init) => {
    const url = String(input);
    transportCalls.push({ url, init });
    return respond(url);
  };
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(transport);
  const oldUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.EXPO_PUBLIC_SUPABASE_URL = dataUrl;
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'seat-publishable-key';
  const hosts: AuthHost[] = [];
  const endResults: ReturnType<AuthHost['endSession']>[] = [];

  function build(overrides?: (host: AuthHost) => Partial<AuthHost>) {
    const fixture = createTestHost({
      dataUrl, publishableKey: 'seat-publishable-key', fetch: transport,
      appState: createAppStateSource('background'), markerBytes: 'signed-out-v1',
    });
    const host = fixture.host;
    hosts.push(host);
    setHostForTests({
      ...host,
      endSession(owner) {
        const result = host.endSession(owner);
        endResults.push(result);
        return result;
      },
      ...overrides?.(host),
    });
    fixture.factory.respond(url => new URL(url).searchParams.get('grant_type') === 'id_token', tokenResponse);
    return {
      ...fixture,
      async signedIn(): Promise<AttemptSession> {
        await fixture.toSignedIn();
        const owner = host.ownerHandle();
        if (!owner) throw Error('Expected a committed owner');
        const session = await host.sessionOf(owner);
        if (!session) throw Error('Expected a stored session');
        return { userId: session.userId, owner };
      },
      async persist(accessToken?: string) {
        if (!accessToken) fixture.native.rejectNext(op => op.op === 'set');
        await fixture.factory.options[0].storage.setItem(fixture.storageKey, sessionJson(
          accessToken === undefined ? undefined : { access_token: accessToken },
        ));
      },
    };
  }

  return {
    build, store, api, transportCalls, endResults,
    holdTransport() {
      const arrived = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      respond = () => { arrived.resolve(); return response.promise; };
      return { arrived: arrived.promise, release: response.resolve, reject: response.reject };
    },
    respondWith(next: typeof respond) { respond = next; },
    getAttemptSession: lookup.getAttemptSession,
    checkSeatOwner: lookup.checkSeatOwner,
    dispose() {
      for (const host of hosts.reverse()) host.dispose();
      setHostForTests();
      fetchSpy.mockRestore();
      if (oldUrl === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
      else process.env.EXPO_PUBLIC_SUPABASE_URL = oldUrl;
      if (oldKey === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      else process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = oldKey;
    },
  };
}

test.each([
  ['sendPendingAttempt', 'request_seat', created, 'created'],
  ['reconcilePendingAttempt', 'get_request_by_client_id', { request: null }, 'not_found'],
] as const)('T19 dispatch: %s uses the host transport', (action, rpc, body, kind) =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    const held = f.holdTransport();
    const result = f.store[action]('ride-1', session);
    await held.arrived;
    held.release(Response.json(body));
    await expect(result).resolves.toMatchObject({ kind });
    expect(f.transportCalls).toEqual([{
      url: `${dataUrl}/rest/v1/rpc/${rpc}`,
      init: expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    }]);
  }));

test('T19 ownership loss: a send held before dispatch makes zero transport calls', () =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    const send = f.store.sendPendingAttempt('ride-1', session);
    expect(fixture.host.beginSignOut(signOut)).not.toBeNull();
    const result = await send;
    expect(f.transportCalls).toEqual([]);
    expect(result).toEqual({ kind: 'discarded' });
  }));

test.each(['sign-out acceptance', 'endSession', 'persist failure', 'disposal'] as const)(
  'T19 abort: %s aborts a held send at the transition', loss =>
    withSeatHost(async f => {
      const fixture = f.build();
      const session = await fixture.signedIn();
      f.store.savePendingAttempt(attemptInput, session);
      const held = f.holdTransport();
      const result = f.store.sendPendingAttempt('ride-1', session);
      await held.arrived;
      const signal = f.transportCalls[0]?.init?.signal;
      let abortedAtLoss: boolean | undefined;
      fixture.host.onOwnershipLost(() => { abortedAtLoss = signal?.aborted; });
      try {
        if (loss === 'sign-out acceptance') {
          expect(fixture.host.beginSignOut(signOut)).not.toBeNull();
          expect(signal?.aborted).toBe(true);
        } else if (loss === 'endSession') {
          await fixture.raw.removeItem(fixture.storageKey);
          await expect(fixture.host.endSession(session.owner)).resolves.toBe('ended');
          expect(abortedAtLoss).toBe(true);
        } else if (loss === 'persist failure') {
          await fixture.persist();
          expect(fixture.host.isOwner(session.owner)).toBe(true);
          expect(fixture.host.sessionStatus(session.owner)).toBe('unpersisted');
          expect(signal?.aborted).toBe(true);
        } else {
          fixture.host.dispose();
          expect(signal?.aborted).toBe(true);
        }
      } finally {
        held.reject(new DOMException('Aborted', 'AbortError'));
        await result;
      }
      await expect(result).resolves.toEqual({ kind: 'discarded' });
    }),
);

test('T19 late body: a successful body after disposal is discarded', () =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    const bodyStarted = Promise.withResolvers<void>();
    const body = Promise.withResolvers<string>();
    const response = Response.json(created);
    jest.spyOn(response, 'text').mockImplementation(() => {
      bodyStarted.resolve();
      return body.promise;
    });
    f.respondWith(() => response);
    const send = f.store.sendPendingAttempt('ride-1', session);
    await bodyStarted.promise;
    // Disposal leaves the map intact, so the post-body owner check must reject the result.
    fixture.host.dispose();
    body.resolve(JSON.stringify(created));
    await expect(send).resolves.toEqual({ kind: 'discarded' });
  }));

test.each(['fulfilment', 'rejection'] as const)('T19 control: sessionOf %s observes a persist failure', outcome =>
  withSeatHost(async f => {
    const arrived = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const fixture = f.build(host => ({
      async sessionOf(owner) {
        const session = await host.sessionOf(owner);
        arrived.resolve();
        await resume.promise;
        if (outcome === 'rejection') throw Error('Held session read rejected');
        return session;
      },
    }));
    const session = await fixture.signedIn();
    const lookup = f.getAttemptSession(session.owner);
    await arrived.promise;
    await fixture.persist();
    expect(fixture.host.sessionStatus(session.owner)).toBe('unpersisted');
    resume.resolve();
    await expect(lookup).resolves.toBeNull();
    expect(f.endResults).toHaveLength(1);
    await expect(f.endResults[0]).resolves.toBe('ended');
    expect(fixture.host.isOwner(session.owner)).toBe(false);
  }));

test.each([
  ['sendPendingAttempt', 'fulfilment', created],
  ['sendPendingAttempt', 'rejection', null],
  ['reconcilePendingAttempt', 'fulfilment', { request: riderView }],
  ['reconcilePendingAttempt', 'rejection', null],
] as const)('T19 status first: %s %s discards and ends the unpersisted owner', (action, outcome, body) =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    const held = f.holdTransport();
    const result = f.store[action]('ride-1', session);
    await held.arrived;
    await fixture.persist();
    expect(fixture.host.sessionStatus(session.owner)).toBe('unpersisted');
    if (outcome === 'rejection') held.reject(new DOMException('Aborted', 'AbortError'));
    else held.release(Response.json(body));
    await expect(result).resolves.toEqual({ kind: 'discarded' });
    expect(f.endResults).toHaveLength(1);
    await expect(f.endResults[0]).resolves.toBe('ended');
    expect(fixture.host.isOwner(session.owner)).toBe(false);
    expect(f.store.getPendingAttempt(session, 'ride-1')).toBeNull();
  }));

test('T19 control: an uncommitted provisioning owner gets no seat session', () =>
  withSeatHost(async f => {
    const fixture = f.build();
    fixture.host.start();
    await fixture.subs.next(snapshot => snapshot.state === 'signedOut');
    const admitted = fixture.host.beginAttempt({ token: 'fixture-token', nonce: 'fixture-nonce' });
    if (!admitted) throw Error('Expected the fixture to enter provisioning');
    const result = await admitted.result;
    if (result.kind !== 'provisioning') throw Error('Expected a provisioning handle');
    expect(fixture.host.isOwner(result.handle)).toBe(true);
    await expect(f.getAttemptSession(result.handle)).resolves.toBeNull();
  }));

test('T19 resend: a manual resend with the old owner is discarded', () =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    f.respondWith(() => Response.json({ message: 'try_again' }, { status: 400 }));
    await expect(f.store.sendPendingAttempt('ride-1', session)).resolves.toEqual({ kind: 'saved' });
    expect(fixture.host.beginSignOut(signOut)).not.toBeNull();
    await expect(f.store.sendPendingAttempt('ride-1', session)).resolves.toEqual({ kind: 'discarded' });
    expect(f.transportCalls).toHaveLength(1);
  }));

test('T7: a session lookup for an old owner cannot adopt the replacement owner', () =>
  withSeatHost(async f => {
    const old = await f.build().signedIn();
    const replacement = await f.build().signedIn();
    await expect(f.getAttemptSession(old.owner)).resolves.toBeNull();
    await expect(f.getAttemptSession()).resolves.toEqual(replacement);
  }));

test('T7: stale reads are empty even when the user ID matches the replacement', () =>
  withSeatHost(async f => {
    const old = await f.build().signedIn();
    const replacement = await f.build().signedIn();
    f.store.savePendingAttempt(attemptInput, replacement);
    expect({
      entry: f.store.getPendingAttempt(old, 'ride-1'),
      entries: f.store.listPendingAttempts(old),
    }).toEqual({ entry: null, entries: [] });
  }));

test('T7: even current reads match the stored owner as well as the user ID', () =>
  withSeatHost(async f => {
    const old = await f.build().signedIn();
    f.store.savePendingAttempt(attemptInput, old);
    const current = await f.build().signedIn();
    expect({
      entry: f.store.getPendingAttempt(current, 'ride-1'),
      entries: f.store.listPendingAttempts(current),
    }).toEqual({ entry: null, entries: [] });
  }));

test('T7: a stale save cannot overwrite the replacement entry', () =>
  withSeatHost(async f => {
    const old = await f.build().signedIn();
    const replacement = await f.build().signedIn();
    f.store.savePendingAttempt(attemptInput, replacement);
    f.store.savePendingAttempt({ ...attemptInput, clientRequestId: 'stale' }, old);
    expect(f.store.getPendingAttempt(replacement, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
  }));

test.each(['sendPendingAttempt', 'reconcilePendingAttempt'] as const)(
  'T7 F45: stale foreign caller of %s cannot clear the replacement entry', action =>
    withSeatHost(async f => {
      const old = await f.build().signedIn();
      const replacement = await f.build().signedIn();
      f.store.savePendingAttempt(attemptInput, replacement);
      await expect(f.store[action]('ride-1', { ...old, userId: 'foreign-user' })).resolves.toEqual({ kind: 'discarded' });
      expect(f.store.getPendingAttempt(replacement, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
      expect(f.transportCalls).toEqual([]);
    }),
);

test('T7 F45: a stale save cannot erase the replacement owner’s discard record', () =>
  withSeatHost(async f => {
    const old = await f.build().signedIn();
    const current = await f.build().signedIn();
    f.store.savePendingAttempt(attemptInput, { ...current, userId: 'foreign-user' });
    await expect(f.store.sendPendingAttempt('ride-1', current)).resolves.toEqual({ kind: 'discarded' });
    f.store.savePendingAttempt({ ...attemptInput, rideId: 'other-ride' }, old);
    await expect(f.store.reconcilePendingAttempt('ride-1', current)).resolves.toEqual({ kind: 'discarded' });
    expect(f.transportCalls).toEqual([]);
  }));

test('T7 F45: a discard record is scoped to the owner that observed the mismatch', () =>
  withSeatHost(async f => {
    const old = await f.build().signedIn();
    f.store.savePendingAttempt(attemptInput, { ...old, userId: 'foreign-user' });
    await expect(f.store.sendPendingAttempt('ride-1', old)).resolves.toEqual({ kind: 'discarded' });
    const current = await f.build().signedIn();
    await expect(f.store.reconcilePendingAttempt('ride-1', current)).resolves.toEqual({ kind: 'none' });
    expect(f.transportCalls).toEqual([]);
  }));

test('T21(b) before a seat action: an unpersisted owner ends without dispatch', () =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    await fixture.persist();
    expect(fixture.host.isOwner(session.owner)).toBe(true);
    expect(fixture.host.sessionStatus(session.owner)).toBe('unpersisted');
    const result = await f.store.sendPendingAttempt('ride-1', session);
    expect(f.transportCalls).toEqual([]);
    expect(result).toEqual({ kind: 'discarded' });
    expect(f.endResults).toHaveLength(1);
    await expect(f.endResults[0]).resolves.toBe('ended');
    expect(fixture.host.isOwner(session.owner)).toBe(false);
  }));

const seatReads = [
  ['canRequest', 'can_request', 'ok'],
  ['getMyRideStatus', 'get_my_ride_status', rideStatus],
] as const;

test.each(seatReads)('T19 transport control: the %s reader receives the host redirect and signal', (read, rpc, body) =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    const held = f.holdTransport();
    const api = f.api.createRequestsApi(f.api.adaptRequestsClient(fixture.host.dataClient(session.owner)));
    const result = api[read]('ride-1');
    await held.arrived;
    held.release(Response.json(body));
    await expect(result).resolves.toEqual(body);
    expect(f.transportCalls).toEqual([{
      url: `${dataUrl}/rest/v1/rpc/${rpc}`,
      init: expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    }]);
  }));

test.each(seatReads.flatMap(([read, , body]) => (['fulfilment', 'rejection'] as const).map(
  outcome => [read, outcome, body] as const,
)))('T19 status first: %s %s discards and ends the unpersisted owner', (read, outcome, body) =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    const held = f.holdTransport();
    const api = f.api.createRequestsApi(f.api.adaptRequestsClient(fixture.host.dataClient(session.owner)));
    // Task 3 exercises the mounted readers. Here each exit probes the public
    // owner check with the same captured handle as the real PostgREST read.
    const result = api[read]('ride-1').then(
      value => f.checkSeatOwner(session.owner) === 'ok' ? { kind: 'read', value } : { kind: 'discarded' },
      () => f.checkSeatOwner(session.owner) === 'ok' ? { kind: 'error' } : { kind: 'discarded' },
    );
    await held.arrived;
    await fixture.persist();
    expect(fixture.host.sessionStatus(session.owner)).toBe('unpersisted');
    if (outcome === 'rejection') held.reject(new DOMException('Aborted', 'AbortError'));
    else held.release(Response.json(body));
    await expect(result).resolves.toEqual({ kind: 'discarded' });
    expect(f.endResults).toHaveLength(1);
    await expect(f.endResults[0]).resolves.toBe('ended');
    expect(fixture.host.isOwner(session.owner)).toBe(false);
  }));

test('7: retry and lookup use the current host token while keeping the same attempt and owner', () =>
  withSeatHost(async f => {
    const fixture = f.build();
    const session = await fixture.signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    f.respondWith(() => Response.json({ message: 'try_again' }, { status: 400 }));
    await expect(f.store.sendPendingAttempt('ride-1', session)).resolves.toEqual({ kind: 'saved' });
    await fixture.persist('at-2');

    await expect(f.getAttemptSession(session.owner)).resolves.toEqual(session);
    const entry = f.store.getPendingAttempt(session, 'ride-1');
    expect(entry).toEqual({ ...attemptInput, ...session });
    expect(entry?.owner).toBe(session.owner);
    await expect(f.store.sendPendingAttempt('ride-1', session)).resolves.toEqual({ kind: 'saved' });
    f.respondWith(() => Response.json({ request: null }));
    await expect(f.store.reconcilePendingAttempt('ride-1', session)).resolves.toEqual({ kind: 'not_found' });
    expect(f.transportCalls.map(call => new Headers(call.init?.headers).get('Authorization')))
      .toEqual(['Bearer at-1', 'Bearer at-2', 'Bearer at-2']);
  }));

test.each([
  ['sendPendingAttempt', created],
  ['reconcilePendingAttempt', { request: riderView }],
] as const)('7: %s cannot settle a replacement saved under the same owner', (action, body) =>
  withSeatHost(async f => {
    const session = await f.build().signedIn();
    f.store.savePendingAttempt(attemptInput, session);
    const held = f.holdTransport();
    const result = f.store[action]('ride-1', session);
    await held.arrived;
    f.store.savePendingAttempt({ ...attemptInput, clientRequestId: 'replacement-key' }, session);
    held.release(Response.json(body));
    await expect(result).resolves.toEqual({ kind: 'discarded' });
    expect(f.store.getPendingAttempt(session, 'ride-1')).toMatchObject({ clientRequestId: 'replacement-key' });
  }));
