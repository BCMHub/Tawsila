import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorState } from '../../components/States';
import { getHost, type AuthHost } from '../../lib/supabase';
import { strings } from '../../strings';
import { adaptRequestsClient, createRequestsApi, RequestsError } from '../requests/api';
import { checkSeatOwner, getAttemptSession } from '../requests/attemptSession';
import { getPendingAttempt } from '../requests/pendingAttempt';
import { RidesError, type SharedRideResult } from './api';
import { NotVerifiedRide } from './NotVerifiedRide';
import { RideDetail, type RideDetailData } from './RideDetail';
import { RideScreen } from './RideScreen';
import { useRidesApi } from './RidesApiProvider';

function backToBoard() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

type SeatOwner = ReturnType<AuthHost['ownerHandle']>;
type DetailData = Exclude<RideDetailData, { kind: 'ready' }> |
  (Extract<RideDetailData, { kind: 'ready' }> & { owner: SeatOwner; clientRequestId?: string; resume?: () => void });

// D1, D2 and shared links use the same tap-time gate.
export function useRideRequestEntry() {
  const [gate, setGate] = useState<{ kind: 'phone_unverified' | 'error'; rideId: string; owner: SeatOwner }>();
  const active = useRef(false);
  const checking = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function requestSeat(rideId: string, owner: SeatOwner, expectedClientRequestId?: string) {
    if (checking.current || checkSeatOwner(owner) !== 'ok') return;
    checking.current = true;
    try {
      const session = await getAttemptSession(owner);
      if (!active.current || checkSeatOwner(owner) !== 'ok') return;
      const saved = session ? getPendingAttempt(session, rideId) : null;
      if (expectedClientRequestId && saved?.clientRequestId !== expectedClientRequestId) return;
      if (checkSeatOwner(owner) !== 'ok') return;
      const result = saved ? 'ok' : await createRequestsApi(adaptRequestsClient(getHost().dataClient(owner))).canRequest();
      if (!active.current || checkSeatOwner(owner) !== 'ok') return;
      if (result === 'phone_unverified') setGate({ kind: result, rideId, owner });
      else if (result === 'profile_incomplete') {
        router.replace('/(onboarding)');
      } else {
        setGate(undefined);
        const params = saved ? { id: rideId, clientRequestId: saved.clientRequestId } : { id: rideId };
        if (checkSeatOwner(owner) !== 'ok') return;
        router.push({ pathname: '/ride/[id]/request', params });
      }
    } catch (error) {
      if (!active.current || checkSeatOwner(owner) !== 'ok') return;
      if (error instanceof RequestsError && error.code === 'profile_incomplete') {
        router.replace('/(onboarding)');
      } else if (error instanceof RequestsError && error.code === 'phone_unverified') {
        setGate({ kind: 'phone_unverified', rideId, owner });
      } else setGate({ kind: 'error', rideId, owner });
    } finally {
      checking.current = false;
    }
  }

  const dismiss = () => setGate(undefined);
  const gateScreen = gate?.kind === 'phone_unverified' ? <NotVerifiedRide purpose="request" onBack={dismiss} /> :
    gate && <RideScreen title={strings.rides.requestASeat} onBack={dismiss}>
      <ErrorState onRetry={() => void requestSeat(gate.rideId, gate.owner)} />
    </RideScreen>;

  return { requestSeat, gateScreen };
}

