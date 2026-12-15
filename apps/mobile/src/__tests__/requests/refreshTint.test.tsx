import { expect, jest, test } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import type { RequestsApi } from '../../features/requests/api';
import { RequestDetailLayout } from '../../features/requests/RequestDetailScreen';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { RequestSeatLayout } from '../../features/requests/RequestSeatForm';
import { RideRequestsScreen } from '../../features/requests/RideRequestsScreen';
import { TripsScreen } from '../../features/requests/TripsScreen';
import { DetailScreen } from '../../features/rides/RideDetail';
import { light } from '../../theme';

jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
jest.mock('../../features/requests/attemptSession', () => ({ checkSeatOwner: () => 'ok',
  getAttemptSession: async () => null }));

const onRefresh = () => {};
const api = {
  listRideRequests: () => new Promise<never>(() => {}),
  listMyTrips: async () => ({ items: [], next_cursor: null, next: null }),
  listMySeries: async () => ({ series: [] }),
} satisfies Partial<RequestsApi>;

test.each([
  { id: 'request-detail-scroll', element: <RequestDetailLayout refreshing={false} onRefresh={onRefresh} /> },
  { id: 'request-seat-scroll', element: <RequestSeatLayout refreshing={false} refresh={onRefresh} onBack={() => {}} /> },
  { id: 'ride-detail-scroll', element: <DetailScreen title="Ride detail" refreshing={false} onRefresh={onRefresh}>{null}</DetailScreen> },
  { id: 'ride-requests-scroll', element: <RideRequestsScreen rideId="ride" /> },
  { id: 'trips-list', element: <TripsScreen /> },
])('$id uses the brand color for its pull-to-refresh spinner', async ({ id, element }) => {
  await render(<RequestsApiProvider api={api as unknown as RequestsApi}>{element}</RequestsApiProvider>);

  expect(screen.getByTestId(id).props.refreshControl?.props.tintColor).toBe(light['brand/primary']);
});

test('ride detail without a refresh handler has no refresh control', async () => {
  await render(<DetailScreen title="Ride detail" refreshing={false}>{null}</DetailScreen>);

  expect(screen.getByTestId('ride-detail-scroll').props.refreshControl).toBeUndefined();
});
