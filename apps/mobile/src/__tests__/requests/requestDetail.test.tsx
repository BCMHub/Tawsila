/**
 * TAW-30 T5 red-phase contract for request detail (R2, R5–R8, and R9a entry).
 *
 * Modules and exports expected:
 * - features/requests/RequestDetailScreen.tsx (T7): RequestDetailScreen({ requestId: string }),
 *   rendered by the thin app/request/[id].tsx route. The pull-to-refresh surface exposes
 *   testID "request-detail-scroll". Its R9a sheet exposes "cancel-sheet" and "cancel-sheet-submit".
 * - features/requests/api.ts (T6): RequestsError(code, classification, messageKey) and types
 *   RequestsApi, RequestView, OwnerRequestView, RequestDecision, DecideResult, RiderCancelReason
 *   (slice 1). The screen reads getSeatRequest and calls withdrawRequest, decideRequest and
 *   cancelMySeat with the slice-1 signatures. The R6 banner is an alert and its values come
 *   from the decision result.
 * - features/requests/RequestsApiProvider.tsx (T6): RequestsApiProvider({ api, children }),
 *   useRequestsApi().
 * - features/requests/attemptSession.ts (T7): getAttemptSession (mocked as in slice 2).
 * - features/rides/RidesApiProvider.tsx: RidesApiProvider, useRidesApi(); features/rides/api.ts:
 *   RidesError, RideProjection, RidesApi (existing; R8 uses listRides for suggestions).
 * - expo-router: router.push/replace/back/canGoBack, useFocusEffect, useLocalSearchParams (mocked).
 *
 * Strings asserted (line numbers refer to spec-wrapped.md):
 * - R2: "View my trips", "Cancel request" (11.1 line 656); "Check My trips for Sherif's reply."
 *   (11.2 line 685). R8 for rider actions: "You cancelled this request." and
 *   "You cancelled your seat." (7 line 429, which leaves their headlines to the R8 layout).
 * - R5: "Accept request", "Decline", "Your pickup note", "No pickup point given" (11.1 line 661);
 *   "Omar H." (11.2 line 683), "Corner of 9th", "Good morning", "Gate 2" (fixture fields,
 *   11.1 line 661). R6: "Couldn't accept Omar's request. They asked for 3 seats and only 1 is left
 *   on Sun 22 Nov. Nothing was confirmed; you can decline it."
 *   (R-14 (owner ruling, 2026-11-27) over spec 11.1 R6 template).
 * - R7: "Seat confirmed" and "Cancel my seat" (11.1 line 663), "Message Sherif" and
 *   "Chat is coming soon" (11.1 line 663 and 11.2 line 677), "Catalogue car · Sedan" (fixture
 *   car label, 11.1 line 663), "Sherif cancelled this ride" and "Sun 22 Nov was cancelled."
 *   (11.1 lines 663–664), "Ride not available right now" and "Sherif's ride can't run as planned.
 *   Your seat is kept until the ride's time; you can cancel it." (11.1 line 664, last sentence
 *   conditional), "This ride has left" (11.1 line 665).
 * - R9a: "Change of plans" for change_of_plans (reason code in 3.3 line 123; English label
 *   left to the approved sheet in 11.1 lines 668–669); "Choose days" and "All rides" absent
 *   (11.1 lines 668–669).
 * - R8: "Sherif couldn't take you" / "Your request for Sun 22 Nov was declined.", "Request
 *   expired" / "The ride left before your request was answered." (also for the departure tie),
 *   "Sherif cancelled this ride" / "Sun 22 Nov was cancelled.", and no "No more days of this ride
 *   will run." (11.2 lines 687–689); "Other rides on Sun 22 Nov", "Other rides", "See all rides"
 *   (11.1 lines 666–667).
 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import { RidesError, type RideProjection, type RidesApi } from '../../features/rides/api';
import { RequestDetailScreen } from '../../features/requests/RequestDetailScreen';
import { RequestsError, type DecideResult, type OwnerRequestView, type RequestDecision, type RequestsApi, type RequestView, type RiderCancelReason } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import * as theme from '../../theme';
import { WithSafeArea } from './withSafeArea';

const mockPush = jest.fn<(href: unknown) => void>();
const mockReplace = jest.fn<(href: unknown) => void>();
jest.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ id: 'req-1' }),
  router: { push: (href: unknown) => mockPush(href), replace: (href: unknown) => mockReplace(href), back: () => {}, canGoBack: () => false },
}));

const mockOwner = Object.freeze({});
let mockOwnerStatus = 'ok';
jest.mock('../../lib/supabase', () => ({ getHost: () => ({ ownerHandle: () => mockOwner }) }));
const mockSession = { userId: 'user-a', owner: mockOwner };
// Register the mock in the red phase so Jest can report the missing screen import.
jest.mock('../../features/requests/attemptSession', () => ({
  checkSeatOwner: () => mockOwnerStatus,
  getAttemptSession: async () => mockSession,
}), { virtual: true });

const driver = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const rider = { display: 'Omar H.', initials: 'OH', member_since: 'Nov 2026', phone_verified: true };
const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 4, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: driver.display, owner_initials: driver.initials, owner_member_since: driver.member_since,
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const decisionTime = '2026-11-21T20:00:00Z';
const request = {
  request_id: 'req-1', seats: 3, state: 'pending', expired_cause: null, closed_by_side: null,
  created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null, ride_id: ride.ride_id,
  ride_date: ride.ride_date, pickup_text: 'Corner of 9th', message: 'Good morning', ride,
  day_state: 'available', series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active',
  hold: null, last_cancel_reason: null,
} as const;

function riderRequest(overrides: Partial<RequestView> = {}): RequestView {
  return { ...request, client_request_id: 'key-1', role: 'rider', driver, cancellable: false, ...overrides };
}

function ownerRequest(overrides: Partial<OwnerRequestView> = {}): OwnerRequestView {
  return { ...request, ride: { ...ride, is_own: true }, role: 'owner', rider, ...overrides };
}

const confirmed = riderRequest({
  state: 'accepted', decided_at: decisionTime, hold: { state: 'confirmed', by: null, cancelled_at: null },
  cancellable: true, ride: { ...ride, seats_left: 1 },
});
const unavailable = riderRequest({
  ...confirmed, day_state: 'withdrawn', hold: { state: 'unavailable', by: null, cancelled_at: null },
  // The accepted-seat layout follows the request view state even if the projection disagrees.
  ride: { ...confirmed.ride, state: 'available', owner_phone_verified: false },
});
const cancelledDayHold = riderRequest({
  ...unavailable, day_state: 'cancelled', series_status: 'cancelled', cancellable: false,
  ride: { ...confirmed.ride, state: 'cancelled' },
});
const departedHold = riderRequest({
  ...confirmed, day_state: 'departed', cancellable: false,
  hold: { state: 'departed', by: null, cancelled_at: null }, series_status: 'cancelled',
  ride: { ...confirmed.ride, state: 'cancelled' },
});
const withdrawn = riderRequest({ state: 'withdrawn', closed_at: decisionTime, closed_by_side: 'rider' });
const riderCancelled = riderRequest({
  ...confirmed, state: 'cancelled', closed_by_side: 'rider', closed_at: decisionTime, cancellable: false,
  hold: { state: 'cancelled', by: 'rider', cancelled_at: decisionTime },
});
const declined = riderRequest({ state: 'declined', decided_at: decisionTime, closed_at: decisionTime, closed_by_side: 'owner' });
const expiredAtDeparture = riderRequest({
  state: 'expired', expired_cause: 'departed', day_state: 'departed', closed_at: ride.departs_at,
  closed_by_side: 'system', ride: { ...ride, state: 'departed' },
});
const expiredAtTie = riderRequest({
  ...expiredAtDeparture, expired_cause: 'ride_cancelled', closed_by_side: 'owner', series_status: 'cancelled',
  ride: { ...ride, state: 'cancelled' },
});
const expiredOnCancelledDay = riderRequest({
  ...expiredAtTie, day_state: 'cancelled', closed_at: decisionTime,
});
const ownerCancelled = riderRequest({
  ...riderCancelled, day_state: 'cancelled', closed_by_side: 'owner', ride: { ...ride, state: 'cancelled' },
  hold: { state: 'cancelled', by: 'owner', cancelled_at: decisionTime },
});

function fixture(view: RequestView | OwnerRequestView = riderRequest()) {
  const getSeatRequest = jest.fn<(id: string) => Promise<RequestView | OwnerRequestView>>().mockResolvedValue(view);
  const withdrawRequest = jest.fn<(id: string) => Promise<RequestView>>().mockResolvedValue(withdrawn);
  const decideRequest = jest.fn<(id: string, decision: RequestDecision) => Promise<DecideResult>>();
  const cancelMySeat = jest.fn<(id: string, reason: RiderCancelReason) => Promise<RequestView>>().mockResolvedValue(riderCancelled);
  const listRides = jest.fn<RidesApi['listRides']>().mockResolvedValue([]);
  const requestsApi = { getSeatRequest, withdrawRequest, decideRequest, cancelMySeat } as unknown as RequestsApi;
  const ridesApi = { listRides } as unknown as RidesApi;
  return {
    getSeatRequest, withdrawRequest, decideRequest, cancelMySeat, listRides,
    start: () => render(
      <RidesApiProvider api={ridesApi}>
        <RequestsApiProvider api={requestsApi}><RequestDetailScreen requestId="req-1" /></RequestsApiProvider>
      </RidesApiProvider>,
      { wrapper: WithSafeArea },
    ),
  };
}

beforeEach(() => {
  mockOwnerStatus = 'ok';
  mockPush.mockClear();
  mockReplace.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

test('5.7 / 11.1 R2 reads the rider pending request and opens My trips', async () => {
  const f = fixture();
  await f.start();
  const trips = await screen.findByRole('button', { name: 'View my trips' });
  expect(f.getSeatRequest).toHaveBeenCalledWith('req-1');
  expect(screen.getByText("Sherif will review it. Check My trips for Sherif's reply. Requests expire if the ride leaves.")).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
  expect(screen.queryByText(ride.from_name)).toBeNull();
  await fireEvent.press(trips);
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/trips');
});

test('5.3 / 11.1 R2 Cancel request withdraws the pending request and renders its closed state', async () => {
  const f = fixture();
  f.getSeatRequest.mockResolvedValueOnce(riderRequest()).mockResolvedValue(withdrawn);
  await f.start();
  await fireEvent.press(await screen.findByRole('button', { name: 'Cancel request' }));
  expect(f.withdrawRequest).toHaveBeenCalledWith('req-1');
  expect(await screen.findByText('You cancelled this request.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull();
});

test.each([
  { action: 'Accept request', decision: 'accept', result: 'accepted', status: 'Seat confirmed' },
  { action: 'Decline', decision: 'decline', result: 'declined', status: 'Request declined' },
] as const)('5.4 / 11.1 R5 $action decides the pending request and removes both actions', async ({ action, decision, result, status }) => {
  const pending = ownerRequest();
  const decided = result === 'accepted'
    ? ownerRequest({ state: result, decided_at: decisionTime, hold: { state: 'confirmed', by: null, cancelled_at: null } })
    : ownerRequest({ state: result, decided_at: decisionTime, closed_at: decisionTime, closed_by_side: 'owner' });
  const f = fixture(pending);
  const response: DecideResult = { result, request: decided };
  f.decideRequest.mockResolvedValue(response);
  f.getSeatRequest.mockResolvedValueOnce(pending).mockResolvedValue(decided);
  await f.start();
  const button = await screen.findByRole('button', { name: action });
  expect(screen.getByText('Omar H.')).toBeTruthy();
  expect(screen.getByText('Corner of 9th')).toBeTruthy();
  expect(screen.getByText('“Good morning”')).toBeTruthy();
  await fireEvent.press(button);
  expect(f.decideRequest).toHaveBeenCalledWith('req-1', decision);
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: 'Accept request' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(screen.getByText('Omar H.')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Seat request' })).toBeTruthy();
    expect(screen.getByText(status)).toBeTruthy();
  });
});

test.each(['light', 'dark'] as const)('S3 R5 identifies the rider and labels their pickup suggestion in %s mode', async scheme => {
  const colors = scheme === 'light' ? theme.light : theme.dark;
  const useTheme = jest.spyOn(theme, 'useTheme').mockReturnValue(colors);
  try {
    await fixture(ownerRequest()).start();
    expect(await screen.findByRole('header', { name: 'Seat request' })).toBeTruthy();
    expect(screen.queryByText('Request sent')).toBeNull();
    expect(screen.getByText('Omar H.')).toBeTruthy();
    expect(screen.getByText('Phone verified')).toBeTruthy();
    expect(screen.getByText('No ratings yet · member since Nov 2026')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'What Omar asks' })).toBeTruthy();
    expect(screen.getByText('Seats')).toBeTruthy();
    expect(screen.getByText('3 seats')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Pickup preference' })).toBeTruthy();
    expect(screen.getByText('Corner of 9th')).toBeTruthy();
    expect(screen.getByText("Omar's suggestion")).toBeTruthy();
    expect(screen.queryByText('Gate 2')).toBeNull();
    expect(screen.getByRole('header', { name: 'Message' })).toBeTruthy();
    expect(screen.getByText('“Good morning”')).toBeTruthy();
    const content = within(screen.getByTestId('request-detail-scroll'));
    expect(content.queryByRole('button', { name: 'Accept request' })).toBeNull();
    expect(content.queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Accept request' }))
      .toHaveStyle({ backgroundColor: colors['brand/primary'] });
    expect(screen.getByRole('button', { name: 'Decline' }))
      .toHaveStyle({ backgroundColor: colors['system/red-tint'] });
  } finally {
    useTheme.mockRestore();
  }
});

test('11.1 R5 / 11.2 dev 18 displays the driver note when the rider gave no pickup text', async () => {
  await fixture(ownerRequest({ pickup_text: null })).start();
  expect(await screen.findByText('Your pickup note')).toBeTruthy();
  expect(screen.getByText('Gate 2')).toBeTruthy();
  expect(screen.queryByText('No pickup point given')).toBeNull();
});

test.each([
  { state: 'withdrawn', status: 'Request withdrawn' },
  { state: 'expired', status: 'Request expired' },
  { state: 'cancelled', status: 'Request cancelled' },
] as const)('S3 R5 keeps the Seat request title and status without decisions for $state', async ({ state, status }) => {
  await fixture(ownerRequest({ state })).start();
  expect(await screen.findByRole('header', { name: 'Seat request' })).toBeTruthy();
  expect(screen.getByRole('header', { name: status })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^(Accept request|Decline)$/ })).toBeNull();
});

test('11.1 R5 / 11.2 dev 18 displays the empty pickup line when neither side gave a note', async () => {
  await fixture(ownerRequest({ message: null, pickup_text: null, ride: { ...ride, is_own: true, pickup_note: null } })).start();
  expect(await screen.findByText('No pickup point given')).toBeTruthy();
  expect(screen.queryByText('Your pickup note')).toBeNull();
  expect(screen.queryByRole('header', { name: 'Message' })).toBeNull();
});

test.each([
  {
    requestedSeats: 3, seatsLeft: 1,
    banner: "Couldn't accept Omar's request. They asked for 3 seats and only 1 is left on Sun 22 Nov. Nothing was confirmed; you can decline it.",
  },
  {
    requestedSeats: 1, seatsLeft: 0,
    banner: "Couldn't accept Omar's request. They asked for 1 seat and no seats are left on Sun 22 Nov. Nothing was confirmed; you can decline it.",
  },
])('P-F17 R6 on R5 / R-14 shows $requestedSeats requested and $seatsLeft left, refetching the still-pending request', async ({ requestedSeats, seatsLeft, banner }) => {
  const pending = ownerRequest();
  const decisionSnapshot = ownerRequest({ seats: requestedSeats, ride: { ...pending.ride, seats_left: 1 } });
  const refreshed = ownerRequest({ ride: { ...pending.ride, seats_left: 2 } });
  const f = fixture(pending);
  f.getSeatRequest.mockResolvedValueOnce(pending).mockResolvedValue(refreshed);
  f.decideRequest.mockResolvedValue({ result: 'seats_unavailable', request: decisionSnapshot, seatsLeft });
  await f.start();
  await fireEvent.press(await screen.findByRole('button', { name: 'Accept request' }));

  expect(f.decideRequest).toHaveBeenCalledWith('req-1', 'accept');
  const alert = await within(screen.getByTestId('request-detail-scroll')).findByRole('alert');
  expect(alert).toHaveTextContent(banner);
  expect(alert).toHaveProp('accessibilityLiveRegion', 'assertive');
  expect(alert.parent?.children[0]).toBe(alert);
  await waitFor(() => {
    expect(f.getSeatRequest.mock.calls).toEqual([['req-1'], ['req-1']]);
    expect(screen.getByRole('button', { name: 'Accept request' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Decline' })).not.toBeDisabled();
  });
});

test('5.5 / 11.1 R7 confirmed cancellable seat opens R9a and submits the rider reason', async () => {
  const f = fixture(confirmed);
  f.getSeatRequest.mockResolvedValueOnce(confirmed).mockResolvedValue(riderCancelled);
  await f.start();
  expect(await screen.findByRole('header', { name: 'Seat confirmed' })).toBeTruthy();
  expect(screen.getByText('Sherif accepted your request. Your seat is confirmed.')).toBeTruthy();
  expect(screen.getByText('Sun 22 Nov · 7:30 AM · Corner of 9th')).toBeTruthy();
  expect(screen.getByText('about 45 min')).toBeTruthy();
  expect(screen.getByText('Seats')).toBeTruthy();
  expect(screen.getByText('Car')).toBeTruthy();
  expect(screen.getByText('You can cancel any time before departure. Phone numbers stay hidden on both sides.')).toBeTruthy();
  expect(screen.getByText('Catalogue car · Sedan')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Message Sherif' })).toBeDisabled();
  expect(screen.getByText('Chat is coming soon')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Cancel my seat' }));
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(f.cancelMySeat).not.toHaveBeenCalled();
  expect(sheet.queryByText('Choose days')).toBeNull();
  expect(sheet.queryByText('All rides')).toBeNull();
  await fireEvent.press(sheet.getByText('Change of plans'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));
  expect(f.cancelMySeat).toHaveBeenCalledWith('req-1', 'change_of_plans');
  expect(await screen.findByText('You cancelled your seat.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Cancel my seat' })).toBeNull();
});

test('11.1 R7 F84 refresh after revocation shows the withdrawn-day copy and preserves cancellation while cancellable', async () => {
  const f = fixture(confirmed);
  f.getSeatRequest.mockResolvedValueOnce(confirmed).mockResolvedValue(unavailable);
  await f.start();
  await screen.findByText('Seat confirmed');
  await fireEvent(screen.getByTestId('request-detail-scroll'), 'refresh');

  expect(await screen.findByText('Ride not available right now')).toBeTruthy();
  expect(f.getSeatRequest.mock.calls).toEqual([['req-1'], ['req-1']]);
  expect(screen.getByText(/Sherif's ride can't run as planned\./)).toBeTruthy();
  expect(screen.getByText(/Your seat is kept until the ride's time; you can cancel it\./)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel my seat' }));
  expect(await screen.findByTestId('cancel-sheet')).toBeTruthy();
});

test('11.1 R7 F84 hides the withdrawn-day retention sentence and cancel action when cancellable is false', async () => {
  await fixture(riderRequest({ ...unavailable, cancellable: false })).start();
  expect(await screen.findByText('Ride not available right now')).toBeTruthy();
  expect(screen.getByText("Sherif's ride can't run as planned.")).toBeTruthy();
  expect(screen.queryByText(/Your seat is kept/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel my seat' })).toBeNull();
});

test.each([
  { timing: 'before', now: '2026-11-22T05:29:59Z' },
  { timing: 'after', now: '2026-11-22T05:30:01Z' },
])('11.1 R7 / 13 F101 cancelled recovery day $timing scheduled departure keeps the cancellation copy and no action', async ({ now }) => {
  jest.useFakeTimers({ now: new Date(now) });
  await fixture(cancelledDayHold).start();
  expect(await screen.findByText('Sherif cancelled this ride')).toBeTruthy();
  expect(screen.getByText('Sun 22 Nov was cancelled.')).toBeTruthy();
  expect(screen.queryByText(/Your seat is kept/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel my seat' })).toBeNull();
});

test('11.1 R7 F84 departed hold uses the departed copy and hides Cancel my seat despite the cancelled projection', async () => {
  await fixture(departedHold).start();
  expect(await screen.findByText('This ride has left')).toBeTruthy();
  expect(screen.queryByText('Sherif cancelled this ride')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel my seat' })).toBeNull();
});

test.each([
  { outcome: 'declined', view: declined, headline: "Sherif couldn't take you", line: 'Your request for Sun 22 Nov was declined.' },
  { outcome: 'expired at departure', view: expiredAtDeparture, headline: 'Request expired', line: 'The ride left before your request was answered.' },
  { outcome: 'tie (F94)', view: expiredAtTie, headline: 'Request expired', line: 'The ride left before your request was answered.' },
  { outcome: 'expired by a cancelled day (F94 contrast)', view: expiredOnCancelledDay, headline: 'Sherif cancelled this ride', line: 'Sun 22 Nov was cancelled.' },
  { outcome: 'owner cancelled an accepted seat', view: ownerCancelled, headline: 'Sherif cancelled this ride', line: 'Sun 22 Nov was cancelled.' },
])('11.2 dev 11 R8 renders the exact headline and line for $outcome', async ({ view, headline, line }) => {
  await fixture(view).start();
  expect(await screen.findByText(headline)).toBeTruthy();
  expect(screen.getByText(line)).toBeTruthy();
  if (view.day_state === 'departed') expect(screen.queryByText('Sherif cancelled this ride')).toBeNull();
  expect(screen.queryByText('No more days of this ride will run.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel my seat' })).toBeNull();
});

test.each([
  { when: 'today', now: '2026-11-22T00:00:00Z', view: declined, day: '2026-11-22', heading: 'Other rides on Sun 22 Nov' },
  { when: 'in the past', now: '2026-11-23T00:00:00Z', view: expiredAtDeparture, day: null, heading: 'Other rides' },
])('11.1 R8 requests suggestions for the correct route, direction and day when the ride day is $when', async ({ now, view, day, heading }) => {
  jest.useFakeTimers({ now: new Date(now) });
  const f = fixture(view);
  f.listRides.mockResolvedValue([{ ...ride, ride_id: 'other-ride', ride_date: day ?? '2026-11-23' }]);
  await f.start();

  expect(await screen.findByText(heading)).toBeTruthy();
  expect(f.listRides).toHaveBeenCalledWith(expect.objectContaining({ routeId: 'route-1', direction: 'a_to_b', day }));
});

test.each([
  { description: 'empty', options: [] },
  { description: 'only the request’s own ride', options: [ride] },
])('findings 1–2: R8 hides a suggestions section with $description', async ({ options }) => {
  const f = fixture(declined);
  f.listRides.mockResolvedValue(options);
  await f.start();
  await waitFor(() => expect(f.listRides).toHaveBeenCalled());
  expect(screen.getByRole('header', { name: 'Request update' })).toBeTruthy();
  expect(screen.queryByText(/^Other rides/)).toBeNull();
  expect(screen.queryByText(ride.from_name)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Request seat' })).toBeNull();
});

test('findings 2–3: R8 filters its own ride and shows a suggestion with separate detail and request actions', async () => {
  const f = fixture(declined);
  f.listRides.mockResolvedValue([ride, {
    ...ride, ride_id: 'other-ride', owner_display: 'Karim S.', owner_initials: 'KS', seats_left: 1,
    to_area: 'Fifth Settlement',
  }]);
  await f.start();

  expect(await screen.findByText('Karim S.')).toBeTruthy();
  expect(screen.queryByText(ride.owner_display)).toBeNull();
  expect(screen.getByText('KS')).toBeTruthy();
  expect(screen.getByText('Phone verified')).toBeTruthy();
  expect(screen.getByText('Sun 22 Nov · 7:30 AM · 1 seat')).toBeTruthy();
  expect(screen.getByText('Leaves 7:30 AM · Gate 2')).toBeTruthy();
  expect(screen.getByText('Fifth Settlement · about 45 min')).toBeTruthy();
  expect(screen.queryByText(/^View ride from /)).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: /Karim S.*Maadi.*New Cairo.*1 seat/ }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ride/[id]', params: { id: 'other-ride' } });
  await fireEvent.press(screen.getByRole('button', { name: 'Request seat' }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/ride/[id]/request', params: { id: 'other-ride' } });
});

test.each(['light', 'dark'] as const)('R8 uses the %s theme for its suggestion and Board actions', async scheme => {
  const colors = scheme === 'light' ? theme.light : theme.dark;
  const useTheme = jest.spyOn(theme, 'useTheme').mockReturnValue(colors);
  try {
    const f = fixture(declined);
    f.listRides.mockResolvedValue([{ ...ride, ride_id: 'other-ride' }]);
    await f.start();

    expect(await screen.findByRole('button', { name: 'Request seat' }))
      .toHaveStyle({ backgroundColor: colors['brand/primary'] });
    expect(screen.getByRole('button', { name: 'See all rides' }))
      .toHaveStyle({ borderColor: colors['brand/primary'], borderWidth: 1.5 });
    expect(screen.getByRole('button', { name: 'Go back' }))
      .toHaveStyle({ backgroundColor: colors['bg/elevated'], borderColor: colors.separator });
  } finally {
    useTheme.mockRestore();
  }
});

test('11.1 R8 / 13 F105 deactivated route suppresses suggestions and See all rides still opens the Board', async () => {
  jest.useFakeTimers({ now: new Date('2026-11-22T00:00:00Z') });
  const f = fixture(declined);
  f.listRides.mockRejectedValue(new RidesError('invalid_route', 'rejected', 'rides.errors.invalid_route'));
  await f.start();

  await waitFor(() => expect(f.listRides).toHaveBeenCalledWith(expect.objectContaining({
    routeId: 'route-1', direction: 'a_to_b', day: '2026-11-22',
  })));
  const board = await screen.findByRole('button', { name: 'See all rides' });
  expect(screen.getByText("Sherif couldn't take you")).toBeTruthy();
  expect(screen.getByText('Your request for Sun 22 Nov was declined.')).toBeTruthy();
  expect(screen.queryByText(/^Other rides/)).toBeNull();
  await fireEvent.press(board);
  expect(mockPush).toHaveBeenCalledWith('/');
});

test('5.7 / 6.2 F15 profile_incomplete from the request reader redirects to onboarding', async () => {
  const f = fixture();
  f.getSeatRequest.mockRejectedValue(new RequestsError('profile_incomplete', 'rejected', 'requests.errors.profile_incomplete'));
  await f.start();
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(onboarding)'));
  expect(f.getSeatRequest).toHaveBeenCalledWith('req-1');
});

test('T7 retained request-detail seat entry is inert after owner loss', async () => {
  const f = fixture(declined);
  f.listRides.mockResolvedValue([{ ...ride, ride_id: 'other-ride' }]);
  await f.start();
  const button = await screen.findByRole('button', { name: 'Request seat' });
  const enter = button.props.onClick ?? button.props.onPress;
  mockOwnerStatus = 'stale';

  await act(async () => { enter(); });

  expect(mockPush).not.toHaveBeenCalled();
  expect(f.listRides).toHaveBeenCalledTimes(1);
});
