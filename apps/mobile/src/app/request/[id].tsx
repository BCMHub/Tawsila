import { useLocalSearchParams } from 'expo-router';
import { RequestDetailScreen } from '../../features/requests/RequestDetailScreen';

export default function RequestDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RequestDetailScreen requestId={id} />;
}
