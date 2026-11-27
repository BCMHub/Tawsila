import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LoadingState } from '../../components/States';
import { strings } from '../../strings';
import { spacing, useTheme } from '../../theme';
import { formatRideDate, formatRideTime } from '../rides/format';
import { RideButton, RideSymbol } from '../rides/RidePresentation';
import { RideCard, RideChoice, RideSegments, RideText, rideStyles } from '../rides/RideScreen';
import { RequestsError, type MySeriesResult, type RequestTab, type RequestView, type TripsResult } from './api';
import { getAttemptSession } from './attemptSession';
import { CancelSheet } from './CancelSheet';
import { listPendingAttempts } from './pendingAttempt';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const rides = strings.rides;

type TripItem = TripsResult['items'][number];
type Series = MySeriesResult['series'][number];

function tripLabel(request: RequestView) {
  if (request.state === 'accepted') {
    if (request.hold?.state === 'unavailable') {
      return request.day_state === 'cancelled' ? copy.rideCancelled : copy.rideNotAvailable;
    }
    if (request.hold?.state === 'departed') return copy.rideLeft;
  }
  return copy[request.state];
}

function driveLabel(item: Extract<TripItem, { type: 'drive' }>) {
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

function TripRow({ item, next = false }: { item: TripItem; next?: boolean }) {
  const ride = item.type === 'trip' ? item.request.ride : item.ride;
  const date = formatRideDate(ride.ride_date);
  const time = formatRideTime(ride.departure_time);
  const label = item.type === 'trip' ? tripLabel(item.request) : driveLabel(item);
  const seats = item.type === 'trip' ? rides.seatCount(item.request.seats)
    : rides.seatsLeft(item.seats_offered - item.seats_taken);

  return <Pressable testID={next ? undefined : item.item_key} accessibilityRole="button"
    accessibilityLabel={next ? rides.openRide(ride.from_name, ride.to_name, date, time) : label}
    accessibilityHint={next ? undefined : `${ride.from_name} → ${ride.to_name} · ${date} · ${time}`}
    onPress={() => openTrip(item)} style={rideStyles.between}>
    <View style={[rideStyles.grow, rideStyles.stack]}>
      <RideText kind="headline">{ride.from_name} → {ride.to_name}</RideText>
      <RideText kind="footnote" muted>{date} · {time} · {seats}</RideText>
      <RideText kind="subheadlineSemibold">{label}</RideText>
    </View>
    <RideSymbol name="forward" size={spacing['space/12']} color="label/secondary" />
  </Pressable>;
}

export function TripsScreen() {
  const theme = useTheme();
  const [tab, setTab] = useState<RequestTab>('upcoming');

  return <SafeAreaView edges={['top']} style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <View style={rideStyles.content}>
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
  const [attemptRideIds, setAttemptRideIds] = useState<string[]>([]);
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
    setAttemptRideIds([]);

    const tripsRead = api.listMyTrips({ tab });
    const seriesRead = upcoming ? api.listMySeries() : Promise.resolve({ series: [] });
    const attemptsRead = upcoming ? getAttemptSession().then(session => {
      if (version === readVersion.current && session) {
        setAttemptRideIds(listPendingAttempts(session.userId).map(attempt => attempt.rideId));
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

  return <>
    <FlatList testID="trips-list" style={rideStyles.grow} contentContainerStyle={rideStyles.content}
      contentInsetAdjustmentBehavior="automatic"
      data={page?.items} keyExtractor={item => item.item_key}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={pullToRefresh}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />}
      onEndReached={() => { if (!pageFailure) void loadMore(); }}
      onEndReachedThreshold={0.5}
      renderItem={({ item }) => <RideCard><TripRow item={item} /></RideCard>}
      ListHeaderComponent={<View style={{ gap: spacing['space/16'] }}>
        {attemptRideIds.map(id => <RideCard key={id}>
          <RideButton label={copy.checking} icon="forward" variant="text"
            onPress={() => router.push({ pathname: '/ride/[id]/request', params: { id } })} />
        </RideCard>)}
        {next && <View testID="trips-next">
          <RideCard raised>
            <RideText kind="title3" header>{copy.nextRide}</RideText>
            <TripRow item={next} next />
            {next.type === 'trip' && <>
              <RideButton label={copy.messagePerson(next.request.driver.display.replace(/\s+\p{L}\.$/u, ''))}
                variant="outline" disabled />
              <RideText kind="footnote" muted align="center">{copy.chatComingSoon}</RideText>
            </>}
          </RideCard>
        </View>}
        {series.length > 0 && <View style={rideStyles.stack}>
          <RideText kind="title3" header>{copy.weekdayRides}</RideText>
          {series.map(item => <RideCard key={item.series_id}>
            <RideText kind="headline">{copy.weekdayRide(item.from_name, item.to_name, formatRideTime(item.departure_time))}</RideText>
            <RideText muted>{copy.upcomingRiders(item.riders_upcoming)}</RideText>
            <RideButton label={copy.stopOrCancelDays} variant="outline" disabled={refreshing}
              onPress={() => setCancelSeries(item)} />
          </RideCard>)}
        </View>}
        {failure && <RideCard>
          <RideText>{copy.statusError}</RideText>
          <RideButton label={copy.retry} onPress={() => void refresh()} />
        </RideCard>}
        {refreshing && !page && <LoadingState />}
      </View>}
      ListEmptyComponent={!refreshing && !failure && !next && !series.length && !attemptRideIds.length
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
