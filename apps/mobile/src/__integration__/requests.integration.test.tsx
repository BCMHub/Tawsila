import { beforeAll, expect, it, jest } from '@jest/globals';
import { createClient } from '@supabase/supabase-js';
import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createSecureStorage } from '../features/auth/secureStorage';
import { adaptOnboardingClient, createOnboardingApi } from '../features/onboarding/api';
// T5 red phase: T6 supplies this module.
import { adaptRequestsClient, createRequestsApi, type RequestSeatInput } from '../features/requests/api';
import { adaptRidesClient, createRidesApi } from '../features/rides/api';
import { anonKey, serviceKey, url } from './environment';
import {
  cleanupRequestFixtures,
  readFixtureHolds,
  readRequestEvents,
  readRequestFixtureState,
  verifyFixturePhone,
} from './ownerSql';

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
// Fixture administration keeps the transport captured at module load. Loading Expo in a
// runtime installs its own global fetch, which must not carry fixture requests.
const adminNetwork = globalThis.fetch;
const admin = createClient(url, serviceKey, { ...options, global: { fetch: adminNetwork } });
type Role = 'car_owner' | 'rider';
type Fixtures = {
  owners: string[];
  riders: string[];
  clients: (typeof admin)[];
};

function check(error: { code?: string; status?: number } | null): void {
  if (error) throw Error(`Local requests fixture failed: status ${error.status}, code ${error.code} (response omitted)`);
}

let prerequisites: {
  communityId: string;
  termsVersion: string;
  privacyVersion: string;
  routeId: string;
  brandId: string;
  modelId: string;
  typeId: string;
};

beforeAll(async () => {
  const [community, legal, route, brand, carType] = await Promise.all([
    admin.from('communities').select('id').eq('active', true).limit(1).single(),
    admin.from('legal_documents').select('kind,version').eq('is_current', true),
    admin.from('routes').select('id').eq('active', true).limit(1).single(),
    admin.from('car_brands').select('id').eq('active', true).limit(1).single(),
    admin.from('car_types').select('id').eq('active', true).gte('passenger_seats', 3).limit(1).single(),
  ]);
  for (const result of [community, legal, route, brand, carType]) check(result.error);
  const model = await admin.from('car_models').select('id').eq('active', true)
    .eq('brand_id', brand.data!.id).limit(1).single();
  check(model.error);
  const terms = legal.data!.find(row => row.kind === 'terms');
  const privacy = legal.data!.find(row => row.kind === 'privacy');
  if (!terms || !privacy) throw Error('Local fixture is missing current legal documents');
  prerequisites = {
    communityId: community.data!.id,
    termsVersion: terms.version,
    privacyVersion: privacy.version,
    routeId: route.data!.id,
    brandId: brand.data!.id,
    modelId: model.data!.id,
    typeId: carType.data!.id,
  };
});

async function createUser(fixtures: Fixtures, role: Role) {
  const suffix = randomUUID();
  const email = `requests-${suffix}@example.invalid`;
  const password = `Synthetic-${suffix}-Aa9!`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  check(created.error);
  if (!created.data.user) throw Error('Local user creation failed');
  const id = created.data.user.id;
  (role === 'car_owner' ? fixtures.owners : fixtures.riders).push(id);

  const values = new Map<string, string>();
  const storage = createSecureStorage({
    getItemAsync: async key => values.get(key) ?? null,
    setItemAsync: async (key, value) => { values.set(key, value); },
    deleteItemAsync: async key => { values.delete(key); },
  });
  const storageKey = `requests-${suffix}`;
  const client = Object.assign(createClient(url, anonKey, {
    auth: { ...options.auth, storage, storageKey },
  }), { sessionStorage: storage, sessionStorageKey: storageKey });
  fixtures.clients.push(client);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  let session = signedIn.data.session;
  if (signedIn.error || !session) {
    const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    check(link.error);
    const verified = await client.auth.verifyOtp({ type: 'magiclink', token_hash: link.data.properties!.hashed_token });
    check(verified.error);
    session = verified.data.session;
  }
  if (!session) throw Error('Local fixture did not establish a session');

  const onboarding = createOnboardingApi(adaptOnboardingClient(client));
  const { communityId, termsVersion, privacyVersion } = prerequisites;
  await onboarding.completeProfile({
    firstName: 'Synthetic', lastName: 'Tester', communityId, role,
    ageConfirmed: true, termsVersion, privacyVersion,
  });
  return {
    id, client, onboarding, accessToken: session.access_token,
    requests: createRequestsApi(adaptRequestsClient(client)),
    rides: createRidesApi(adaptRidesClient(client)),
  };
}

