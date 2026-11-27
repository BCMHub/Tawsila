/**
 * TAW-30 T5 implementation contract (all names are exported; spec 5.0–5.8, 7, 11.3, 11.4, 12, 13).
 * features/requests/api.ts: RequestGate = 'ok' | 'phone_unverified' | 'profile_incomplete' (5.1);
 * RequestState (3.1); RequestDecision = 'accept' | 'decline' (5.4); RequestTab = 'upcoming' | 'past' (5.7);
 * RiderCancelReason / OwnerCancelReason / CancelScope (3.3, 5.5, 5.6); PersonView (5.7);
 * RideProjection reused from features/rides/api (the TAW-29 26-key projection, 5.7);
 * RequestView (rider keys of 5.7) and OwnerRequestView (owner keys of 5.7);
 * RequestSeatInput { clientRequestId, rideId, seats, pickupText, message } → RequestSeatResult
 * { requestId, state, replayed } (5.2 steps 4 and 10); DecideResult = { result: 'accepted' | 'declined',
 * request } | { result: 'seats_unavailable', request, seatsLeft } (5.4 steps 5–6); CancelMyRideInput
 * { seriesId, scope, rideIds, reason } → CancelMyRideResult { seriesId, seriesStatus, cancelledRideIds }
 * (5.6 step 10); MyRideStatus { ride, is_owner, day_state, seats_left, can_request, requests, owner? },
 * RideRequestsPage, MySeriesResult { series: [...] }, TripsResult { items, next_cursor, next } (5.7);
 * RequestsClient { rpc(name, args?) }; adaptRequestsClient(supabase): RequestsClient;
 * RequestsErrorCode = every code of spec 5 plus 'rejected' and 'uncertain';
 * RequestsMessageKey = `requests.errors.${RequestsErrorCode}`;
 * RequestsError(code, classification: 'uncertain' | 'rejected', messageKey) whose message is the code only;
 * requestsErrorMessageKey(code): RequestsMessageKey — a known code maps to itself, anything else to 'rejected';
 * createRequestsApi(client?): RequestsApi { canRequest(); requestSeat(input); withdrawRequest(id);
 * decideRequest(id, decision); cancelMySeat(id, reason); cancelMyRide(input); getMyRideStatus(rideId);
 * listRideRequests(rideId); getSeatRequest(id); getRequestByClientId(key); listMySeries();
 * listMyTrips({ tab, after?, limit? }) }, defaulting its client to adaptRequestsClient(getSupabase()).
 * Readers return the server response typed (pass-through, like getRide); the writers with small results map
 * them to camelCase (like publishRide).
 * features/requests/RequestsApiProvider.tsx: RequestsApiProvider({ api, children }); useRequestsApi() (11.3).
 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
// T5 red phase: the two modules below are created by T6 (plan row T6); Jest must fail with
// Cannot find module until then. Remove the disable comments when T6 lands.
// eslint-disable-next-line import/no-unresolved
import { createRequestsApi, requestsErrorMessageKey, type RequestSeatInput, type RequestsClient } from '../../features/requests/api';
// eslint-disable-next-line import/no-unresolved
import { RequestsApiProvider, useRequestsApi } from '../../features/requests/RequestsApiProvider';
import { createElement } from 'react';
import { render } from '@testing-library/react-native';

const seatInput: RequestSeatInput = { clientRequestId: 'key-1', rideId: 'ride-1', seats: 2, pickupText: 'Corner of 9th', message: null };
type Response = { data: unknown; error: { message?: string } | null; status?: number };
function fixture() {
  let response: Response = { data: null, error: null, status: 200 };
  let thrown: unknown;
  const calls: unknown[][] = [];
  const client: RequestsClient = { rpc: async (name: string, args?: Record<string, unknown>) => { calls.push([name, args]); if (thrown) throw thrown; return response; } };
  return { api: createRequestsApi(client), calls, reply: (next: Response) => { response = next; }, fail: (error: unknown) => { thrown = error; } };
}
let spies: { mockRestore(): void }[];
beforeEach(() => { spies = Object.getOwnPropertyNames(console).filter(key => typeof console[key as keyof Console] === 'function').map(key => jest.spyOn(console, key as 'log').mockImplementation(() => {})); });
afterEach(() => { try { spies.forEach(spy => expect(spy).not.toHaveBeenCalled()); } finally { spies.forEach(spy => spy.mockRestore()); } });

const person = { display: 'Mona A.', initials: 'MA', member_since: 'Nov 2026', phone_verified: true };
const projection = { ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b', from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45, ride_date: '2026-11-26', departure_time: '07:30', departs_at: '2026-11-26T07:30:00+02:00', flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2', notes: null, created_at: '2026-11-20T09:00:00+02:00', state: 'available', is_own: false, owner_display: 'Sherif E.', owner_initials: 'SE', owner_member_since: 'Oct 2026', owner_phone_verified: true, car_label: 'Catalogue car · Sedan' };
const riderView = { request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null, created_at: '2026-11-25T18:00:00+02:00', decided_at: null, closed_at: null, ride_id: 'ride-1', ride_date: '2026-11-26', pickup_text: 'Corner of 9th', message: 'Good morning', client_request_id: 'key-1', role: 'rider', driver: person, ride: projection, day_state: 'available', series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null, cancellable: false, last_cancel_reason: null };
const ownerView = { request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null, created_at: '2026-11-25T18:00:00+02:00', decided_at: null, closed_at: null, ride_id: 'ride-1', ride_date: '2026-11-26', pickup_text: 'Corner of 9th', message: 'Good morning', role: 'owner', rider: person, ride: projection, day_state: 'available', series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null, last_cancel_reason: null };
const riderStatus = { ride: projection, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'already_requested', requests: [riderView] };
const ownerStatus = { ride: { ...projection, is_own: true }, is_owner: true, day_state: 'available', seats_left: 2, can_request: 'own_ride', requests: [], owner: { series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', pending_count: 1, riders_count: 2 } };
const requestsPage = { ride: projection, day_state: 'available', series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' }, pending: [ownerView], recent: [{ request_id: 'req-0', rider: person, seats: 1, state: 'declined', closed_by_side: 'owner', closed_at: '2026-11-24T09:00:00+02:00' }], riders: [{ request_id: 'req-1', rider: person, seats: 2, hold_state: 'confirmed', by: null, cancelled_at: null }, { request_id: 'req-0', rider: person, seats: 1, hold_state: 'cancelled', by: 'rider', cancelled_at: '2026-11-24T12:00:00+02:00' }], cancellable_days: [{ ride_id: 'ride-2', ride_date: '2026-11-27', departure_time: '07:30', seats_taken: 2 }] };
const seriesList = { series: [{ series_id: 'series-1', repeat: 'weekdays', status: 'active', from_name: 'Maadi', to_name: 'New Cairo', direction: 'a_to_b', departure_time: '07:30', first_date: '2026-11-22', seats_offered: 4, riders_upcoming: 2, next_ride_id: 'ride-2', cancellable_days: [{ ride_id: 'ride-2', ride_date: '2026-11-27', departure_time: '07:30', seats_taken: 2 }] }] };
const driveItem = { type: 'drive', item_key: 'drive:ride-2', sort_at: '2026-11-27T07:30:00+02:00', ride: { ...projection, ride_id: 'ride-2', ride_date: '2026-11-27', departs_at: '2026-11-27T07:30:00+02:00' }, series_id: 'series-1', day_state: 'available', seats_taken: 2, seats_offered: 4, pending_count: 1 };
const trips = { items: [{ type: 'trip', item_key: 'trip:req-1', sort_at: '2026-11-26T07:30:00+02:00', request: riderView }, driveItem], next_cursor: { sort_at: '2026-11-27T07:30:00+02:00', item_key: 'drive:ride-2' }, next: driveItem };

test('5.2 steps 1–3 and 10: request_seat maps its typed input and returns the created result', async () => {
  const f = fixture(); f.reply({ data: { request_id: 'req-1', state: 'pending', replayed: false }, error: null, status: 200 });
  expect(await f.api.requestSeat(seatInput)).toEqual({ requestId: 'req-1', state: 'pending', replayed: false });
  expect(f.calls).toEqual([['request_seat', { p_client_request_id: 'key-1', p_ride_id: 'ride-1', p_seats: 2, p_pickup_text: 'Corner of 9th', p_message: null }]]);
});

test('5.2 step 4: a replay returns the effective state with replayed true', async () => {
  const f = fixture(); f.reply({ data: { request_id: 'req-1', state: 'accepted', replayed: true }, error: null, status: 200 });
  expect(await f.api.requestSeat(seatInput)).toEqual({ requestId: 'req-1', state: 'accepted', replayed: true });
});

test('5.3: withdraw_request returns the caller’s request view', async () => {
  const f = fixture(); f.reply({ data: riderView, error: null, status: 200 });
  expect(await f.api.withdrawRequest('req-1')).toEqual(riderView);
  expect(f.calls).toEqual([['withdraw_request', { p_request_id: 'req-1' }]]);
});

test.each([['decline', 'declined'], ['accept', 'accepted']] as const)('5.4 steps 5 and 6.5: decide_request %s returns the %s result with the owner view', async (decision, result) => {
  const f = fixture(); f.reply({ data: { result, request: ownerView }, error: null, status: 200 });
  expect(await f.api.decideRequest('req-1', decision)).toEqual({ result, request: ownerView });
  expect(f.calls).toEqual([['decide_request', { p_request_id: 'req-1', p_decision: decision }]]);
});

test('5.4 step 6.3: accept without seats returns the seats_unavailable payload without raising, seat numbers carried through', async () => {
  const f = fixture(); f.reply({ data: { result: 'seats_unavailable', request: ownerView, seats_left: 1 }, error: null, status: 200 });
  expect(await f.api.decideRequest('req-1', 'accept')).toEqual({ result: 'seats_unavailable', request: ownerView, seatsLeft: 1 });
});

test('5.5: cancel_my_seat passes the rider reason and returns the request view', async () => {
  const f = fixture(); const view = { ...riderView, state: 'cancelled', decided_at: '2026-11-25T19:00:00+02:00', closed_at: '2026-11-25T19:00:00+02:00', closed_by_side: 'rider', hold: { state: 'cancelled', by: 'rider', cancelled_at: '2026-11-25T19:00:00+02:00' } };
  f.reply({ data: view, error: null, status: 200 });
  expect(await f.api.cancelMySeat('req-1', 'change_of_plans')).toEqual(view);
  expect(f.calls).toEqual([['cancel_my_seat', { p_request_id: 'req-1', p_reason: 'change_of_plans' }]]);
});

test('5.6 steps 1 and 10: cancel_my_ride maps scope, days and reason and returns the typed result', async () => {
  const f = fixture(); f.reply({ data: { series_id: 'series-1', series_status: 'cancelled', cancelled_ride_ids: ['ride-1', 'ride-2'] }, error: null, status: 200 });
  expect(await f.api.cancelMyRide({ seriesId: 'series-1', scope: 'chosen_days', rideIds: ['ride-1', 'ride-2'], reason: 'car_not_available' })).toEqual({ seriesId: 'series-1', seriesStatus: 'cancelled', cancelledRideIds: ['ride-1', 'ride-2'] });
  expect(f.calls).toEqual([['cancel_my_ride', { p_series_id: 'series-1', p_scope: 'chosen_days', p_ride_ids: ['ride-1', 'ride-2'], p_reason: 'car_not_available' }]]);
  f.reply({ data: { series_id: 'series-1', series_status: 'cancelled', cancelled_ride_ids: [] }, error: null, status: 200 });
  await f.api.cancelMyRide({ seriesId: 'series-1', scope: 'all', rideIds: null, reason: 'not_enough_riders' });
  expect(f.calls.pop()).toEqual(['cancel_my_ride', { p_series_id: 'series-1', p_scope: 'all', p_ride_ids: null, p_reason: 'not_enough_riders' }]);
});

test.each(['ok', 'phone_unverified', 'profile_incomplete'] as const)('5.1: can_request returns the gate %s', async gate => {
  const f = fixture(); f.reply({ data: gate, error: null, status: 200 });
  expect(await f.api.canRequest()).toBe(gate);
  expect(f.calls).toEqual([['can_request', undefined]]);
});

test('5.7: get_my_ride_status returns the rider status without the owner block', async () => {
  const f = fixture(); f.reply({ data: riderStatus, error: null, status: 200 });
  expect(await f.api.getMyRideStatus('ride-1')).toEqual(riderStatus);
  expect(f.calls).toEqual([['get_my_ride_status', { p_ride_id: 'ride-1' }]]);
});

test('5.7: get_my_ride_status returns the owner block for the driver', async () => {
  const f = fixture(); f.reply({ data: ownerStatus, error: null, status: 200 });
  expect(await f.api.getMyRideStatus('ride-1')).toEqual(ownerStatus);
});

test('5.7: list_ride_requests returns the owner page with pending, recent, riders and cancellable days', async () => {
  const f = fixture(); f.reply({ data: requestsPage, error: null, status: 200 });
  expect(await f.api.listRideRequests('ride-1')).toEqual(requestsPage);
  expect(f.calls).toEqual([['list_ride_requests', { p_ride_id: 'ride-1' }]]);
});

test('5.7: get_seat_request returns the caller’s request view', async () => {
  const f = fixture(); f.reply({ data: riderView, error: null, status: 200 });
  expect(await f.api.getSeatRequest('req-1')).toEqual(riderView);
  expect(f.calls).toEqual([['get_seat_request', { p_request_id: 'req-1' }]]);
});

test('5.7: get_request_by_client_id returns the rider view, and the identical null for an unknown key', async () => {
  const f = fixture();
  f.reply({ data: { request: riderView }, error: null, status: 200 });
  expect(await f.api.getRequestByClientId('key-1')).toEqual(riderView);
  expect(f.calls).toEqual([['get_request_by_client_id', { p_client_request_id: 'key-1' }]]);
  f.reply({ data: { request: null }, error: null, status: 200 });
  expect(await f.api.getRequestByClientId('key-x')).toBeNull();
});

test('5.7: list_my_series returns the owner’s active weekday series', async () => {
  const f = fixture(); f.reply({ data: seriesList, error: null, status: 200 });
  expect(await f.api.listMySeries()).toEqual(seriesList);
  expect(f.calls).toEqual([['list_my_series', undefined]]);
});

test('5.7: list_my_trips maps tab, cursor and limit (limit default 50) and returns the page', async () => {
  const f = fixture(); f.reply({ data: trips, error: null, status: 200 });
  expect(await f.api.listMyTrips({ tab: 'upcoming' })).toEqual(trips);
  expect(f.calls).toEqual([['list_my_trips', { p_tab: 'upcoming', p_after_sort_at: null, p_after_key: null, p_limit: 50 }]]);
  expect(await f.api.listMyTrips({ tab: 'past', after: { sortAt: '2026-11-26T07:30:00+02:00', itemKey: 'trip:req-1' }, limit: 20 })).toEqual(trips);
  expect(f.calls.pop()).toEqual(['list_my_trips', { p_tab: 'past', p_after_sort_at: '2026-11-26T07:30:00+02:00', p_after_key: 'trip:req-1', p_limit: 20 }]);
});

const specCodes = ['not_authenticated', 'missing_argument', 'unsupported_isolation', 'phone_unverified', 'profile_incomplete', 'ride_not_found', 'account_missing', 'try_again', 'request_conflict', 'own_ride', 'ride_unavailable', 'invalid_seats', 'not_enough_seats', 'invalid_pickup_text', 'invalid_message', 'contact_details_not_allowed', 'rate_limited', 'too_many_pending', 'already_declined', 'already_requested', 'request_not_found', 'request_not_pending', 'invalid_decision', 'requester_unavailable', 'invalid_reason', 'request_not_cancellable', 'invalid_scope', 'series_not_found', 'series_not_active', 'invalid_days', 'invalid_tab', 'invalid_cursor', 'invalid_limit', 'rejected', 'uncertain'] as const;
test.each(specCodes)('11.4: spec 5 code %s maps to its own message key', code => {
  expect(requestsErrorMessageKey(code)).toBe(`requests.errors.${code}`);
});

test('11.4: an unknown code maps to the rejected key', () => {
  expect(requestsErrorMessageKey('mystery_code')).toBe('requests.errors.rejected');
});

const seatCodes = ['not_authenticated', 'missing_argument', 'unsupported_isolation', 'phone_unverified', 'profile_incomplete', 'ride_not_found', 'account_missing', 'try_again', 'request_conflict', 'own_ride', 'ride_unavailable', 'invalid_seats', 'not_enough_seats', 'invalid_pickup_text', 'invalid_message', 'contact_details_not_allowed', 'rate_limited', 'too_many_pending', 'already_declined', 'already_requested'] as const;
test.each(seatCodes)('5.2: request_seat code %s rejects with its own message key', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.requestSeat(seatInput)).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['request_not_found', 'request_not_pending', 'try_again'] as const)('5.3: withdraw_request code %s rejects typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.withdrawRequest('req-1')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['invalid_decision', 'request_not_found', 'request_not_pending', 'ride_unavailable', 'requester_unavailable', 'try_again'] as const)('5.4: decide_request code %s rejects typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.decideRequest('req-1', 'accept')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['invalid_reason', 'request_not_found', 'request_not_cancellable', 'try_again'] as const)('5.5: cancel_my_seat code %s rejects typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.cancelMySeat('req-1', 'change_of_plans')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['invalid_scope', 'invalid_reason', 'series_not_found', 'series_not_active', 'invalid_days'] as const)('5.6: cancel_my_ride code %s rejects typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.cancelMyRide({ seriesId: 'series-1', scope: 'all', rideIds: null, reason: 'not_enough_riders' })).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['ride_not_found', 'profile_incomplete'] as const)('5.7: get_my_ride_status and list_ride_requests code %s reject typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.getMyRideStatus('ride-1')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
  await expect(f.api.listRideRequests('ride-1')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['request_not_found', 'profile_incomplete'] as const)('5.7: get_seat_request code %s rejects typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.getSeatRequest('req-1')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['not_authenticated', 'missing_argument'] as const)('5.7: get_request_by_client_id applies no gate beyond authentication and maps %s', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.getRequestByClientId('key-1')).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test.each(['profile_incomplete', 'invalid_tab', 'invalid_cursor', 'invalid_limit'] as const)('5.7: list_my_trips code %s rejects typed', async code => {
  const f = fixture(); f.reply({ data: null, error: { message: code }, status: 400 });
  await expect(f.api.listMyTrips({ tab: 'upcoming' })).rejects.toMatchObject({ code, classification: 'rejected', messageKey: `requests.errors.${code}` });
});

test('5.7: list_my_series gate error rejects typed', async () => {
  const f = fixture(); f.reply({ data: null, error: { message: 'profile_incomplete' }, status: 400 });
  await expect(f.api.listMySeries()).rejects.toMatchObject({ code: 'profile_incomplete', classification: 'rejected', messageKey: 'requests.errors.profile_incomplete' });
});

test.each([undefined, 0, 401, 408, 429, 500, 503])('5.0/7: transport status %s is sanitized and uncertain', async status => {
  const f = fixture(); f.reply({ data: null, error: { message: 'private request payload 01000000000' }, status });
  await expect(f.api.requestSeat(seatInput)).rejects.toMatchObject({ code: 'uncertain', classification: 'uncertain', messageKey: 'requests.errors.uncertain' });
});

test('7: a thrown network error is uncertain', async () => {
  const f = fixture(); f.fail(Error('synthetic private value'));
  await expect(f.api.requestSeat(seatInput)).rejects.toMatchObject({ code: 'uncertain', classification: 'uncertain', messageKey: 'requests.errors.uncertain' });
});

test('5.0: an unknown 4xx code is sanitized rejected', async () => {
  const f = fixture(); f.reply({ data: null, error: { message: 'not_a_code plus private value' }, status: 400 });
  await expect(f.api.requestSeat(seatInput)).rejects.toMatchObject({ code: 'rejected', classification: 'rejected', messageKey: 'requests.errors.rejected' });
});

test('5.0: 5xx stays uncertain even if its message resembles a code', async () => {
  const f = fixture(); f.reply({ data: null, error: { message: 'try_again' }, status: 503 });
  await expect(f.api.requestSeat(seatInput)).rejects.toMatchObject({ code: 'uncertain', classification: 'uncertain' });
});

test('12: a rejection never carries the payload, text or id it was given', async () => {
  const f = fixture(); f.reply({ data: null, error: { message: 'not_a_code pickup Corner of 9th key-1' }, status: 400 });
  const thrown = await f.api.requestSeat(seatInput).catch(error => error);
  expect(thrown).toMatchObject({ code: 'rejected', classification: 'rejected', messageKey: 'requests.errors.rejected' });
  expect(String(thrown)).not.toContain('Corner of 9th');
  expect(String(thrown)).not.toContain('key-1');
});

const uncertain = { code: 'uncertain', classification: 'uncertain', messageKey: 'requests.errors.uncertain' };
test.each([[null], [{}], [{ request_id: 'req-1', state: 'pending' }]])('5.2 step 10: request_seat rejects a malformed result %j', async data => {
  const f = fixture(); f.reply({ data, error: null, status: 200 });
  await expect(f.api.requestSeat(seatInput)).rejects.toMatchObject(uncertain);
});

test.each([[null], [{}], [['nope']], [{ ride: {} }]])('5.7: get_my_ride_status rejects malformed data %j', async data => {
  const f = fixture(); f.reply({ data, error: null, status: 200 });
  await expect(f.api.getMyRideStatus('ride-1')).rejects.toMatchObject(uncertain);
});

test.each([[null], [{}], [{ request: 'nope' }]])('5.7: get_request_by_client_id rejects malformed data %j', async data => {
  const f = fixture(); f.reply({ data, error: null, status: 200 });
  await expect(f.api.getRequestByClientId('key-1')).rejects.toMatchObject(uncertain);
});

test.each([[{}], [{ result: 'accepted' }], [{ result: 'mystery' }]])('5.4: decide_request rejects a malformed result %j', async data => {
  const f = fixture(); f.reply({ data, error: null, status: 200 });
  await expect(f.api.decideRequest('req-1', 'accept')).rejects.toMatchObject(uncertain);
});

test('5.1: an unknown gate value is uncertain', async () => {
  const f = fixture(); f.reply({ data: 'maybe', error: null, status: 200 });
  await expect(f.api.canRequest()).rejects.toMatchObject(uncertain);
});

test('11.3: RequestsApiProvider injects the api and useRequestsApi returns it', async () => {
  const f = fixture();
  let provided: unknown;
  const Probe = () => { provided = useRequestsApi(); return null; };
  await render(createElement(RequestsApiProvider, { api: f.api }, createElement(Probe)));
  expect(provided).toBe(f.api);
});

test('11.3: useRequestsApi outside the provider throws', async () => {
  let thrown: unknown;
  const Probe = () => { try { useRequestsApi(); } catch (error) { thrown = error; } return null; };
  await render(createElement(Probe));
  expect(thrown).toMatchObject({ message: 'RequestsApiProvider required' });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('node:fs') as { existsSync(path: string): boolean; readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean; isFile(): boolean }[]; readFileSync(path: string, encoding: 'utf8'): string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('node:path') as { join(...parts: string[]): string };
function scan(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? scan(file) : entry.isFile() ? [file] : [];
  });
}
test('12: the requests feature never logs payloads, texts or ids', () => {
  const files = scan(path.join(process.cwd(), 'src/features/requests'));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) expect(fs.readFileSync(file, 'utf8')).not.toMatch(/console\s*\./);
});
