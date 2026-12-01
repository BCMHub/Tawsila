import { useLocalSearchParams } from 'expo-router';
import { RideRequestsScreen } from '../../../features/requests/RideRequestsScreen';

export default function RideRequestsRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RideRequestsScreen rideId={id} />;
}
