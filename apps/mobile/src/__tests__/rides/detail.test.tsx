import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { ListRideRoute } from '../../features/rides/RideDetailRoute';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RideProjection, RidesApi } from '../../features/rides/api';
import type { MyRideStatus, RequestsApi } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { WithSafeArea } from '../requests/withSafeArea';

jest.mock('expo-router', () => ({
 useFocusEffect: () => {},
 useLocalSearchParams: () => ({ id: 'ride' }),
}));

const mockOwner = Object.freeze({});
const mockSession = { userId: 'user-a', owner: mockOwner };
let mockReaders: RequestsApi;
jest.mock('../../features/requests/attemptSession', () => ({
 getAttemptSession: async () => mockSession,
 checkSeatOwner: () => 'ok',
}));
jest.mock('../../lib/supabase', () => ({
 getHost: () => ({
  ownerHandle: () => mockOwner,
  dataClient: () => ({ rpc: async (_name: string, args: { p_ride_id: string }) => ({
   data: await mockReaders.getMyRideStatus(args.p_ride_id), error: null,
  }) }),
 }),
}));
const ride: RideProjection = {
 ride_id: 'ride', state: 'available', from_name: 'Maadi', from_area: 'South', to_name: 'New Cairo',
 to_area: 'East', duration_minutes: 45, ride_date: '2026-11-22', departure_time: '07:30:00',
 flex_minutes: 10, seats_left: 2, seats_offered: 2, pickup_note: 'Main gate', notes: 'Quiet ride',
 owner_display: 'Ahmed M.', owner_initials: 'AM', owner_member_since: 'Nov 2026',
 owner_phone_verified: true, car_label: 'Hyundai Elantra · Sedan', repeat: 'once', share_code: 'CODE1234',
 route_id: 'route', direction: 'a_to_b', departs_at: '2026-11-22T05:30:00Z',
 created_at: '2026-11-19T09:55:00Z', is_own: false,
};

async function start(statusRide = ride) {
 const ridesApi = { getRide: jest.fn(async () => statusRide) } as unknown as RidesApi;
 const requestsApi = {
  getMyRideStatus: jest.fn(async (): Promise<MyRideStatus> => ({
   ride: statusRide, is_owner: false, day_state: statusRide.state, seats_left: statusRide.seats_left,
   can_request: statusRide.state === 'available' ? 'ok' : 'ride_unavailable', requests: [],
  })),
  canRequest: jest.fn(async () => 'ok'),
 } as unknown as RequestsApi;
 mockReaders = requestsApi;
 return render(<RidesApiProvider api={ridesApi}>
  <RequestsApiProvider api={requestsApi}><ListRideRoute /></RequestsApiProvider>
 </RidesApiProvider>, { wrapper: WithSafeArea });
}

test('D2 shows route, owner privacy details and only approved actions', async () => {
 await start();
 const share = await screen.findByRole('button', { name: 'Share on WhatsApp' });
 for (const text of ['Main gate', 'Quiet ride', 'No ratings yet · since Nov 2026', 'Hyundai Elantra · Sedan', '2 seats left']) expect(screen.getByText(text)).toBeTruthy();
 // Spec 6.2 lines 363–364 and 7 line 404 make the D2 button tappable with eligible status.
 expect(await screen.findByRole('button', { name: 'Request a seat' })).not.toBeDisabled(); // TAW-30 T7 checkpoint
 expect(screen.queryByRole('button', { name: 'More options' })).toBeNull();
 await fireEvent.press(share);
 // Spec 7 line 404 keeps Share usable for this available ride status.
 const sheet = within(screen.getByTestId('share-sheet'));
 expect(sheet.getByRole('button', { name: 'Open WhatsApp' })).toBeTruthy(); // TAW-30 T7 checkpoint
});
test('full detail shows the D4a banner and does not offer sharing', async () => {
 await start({ ...ride, state: 'full', seats_left: 0 });
 const banner = await screen.findByRole('alert');
 expect(banner).toHaveTextContent('This ride is full. Ahmed has no seats left on Sun 22 Nov. Other rides on the same day are listed on the Rides tab.');
 expect(screen.queryByRole('button', { name: 'Share on WhatsApp' })).toBeNull();
});
test.each(['departed', 'cancelled', 'withdrawn'] as const)('non-available %s detail shows the D4b banner and does not offer sharing', async state => {
 await start({ ...ride, state, seats_left: 0 });
 const banner = await screen.findByRole('alert');
 if (state === 'withdrawn') {
  // Spec 7 line 407 and 11.2 deviation 20 line 699 give withdrawn days their own banner copy.
  expect(banner).toHaveTextContent("This ride isn't available right now."); // TAW-30 T7 checkpoint
 } else {
  expect(banner).toHaveTextContent('This ride is no longer available. It was cancelled or has already left. Shared links always show the latest status.');
 }
 expect(screen.queryByRole('button', { name: 'Share on WhatsApp' })).toBeNull();
});
