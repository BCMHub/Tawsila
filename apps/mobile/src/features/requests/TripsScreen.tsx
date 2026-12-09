import { router, useFocusEffect } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LoadingState } from '../../components/States';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import { formatRideDate, formatRideTime } from '../rides/format';
import { RideAvatar, RideButton, RideSymbol } from '../rides/RidePresentation';
import { RideCard, RideChoice, RideSegments, RideText, rideStyles } from '../rides/RideScreen';
import { RequestsError, type MySeriesResult, type RequestTab, type RequestView, type TripsResult } from './api';
import { checkSeatOwner, getAttemptSession } from './attemptSession';
import { CancelSheet } from './CancelSheet';
import { getPendingAttempt, listPendingAttempts } from './pendingAttempt';
import { RequestButton, RideStatusPill, SectionCard } from './RequestUi';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const rides = strings.rides;

type TripItem = TripsResult['items'][number];
type Drive = Extract<TripItem, { type: 'drive' }>;
type Series = MySeriesResult['series'][number];

function firstName(display: string) {
  return display.replace(/\s+\p{L}\.$/u, '');
}

function driveSeats(item: Drive) {
  return copy.tripSeatsFilled(item.seats_taken, item.seats_offered);
}

function tripLabel(request: RequestView) {
  if (request.state === 'accepted') {
    if (request.hold?.state === 'unavailable') {
      return request.day_state === 'cancelled' ? copy.rideCancelled : copy.rideNotAvailable;
    }
    if (request.hold?.state === 'departed') return copy.rideLeft;
  }
  return copy[request.state];
}

function driveLabel(item: Drive) {
  switch (item.day_state) {
    case 'cancelled': return copy.rideCancelled;
    case 'withdrawn': return copy.rideNotAvailable;
    case 'departed': return copy.rideLeft;
    case 'full': return rides.fullStatus;
    case 'available': return copy.requestCount(item.pending_count);
  }
}

function isNext(item: TripItem | null | undefined): item is TripItem {
  if (!item) return false;
  if (item.type === 'drive') return item.day_state === 'available' || item.day_state === 'full';
  const { request } = item;
  return request.state === 'accepted' && request.hold?.state === 'confirmed' &&
    (request.day_state === 'available' || request.day_state === 'full');
}

function openTrip(item: TripItem) {
  if (item.type === 'trip') {
    router.push({ pathname: '/request/[id]', params: { id: item.request.request_id } });
  } else {
    router.push({ pathname: '/ride/[id]/requests', params: { id: item.ride.ride_id } });
  }
}

function tripStatus(item: TripItem, elevated = false): ComponentProps<typeof RideStatusPill> {
  if (item.type === 'drive') {
    const driving = isNext(item);
    return { label: driving ? copy.tripDriving : driveLabel(item), open: driving,
      variant: elevated ? 'elevated' : undefined };
  }
  const { request } = item;
  const pending = request.state === 'pending';
  const confirmed = request.state === 'accepted' && request.hold?.state === 'confirmed';
  return { label: pending ? copy.tripPending : confirmed ? copy.tripConfirmed : tripLabel(request),
    open: confirmed, variant: elevated ? 'elevated' : pending ? 'pending' : undefined };
}

function TripCardHeader({ title, subtitle, initials, status }: {
  title: string; subtitle: string; initials?: string; status: ReactNode;
}) {
  return <View style={styles.rowHeader}>
    {initials && <RideAvatar>{initials}</RideAvatar>}
    <View style={rideStyles.grow}>
      <RideText kind="subheadlineSemibold">{title}</RideText>
      <RideText kind="footnote" muted>{subtitle}</RideText>
    </View>
    <View style={styles.status}>{status}</View>
  </View>;
}

