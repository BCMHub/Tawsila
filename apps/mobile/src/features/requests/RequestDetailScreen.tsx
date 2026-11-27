import { router, useFocusEffect } from 'expo-router';
import { type PropsWithChildren, useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner } from '../../components/Banner';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/States';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import type { RideProjection } from '../rides/api';
import { formatRideDate, formatRideTime } from '../rides/format';
import { rideWindow } from '../rides/rideDates';
import { RideAvatar, RideBadge, RideButton, RideNotice } from '../rides/RidePresentation';
import { RideCard, RideText, rideStyles } from '../rides/RideScreen';
import { useRidesApi } from '../rides/RidesApiProvider';
import { RequestsError, type OwnerRequestView, type RequestDecision, type RequestView } from './api';
import { CancelSheet } from './CancelSheet';
import { RequestRideSummary } from './RequestSeatForm';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const rides = strings.rides;
type Detail = RequestView | OwnerRequestView;
type Action = 'refresh' | 'withdraw' | RequestDecision;
type Suggestions = { day: string | null; rides: RideProjection[] };

function firstName(display: string) {
  return display.replace(/\s+\p{L}\.$/u, '');
}

function isClosed(request: Detail): request is RequestView {
  return request.role === 'rider' && request.state !== 'pending' && request.state !== 'accepted';
}

function riderOutcome(request: RequestView, name: string, day: string) {
  switch (request.state) {
    case 'declined':
      return { title: copy.declinedTitle(name), body: copy.declinedBody(day) };
    case 'withdrawn':
      return { title: copy.withdrawn, body: copy.requestCancelledByRider };
    case 'cancelled':
      return request.closed_by_side === 'owner'
        ? { title: copy.driverCancelled(name), body: copy.dayCancelled(day) }
        : { title: copy.cancelled, body: copy.seatCancelledByRider };
    case 'expired':
      return request.expired_cause === 'ride_cancelled' && request.day_state !== 'departed'
        ? { title: copy.driverCancelled(name), body: copy.dayCancelled(day) }
        : { title: copy.expired, body: copy.expiredBody };
    case 'accepted':
      if (request.hold?.state === 'departed') return { title: copy.rideLeftTitle };
      if (request.hold?.state === 'unavailable') {
        return request.day_state === 'cancelled'
          ? { title: copy.driverCancelled(name), body: copy.dayCancelled(day) }
          : { title: copy.rideUnavailableTitle, body: copy.rideUnavailableBody(name) };
      }
      return { title: copy.accepted };
    case 'pending':
      return { title: copy.pending, body: copy.checkTrips(name) };
  }
}

function canCancelSeat(request: RequestView) {
  return request.state === 'accepted' && request.cancellable && (
    request.hold?.state === 'confirmed' ||
    (request.hold?.state === 'unavailable' && request.day_state === 'withdrawn')
  );
}

function backToBoard() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function RequestDetailScreen({ requestId }: { requestId: string }) {
  return <RequestDetail key={requestId} requestId={requestId} />;
}

