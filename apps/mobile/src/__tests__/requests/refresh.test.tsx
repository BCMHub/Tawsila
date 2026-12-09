/**
 * TAW-30 T5 refresh contract (plan-wrapped.md 307–309 P-F8; spec-wrapped.md 403).
 * New modules/exports: RequestSeatScreen({ rideId }), RequestDetailScreen({ requestId }),
 * RideRequestsScreen({ rideId }), TripsScreen(), RequestsApiProvider({ api, children }) /
 * useRequestsApi(), and the requests API types below (spec 5.7, 11.1, 11.3).
 * R1 uses attemptSession.getAttemptSession and real pendingAttempt.savePendingAttempt /
 * clearPendingAttempts. Its attempt-bound client calls get_request_by_client_id with the saved key
 * (spec 333–334, 369–373, 420–422). Existing ListRideRoute / SharedRideDetail, RidesApiProvider
 * and rides API types cover the TAW-29 reads alongside status (404–406).
 * The focus callback mock follows trips.test.tsx. Refresh testIDs from committed suites:
 * "ride-detail-scroll" (D2/shared), "request-detail-scroll" (R2/R5/R7/R8),
 * "ride-requests-scroll" (R4), "trips-list" (R3). Proposed R1 testID: "request-seat-scroll".
 * Strings asserted (spec-wrapped.md lines):
 * - D2/shared "2 seats left", "No seats left" (407–408, 801; TAW-29 strings.ts 114, 123).
 * - R1 "Send request" (655), "This ride has no free seats now" (372), "Checking your request…",
 *   "Retry" (369–370), and "Add seat", "Remove seat", "Edit" (654–655).
 * - R2 "Cancel request" (656), R5 "Accept request", "Decline", fixture "Corner of 9th" (661),
 *   R7 "Seat confirmed" / "Ride not available right now" (663–664, 804), R8
 *   "Other rides on Sun 22 Nov" / "Other rides" (666–667), "Sherif couldn't take you" (687).
 * - R4 "Requests · 1" / "Requests · 0" (658), Trips "Request sent" / hero pill "Confirmed"
 *   (412–413, 657), "0 riders on upcoming days" / "2 riders on upcoming days" (695).
 */

import { RequestSeatScreen } from '../../features/requests/RequestSeatScreen';
import { RequestDetailScreen } from '../../features/requests/RequestDetailScreen';
import { RideRequestsScreen } from '../../features/requests/RideRequestsScreen';
import { TripsScreen } from '../../features/requests/TripsScreen';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { clearPendingAttempts, savePendingAttempt, type AttemptRpcResponse } from '../../features/requests/pendingAttempt';
import { type MyRideStatus, type MySeriesResult, type OwnerRequestView, type RequestsApi, type RequestGate, type RequestTab, type RequestView, type RideRequestsPage, type TripsResult } from '../../features/requests/api';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, render, screen, userEvent, waitFor, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { ListRideRoute, SharedRideDetail } from '../../features/rides/RideDetailRoute';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RideProjection, RidesApi } from '../../features/rides/api';

type FocusEffect = () => void | (() => void);
let mockFocus: FocusEffect | undefined;
const mockNavigate = jest.fn<(href: unknown) => void>();
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: FocusEffect) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(() => {
      mockFocus = effect;
      return effect();
    }, [effect]);
  },
  useLocalSearchParams: () => ({ id: 'ride-1' }),
  router: { push: mockNavigate, replace: mockNavigate, back: () => {}, canGoBack: () => false },
}));

const mockOwner = Object.freeze({});
const mockSession = { userId: 'user-a', owner: mockOwner };
jest.mock('../../features/requests/attemptSession', () => ({
  checkSeatOwner: () => 'ok',
  getAttemptSession: async () => mockSession,
}), { virtual: true });

const mockAttemptRpc = jest.fn<(name: string, args?: Record<string, unknown>) => Promise<AttemptRpcResponse>>();
let mockReaders: Apis['requests'];
jest.mock('../../lib/supabase', () => ({
  getHost: () => ({
    ownerHandle: () => mockOwner,
    dataClient: () => ({ rpc: async (name: string, args?: Record<string, unknown>) => {
      if (name === 'get_my_ride_status') {
        return { data: await mockReaders.getMyRideStatus(String(args?.p_ride_id)), error: null, status: 200 };
      }
      if (name === 'can_request') return { data: await mockReaders.canRequest(), error: null, status: 200 };
      return mockAttemptRpc(name, args);
    } }),
  }),
}));

const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'CODE1234', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: 'Sherif E.', owner_initials: 'SE', owner_member_since: 'Oct 2026',
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const ownerRide = { ...ride, is_own: true };
const status: MyRideStatus = {
  ride, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [],
};
const full: MyRideStatus = {
  ...status, ride: { ...ride, state: 'full', seats_left: 0 },
  day_state: 'full', seats_left: 0, can_request: 'ride_unavailable',
};

