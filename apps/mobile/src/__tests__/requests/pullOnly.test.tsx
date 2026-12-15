import { expect, jest, test } from '@jest/globals';
import { act, render, screen, userEvent } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import type { RequestsApi } from '../../features/requests/api';
import { RequestDetailScreen } from '../../features/requests/RequestDetailScreen';
import { RequestSeatScreen } from '../../features/requests/RequestSeatScreen';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { RideRequestsScreen } from '../../features/requests/RideRequestsScreen';
import { TripsScreen } from '../../features/requests/TripsScreen';
import type { RideProjection, RidesApi } from '../../features/rides/api';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';

type FocusEffect = () => void | (() => void);
let mockFocus: FocusEffect;
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: FocusEffect) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(() => { mockFocus = effect; }, [effect]);
  },
}));
const mockOwner = Object.freeze({});
let mockReaders: RequestsApi;
jest.mock('../../lib/supabase', () => ({
  getHost: () => ({
    ownerHandle: () => mockOwner,
    dataClient: () => ({ rpc: async (_name: string, args: { p_ride_id: string }) => ({
      data: await mockReaders.getMyRideStatus(args.p_ride_id), error: null,
    }) }),
  }),
}));
jest.mock('../../features/requests/attemptSession', () => ({
  checkSeatOwner: () => 'ok',
  getAttemptSession: async () => ({ userId: 'user-a', owner: mockOwner }),
}));

const driver = { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true };
const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'CODE1234', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: null,
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: driver.display, owner_initials: driver.initials, owner_member_since: driver.member_since,
  owner_phone_verified: driver.phone_verified, car_label: 'Catalogue car · Sedan',
};

function deferred<T>(value: T) {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve: () => resolve(value), reject: () => reject(new Error('Read failed')) };
}

function pullCase<K extends keyof RequestsApi>(
  id: string, element: ReactElement, method: K, result: Awaited<ReturnType<RequestsApi[K]>>,
) {
  return {
    id,
    element,
    setup() {
      const initial = deferred(result);
      const focus = deferred(result);
      const pull = deferred(result);
      const failedPull = deferred(result);
      const read = jest.fn<() => typeof initial.promise>()
        .mockReturnValueOnce(initial.promise)
        .mockReturnValueOnce(focus.promise)
        .mockReturnValueOnce(pull.promise)
        .mockReturnValueOnce(failedPull.promise);
      const api = { [method]: read, listMySeries: async () => ({ series: [] }) } as unknown as RequestsApi;
      return { api, read, initial, focus, pull, failedPull };
    },
  };
}

const cases = [
  pullCase('trips-list', <TripsScreen />, 'listMyTrips', { items: [], next_cursor: null, next: null }),
  pullCase('request-detail-scroll', <RequestDetailScreen requestId="req-1" />, 'getSeatRequest', {
    request_id: 'req-1', seats: 2, state: 'pending', expired_cause: null, closed_by_side: null,
    created_at: '2026-11-21T18:00:00Z', decided_at: null, closed_at: null, ride_id: ride.ride_id,
    ride_date: ride.ride_date, pickup_text: null, message: null, day_state: 'available',
    series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null, last_cancel_reason: null,
    ride, role: 'rider', client_request_id: 'key-1', cancellable: false, driver,
  }),
  pullCase('ride-requests-scroll', <RideRequestsScreen rideId={ride.ride_id} />, 'listRideRequests', {
    ride: { ...ride, is_own: true }, day_state: 'available',
    series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
    pending: [], recent: [], riders: [], cancellable_days: [],
  }),
  pullCase('request-seat-scroll', <RequestSeatScreen rideId={ride.ride_id} />, 'getMyRideStatus', {
    ride, is_owner: false, day_state: 'available', seats_left: 2, can_request: 'ok', requests: [],
  }),
];

test.each(cases)('$id shows the spinner only while a pull is pending', async ({ id, element, setup }) => {
  const { api, read, initial, focus, pull, failedPull } = setup();
  mockReaders = api;
  const refreshing = () => screen.getByTestId(id).props.refreshControl.props.refreshing;
  const user = userEvent.setup();
  await render(<RidesApiProvider api={{} as RidesApi}>
    <RequestsApiProvider api={api}>{element}</RequestsApiProvider>
  </RidesApiProvider>);

  expect(read).toHaveBeenCalledTimes(1);
  expect(refreshing()).toBe(false);
  await act(async () => { initial.resolve(); });

  await act(async () => { mockFocus(); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(refreshing()).toBe(false);
  await act(async () => { focus.resolve(); });

  await user.pullToRefresh(screen.getByTestId(id));
  expect(read).toHaveBeenCalledTimes(3);
  expect(refreshing()).toBe(true);
  await act(async () => { pull.resolve(); });
  expect(refreshing()).toBe(false);

  await user.pullToRefresh(screen.getByTestId(id));
  expect(read).toHaveBeenCalledTimes(4);
  expect(refreshing()).toBe(true);
  await act(async () => { failedPull.reject(); });
  expect(refreshing()).toBe(false);
});
