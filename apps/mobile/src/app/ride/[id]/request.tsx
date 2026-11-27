import { useLocalSearchParams } from 'expo-router';
import { RequestSeatScreen } from '../../../features/requests/RequestSeatScreen';

export default function RequestSeatRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RequestSeatScreen rideId={id} />;
}
