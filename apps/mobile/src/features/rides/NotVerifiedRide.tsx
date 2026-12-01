import { EmptyState } from '../../components/States';
import { strings } from '../../strings';
import { RideScreen } from './RideScreen';

export function NotVerifiedRide({ onBack, purpose = 'post' }: { onBack: () => void; purpose?: 'post' | 'request' }) {
  const copy = purpose === 'request' ? strings.requests : strings.rides;
  return <RideScreen title={purpose === 'request' ? strings.rides.requestASeat : strings.rides.post} onBack={onBack}>
    <EmptyState title={copy.notVerifiedTitle} body={copy.notVerifiedBody} />
  </RideScreen>;
}
