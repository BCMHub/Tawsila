/**
 * TAW-30 T5 slice 5b, AC6 red-phase contract.
 *
 * Modules and exports expected (relative to src):
 * - features/rides/RideBoard.tsx: RideBoard({ route }) for D1; existing.
 * - features/rides/api.ts and RidesApiProvider.tsx: RideProjection, RidesApi and
 *   RidesApiProvider({ api, children }); existing.
 * - features/requests/RequestSeatScreen.tsx: RequestSeatScreen({ rideId }) for R1 (T7).
 * - features/requests/RideRequestsScreen.tsx: RideRequestsScreen({ rideId }) for R4 (T7).
 * - features/requests/RequestDetailScreen.tsx: RequestDetailScreen({ requestId })
 *   for R2, R5 and R7 (T7, selected by reader role and state).
 * - features/requests/api.ts: MyRideStatus, RequestsApi, RideRequestsPage, RequestView
 *   and OwnerRequestView (T6); reader fixtures use the spec 5.7 wire shapes.
 * - features/requests/RequestsApiProvider.tsx: RequestsApiProvider({ api, children })
 *   and useRequestsApi() (T6).
 * - features/requests/pendingAttempt.ts: getPendingAttempt (T6; mocked empty);
 *   features/requests/attemptSession.ts: getAttemptSession (T7; mocked).
 * - expo-router: useFocusEffect, useLocalSearchParams and router (mocked).
 *
 * Strings asserted (spec-wrapped.md line numbers):
 * - No text, accessibility copy or input matching /price|fare|cost|amount|currency|EGP/i
 *   (AC6 lines 66, 761, 949; plan-wrapped.md line 309 explicitly applies this to the UI).
 * - Loaded-screen anchors: "Request seat" (D1, line 362; existing Board label),
 *   "Send request", "Edit" and "Pickup preference" (R1, lines 654–655),
 *   "View my trips" (R2, line 656), "Requests · 1", "Riders · 1", "Omar H." and
 *   "Sara N." (R4, lines 329–331, 658; fixture counts and names),
 *   "Accept request" (R5) and "Seat confirmed" (R7, lines 412, 663).
 */
import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, type RenderResult } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { RideBoard } from '../../features/rides/RideBoard';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RideProjection, RidesApi } from '../../features/rides/api';
import { RequestSeatScreen } from '../../features/requests/RequestSeatScreen';
import { RideRequestsScreen } from '../../features/requests/RideRequestsScreen';
import { RequestDetailScreen } from '../../features/requests/RequestDetailScreen';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { type MyRideStatus, type OwnerRequestView, type RequestsApi, type RequestView, type RideRequestsPage } from '../../features/requests/api';

jest.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ id: 'ride-1' }),
  router: { push: () => {}, replace: () => {}, back: () => {}, canGoBack: () => false },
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
}), { virtual: true });

const driver = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const rider = { display: 'Omar H.', initials: 'OH', member_since: 'Nov 2026', phone_verified: true };
const route = { id: 'route-1', fromName: 'Maadi', toName: 'New Cairo' };
const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'ABCD2345', route_id: route.id, direction: 'a_to_b',
  from_name: route.fromName, from_area: null, to_name: route.toName, to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: driver.display, owner_initials: driver.initials, owner_member_since: driver.member_since,
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const ownRide = { ...ride, is_own: true };
const request = {
  request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
  created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null,
  ride_id: ride.ride_id, ride_date: ride.ride_date, ride, pickup_text: 'Corner of 9th',
  message: 'Good morning', day_state: 'available', series_id: 'series-1',
  series_repeat: 'weekdays', series_status: 'active', hold: null, last_cancel_reason: null,
} as const;
const riderRequest: RequestView = {
  ...request, role: 'rider', driver, client_request_id: 'key-1', cancellable: false,
};
const ownerRequest: OwnerRequestView = { ...request, role: 'owner', rider, ride: ownRide };
const confirmed: RequestView = {
  ...riderRequest, state: 'accepted', decided_at: '2026-11-21T20:00:00Z',
  hold: { state: 'confirmed', by: null, cancelled_at: null }, cancellable: true,
};
const status: MyRideStatus = {
  ride, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [],
};
const requestsPage: RideRequestsPage = {
  ride: ownRide, day_state: 'available',
  series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
  pending: [ownerRequest], recent: [],
  riders: [{
    request_id: 'req-2', rider: { ...rider, display: 'Sara N.', initials: 'SN' },
    seats: 2, hold_state: 'confirmed', by: null, cancelled_at: null,
  }],
  cancellable_days: [{
    ride_id: ride.ride_id, ride_date: ride.ride_date, departure_time: ride.departure_time, seats_taken: 2,
  }],
};

