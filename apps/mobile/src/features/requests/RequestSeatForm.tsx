import type { PropsWithChildren } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../components/Icon';
import { TextField } from '../../components/TextField';
import { strings } from '../../strings';
import { radius, spacing, useTheme } from '../../theme';
import type { RideProjection } from '../rides/api';
import { formatRideDate, formatRideTime } from '../rides/format';
import { RideBadge, RideButton, RideDivider, RouteTimeline } from '../rides/RidePresentation';
import { RideCard, RideText, rideStyles } from '../rides/RideScreen';

const copy = strings.requests;
const rides = strings.rides;
const pickupLimit = 80;
const messageLimit = 200;

export type RequestDraft = { seats: number; pickupText: string; message: string; editingPickup: boolean };

export function driverFirstName(ride: RideProjection) {
  return ride.owner_display.replace(/\s+\p{L}\.$/u, '');
}

export function RequestSeatLayout({ onBack, refresh, refreshing, children }: PropsWithChildren<{
  onBack: () => void; refresh: () => void; refreshing: boolean;
}>) {
  const theme = useTheme();
  const backSize = spacing['space/40'] + spacing['space/4'];
  return <SafeAreaView style={[rideStyles.grow, { backgroundColor: theme['bg/base'] }]}>
    <KeyboardAvoidingView style={rideStyles.grow} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[rideStyles.between, { paddingHorizontal: spacing['space/16'] }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={strings.back} onPress={onBack}
          style={{ width: backSize, height: backSize, borderRadius: radius['radius/full'],
            alignItems: 'center', justifyContent: 'center', backgroundColor: theme['bg/elevated'],
            borderWidth: 1, borderColor: theme.separator }}>
          <Icon name="back" size={spacing['space/20']} color={theme['label/primary']} />
        </Pressable>
        <RideText kind="headline" header align="center">{rides.requestASeat}</RideText>
        <View style={{ width: backSize }} />
      </View>
      <FlatList testID="request-seat-scroll" style={rideStyles.grow} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: spacing['space/16'] }}
        data={[children]} renderItem={({ item }) => <View style={{ gap: spacing['space/16'] }}>{item}</View>}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh}
          tintColor={theme['brand/primary']} colors={[theme['brand/primary']]} />} />
    </KeyboardAvoidingView>
  </SafeAreaView>;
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

export function RequestSeatForm({ ride, seatsLeft, draft, changeDraft, locked, busy, onSend }: {
  ride?: RideProjection; seatsLeft: number; draft: RequestDraft; changeDraft: (patch: Partial<RequestDraft>) => void;
  locked: boolean; busy: boolean; onSend: () => void;
}) {
  const note = ride?.pickup_note;
  const editing = draft.editingPickup || (locked && !!draft.pickupText);
  return <>
    <RideCard>
      <View style={rideStyles.between}>
        <RideText kind="headline">{copy.seats}</RideText>
        <View style={rideStyles.row}>
          <RideButton label={rides.removeSeat} icon="minus" iconOnly compact variant="tint"
            disabled={locked || draft.seats <= 1} onPress={() => changeDraft({ seats: draft.seats - 1 })} />
          <RideText kind="title3">{draft.seats}</RideText>
          <RideButton label={rides.addSeat} icon="plus" iconOnly compact variant="tint"
            disabled={locked || draft.seats >= seatsLeft} onPress={() => changeDraft({ seats: draft.seats + 1 })} />
        </View>
      </View>
    </RideCard>
    <RideCard>
      <View style={rideStyles.between}>
        {!editing && <RideText kind="headline">{copy.pickupPreference}</RideText>}
        <RideButton label={copy.edit} variant="text" compact disabled={locked}
          onPress={() => changeDraft({ editingPickup: true })} />
      </View>
      {ride && <RideText>{note ?? copy.suggestPickup(driverFirstName(ride))}</RideText>}
      {ride && note !== null && <RideText kind="footnote" muted>{copy.pickupHelper(driverFirstName(ride))}</RideText>}
      {editing && <>
        <TextField label={copy.pickupPreference} value={draft.pickupText} maxLength={pickupLimit} editable={!locked}
          onChangeText={pickupText => changeDraft({ pickupText })} multiline />
        <View style={rideStyles.between}>
          <View style={rideStyles.grow}><RideText kind="footnote" muted>{rides.contactHelp}</RideText></View>
          <RideText kind="footnote" muted>{rides.counter(draft.pickupText.length, pickupLimit)}</RideText>
        </View>
      </>}
    </RideCard>
    <TextField label={copy.message} placeholder={copy.optional} value={draft.message} maxLength={messageLimit} editable={!locked}
      onChangeText={message => changeDraft({ message })} multiline />
    <RideButton label={copy.send} disabled={locked} busy={busy} onPress={onSend} />
  </>;
}