const request = {
  request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
  created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null, ride_id: ride.ride_id,
  ride_date: ride.ride_date, pickup_text: 'Corner of 9th', message: null, day_state: 'available',
  series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null, last_cancel_reason: null,
} as const;
const riderRequest: RequestView = {
  ...request, ride, role: 'rider', client_request_id: 'key-1', cancellable: false,
  driver: { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true },
};
const ownerRequest: OwnerRequestView = {
  ...request, ride: ownerRide, role: 'owner',
  rider: { display: 'Omar H.', initials: 'OH', member_since: 'Nov 2026', phone_verified: true },
};
const decisionTime = '2026-11-22T00:02:00Z';
const confirmedHold = { state: 'confirmed', by: null, cancelled_at: null } as const;
const confirmed: RequestView = {
  ...riderRequest, state: 'accepted', decided_at: decisionTime, hold: confirmedHold, cancellable: true,
};
const declined: RequestView = {
  ...riderRequest, state: 'declined', decided_at: '2026-11-21T20:00:00Z',
  closed_at: '2026-11-21T20:00:00Z', closed_by_side: 'owner',
};
const rideRequests: RideRequestsPage = {
  ride: ownerRide, day_state: 'available', series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
  pending: [ownerRequest], recent: [], riders: [], cancellable_days: [],
};

function tripsPage(view: RequestView): TripsResult {
  const item = { type: 'trip' as const, item_key: 'trip:req-1', sort_at: ride.departs_at, request: view };
  return { items: [item], next_cursor: null, next: view.state === 'accepted' ? item : null };
}

const series: MySeriesResult['series'][number] = {
  series_id: 'own-series', repeat: 'weekdays', status: 'active', from_name: 'Maadi', to_name: 'New Cairo',
  direction: 'a_to_b', departure_time: '07:30', first_date: '2026-11-22', seats_offered: 4,
  riders_upcoming: 0, next_ride_id: 'own-ride',
  cancellable_days: [{ ride_id: 'own-ride', ride_date: ride.ride_date, departure_time: ride.departure_time, seats_taken: 0 }],
};

function makeApis() {
  const requests = {
    getMyRideStatus: jest.fn<(id: string) => Promise<MyRideStatus>>().mockResolvedValue(status),
    listRideRequests: jest.fn<(id: string) => Promise<RideRequestsPage>>().mockResolvedValue(rideRequests),
    getSeatRequest: jest.fn<(id: string) => Promise<RequestView | OwnerRequestView>>().mockResolvedValue(riderRequest),
    listMyTrips: jest.fn<(input: { tab: RequestTab }) => Promise<TripsResult>>().mockResolvedValue(tripsPage(riderRequest)),
    listMySeries: jest.fn<() => Promise<MySeriesResult>>().mockResolvedValue({ series: [series] }),
    canRequest: jest.fn<() => Promise<RequestGate>>().mockResolvedValue('ok'),
    getRequestByClientId: jest.fn<(id: string) => Promise<RequestView | null>>().mockResolvedValue(null),
  } satisfies Partial<RequestsApi>;
  const rides = {
    getRide: jest.fn<RidesApi['getRide']>().mockResolvedValue(ride),
    resolveSharedRide: jest.fn<RidesApi['resolveSharedRide']>().mockResolvedValue({ state: 'available', ride }),
    listRides: jest.fn<RidesApi['listRides']>().mockResolvedValue([{ ...ride, ride_id: 'other-ride' }]),
  };
  return { requests, rides };
}
type Apis = ReturnType<typeof makeApis>;

function start(element: ReactElement, api: Apis) {
  mockReaders = api.requests;
  return render(
    <RidesApiProvider api={api.rides as unknown as RidesApi}>
      <RequestsApiProvider api={api.requests as unknown as RequestsApi}>{element}</RequestsApiProvider>
    </RidesApiProvider>,
  );
}

async function focusAgain() {
  const focus = mockFocus;
  if (!focus) throw new Error('Expected a focus callback to be registered');
  await act(async () => { focus(); });
}

beforeEach(() => {
  mockFocus = undefined;
  mockNavigate.mockClear();
  mockAttemptRpc.mockReset();
  clearPendingAttempts();
  jest.useFakeTimers({ now: new Date('2026-11-22T00:00:00Z') });
});