function RideDetailRequest({ load, rideId, shared = false }: {
  load: () => Promise<SharedRideResult>; rideId?: string; shared?: boolean;
}) {
  const { requestSeat, gateScreen } = useRideRequestEntry();
  const [data, setData] = useState<DetailData>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const [pulling, setPulling] = useState(false);
  const started = useRef(false);

  const reload = useCallback(() => {
    setData(previous => ({
      kind: 'loading',
      fallback: previous.kind === 'ready' || previous.kind === 'status_error' || previous.kind === 'loading'
        ? previous.fallback : undefined,
    }));
    setRevision(current => current + 1);
  }, []);
  useFocusEffect(useCallback(() => {
    // The initial mount also reads, including when no navigation focus event is emitted.
    if (started.current) reload();
  }, [reload]));

  useEffect(() => {
    let active = true;
    started.current = true;
    const owner = getHost().ownerHandle();

    async function readStatus(id: string) {
      if (checkSeatOwner(owner) !== 'ok') return;
      try {
        const status = await createRequestsApi(adaptRequestsClient(getHost().dataClient(owner))).getMyRideStatus(id);
        if (checkSeatOwner(owner) !== 'ok') return;
        return { kind: 'ready', status } as const;
      } catch (error) {
        if (checkSeatOwner(owner) !== 'ok') return;
        if (error instanceof RequestsError) {
          if (error.code === 'profile_incomplete') return { kind: 'onboarding' } as const;
          if (error.code === 'ride_not_found') return { kind: 'not_found' } as const;
        }
        return { kind: 'status_error' } as const;
      }
    }

    void (async () => {
      try {
        // A listed ride already has its id. Shared links first resolve the code to an id.
        const listedStatus = rideId ? readStatus(rideId) : undefined;
        const detail = await load();
        if (!active || checkSeatOwner(owner) !== 'ok') return;
        if (detail.state === 'not_found') {
          setData({ kind: 'not_found' });
          return;
        }
        const fallback = detail.ride;
        setData({ kind: 'loading', fallback });
        const status = await (listedStatus ?? readStatus(fallback.ride_id));
        if (!active || !status || checkSeatOwner(owner) !== 'ok') return;
        if (status.kind === 'onboarding') {
          router.replace('/(onboarding)');
        } else if (status.kind === 'ready') {
          const id = fallback.ride_id;
          const session = await getAttemptSession(owner);
          if (!active || checkSeatOwner(owner) !== 'ok') return;
          const clientRequestId = session ? getPendingAttempt(session, id)?.clientRequestId : undefined;
          const resume = session && clientRequestId ? () => {
            if (getPendingAttempt(session, id)?.clientRequestId !== clientRequestId) return;
            if (checkSeatOwner(owner) !== 'ok') return;
            router.push({ pathname: '/ride/[id]/request', params: { id, clientRequestId } });
          } : undefined;
          setData({ ...status, fallback, owner, clientRequestId, hasAttempt: !!clientRequestId, resume });
        } else if (status.kind === 'status_error') {
          setData({ kind: 'status_error', fallback });
        } else {
          setData({ kind: 'not_found' });
        }
      } catch (error) {
        if (!active || checkSeatOwner(owner) !== 'ok') return;
        if (error instanceof RidesError && error.code === 'ride_not_found') setData({ kind: 'not_found' });
        else if (error instanceof RidesError && error.code === 'profile_incomplete') router.replace('/(onboarding)');
        else setData({ kind: 'error' });
      } finally {
        if (active) setPulling(false);
      }
    })();

    return () => { active = false; };
  }, [load, revision, rideId]);

  return gateScreen ?? <RideDetail data={data} onBack={backToBoard} shared={shared}
    onRequestSeat={data.kind === 'ready' ? id => void requestSeat(id, data.owner, data.clientRequestId) : undefined}
    onResumeRequest={data.kind === 'ready' ? data.resume : undefined} onRetry={reload}
    refreshing={pulling} onRefresh={() => { setPulling(true); reload(); }} />;
}

export function ListRideRoute() {
  const { id, source } = useLocalSearchParams<{ id: string; source?: string }>();
  const api = useRidesApi();
  const load = useCallback(async (): Promise<SharedRideResult> => {
    const ride = await api.getRide(id, source === 'published' ? 'published' : 'list');
    return { state: ride.state, ride };
  }, [api, id, source]);
  return <RideDetailRequest key={id} load={load} rideId={id} />;
}

export function SharedRideDetail({ code }: { code: string }) {
  const api = useRidesApi();
  const load = useCallback(() => api.resolveSharedRide(code), [api, code]);
  return <RideDetailRequest load={load} shared />;
}
