/**
 * TAW-30 T5 red-phase contract for D2 and the shared view (plan row T5; spec 6.2 D2 button rule,
 * 7 status-authoritative D2/shared rules, 9 unchanged banners, 11.2 deviations 14/15/20, 13 Jest).
 * The screens already exist and T7 changes their behaviour: features/rides/RideDetailRoute.tsx
 * (ListRideRoute, SharedRideDetail) and features/rides/RideDetail.tsx. The requests modules below
 * are new (T6/T7); none of them exists at T5 red phase.
 *
 * Modules and exports expected:
 * - features/rides/RideDetailRoute.tsx (T7 changes; exports kept): ListRideRoute and
 *   SharedRideDetail call the TAW-29 reader (get_ride / resolve_shared_ride) and get_my_ride_status
 *   in the same refresh (7 spec-wrapped line 404) and render RideDetail status-authoritatively
 *   (F58): the layout, the banner, the live seat count, the request button and Share are decided
 *   only by is_owner, day_state, seats_left, can_request and requests; every displayed ride field —
 *   route, time, notes, the driver's name and verification badge, and car_label — is rendered from
 *   the status response's ride projection; the TAW-29 response supplies only its not-found handling,
 *   the share link and ride_viewed logging, plus the static route and time while the status loads
 *   or after it fails (7 lines 415–416). The refreshable content area carries testID
 *   'ride-detail-scroll'; its refresh event re-runs both reads (7 line 403: every screen reads the
 *   server on focus and on pull-to-refresh; focus is covered by the refresh suite).
 * - features/requests/api.ts (T6; slice-1 header): RequestsError(code, classification, messageKey)
 *   and the types RequestsApi, MyRideStatus, RequestView.
 * - features/requests/RequestsApiProvider.tsx (T6; slice-1 header): RequestsApiProvider({ api,
 *   children }); the screens read their api with useRequestsApi().
 * - features/requests/pendingAttempt.ts (T6; slice-1 header): savePendingAttempt, getPendingAttempt,
 *   clearPendingAttempts — D2 reads the store with getPendingAttempt(session.userId, rideId) to show
 *   the saved-attempt row; this suite seeds the store through the same mock module.
 * - features/requests/attemptSession.ts (T7; new): getAttemptSession(): Promise<AttemptSession | null>.
 * - Status rows are buttons whose accessible name is the row label (deviation 15, built from existing
 *   list-row components): the saved-attempt row, one row per entry of requests, the owner row, and
 *   the status Retry row. "First" for the saved-attempt row is a layout property that cannot be
 *   asserted with role queries; presence and its press target are asserted instead.
 *
 * Strings asserted (spec copy verbatim; spec-wrapped.md line cited; TAW-29 copy cited to strings.ts):
 * - "Checking your request…" (7 line 409) — the saved-attempt row, in every ride state, whatever
 *   can_request and requests say; it opens R1 (router.push({ pathname: '/ride/[id]/request',
 *   params: { id } }))
 * - "This ride is full. Sherif has no seats left on Sun 22 Nov. Other rides on the same day are
 *   listed on the Rides tab." (D4a, strings.ts 127, kept by spec 9; owner and date from the status
 *   ride) with badge "Full" (strings.ts 121), caption "No seats left" (strings.ts 123) and "See
 *   rides on Sun 22 Nov" (strings.ts 129)
 * - "This ride is no longer available. It was cancelled or has already left. Shared links always
 *   show the latest status." (D4b for cancelled/departed days, 7 line 407; strings.ts 128) with
 *   badge "Unavailable" (strings.ts 122), caption "Cancelled or departed" (strings.ts 124) and
 *   "See current rides" (strings.ts 130)
 * - "This ride isn't available right now." / "Not available" / "Not available right now" (7 line
 *   407; deviation 20 line 699) for a withdrawn day, never the cancelled-or-departed copy
 * - "Couldn't load your status. Retry" (7 line 415)
 * - "Requests · 1 · Riders · 2" (7 line 411; n = owner.pending_count, m = owner.riders_count) → R4
 *   (router.push({ pathname: '/ride/[id]/requests', params: { id } }))
 * - Row labels (7 line 412): "Request sent", "Seat confirmed", "Ride not available" ("Ride
 *   cancelled" when the day's day_state is cancelled, F101), "Ride left"; for the request states
 *   whose labels the spec leaves unnamed I bind "Request declined", "Request withdrawn", "Request
 *   expired", "Request cancelled" (Proposal labels) — each row opens router.push({ pathname:
 *   '/request/[id]', params: { id } })
 * - "The driver's pickup note is the meeting point unless you suggest another when you request." /
 *   "Suggest a pickup point when you request." (deviation 14 line 692, by the status ride's
 *   pickup_note) with the unchanged tail "The driver’s phone number, full last name, plate and
 *   community stay hidden." (strings.ts 168; deviation 14: the rest of each note is unchanged)
 * - TAW-29 available-layout copy kept: "1 seat left" / "0 seats left" (strings.ts 114; seat count =
 *   seats_left), "Request a seat" (strings.ts 118), "Share on WhatsApp" (strings.ts 174), "Phone
 *   verified" (strings.ts 109)
 * - fixture values: 'Maadi', 'New Cairo', '7:30 AM' (the static route and time while the status
 *   loads or after it fails), 'Catalogue car · Sedan' / 'Hyundai Elantra · Sedan' and 'Sherif E.' /
 *   'Ahmed M.' (status ride vs TAW-29 projection, F89)
 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ListRideRoute, SharedRideDetail } from '../../features/rides/RideDetailRoute';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RideProjection, RidesApi } from '../../features/rides/api';
// Remove the remaining disable comments when the T7 modules land.
import { RequestsError, type MyRideStatus, type RequestView, type RequestsApi } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { clearPendingAttempts, savePendingAttempt, type AttemptSession, type PendingAttemptInput } from '../../features/requests/pendingAttempt';

const mockPush = jest.fn<(href: unknown) => void>();
const mockReplace = jest.fn<(href: unknown) => void>();
jest.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ id: 'ride-1' }),
  router: { push: (href: unknown) => mockPush(href), replace: (href: unknown) => mockReplace(href), back: () => {}, canGoBack: () => false },
}));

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
  sendPendingAttempt: jest.fn(async () => ({ kind: 'none' })),
  reconcilePendingAttempt: jest.fn(async () => ({ kind: 'none' })),
}));

const person = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const listedProjection: RideProjection = {
  ride_id: 'ride-1', share_code: 'CODE1234', route_id: 'route-1', direction: 'a_to_b', from_name: 'Maadi',
  from_area: 'South', to_name: 'New Cairo', to_area: 'East', duration_minutes: 45, ride_date: '2026-11-22',
  departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z', flex_minutes: 10, seats_offered: 4,
  seats_left: 2, repeat: 'weekdays', pickup_note: 'Main gate', notes: 'Quiet ride', created_at: '2026-11-19T09:55:00Z',
  state: 'available', is_own: false, owner_display: 'Ahmed M.', owner_initials: 'AM',
  owner_member_since: 'Nov 2026', owner_phone_verified: true, car_label: 'Hyundai Elantra · Sedan',
};
const statusRide: RideProjection = {
  ...listedProjection, pickup_note: 'Gate 2', owner_display: 'Sherif E.', owner_initials: 'SE',
  owner_member_since: 'Oct 2026', car_label: 'Catalogue car · Sedan',
};
const attemptInput: PendingAttemptInput = { rideId: 'ride-1', clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null };

function riderStatus(overrides: Partial<MyRideStatus> = {}): MyRideStatus {
  return { ride: statusRide, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [], ...overrides };
}
function ownerStatus(overrides: Partial<MyRideStatus> = {}): MyRideStatus {
  return riderStatus({ is_owner: true, can_request: 'own_ride', owner: { series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', pending_count: 1, riders_count: 2 }, ...overrides });
}
function riderRequest(overrides: Partial<RequestView> = {}): RequestView {
  return { request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
    created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null, ride_id: 'ride-1',
    ride_date: '2026-11-22', pickup_text: 'Corner of 9th', message: null, client_request_id: 'key-1',
    role: 'rider', driver: person, ride: statusRide, day_state: 'available', series_id: 'series-1',
    series_repeat: 'weekdays', series_status: 'active', hold: null, cancellable: false, last_cancel_reason: null, ...overrides };
}

type DetailView = 'listed' | 'shared';
async function startDetail(view: DetailView, status: MyRideStatus | RequestsError, projection: RideProjection = listedProjection, held?: Promise<MyRideStatus>) {
  const ridesApi = {
    getRide: jest.fn(async () => projection),
    resolveSharedRide: jest.fn(async () => ({ state: projection.state, ride: projection })),
  } as unknown as RidesApi;
  const requestsApi = {
    getMyRideStatus: jest.fn(async () => { if (status instanceof RequestsError) throw status; return held ?? status; }),
    canRequest: jest.fn(async () => 'ok'),
  } as unknown as RequestsApi;
  mockReaders = requestsApi;
  const route = view === 'listed' ? <ListRideRoute /> : <SharedRideDetail code="CODE1234" />;
  const rendered = await render(<RidesApiProvider api={ridesApi}><RequestsApiProvider api={requestsApi}>{route}</RequestsApiProvider></RidesApiProvider>);
  return {
    rendered,
    getRide: jest.mocked(ridesApi.getRide),
    resolveSharedRide: jest.mocked(ridesApi.resolveSharedRide),
    getMyRideStatus: jest.mocked(requestsApi.getMyRideStatus),
    canRequest: jest.mocked(requestsApi.canRequest),
  };
}

beforeEach(() => {
  mockOwnerStatus = 'ok';
  mockEndSession.mockClear();
  mockDataClient.mockClear();
  mockGetSupabase.mockClear();
  mockPush.mockClear();
  mockReplace.mockClear();
  mockStore.clear();
  jest.mocked(savePendingAttempt).mockClear();
  jest.mocked(clearPendingAttempts).mockClear();
});
afterEach(() => { clearPendingAttempts(); });

test.each(['listed', 'shared'] as const)('7 F58 banner: a projection available against a full status renders the D4a layout from the status response only (%s view)', async view => {
  const { getRide, resolveSharedRide, getMyRideStatus } = await startDetail(view, riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable', ride: { ...statusRide, state: 'full' } }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This ride is full. Sherif has no seats left on Sun 22 Nov. Other rides on the same day are listed on the Rides tab.');
  expect(screen.getByText('Full')).toBeTruthy();
  expect(screen.getByText('No seats left')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'See rides on Sun 22 Nov' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  expect(screen.queryByText(/^\d+ seats? left$/)).toBeNull();
  expect(screen.queryByText('Ahmed M.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Share on WhatsApp' })).toBeNull();
  expect(getMyRideStatus).toHaveBeenCalledWith('ride-1');
  if (view === 'listed') expect(getRide).toHaveBeenCalledWith('ride-1', 'list');
  else expect(resolveSharedRide).toHaveBeenCalledWith('CODE1234');
});

test.each(['listed', 'shared'] as const)('7 F58 layout: a projection full against an available status renders the available layout from the status response (%s view)', async view => {
  await startDetail(view, riderStatus({ seats_left: 1, ride: { ...statusRide, seats_left: 1 } }), { ...listedProjection, state: 'full', seats_left: 0 });
  expect(await screen.findByText('1 seat left')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: 'Request a seat' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: 'Share on WhatsApp' })).toBeTruthy();
  expect(screen.getByText('Sherif E.')).toBeTruthy();
  expect(screen.getByText('Catalogue car · Sedan')).toBeTruthy();
  expect(screen.getByText('Phone verified')).toBeTruthy();
  expect(screen.queryByText('Ahmed M.')).toBeNull();
  expect(screen.queryByText('Hyundai Elantra · Sedan')).toBeNull();
  expect(screen.queryByText('Main gate')).toBeNull();
});

test('7 F58: the same disagreement pair across a pull-to-refresh in both directions', async () => {
  const full = riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable', ride: { ...statusRide, state: 'full' } });
  const open = riderStatus({ seats_left: 1, ride: { ...statusRide, seats_left: 1 } });
  const { getRide, getMyRideStatus } = await startDetail('listed', open, { ...listedProjection, state: 'full', seats_left: 0 });
  expect(await screen.findByText('1 seat left')).toBeTruthy();
  getRide.mockResolvedValue({ ...listedProjection, state: 'available', seats_left: 2 });
  getMyRideStatus.mockResolvedValue(full);
  fireEvent(screen.getByTestId('ride-detail-scroll'), 'refresh');
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('1 seat left')).toBeNull();
  getRide.mockResolvedValue({ ...listedProjection, state: 'full', seats_left: 0 });
  getMyRideStatus.mockResolvedValue(open);
  fireEvent(screen.getByTestId('ride-detail-scroll'), 'refresh');
  expect(await screen.findByText('1 seat left')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

test.each(['listed', 'shared'] as const)('7 F89: the car label and verification badge come from the status ride (%s view)', async view => {
  await startDetail(view, riderStatus({ ride: { ...statusRide, owner_phone_verified: false } }));
  expect(await screen.findByText('Catalogue car · Sedan')).toBeTruthy();
  expect(screen.queryByText('Hyundai Elantra · Sedan')).toBeNull();
  expect(screen.queryByText('Phone verified')).toBeNull();
  expect(screen.queryByText('Ahmed M.')).toBeNull();
  expect(screen.getByText('Sherif E.')).toBeTruthy();
});

test.each(['listed', 'shared'] as const)('7 F89: while the status loads the screen shows only the route and time (%s view)', async view => {
  savePendingAttempt(attemptInput, mockSession);
  const ridesApi = {
    getRide: jest.fn(async () => listedProjection),
    resolveSharedRide: jest.fn(async () => ({ state: listedProjection.state, ride: listedProjection })),
  } as unknown as RidesApi;
  const requestsApi = {
    getMyRideStatus: jest.fn(() => new Promise<MyRideStatus>(() => {})),
    canRequest: jest.fn(async () => 'ok'),
  } as unknown as RequestsApi;
  mockReaders = requestsApi;
  mockReaders = requestsApi;
  const route = view === 'listed' ? <ListRideRoute /> : <SharedRideDetail code="CODE1234" />;
  await render(<RidesApiProvider api={ridesApi}><RequestsApiProvider api={requestsApi}>{route}</RequestsApiProvider></RidesApiProvider>);
  expect((await screen.findAllByText(/Maadi/)).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/New Cairo/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/7:30 AM/).length).toBeGreaterThan(0);
  for (const absent of ['Hyundai Elantra · Sedan', 'Catalogue car · Sedan', 'Phone verified', 'Ahmed M.', 'Sherif E.', 'Request sent']) expect(screen.queryByText(absent)).toBeNull();
  expect(screen.queryByText(/^\d+ seats? left$/)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Checking your request…' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Share on WhatsApp' })).toBeNull();
});

test.each(['listed', 'shared'] as const)('7 status-load failure: static details only, with the Retry row that re-reads the status (%s view)', async view => {
  const { getMyRideStatus } = await startDetail(view, new RequestsError('uncertain', 'uncertain', 'requests.errors.uncertain'));
  expect((await screen.findAllByText(/Maadi/)).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/New Cairo/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/7:30 AM/).length).toBeGreaterThan(0);
  for (const absent of ['Hyundai Elantra · Sedan', 'Catalogue car · Sedan', 'Phone verified', 'Ahmed M.', 'Sherif E.']) expect(screen.queryByText(absent)).toBeNull();
  expect(screen.queryByText(/^\d+ seats? left$/)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Share on WhatsApp' })).toBeNull();
  const retry = await screen.findByRole('button', { name: "Couldn't load your status. Retry" });
  getMyRideStatus.mockResolvedValue(riderStatus());
  await fireEvent.press(retry);
  await waitFor(() => expect(getMyRideStatus).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('2 seats left')).toBeTruthy();
  expect(screen.queryByRole('button', { name: "Couldn't load your status. Retry" })).toBeNull();
});

test.each(['listed', 'shared'] as const)('7 status-load failure: profile_incomplete routes to onboarding (%s view)', async view => {
  await startDetail(view, new RequestsError('profile_incomplete', 'rejected', 'requests.errors.profile_incomplete'));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(onboarding)'));
});

test.each([['cancelled', 'listed'], ['departed', 'listed'], ['cancelled', 'shared'], ['departed', 'shared']] as const)('7 banner: a %s day on the %s view keeps the TAW-29 D4b copy', async (dayState, view) => {
  await startDetail(view, riderStatus({ day_state: dayState, can_request: 'ride_unavailable', ride: { ...statusRide, state: dayState } }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This ride is no longer available. It was cancelled or has already left. Shared links always show the latest status.');
  expect(screen.getByText('Unavailable')).toBeTruthy();
  expect(screen.getByText('Cancelled or departed')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'See current rides' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
});

test.each(['listed', 'shared'] as const)('7 banner F100: a withdrawn day shows the not-available D4b copy and the unavailable-hold status row (%s view)', async view => {
  const request = riderRequest({ state: 'accepted', decided_at: '2026-11-21T19:00:00Z', hold: { state: 'unavailable', by: null, cancelled_at: null }, day_state: 'withdrawn' });
  await startDetail(view, riderStatus({ day_state: 'withdrawn', can_request: 'ride_unavailable', requests: [request], ride: { ...statusRide, state: 'withdrawn' } }));
  expect(await screen.findByRole('alert')).toHaveTextContent("This ride isn't available right now.");
  expect(screen.getByText('Not available')).toBeTruthy();
  expect(screen.getByText('Not available right now')).toBeTruthy();
  expect(screen.queryByText('Cancelled or departed')).toBeNull();
  expect(screen.queryByText(/cancelled or has already left/)).toBeNull();
  const row = screen.getByRole('button', { name: 'Ride not available' });
  await fireEvent.press(row);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
});

test.each([
  ['available', 'pending', null, 'Request sent'],
  ['full', 'pending', null, 'Request sent'],
  ['available', 'accepted', 'confirmed', 'Seat confirmed'],
  ['cancelled', 'accepted', 'unavailable', 'Ride cancelled'],
  ['departed', 'accepted', 'departed', 'Ride left'],
  ['available', 'declined', null, 'Request declined'],
  ['available', 'withdrawn', null, 'Request withdrawn'],
  ['available', 'expired', null, 'Request expired'],
  ['available', 'cancelled', null, 'Request cancelled'],
] as const)('7 status rows F84: a %s day with a %s request (hold %s) shows the row "%s" opening the request detail', async (dayState, state, holdState, label) => {
  const hold = holdState === null ? null : { state: holdState, by: null, cancelled_at: null };
  const open = state === 'pending' || state === 'accepted';
  const request = riderRequest({
    state, hold, day_state: dayState,
    ...(state === 'accepted' ? { decided_at: '2026-11-21T19:00:00Z' } : {}),
    ...(state === 'declined' ? { closed_by_side: 'owner', decided_at: '2026-11-21T19:00:00Z', closed_at: '2026-11-21T19:00:00Z' } : {}),
    ...(state === 'withdrawn' ? { closed_by_side: 'rider', closed_at: '2026-11-21T19:00:00Z' } : {}),
    ...(state === 'expired' ? { expired_cause: 'departed', closed_by_side: 'system', closed_at: '2026-11-22T05:30:00Z' } : {}),
    ...(state === 'cancelled' ? { closed_by_side: 'rider', decided_at: '2026-11-21T19:00:00Z', closed_at: '2026-11-22T09:00:00Z' } : {}),
  });
  const status = riderStatus({
    day_state: dayState,
    seats_left: dayState === 'full' ? 0 : 2,
    can_request: dayState === 'available' ? (open ? 'already_requested' : 'ok') : 'ride_unavailable',
    requests: [request],
    ride: { ...statusRide, state: dayState },
  });
  await startDetail('listed', status);
  const row = await screen.findByRole('button', { name: label });
  expect(row).toHaveStyle({ minHeight: 44, alignItems: 'center' });
  if (holdState === 'confirmed') {
    expect(screen.getByTestId('confirmed-status-card')).toHaveStyle({
      paddingTop: 4, paddingBottom: 4,
    });
  }
  await fireEvent.press(row);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
});

test('7: one status row per entry of requests', async () => {
  await startDetail('listed', riderStatus({ can_request: 'already_requested', requests: [riderRequest(), riderRequest({ request_id: 'req-0', client_request_id: 'key-0', state: 'declined', closed_by_side: 'owner', decided_at: '2026-11-21T19:00:00Z', closed_at: '2026-11-21T19:00:00Z' })] }));
  expect(await screen.findByRole('button', { name: 'Request sent' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Request declined' })).toBeTruthy();
});

test('7: the request button is independent of the status rows (a withdrawn request still allows requesting again)', async () => {
  await startDetail('listed', riderStatus({ requests: [riderRequest({ state: 'withdrawn', closed_by_side: 'rider', closed_at: '2026-11-21T19:00:00Z' })] }));
  expect(await screen.findByRole('button', { name: 'Request a seat' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: 'Request withdrawn' })).toBeTruthy();
});

test.each(['ok', 'phone_unverified', 'already_declined'] as const)('6.2 D2 button: can_request %s keeps the request button shown and tappable', async gate => {
  await startDetail('listed', riderStatus({ can_request: gate }));
  expect(await screen.findByRole('button', { name: 'Request a seat' })).not.toBeDisabled();
});

test('6.2 D2 button: no request button for already_requested, the owner or a non-available day', async () => {
  let current = await startDetail('listed', riderStatus({ can_request: 'already_requested', requests: [riderRequest()] }));
  expect(await screen.findByRole('button', { name: 'Request sent' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  await current.rendered.unmount();
  current = await startDetail('listed', ownerStatus());
  expect(await screen.findByText('Requests · 1 · Riders · 2')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  await current.rendered.unmount();
  current = await startDetail('listed', riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable', ride: { ...statusRide, state: 'full' } }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  await current.rendered.unmount();
});

test('6.2 D2 button: a request-button tap with an unsettled attempt opens R1 without calling can_request', async () => {
  savePendingAttempt(attemptInput, mockSession);
  const { canRequest } = await startDetail('listed', riderStatus());
  const button = await screen.findByRole('button', { name: 'Request a seat' });
  expect(screen.getByRole('button', { name: 'Checking your request…' })).toBeTruthy();
  await fireEvent.press(button);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/ride/[id]/request', params: { id: 'ride-1', clientRequestId: 'key-1' } });
  expect(canRequest).not.toHaveBeenCalled();
});

const dayStates = ['available', 'full', 'cancelled', 'departed', 'withdrawn'] as const;
const viewStateTable = (['listed', 'shared'] as const).flatMap(view => dayStates.map(dayState => [view, dayState] as const));
test.each(viewStateTable)('7 F64: the saved-attempt row shows in every ride state, whatever can_request and requests say (%s view, %s)', async (view, dayState) => {
  savePendingAttempt(attemptInput, mockSession);
  await startDetail(view, riderStatus({
    day_state: dayState,
    seats_left: dayState === 'full' ? 0 : 2,
    can_request: dayState === 'available' ? 'already_requested' : 'ride_unavailable',
    requests: dayState === 'available' ? [riderRequest()] : [],
    ride: { ...statusRide, state: dayState },
  }));
  const row = await screen.findByRole('button', { name: 'Checking your request…' });
  if (dayState === 'available') expect(screen.getByRole('button', { name: 'Request sent' })).toBeTruthy();
  await fireEvent.press(row);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/ride/[id]/request', params: { id: 'ride-1', clientRequestId: 'key-1' } });
});

test('7 F64 / 13: with the ride now full and a newer request on the ride, the saved-attempt row still shows with the status row and no D4a', async () => {
  savePendingAttempt(attemptInput, mockSession);
  await startDetail('listed', riderStatus({ day_state: 'full', seats_left: 0, can_request: 'ride_unavailable', requests: [riderRequest({ request_id: 'req-2', client_request_id: 'key-2' })], ride: { ...statusRide, state: 'full' } }));
  expect(await screen.findByRole('button', { name: 'Checking your request…' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Request sent' })).toBeTruthy();
  expect(screen.getByText('0 seats left')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
});

test('7 F64: the saved-attempt row disappears once the attempt is settled', async () => {
  savePendingAttempt(attemptInput, mockSession);
  const first = await startDetail('listed', riderStatus());
  expect(await screen.findByRole('button', { name: 'Checking your request…' })).toBeTruthy();
  await first.rendered.unmount();
  clearPendingAttempts();
  await startDetail('listed', riderStatus());
  expect(await screen.findByText('2 seats left')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Checking your request…' })).toBeNull();
});

test.each(['listed', 'shared'] as const)('11.2 dev 14: the privacy note follows the status ride pickup note (%s view)', async view => {
  await startDetail(view, riderStatus());
  expect(await screen.findByText(/The driver's pickup note is the meeting point unless you suggest another when you request\./)).toBeTruthy();
  expect(screen.getByText(/The driver’s phone number, full last name, plate and community stay hidden\./)).toBeTruthy();
  expect(screen.queryByText(/Agree the pickup point and time in Tawsila chat after the driver accepts\./)).toBeNull();
});

test.each(['listed', 'shared'] as const)('11.2 dev 14 / F90: a null pickup note swaps the privacy note (%s view)', async view => {
  await startDetail(view, riderStatus({ ride: { ...statusRide, pickup_note: null } }));
  expect(await screen.findByText(/Suggest a pickup point when you request\./)).toBeTruthy();
  expect(screen.queryByText(/The driver's pickup note is the meeting point/)).toBeNull();
  expect(screen.getByText(/The driver’s phone number, full last name, plate and community stay hidden\./)).toBeTruthy();
});

const privacyRemainder = 'The driver’s phone number, full last name, plate and community stay hidden. Any cost is agreed privately between you. Tawsila doesn’t set or collect fares.';

test.each([
  ['listed', 'pending', null],
  ['listed', 'accepted', 'Gate 2'],
  ['shared', 'pending', 'Gate 2'],
  ['shared', 'accepted', null],
] as const)('S4 R-20 %s view omits only the pickup sentence for a %s request with pickup note %s', async (view, state, pickupNote) => {
  const request = riderRequest({ state, hold: state === 'accepted'
    ? { state: 'confirmed', by: null, cancelled_at: null } : null });
  await startDetail(view, riderStatus({
    can_request: 'already_requested', requests: [request], ride: { ...statusRide, pickup_note: pickupNote },
  }));
  expect(await screen.findByText(privacyRemainder)).toBeTruthy();
  expect(screen.queryByText(/when you request\./)).toBeNull();
});

test.each(['listed', 'shared'] as const)('S4 R-20 %s view keeps the pickup sentence for a rider whose request closed', async view => {
  await startDetail(view, riderStatus({ requests: [riderRequest({ state: 'withdrawn', closed_by_side: 'rider' })] }));
  expect(await screen.findByText(`The driver's pickup note is the meeting point unless you suggest another when you request. ${privacyRemainder}`)).toBeTruthy();
});

test.each(['listed', 'shared'] as const)('7 owner row: Requests · n · Riders · m opens R4 with the status owner counts (%s view)', async view => {
  await startDetail(view, ownerStatus());
  const row = await screen.findByRole('button', { name: 'Requests · 1 · Riders · 2' });
  expect(screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
  expect(screen.queryByText(/community stay hidden/)).toBeNull();
  await fireEvent.press(row);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/ride/[id]/requests', params: { id: 'ride-1' } });
});

test.each(dayStates)('7 owner row in every ride state, with no D4a for the owner on a full day (%s)', async dayState => {
  await startDetail('listed', ownerStatus({ day_state: dayState, seats_left: dayState === 'full' ? 0 : 2, ride: { ...statusRide, state: dayState } }));
  expect(await screen.findByText('Requests · 1 · Riders · 2')).toBeTruthy();
  if (dayState === 'full') expect(screen.queryByRole('alert')).toBeNull();
});

test.each(['loss', 'replacement'] as const)('T7 retained ride-detail Resume is inert after %s', async change => {
  savePendingAttempt(attemptInput, mockSession);
  const { canRequest } = await startDetail('listed', riderStatus());
  const button = await screen.findByRole('button', { name: 'Checking your request…' });
  const resume = button.props.onClick ?? button.props.onPress;
  if (change === 'loss') mockOwnerStatus = 'stale';
  else savePendingAttempt({ ...attemptInput, clientRequestId: 'key-2' }, mockSession);

  await act(async () => { resume(); });

  expect(mockPush).not.toHaveBeenCalled();
  expect(canRequest).not.toHaveBeenCalled();
});

test('PG6 ride-detail gate and status use the originating owner client', async () => {
  const { canRequest } = await startDetail('listed', riderStatus());
  await fireEvent.press(await screen.findByRole('button', { name: 'Request a seat' }));
  expect(canRequest).toHaveBeenCalledTimes(1);
  expect(mockDataClient.mock.calls).toEqual([[mockOwner], [mockOwner]]);
  expect(mockGetSupabase).not.toHaveBeenCalled();
});

function holdRead<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

test.each(['fulfilment', 'rejection'] as const)('PG6 held gate %s ends the unpersisted owner and publishes nothing', async settlement => {
  const { canRequest } = await startDetail('listed', riderStatus());
  const held = holdRead<'phone_unverified'>();
  canRequest.mockReturnValueOnce(held.promise);
  await fireEvent.press(await screen.findByRole('button', { name: 'Request a seat' }));
  expect(canRequest).toHaveBeenCalledTimes(1);
  mockOwnerStatus = 'unpersisted';

  await act(async () => {
    if (settlement === 'fulfilment') held.resolve('phone_unverified');
    else held.reject(Error('gate failed'));
  });

  expect({ endSession: mockEndSession.mock.calls.length,
    requested: screen.queryByRole('button', { name: 'Request a seat' }) !== null,
    retry: screen.queryByRole('button', { name: 'Try again' }) !== null }).toEqual({
    endSession: 1, requested: true, retry: false,
  });
  expect(mockEndSession).toHaveBeenCalledWith(mockOwner);
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});

test.each(['fulfilment', 'rejection'] as const)('PG6 held status %s ends the unpersisted owner and publishes nothing', async settlement => {
  const held = holdRead<MyRideStatus>();
  const { getMyRideStatus } = await startDetail('listed', riderStatus(), listedProjection, held.promise);
  expect(getMyRideStatus).toHaveBeenCalledTimes(1);
  mockOwnerStatus = 'unpersisted';

  await act(async () => {
    if (settlement === 'fulfilment') held.resolve(riderStatus());
    else held.reject(Error('status failed'));
  });

  expect({ endSession: mockEndSession.mock.calls.length,
    requested: screen.queryByRole('button', { name: 'Request a seat' }) !== null,
    retry: screen.queryByRole('button', { name: 'Try again' }) !== null }).toEqual({
    endSession: 1, requested: false, retry: false,
  });
  expect(mockEndSession).toHaveBeenCalledWith(mockOwner);
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});