function RequestDetail({ requestId }: { requestId: string }) {
  const api = useRequestsApi();
  const rideApi = useRidesApi();
  const mounted = useRef(false);
  const running = useRef(false);
  const suggestionRead = useRef(0);
  const [request, setRequest] = useState<Detail>();
  const [suggestions, setSuggestions] = useState<Suggestions>();
  const [failure, setFailure] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const [acceptFailed, setAcceptFailed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const run = useCallback(async (action: Action, fromPull = false) => {
    if (!mounted.current || running.current) return;
    running.current = true;
    setBusy(true);
    if (fromPull) setPulling(true);
    setFailure(undefined);
    setWarning(undefined);
    setAcceptFailed(undefined);

    function show(view: Detail) {
      if (!mounted.current) return;
      setRequest(view);
      if (view.role !== 'rider' || !canCancelSeat(view)) setCancelOpen(false);
      setSuggestions(undefined);
      const read = ++suggestionRead.current;
      if (!isClosed(view)) return;

      const { first, last } = rideWindow();
      const day = view.ride_date >= first && view.ride_date <= last ? view.ride_date : null;
      void (async () => {
        try {
          const options = await rideApi.listRides({ routeId: view.ride.route_id, direction: view.ride.direction, day });
          if (mounted.current && suggestionRead.current === read) setSuggestions({ day, rides: options });
        } catch {
          // The closed request and Board link remain available if the route cannot be listed.
        }
      })();
    }

    function reportReadError(error: unknown) {
      if (!mounted.current) return;
      suggestionRead.current += 1;
      setRequest(undefined);
      setCancelOpen(false);
      setSuggestions(undefined);
      if (error instanceof RequestsError && error.code === 'profile_incomplete') {
        router.replace('/(onboarding)');
      } else {
        setFailure(error instanceof RequestsError && error.code === 'request_not_found'
          ? copy.errors.request_not_found : copy.statusError);
      }
    }

    try {
      if (action === 'refresh') {
        show(await api.getSeatRequest(requestId));
      } else if (action === 'withdraw') {
        show(await api.withdrawRequest(requestId));
      } else {
        const result = await api.decideRequest(requestId, action);
        if (!mounted.current) return;
        show(result.request);
        if (result.result === 'seats_unavailable') {
          setAcceptFailed(copy.acceptFailed(firstName(result.request.rider.display), result.request.seats,
            result.seatsLeft, formatRideDate(result.request.ride_date)));
          try {
            show(await api.getSeatRequest(requestId));
          } catch (error) {
            reportReadError(error);
          }
        }
      }
    } catch (error) {
      if (!mounted.current) return;
      if (action === 'refresh' || (error instanceof RequestsError && error.code === 'profile_incomplete')) {
        reportReadError(error);
      } else {
        setWarning(copy.errors[error instanceof RequestsError ? error.code : 'uncertain']);
        try {
          show(await api.getSeatRequest(requestId));
        } catch (readError) {
          reportReadError(readError);
        }
      }
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setPulling(false);
      }
    }
  }, [api, requestId, rideApi]);

  const refresh = useCallback(() => { void run('refresh'); }, [run]);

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

  const rider = request?.role === 'rider' ? request : undefined;
  const mayCancel = !!rider && canCancelSeat(rider);
  function dismissCancel() {
    setCancelOpen(false);
    refresh();
  }

  return <>
    <RequestDetailLayout refreshing={pulling} onRefresh={() => void run('refresh', true)}>
      {!request && !failure && <LoadingState />}
      {failure && <RideCard>
        <RideText>{failure}</RideText>
        <RideButton label={copy.retry} onPress={refresh} disabled={busy} />
      </RideCard>}
      {warning && <Banner text={warning} tone="warning" />}
      {request?.role === 'owner' && <>
        {acceptFailed && request.state === 'pending' && <Banner text={acceptFailed} tone="warning" />}
        <OwnerDetail request={request} busy={busy} onDecision={decision => void run(decision)} />
      </>}
      {rider && <>
        <RiderDetail request={rider} busy={busy} onWithdraw={() => void run('withdraw')}
          onCancel={() => setCancelOpen(true)} />
        {isClosed(rider) && <>
          {suggestions && <View style={rideStyles.stack}>
            <RideText kind="headline" header>{suggestions.day ? copy.otherRidesOn(formatRideDate(suggestions.day)) : copy.otherRides}</RideText>
            {suggestions.rides.map(ride => <RideButton key={ride.ride_id} variant="surface"
              label={rides.openRide(ride.from_name, ride.to_name, formatRideDate(ride.ride_date), formatRideTime(ride.departure_time))}
              onPress={() => router.push({ pathname: '/ride/[id]', params: { id: ride.ride_id } })} />)}
          </View>}
          <RideButton label={copy.seeAllRides} onPress={() => router.push('/')} />
        </>}
      </>}
    </RequestDetailLayout>
    {cancelOpen && rider && mayCancel && <CancelSheet
      target={{ role: 'rider', requestId: rider.request_id, rideDate: rider.ride_date, driverName: rider.driver.display }}
      onClose={dismissCancel} onCancelled={dismissCancel} />}
  </>;
}

