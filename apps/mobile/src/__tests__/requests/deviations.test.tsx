/**
 * TAW-30 T5 slice 5b, one focused rendered case per recorded deviation in spec 11.2.
 *
 * Modules and exports expected (relative to src):
 * - features/requests/RequestSeatScreen.tsx: RequestSeatScreen({ rideId }) (T7).
 * - features/requests/RequestDetailScreen.tsx: RequestDetailScreen({ requestId }) (T7).
 * - features/requests/RideRequestsScreen.tsx: RideRequestsScreen({ rideId }) (T7).
 * - features/requests/TripsScreen.tsx: TripsScreen() (T7); Past rows expose item_key,
 *   and the Next card uses "trips-next". CancelSheet.tsx: CancelSheet with testID "cancel-sheet".
 * - features/requests/RequestsApiProvider.tsx: RequestsApiProvider({ api, children })
 *   and useRequestsApi() (T6).
 * - features/requests/api.ts: RequestsApi, MyRideStatus, MySeriesResult, RequestTab,
 *   TripsResult, RideRequestsPage, RequestView and OwnerRequestView (T6).
 * - features/requests/pendingAttempt.ts: getPendingAttempt and listPendingAttempts (T6;
 *   mocked empty); features/requests/attemptSession.ts: getAttemptSession (T7; mocked).
 * - features/rides/RideDetailRoute.tsx: ListRideRoute(), SharedRideDetail({ code });
 *   features/rides/PublishedRide.tsx: PublishedRide({ rideId });
 *   features/rides/ShareRideSheet.tsx: ShareRideSheet({ message, developmentLink }); existing.
 * - features/rides/api.ts and RidesApiProvider.tsx: RideProjection, RidesApi and
 *   RidesApiProvider({ api, children }); existing.
 * - expo-router: useFocusEffect, useLocalSearchParams and router (mocked).
 *
 * Strings asserted (spec-wrapped.md lines, with fixture names and dates substituted):
 * 1 (677): "Message Sherif" disabled and "Chat is coming soon" on R3 and R7.
 * 2 (678): "Sherif's pickup note is the meeting point unless you suggest another.
 *    Sherif sees your suggestion with your request."
 * 3 (679): "Sherif reviews your request. You can cancel it any time before then.";
 *    "Sherif confirms your seat. Phone numbers stay hidden."; no "Confirm after the ride"
 *    or "rate each other".
 * 4 (680): "If you accept, the seat is confirmed for Omar. Phone numbers stay hidden.
 *    If the seat was taken meanwhile, nothing is confirmed."; no "private chat opens"
 *    on R5 or "Please tell <name> early in chat" on R7.
 * 5 (681): "No ratings yet" on R4/R5; no "4.7" or "9 rides".
 * 6 (682; 344–345): "Past" contains the departed "Ride left" row (412), without
 *    the Next card or post-ride confirmation/rating actions.
 * 7 (683): "Omar H." and exact "Corner of 9th", without an expanded surname or distance.
 * 8 (684): exact fixture catalogue label "Catalogue car · Sedan" without a colour suffix.
 * 9 (685): "Check My trips for Sherif's reply." and "Requests appear in My trips.";
 *    no "We'll notify you" on R2/P2 ("Your ride is live", existing P2 heading).
 * 10 (686; 658): "Requests · 1" with "Accept", without the "…" overflow menu.
 * 11 (687–689; 808–809): "Request expired" and "The ride left before your request was answered."
 *    at the departure tie; no "Sherif cancelled this ride" or "No more days of this ride will run."
 * 12 (690): "Sherif couldn't take you" uses the first name in R8 (687).
 * 13 (691; 659–660): "Cancel this ride" opens the once-ride sheet without "Which rides?",
 *    "this day", "Choose days" or "All rides". Reason copy follows the R-13 addendum in cancelSheet.test.tsx.
 * 14 (692–693): "The driver's pickup note is the meeting point unless you suggest another when
 *    you request.", "Suggest a pickup point when you request." and "Requests come to you in Tawsila.";
 *    existing privacy, private cost and sharing copy retained (strings.ts detailPrivacy/sharePrivacy),
 *    old chat sentences absent.
 * 15 (694; 412–413): "Request declined" (R-13 label) on D2/shared, opening that request.
 * 16 (695; 657, 668–669): "Your weekday rides", "Maadi → New Cairo · Weekdays · 7:30 AM",
 *    "0 riders on upcoming days" and "Stop or cancel days" opening the sheet with "All rides".
 * 17 (696; 654–655): "Send request" is present, "Days", "Sun 22 Nov only" and "Every weekday" absent.
 * 18 (697; 655, 661): "No pickup point from Sherif yet. Suggest one.", with "Edit" and no helper;
 *    "No pickup point given" on R5 when both notes are null.
 * 19 (698; 412, 664–665): "Ride not available" / "Ride not available right now" and
 *    "Ride left" / "This ride has left"; "Cancel my seat" only for the cancellable fixture.
 * 20 (699; 407–408): "This ride isn't available right now.", "Not available",
 *    "Not available right now", "See current rides" and "Ride not available" on a withdrawn day;
 *    no "Cancelled or departed" or "cancelled or has already left".
 *
 * Loaded-screen anchors also include "View my trips" (656), "Accept" (661) and
 * "Seat confirmed" (412, 663). Dev 10 checks the ellipsis and accessible menu names.
 * For devs 15, 16, 18, 19 and 20, the text,
 * controls and navigation are the observable consequences of the design changes.
 * Figma fidelity, native layout and component appearance are device/design gates (817).
 */
