import { router, useFocusEffect } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { type PropsWithChildren, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner } from '../../components/Banner';
import { Icon } from '../../components/Icon';
import { LoadingState } from '../../components/States';
import { getHost, type AuthHost } from '../../lib/supabase';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import type { RideProjection } from '../rides/api';
import { formatRideDate, formatRideTime } from '../rides/format';
import { rideWindow } from '../rides/rideDates';
import { RideAvatar, RideButton, RideDivider, RideNotice, RideSymbol, RouteTimeline } from '../rides/RidePresentation';
import { RideCard, RideText, rideStyles } from '../rides/RideScreen';
import { useRidesApi } from '../rides/RidesApiProvider';
import { RequestsError, type OwnerRequestView, type RequestDecision, type RequestView } from './api';
import { checkSeatOwner } from './attemptSession';
import { CancelSheet } from './CancelSheet';
import {
  CtaBar, DestructiveButton, InlineRequestNav, NumberedStep, PhoneVerifiedPill, PinBox, PlainButton, RequestButton, SectionCard,
} from './RequestUi';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const rides = strings.rides;
type Detail = RequestView | OwnerRequestView;
type Action = 'refresh' | 'withdraw' | RequestDecision;
type SeatOwner = ReturnType<AuthHost['ownerHandle']>;
type Suggestions = { day: string | null; rides: RideProjection[]; owner: SeatOwner };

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
      return { title: copy.pending };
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
          const owner = getHost().ownerHandle();
          const options = await rideApi.listRides({ routeId: view.ride.route_id, direction: view.ride.direction, day });
          if (mounted.current && suggestionRead.current === read) {
            const alternatives = options.filter(ride => ride.ride_id !== view.ride_id);
            if (alternatives.length) setSuggestions({ day, rides: alternatives, owner });
          }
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
  const owner = request?.role === 'owner' ? request : undefined;
  const mayCancel = !!rider && canCancelSeat(rider);
  function dismissCancel() {
    setCancelOpen(false);
    refresh();
  }

  return <>
    <RequestDetailLayout refreshing={pulling} onRefresh={() => void run('refresh', true)} riderState={rider?.state} isOwner={!!owner}
      footer={rider ? <CtaBar>
        {rider.state === 'pending' ? <>
          <RequestButton label={copy.viewMyTrips} onPress={() => router.push('/(tabs)/trips')} />
          <PlainButton label={copy.cancelRequest} disabled={busy} busy={false} onPress={() => void run('withdraw')} />
        </> : rider.state === 'accepted' ? <>
          <RequestButton label={copy.messagePerson(firstName(rider.driver.display))} disabled />
          <RideText kind="footnote" muted align="center">{copy.chatComingSoon}</RideText>
          {mayCancel && <PlainButton label={copy.cancelMySeat} disabled={busy} busy={false} onPress={() => setCancelOpen(true)} />}
        </> : <RequestButton label={copy.seeAllRides} variant="outline" onPress={() => router.push('/')} />}
      </CtaBar> : owner?.state === 'pending' && <CtaBar>
        <RequestButton label={copy.acceptRequest} disabled={busy} onPress={() => void run('accept')} />
        <DestructiveButton label={copy.decline} accessibilityLabel={copy.decline} disabled={busy} busy={false}
          onPress={() => void run('decline')} />
      </CtaBar>}>
      {acceptFailed && owner?.state === 'pending' && <Banner text={acceptFailed} tone="warning" />}
      {!request && !failure && <LoadingState />}
      {failure && <RideCard>
        <RideText>{failure}</RideText>
        <RideButton label={copy.retry} onPress={refresh} disabled={busy} />
      </RideCard>}
      {warning && <Banner text={warning} tone="warning" />}
      {owner && <OwnerDetail request={owner} />}
      {rider && <>
        <RiderDetail request={rider} />
        {isClosed(rider) && suggestions && <View style={styles.section}>
          <RideText kind="title3" header>{suggestions.day ? copy.otherRidesOn(formatRideDate(suggestions.day)) : copy.otherRides}</RideText>
          {suggestions.rides.map(ride => <RideSuggestion key={ride.ride_id} ride={ride} owner={suggestions.owner} />)}
        </View>}
      </>}
    </RequestDetailLayout>
    {cancelOpen && rider && mayCancel && <CancelSheet
      target={{ role: 'rider', requestId: rider.request_id, rideDate: rider.ride_date, driverName: rider.driver.display }}
      onClose={dismissCancel} onCancelled={dismissCancel} />}
  </>;
}