export function RequestDetailLayout({ children, refreshing, onRefresh }: PropsWithChildren<{
  refreshing: boolean; onRefresh: () => void;
}>) {
  const theme = useTheme();
  const backSize = spacing['space/40'] + spacing['space/4'];

  return <SafeAreaView style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <View style={{ paddingHorizontal: spacing['space/16'], alignItems: 'flex-start' }}>
      <Pressable accessibilityRole="button" accessibilityLabel={strings.back} onPress={backToBoard}
        style={{ width: backSize, height: backSize, borderRadius: radius['radius/full'],
          alignItems: 'center', justifyContent: 'center', backgroundColor: theme['bg/elevated'],
          borderWidth: 1, borderColor: theme.separator }}>
        <Icon name="back" size={spacing['space/20']} color={theme['label/primary']} />
      </Pressable>
    </View>
    <FlatList testID="request-detail-scroll" style={rideStyles.grow} contentContainerStyle={{ padding: spacing['space/16'] }}
      data={[children]} renderItem={({ item }) => <View style={{ gap: spacing['space/16'] }}>{item}</View>}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />} />
  </SafeAreaView>;
}

function OwnerDetail({ request, busy, onDecision }: {
  request: OwnerRequestView; busy: boolean; onDecision: (decision: RequestDecision) => void;
}) {
  const { rider, ride } = request;
  return <>
    <RideText kind="title2" header>{copy[request.state]}</RideText>
    <RideCard>
      <View style={rideStyles.row}>
        <RideAvatar>{rider.initials}</RideAvatar>
        <View style={rideStyles.grow}>
          <RideText kind="headline">{rider.display}</RideText>
          <RideText kind="footnote" muted>{rider.member_since}</RideText>
          <RideText kind="footnote" muted>{rides.noRatings}</RideText>
        </View>
      </View>
      {rider.phone_verified && <RideBadge icon="verified" tone="accent">{rides.phoneVerified}</RideBadge>}
      <RideText>{rides.seatCount(request.seats)}</RideText>
      {request.pickup_text === null && ride.pickup_note !== null &&
        <RideText kind="footnote" muted>{copy.yourPickupNote}</RideText>}
      <RideText>{request.pickup_text ?? ride.pickup_note ?? copy.noPickupPoint}</RideText>
      {request.message !== null && <View style={rideStyles.stack}>
        <RideText kind="footnote" muted>{copy.message}</RideText>
        <RideText>{request.message}</RideText>
      </View>}
    </RideCard>
    <RequestRideSummary ride={ride} />
    {request.state === 'pending' && <>
      <RideNotice icon="lock">{copy.acceptNote(firstName(rider.display))}</RideNotice>
      <RideButton label={copy.accept} disabled={busy} onPress={() => onDecision('accept')} />
      <RideButton label={copy.decline} variant="outline" disabled={busy} onPress={() => onDecision('decline')} />
    </>}
  </>;
}

function RiderDetail({ request, busy, onWithdraw, onCancel }: {
  request: RequestView; busy: boolean; onWithdraw: () => void; onCancel: () => void;
}) {
  const name = firstName(request.driver.display);
  const { title, body } = riderOutcome(request, name, formatRideDate(request.ride_date));
  const cancellable = canCancelSeat(request);
  return <>
    <RideText kind="title2" header>{title}</RideText>
    {body && <RideText>{body}</RideText>}
    {request.hold?.state === 'unavailable' && cancellable && <RideText>{copy.seatKept}</RideText>}
    <RequestRideSummary ride={request.ride} />
    {request.state === 'pending' && <>
      <RideCard>
        <RideText>{copy.reviewStep(name)}</RideText>
        <RideText>{copy.confirmStep(name)}</RideText>
      </RideCard>
      <RideButton label={copy.viewMyTrips} onPress={() => router.push('/(tabs)/trips')} />
      <RideButton label={copy.cancelRequest} variant="outline" disabled={busy} onPress={onWithdraw} />
    </>}
    {request.state === 'accepted' && <>
      <RideCard>
        <RideText>{rides.seatCount(request.seats)}</RideText>
        {request.ride.car_label && <RideText>{request.ride.car_label}</RideText>}
      </RideCard>
      <RideButton label={copy.messagePerson(name)} variant="outline" disabled />
      <RideText kind="footnote" muted align="center">{copy.chatComingSoon}</RideText>
      {cancellable && <RideButton label={copy.cancelMySeat} variant="outline" onPress={onCancel} disabled={busy} />}
    </>}
  </>;
}