import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { PublishedRide } from '../../features/rides/PublishedRide';
import { ListRideRoute, SharedRideDetail } from '../../features/rides/RideDetailRoute';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import { ShareRideSheet } from '../../features/rides/ShareRideSheet';
import type { RideProjection, RidesApi } from '../../features/rides/api';
import { RequestDetailScreen } from '../../features/requests/RequestDetailScreen';
import { RequestSeatScreen } from '../../features/requests/RequestSeatScreen';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { RideRequestsScreen } from '../../features/requests/RideRequestsScreen';
import { TripsScreen } from '../../features/requests/TripsScreen';
import { type MyRideStatus, type MySeriesResult, type OwnerRequestView, type RequestsApi, type RequestTab, type RequestView, type RideRequestsPage, type TripsResult } from '../../features/requests/api';
import { WithSafeArea } from './withSafeArea';

const mockPush = jest.fn<(href: unknown) => void>();
jest.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ id: 'ride-1' }),
  router: { push: (href: unknown) => mockPush(href), replace: () => {}, back: () => {}, canGoBack: () => false },
}));

const mockOwner = Object.freeze({});
const mockSession = { userId: 'user-a', owner: mockOwner };
let mockReaders: Partial<RequestsApi>;
jest.mock('../../lib/supabase', () => ({
  getHost: () => ({
    ownerHandle: () => mockOwner,
    dataClient: () => ({ rpc: async (name: string, args?: { p_ride_id: string }) => ({
      data: name === 'can_request' ? await mockReaders.canRequest?.() :
        await mockReaders.getMyRideStatus?.(args!.p_ride_id),
      error: null,
    }) }),
  }),
}));
jest.mock('../../features/requests/attemptSession', () => ({
  checkSeatOwner: () => 'ok',
  getAttemptSession: async () => mockSession,
}), { virtual: true });
jest.mock('../../features/requests/pendingAttempt', () => ({
  getPendingAttempt: () => null,
  listPendingAttempts: () => [],
}), { virtual: true });

