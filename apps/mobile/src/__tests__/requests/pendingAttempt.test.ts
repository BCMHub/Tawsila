/**
 * TAW-30 T5 implementation contract (all names are exported; spec 7 lost responses and 6.2 resume, with the
 * 5.2 request_seat and 5.7 get_request_by_client_id signatures).
 * features/requests/pendingAttempt.ts: AttemptSession { userId, accessToken };
 * PendingAttemptInput { rideId, clientRequestId, seats, pickupText, message };
 * PendingAttempt = PendingAttemptInput & { userId, accessToken } (7: the session’s user id and access token
 * are recorded when the attempt is created); AttemptRpcResponse { data, error, status? };
 * AttemptRpcClient { rpc(name, args?) }; AttemptClientMaker = (token: string) => AttemptRpcClient;
 * savePendingAttempt(input, session); getPendingAttempt(userId, rideId); clearPendingAttempts()
 * (7: sign-out and any change of the signed-in user);
 * createAttemptClient(url, anonKey, token): AttemptRpcClient — 7: createClient(url, anonKey,
 * { global: { headers: { Authorization: 'Bearer ' + token } }, auth: { persistSession: false,
 * autoRefreshToken: false } }), a fresh client per call, never the shared client;
 * SendOutcome = { kind: 'none' } | { kind: 'created'; requestId, state, replayed } (settled: created or
 * replayed) | { kind: 'refused'; code } (settled: request_conflict or a 5.2 steps 5–9 after-lookup code)
 * | { kind: 'gate'; code: 'phone_unverified' | 'profile_incomplete' } (7: reconcile first, not settled)
 * | { kind: 'saved' } (7: uncertain, 401, transport or a before-lookup error; stays saved, the app re-sends
 * the same key and payload) | { kind: 'discarded' } (7: the signed-in user changed);
 * sendPendingAttempt(rideId, session, makeClient?) sends the saved key and payload as
 * request_seat(p_client_request_id, p_ride_id, p_seats, p_pickup_text, p_message); settling or saving applies
 * only while the store still holds that exact key (7 discard rule), and the same user’s fresh session token
 * is recorded and used; a session whose user differs from the attempt's user discards every saved attempt unsent
 * (7 F45) and returns { kind: 'discarded' }, for sends and lookups alike;
 * ReconcileOutcome = { kind: 'none' } | { kind: 'found'; request: <the rider request view of 5.7> }
 * | { kind: 'not_found' } | { kind: 'failed' } | { kind: 'discarded' };
 * reconcilePendingAttempt(rideId, session, makeClient?) calls get_request_by_client_id(p_client_request_id).
 * The default makeClient, when omitted, is createAttemptClient(EXPO_PUBLIC_SUPABASE_URL,
 * EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, <the attempt’s token>), never a shared client.
 */
import { afterEach, expect, jest, test } from '@jest/globals';
// T5 red phase: the module below is created by T6 (plan row T6); Jest must fail with
// Cannot find module until then. Remove the disable comment when T6 lands.
// eslint-disable-next-line import/no-unresolved
import { clearPendingAttempts, createAttemptClient, getPendingAttempt, reconcilePendingAttempt, savePendingAttempt, sendPendingAttempt, type AttemptClientMaker, type AttemptRpcResponse, type AttemptSession, type PendingAttemptInput } from '../../features/requests/pendingAttempt';

let mockRpcResponse: AttemptRpcResponse = { data: null, error: null, status: 200 };
const mockCreateClient = jest.fn<(url: unknown, anonKey: unknown, options: unknown) => { rpc: (name: string, args?: Record<string, unknown>) => Promise<AttemptRpcResponse> }>(() => ({ rpc: async () => mockRpcResponse }));
jest.mock('@supabase/supabase-js', () => ({ createClient: (url: unknown, anonKey: unknown, options: unknown) => mockCreateClient(url, anonKey, options) }));

