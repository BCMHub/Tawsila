import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner } from '../../components/Banner';
import { Icon } from '../../components/Icon';
import { ErrorState } from '../../components/States';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import type { MyRideStatus, RequestView } from '../requests/api';
import type { RideProjection } from './api';
import { formatRideDate, formatRideTime } from './format';
import { RideAvatar, RideBadge, RideButton, RideDivider, RideNotice, RideSymbol, RouteTimeline } from './RidePresentation';
import { RideCard, RideText, rideStyles } from './RideScreen';
import { buildShareMessage } from './shareMessage';
import { ShareRideSheet } from './ShareRideSheet';

const copy = strings.rides;
const requestCopy = strings.requests;
type StaticRide = Pick<RideProjection, 'from_name' | 'to_name' | 'ride_date' | 'departure_time'>;

export type RideDetailData =
  | { kind: 'loading'; fallback?: StaticRide }
  | { kind: 'status_error'; fallback: StaticRide }
  | { kind: 'ready'; status: MyRideStatus; fallback: StaticRide & Pick<RideProjection, 'share_code'>; hasAttempt: boolean }
  | { kind: 'not_found' }
  | { kind: 'error' };

export function DetailScreen({ title, onBack, onRefresh, refreshing, footer, children }: {
  title: string; onBack?: () => void; onRefresh?: () => void; refreshing: boolean;
  footer?: ReactNode; children: ReactNode;
}) {
  const theme = useTheme();
  const backSize = spacing['space/40'] + spacing['space/4'];
  return <SafeAreaView style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <View style={[rideStyles.between, { paddingHorizontal: spacing['space/16'], minHeight: spacing['space/24'] * 2 }]}>
      {onBack && <Pressable accessibilityRole="button" accessibilityLabel={strings.back} onPress={onBack}
        style={{ width: backSize, height: backSize, borderRadius: radius['radius/full'],
          alignItems: 'center', justifyContent: 'center', backgroundColor: theme['bg/elevated'],
          borderWidth: 1, borderColor: theme.separator }}>
        <Icon name="back" size={spacing['space/20']} color={theme['label/primary']} />
      </Pressable>}
      <View style={rideStyles.grow}><RideText kind="headline" header align="center">{title}</RideText></View>
      {onBack && <View style={{ width: backSize }} />}
    </View>
    <FlatList testID="ride-detail-scroll" style={rideStyles.grow} contentContainerStyle={{ padding: spacing['space/16'] }}
      data={[children]} renderItem={({ item }) => <View style={{ gap: spacing['space/16'] }}>{item}</View>}
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
        tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} /> : undefined} />
    {footer && <View style={[rideStyles.stack, { paddingHorizontal: spacing['space/16'], paddingVertical: spacing['space/8'] }]}>
      {footer}
    </View>}
  </SafeAreaView>;
}

