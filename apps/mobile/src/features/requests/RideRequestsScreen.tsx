import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner } from '../../components/Banner';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/States';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import { formatRideDate } from '../rides/format';
import { RideAvatar, RideBadge, RideButton, RideSymbol } from '../rides/RidePresentation';
import { RideCard, RideChoice, RideSegments, RideText, rideStyles } from '../rides/RideScreen';
import { RequestsError, type OwnerRequestView, type PersonView, type RequestDecision, type RideRequestsPage } from './api';
import { CancelSheet } from './CancelSheet';
import { RequestRideSummary } from './RequestSeatForm';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const rides = strings.rides;

type Tab = 'requests' | 'riders';
type Action = { requestId: string; decision: RequestDecision };
type Row =
  | { kind: 'pending'; request: OwnerRequestView }
  | { kind: 'recent'; request: RideRequestsPage['recent'][number] }
  | { kind: 'rider'; request: RideRequestsPage['riders'][number] };

const cancelledAtFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

export function RideRequestsScreen({ rideId }: { rideId: string }) {
  return <RideRequests key={rideId} rideId={rideId} />;
}

function RideRequests({ rideId }: { rideId: string }) {
  const api = useRequestsApi();
  const theme = useTheme();
  const mounted = useRef(false);
  const running = useRef(false);
  const [page, setPage] = useState<RideRequestsPage>();
  const [tab, setTab] = useState<Tab>('requests');
  const [failure, setFailure] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const [acceptFailed, setAcceptFailed] = useState<{ requestId: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const run = useCallback(async (action?: Action, fromPull = false) => {
    if (!mounted.current || running.current) return;
    running.current = true;
    setBusy(true);
    if (fromPull) setPulling(true);
    setFailure(undefined);
    setWarning(undefined);
    setAcceptFailed(undefined);

    try {
      if (action) {
        try {
          const result = await api.decideRequest(action.requestId, action.decision);
          if (!mounted.current) return;
          if (result.result === 'seats_unavailable') {
            const { request, seatsLeft } = result;
            const name = request.rider.display.replace(/\s+\p{L}\.$/u, '');
            setAcceptFailed({ requestId: request.request_id,
              text: copy.acceptFailed(name, request.seats, seatsLeft, formatRideDate(request.ride_date)) });
          }
        } catch (error) {
          if (!mounted.current) return;
          if (error instanceof RequestsError && error.code === 'profile_incomplete') throw error;
          setWarning(copy.errors[error instanceof RequestsError ? error.code : 'uncertain']);
        }
      }

      const refreshed = await api.listRideRequests(rideId);
      if (mounted.current) setPage(refreshed);
    } catch (error) {
      if (!mounted.current) return;
      setPage(undefined);
      setCancelOpen(false);
      if (error instanceof RequestsError && error.code === 'profile_incomplete') {
        router.replace('/(onboarding)');
      } else {
        setFailure(error instanceof RequestsError && error.code === 'ride_not_found'
          ? copy.errors.ride_not_found : copy.statusError);
      }
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setPulling(false);
      }
    }
  }, [api, rideId]);

  const refresh = useCallback(() => { void run(); }, [run]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    void Promise.resolve().then(() => { if (active) refresh(); });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [refresh]);
  useFocusEffect(refresh);

  // The reader orders pending requests oldest first and current riders before cancelled history.
  const riderCount = page?.riders.filter(rider => rider.hold_state !== 'cancelled').length ?? 0;
  const rows: Row[] = !page ? [] : tab === 'requests' ? [
    ...page.pending.map<Row>(request => ({ kind: 'pending', request })),
    ...page.recent.map<Row>(request => ({ kind: 'recent', request })),
  ] : page.riders.map(request => ({ kind: 'rider', request }));

  const canCancel = page?.series.status === 'active' && (page.series.repeat === 'weekdays' ||
    page.cancellable_days.some(day => day.ride_id === rideId));
  const showAcceptFailed = acceptFailed && (!page || page.pending.some(request => request.request_id === acceptFailed.requestId));
  const backSize = spacing['space/40'] + spacing['space/4'];

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/ride/[id]', params: { id: rideId } });
  }

  function dismissCancel() {
    setCancelOpen(false);
    refresh();
  }

  return <SafeAreaView style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <View style={[rideStyles.between, { paddingHorizontal: spacing['space/16'] }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={strings.back} onPress={goBack}
        style={{ width: backSize, height: backSize, borderRadius: radius['radius/full'],
          alignItems: 'center', justifyContent: 'center', backgroundColor: theme['bg/elevated'],
          borderWidth: 1, borderColor: theme.separator }}>
        <Icon name="back" size={spacing['space/20']} color={theme['label/primary']} />
      </Pressable>
      <View style={rideStyles.grow}><RideText kind="headline" header align="center">{copy.requestsOnMyRide}</RideText></View>
      <View style={{ width: backSize }} />
    </View>
    {(warning || showAcceptFailed) && <View style={{ padding: spacing['space/16'], paddingBottom: 0 }}>
      {warning && <Banner text={warning} tone="warning" />}
      {showAcceptFailed && <Banner text={acceptFailed.text} tone="warning" />}
    </View>}
    <FlatList testID="ride-requests-scroll" style={rideStyles.grow} contentContainerStyle={rideStyles.content}
      data={rows} keyExtractor={row => `${row.kind}:${row.request.request_id}`}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void run(undefined, true)}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />}
      ListHeaderComponent={<View style={{ gap: spacing['space/16'] }}>
        {!page && !failure && <LoadingState />}
        {failure && <RideCard>
          <RideText>{failure}</RideText>
          <RideButton label={copy.retry} onPress={refresh} disabled={busy} />
        </RideCard>}
        {page && <>
          <RequestRideSummary ride={page.ride} />
          {canCancel && <RideButton label={copy.cancelThisRide} variant="outline" disabled={busy}
            onPress={() => setCancelOpen(true)} />}
          <RideSegments>
            <RideChoice variant="segment" label={copy.requestCount(page.pending.length)}
              selected={tab === 'requests'} onPress={() => setTab('requests')} />
            <RideChoice variant="segment" label={copy.riderCount(riderCount)}
              selected={tab === 'riders'} onPress={() => setTab('riders')} />
          </RideSegments>
        </>}
      </View>}
      renderItem={({ item }) => <RequestRow row={item} busy={busy}
        onDecision={decision => void run({ requestId: item.request.request_id, decision })} />}
    />
    {cancelOpen && page && canCancel && <CancelSheet
      target={{ role: 'owner', seriesId: page.series.series_id, rideId,
        repeat: page.series.repeat, cancellableDays: page.cancellable_days }}
      onClose={dismissCancel} onCancelled={dismissCancel} />}
  </SafeAreaView>;
}

