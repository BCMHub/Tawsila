import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { RideBoard } from '../../features/rides/RideBoard';
import { RidesApiProvider } from '../../features/rides/RidesApiProvider';
import type { RidesApi, RideProjection } from '../../features/rides/api';
import type { RequestsApi } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';

const mockPush = jest.fn(); jest.mock('expo-router', () => ({ router: { push: (href: unknown) => mockPush(href) } }));
const mockOwner = Object.freeze({});
const mockSession = { userId: 'user-a', owner: mockOwner };
let mockOwnerStatus = 'ok';
const mockCanRequest = jest.fn(async () => 'ok');
jest.mock('../../features/requests/attemptSession', () => ({
 getAttemptSession: async () => mockSession,
 checkSeatOwner: () => mockOwnerStatus,
}));
jest.mock('../../lib/supabase', () => ({
 getHost: () => ({
  ownerHandle: () => mockOwner,
  dataClient: () => ({ rpc: async () => ({ data: await mockCanRequest(), error: null, status: 200 }) }),
 }),
}));
const ride = { ride_id: 'ride', share_code: 'CODE1234', route_id: 'route', direction: 'a_to_b', from_name: 'Maadi', from_area: 'South', to_name: 'New Cairo', to_area: 'East', duration_minutes: 45, ride_date: '2026-11-22', departure_time: '07:30:00', departs_at: '2026-11-22T05:30:00Z', flex_minutes: 10, seats_offered: 3, seats_left: 2, repeat: 'weekdays', pickup_note: 'Main gate', notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false, owner_display: 'Ahmed M.', owner_initials: 'AM', owner_member_since: 'Nov 2026', owner_phone_verified: true, car_label: 'Hyundai Elantra · Sedan' } as RideProjection;
let api: RidesApi;
beforeEach(() => { mockPush.mockReset(); mockCanRequest.mockClear(); mockOwnerStatus = 'ok'; api = { listRides: jest.fn(async () => [ride]) } as unknown as RidesApi; });
afterEach(() => { jest.useRealTimers(); });
const start = () => {
 const board = <RideBoard route={{ id: 'route', fromName: 'Maadi', toName: 'New Cairo' }} />;
 const requestsApi = { canRequest: mockCanRequest } as unknown as RequestsApi;
 return render(<RidesApiProvider api={api}>
  <RequestsApiProvider api={requestsApi}>{board}</RequestsApiProvider>
 </RidesApiProvider>);
};
test('D1 renders approved card content and enables Request seat', async () => {
 jest.useFakeTimers({
  now: new Date('2026-11-19T10:00:00Z'),
  doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'hrtime', 'performance'],
 });
 await start(); expect(await screen.findByText('Ahmed M.')).toBeTruthy(); for (const text of ['Phone verified', 'No ratings yet', 'Main gate', 'New Cairo', 'about 45 min', '2 seats left', 'Weekdays', 'Posted 5 min ago']) expect(screen.getByText(text)).toBeTruthy();
 // Spec 6.2 line 362 makes the D1 button tappable on a ride the caller does not own.
 expect(screen.getByRole('button', { name: 'Request seat' })).not.toBeDisabled(); // TAW-30 T7 checkpoint
 expect(screen.getByRole('button', { name: /Notifications/ })).toBeDisabled(); expect(screen.queryByText(/notification dot/i)).toBeNull();
});
test('direction and day controls refetch and pull-to-refresh reloads', async () => {
 await start(); await screen.findByText('Ahmed M.'); await fireEvent.press(screen.getByRole('button', { name: 'To Maadi' })); await fireEvent.press(screen.getByRole('button', { name: 'Tomorrow' })); fireEvent(screen.getByTestId('rides-list'), 'refresh');
 await waitFor(() => expect(api.listRides).toHaveBeenCalledTimes(4)); expect(screen.getByRole('button', { name: 'Pick a date' })).toBeTruthy();
});
test('D3 empty actions change day or start posting and retain car entry points', async () => {
 jest.mocked(api.listRides).mockResolvedValue([]); await start(); expect(await screen.findByText(/No rides to New Cairo/)).toBeTruthy(); await fireEvent.press(screen.getByRole('button', { name: 'Try another day' })); expect(screen.getByRole('dialog')).toBeTruthy(); await fireEvent.press(screen.getByRole('button', { name: 'Post a ride' })); expect(mockPush).toHaveBeenCalledWith('/post'); expect(screen.getByRole('button', { name: /car/i })).toBeTruthy();
});
test('list failure is sanitized and Retry reloads', async () => {
 jest.mocked(api.listRides).mockRejectedValueOnce(Error('private')); await start(); await fireEvent.press(await screen.findByRole('button', { name: 'Try again' })); await waitFor(() => expect(api.listRides).toHaveBeenCalledTimes(2)); expect(screen.queryByText('private')).toBeNull();
});

test('T7 retained Board seat entry is inert after owner loss', async () => {
 await start();
 const button = await screen.findByRole('button', { name: 'Request seat' });
 const enter = button.props.onClick ?? button.props.onPress;
 mockOwnerStatus = 'stale';
 await act(async () => { enter(); });
 expect(mockCanRequest).not.toHaveBeenCalled();
 expect(mockPush).not.toHaveBeenCalled();
});