type User = Awaited<ReturnType<typeof createUser>>;

function firstWeekday(): string {
  // Start far enough ahead that the day is future even across Cairo midnight.
  const day = new Date(Date.now() + 2 * 86_400_000);
  while (day.getUTCDay() > 4) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

type RideFixture = {
  owner: User;
  rider: () => Promise<User>;
  seriesId: string;
  rideId: string;
};

async function withWeekdayRide(run: (fixture: RideFixture) => Promise<void>): Promise<void> {
  const fixtures: Fixtures = { owners: [], riders: [], clients: [] };
  try {
    const owner = await createUser(fixtures, 'car_owner');
    verifyFixturePhone(owner.id);
    const { brandId, modelId, typeId, routeId } = prerequisites;
    await owner.onboarding.submitCar({
      submissionKey: randomUUID(), brandId, brandOther: null, modelId, modelOther: null,
      typeId, year: 2024, plate: 'ا-١',
    });
    check((await admin.rpc('review_item', {
      p_user_id: owner.id, p_kind: 'car_owner', p_revision: 1, p_status: 'approved', p_note: null,
    })).error);
    const { rideId, seriesId } = await owner.rides.publishRide({
      requestId: randomUUID(), routeId, direction: 'a_to_b', date: firstWeekday(), time: '12:00',
      flexMinutes: 10, seats: 3, pickupNote: null, notes: null, repeat: 'weekdays',
    });
    await run({ owner, rideId, seriesId, rider: () => createUser(fixtures, 'rider') });
  } finally {
    for (const client of fixtures.clients) client.auth.stopAutoRefresh();
    cleanupRequestFixtures(fixtures.owners, fixtures.riders);
  }
}

function seatInput(rideId: string): RequestSeatInput {
  return { clientRequestId: randomUUID(), rideId, seats: 2, pickupText: null, message: null };
}

async function sendRawRequest(token: string, input: RequestSeatInput, extraArgs = {}) {
  const response = await fetch(new URL('/rest/v1/rpc/request_seat', url).toString(), {
    method: 'POST',
    headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_client_request_id: input.clientRequestId,
      p_ride_id: input.rideId,
      p_seats: input.seats,
      p_pickup_text: input.pickupText,
      p_message: input.message,
      ...extraArgs,
    }),
  });
  const body = await response.json().catch(() => null) as { code?: string } | null;
  return { status: response.status, code: body?.code };
}

