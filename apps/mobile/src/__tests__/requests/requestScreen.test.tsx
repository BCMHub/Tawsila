/**
 * TAW-30 T5 red-phase contract for R1 (plan row T5; spec 6.2 R1 entry and resume, 5.7 can_request,
 * 7 lost responses, 11.1 R1, 11.2 deviations 2/17/18, 11.4, 13 Jest). All names are exported.
 *
 * Modules expected (none exists at T5 red phase; T6 creates the requests plumbing, T7 the screen):
 * - features/requests/api.ts (T6; slice-1 header): exports RequestsError(code, classification,
 *   messageKey) and the types RequestsApi, MyRideStatus { ride, is_owner, day_state, seats_left,
 *   can_request, requests, owner? } and RequestView (the 5.7 rider request view).
 * - features/requests/RequestsApiProvider.tsx (T6; slice-1 header): RequestsApiProvider({ api,
 *   children }); the screen reads its api with useRequestsApi() and calls getMyRideStatus only.
 * - features/requests/pendingAttempt.ts (T6; slice-1 header): savePendingAttempt(input, session),
 *   getPendingAttempt(userId, rideId), clearPendingAttempts(), sendPendingAttempt(rideId, session),
 *   reconcilePendingAttempt(rideId, session); types AttemptSession, PendingAttemptInput, SendOutcome,
 *   ReconcileOutcome. This suite drives the screen through that module with a jest mock that keeps
 *   slice 1's settlement semantics (created/replayed, refused and found settle; gate, saved and
 *   failed do not), so "the attempt stays saved" is asserted against the mock store.
 * - features/requests/attemptSession.ts (T7; new): getAttemptSession(): Promise<AttemptSession | null>
 *   — the signed-in session for the pending-attempt store, read from the Supabase auth session,
 *   never a shared client, never logging (12).
 * - features/requests/RequestSeatScreen.tsx (T7; new): RequestSeatScreen({ rideId }: { rideId:
 *   string }) — the R1 screen; the thin route app/ride/[id]/request.tsx renders it with the route id.
 *   Entry with no navigation state renders from get_my_ride_status alone (6.2 spec-wrapped line 371):
 *   the ride summary, repeat and pickup note from the status ride; get_ride is never called. Resume
 *   comes first (6.2 line 369): with an unsettled attempt for this signed-in user and ride the form
 *   is locked with "Checking your request…", reconcilePendingAttempt(rideId, session) runs before any
 *   entry rule (getMyRideStatus is not called while the attempt is unsettled); found → router.push({
 *   pathname: '/request/[id]', params: { id: <the looked-up request's id> } }) even when a newer
 *   request exists; not found → one re-send through sendPendingAttempt(rideId, session) with the same
 *   key (no new savePendingAttempt); a gate outcome reconciles again (found → settled, the detail
 *   opens, or router.replace('/(onboarding)') for profile_incomplete; not found → the gate's screen
 *   and the attempt stays saved); failed → locked inputs with Retry, and Retry reconciles again.
 *   Entry rules by can_request (6.2 lines 372–373): ok → the form with the stepper bounded 1 to the
 *   top-level seats_left (5.7 line 328; never the ride projection's seat fields); own_ride →
 *   router.push({ pathname: '/ride/[id]/requests', params: { id: rideId } }); phone_unverified →
 *   NotVerifiedRide (features/rides) with purpose 'request'; ride_unavailable → the empty state with
 *   "See other rides" → router.push('/'); already_declined → the declined copy with "See other
 *   rides"; already_requested → router.replace to the first entry of requests; a profile_incomplete
 *   raise → router.replace('/(onboarding)'). "Send request" (7): savePendingAttempt with a fresh
 *   uuid key and the normalised payload (texts trimmed, empty → null), then sendPendingAttempt;
 *   created → the request detail; refused (a 5.2 steps 5–9 code) → settled and the entry rules
 *   re-applied through getMyRideStatus; saved → locked inputs with "Checking your request…" and
 *   Retry, and Retry re-sends the same key. Status rows and buttons expose their label as the
 *   accessible name; the pickup suggestion textbox (label "Pickup preference") appears after Edit.
 *
 * Strings asserted (spec copy verbatim; spec-wrapped.md line cited):
 * - "Checking your request…" (6.2 line 369; 7 line 422); "Retry" (6.2 line 370)
 * - "Request a seat" screen title (11.1 line 654; strings.ts 118); "Send request" (11.1 line 655)
 * - "Remove seat" / "Add seat" (11.1 line 654; strings.ts 154–155); "Pickup preference", "Edit",
 *   "Message" row labels (11.1 lines 654–655)
 * - "No pickup point from Sherif yet. Suggest one." (11.1 line 655; deviation 18 line 697; <name> is
 *   the owner's first name from ride.owner_display "Sherif E.")
 * - "…pickup note is the meeting point unless you suggest another." and "…sees your suggestion with
 *   your request." (deviation 2 line 678, with <name> = Sherif; shown only when ride.pickup_note is
 *   not null, deviation 18 line 697)
 * - "This ride has no free seats now" / "This ride is no longer available" (6.2 line 372, quoted
 *   without terminal punctuation; the elided subject "This ride" is completed) and "See other rides"
 *   (6.2 lines 372–373)
 * - "Sherif declined your request for this day." (6.2 line 373)
 * - "Verify your phone to request seats" / "Requests are open to members with a verified phone
 *   number. Phone verification is coming to Tawsila soon." (11.4 line 709)
 * - absent: "Days" and "Every weekday" (deviation 17 line 696)
 * - fixture values rendered from the status ride: 'Maadi', 'New Cairo', '7:30 AM' (formatRideTime
 *   '07:30'), 'Weekdays' (repeat label), 'Gate 2' (ride.pickup_note)
 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RideProjection, RidesApi } from '../../features/rides/api';
// Remove the remaining disable comments when the T7 modules land.
import { RequestsError, type MyRideStatus, type RequestsApi, type RequestView } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { RequestSeatScreen } from '../../features/requests/RequestSeatScreen';
import { clearPendingAttempts, getPendingAttempt, reconcilePendingAttempt, savePendingAttempt, sendPendingAttempt, type AttemptSession, type PendingAttemptInput, type ReconcileOutcome, type SendOutcome } from '../../features/requests/pendingAttempt';

const mockPush = jest.fn<(href: unknown) => void>();
const mockReplace = jest.fn<(href: unknown) => void>();
jest.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000002' }));
jest.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => mockParams,
  router: { push: (href: unknown) => mockPush(href), replace: (href: unknown) => mockReplace(href), back: () => {}, canGoBack: () => false },
}));

let mockParams: { clientRequestId?: string } = {};
const mockOwner = Object.freeze({});
let mockReaders: Partial<RequestsApi>;
const mockDataClient = jest.fn((_owner: object) => ({ rpc: mockSeatRpc }));
const mockGetSupabase = jest.fn(() => ({ rpc: mockSeatRpc }));
async function mockSeatRpc(name: string, args?: Record<string, unknown>) {
  try {
    const data = name === 'can_request'
      ? await mockReaders.canRequest?.()
      : await mockReaders.getMyRideStatus?.(String(args?.p_ride_id));
    return { data, error: null, status: 200 };
  } catch (error) {
    if (error instanceof RequestsError && error.classification === 'rejected') {
      return { data: null, error: { message: error.code }, status: 400 };
    }
    throw error;
  }
}
jest.mock('../../lib/supabase', () => ({
  getHost: () => ({
    ownerHandle: () => mockOwner,
    isOwner: (owner: object) => owner === mockOwner && mockOwnerStatus !== 'stale',
    snapshot: () => ({ state: 'signedIn' }),
    sessionStatus: () => mockOwnerStatus,
    endSession: mockEndSession,
    dataClient: mockDataClient,
  }),
  getSupabase: () => mockGetSupabase(),
}));
const mockEndSession = jest.fn<(owner: AttemptSession['owner']) => Promise<'ended'>>().mockResolvedValue('ended');
let mockOwnerStatus: 'ok' | 'unpersisted' | 'stale' = 'ok';
const mockSession: AttemptSession = { userId: 'user-a', owner: mockOwner };
const mockStore = new Map<string, PendingAttemptInput & AttemptSession>();
let mockSendOutcome: SendOutcome = { kind: 'none' };
let mockReconcileOutcome: ReconcileOutcome = { kind: 'none' };
const mockReconcileOutcomes: ReconcileOutcome[] = [];
jest.mock('../../features/requests/attemptSession', () => ({
  checkSeatOwner: jest.requireActual<typeof import('../../features/requests/attemptSession')>(
    '../../features/requests/attemptSession',
  ).checkSeatOwner,
  getAttemptSession: async (): Promise<AttemptSession | null> => mockSession,
}));
jest.mock('../../features/requests/pendingAttempt', () => ({
  savePendingAttempt: jest.fn((input: PendingAttemptInput, session: AttemptSession) => {
    mockStore.set(`${session.userId}:${input.rideId}`, { ...input, userId: session.userId, owner: session.owner });
  }),
  getPendingAttempt: jest.fn((session: AttemptSession, rideId: string) => {
    const saved = mockStore.get(`${session.userId}:${rideId}`);
    return saved?.owner === session.owner ? saved ?? null : null;
  }),
  clearPendingAttempts: jest.fn(() => { mockStore.clear(); }),
  sendPendingAttempt: jest.fn(async (rideId: string, session: AttemptSession): Promise<SendOutcome> => {
    if (!mockStore.has(`${session.userId}:${rideId}`)) return { kind: 'none' };
    const outcome = mockSendOutcome;
    if (outcome.kind === 'created' || outcome.kind === 'refused') mockStore.delete(`${session.userId}:${rideId}`);
    return outcome;
  }),
  reconcilePendingAttempt: jest.fn(async (rideId: string, session: AttemptSession): Promise<ReconcileOutcome> => {
    if (!mockStore.has(`${session.userId}:${rideId}`)) return { kind: 'none' };
    const outcome = mockReconcileOutcomes.length > 0 ? (mockReconcileOutcomes.shift() as ReconcileOutcome) : mockReconcileOutcome;
    if (outcome.kind === 'found') mockStore.delete(`${session.userId}:${rideId}`);
    return outcome;
  }),
}));

const person = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const projection: RideProjection = {
  ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b', from_name: 'Maadi',
  from_area: 'South', to_name: 'New Cairo', to_area: 'East', duration_minutes: 45, ride_date: '2026-11-22',
  departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z', flex_minutes: 10, seats_offered: 4,
  seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2', notes: 'Quiet ride', created_at: '2026-11-20T09:00:00Z',
  state: 'available', is_own: false, owner_display: 'Sherif E.', owner_initials: 'SE',
  owner_member_since: 'Oct 2026', owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const attemptInput: PendingAttemptInput = { rideId: 'ride-1', clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null };

function riderStatus(overrides: Partial<MyRideStatus> = {}): MyRideStatus {
  return { ride: projection, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [], ...overrides };
}
function riderRequest(overrides: Partial<RequestView> = {}): RequestView {
  return { request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
    created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null, ride_id: 'ride-1',
    ride_date: '2026-11-22', pickup_text: 'Corner of 9th', message: null, client_request_id: 'key-1',
    role: 'rider', driver: person, ride: projection, day_state: 'available', series_id: 'series-1',
    series_repeat: 'weekdays', series_status: 'active', hold: null, cancellable: false, last_cancel_reason: null, ...overrides };
}

async function start(response: MyRideStatus | RequestsError | Promise<MyRideStatus>) {
  const ridesApi = { getRide: jest.fn(async () => projection) } as unknown as RidesApi;
  const requestsApi = {
    getMyRideStatus: jest.fn(async () => { if (response instanceof RequestsError) throw response; return response; }),
  } as unknown as RequestsApi;
  mockReaders = requestsApi;
  await render(<RidesApiProvider api={ridesApi}><RequestsApiProvider api={requestsApi}><RequestSeatScreen rideId="ride-1" /></RequestsApiProvider></RidesApiProvider>);
  return { getRide: jest.mocked(ridesApi.getRide), getMyRideStatus: jest.mocked(requestsApi.getMyRideStatus) };
}

beforeEach(() => {
  mockParams = {};
  mockOwnerStatus = 'ok';
  mockEndSession.mockClear();
  mockDataClient.mockClear();
  mockGetSupabase.mockClear();
  mockPush.mockClear();
  mockReplace.mockClear();
  mockStore.clear();
  mockSendOutcome = { kind: 'none' };
  mockReconcileOutcome = { kind: 'none' };
  mockReconcileOutcomes.length = 0;
  jest.mocked(savePendingAttempt).mockClear();
  jest.mocked(getPendingAttempt).mockClear();
  jest.mocked(clearPendingAttempts).mockClear();
  jest.mocked(sendPendingAttempt).mockClear();
  jest.mocked(reconcilePendingAttempt).mockClear();
});
afterEach(() => { clearPendingAttempts(); });

test('6.2/F68 direct entry: R1 renders from get_my_ride_status alone and never calls get_ride', async () => {
  const { getRide, getMyRideStatus } = await start(riderStatus());
  expect(await screen.findByRole('header', { name: 'Request a seat' })).toBeTruthy();
  for (const text of ['Maadi → New Cairo', 'Sherif E. · Sun 22 Nov · 7:30 AM', '2 available', 'Pickup preference', "Sherif's pickup note", 'Message to Sherif (optional)']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByText(/7:30 AM/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Weekdays/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Gate 2/).length).toBeGreaterThan(0);
  expect(screen.getByText(/pickup note is the meeting point unless you suggest another\./)).toBeTruthy();
  expect(screen.getByText(/sees your suggestion with your request\./)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send request' })).toBeTruthy();
  expect(getMyRideStatus).toHaveBeenCalledWith('ride-1');
  expect(getRide).not.toHaveBeenCalled();
});

test('11.1 R1: the seat stepper is bounded 1 to seats_left', async () => {
  await start(riderStatus());
  expect(await screen.findByRole('button', { name: 'Remove seat' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add seat' })).not.toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Add seat' }));
  expect(screen.getByRole('button', { name: 'Remove seat' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add seat' })).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Remove seat' }));
  expect(screen.getByRole('button', { name: 'Remove seat' })).toBeDisabled();
});

test('5.7/F58: with one seat left the stepper is fixed at 1 (the top-level seats_left, not the ride projection)', async () => {
  await start(riderStatus({ seats_left: 1 }));
  expect(await screen.findByRole('button', { name: 'Send request' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove seat' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add seat' })).toBeDisabled();
});

test('11.2 dev 17: the Days segment is not shown (one-day requests, O2)', async () => {
  await start(riderStatus());
  expect(await screen.findByRole('button', { name: 'Send request' })).toBeTruthy();
  expect(screen.queryByText('Days')).toBeNull();
  expect(screen.queryByText('Every weekday')).toBeNull();
});

test('11.2 dev 18/F79: a null pickup note shows the suggest line, not the helper, and Edit stays available', async () => {
  await start(riderStatus({ ride: { ...projection, pickup_note: null } }));
  expect(await screen.findByText('No pickup point from Sherif yet.')).toBeTruthy();
  expect(screen.getByText('Suggest one.')).toBeTruthy();
  expect(screen.queryByText(/pickup note is the meeting point/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Edit' })).not.toBeDisabled();
});

test('R1 shows the edited pickup suggestion and keeps the pickup and message limits', async () => {
  await start(riderStatus());
  const message = await screen.findByRole('textbox', { name: 'Message to Sherif (optional)' });
  expect(message.props.maxLength).toBe(200);

  await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
  const pickup = screen.getByRole('textbox', { name: 'Pickup preference' });
  expect(pickup.props.maxLength).toBe(80);
  await fireEvent.changeText(pickup, 'Gate 3');
  expect(screen.getByText('Gate 3')).toBeTruthy();
  expect(screen.getByText('Your suggestion')).toBeTruthy();
  expect(screen.getByText('6/80')).toBeTruthy();
  expect(screen.getByText('Keep it short. Don’t add phone numbers or contact details.')).toBeTruthy();
});

test('6.2 R1 entry: own_ride routes to R4 for that ride', async () => {
  await start(riderStatus({ is_owner: true, can_request: 'own_ride' }));
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: '/ride/[id]/requests', params: { id: 'ride-1' } }));
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});

test('6.2 R1 entry/11.4: phone_unverified shows the request not-verified screen', async () => {
  await start(riderStatus({ can_request: 'phone_unverified' }));
  expect(await screen.findByText('Verify your phone to request seats')).toBeTruthy();
  expect(screen.getByText('Requests are open to members with a verified phone number. Phone verification is coming to Tawsila soon.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});

test('6.2 R1 entry: ride_unavailable on a full day shows the no-free-seats empty state with See other rides', async () => {
  await start(riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable' }));
  expect(await screen.findByText('This ride has no free seats now')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'See other rides' }));
  expect(mockPush).toHaveBeenCalledWith('/');
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});

test.each(['cancelled', 'departed', 'withdrawn'] as const)('6.2 R1 entry: ride_unavailable with day_state %s shows the no-longer-available empty state', async dayState => {
  await start(riderStatus({ day_state: dayState, can_request: 'ride_unavailable' }));
  expect(await screen.findByText('This ride is no longer available')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'See other rides' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});

test('6.2 R1 entry: already_declined shows the declined copy with See other rides', async () => {
  await start(riderStatus({ can_request: 'already_declined' }));
  expect(await screen.findByText('Sherif declined your request for this day.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'See other rides' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});

test('6.2 R1 entry: already_requested replaces R1 with the existing request (the first entry of requests)', async () => {
  await start(riderStatus({ can_request: 'already_requested', requests: [riderRequest()] }));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } }));
  expect(mockPush).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});

test('6.2 R1 entry: a profile_incomplete raise routes to onboarding', async () => {
  const { getRide } = await start(new RequestsError('profile_incomplete', 'rejected', 'requests.errors.profile_incomplete'));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(onboarding)'));
  expect(getRide).not.toHaveBeenCalled();
});

test('6.2 resume: an unsettled attempt locks the inputs with Checking your request…, looks up first and applies no entry rule', async () => {
  savePendingAttempt(attemptInput, mockSession);
  mockReconcileOutcome = { kind: 'failed' };
  const { getMyRideStatus } = await start(riderStatus());
  expect(await screen.findByText('Checking your request…')).toBeTruthy();
  await waitFor(() => expect(jest.mocked(reconcilePendingAttempt)).toHaveBeenCalledWith('ride-1', mockSession));
  expect(getMyRideStatus).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add seat' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Remove seat' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(getPendingAttempt(mockSession, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(jest.mocked(reconcilePendingAttempt).mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(screen.getByText('Checking your request…')).toBeTruthy();
});

test('6.2 resume / 8.2 scenario 24: a committed attempt that a second session withdrew and replaced resolves to the withdrawn request detail without a re-send', async () => {
  savePendingAttempt(attemptInput, mockSession);
  mockReconcileOutcome = { kind: 'found', request: riderRequest({ request_id: 'req-w', state: 'withdrawn', closed_by_side: 'rider', closed_at: '2026-11-21T19:00:00Z' }) };
  const { getMyRideStatus } = await start(riderStatus());
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-w' } }));
  expect(jest.mocked(sendPendingAttempt)).not.toHaveBeenCalled();
  expect(getMyRideStatus).not.toHaveBeenCalled();
  expect(getPendingAttempt(mockSession, 'ride-1')).toBeNull();
});

test('6.2 resume / 7: a not-found lookup re-sends the same key and payload once and the created result opens the detail', async () => {
  savePendingAttempt(attemptInput, mockSession);
  jest.mocked(savePendingAttempt).mockClear();
  mockReconcileOutcome = { kind: 'not_found' };
  mockSendOutcome = { kind: 'created', requestId: 'req-2', state: 'pending', replayed: false };
  const { getMyRideStatus } = await start(riderStatus());
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-2' } }));
  expect(mockPush).not.toHaveBeenCalled();
  expect(jest.mocked(sendPendingAttempt)).toHaveBeenCalledTimes(1);
  expect(jest.mocked(sendPendingAttempt)).toHaveBeenCalledWith('ride-1', mockSession);
  expect(jest.mocked(savePendingAttempt)).not.toHaveBeenCalled();
  expect(getMyRideStatus).not.toHaveBeenCalled();
  expect(getPendingAttempt(mockSession, 'ride-1')).toBeNull();
});

test('6.2 / 7: a gate error on the re-send with a not-found lookup shows the gate screen and keeps the attempt saved', async () => {
  savePendingAttempt(attemptInput, mockSession);
  mockReconcileOutcome = { kind: 'not_found' };
  mockSendOutcome = { kind: 'gate', code: 'phone_unverified' };
  const { getMyRideStatus } = await start(riderStatus());
  expect(await screen.findByText('Verify your phone to request seats')).toBeTruthy();
  await waitFor(() => expect(jest.mocked(reconcilePendingAttempt).mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(getPendingAttempt(mockSession, 'ride-1')).toMatchObject({ clientRequestId: 'key-1' });
  expect(mockPush).not.toHaveBeenCalled();
  expect(getMyRideStatus).not.toHaveBeenCalled();
});

test('6.2 / 7: profile_incomplete with a found lookup settles the attempt and routes to onboarding', async () => {
  savePendingAttempt(attemptInput, mockSession);
  mockReconcileOutcomes.push({ kind: 'not_found' }, { kind: 'found', request: riderRequest() });
  mockSendOutcome = { kind: 'gate', code: 'profile_incomplete' };
  const { getMyRideStatus } = await start(riderStatus());
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(onboarding)'));
  expect(mockPush).not.toHaveBeenCalled();
  expect(getPendingAttempt(mockSession, 'ride-1')).toBeNull();
  expect(getMyRideStatus).not.toHaveBeenCalled();
});

test('7: after an uncertain send the inputs stay locked with Checking your request… and Retry re-sends the same key', async () => {
  mockSendOutcome = { kind: 'saved' };
  await start(riderStatus());
  await fireEvent.press(await screen.findByRole('button', { name: 'Edit' }));
  await fireEvent.changeText(screen.getByRole('textbox', { name: 'Pickup preference' }), '  Corner of 9th  ');
  await fireEvent.press(screen.getByRole('button', { name: 'Add seat' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Send request' }));
  expect(await screen.findByText('Checking your request…')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
  expect(jest.mocked(savePendingAttempt)).toHaveBeenCalledTimes(1);
  expect(jest.mocked(savePendingAttempt).mock.calls[0][0]).toEqual({
    rideId: 'ride-1', clientRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    seats: 2, pickupText: 'Corner of 9th', message: null,
  });
  expect(jest.mocked(savePendingAttempt).mock.calls[0][1]).toBe(mockSession);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(jest.mocked(sendPendingAttempt).mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(jest.mocked(savePendingAttempt)).toHaveBeenCalledTimes(1);
  expect(getPendingAttempt(mockSession, 'ride-1')).toMatchObject({ clientRequestId: jest.mocked(savePendingAttempt).mock.calls[0][0].clientRequestId });
});

test('7 settlement / 6.2: a send refused after the key lookup settles the attempt and re-applies the entry rules', async () => {
  mockSendOutcome = { kind: 'refused', code: 'ride_unavailable' };
  const { getMyRideStatus } = await start(riderStatus());
  getMyRideStatus.mockResolvedValueOnce(riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Send request' }));
  expect(await screen.findByText('This ride has no free seats now')).toBeTruthy();
  await waitFor(() => expect(getMyRideStatus).toHaveBeenCalledTimes(2));
  expect(getPendingAttempt(mockSession, 'ride-1')).toBeNull();
});

test('5.2 / 7: a created send settles the attempt and replaces R1 with the request detail', async () => {
  mockSendOutcome = { kind: 'created', requestId: 'req-1', state: 'pending', replayed: false };
  await start(riderStatus());
  await fireEvent.press(await screen.findByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } }));
  expect(mockPush).not.toHaveBeenCalled();
  expect(jest.mocked(sendPendingAttempt)).toHaveBeenCalledWith('ride-1', mockSession);
  expect(jest.mocked(savePendingAttempt).mock.calls[0][0]).toEqual({
    rideId: 'ride-1', clientRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    seats: 1, pickupText: null, message: null,
  });
  expect(getPendingAttempt(mockSession, 'ride-1')).toBeNull();
});

test.each(['Submit', 'Retry'] as const)('T7 outgoing form %s is inert after owner loss', async control => {
  if (control === 'Retry') {
    mockReconcileOutcome = { kind: 'failed' };
    savePendingAttempt(attemptInput, mockSession);
  }
  const { getMyRideStatus } = await start(riderStatus());
  const button = await screen.findByRole('button', { name: control === 'Submit' ? 'Send request' : 'Retry' });
  const press = button.props.onClick ?? button.props.onPress;
  jest.mocked(reconcilePendingAttempt).mockClear();
  getMyRideStatus.mockClear();
  mockOwnerStatus = 'stale';

  await act(async () => { press(); });

  expect([...jest.mocked(sendPendingAttempt).mock.calls, ...jest.mocked(reconcilePendingAttempt).mock.calls,
    ...getMyRideStatus.mock.calls]).toEqual([]);
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});

test('T21(a) a created seat result cannot navigate after a failed owner check', async () => {
  await start(riderStatus());
  const button = await screen.findByRole('button', { name: 'Send request' });
  jest.mocked(sendPendingAttempt).mockImplementationOnce(async () => {
    mockOwnerStatus = 'stale';
    return { kind: 'created', requestId: 'req-1', state: 'pending', replayed: false };
  });
  await fireEvent.press(button);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

test('GT7 a retained form Retry cannot reconcile a replacement; B reconciles once on its own resume', async () => {
  mockReconcileOutcome = { kind: 'failed' };
  savePendingAttempt(attemptInput, mockSession);
  await start(riderStatus());
  const button = await screen.findByRole('button', { name: 'Retry' });
  const retry = button.props.onClick ?? button.props.onPress;
  const replacement = { ...attemptInput, clientRequestId: 'key-2' };
  clearPendingAttempts();
  savePendingAttempt(replacement, mockSession);
  jest.mocked(reconcilePendingAttempt).mockClear();

  await act(async () => { retry(); });
  expect(reconcilePendingAttempt).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();

  mockParams = { clientRequestId: replacement.clientRequestId };
  mockReconcileOutcome = { kind: 'found', request: riderRequest({ client_request_id: replacement.clientRequestId }) };
  await start(riderStatus());
  expect(reconcilePendingAttempt).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
});

test('GT7 a form opened for A cannot reconcile B in its place', async () => {
  mockParams = { clientRequestId: attemptInput.clientRequestId };
  savePendingAttempt({ ...attemptInput, clientRequestId: 'key-2' }, mockSession);
  mockReconcileOutcome = { kind: 'found', request: riderRequest({ client_request_id: 'key-2' }) };
  await start(riderStatus());

  expect(reconcilePendingAttempt).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});

test('R3-1 a resume with no pending attempt shows status and can pull to refresh', async () => {
  mockParams = { clientRequestId: attemptInput.clientRequestId };
  const { getMyRideStatus } = await start(riderStatus());

  expect(screen.queryByRole('button', { name: 'Send request' })).not.toBeNull();
  expect(screen.getByRole('button', { name: 'Send request' })).not.toBeDisabled();
  expect(getMyRideStatus).toHaveBeenCalledTimes(1);

  const refreshed = Promise.withResolvers<MyRideStatus>();
  getMyRideStatus.mockReturnValueOnce(refreshed.promise);
  const scroll = () => screen.getByTestId('request-seat-scroll');
  await fireEvent(scroll(), 'refresh');
  expect(getMyRideStatus).toHaveBeenCalledTimes(2);
  expect(scroll().props.refreshControl.props.refreshing).toBe(true);

  await act(async () => {
    refreshed.resolve(riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable' }));
  });
  expect(screen.getByRole('button', { name: 'See other rides' })).toBeTruthy();
  expect(scroll().props.refreshControl.props.refreshing).toBe(false);
});

test('R3-1 a resume for A displays status without using or opening its replacement B', async () => {
  mockParams = { clientRequestId: attemptInput.clientRequestId };
  const replacement = { ...attemptInput, clientRequestId: 'key-2' };
  savePendingAttempt(replacement, mockSession);
  mockReconcileOutcome = { kind: 'not_found' };
  mockSendOutcome = { kind: 'created', requestId: 'req-2', state: 'pending', replayed: true };
  const { getMyRideStatus } = await start(riderStatus({
    can_request: 'already_requested',
    requests: [riderRequest({ request_id: 'req-2', client_request_id: replacement.clientRequestId })],
  }));

  expect(screen.queryByText('Maadi → New Cairo')).not.toBeNull();
  expect(getMyRideStatus).toHaveBeenCalledWith('ride-1');
  expect(reconcilePendingAttempt).not.toHaveBeenCalled();
  expect(sendPendingAttempt).not.toHaveBeenCalled();
  expect(getPendingAttempt(mockSession, 'ride-1')).toMatchObject(replacement);
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});

test('PG18 an ended owner does not leave the mounted form locked', async () => {
  await start(riderStatus());
  jest.mocked(sendPendingAttempt).mockImplementationOnce(async () => {
    mockOwnerStatus = 'unpersisted';
    return { kind: 'saved' };
  });
  await fireEvent.press(screen.getByRole('button', { name: 'Send request' }));
  expect(screen.queryByText('Checking your request…')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('PG6 the form binds its status read to the mounted owner', async () => {
  await start(riderStatus());
  expect(mockDataClient).toHaveBeenCalledWith(mockOwner);
  expect(mockGetSupabase).not.toHaveBeenCalled();
});


test.each(['fulfilment', 'rejection'] as const)('PG6 held form status %s ends the unpersisted owner without publishing status', async settlement => {
  const held = Promise.withResolvers<MyRideStatus>();
  const { getMyRideStatus } = await start(held.promise);
  expect(getMyRideStatus).toHaveBeenCalledTimes(1);
  mockOwnerStatus = 'unpersisted';

  await act(async () => {
    if (settlement === 'fulfilment') held.resolve(riderStatus({ can_request: 'own_ride' }));
    else held.reject(Error('status failed'));
  });

  expect({
    endSession: mockEndSession.mock.calls,
    navigation: [...mockPush.mock.calls, ...mockReplace.mock.calls],
    retry: screen.queryByRole('button', { name: 'Retry' }) !== null,
  }).toEqual({ endSession: [[mockOwner]], navigation: [], retry: false });
});