function start(element: ReactElement, view: RequestView | OwnerRequestView = riderRequest) {
  const ridesApi = {
    listRides: jest.fn(async () => [ride]),
    getRide: jest.fn(async () => ride),
  } as unknown as RidesApi;
  const api = {
    canRequest: jest.fn(async () => 'ok'),
    getMyRideStatus: jest.fn(async () => status),
    getSeatRequest: jest.fn(async () => view),
    listRideRequests: jest.fn(async () => requestsPage),
  } as unknown as RequestsApi;
  mockReaders = api;
  return render(<RidesApiProvider api={ridesApi}>
    <RequestsApiProvider api={api}>{element}</RequestsApiProvider>
  </RidesApiProvider>);
}

type RenderedNode = RenderResult['container']['children'][number];
const fareCopy = /price|fare|cost|amount|currency|EGP/i;

function expectNoFare({ container }: RenderResult) {
  const copy: string[] = [];
  function walk(node: RenderedNode): string {
    if (typeof node === 'string') {
      copy.push(node);
      return node;
    }
    const { accessibilityLabel, accessibilityHint, accessibilityValue, placeholder, value,
      defaultValue, 'aria-label': ariaLabel, 'aria-valuetext': ariaValueText } = node.props;
    for (const field of [accessibilityLabel, accessibilityHint, accessibilityValue?.text,
      ariaLabel, ariaValueText, placeholder, value, defaultValue]) {
      if (typeof field === 'string') copy.push(field);
    }
    const childText = node.children.map(walk).join('');
    // A label can span nested Text nodes and still read as one word.
    if (node.type === 'Text' || node.type === 'RCTText') copy.push(childText);
    return childText;
  }

  walk(container);
  expect(copy.filter(value => fareCopy.test(value))).toEqual([]);
}

test('AC6 D1 Board renders no fare copy or input', async () => {
  const rendered = await start(<RideBoard route={route} />);
  await screen.findByRole('button', { name: 'Request seat' });
  expectNoFare(rendered);
});

test('AC6 R1 request form and pickup editor render no fare copy or input', async () => {
  const rendered = await start(<RequestSeatScreen rideId={ride.ride_id} />);
  await screen.findByRole('button', { name: 'Send request' });
  expectNoFare(rendered);

  await fireEvent.press(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('textbox', { name: 'Pickup preference' })).toBeTruthy();
  expectNoFare(rendered);
});

test('AC6 R4 Requests and Riders tabs render no fare copy or input', async () => {
  const rendered = await start(<RideRequestsScreen rideId={ride.ride_id} />);
  await screen.findByText('Requests · 1');
  expect(screen.getByText('Omar H.')).toBeTruthy();
  expectNoFare(rendered);

  await fireEvent.press(screen.getByText('Riders · 1'));
  await screen.findByText('Sara N.');
  expectNoFare(rendered);
});

test.each([
  { frame: 'R2', view: riderRequest, ready: () => screen.findByRole('button', { name: 'View my trips' }) },
  { frame: 'R5', view: ownerRequest, ready: () => screen.findByRole('button', { name: 'Accept request' }) },
  { frame: 'R7', view: confirmed, ready: () => screen.findByText('Seat confirmed') },
])('AC6 $frame request detail renders no fare copy or input', async ({ view, ready }) => {
  const rendered = await start(<RequestDetailScreen requestId={view.request_id} />, view);
  await ready();
  expectNoFare(rendered);
});