afterEach(() => {
  clearPendingAttempts();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

type ReadSpy = { mock: { calls: readonly unknown[][] } };
function observe(spy: ReadSpy, ...args: unknown[]) {
  return { spy, args, initial: spy.mock.calls.length };
}

type RefreshCase = {
  name: string;
  element: ReactElement;
  scroll: string;
  before: () => Promise<unknown>;
  after: () => void;
  prepare?: (api: Apis) => void;
  change: (api: Apis) => void;
  reads: (api: Apis) => ReturnType<typeof observe>[];
  beforeTrigger?: () => void;
};

const detail = <RequestDetailScreen requestId={request.request_id} />;
const requestSeat = <RequestSeatScreen rideId={ride.ride_id} />;
const refreshCases: RefreshCase[] = [
  ...(['D2', 'shared view'] as const).map((name): RefreshCase => ({
    name,
    element: name === 'D2' ? <ListRideRoute /> : <SharedRideDetail code={ride.share_code} />,
    scroll: 'ride-detail-scroll',
    before: () => screen.findByText('2 seats left'),
    after: () => {
      expect(screen.getByText('No seats left')).toBeTruthy();
      expect(screen.queryByText('2 seats left')).toBeNull();
    },
    change: ({ requests }) => { requests.getMyRideStatus.mockResolvedValue(full); },
    reads: ({ rides, requests }) => [
      name === 'D2' ? observe(rides.getRide, ride.ride_id, 'list') : observe(rides.resolveSharedRide, ride.share_code),
      observe(requests.getMyRideStatus, ride.ride_id),
    ],
  })),
  {
    name: 'R1',
    element: requestSeat,
    scroll: 'request-seat-scroll',
    before: () => screen.findByRole('button', { name: 'Send request' }),
    after: () => {
      expect(screen.getByText('This ride has no free seats now')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
    },
    change: ({ requests }) => { requests.getMyRideStatus.mockResolvedValue(full); },
    reads: ({ requests }) => [observe(requests.getMyRideStatus, ride.ride_id)],
  },
  {
    name: 'R2',
    element: detail,
    scroll: 'request-detail-scroll',
    before: () => screen.findByRole('button', { name: 'Cancel request' }),
    after: () => {
      expect(screen.getByText('Seat confirmed')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull();
    },
    change: ({ requests }) => { requests.getSeatRequest.mockResolvedValue(confirmed); },
    reads: ({ requests }) => [observe(requests.getSeatRequest, request.request_id)],
  },
  {
    name: 'R5',
    element: detail,
    scroll: 'request-detail-scroll',
    prepare: ({ requests }) => { requests.getSeatRequest.mockResolvedValue(ownerRequest); },
    before: () => screen.findByRole('button', { name: 'Accept request' }),
    after: () => {
      expect(screen.getByText('Corner of 9th')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Accept request' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    },
    change: ({ requests }) => {
      requests.getSeatRequest.mockResolvedValue({
        ...ownerRequest, state: 'accepted', decided_at: decisionTime, hold: confirmedHold,
      });
    },
    reads: ({ requests }) => [observe(requests.getSeatRequest, request.request_id)],
  },
  {
    name: 'R7',
    element: detail,
    scroll: 'request-detail-scroll',
    prepare: ({ requests }) => { requests.getSeatRequest.mockResolvedValue(confirmed); },
    before: () => screen.findByText('Seat confirmed'),
    after: () => { expect(screen.getByText('Ride not available right now')).toBeTruthy(); },
    change: ({ requests }) => {
      requests.getSeatRequest.mockResolvedValue({
        ...confirmed, day_state: 'withdrawn', ride: { ...ride, state: 'withdrawn' },
        hold: { ...confirmedHold, state: 'unavailable' },
      });
    },
    reads: ({ requests }) => [observe(requests.getSeatRequest, request.request_id)],
  },
  {
    name: 'R8',
    element: detail,
    scroll: 'request-detail-scroll',
    prepare: ({ requests }) => { requests.getSeatRequest.mockResolvedValue(declined); },
    before: () => screen.findByText('Other rides on Sun 22 Nov'),
    after: () => {
      expect(screen.getByText("Sherif couldn't take you")).toBeTruthy();
      expect(screen.getByText('Other rides')).toBeTruthy();
      expect(screen.queryByText('Other rides on Sun 22 Nov')).toBeNull();
    },
    beforeTrigger: () => { jest.setSystemTime(new Date('2026-11-23T00:00:00Z')); },
    change: ({ requests, rides }) => {
      requests.getSeatRequest.mockResolvedValue({ ...declined, day_state: 'departed', ride: { ...ride, state: 'departed' } });
      rides.listRides.mockResolvedValue([{ ...ride, ride_id: 'another-ride', ride_date: '2026-11-23' }]);
    },
    reads: ({ requests, rides }) => [
      observe(requests.getSeatRequest, request.request_id),
      observe(rides.listRides, expect.objectContaining({ routeId: ride.route_id, direction: ride.direction, day: null })),
    ],
  },
  {
    name: 'R4',
    element: <RideRequestsScreen rideId={ride.ride_id} />,
    scroll: 'ride-requests-scroll',
    before: () => screen.findByText('Requests · 1'),
    after: () => {
      expect(screen.getByText('Requests · 0')).toBeTruthy();
      expect(screen.queryByText('Requests · 1')).toBeNull();
    },
    change: ({ requests }) => {
      requests.listRideRequests.mockResolvedValue({
        ...rideRequests, pending: [],
        recent: [{ request_id: request.request_id, rider: ownerRequest.rider, seats: request.seats,
          state: 'declined', closed_by_side: 'owner', closed_at: decisionTime }],
      });
    },
    reads: ({ requests }) => [observe(requests.listRideRequests, ride.ride_id)],
  },
  {
    name: 'Trips',
    element: <TripsScreen />,
    scroll: 'trips-list',
    before: async () => {
      await screen.findByRole('button', { name: 'Request sent' });
      await screen.findByText('0 riders on upcoming days');
    },
    after: () => {
      const hero = within(screen.getByTestId('trips-next'));
      expect(hero.getByText('Confirmed')).toBeTruthy();
      expect(hero.getByRole('button', { name: /^View ride from / })).toBeTruthy();
      expect(screen.queryByTestId('trip:req-1')).toBeNull();
      expect(screen.getByText('2 riders on upcoming days')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Request sent' })).toBeNull();
    },
    change: ({ requests }) => {
      requests.listMyTrips.mockResolvedValue(tripsPage(confirmed));
      requests.listMySeries.mockResolvedValue({ series: [{
        ...series, riders_upcoming: 2, cancellable_days: [{ ...series.cancellable_days[0], seats_taken: 2 }],
      }] });
    },
    reads: ({ requests }) => [
      observe(requests.listMyTrips, expect.objectContaining({ tab: 'upcoming' })), observe(requests.listMySeries),
    ],
  },
];

const triggerCases = refreshCases.flatMap(refreshCase => (['focus', 'pull-to-refresh'] as const)
  .map(trigger => ({ ...refreshCase, trigger })));

test.each(triggerCases)('P-F8 / spec 7: $name rereads on $trigger and does not poll', async scenario => {
  const api = makeApis();
  scenario.prepare?.(api);
  await start(scenario.element, api);
  await scenario.before();

  const reads = scenario.reads(api);
  for (const { initial } of reads) expect(initial).toBeGreaterThan(0);
  const idleReads = [...Object.values<ReadSpy>(api.requests), ...Object.values(api.rides), mockAttemptRpc]
    .map(spy => observe(spy));
  scenario.change(api);

  await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000); });
  for (const { spy, initial } of idleReads) expect(spy).toHaveBeenCalledTimes(initial);

  scenario.beforeTrigger?.();
  if (scenario.trigger === 'focus') await focusAgain();
  else await userEvent.setup().pullToRefresh(screen.getByTestId(scenario.scroll));

  await waitFor(() => {
    for (const { spy, args, initial } of reads) {
      expect(spy.mock.calls.length).toBeGreaterThan(initial);
      expect(spy).toHaveBeenLastCalledWith(...args);
    }
    scenario.after();
  });
});

function expectLockedAttempt() {
  expect(screen.getByText('Checking your request…')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  for (const name of ['Send request', 'Add seat', 'Remove seat', 'Edit']) {
    expect(screen.getByRole('button', { name })).toBeDisabled();
  }
}

test('P-F8 / spec 6.2 F15 and 7: R1 focus with an unsettled attempt only looks up the saved key and keeps inputs locked', async () => {
  const lookupArgs = ['get_request_by_client_id', { p_client_request_id: 'key-1' }];
  mockAttemptRpc
    .mockResolvedValueOnce({ data: null, error: { message: 'unauthorized' }, status: 401 })
    .mockRejectedValueOnce(new Error('network unavailable'));

  savePendingAttempt({
    rideId: ride.ride_id, clientRequestId: 'key-1', seats: 2, pickupText: 'Corner of 9th', message: null,
  }, mockSession);

  const api = makeApis();
  api.requests.getMyRideStatus.mockResolvedValue({ ...status, can_request: 'phone_unverified' });
  await start(requestSeat, api);
  await waitFor(expectLockedAttempt);
  expect(mockAttemptRpc.mock.calls).toEqual([lookupArgs]);

  await act(async () => { jest.advanceTimersByTime(5 * 60 * 1000); });
  expect(mockAttemptRpc.mock.calls).toEqual([lookupArgs]);
  await focusAgain();
  await waitFor(expectLockedAttempt);

  expect(mockAttemptRpc.mock.calls).toEqual([lookupArgs, lookupArgs]);
  expect(api.requests.getMyRideStatus).not.toHaveBeenCalled();
  expect(api.requests.canRequest).not.toHaveBeenCalled();
  expect(api.requests.getRequestByClientId).not.toHaveBeenCalled();
  expect(api.rides.getRide).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
});