function encodeClaims(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

it('rejects invalid JWTs, unverified requests, direct verification and an extra rider argument before owner verification', () =>
  withWeekdayRide(async ({ rider, rideId, seriesId }) => {
    const a = await rider();
    const other = await rider();
    const input = seatInput(rideId);
    const fixtureState = () => readRequestFixtureState(seriesId, rideId, [a.id, other.id]);
    const before = fixtureState();
    expect(before).toEqual({ request_count: 0, event_count: 1 }); // The publish event is already present.

    // Use an unrelated throwaway key whose value never leaves this test.
    const [header, payload, signature] = a.accessToken.split('.');
    const wrongKeyBody = `${encodeClaims({ alg: 'HS256', typ: 'JWT' })}.${payload}`;
    const wrongSignature = createHmac('sha256', randomBytes(32)).update(wrongKeyBody).digest('base64url');
    expect((await sendRawRequest(`${wrongKeyBody}.${wrongSignature}`, input)).status).toBe(401);

    await expect(a.requests.requestSeat(input)).rejects.toMatchObject({ code: 'phone_unverified' });
    const write = await a.client.from('accounts').update({ phone_verified: true }).eq('user_id', a.id);
    expect({ status: write.status, code: write.error?.code }).toEqual({ status: 403, code: '42501' });
    expect(await a.requests.canRequest()).toBe('phone_unverified');

    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    for (const change of [{ role: 'anon' }, { sub: other.id }]) {
      const altered = `${header}.${encodeClaims({ ...claims, ...change })}.${signature}`;
      const response = await sendRawRequest(altered, input);
      expect(response.status).toBe(401);
      expect(response.code).not.toBe('42501');
    }

    await expect(sendRawRequest(a.accessToken, input, { p_rider_id: other.id }))
      .resolves.toEqual({ status: 404, code: 'PGRST202' });
    expect(fixtureState()).toEqual(before);

    verifyFixturePhone(a.id);
    expect(await a.requests.canRequest()).toBe('ok');
    expect(await a.requests.requestSeat(input)).toMatchObject({ state: 'pending', replayed: false });
  }));

it('allocates a three-seat weekday ride, protects the last seat and records the complete flow before cleanup', () =>
  withWeekdayRide(async ({ owner, rider, rideId, seriesId }) => {
    const a = await rider();
    const b = await rider();
    for (const user of [a, b]) {
      expect(await user.requests.canRequest()).toBe('phone_unverified');
      verifyFixturePhone(user.id);
      expect(await user.requests.canRequest()).toBe('ok');
    }

    const first = await a.requests.requestSeat(seatInput(rideId));
    const competing = await b.requests.requestSeat(seatInput(rideId));
    expect(first).toMatchObject({ state: 'pending', replayed: false });
    expect(competing).toMatchObject({ state: 'pending', replayed: false });
    const pending = await owner.requests.listRideRequests(rideId);
    expect(pending.ride).toMatchObject({ seats_offered: 3, seats_left: 3 });
    expect(pending.pending).toEqual(expect.arrayContaining([
      expect.objectContaining({ request_id: first.requestId, state: 'pending', seats: 2 }),
      expect.objectContaining({ request_id: competing.requestId, state: 'pending', seats: 2 }),
    ]));
    expect(pending.pending).toHaveLength(2);

    expect(await owner.requests.decideRequest(first.requestId, 'accept'))
      .toMatchObject({ result: 'accepted', request: { request_id: first.requestId, state: 'accepted' } });
    expect((await owner.requests.getMyRideStatus(rideId)).seats_left).toBe(1);
    expect(await owner.requests.decideRequest(competing.requestId, 'accept')).toMatchObject({
      result: 'seats_unavailable', seatsLeft: 1, request: { request_id: competing.requestId, state: 'pending' },
    });
    expect(await b.requests.getSeatRequest(competing.requestId)).toMatchObject({ state: 'pending', hold: null });
    expect(await b.requests.withdrawRequest(competing.requestId)).toMatchObject({ state: 'withdrawn' });

    expect(pending.cancellable_days.length).toBeGreaterThanOrEqual(2);
    const secondDay = pending.cancellable_days[1];
    expect(secondDay.ride_id).not.toBe(rideId);
    const second = await a.requests.requestSeat(seatInput(secondDay.ride_id));
    expect(second).toMatchObject({ state: 'pending', replayed: false });
    expect(await a.requests.getSeatRequest(second.requestId))
      .toMatchObject({ series_id: seriesId, ride_id: secondDay.ride_id, state: 'pending' });
    expect(await a.requests.getSeatRequest(first.requestId)).toMatchObject({ state: 'accepted' });

    expect(await a.requests.cancelMySeat(first.requestId, 'change_of_plans')).toMatchObject({
      state: 'cancelled', closed_by_side: 'rider', hold: { state: 'cancelled', by: 'rider' },
    });
    expect((await owner.requests.getMyRideStatus(rideId)).seats_left).toBe(3);
    const cancelled = await owner.requests.cancelMyRide({
      seriesId, scope: 'all', rideIds: null, reason: 'car_not_available',
    });
    expect(cancelled).toMatchObject({ seriesId, seriesStatus: 'cancelled' });
    expect(cancelled.cancelledRideIds).toEqual(expect.arrayContaining([rideId, secondDay.ride_id]));
    expect(await a.requests.getSeatRequest(second.requestId))
      .toMatchObject({ state: 'expired', expired_cause: 'ride_cancelled', closed_by_side: 'owner' });

    const event = {
      series_id: seriesId, ride_id: rideId, request_id: null, seats: null,
      scope: null, reason: null, day_count: null, cause: null, cairo_event_day: true,
    };
    expect(readRequestEvents(seriesId)).toEqual([
      { ...event, event_type: 'ride_posted', user_id: owner.id },
      { ...event, event_type: 'request_created', user_id: a.id, request_id: first.requestId, seats: 2 },
      { ...event, event_type: 'request_created', user_id: b.id, request_id: competing.requestId, seats: 2 },
      { ...event, event_type: 'request_accepted', user_id: owner.id, request_id: first.requestId, seats: 2 },
      { ...event, event_type: 'request_withdrawn', user_id: b.id, request_id: competing.requestId },
      { ...event, event_type: 'request_created', user_id: a.id, ride_id: secondDay.ride_id, request_id: second.requestId, seats: 2 },
      { ...event, event_type: 'seat_cancelled', user_id: a.id, request_id: first.requestId, reason: 'change_of_plans' },
      { ...event, event_type: 'request_expired', user_id: null, ride_id: secondDay.ride_id, request_id: second.requestId, cause: 'ride_cancelled' },
      {
        ...event, event_type: 'ride_cancelled', user_id: owner.id, scope: 'all',
        reason: 'car_not_available', day_count: cancelled.cancelledRideIds.length,
      },
    ]);
  }));

it('cleans up a fixture with a held seat and a cancelled hold linked to its cancellation', () =>
  withWeekdayRide(async ({ owner, rider, rideId, seriesId }) => {
    const a = await rider();
    verifyFixturePhone(a.id);
    const { cancellable_days: days } = await owner.requests.listRideRequests(rideId);
    expect(days.length).toBeGreaterThanOrEqual(2);
    const secondDay = days[1];
    const first = await a.requests.requestSeat(seatInput(rideId));
    const second = await a.requests.requestSeat(seatInput(secondDay.ride_id));
    expect((await owner.requests.decideRequest(first.requestId, 'accept')).result).toBe('accepted');
    expect((await owner.requests.decideRequest(second.requestId, 'accept')).result).toBe('accepted');
    await a.requests.cancelMySeat(first.requestId, 'change_of_plans');
    const holds = readFixtureHolds(seriesId);
    expect(holds).toHaveLength(2);
    expect(holds).toEqual(expect.arrayContaining([
      { request_id: first.requestId, status: 'cancelled', has_cancellation: true },
      { request_id: second.requestId, status: 'held', has_cancellation: false },
    ]));
  }));

it('cleans up after an injected failure immediately after acceptance', async () => {
  const injectedFailure = Error('Injected test failure after acceptance');
  await expect(withWeekdayRide(async ({ owner, rider, rideId }) => {
    const a = await rider();
    verifyFixturePhone(a.id);
    const { requestId } = await a.requests.requestSeat(seatInput(rideId));
    expect((await owner.requests.decideRequest(requestId, 'accept')).result).toBe('accepted');
    throw injectedFailure;
  })).rejects.toBe(injectedFailure);
});

it('IT-5 refuses a held dispatch after sign-out and recovers the dispatched request in Trips', () =>
  withWeekdayRide(async ({ owner: driver, rider, rideId }) => {
    const account = await rider();
    verifyFixturePhone(account.id);
    // completeProfile in createUser sets profile_completed_at and creates the profile.
    const { cancellable_days: days } = await driver.requests.listRideRequests(rideId);
    const otherDay = days.find(day => day.ride_id !== rideId);
    if (!otherDay) throw Error('IT-5 requires a second open ride day');
    const dispatched = seatInput(rideId);
    const waiting = seatInput(otherDay.ride_id);
    const network = globalThis.fetch;
    const rawStore = new Map<string, string>();
    let markerValue = 'verified-v1';
    let reloads = 0;
    let redirects = 0;
    let markerAtHandoff: string | undefined;

    const withRuntime = (
      run: (runtime: {
        host: ReturnType<typeof import('../lib/supabase').getHost>;
        store: typeof import('../features/requests/pendingAttempt');
        getAttemptSession: typeof import('../features/requests/attemptSession').getAttemptSession;
        requests: typeof import('../features/requests/api');
        auth: ReturnType<typeof import('../features/auth/AuthProvider').useAuth>;
        ui: Pick<typeof import('@testing-library/react-native/pure'), 'act' | 'waitFor'>;
      }) => Promise<void>,
      { transport = network, fresh = false }: { transport?: typeof fetch; fresh?: boolean } = {},
    ) => jest.isolateModulesAsync(async () => {
      /* eslint-disable @typescript-eslint/no-require-imports -- Modules must be loaded in this runtime. */
      const React = require('react') as typeof import('react');
      const ui = require('@testing-library/react-native/pure') as typeof import('@testing-library/react-native/pure');
      const { createAppStateSource } = require('../__tests__/auth/host/host2Harness') as typeof import('../__tests__/auth/host/host2Harness');
      const { createClient: createRuntimeClient } = require('@supabase/supabase-js') as typeof import('@supabase/supabase-js');
      const oldUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
      const oldKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      const appState = createAppStateSource('background');
      // Expo's runtime replaces globalThis.fetch when it loads; spy after it and restore the original afterwards.
      const savedFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
      let fetchSpy: jest.SpiedFunction<typeof fetch> | undefined;
      process.env.EXPO_PUBLIC_SUPABASE_URL = url;
      process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = anonKey;
      jest.doMock('expo-secure-store', () => ({
        getItemAsync: async (key: string) => rawStore.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { rawStore.set(key, value); },
        deleteItemAsync: async (key: string) => { rawStore.delete(key); },
      }));
      jest.doMock('expo-file-system', () => ({
        Paths: { document: 'integration-document' },
        File: class {
          get exists() { return true; }
          async text() { return markerValue; }
          write(value: string) { markerValue = value; }
        },
      }));
      jest.doMock('react-native', () => Object.defineProperties({}, {
        ...Object.getOwnPropertyDescriptors(jest.requireActual('react-native')),
        AppState: { enumerable: true, value: appState },
      }));
      jest.doMock('expo', () => ({
        ...jest.requireActual<typeof import('expo')>('expo'),
        reloadAppAsync: async () => { reloads += 1; markerAtHandoff ??= markerValue; },
      }));
      let host: ReturnType<typeof import('../lib/supabase').getHost> | undefined;
      let disposeRun: (() => void) | undefined;
      let restoreLinking: (() => void) | undefined;
      const login = fresh ? undefined : createRuntimeClient(url, anonKey, { ...options, global: { fetch: network } });
      try {
        require('expo'); // Installs the native-module registry before setting the iOS linking double.
        fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(transport);
        const native = (globalThis as unknown as { expo: { modules: Record<string, unknown> } }).expo.modules;
        const expoLinking = native.ExpoLinking;
        native.ExpoLinking = { clearInitialURL() {} };
        restoreLinking = () => {
          if (expoLinking === undefined) delete native.ExpoLinking;
          else native.ExpoLinking = expoLinking;
        };
        const { secureStorage } = require('../features/auth/secureStorage') as typeof import('../features/auth/secureStorage');
        const { getHost } = require('../lib/supabase') as typeof import('../lib/supabase');
        const { AuthProvider, useAuth } = require('../features/auth/AuthProvider') as typeof import('../features/auth/AuthProvider');
        ({ disposeRun } = require('../features/auth/signOutRun') as typeof import('../features/auth/signOutRun'));
        const store = require('../features/requests/pendingAttempt') as typeof import('../features/requests/pendingAttempt');
        const { getAttemptSession } = require('../features/requests/attemptSession') as typeof import('../features/requests/attemptSession');
        const requests = require('../features/requests/api') as typeof import('../features/requests/api');
        /* eslint-enable @typescript-eslint/no-require-imports */
        const { data: { user }, error: userError } = await admin.auth.admin.getUserById(account.id);
        check(userError);
        if (!user?.email) throw Error('IT-5 rider fixture has no email');
        const link = await admin.auth.admin.generateLink({ type: 'magiclink', email: user.email });
        check(link.error);
        const tokenHash = link.data.properties!.hashed_token;
        if (login) {
          const signedIn = await login.auth.verifyOtp({ type: 'magiclink', token_hash: tokenHash });
          check(signedIn.error);
          if (!signedIn.data.session) throw Error('IT-5 rider fixture did not establish a session in A');
          const storageKey = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
          await secureStorage.setItem(storageKey, JSON.stringify(signedIn.data.session));
        } else {
          fetchSpy.mockImplementation((input, init) => {
            const address = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input));
            if (address.pathname !== '/auth/v1/token' || address.searchParams.get('grant_type') !== 'id_token') {
              return transport(input, init);
            }
            redirects += 1;
            return network(`${url}/auth/v1/verify`, {
              ...init, body: JSON.stringify({ type: 'magiclink', token_hash: tokenHash }),
            });
          });
        }

        const currentHost = getHost();
        host = currentHost;
        let exposed!: ReturnType<typeof useAuth>;
        function Probe() {
          const value = useAuth();
          React.useEffect(() => { exposed = value; }, [value]);
          return null;
        }
        const google = async () => {
          if (!fresh) throw Error('Unexpected interactive provider login in A');
          return { idToken: 'local-exchange-fixture' };
        };
        await ui.render(React.createElement(
          AuthProvider, { providers: { google } }, React.createElement(Probe),
        ));
        if (fresh) {
          // Consume the logout marker before establishing the new session.
          await ui.waitFor(() => expect(exposed.state).toBe('signed_out'), { timeout: 6_000 });
          // B starts from the marker A's production sign-out wrote at handoff.
          expect(markerAtHandoff).toMatch(/^signed-out/);
          expect(currentHost.snapshot().startupMarker).toBe(markerAtHandoff);
          await ui.act(async () => { await exposed.signIn('google'); });
        }
        await ui.waitFor(() => expect(exposed.state).toBe('ready_to_browse'), { timeout: 6_000 });
        if (fresh) expect(redirects).toBe(1);
        await run({ host: currentHost, store, getAttemptSession, requests, auth: exposed, ui });
      } finally {
        disposeRun?.();
        try {
          await ui.cleanup();
        } finally {
          host?.dispose();
          login?.auth.stopAutoRefresh();
          fetchSpy?.mockRestore();
          if (savedFetch) Object.defineProperty(globalThis, 'fetch', savedFetch);
          restoreLinking?.();
          jest.dontMock('expo-secure-store');
          jest.dontMock('expo-file-system');
          jest.dontMock('react-native');
          jest.dontMock('expo');
          if (oldUrl === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
          else process.env.EXPO_PUBLIC_SUPABASE_URL = oldUrl;
          if (oldKey === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
          else process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = oldKey;
        }
      }
    });

    const committed = Promise.withResolvers<void>();
    const releaseResponse = Promise.withResolvers<void>();
    const waitingTransportCalls: string[] = [];
    const transport: typeof fetch = async (input, init) => {
      const address = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input));
      if (address.pathname !== '/rest/v1/rpc/request_seat') return network(input, init);
      const payload = JSON.parse(String(init?.body)) as { p_client_request_id?: string };
      if (payload.p_client_request_id === waiting.clientRequestId) {
        waitingTransportCalls.push('request_seat');
        return network(input, init);
      }
      const response = await network(input, init);
      committed.resolve();
      await releaseResponse.promise;
      return response;
    };

    await withRuntime(async ({ host, store, getAttemptSession, auth, ui }) => {
      const owner = host.ownerHandle();
      const session = await getAttemptSession(owner);
      if (!owner || !session) throw Error('IT-5 expected a committed seat owner in A');
      store.savePendingAttempt(dispatched, session);
      const first = store.sendPendingAttempt(rideId, session);
      let second: ReturnType<typeof store.sendPendingAttempt> | undefined;
      try {
        const beforeTap = await Promise.race([committed.promise.then(() => 'committed'), first.then(() => 'settled')]);
        expect(beforeTap).toBe('committed');
        store.savePendingAttempt(waiting, session);
        // The SDK dispatch continues on a later turn. Accept sign-out before yielding.
        let admitted: ReturnType<typeof auth.signOut> | undefined;
        await ui.act(async () => {
          second = store.sendPendingAttempt(waiting.rideId, session);
          admitted = auth.signOut(owner);
        });
        expect(admitted).toBe('started');
        const result = await second;
        expect(waitingTransportCalls).toEqual([]);
        expect(result).toEqual({ kind: 'discarded' });
      } finally {
        releaseResponse.resolve();
        await Promise.all([first, second]);
      }
      await ui.waitFor(() => expect(reloads).toBe(1), { timeout: 10_000 });
    }, { transport });

    await withRuntime(async ({ host, requests }) => {
      const owner = host.ownerHandle();
      if (!owner) throw Error('IT-5 expected a committed seat owner in B');
      const trips = requests.createRequestsApi(requests.adaptRequestsClient(host.dataClient(owner)));
      const { items } = await trips.listMyTrips({ tab: 'upcoming' });
      expect(items).toContainEqual(expect.objectContaining({
        type: 'trip',
        request: expect.objectContaining({ ride_id: rideId, client_request_id: dispatched.clientRequestId }),
      }));
    }, { fresh: true });
  }));