function StatusRow({ label, onPress }: { label: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={[rideStyles.between, { minHeight: spacing['space/40'] + spacing['space/4'] }]}>
    <View style={rideStyles.grow}><RideText kind="subheadlineSemibold">{label}</RideText></View>
    <RideSymbol name="forward" size={spacing['space/12']} color="label/secondary" />
  </Pressable>;
}

function statusLabel(request: RequestView, dayState: MyRideStatus['day_state']) {
  if (request.state === 'accepted') {
    if (request.hold?.state === 'unavailable') {
      return dayState === 'cancelled' ? requestCopy.rideCancelled : requestCopy.rideNotAvailable;
    }
    if (request.hold?.state === 'departed') return requestCopy.rideLeft;
  }
  return requestCopy[request.state];
}

function StatusRows({ status, hasAttempt, onResumeRequest }: {
  status: MyRideStatus; hasAttempt: boolean; onResumeRequest?: (id: string) => void;
}) {
  const theme = useTheme();
  const id = status.ride.ride_id;
  const owner = status.is_owner ? status.owner : undefined;
  const rows = status.is_owner ? [] : status.requests;
  if (!hasAttempt && !owner && !rows.length) return null;

  const singleConfirmed = !hasAttempt && rows.length === 1 &&
    rows[0].state === 'accepted' && rows[0].hold?.state === 'confirmed';
  const content = <>
    {hasAttempt && <StatusRow label={requestCopy.checking} onPress={() => onResumeRequest?.(id)} />}
    {owner && <>
      {hasAttempt && <RideDivider />}
      <StatusRow label={requestCopy.ownerStatus(owner.pending_count, owner.riders_count)}
        onPress={() => router.push({ pathname: '/ride/[id]/requests', params: { id } })} />
    </>}
    {rows.map((request, index) => <View key={request.request_id} style={rideStyles.stack}>
      {(hasAttempt || index > 0) && <RideDivider />}
      <StatusRow label={statusLabel(request, status.day_state)}
        onPress={() => router.push({ pathname: '/request/[id]', params: { id: request.request_id } })} />
    </View>)}
  </>;

  return singleConfirmed
    ? <View testID="confirmed-status-card" style={{
      backgroundColor: theme['bg/elevated'], borderRadius: radius['radius/20'],
      paddingHorizontal: spacing['space/16'], paddingTop: spacing['space/4'], paddingBottom: spacing['space/4'],
    }}>{content}</View>
    : <RideCard>{content}</RideCard>;
}

function AvailableRide({ status }: { status: MyRideStatus }) {
  const { ride, seats_left, is_owner, requests } = status;
  const hasOpenRequest = requests.some(request => request.state === 'pending' ||
    (request.state === 'accepted' && request.hold?.state === 'confirmed'));
  const date = formatRideDate(ride.ride_date);
  const schedule = [
    ride.from_area, date, formatRideTime(ride.departure_time),
    ride.repeat === 'weekdays' ? copy.weekdays : copy.once,
    ride.flex_minutes > 0 ? `± ${copy.minutes(ride.flex_minutes)}` : null,
  ].filter(Boolean).join(' · ');
  const destination = [ride.to_area, ride.duration_minutes > 0 ? copy.aboutMinutes(ride.duration_minutes) : null]
    .filter(Boolean).join(' · ');

  return <>
    <RideCard>
      <RouteTimeline from={{ name: ride.from_name, caption: schedule }} to={{ name: ride.to_name, caption: destination }} />
      {(ride.pickup_note || ride.notes) && <View style={rideStyles.row}>
        {ride.pickup_note && <RideBadge icon="pin">
          {copy.pickup}{': '}<RideText kind="caption1" muted>{ride.pickup_note}</RideText>
        </RideBadge>}
        {ride.notes && <RideBadge icon="note">{ride.notes}</RideBadge>}
      </View>}
    </RideCard>
    <RideCard>
      <View style={rideStyles.between}>
        <RideAvatar large>{ride.owner_initials}</RideAvatar>
        <View style={rideStyles.grow}>
          <View style={[rideStyles.row, { rowGap: spacing['space/4'] }]}>
            <RideText kind="subheadlineSemibold">{ride.owner_display}</RideText>
            {ride.owner_phone_verified && <RideBadge icon="verified" tone="accent">{copy.phoneVerified}</RideBadge>}
          </View>
          <RideText kind="footnote" muted>{copy.memberSince(ride.owner_member_since)}</RideText>
          <RideText kind="footnote" muted>
            {ride.car_label && <><RideText kind="footnote" muted>{ride.car_label}</RideText>{' · '}</>}
            <RideText kind="footnote" muted>{copy.seatsLeft(seats_left)}</RideText>
          </RideText>
        </View>
      </View>
    </RideCard>
    {!is_owner && <RideNotice icon="lock">
      {!hasOpenRequest && `${requestCopy.detailPickupPrivacy(ride.pickup_note !== null)} `}
      {requestCopy.detailPrivacy}
    </RideNotice>}
  </>;
}

type DetailBanner = 'full' | 'withdrawn' | 'unavailable';

function detailBanner(status: MyRideStatus): DetailBanner | undefined {
  if (status.day_state === 'cancelled' || status.day_state === 'departed') return 'unavailable';
  if (status.day_state === 'withdrawn') return 'withdrawn';
  if (status.day_state === 'full' && !status.is_owner && !status.requests.length) return 'full';
}

function UnavailableRide({ banner, ride }: { banner: DetailBanner; ride?: RideProjection }) {
  const date = ride && formatRideDate(ride.ride_date);
  const variants = {
    full: {
      message: ride && date ? copy.full(ride.owner_display.replace(/\s+\p{L}\.$/u, ''), date) : copy.unavailable,
      badge: copy.fullStatus, caption: copy.noSeatsLeft,
    },
    unavailable: { message: copy.unavailable, badge: copy.unavailableStatus, caption: copy.cancelledOrDeparted },
    withdrawn: { message: requestCopy.withdrawnRideBanner, badge: requestCopy.withdrawnRideBadge, caption: requestCopy.withdrawnRideCaption },
  };
  const { message, badge, caption } = variants[banner];
  return <>
    <Banner tone="warning" text={message} />
    {ride && <RideCard>
      <View style={rideStyles.between}>
        <View style={rideStyles.grow}><RideText kind="subheadlineSemibold">{copy.toDestination(ride.to_name)}</RideText></View>
        <RideBadge tone="status">{badge}</RideBadge>
      </View>
      <RouteTimeline from={{
        name: ride.from_name, caption: `${date} · ${formatRideTime(ride.departure_time)} · ${ride.owner_display}`,
      }} to={{ name: ride.to_name, caption }} />
    </RideCard>}
  </>;
}

export function RideDetail({ data = { kind: 'not_found' }, onShare, onBack, shared = false, onRequestSeat,
  onResumeRequest, onRetry, onRefresh, refreshing = false }: {
  data?: RideDetailData; onShare?: () => void; onBack?: () => void; shared?: boolean;
  onRequestSeat?: (id: string) => void; onResumeRequest?: (id: string) => void;
  onRetry?: () => void; onRefresh?: () => void; refreshing?: boolean;
}) {
  const theme = useTheme();
  const [shareFor, setShareFor] = useState<RideDetailData>();
  const status = data.kind === 'ready' ? data.status : undefined;
  const ride = status?.ride;
  const banner = status ? detailBanner(status) : data.kind === 'not_found' ? 'unavailable' : undefined;
  const full = banner === 'full';
  const canRequest = status && !status.is_owner && status.day_state === 'available' && status.can_request !== 'already_requested';
  const staticRide = data.kind === 'loading' || data.kind === 'status_error' ? data.fallback : undefined;
  const title = shared && (banner || !ride) ? copy.sharedRide : copy.detail;

  function goToBoard() {
    router.push({
      pathname: '/',
      params: ride
        ? { day: full ? ride.ride_date : 'all', direction: ride.direction, routeId: ride.route_id }
        : { day: 'all' },
    });
  }

  const footer = banner ? <>
    <RideButton label={full && ride ? copy.seeSameDay(formatRideDate(ride.ride_date)) : copy.seeCurrent} onPress={goToBoard} />
    <RideButton label={copy.post} variant="text" onPress={() => router.push('/post')} />
  </> : ride && <>
    {canRequest && <RideButton label={copy.requestASeat} onPress={() => onRequestSeat?.(ride.ride_id)} />}
    <RideButton label={copy.share} variant="outline" onPress={onShare ?? (() => setShareFor(data))} />
  </>;
  const share = !banner && data.kind === 'ready' && shareFor === data
    ? buildShareMessage({ ...data.status.ride, share_code: data.fallback.share_code }, process.env.EXPO_PUBLIC_SHARE_LINK_BASE_URL)
    : undefined;

  return <>
    <DetailScreen title={title} onBack={onBack}
      footer={footer} refreshing={refreshing} onRefresh={onRefresh}>
      {data.kind === 'ready' && <StatusRows status={data.status} hasAttempt={data.hasAttempt} onResumeRequest={onResumeRequest} />}
      {banner ? <UnavailableRide banner={banner} ride={ride} /> :
        status && <AvailableRide status={status} />}
      {staticRide && <RideCard>
        <RouteTimeline from={{ name: staticRide.from_name,
          caption: `${formatRideDate(staticRide.ride_date)} · ${formatRideTime(staticRide.departure_time)}`,
        }} to={{ name: staticRide.to_name }} />
      </RideCard>}
      {data.kind === 'loading' &&
        <ActivityIndicator accessibilityLabel={strings.loading} color={theme['brand/primary']} />}
      {data.kind === 'status_error' && onRetry && <RideCard>
        <StatusRow label={requestCopy.statusError} onPress={onRetry} />
      </RideCard>}
      {data.kind === 'error' && onRetry && <ErrorState onRetry={onRetry} />}
    </DetailScreen>
    {share && <ShareRideSheet {...share} onClose={() => setShareFor(undefined)} />}
  </>;
}