export function RequestDetailLayout({ children, refreshing, onRefresh, riderState, isOwner, footer }: PropsWithChildren<{
  refreshing: boolean; onRefresh: () => void; riderState?: RequestView['state']; isOwner?: boolean; footer?: ReactNode;
}>) {
  const theme = useTheme();
  const backSize = spacing['space/40'] + spacing['space/4'];

  return <SafeAreaView edges={footer ? ['top', 'left', 'right'] : undefined}
    style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    {isOwner ? <InlineRequestNav title={copy.seatRequest} onBack={backToBoard} />
      : riderState === undefined ? <View style={{ paddingHorizontal: spacing['space/16'], alignItems: 'flex-start' }}>
      <Pressable accessibilityRole="button" accessibilityLabel={strings.back} onPress={backToBoard}
        style={{ width: backSize, height: backSize, borderRadius: radius['radius/full'],
          alignItems: 'center', justifyContent: 'center', backgroundColor: theme['bg/elevated'],
          borderWidth: 1, borderColor: theme.separator }}>
        <Icon name="back" size={spacing['space/20']} color={theme['label/primary']} />
      </Pressable>
    </View> : riderState !== 'pending' &&
      <InlineRequestNav title={riderState === 'accepted' ? copy.accepted : copy.requestUpdate} onBack={backToBoard} />}
    <FlatList testID="request-detail-scroll" style={rideStyles.grow} contentContainerStyle={[styles.content, {
      paddingTop: riderState === 'pending' ? spacing['space/40'] + spacing['space/8'] :
        !isOwner && riderState === undefined ? spacing['space/16'] : spacing['space/8'],
    }]}
      data={[children]} renderItem={({ item }) => <View style={{ gap: spacing['space/16'] }}>{item}</View>}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />} />
    {footer}
  </SafeAreaView>;
}

function OwnerDetail({ request }: { request: OwnerRequestView }) {
  const theme = useTheme();
  const { rider, ride } = request;
  const name = firstName(rider.display);
  const pickupCaption = request.pickup_text !== null ? copy.riderSuggestion(name)
    : ride.pickup_note !== null ? copy.yourPickupNote : undefined;

  return <>
    {request.state !== 'pending' && <RideText kind="title2" header>{copy[request.state]}</RideText>}
    <View style={styles.ownerPerson}>
      <View style={[styles.ownerAvatar, { backgroundColor: theme['brand/tint'] }]}>
        <RideText kind="title1" color="brand/primary">{rider.initials}</RideText>
      </View>
      <View style={[rideStyles.row, styles.centerRow]}>
        <View style={styles.shrink}><RideText kind="title2" align="center">{rider.display}</RideText></View>
        {rider.phone_verified && <PhoneVerifiedPill />}
      </View>
      <View style={styles.memberRow}>
        <SymbolView name={{ ios: 'star.fill', android: 'star', web: 'star' }}
          size={14} tintColor={theme['brand/primary']} accessible={false} />
        <View style={styles.shrink}>
          <RideText kind="subheadline" muted align="center">{copy.riderMemberSince(rider.member_since)}</RideText>
        </View>
      </View>
    </View>
    <SectionCard title={copy.whatRiderAsks(name)}>
      <View style={styles.seatsRow}>
        <RideSymbol name="group" size={18} />
        <View style={rideStyles.grow}><RideText kind="subheadline" muted>{copy.seats}</RideText></View>
        <RideText kind="subheadlineSemibold">{rides.seatCount(request.seats)}</RideText>
      </View>
    </SectionCard>
    <SectionCard title={copy.pickupPreference}>
      <PinBox title={request.pickup_text ?? ride.pickup_note ?? copy.noPickupPoint} caption={pickupCaption} />
    </SectionCard>
    {request.message !== null && <SectionCard>
      <View style={rideStyles.stack}>
        <RideText kind="headline" header>{copy.message}</RideText>
        <RideText kind="subheadline" muted>{copy.quotedMessage(request.message)}</RideText>
      </View>
    </SectionCard>}
    {request.state === 'pending' && <RideNotice icon="info">{copy.acceptNote(name)}</RideNotice>}
  </>;
}