const driver = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const rider = { display: 'Omar H.', initials: 'OH', member_since: 'Nov 2026', phone_verified: true };
const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: driver.display, owner_initials: driver.initials, owner_member_since: driver.member_since,
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const decisionTime = '2026-11-21T20:00:00Z';
const request = {
  request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
  created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null,
  ride_id: ride.ride_id, ride_date: ride.ride_date, ride, pickup_text: 'Corner of 9th',
  message: 'Good morning', day_state: 'available', series_id: 'series-1',
  series_repeat: 'weekdays', series_status: 'active', hold: null, last_cancel_reason: null,
} as const;
const pending: RequestView = {
  ...request, role: 'rider', driver, client_request_id: 'key-1', cancellable: false,
};
const ownerPending: OwnerRequestView = {
  ...request, role: 'owner', rider, ride: { ...ride, is_own: true },
};
const confirmed: RequestView = {
  ...pending, state: 'accepted', decided_at: decisionTime, cancellable: true,
  hold: { state: 'confirmed', by: null, cancelled_at: null },
};
const departed: RequestView = {
  ...confirmed, day_state: 'departed', cancellable: false,
  ride: { ...ride, state: 'departed' }, hold: { state: 'departed', by: null, cancelled_at: null },
};
const unavailable: RequestView = {
  ...confirmed, day_state: 'withdrawn', ride: { ...ride, state: 'withdrawn', owner_phone_verified: false },
  hold: { state: 'unavailable', by: null, cancelled_at: null },
};
const declined: RequestView = {
  ...pending, state: 'declined', decided_at: decisionTime, closed_at: decisionTime, closed_by_side: 'owner',
};
const expiredAtTie: RequestView = {
  ...pending, state: 'expired', expired_cause: 'ride_cancelled', closed_by_side: 'owner',
  closed_at: ride.departs_at, day_state: 'departed', series_status: 'cancelled',
  ride: { ...ride, state: 'cancelled' },
};
const status: MyRideStatus = {
  ride, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [],
};
const requestsPage: RideRequestsPage = {
  ride: ownerPending.ride, day_state: 'available',
  series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
  pending: [ownerPending], recent: [], riders: [],
  cancellable_days: [{
    ride_id: ride.ride_id, ride_date: ride.ride_date, departure_time: ride.departure_time, seats_taken: 0,
  }],
};
const series: MySeriesResult['series'][number] = {
  series_id: 'own-series', repeat: 'weekdays', status: 'active', from_name: 'Maadi', to_name: 'New Cairo',
  direction: 'a_to_b', departure_time: '07:30', first_date: '2026-11-22', seats_offered: 4,
  riders_upcoming: 0, next_ride_id: null, cancellable_days: [],
};

function trip(view: RequestView) {
  return { type: 'trip' as const, item_key: `trip:${view.request_id}`, sort_at: view.ride.departs_at, request: view };
}

function start(element: ReactElement, readers: Partial<RequestsApi> = {}) {
  const ridesApi = {
    getRide: jest.fn(async () => ride),
    resolveSharedRide: jest.fn(async () => ({ state: ride.state, ride })),
    listRides: jest.fn(async () => []),
  } as unknown as RidesApi;
  const api = {
    canRequest: jest.fn(async () => 'ok'),
    ...readers,
  } as unknown as RequestsApi;
  mockReaders = api;
  return render(<RidesApiProvider api={ridesApi}>
    <RequestsApiProvider api={api}>{element}</RequestsApiProvider>
  </RidesApiProvider>, { wrapper: WithSafeArea });
}

function startDetail(view: RequestView | OwnerRequestView = pending) {
  return start(<RequestDetailScreen requestId={view.request_id} />, { getSeatRequest: async () => view });
}

function startRequest(view = status) {
  return start(<RequestSeatScreen rideId={ride.ride_id} />, { getMyRideStatus: async () => view });
}

function startRequests(page = requestsPage) {
  return start(<RideRequestsScreen rideId={ride.ride_id} />, { listRideRequests: async () => page });
}

function startRideDetail(view = status, shared = false) {
  return start(shared ? <SharedRideDetail code={ride.share_code} /> : <ListRideRoute />, {
    getMyRideStatus: async () => view,
  });
}

