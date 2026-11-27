import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import SharedRideRoute from '../../app/r/[code]';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RideProjection, RidesApi } from '../../features/rides/api';
import type { MyRideStatus, RequestsApi } from '../../features/requests/api';

const mockPush = jest.fn(); jest.mock('expo-router', () => ({ useFocusEffect: () => {}, useLocalSearchParams: () => ({ code: 'CODE1234' }), router: { push: (href: unknown) => mockPush(href) } }));
const ride: RideProjection = {
 ride_id: 'ride', state: 'available', direction: 'a_to_b', ride_date: '2026-11-22',
 from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, departure_time: '07:30:00',
 departs_at: '2026-11-22T05:30:00Z', duration_minutes: 45, flex_minutes: 0, seats_left: 1, seats_offered: 1,
 owner_display: 'Ahmed M.', owner_initials: 'AM', owner_member_since: 'Nov 2026',
 owner_phone_verified: true, car_label: 'Sedan', repeat: 'once', share_code: 'CODE1234',
 route_id: 'route', created_at: '2026-11-19T09:55:00Z', is_own: false, pickup_note: null, notes: null,
};
let api: RidesApi;
beforeEach(() => { mockPush.mockReset(); api = { resolveSharedRide: jest.fn<RidesApi['resolveSharedRide']>() } as unknown as RidesApi; });
const start = async (statusRide?: RideProjection) => {
 // The T6 provider is optional during the T5 red phase only.
 // eslint-disable-next-line import/no-unresolved
 const provider = await import('../../features/requests/RequestsApiProvider').catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'MODULE_NOT_FOUND' && error.message.startsWith("Cannot find module '../../features/requests/RequestsApiProvider' from ")) return;
  throw error;
 });
 const requestsApi = {
  getMyRideStatus: jest.fn(async (): Promise<MyRideStatus> => {
   if (!statusRide) throw Error('Unexpected status read without a resolved ride');
   return {
    ride: statusRide, is_owner: false, day_state: statusRide.state, seats_left: statusRide.seats_left,
    can_request: statusRide.state === 'available' ? 'ok' : 'ride_unavailable', requests: [],
   };
  }),
  canRequest: jest.fn(async () => 'ok'),
 } as unknown as RequestsApi;
 return render(<RidesApiProvider api={api}>
  {provider ? <provider.RequestsApiProvider api={requestsApi}><SharedRideRoute /></provider.RequestsApiProvider> : <SharedRideRoute />}
 </RidesApiProvider>);
};
test('available resolves to D2 actions', async () => {
 jest.mocked(api.resolveSharedRide).mockResolvedValue({ state: 'available', ride });
 await start(ride);
 expect(await screen.findByRole('button', { name: 'Share on WhatsApp' })).toBeTruthy();
 // Spec 6.2 lines 363–364 and 7 line 404 make the shared button tappable with eligible status.
 expect(await screen.findByRole('button', { name: 'Request a seat' })).not.toBeDisabled(); // TAW-30 T7 checkpoint
});
test('full resolves to D4a and Board with the same direction and day', async () => {
 const fullRide = { ...ride, state: 'full', seats_left: 0 } as const;
 jest.mocked(api.resolveSharedRide).mockResolvedValue({ state: 'full', ride: fullRide });
 await start(fullRide);
 expect(await screen.findByText('This ride is full. Ahmed has no seats left on Sun 22 Nov. Other rides on the same day are listed on the Rides tab.')).toBeTruthy();
 await fireEvent.press(screen.getByRole('button', { name: 'See rides on Sun 22 Nov' }));
 // Spec 7 lines 405 and 408 use the status ride for the existing D4 Board action.
 expect(mockPush).toHaveBeenCalledWith({ pathname: '/', params: { direction: 'a_to_b', day: '2026-11-22', routeId: 'route' } }); // TAW-30 T7 checkpoint
 expect(screen.getByRole('button', { name: 'Post a ride' })).toBeTruthy();
});
test.each(['departed', 'cancelled', 'withdrawn'] as const)('%s resolves to D4b and Board All', async state => {
 const unavailableRide = { ...ride, state, seats_left: 0 };
 jest.mocked(api.resolveSharedRide).mockResolvedValue({ state, ride: unavailableRide });
 await start(unavailableRide);
 if (state === 'withdrawn') {
  // Spec 7 line 407 and 11.2 deviation 20 line 699 give withdrawn days their own banner copy.
  expect(await screen.findByText("This ride isn't available right now.")).toBeTruthy(); // TAW-30 T7 checkpoint
 } else {
  expect(await screen.findByText('This ride is no longer available. It was cancelled or has already left. Shared links always show the latest status.')).toBeTruthy();
 }
 await fireEvent.press(screen.getByRole('button', { name: 'See current rides' }));
 // Spec 7 lines 405 and 408 use the status ride for the existing D4 Board action.
 expect(mockPush).toHaveBeenCalledWith({ pathname: '/', params: { direction: 'a_to_b', day: 'all', routeId: 'route' } }); // TAW-30 T7 checkpoint
});
test('not_found uses D4b without a ride and the default Board direction', async () => { jest.mocked(api.resolveSharedRide).mockResolvedValue({ state: 'not_found' }); await start(); expect(await screen.findByText(/no longer available/i)).toBeTruthy(); expect(screen.queryByText('Ahmed M.')).toBeNull(); await fireEvent.press(screen.getByRole('button', { name: 'See current rides' })); expect(mockPush).toHaveBeenCalledWith({ pathname: '/', params: { day: 'all' } }); });
test('network error shows Retry and resolves again', async () => { jest.mocked(api.resolveSharedRide).mockRejectedValueOnce(Error('private')).mockResolvedValueOnce({ state: 'not_found' }); await start(); await fireEvent.press(await screen.findByRole('button', { name: 'Try again' })); await waitFor(() => expect(api.resolveSharedRide).toHaveBeenCalledTimes(2)); expect(screen.queryByText('private')).toBeNull(); });