function RiderDetail({ request }: { request: RequestView }) {
  const theme = useTheme();
  const name = firstName(request.driver.display);
  const day = formatRideDate(request.ride_date);

  if (request.state === 'pending') return <PendingRequest name={name} />;
  if (request.state === 'accepted') return <ConfirmedSeat request={request} name={name} day={day} />;

  const { title, body } = riderOutcome(request, name, day);
  return <View style={styles.outcome}>
    <View style={[styles.mark, styles.markCenter, { backgroundColor: theme['system/red-tint'] }]}>
      <SymbolView name={{ ios: 'xmark', android: 'close', web: 'close' }}
        size={spacing['space/32']} tintColor={theme['system/red']} accessible={false} />
    </View>
    <RideText kind="title2" header align="center">{title}</RideText>
    {body && <RideText kind="subheadline" muted align="center">{body}</RideText>}
  </View>;
}

function PendingRequest({ name }: { name: string }) {
  const theme = useTheme();
  return <View>
    <View style={styles.center}>
      <View style={[styles.mark, styles.successMark, { backgroundColor: theme['brand/tint'] }]}>
        <View style={[styles.mark, styles.markCenter, { backgroundColor: theme['brand/primary'] }]}>
          <RideSymbol name="check" size={spacing['space/32'] + spacing['space/4']} color="brand/on-primary" />
        </View>
      </View>
      <View style={styles.sentText}>
        <RideText kind="title1" header align="center">{copy.pending}</RideText>
        <RideText muted align="center">{copy.requestSentBody(name)}</RideText>
      </View>
    </View>
    <SectionCard>
      <View style={styles.section}>
        <RideText kind="headline" header>{copy.whatHappensNext}</RideText>
        <NumberedStep number={1} title={copy.reviewStep(name)} body={copy.reviewStepBody} />
        <NumberedStep number={2} title={copy.confirmStep(name)} body={copy.confirmStepBody} />
      </View>
    </SectionCard>
  </View>;
}

function ConfirmedSeat({ request, name, day }: { request: RequestView; name: string; day: string }) {
  const theme = useTheme();
  const { ride, hold } = request;
  const cancellable = canCancelSeat(request);
  const warning = hold?.state === 'unavailable' || hold?.state === 'departed';
  const { title, body } = riderOutcome(request, name, day);
  const pickup = request.pickup_text || ride.pickup_note;

  return <>
    {warning ? <View style={[styles.warning, { backgroundColor: theme['system/orange-tint'] }]}>
      <SymbolView name={{ ios: 'exclamationmark.triangle', android: 'warning', web: 'warning' }}
        size={spacing['space/20']} tintColor={theme['system/orange']} accessible={false} />
      <View style={rideStyles.grow}>
        <RideText kind="subheadlineSemibold" header>{title}</RideText>
        {body && <RideText kind="subheadline">{body}</RideText>}
        {hold?.state === 'unavailable' && cancellable && <RideText kind="subheadline">{copy.seatKept}</RideText>}
      </View>
    </View> : <Banner tone="success" polite text={copy.confirmedBanner(name)} />}
    <SectionCard>
      <RouteTimeline
        from={{ name: ride.from_name, caption: [day, formatRideTime(ride.departure_time), pickup].filter(Boolean).join(' · ') }}
        to={{ name: ride.to_name, caption: destinationCaption(ride) }} />
      <RideDivider />
      <TicketRow label={copy.seats} value={request.seats} />
      {ride.car_label !== null && <TicketRow label={copy.car} value={ride.car_label} />}
    </SectionCard>
    {cancellable && <RideText kind="footnote" muted>{copy.confirmedFootnote}</RideText>}
  </>;
}