const sessionA: AttemptSession = { userId: 'user-a', accessToken: 'token-a1' };
const attemptInput: PendingAttemptInput = { rideId: 'ride-1', clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null };
const seatArgs = ['request_seat', { p_client_request_id: 'key-1', p_ride_id: 'ride-1', p_seats: 2, p_pickup_text: 'Corner of 9th', p_message: null }];
const person = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const projection = { ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b', from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45, ride_date: '2026-11-26', departure_time: '07:30', departs_at: '2026-11-26T07:30:00+02:00', flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2', notes: null, created_at: '2026-11-20T09:00:00+02:00', state: 'available', is_own: false, owner_display: 'Sherif E.', owner_initials: 'SE', owner_member_since: 'Oct 2026', owner_phone_verified: true, car_label: 'Catalogue car · Sedan' };
const riderView = { request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null, created_at: '2026-11-25T18:00:00+02:00', decided_at: null, closed_at: null, ride_id: 'ride-1', ride_date: '2026-11-26', pickup_text: 'Corner of 9th', message: null, client_request_id: 'key-1', role: 'rider', driver: person, ride: projection, day_state: 'available', series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null, cancellable: false, last_cancel_reason: null };

function sendFixture() {
  let response: AttemptRpcResponse = { data: null, error: null, status: 200 };
  let thrown: unknown;
  const calls: unknown[][] = [];
  const tokens: string[] = [];
  const makeClient: AttemptClientMaker = token => { tokens.push(token); return { rpc: async (name: string, args?: Record<string, unknown>) => { calls.push([name, args]); if (thrown) throw thrown; return response; } }; };
  return { makeClient, calls, tokens, reply: (next: AttemptRpcResponse) => { response = next; }, fail: (error: unknown) => { thrown = error; } };
}

afterEach(() => { clearPendingAttempts(); mockCreateClient.mockClear(); mockRpcResponse = { data: null, error: null, status: 200 }; });

test('7: the store is keyed by the signed-in user and the ride', () => {
  savePendingAttempt(attemptInput, sessionA);
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ userId: 'user-a', accessToken: 'token-a1', rideId: 'ride-1', clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null });
  expect(getPendingAttempt('user-a', 'ride-2')).toBeNull();
  expect(getPendingAttempt('user-b', 'ride-1')).toBeNull();
  savePendingAttempt({ ...attemptInput, rideId: 'ride-2', clientRequestId: 'key-2', seats: 1, pickupText: null, message: 'Good morning' }, sessionA);
  expect(getPendingAttempt('user-a', 'ride-2')).toMatchObject({ clientRequestId: 'key-2' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7: the store is cleared on sign-out and on a change of the signed-in user', () => {
  savePendingAttempt(attemptInput, sessionA);
  savePendingAttempt({ ...attemptInput, rideId: 'ride-2' }, { userId: 'user-b', accessToken: 'token-b1' });
  clearPendingAttempts();
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
  expect(getPendingAttempt('user-b', 'ride-2')).toBeNull();
});

test('7: a send or lookup without a saved attempt does nothing', async () => {
  const f = sendFixture();
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'none' });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'none' });
  expect(f.calls).toEqual([]);
});

test('7 F45: createAttemptClient builds a per-call client bound to the token, never the shared client', async () => {
  const client = createAttemptClient('http://127.0.0.1:54321', 'publishable-key', 'attempt-token');
  expect(mockCreateClient).toHaveBeenCalledTimes(1);
  expect(mockCreateClient).toHaveBeenCalledWith('http://127.0.0.1:54321', 'publishable-key', {
    global: { headers: { Authorization: 'Bearer attempt-token' } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  mockRpcResponse = { data: { request: null }, error: null, status: 200 };
  await expect(client.rpc('get_request_by_client_id', { p_client_request_id: 'key-1' })).resolves.toEqual({ data: { request: null }, error: null, status: 200 });
  createAttemptClient('http://127.0.0.1:54321', 'publishable-key', 'attempt-token-2');
  expect(mockCreateClient).toHaveBeenCalledTimes(2);
});

test('7 settlement: a created request settles the attempt and returns the typed result', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request_id: 'req-1', state: 'pending', replayed: false }, error: null, status: 200 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'created', requestId: 'req-1', state: 'pending', replayed: false });
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
  expect(f.calls).toEqual([seatArgs]);
  expect(f.tokens).toEqual(['token-a1']);
});

test('7 settlement: a replayed request settles the attempt', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request_id: 'req-1', state: 'accepted', replayed: true }, error: null, status: 200 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'created', requestId: 'req-1', state: 'accepted', replayed: true });
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
});

test('7 settlement: request_conflict settles the attempt', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'request_conflict' }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'refused', code: 'request_conflict' });
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
});

