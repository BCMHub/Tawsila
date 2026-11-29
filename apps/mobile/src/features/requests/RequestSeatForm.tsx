import type { PropsWithChildren, ReactNode } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TextField } from '../../components/TextField';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import type { RideProjection } from '../rides/api';
import { formatRideDate, formatRideTime } from '../rides/format';
import { RideAvatar, RideBadge, RideDivider, RideSymbol, RouteTimeline } from '../rides/RidePresentation';
import { RideCard, RideText, rideStyles } from '../rides/RideScreen';
import { InlineRequestNav, PinBox, SectionCard } from './RequestUi';

const copy = strings.requests;
const rides = strings.rides;
const pickupLimit = 80;
const messageLimit = 200;

export type RequestDraft = { seats: number; pickupText: string; message: string; editingPickup: boolean };

export function driverFirstName(ride: RideProjection) {
  return ride.owner_display.replace(/\s+\p{L}\.$/u, '');
}

export function RequestSeatLayout({ onBack, refresh, refreshing, footer, children }: PropsWithChildren<{
  onBack: () => void; refresh: () => void; refreshing: boolean; footer?: ReactNode;
}>) {
  const theme = useTheme();
  return <SafeAreaView edges={footer ? ['top', 'left', 'right'] : undefined}
    style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <KeyboardAvoidingView style={rideStyles.grow} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <InlineRequestNav title={rides.requestASeat} onBack={onBack} />
      <FlatList testID="request-seat-scroll" style={rideStyles.grow} keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        data={[children]} renderItem={({ item }) => <View style={{ gap: spacing['space/16'] }}>{item}</View>}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh}
          tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />} />
      {footer}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

export function RequestTripSummary({ ride }: { ride: RideProjection }) {
  return <SectionCard>
    <View style={styles.tripSummary}>
      <RideAvatar>{ride.owner_initials}</RideAvatar>
      <View style={rideStyles.grow}>
        <RideText kind="subheadlineSemibold">{ride.from_name} → {ride.to_name}</RideText>
        <RideText kind="footnote" muted>{ride.owner_display} · {formatRideDate(ride.ride_date)} · {formatRideTime(ride.departure_time)}</RideText>
        <RideBadge>{ride.repeat === 'weekdays' ? rides.weekdays : rides.once}</RideBadge>
      </View>
    </View>
  </SectionCard>;
}

export function RequestRideSummary({ ride }: { ride: RideProjection }) {
  return <RideCard>
    <RouteTimeline from={{ name: ride.from_name }} to={{ name: ride.to_name }} />
    <RideDivider />
    <View style={rideStyles.row}>
      <RideBadge icon="clock">{formatRideDate(ride.ride_date)} · {formatRideTime(ride.departure_time)}</RideBadge>
      <RideBadge>{ride.repeat === 'weekdays' ? rides.weekdays : rides.once}</RideBadge>
    </View>
    <RideText kind="footnote" muted>{ride.owner_display}</RideText>
  </RideCard>;
}

export function RequestSeatForm({ ride, seatsLeft, draft, changeDraft, locked }: {
  ride?: RideProjection; seatsLeft?: number; draft: RequestDraft; changeDraft: (patch: Partial<RequestDraft>) => void;
  locked: boolean;
}) {
  const name = ride && driverFirstName(ride);
  const note = ride?.pickup_note;
  const suggestion = draft.pickupText.trim();
  const editing = draft.editingPickup || (locked && !!draft.pickupText);
  return <>
    <SectionCard>
      <View style={rideStyles.between}>
        <View style={rideStyles.grow}>
          <RideText kind="headline">{copy.seats}</RideText>
          {seatsLeft !== undefined && <RideText kind="footnote" muted>{copy.seatsAvailable(seatsLeft)}</RideText>}
        </View>
        <View style={styles.stepper}>
          <SeatStep icon="minus" label={rides.removeSeat}
            disabled={locked || draft.seats <= 1} onPress={() => changeDraft({ seats: draft.seats - 1 })} />
          <RideText kind="title3">{draft.seats}</RideText>
          <SeatStep icon="plus" label={rides.addSeat}
            disabled={locked || draft.seats >= (seatsLeft ?? draft.seats)} onPress={() => changeDraft({ seats: draft.seats + 1 })} />
        </View>
      </View>
    </SectionCard>
    <SectionCard title={copy.pickupPreference}>
      {name && note !== null && <RideText kind="footnote" muted>{copy.pickupHelper(name)}</RideText>}
      <PinBox title={suggestion || note || (name && copy.suggestPickupTitle(name))}
        caption={suggestion ? copy.yourSuggestion : name && (note ? copy.driverPickupNote(name) : copy.suggestPickupCaption)}
        onEdit={() => changeDraft({ editingPickup: true })} editDisabled={locked} />
      {editing && <>
        <TextField label={copy.pickupPreference} value={draft.pickupText} maxLength={pickupLimit} editable={!locked}
          onChangeText={pickupText => changeDraft({ pickupText })} multiline />
        <View style={rideStyles.between}>
          <View style={rideStyles.grow}><RideText kind="footnote" muted>{rides.contactHelp}</RideText></View>
          <RideText kind="footnote" muted>{rides.counter(draft.pickupText.length, pickupLimit)}</RideText>
        </View>
      </>}
    </SectionCard>
    <TextField label={name ? copy.optionalMessageTo(name) : copy.message} placeholder={name ? undefined : copy.optional}
      value={draft.message} maxLength={messageLimit} editable={!locked}
      onChangeText={message => changeDraft({ message })} multiline />
  </>;
}

function SeatStep({ icon, label, disabled, onPress }: {
  icon: 'minus' | 'plus'; label: string; disabled: boolean; onPress: () => void;
}) {
  const theme = useTheme();
  const minus = icon === 'minus';
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, busy: false }}
    disabled={disabled} onPress={onPress} hitSlop={spacing['space/4']}
    style={[styles.stepButton, {
      backgroundColor: theme[minus ? 'fill/secondary' : 'brand/tint'], opacity: disabled ? 0.5 : 1,
    }]}>
    <RideSymbol name={icon} size={spacing['space/16']} color={minus ? 'label/secondary' : 'brand/primary'} />
  </Pressable>;
}

const stepSize = spacing['space/32'] + spacing['space/4'];
const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing['space/16'], paddingTop: spacing['space/8'], paddingBottom: spacing['space/16'] },
  tripSummary: { flexDirection: 'row', gap: spacing['space/12'], alignItems: 'center' },
  stepper: { flexDirection: 'row', gap: spacing['space/16'], alignItems: 'center' },
  stepButton: {
    width: stepSize, height: stepSize, borderRadius: radius['radius/full'],
    justifyContent: 'center', alignItems: 'center',
  },
});