function TicketRow({ label, value }: { label: string; value: string | number }) {
  return <View style={rideStyles.between}>
    <RideText kind="subheadline" muted>{label}</RideText>
    <View style={styles.shrink}><RideText kind="subheadlineSemibold" align="right">{value}</RideText></View>
  </View>;
}

function destinationCaption(ride: RideProjection) {
  return [ride.to_area, rides.aboutMinutes(ride.duration_minutes)].filter(Boolean).join(' · ');
}

function RideSuggestion({ ride, owner }: { ride: RideProjection; owner: SeatOwner }) {
  const time = formatRideTime(ride.departure_time);
  const summary = [formatRideDate(ride.ride_date), time, rides.seatCount(ride.seats_left)].join(' · ');
  const pickup = [rides.leavesAtTime(time), ride.pickup_note].filter(Boolean).join(' · ');
  const destination = destinationCaption(ride);
  const label = copy.suggestionLabel(ride.owner_display, ride.from_name, ride.to_name, summary);
  const fullLabel = [label, ride.owner_phone_verified && rides.phoneVerified, pickup, destination].filter(Boolean).join('. ');
  const params = { id: ride.ride_id };
  return <SectionCard>
    <Pressable accessibilityRole="button" accessibilityLabel={fullLabel} style={styles.suggestionBody}
      onPress={() => router.push({ pathname: '/ride/[id]', params })}>
      <View style={styles.suggestionHeader}>
        <RideAvatar>{ride.owner_initials}</RideAvatar>
        <View style={rideStyles.grow}>
          <View style={rideStyles.row}>
            <View style={styles.shrink}><RideText kind="subheadlineSemibold">{ride.owner_display}</RideText></View>
            {ride.owner_phone_verified && <PhoneVerifiedPill />}
          </View>
          <RideText kind="footnote" muted>{summary}</RideText>
        </View>
      </View>
      <RouteTimeline from={{ name: ride.from_name, caption: pickup }} to={{ name: ride.to_name, caption: destination }} />
    </Pressable>
    <RequestButton small label={rides.requestSeat} onPress={() => {
      if (checkSeatOwner(owner) !== 'ok') return;
      router.push({ pathname: '/ride/[id]/request', params });
    }} />
  </SectionCard>;
}

const markSize = spacing['space/40'] + spacing['space/32'];
const ownerAvatarSize = spacing['space/40'] * 2 + spacing['space/8'];
const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing['space/16'], paddingBottom: spacing['space/16'] },
  center: { alignItems: 'center' },
  section: { gap: spacing['space/16'] },
  sentText: { paddingVertical: spacing['space/24'], gap: spacing['space/8'], alignItems: 'center' },
  outcome: { paddingVertical: spacing['space/8'], gap: spacing['space/8'], alignItems: 'center' },
  mark: { borderRadius: radius['radius/full'], alignItems: 'center', justifyContent: 'center' },
  markCenter: { width: markSize, height: markSize },
  successMark: { width: markSize + spacing['space/40'], height: markSize + spacing['space/40'] },
  warning: {
    flexDirection: 'row', alignItems: 'flex-start', gap: spacing['space/12'],
    padding: spacing['space/16'], borderRadius: radius['radius/16'],
  },
  shrink: { flexShrink: 1 },
  suggestionBody: { gap: spacing['space/12'] },
  suggestionHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing['space/12'] },
  ownerPerson: {
    alignItems: 'center', paddingTop: spacing['space/4'], paddingBottom: spacing['space/8'], gap: spacing['space/8'],
  },
  ownerAvatar: {
    width: ownerAvatarSize, minHeight: ownerAvatarSize, borderRadius: radius['radius/full'],
    alignItems: 'center', justifyContent: 'center',
  },
  centerRow: { justifyContent: 'center' },
  memberRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing['space/4'] },
  seatsRow: { flexDirection: 'row', alignItems: 'center', gap: spacing['space/12'] },
});