function TripRow({ item }: { item: TripItem }) {
  const request = item.type === 'trip' ? item.request : undefined;
  const ride = item.type === 'trip' ? item.request.ride : item.ride;
  const date = formatRideDate(ride.ride_date);
  const time = formatRideTime(ride.departure_time);
  const label = item.type === 'trip' ? tripLabel(item.request) : driveLabel(item);
  const status = tripStatus(item);
  const footer = item.type === 'drive'
    ? [driveSeats(item), item.pending_count > 0 ? copy.tripRequests(item.pending_count) : null].filter(Boolean).join(' · ')
    : request?.state === 'pending' ? copy.waitingForReply(firstName(request.driver.display)) : label;

  return <Pressable testID={item.item_key} accessibilityRole="button" accessibilityLabel={label}
    accessibilityHint={`${ride.from_name} → ${ride.to_name} · ${date} · ${time}`}
    onPress={() => openTrip(item)}>
    <SectionCard>
      <TripCardHeader title={rides.toDestination(ride.to_name)} subtitle={`${date} · ${time}`}
        initials={request?.driver.initials ?? ride.owner_initials} status={<RideStatusPill {...status} />} />
      {footer !== status.label && <RideText kind="footnote" muted>{footer}</RideText>}
    </SectionCard>
  </Pressable>;
}

function NextRide({ item }: { item: TripItem }) {
  const theme = useTheme();
  const ride = item.type === 'trip' ? item.request.ride : item.ride;
  const date = formatRideDate(ride.ride_date);
  const time = formatRideTime(ride.departure_time);
  const detail = item.type === 'trip' ? item.request.driver.display : driveSeats(item);
  const pickup = (item.type === 'trip' ? item.request.pickup_text : null) || ride.pickup_note;

  return <View testID="trips-next" style={[styles.hero, { backgroundColor: theme['brand/primary'] }]}>
    <View style={rideStyles.between}>
      <View style={rideStyles.grow}>
        <RideText kind="footnoteSemibold" color="brand/on-primary" header>{copy.nextRide}</RideText>
      </View>
      <View style={styles.status}><RideStatusPill {...tripStatus(item, true)} /></View>
    </View>
    <RideText kind="title2" color="brand/on-primary">{ride.from_name} → {ride.to_name}</RideText>
    <RideText kind="subheadline" color="brand/on-primary">{date} · {time} · {detail}</RideText>
    {pickup && <View style={styles.pickup}>
      <View pointerEvents="none" style={[styles.pickupBorder, { borderColor: theme['brand/on-primary'] }]} />
      <RideSymbol name="pin" color="brand/on-primary" />
      <View style={rideStyles.grow}>
        <RideText kind="subheadlineSemibold" color="brand/on-primary">{copy.tripPickup(pickup)}</RideText>
      </View>
    </View>}
    <View style={rideStyles.row}>
      <RequestButton label={copy.viewRide} accessibilityLabel={rides.openRide(ride.from_name, ride.to_name, date, time)}
        small onBrand onPress={() => openTrip(item)} />
      {item.type === 'trip' && <RequestButton label={copy.messagePerson(firstName(item.request.driver.display))}
        variant="outline" small onBrand disabled
        leadingIcon={<SymbolView name={{ ios: 'bubble', android: 'chat_bubble_outline', web: 'chat_bubble_outline' }}
          size={spacing['space/16']} tintColor={theme['brand/on-primary']} accessible={false} />} />}
    </View>
    {item.type === 'trip' && <RideText kind="footnote" color="brand/on-primary">{copy.chatComingSoon}</RideText>}
  </View>;
}

export function TripsScreen() {
  const theme = useTheme();
  const [tab, setTab] = useState<RequestTab>('upcoming');

  return <SafeAreaView edges={['top']} style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <View style={styles.screenHeader}>
      <RideText kind="largeTitle" header>{copy.myTrips}</RideText>
      <RideSegments>
        <RideChoice variant="segment" label={copy.upcoming} selected={tab === 'upcoming'}
          onPress={() => setTab('upcoming')} />
        <RideChoice variant="segment" label={copy.past} selected={tab === 'past'}
          onPress={() => setTab('past')} />
      </RideSegments>
    </View>
    <TripsList key={tab} tab={tab} />
  </SafeAreaView>;
}