function RiderIdentity({ person, seats }: { person: PersonView; seats: number }) {
  return <>
    <RideAvatar>{person.initials}</RideAvatar>
    <View style={rideStyles.grow}>
      <RideText kind="headline">{person.display}</RideText>
      <RideText kind="footnote" muted>{rides.seatCount(seats)}</RideText>
      <RideText kind="footnote" muted>{rides.noRatings}</RideText>
    </View>
  </>;
}

function RequestRow({ row, busy, onDecision }: {
  row: Row; busy: boolean; onDecision: (decision: RequestDecision) => void;
}) {
  const { request } = row;
  const identity = <RiderIdentity person={request.rider} seats={request.seats} />;

  return <RideCard>
    {row.kind === 'pending' ? <>
      <Pressable accessibilityRole="button" style={rideStyles.row}
        onPress={() => router.push({ pathname: '/request/[id]', params: { id: request.request_id } })}>
        {identity}
        <RideSymbol name="forward" color="label/secondary" />
      </Pressable>
      {request.rider.phone_verified && <RideBadge icon="verified" tone="accent">{rides.phoneVerified}</RideBadge>}
      <View style={rideStyles.row}>
        <RideButton label={copy.decline} variant="outline" compact disabled={busy} onPress={() => onDecision('decline')} />
        <RideButton label={copy.accept} compact disabled={busy} onPress={() => onDecision('accept')} />
      </View>
    </> : <View style={rideStyles.row}>{identity}</View>}
    {row.kind === 'recent' && <RideText kind="footnote" muted>{copy[row.request.state]}</RideText>}
    {row.kind === 'rider' && <RiderHold request={row.request} />}
  </RideCard>;
}

function RiderHold({ request }: { request: RideRequestsPage['riders'][number] }) {
  const { hold_state: state, by, cancelled_at: cancelledAt } = request;
  const status = {
    confirmed: copy.accepted, unavailable: copy.rideNotAvailable, departed: copy.rideLeft,
    cancelled: by === 'owner' ? 'Cancelled by you' : `Cancelled by ${request.rider.display}`,
  }[state];
  return <RideText kind="footnote" muted>{cancelledAt
    ? `${status} · ${cancelledAtFormat.format(new Date(cancelledAt))}` : status}</RideText>;
}
