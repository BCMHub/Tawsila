/**
 * TAW-30 T5 red-phase contract for R3 and the series entry to R9.
 *
 * Modules and exports expected:
 * - features/requests/TripsScreen.tsx (T7): TripsScreen(), rendered by the thin
 *   app/(tabs)/trips.tsx route. The list has testID "trips-list" for refresh and endReached,
 *   each pressable row exposes its item_key as testID, and the Next card has testID "trips-next".
 *   The list or its header renders saved attempts ahead of server trip rows (7 F64).
 * - features/requests/api.ts (T6): createRequestsApi, RequestsApi, RequestsClient, TripsResult,
 *   MySeriesResult, RequestTab, RequestView, CancelMyRideInput, CancelMyRideResult (slice 1).
 *   Pass-through wire fields on reads; listMyTrips takes
 *   an after: { sortAt, itemKey } cursor and maps it to the two RPC arguments.
 * - features/requests/RequestsApiProvider.tsx (T6): RequestsApiProvider({ api, children }),
 *   useRequestsApi(). features/rides/api.ts: RideProjection (existing).
 * - features/requests/pendingAttempt.ts (T6): savePendingAttempt, clearPendingAttempts,
 *   AttemptSession, PendingAttemptInput (slice 1). R3 needs enumeration even when an attempt's
 *   ride has no server row; listPendingAttempts(userId) returns that user's PendingAttempt[]
 *   as an additive export. features/requests/attemptSession.ts (T7): getAttemptSession (slice 2).
 * - expo-router: useFocusEffect and router.push/replace/back/canGoBack (mocked). The R9 sheet
 *   exposes testID "cancel-sheet" and its final action testID "cancel-sheet-submit".
 *
 * Strings asserted (line numbers refer to spec-wrapped.md):
 * - "Upcoming", "Past" (11.1 line 657); "Checking your request…" (7 lines 409–410).
 * - "New Cairo" (fixture destination of the Next ride card, 11.1 line 657).
 * - "Request sent", "Seat confirmed", "Ride not available", "Ride cancelled", "Ride left"
 *   (7 lines 412–413); "Request declined", "Request withdrawn", "Request expired",
 *   "Request cancelled" (R-13, provisional labels for the unnamed states on those lines).
 * - "Your weekday rides", "Maadi → New Cairo · Weekdays · 7:30 AM",
 *   "0 riders on upcoming days", "2 riders on upcoming days", "Stop or cancel days"
 *   (11.2 line 695, with the series reader's route, formatted time and riders_upcoming).
 * - "Choose days", "All rides" and absent "this day" (case-insensitive for "this day",
 *   11.1 lines 668–669); "Change of plans" for change_of_plans (reason code in 3.3
 *   line 123; its English label is left to the approved sheet in 11.1 line 669).
 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, userEvent, waitFor, within } from '@testing-library/react-native';
import { useColorScheme } from 'react-native';
import type { RideProjection } from '../../features/rides/api';
import { TripsScreen } from '../../features/requests/TripsScreen';
import { createRequestsApi, type CancelMyRideInput, type CancelMyRideResult, type MySeriesResult, type RequestsApi, type RequestsClient, type RequestTab, type RequestView, type TripsResult } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { clearPendingAttempts, savePendingAttempt, type AttemptSession, type PendingAttemptInput } from '../../features/requests/pendingAttempt';
import { dark, light } from '../../theme';
import { WithSafeArea } from './withSafeArea';

type FocusEffect = () => void | (() => void);
let mockFocus: FocusEffect | undefined;
const mockPush = jest.fn<(href: unknown) => void>();

jest.mock('expo-router', () => ({
  useFocusEffect: (effect: FocusEffect) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(() => {
      mockFocus = effect;
      return effect();
    }, [effect]);
  },
  router: { push: (href: unknown) => mockPush(href), replace: () => {}, back: () => {}, canGoBack: () => false },
}));

const mockOwner = Object.freeze({});
let mockOwnerStatus = 'ok';
const mockSession: AttemptSession = { userId: 'user-a', owner: mockOwner };
const mockStore = new Map<string, PendingAttemptInput & AttemptSession>();
// Register the mocks in the red phase so Jest can report the missing screen import.
jest.mock('../../features/requests/attemptSession', () => ({
  checkSeatOwner: () => mockOwnerStatus,
  getAttemptSession: async () => mockSession,
}), { virtual: true });
jest.mock('../../features/requests/pendingAttempt', () => ({
  savePendingAttempt: (input: PendingAttemptInput, session: AttemptSession) => {
    mockStore.set(`${session.userId}:${input.rideId}`, { ...input, ...session });
  },
  listPendingAttempts: (session: AttemptSession) => [...mockStore.values()].filter(attempt =>
    attempt.userId === session.userId && attempt.owner === session.owner),
  getPendingAttempt: (session: AttemptSession, rideId: string) => mockStore.get(`${session.userId}:${rideId}`) ?? null,
  clearPendingAttempts: () => { mockStore.clear(); },
}), { virtual: true });

const driver = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: driver.display, owner_initials: driver.initials, owner_member_since: driver.member_since,
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};

function riderRequest(overrides: Partial<RequestView> = {}): RequestView {
  return {
    request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
    created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null, ride_id: ride.ride_id,
    ride_date: ride.ride_date, pickup_text: null, message: null, client_request_id: 'key-1',
    role: 'rider', driver, ride, day_state: 'available', series_id: 'series-1',
    series_repeat: 'weekdays', series_status: 'active', hold: null, cancellable: false,
    last_cancel_reason: null, ...overrides,
  };
}

function trip(request = riderRequest()) {
  return { type: 'trip' as const, item_key: `trip:${request.request_id}`, sort_at: request.ride.departs_at, request };
}

function drive(dayState: RideProjection['state'] = 'available') {
  // Separate tables can use the same id. The "drive:" prefix keeps this row distinct from trip:req-1.
  const ownRide = { ...ride, ride_id: 'req-1', is_own: true, seats_left: dayState === 'full' ? 0 : 2 };
  return {
    type: 'drive' as const, item_key: `drive:${ownRide.ride_id}`, sort_at: ownRide.departs_at,
    ride: ownRide, series_id: 'own-series', day_state: dayState, seats_taken: dayState === 'full' ? 4 : 2,
    seats_offered: 4, pending_count: dayState === 'available' || dayState === 'full' ? 1 : 0,
  };
}

const confirmed = riderRequest({
  state: 'accepted', decided_at: '2026-11-21T19:00:00Z',
  hold: { state: 'confirmed', by: null, cancelled_at: null }, cancellable: true,
});
const withdrawnDay = riderRequest({
  ...confirmed, day_state: 'withdrawn', hold: { state: 'unavailable', by: null, cancelled_at: null },
});
const cancelledDay = riderRequest({ ...withdrawnDay, day_state: 'cancelled', cancellable: false, series_status: 'cancelled' });
const departed = riderRequest({
  ...confirmed, day_state: 'departed', hold: { state: 'departed', by: null, cancelled_at: null }, cancellable: false,
});
const declined = riderRequest({
  state: 'declined', decided_at: '2026-11-21T19:00:00Z', closed_at: '2026-11-21T19:00:00Z', closed_by_side: 'owner',
});
const withdrawn = riderRequest({ state: 'withdrawn', closed_at: '2026-11-21T19:00:00Z', closed_by_side: 'rider' });
const expired = riderRequest({
  state: 'expired', expired_cause: 'departed', closed_at: ride.departs_at, closed_by_side: 'system', day_state: 'departed',
});
const cancelled = riderRequest({
  ...confirmed, state: 'cancelled', closed_at: '2026-11-21T20:00:00Z', closed_by_side: 'rider', cancellable: false,
  hold: { state: 'cancelled', by: 'rider', cancelled_at: '2026-11-21T20:00:00Z' },
});

function page(items: TripsResult['items'] = [], next: TripsResult['next'] = null): TripsResult {
  return { items, next_cursor: null, next };
}

function fixture(upcoming = page(), past = page(), series: MySeriesResult = { series: [] }) {
  const listMyTrips = jest.fn(async ({ tab }: { tab: RequestTab }): Promise<TripsResult> => tab === 'upcoming' ? upcoming : past);
  const listMySeries = jest.fn(async (): Promise<MySeriesResult> => series);
  const cancelMyRide = jest.fn<(input: CancelMyRideInput) => Promise<CancelMyRideResult>>();
  const api = { listMyTrips, listMySeries, cancelMyRide };
  return {
    ...api,
    start: (overrides: Partial<RequestsApi> = {}) => render(
      <RequestsApiProvider api={{ ...api, ...overrides } as unknown as RequestsApi}><TripsScreen /></RequestsApiProvider>,
      { wrapper: WithSafeArea },
    ),
  };
}

beforeEach(() => {
  mockOwnerStatus = 'ok';
  mockPush.mockClear();
  mockFocus = undefined;
  clearPendingAttempts();
});

afterEach(() => {
  clearPendingAttempts();
});

test.each(['Upcoming', 'Past'] as const)('5.7 F69 R3 %s renders rider and driver items with separate item keys and destinations', async tab => {
  const upcoming = page([drive(), trip()]);
  const past = page([trip(departed), drive('departed')]);
  await fixture(upcoming, past).start();
  if (tab === 'Past') await fireEvent.press(screen.getByRole('button', { name: 'Past' }));

  await fireEvent.press(await screen.findByTestId('trip:req-1'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
  await fireEvent.press(screen.getByTestId('drive:req-1'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ride/[id]/requests', params: { id: 'req-1' } });
});

test('5.7 F69 paging sends both RPC cursor fields and retains distinct requests for the same ride and sort_at', async () => {
  const earlier = trip(riderRequest({ ...cancelled, request_id: 'req-0', client_request_id: 'key-0' }));
  const later = trip();
  const cursor = { sort_at: earlier.sort_at, item_key: earlier.item_key };
  const first: TripsResult = { ...page([earlier]), next_cursor: cursor };
  const second = page([later]);
  const rpc = jest.fn(async (name: string, args?: Record<string, unknown>) => {
    if (name !== 'list_my_trips') throw new Error('Unexpected trips RPC');
    return { data: args?.p_after_key == null ? first : second, error: null, status: 200 };
  });
  const client: RequestsClient = { rpc };
  const { listMyTrips } = createRequestsApi(client);
  await fixture().start({ listMyTrips });
  await screen.findByRole('button', { name: 'Request cancelled' });

  await fireEvent(screen.getByTestId('trips-list'), 'endReached');
  await screen.findByRole('button', { name: 'Request sent' });
  expect(rpc).toHaveBeenNthCalledWith(1, 'list_my_trips', expect.objectContaining({
    p_tab: 'upcoming', p_after_sort_at: null, p_after_key: null,
  }));
  expect(rpc).toHaveBeenNthCalledWith(2, 'list_my_trips', expect.objectContaining({
    p_tab: 'upcoming', p_after_sort_at: cursor.sort_at, p_after_key: cursor.item_key,
  }));
  await fireEvent.press(screen.getByTestId('trip:req-0'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: 'req-0' } });
  await fireEvent.press(screen.getByTestId('trip:req-1'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });

  await fireEvent(screen.getByTestId('trips-list'), 'endReached');
  expect(rpc).toHaveBeenCalledTimes(2);
});

const nextCases: { label: string; item: NonNullable<TripsResult['next']> }[] = [
  { label: 'confirmed seat', item: trip(confirmed) },
  { label: 'available drive', item: drive() },
  { label: 'full drive', item: drive('full') },
];

test.each(nextCases)('5.7 F40 / 7 Next renders a $label from the server even when it is off-page', async ({ item }) => {
  const otherRide = {
    ...ride, ride_id: 'other-ride', route_id: 'other-route', to_name: 'Nasr City',
    departs_at: '2026-11-22T05:00:00Z', departure_time: '07:00',
  };
  const other = trip(riderRequest({
    request_id: 'req-0', client_request_id: 'key-0', ride_id: otherRide.ride_id, ride: otherRide,
    series_id: 'other-series',
  }));
  await fixture({ ...page([other], item), next_cursor: { sort_at: other.sort_at, item_key: other.item_key } }, page([trip(departed)])).start();
  const next = await screen.findByTestId('trips-next');
  expect(next).toHaveTextContent(/New Cairo/);
  expect(next).not.toHaveTextContent(/Nasr City/);

  await fireEvent.press(screen.getByRole('button', { name: 'Past' }));
  await screen.findByRole('button', { name: 'Ride left' });
  expect(screen.queryByTestId('trips-next')).toBeNull();
});

test('S4 R3 shows the confirmed seat with its pickup preference, without repeating its item key', async () => {
  const next = trip({ ...confirmed, pickup_text: 'East gate' });
  const other = trip(riderRequest({ ...cancelled, request_id: 'req-0' }));
  await fixture(page([next, other], next)).start();

  const hero = within(await screen.findByTestId('trips-next'));
  expect(hero.getByRole('header', { name: 'NEXT RIDE' })).toBeTruthy();
  expect(hero.getByText('Confirmed')).toBeTruthy();
  expect(hero.getByText('Maadi → New Cairo')).toBeTruthy();
  expect(hero.getByText('Sun 22 Nov · 7:30 AM · Sherif E.')).toBeTruthy();
  expect(hero.getByText('Pickup · East gate')).toBeTruthy();
  expect(hero.getByRole('button', { name: 'Message Sherif' })).toBeDisabled();
  expect(hero.getByText('Chat is coming soon')).toBeTruthy();
  expect(screen.queryByTestId(next.item_key)).toBeNull();
  expect(screen.getByTestId(other.item_key)).toBeTruthy();
  await fireEvent.press(hero.getByText('View ride'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
});

test('S4 R3 loads a page after a hero-only first page and hides the hero key across pages', async () => {
  const next = drive('full');
  const cursor = { sort_at: next.sort_at, item_key: next.item_key };
  const upcoming = { ...page([next], next), next_cursor: cursor };
  const listMyTrips = jest.fn(async ({ after }: Parameters<RequestsApi['listMyTrips']>[0]) =>
    after ? page([trip()], next) : upcoming);
  await fixture().start({ listMyTrips });

  const hero = within(await screen.findByTestId('trips-next'));
  expect(hero.getByText('Driving')).toBeTruthy();
  expect(hero.getByText('Sun 22 Nov · 7:30 AM · 4 of 4 seats filled')).toBeTruthy();
  expect(hero.getByText('Pickup · Gate 2')).toBeTruthy();
  expect(hero.queryByText(/^Message /)).toBeNull();
  await fireEvent.press(hero.getByText('View ride'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ride/[id]/requests', params: { id: 'req-1' } });

  await fireEvent(screen.getByTestId('trips-list'), 'endReached');
  expect(await screen.findByTestId('trip:req-1')).toBeTruthy();
  expect(screen.queryByTestId(next.item_key)).toBeNull();
  expect(listMyTrips).toHaveBeenLastCalledWith({
    tab: 'upcoming', after: { sortAt: cursor.sort_at, itemKey: cursor.item_key },
  });
});

test('S4 R3 shows a next seat without a pickup row when neither pickup field exists', async () => {
  const next = trip({ ...confirmed, ride: { ...ride, pickup_note: null } });
  await fixture(page([next], next)).start();
  const hero = within(await screen.findByTestId('trips-next'));
  expect(hero.queryByText(/^Pickup/)).toBeNull();
  expect(screen.queryByTestId(next.item_key)).toBeNull();
});

test.each([['light', light], ['dark', dark]] as const)('S4 R3 uses the %s brand tokens for the hero', async (scheme, theme) => {
  await jest.mocked(useColorScheme).withImplementation(() => scheme, async () => {
    const next = trip(confirmed);
    await fixture(page([next], next)).start();
    const hero = await screen.findByTestId('trips-next');
    expect(hero).toHaveStyle({ backgroundColor: theme['brand/primary'] });
    expect(within(hero).getByText('Maadi → New Cairo')).toHaveStyle({ color: theme['brand/on-primary'] });
  });
});

test('S4 R3 trip cards show the destination, schedule, pill and footer', async () => {
  const own = drive();
  const noRequests = { ...own, item_key: 'drive:other', pending_count: 0 };
  await fixture(page([trip(), own, noRequests]), page([trip(departed)])).start();

  expect(await screen.findByRole('header', { name: 'Requests and rides' })).toBeTruthy();
  const pending = within(screen.getByTestId('trip:req-1'));
  for (const text of ['SE', 'To New Cairo', 'Sun 22 Nov · 7:30 AM', 'Pending', 'Waiting for Sherif to reply']) {
    expect(pending.getByText(text)).toBeTruthy();
  }
  const driving = within(screen.getByTestId(own.item_key));
  expect(driving.getByText('SE')).toBeTruthy();
  expect(driving.getByText('Driving')).toBeTruthy();
  expect(driving.getByText('2 of 4 seats filled · 1 request')).toBeTruthy();
  const quiet = within(screen.getByTestId(noRequests.item_key));
  expect(quiet.getByText('2 of 4 seats filled')).toBeTruthy();
  expect(quiet.queryByText(/· 0 requests/)).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Past' }));
  const past = within(await screen.findByTestId('trip:req-1'));
  expect(past.getByText('To New Cairo')).toBeTruthy();
  expect(past.getAllByText('Ride left')).toHaveLength(1);
});

test('R3 shows Request declined once on the closed trip row', async () => {
  await fixture(page(), page([trip(declined)])).start();
  await fireEvent.press(screen.getByRole('button', { name: 'Past' }));

  const row = within(await screen.findByTestId('trip:req-1'));
  expect(row.getAllByText('Request declined')).toHaveLength(1);
});

test.each([
  { label: 'pending request', item: trip() },
  { label: 'seat on a withdrawn day', item: trip(withdrawnDay) },
  { label: 'seat on a cancelled day', item: trip(cancelledDay) },
  { label: 'declined request', item: trip(declined) },
  { label: 'cancelled drive', item: drive('cancelled') },
  { label: 'withdrawn drive', item: drive('withdrawn') },
])('5.7 F40 / 7 Next stays hidden for a $label', async ({ item }) => {
  await fixture(page([item])).start();
  await screen.findByTestId(item.item_key);
  expect(screen.queryByTestId('trips-next')).toBeNull();
});

test.each([
  { tab: 'Upcoming', label: 'Request sent', request: riderRequest() },
  { tab: 'Upcoming', label: 'Seat confirmed', request: confirmed },
  { tab: 'Upcoming', label: 'Ride not available', request: withdrawnDay },
  { tab: 'Upcoming', label: 'Ride cancelled', request: cancelledDay },
  { tab: 'Past', label: 'Ride cancelled', request: cancelledDay },
  { tab: 'Past', label: 'Ride left', request: departed },
  { tab: 'Upcoming', label: 'Request declined', request: declined },
  { tab: 'Upcoming', label: 'Request withdrawn', request: withdrawn },
  { tab: 'Past', label: 'Request expired', request: expired },
  { tab: 'Upcoming', label: 'Request cancelled', request: cancelled },
])('7 F84/F101 / R-13 $tab labels the row "$label" and opens the request', async ({ tab, label, request }) => {
  const items = tab === 'Upcoming' ? page([trip(request)]) : page();
  const history = tab === 'Past' ? page([trip(request)]) : page();
  await fixture(items, history).start();
  if (tab === 'Past') await fireEvent.press(screen.getByRole('button', { name: 'Past' }));

  await fireEvent.press(await screen.findByRole('button', { name: label }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: request.request_id } });
});

test('7 F64 shows every signed-in saved attempt first in Upcoming, including a ride absent from the reader', async () => {
  const attempt: PendingAttemptInput = { rideId: ride.ride_id, clientRequestId: 'old-key', seats: 2, pickupText: null, message: null };
  savePendingAttempt(attempt, mockSession);
  savePendingAttempt({ ...attempt, rideId: 'ride-2', clientRequestId: 'key-2' }, mockSession);
  savePendingAttempt({ ...attempt, rideId: 'foreign-ride', clientRequestId: 'foreign-key' }, { userId: 'user-b', owner: Object.freeze({}) });
  const newer = riderRequest({ request_id: 'new-req', client_request_id: 'new-key', day_state: 'full' });
  await fixture(page([trip(newer)]), page([trip(departed)])).start();
  await screen.findByRole('button', { name: 'Request sent' });

  const rows = within(screen.getByTestId('trips-list'));
  const attempts = rows.getAllByRole('button', { name: 'Checking your request…' });
  expect(attempts).toHaveLength(2);
  const buttons = rows.getAllByRole('button');
  expect(buttons.indexOf(attempts[1])).toBeLessThan(buttons.indexOf(rows.getByRole('button', { name: 'Request sent' })));
  for (const row of attempts) await fireEvent.press(row);
  expect(mockPush.mock.calls).toEqual(expect.arrayContaining([
    [{ pathname: '/ride/[id]/request', params: { id: 'ride-1', clientRequestId: 'old-key' } }],
    [{ pathname: '/ride/[id]/request', params: { id: 'ride-2', clientRequestId: 'key-2' } }],
  ]));

  // An attempt can settle in R1 while Trips is away.
  mockStore.delete(`${mockSession.userId}:ride-1`);
  await userEvent.setup().pullToRefresh(screen.getByTestId('trips-list'));
  await fireEvent.press(await screen.findByRole('button', { name: 'Checking your request…' }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ride/[id]/request', params: { id: 'ride-2', clientRequestId: 'key-2' } });

  await fireEvent.press(screen.getByRole('button', { name: 'Past' }));
  await screen.findByRole('button', { name: 'Ride left' });
  expect(screen.queryByRole('button', { name: 'Checking your request…' })).toBeNull();
});

const series: MySeriesResult['series'][number] = {
  series_id: 'own-series', repeat: 'weekdays', status: 'active', from_name: 'Maadi', to_name: 'New Cairo',
  direction: 'a_to_b', departure_time: '07:30', first_date: '2026-11-22', seats_offered: 4,
  riders_upcoming: 0, next_ride_id: null, cancellable_days: [],
};

test('5.7 F62 / 11.1 R3 opens the zero-day series sheet with All rides as its only scope', async () => {
  const f = fixture(page(), page(), { series: [series] });
  f.cancelMyRide.mockResolvedValue({ seriesId: series.series_id, seriesStatus: 'cancelled', cancelledRideIds: [] });
  await f.start();
  expect(f.listMySeries).toHaveBeenCalled();
  expect(await screen.findByText('Your weekday rides')).toBeTruthy();
  expect(screen.getByText('Maadi → New Cairo')).toBeTruthy();
  expect(screen.getByText('Weekdays · 7:30 AM')).toBeTruthy();
  expect(screen.getByText('Driving')).toBeTruthy();
  expect(screen.getByText('0 riders on upcoming days')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Stop or cancel days' }));

  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(sheet.getByText('All rides')).toBeTruthy();
  expect(sheet.queryByText('Choose days')).toBeNull();
  expect(sheet.queryByRole('button', { name: 'This day' })).toBeNull();
  await fireEvent.press(sheet.getByText('All rides'));
  await fireEvent.press(sheet.getByText('Change of plans'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));
  expect(f.cancelMyRide).toHaveBeenCalledWith({
    seriesId: series.series_id, scope: 'all', rideIds: null, reason: 'change_of_plans',
  });
});

test('11.1 R9 / 11.2 dev 16: the R3 sheet offers Choose days with cancellable days and has no this-day scope', async () => {
  const active = {
    ...series, riders_upcoming: 2, next_ride_id: 'ride-2',
    cancellable_days: [{ ride_id: 'ride-2', ride_date: '2026-11-23', departure_time: '07:30', seats_taken: 3 }],
  };
  const own = drive();
  await fixture(page([own], own), page(), { series: [active] }).start();
  expect(await screen.findByText('2 riders on upcoming days')).toBeTruthy();
  expect(screen.getByText('SE')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Stop or cancel days' }));
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(sheet.getByText('Choose days')).toBeTruthy();
  expect(sheet.getByText('All rides')).toBeTruthy();
  expect(sheet.queryByRole('button', { name: 'This day' })).toBeNull();
});

test('11.1 R3 / 13 F62 omits the weekday rides group for a rider with no series', async () => {
  await fixture(page([trip()])).start();
  await screen.findByRole('button', { name: 'Request sent' });
  expect(screen.queryByText('Your weekday rides')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Stop or cancel days' })).toBeNull();
});

test.each(['pull-to-refresh', 'focus'] as const)('7 refresh / 5.7 F74: %s moves a request to Past as expired when the server reports departure', async event => {
  const f = fixture(page([trip()]));
  await f.start();
  await screen.findByRole('button', { name: 'Request sent' });
  const reads = f.listMyTrips.mock.calls.length;
  f.listMyTrips.mockImplementation(async ({ tab }) => tab === 'past' ? page([trip(expired)]) : page());

  if (event === 'focus') {
    expect(mockFocus).toBeDefined();
    await act(async () => { mockFocus?.(); });
  } else {
    await userEvent.setup().pullToRefresh(screen.getByTestId('trips-list'));
  }
  await waitFor(() => {
    expect(f.listMyTrips.mock.calls.length).toBeGreaterThan(reads);
    expect(f.listMyTrips).toHaveBeenLastCalledWith(expect.objectContaining({ tab: 'upcoming' }));
    expect(screen.queryByTestId('trip:req-1')).toBeNull();
  });

  await fireEvent.press(screen.getByRole('button', { name: 'Past' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Request expired' }));
  expect(f.listMyTrips).toHaveBeenLastCalledWith(expect.objectContaining({ tab: 'past' }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
});

test.each(['loss', 'replacement'] as const)('T7 retained Trips pending row is inert after %s', async change => {
  const attempt = { rideId: ride.ride_id, clientRequestId: 'key-1', seats: 2, pickupText: null, message: null };
  savePendingAttempt(attempt, mockSession);
  const f = fixture(page(), page());
  await f.start();
  const button = await screen.findByRole('button', { name: 'Checking your request…' });
  const resume = button.props.onClick ?? button.props.onPress;
  if (change === 'loss') mockOwnerStatus = 'stale';
  else savePendingAttempt({ ...attempt, clientRequestId: 'key-2' }, mockSession);

  const reads = f.listMyTrips.mock.calls.length;
  await act(async () => { resume(); });

  expect(mockPush).not.toHaveBeenCalled();
  expect(f.listMyTrips).toHaveBeenCalledTimes(reads);
});