function TripsList({ tab }: { tab: RequestTab }) {
  const api = useRequestsApi();
  const theme = useTheme();
  const upcoming = tab === 'upcoming';
  const [page, setPage] = useState<TripsResult>();
  const [series, setSeries] = useState<Series[]>([]);
  const [attemptRows, setAttemptRows] = useState<{ id: string; resume: () => void }[]>([]);
  const [cancelSeries, setCancelSeries] = useState<Series>();
  const [refreshing, setRefreshing] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [paging, setPaging] = useState(false);
  const [failure, setFailure] = useState(false);
  const [pageFailure, setPageFailure] = useState(false);
  const readVersion = useRef(0);
  const reading = useRef(false);

  // Discard reads that finish after blur or unmount, including pages from the old cursor.
  const invalidateReads = useCallback(() => { ++readVersion.current; }, []);

  const refresh = useCallback(async () => {
    const version = ++readVersion.current;
    reading.current = true;
    setRefreshing(true);
    setPaging(false);
    setFailure(false);
    setPageFailure(false);
    setAttemptRows([]);

    const tripsRead = api.listMyTrips({ tab });
    const seriesRead = upcoming ? api.listMySeries() : Promise.resolve({ series: [] });
    const attemptsRead = upcoming ? getAttemptSession().then(session => {
      if (version === readVersion.current && session) {
        setAttemptRows(listPendingAttempts(session).map(({ rideId: id, clientRequestId }) => {
          const { owner } = session;
          return { id, resume: () => {
            if (getPendingAttempt(session, id)?.clientRequestId !== clientRequestId) return;
            if (checkSeatOwner(owner) !== 'ok') return;
            router.push({ pathname: '/ride/[id]/request', params: { id, clientRequestId } });
          } };
        }));
      }
    }) : undefined;
    const [trips, weekdayRides] = await Promise.allSettled([tripsRead, seriesRead, attemptsRead]);
    if (version !== readVersion.current) return;

    reading.current = false;
    setRefreshing(false);
    setPage(trips.status === 'fulfilled' ? trips.value : undefined);
    setSeries(weekdayRides.status === 'fulfilled' ? weekdayRides.value.series : []);
    for (const result of [trips, weekdayRides]) {
      if (result.status === 'rejected' && result.reason instanceof RequestsError &&
          result.reason.code === 'profile_incomplete') {
        router.replace('/(onboarding)');
        return;
      }
    }
    setFailure(trips.status === 'rejected' || weekdayRides.status === 'rejected');
  }, [api, tab, upcoming]);

  useEffect(() => {
    const version = readVersion.current;
    // A tab can mount before the navigator reports focus. Avoid a second read if it reports focus immediately.
    void Promise.resolve().then(() => {
      if (version === readVersion.current) void refresh();
    });
    return invalidateReads;
  }, [invalidateReads, refresh]);

  useFocusEffect(useCallback(() => {
    void refresh();
    return invalidateReads;
  }, [invalidateReads, refresh]));

  function pullToRefresh() {
    if (pulling) return;
    setPulling(true);
    void refresh().finally(() => setPulling(false));
  }

  async function loadMore() {
    const cursor = page?.next_cursor;
    if (!cursor || reading.current) return;
    const version = readVersion.current;
    reading.current = true;
    setPaging(true);
    setPageFailure(false);
    try {
      const nextPage = await api.listMyTrips({ tab, after: { sortAt: cursor.sort_at, itemKey: cursor.item_key } });
      if (version !== readVersion.current) return;
      // A refresh can move items between tabs. Preserve server order and key rows by item_key.
      const items = new Map(page.items.map(item => [item.item_key, item]));
      for (const item of nextPage.items) items.set(item.item_key, item);
      setPage({ ...nextPage, items: [...items.values()] });
    } catch (error) {
      if (version !== readVersion.current) return;
      if (error instanceof RequestsError && error.code === 'profile_incomplete') {
        router.replace('/(onboarding)');
      } else {
        setPageFailure(true);
      }
    } finally {
      if (version === readVersion.current) {
        reading.current = false;
        setPaging(false);
      }
    }
  }

  const next = upcoming && isNext(page?.next) ? page.next : undefined;
  const items = next ? page?.items.filter(item => item.item_key !== next.item_key) : page?.items;
  const ownDrive = next?.type === 'drive' ? next : page?.items.find(item => item.type === 'drive');

  return <>
    <FlatList testID="trips-list" style={rideStyles.grow} contentContainerStyle={styles.list}
      contentInsetAdjustmentBehavior="automatic"
      data={items} keyExtractor={item => item.item_key}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={pullToRefresh}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />}
      onEndReached={() => { if (!pageFailure) void loadMore(); }}
      onEndReachedThreshold={0.5}
      renderItem={({ item }) => <TripRow item={item} />}
      ListHeaderComponent={<View style={{ gap: spacing['space/16'] }}>
        {attemptRows.map(({ id, resume }) => <RideCard key={id}>
          <RideButton label={copy.checking} icon="forward" variant="text"
            onPress={resume} />
        </RideCard>)}
        {next && <NextRide item={next} />}
        {series.length > 0 && <View style={styles.group}>
          <RideText kind="title3" header>{copy.weekdayRides}</RideText>
          {series.map(item => <SectionCard key={item.series_id}>
            <TripCardHeader title={copy.rideRequestsRoute(item.from_name, item.to_name)}
              subtitle={`${rides.weekdays} · ${formatRideTime(item.departure_time)}`} initials={ownDrive?.ride.owner_initials}
              status={<RideStatusPill label={copy.tripDriving} open />} />
            <RideText kind="footnote" muted>{copy.upcomingRiders(item.riders_upcoming)}</RideText>
            <RequestButton label={copy.stopOrCancelDays} variant="outline" small disabled={refreshing}
              onPress={() => setCancelSeries(item)} />
          </SectionCard>)}
        </View>}
        {failure && <RideCard>
          <RideText>{copy.statusError}</RideText>
          <RideButton label={copy.retry} onPress={() => void refresh()} />
        </RideCard>}
        {refreshing && !page && <LoadingState />}
        {!!items?.length && <RideText kind="title3" header>{copy.requestsAndRides}</RideText>}
      </View>}
      ListEmptyComponent={!refreshing && !failure && !next && !series.length && !attemptRows.length
        ? <RideText muted align="center">{strings.emptyTitle}</RideText> : undefined}
      ListFooterComponent={paging ? <LoadingState /> : pageFailure
        ? <RideButton label={copy.retry} onPress={() => void loadMore()} /> : undefined}
    />
    {cancelSeries && <CancelSheet
      target={{ role: 'owner', seriesId: cancelSeries.series_id, repeat: cancelSeries.repeat,
        rideId: null, cancellableDays: cancelSeries.cancellable_days }}
      onClose={() => setCancelSeries(undefined)}
      onCancelled={() => {
        setCancelSeries(undefined);
        void refresh();
      }}
    />}
  </>;
}

const styles = StyleSheet.create({
  screenHeader: { paddingHorizontal: spacing['space/16'], paddingTop: spacing['space/8'], gap: spacing['space/12'] },
  list: { ...rideStyles.content, paddingTop: spacing['space/12'] },
  group: { gap: spacing['space/16'] },
  hero: { padding: spacing['space/16'], borderRadius: radius['radius/20'], gap: spacing['space/12'] },
  pickup: { ...rideStyles.between, padding: spacing['space/12'] },
  pickupBorder: { ...StyleSheet.absoluteFill, borderWidth: 1, borderRadius: radius['radius/16'], opacity: 0.3 },
  rowHeader: { ...rideStyles.between, gap: spacing['space/12'] },
  status: { flexShrink: 1, maxWidth: '50%' },
});