const emptyTrips: TripsResult = { items: [], next_cursor: null, next: null };
function startTrips(upcoming = emptyTrips, past = emptyTrips, mySeries: MySeriesResult = { series: [] }) {
  return start(<TripsScreen />, {
    listMyTrips: async ({ tab }: { tab: RequestTab }) => tab === 'past' ? past : upcoming,
    listMySeries: async () => mySeries,
  });
}

test('11.2 dev 1: R3 and R7 disable Message and show the chat hint', async () => {
  const next = trip(confirmed);
  const trips = await startTrips({ ...emptyTrips, items: [next], next });
  expect(await screen.findByRole('button', { name: 'Message Sherif' })).toBeDisabled();
  expect(screen.getByText('Chat is coming soon')).toBeTruthy();
  await trips.unmount();

  await startDetail(confirmed);
  expect(await screen.findByRole('button', { name: 'Message Sherif' })).toBeDisabled();
  expect(screen.getByText('Chat is coming soon')).toBeTruthy();
});

test('11.2 dev 2: R1 explains how the pickup note and suggestion work', async () => {
  await startRequest();
  expect(await screen.findByText(/Sherif's pickup note is the meeting point unless you suggest another\./)).toBeTruthy();
  expect(screen.getByText(/Sherif sees your suggestion with your request\./)).toBeTruthy();
});

test('11.2 dev 3: R2 shows review and confirmation steps only', async () => {
  await startDetail();
  expect(await screen.findByRole('header', { name: 'What happens next' })).toBeTruthy();
  expect(screen.getByText('1')).toBeTruthy();
  expect(screen.getByText('Sherif reviews your request')).toBeTruthy();
  expect(screen.getByText('You can cancel it any time before then.')).toBeTruthy();
  expect(screen.getByText('2')).toBeTruthy();
  expect(screen.getByText('Sherif confirms your seat')).toBeTruthy();
  expect(screen.getByText('Phone numbers stay hidden.')).toBeTruthy();
  expect(screen.queryByText(/confirm after the ride|rate each other/i)).toBeNull();
});

test('11.2 dev 4: R5 explains acceptance and R7 omits the old chat instruction', async () => {
  const detail = await startDetail(ownerPending);
  expect(await screen.findByText('If you accept, the seat is confirmed for Omar. Phone numbers stay hidden. If the seat was taken meanwhile, nothing is confirmed.')).toBeTruthy();
  expect(screen.queryByText(/private chat opens/i)).toBeNull();
  await detail.unmount();

  await startDetail(confirmed);
  await screen.findByText('Seat confirmed');
  expect(screen.queryByText(/please tell .* early in chat/i)).toBeNull();
});

test('11.2 dev 5: R4 and R5 show No ratings yet', async () => {
  const requests = await startRequests();
  expect(await screen.findByText(/^No ratings yet\b/)).toBeTruthy();
  expect(screen.queryByText(/4\.7|9 rides/)).toBeNull();
  await requests.unmount();

  await startDetail(ownerPending);
  expect(await screen.findByText(/^No ratings yet\b/)).toBeTruthy();
  expect(screen.queryByText(/4\.7|9 rides/)).toBeNull();
});

test('11.2 dev 6: R3 Past renders ride history without confirmation or rating actions', async () => {
  await startTrips(emptyTrips, { ...emptyTrips, items: [trip(departed)] });
  await fireEvent.press(await screen.findByRole('button', { name: 'Past' }));
  expect(await screen.findByTestId('trip:req-1')).toHaveAccessibleName('Ride left');
  expect(screen.queryByTestId('trips-next')).toBeNull();
  const pastAction = /^(confirm|rate|leave a rating)\b/i;
  expect(screen.queryByRole('button', { name: pastAction })).toBeNull();
  expect(screen.queryByText(pastAction)).toBeNull();
});

test('11.2 dev 7: R5 shows the short name and verbatim pickup without distance', async () => {
  await startDetail(ownerPending);
  expect(await screen.findByText('Omar H.')).toBeTruthy();
  expect(screen.getByText('Corner of 9th')).toBeTruthy();
  expect(screen.queryByText(/^Omar\s+\p{L}{2,}$/u)).toBeNull();
  expect(screen.queryByText(/\b\d+(?:[.,]\d+)?\s?(?:km|m|kilometers?|kilometres?|meters?|metres?)\b/i)).toBeNull();
});

test('11.2 dev 8: R7 shows the catalogue car label without colour', async () => {
  await startDetail(confirmed);
  expect(await screen.findByText('Catalogue car · Sedan')).toBeTruthy();
});

test('11.2 dev 9: R2 and P2 point to My trips without promising push', async () => {
  const detail = await startDetail();
  expect(await screen.findByText("Check My trips for Sherif's reply.", { exact: false })).toBeTruthy();
  expect(screen.queryByText(/we'll notify you/i)).toBeNull();
  await detail.unmount();

  await render(<PublishedRide rideId={ride.ride_id} />);
  await screen.findByText('Your ride is live');
  expect(screen.getByText(/Requests appear in My trips\./)).toBeTruthy();
  expect(screen.queryByText(/we'll notify you/i)).toBeNull();
});

test('11.2 dev 10: R4 has request actions and hides the overflow menu', async () => {
  await startRequests();
  await screen.findByText('Requests · 1');
  expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
  expect(screen.queryByText(/^(…|\.\.\.)$/)).toBeNull();
  expect(screen.queryByRole('button', { name: /^(…|\.\.\.|more( options| actions)?|overflow menu)$/i })).toBeNull();
});

test('11.2 dev 11: R8 shows departure copy at the series-stop tie', async () => {
  await startDetail(expiredAtTie);
  expect(await screen.findByText('Request expired')).toBeTruthy();
  expect(screen.getByText('The ride left before your request was answered.')).toBeTruthy();
  expect(screen.queryByText('Sherif cancelled this ride')).toBeNull();
  expect(screen.queryByText('No more days of this ride will run.')).toBeNull();
});

test('11.2 dev 12: R8 names the driver in the decline headline', async () => {
  await startDetail(declined);
  expect(await screen.findByText("Sherif couldn't take you")).toBeTruthy();
});

test('11.2 dev 13: a once-ride cancel sheet omits the ride-scope choices', async () => {
  await startRequests({
    ...requestsPage, ride: { ...requestsPage.ride, repeat: 'once' }, pending: [],
    series: { ...requestsPage.series, repeat: 'once' },
  });
  await fireEvent.press(await screen.findByRole('button', { name: 'Cancel this ride' }));
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(sheet.queryByText(/^which rides\?$/i)).toBeNull();
  expect(sheet.queryByRole('button', { name: 'This day' })).toBeNull();
  expect(sheet.queryByText('Choose days')).toBeNull();
  expect(sheet.queryByText('All rides')).toBeNull();
});

test('11.2 dev 14: ride detail and share notes use pickup and in-app request copy', async () => {
  const detail = await startRideDetail();
  expect(await screen.findByText(/The driver's pickup note is the meeting point unless you suggest another when you request\./)).toBeTruthy();
  expect(screen.getByText(/The driver’s phone number, full last name, plate and community stay hidden\./)).toBeTruthy();
  expect(screen.getByText(/Any cost is agreed privately between you\. Tawsila doesn’t set or collect fares\./)).toBeTruthy();
  expect(screen.queryByText(/Agree the pickup point and time in Tawsila chat/)).toBeNull();
  await detail.unmount();

  const shared = await startRideDetail({ ...status, ride: { ...ride, pickup_note: null } }, true);
  expect(await screen.findByText(/Suggest a pickup point when you request\./)).toBeTruthy();
  expect(screen.queryByText(/pickup note is the meeting point/)).toBeNull();
  await shared.unmount();

  await render(<ShareRideSheet message="Maadi → New Cairo" developmentLink={false} />);
  expect(screen.getByText(/Requests come to you in Tawsila\./)).toBeTruthy();
  expect(screen.getByText(/Only the route, day, time and seats are shared\. Your phone number, home address and profile details are never included\./)).toBeTruthy();
  expect(screen.queryByText(/Coordinate in Tawsila chat/)).toBeNull();
});

test('11.2 dev 15: D2 and shared status rows open the matching request', async () => {
  for (const shared of [false, true]) {
    mockPush.mockClear();
    const rendered = await startRideDetail({ ...status, can_request: 'already_declined', requests: [declined] }, shared);
    await fireEvent.press(await screen.findByRole('button', { name: 'Request declined' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
    await rendered.unmount();
  }
});

test('11.2 dev 16: R3 shows the weekday series and opens its cancel sheet', async () => {
  await startTrips(emptyTrips, emptyTrips, { series: [series] });
  expect(await screen.findByText('Your weekday rides')).toBeTruthy();
  expect(screen.getByText('Maadi → New Cairo')).toBeTruthy();
  expect(screen.getByText('Weekdays · 7:30 AM')).toBeTruthy();
  expect(screen.getByText('0 riders on upcoming days')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Stop or cancel days' }));
  expect(within(await screen.findByTestId('cancel-sheet')).getByText('All rides')).toBeTruthy();
});

test('11.2 dev 17: R1 has no Days segment for a weekday ride', async () => {
  await startRequest();
  await screen.findByRole('button', { name: 'Send request' });
  const days = /^(Days|Sun 22 Nov only|Every weekday)$/i;
  expect(screen.queryByText(days)).toBeNull();
  expect(screen.queryByLabelText(days)).toBeNull();
});

test('11.2 dev 18: R1 and R5 render their empty pickup states', async () => {
  const form = await startRequest({ ...status, ride: { ...ride, pickup_note: null } });
  expect(await screen.findByText('No pickup point from Sherif yet.')).toBeTruthy();
  expect(screen.getByText('Suggest one.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Edit' })).not.toBeDisabled();
  expect(screen.queryByText(/pickup note is the meeting point/)).toBeNull();
  await form.unmount();

  await startDetail({ ...ownerPending, ride: { ...ownerPending.ride, pickup_note: null }, pickup_text: null });
  expect(await screen.findByText('No pickup point given')).toBeTruthy();
});

test('11.2 dev 19: unavailable and departed seats render their status rows and R7 variants', async () => {
  for (const { view, label, headline } of [
    { view: unavailable, label: 'Ride not available', headline: 'Ride not available right now' },
    { view: departed, label: 'Ride left', headline: 'This ride has left' },
  ]) {
    const detail = await startRideDetail({
      ...status, ride: view.ride, day_state: view.day_state, can_request: 'ride_unavailable', requests: [view],
    });
    expect(await screen.findByRole('button', { name: label })).toBeTruthy();
    await detail.unmount();

    const requestDetail = await startDetail(view);
    expect(await screen.findByText(headline)).toBeTruthy();
    expect(Boolean(screen.queryByRole('button', { name: 'Cancel my seat' }))).toBe(view.cancellable);
    await requestDetail.unmount();
  }
});

test('11.2 dev 20: a withdrawn day renders the D4b unavailable copy', async () => {
  await startRideDetail({
    ...status, ride: unavailable.ride, day_state: 'withdrawn', can_request: 'ride_unavailable', requests: [unavailable],
  });
  expect(await screen.findByRole('alert')).toHaveTextContent("This ride isn't available right now.");
  expect(screen.getByText('Not available')).toBeTruthy();
  expect(screen.getByText('Not available right now')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'See current rides' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Ride not available' })).toBeTruthy();
  expect(screen.queryByText(/cancelled or (departed|has already left)/i)).toBeNull();
});
