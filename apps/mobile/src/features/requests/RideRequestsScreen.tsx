import { router, useFocusEffect } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner } from '../../components/Banner';
import { LoadingState } from '../../components/States';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import { formatRideDate, formatRideTime } from '../rides/format';
import { RideAvatar, RideButton, RideSymbol } from '../rides/RidePresentation';
import { RideCard, RideText, rideStyles } from '../rides/RideScreen';
import { RequestsError, type OwnerRequestView, type PersonView, type RequestDecision, type RideRequestsPage } from './api';
import { CancelSheet } from './CancelSheet';
import { CtaBar, InlineRequestNav, PhoneVerifiedPill, RequestButton, RideStatusPill, SectionCard, SegmentedControl } from './RequestUi';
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

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/ride/[id]', params: { id: rideId } });
  }

  function dismissCancel() {
    setCancelOpen(false);
    refresh();
  }

  return <SafeAreaView edges={canCancel ? ['top', 'left', 'right'] : undefined}
    style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <InlineRequestNav title={page ? copy.rideRequestsTitle(formatRideDate(page.ride.ride_date), page.ride.to_name)
      : copy.requestsOnMyRide} onBack={goBack} />
    {(showAcceptFailed || warning) && <View style={styles.warning}>
      {showAcceptFailed && <Banner text={acceptFailed.text} tone="warning" />}
      {warning && <Banner text={warning} tone="warning" />}
    </View>}
    <FlatList testID="ride-requests-scroll" style={rideStyles.grow}
      contentContainerStyle={[rideStyles.content, styles.content, (showAcceptFailed || warning) && styles.contentAfterWarning]}
      data={rows} keyExtractor={row => `${row.kind}:${row.request.request_id}`}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void run(undefined, true)}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />}
      ListHeaderComponent={<View style={styles.header}>
        {!page && !failure && <LoadingState />}
        {failure && <RideCard>
          <RideText>{failure}</RideText>
          <RideButton label={copy.retry} onPress={refresh} disabled={busy} />
        </RideCard>}
        {page && <>
          <RideRequestsSummary page={page} />
          <SegmentedControl<Tab> options={[
            { value: 'requests', label: copy.requestCount(page.pending.length) },
            { value: 'riders', label: copy.riderCount(riderCount) },
          ]} value={tab} disabled={false} onChange={setTab} />
        </>}
      </View>}
      renderItem={({ item }) => <RequestRow row={item} busy={busy}
        onDecision={decision => void run({ requestId: item.request.request_id, decision })} />}
    />
    {canCancel && <CtaBar>
      <RequestButton label={copy.cancelThisRide} variant="outline" disabled={busy} onPress={() => setCancelOpen(true)} />
    </CtaBar>}
    {cancelOpen && page && canCancel && <CancelSheet
      target={{ role: 'owner', seriesId: page.series.series_id, rideId,
        repeat: page.series.repeat, cancellableDays: page.cancellable_days }}
      onClose={dismissCancel} onCancelled={dismissCancel} />}
  </SafeAreaView>;
}

const closedDayLabels = {
  cancelled: copy.rideCancelled,
  departed: copy.rideLeft,
  withdrawn: copy.rideNotAvailable,
};

function RideRequestsSummary({ page }: { page: RideRequestsPage }) {
  const { ride, day_state: dayState, pending } = page;
  const open = dayState === 'available' && ride.seats_left > 0;
  const status = dayState === 'available' || dayState === 'full'
    ? (open ? copy.open : undefined)
    : closedDayLabels[dayState];
  const availability = pending.length > 0 ? copy.requestsWaiting(pending.length)
    : ride.seats_left > 0 ? rides.seatsLeft(ride.seats_left) : undefined;

  return <SectionCard>
    <View style={rideStyles.between}>
      <View style={styles.shrink}>
        <RideText kind="headline">{copy.rideRequestsRoute(ride.from_name, ride.to_name)}</RideText>
      </View>
      {status && <RideStatusPill label={status} open={open} />}
    </View>
    <RideText kind="subheadline" muted>{copy.rideRequestsDeparture(formatRideTime(ride.departure_time), ride.repeat)}</RideText>
    <View style={styles.seats}>
      <RideText kind="footnoteSemibold" muted>{copy.seats}</RideText>
      <RideText kind="title3">{copy.seatsFilled(ride.seats_offered - ride.seats_left, ride.seats_offered)}</RideText>
      {availability && <RideText kind="subheadline" color="brand/primary">{availability}</RideText>}
    </View>
  </SectionCard>;
}

function RiderIdentity({ person }: { person: PersonView }) {
  return <>
    <RideAvatar>{person.initials}</RideAvatar>
    <View style={rideStyles.grow}>
      <View style={styles.nameRow}>
        <View style={styles.shrink}><RideText kind="subheadlineSemibold">{person.display}</RideText></View>
        {person.phone_verified && <PhoneVerifiedPill />}
      </View>
      <RideText kind="footnote" muted>{person.phone_verified ? copy.verifiedRiderRatings : rides.noRatings}</RideText>
    </View>
  </>;
}

function RequestTag({ text }: { text: string }) {
  const theme = useTheme();
  return <View style={[styles.tag, { backgroundColor: theme['fill/tertiary'] }]}>
    <SymbolView name={{ ios: 'tag', android: 'sell', web: 'sell' }}
      size={spacing['space/16']} tintColor={theme['brand/primary']} accessible={false} />
    <View style={rideStyles.grow}><RideText kind="subheadline">{text}</RideText></View>
  </View>;
}

function RequestRow({ row, busy, onDecision }: {
  row: Row; busy: boolean; onDecision: (decision: RequestDecision) => void;
}) {
  const { request } = row;
  const identity = <RiderIdentity person={request.rider} />;
  const seats = rides.seatCount(request.seats);

  return <SectionCard>
    {row.kind === 'pending' ?
      <Pressable accessibilityRole="button" style={styles.personRow}
        onPress={() => router.push({ pathname: '/request/[id]', params: { id: request.request_id } })}>
        {identity}
        <RideSymbol name="forward" color="label/tertiary" />
      </Pressable> : <View style={styles.personRow}>{identity}</View>}
    <RequestTag text={row.kind === 'pending' ? copy.requestMessageTag(seats, row.request.message) : seats} />
    {row.kind === 'pending' && (
      <View style={rideStyles.row}>
        <RequestButton small hitSlop={spacing['space/4']} label={copy.accept} disabled={busy}
          onPress={() => onDecision('accept')} />
        <RequestButton small hitSlop={spacing['space/4']} label={copy.decline} variant="outline" disabled={busy}
          onPress={() => onDecision('decline')} />
      </View>
    )}
    {row.kind === 'recent' && <RideText kind="footnote" muted>{copy[row.request.state]}</RideText>}
    {row.kind === 'rider' && <RiderHold request={row.request} />}
  </SectionCard>;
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

const styles = StyleSheet.create({
  content: { paddingTop: spacing['space/8'] },
  contentAfterWarning: { paddingTop: spacing['space/16'] },
  warning: { paddingHorizontal: spacing['space/16'], paddingTop: spacing['space/8'], gap: spacing['space/16'] },
  header: { gap: spacing['space/16'] },
  seats: { paddingTop: spacing['space/4'], gap: spacing['space/8'] },
  shrink: { flexShrink: 1 },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: spacing['space/12'] },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: spacing['space/8'] },
  tag: {
    flexDirection: 'row', alignItems: 'center', gap: spacing['space/8'],
    borderRadius: radius['radius/12'], padding: spacing['space/12'],
  },
});