test.each(['own_ride', 'ride_unavailable', 'invalid_seats', 'not_enough_seats', 'invalid_pickup_text', 'invalid_message', 'contact_details_not_allowed', 'rate_limited', 'too_many_pending', 'already_declined', 'already_requested'] as const)('7 settlement: the 5.2 steps 5–9 code %s is raised after the key lookup and settles', async code => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'refused', code });
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
});

test.each(['phone_unverified', 'profile_incomplete'] as const)('7 settlement: the gate error %s proves nothing about the key and does not settle', async code => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'gate', code });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test.each(['try_again', 'not_authenticated', 'missing_argument', 'ride_not_found', 'account_missing', 'unsupported_isolation'] as const)('7 settlement: the before-lookup error %s does not settle', async code => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test.each([undefined, 0, 401, 408, 429, 500, 503])('7 settlement: transport status %s does not settle', async status => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'private request payload' }, status });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7 settlement: a thrown network error does not settle', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture(); f.fail(Error('synthetic private value'));
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7 settlement: an unknown code does not settle', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'mystery_code' }, status: 400 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'saved' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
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
  expect(f.tokens).toEqual(['token-a1', 'token-a1', 'token-a1']);
});

test('7: the same user’s fresh token is recorded and used', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const refreshed: AttemptSession = { userId: 'user-a', accessToken: 'token-a2' };
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'try_again' }, status: 400 });
  await sendPendingAttempt('ride-1', refreshed, f.makeClient);
  expect(f.tokens).toEqual(['token-a2']);
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ accessToken: 'token-a2' });
  f.reply({ data: { request: null }, error: null, status: 200 });
  await reconcilePendingAttempt('ride-1', refreshed, f.makeClient);
  expect(f.tokens).toEqual(['token-a2', 'token-a2']);
});

test('7 F45: a send under a different signed-in user discards the attempt unsent', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  await expect(sendPendingAttempt('ride-1', { userId: 'user-b', accessToken: 'token-b1' }, f.makeClient)).resolves.toEqual({ kind: 'discarded' });
  await expect(reconcilePendingAttempt('ride-1', { userId: 'user-b', accessToken: 'token-b1' }, f.makeClient)).resolves.toEqual({ kind: 'discarded' });
  expect(f.calls).toEqual([]);
  expect(f.tokens).toEqual([]);
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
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
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
  expect(getPendingAttempt('user-b', 'ride-1')).toBeNull();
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
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
});

test('7 reconciliation: a found lookup settles the attempt as that request', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request: riderView }, error: null, status: 200 });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'found', request: riderView });
  expect(getPendingAttempt('user-a', 'ride-1')).toBeNull();
  expect(f.calls).toEqual([['get_request_by_client_id', { p_client_request_id: 'key-1' }]]);
});

test('7 reconciliation / 6.2: a not-found lookup keeps the attempt saved for one re-send of the same key and payload', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: { request: null }, error: null, status: 200 });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'not_found' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
  f.reply({ data: { request_id: 'req-2', state: 'pending', replayed: false }, error: null, status: 200 });
  await expect(sendPendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'created', requestId: 'req-2', state: 'pending', replayed: false });
  expect(f.calls[1]).toEqual(seatArgs);
});

test.each([undefined, 0, 401, 408, 429, 500, 503])('7 reconciliation: a failed lookup (status %s) keeps the attempt unsettled', async status => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture();
  f.reply({ data: null, error: { message: 'private request payload' }, status });
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'failed' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7 reconciliation: a thrown lookup error keeps the attempt unsettled', async () => {
  savePendingAttempt(attemptInput, sessionA);
  const f = sendFixture(); f.fail(Error('synthetic private value'));
  await expect(reconcilePendingAttempt('ride-1', sessionA, f.makeClient)).resolves.toEqual({ kind: 'failed' });
  expect(getPendingAttempt('user-a', 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
});

test('7: the default client maker is createAttemptClient on the public env values', async () => {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'publishable-key';
  try {
    savePendingAttempt(attemptInput, sessionA);
    mockRpcResponse = { data: { request: null }, error: null, status: 200 };
    await expect(reconcilePendingAttempt('ride-1', sessionA)).resolves.toEqual({ kind: 'not_found' });
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockCreateClient).toHaveBeenCalledWith('http://127.0.0.1:54321', 'publishable-key', {
      global: { headers: { Authorization: 'Bearer token-a1' } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } finally {
    if (url === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    else process.env.EXPO_PUBLIC_SUPABASE_URL = url;
    if (key === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = key;
  }
});
