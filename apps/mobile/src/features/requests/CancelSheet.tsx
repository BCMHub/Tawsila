import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner } from '../../components/Banner';
import { CheckboxRow } from '../../components/CheckboxRow';
import { strings } from '../../strings';
import { dark, radius, spacing, useTheme } from '../../theme';
import type { RideRepeat } from '../rides/api';
import { formatRideDate } from '../rides/format';
import { RideButton } from '../rides/RidePresentation';
import { RideChoice, RideText, rideStyles } from '../rides/RideScreen';
import {
  RequestsError, type CancelScope, type OwnerCancelReason, type RiderCancelReason, type RideRequestsPage,
} from './api';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const riderReasons: readonly RiderCancelReason[] = [
  'change_of_plans', 'found_another_ride', 'owner_changed_plan', 'something_else',
];
const ownerReasons: readonly OwnerCancelReason[] = [
  'change_of_plans', 'car_not_available', 'not_enough_riders', 'something_else',
];

type RiderTarget = { role: 'rider'; requestId: string; rideDate: string };
type OwnerTarget = {
  role: 'owner';
  seriesId: string;
  repeat: RideRepeat;
  rideId: string | null;
  cancellableDays: RideRequestsPage['cancellable_days'];
};
export type CancelTarget = RiderTarget | OwnerTarget;
type Props = { target: CancelTarget; onClose: () => void; onCancelled: () => void };

export function CancelSheet(props: Props) {
  const { target } = props;
  const key = target.role === 'rider' ? target.requestId : `${target.seriesId}:${target.rideId ?? ''}`;
  return <CancelSheetContent key={`${target.role}:${key}`} {...props} />;
}

function CancelSheetContent({ target, onClose, onCancelled }: Props) {
  const api = useRequestsApi();
  const theme = useTheme();
  const owner = target.role === 'owner' ? target : undefined;
  const weekdays = owner?.repeat === 'weekdays';
  const [updatedDays, setUpdatedDays] = useState<OwnerTarget['cancellableDays']>();
  const [stage, setStage] = useState<'scope' | 'days' | 'reason'>(weekdays ? 'scope' : 'reason');
  const [scope, setScope] = useState<CancelScope>('all');
  const [selectedDays, setSelectedDays] = useState<string[]>([]);
  const [riderReason, setRiderReason] = useState<RiderCancelReason>();
  const [ownerReason, setOwnerReason] = useState<OwnerCancelReason>();
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  const running = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const days = updatedDays ?? owner?.cancellableDays ?? [];
  const currentDay = days.find(day => day.ride_id === owner?.rideId);
  const chosenIds = days.filter(day => selectedDays.includes(day.ride_id)).map(day => day.ride_id);
  const reason = owner ? ownerReason : riderReason;
  const canSubmit = stage === 'reason' && !blocked && (weekdays
    ? scope === 'all' || (scope === 'one_day' ? !!currentDay : chosenIds.length > 0)
    : !owner || !!currentDay);

  function openScope(next: CancelScope) {
    setScope(next);
    setSelectedDays([]);
    setOwnerReason(undefined);
    setStage(next === 'chosen_days' ? 'days' : 'reason');
  }

  async function refreshAfterRefusal(code: 'invalid_days' | 'series_not_active' | 'request_not_cancellable') {
    setBlocked(true);
    setSelectedDays([]);
    setOwnerReason(undefined);
    setRiderReason(undefined);
    setStage(weekdays ? 'scope' : 'reason');
    try {
      if (target.role === 'rider') {
        const request = await api.getSeatRequest(target.requestId);
        if (mounted.current) setBlocked(request.role !== 'rider' || !request.cancellable);
        return;
      }
      const series = target.rideId
        ? await api.listRideRequests(target.rideId).then(page => ({
          active: page.series.status === 'active', days: page.cancellable_days,
        }))
        : await api.listMySeries().then(page => {
          const item = page.series.find(row => row.series_id === target.seriesId);
          return { active: item?.status === 'active', days: item?.cancellable_days ?? [] };
        });
      if (!mounted.current) return;
      setUpdatedDays(series.days);
      setBlocked(!series.active || code === 'series_not_active');
    } catch {
      // Keep stale choices blocked. Reopening the sheet allows a fresh read by the host.
    }
  }

  async function submit() {
    if (running.current || !canSubmit || !reason) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (target.role === 'rider' && riderReason) {
        await api.cancelMySeat(target.requestId, riderReason);
      } else if (owner && ownerReason) {
        const rideIds = scope === 'all' ? null : scope === 'one_day' && currentDay ? [currentDay.ride_id] : chosenIds;
        await api.cancelMyRide({ seriesId: owner.seriesId, scope, rideIds, reason: ownerReason });
      }
    } catch (failure) {
      if (mounted.current) {
        const code = failure instanceof RequestsError ? failure.code : 'uncertain';
        setError(copy.errors[code]);
        if (code === 'invalid_days' || code === 'series_not_active' || code === 'request_not_cancellable') {
          await refreshAfterRefusal(code);
        }
      }
      return;
    } finally {
      if (mounted.current) setBusy(false);
      running.current = false;
    }
    if (mounted.current) onCancelled();
  }

  function close() {
    if (!running.current) onClose();
  }

  const title = owner ? copy.cancelThisRide : copy.cancelMySeat;
  const onlyDate = target.role === 'rider' ? target.rideDate : currentDay?.ride_date;
  const cancellingOneDay = !owner || !weekdays || scope === 'one_day';
  const submitDisabled = !canSubmit || !reason || busy;

  return <Modal transparent animationType="slide" presentationStyle="overFullScreen" onRequestClose={close}>
    <View style={styles.overlay}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: theme['overlay/scrim'], opacity: theme === dark ? 0.85 : 0.4 }]} />
      <SafeAreaView testID="cancel-sheet" edges={['bottom']} accessibilityViewIsModal
        style={[styles.sheet, { backgroundColor: theme['bg/base'] }]}>
        <ScrollView bounces={false} style={styles.scroll} contentContainerStyle={rideStyles.content}>
          <View style={rideStyles.between}>
            <View style={rideStyles.grow}><RideText kind="title2" header>{title}</RideText></View>
            <RideButton label={strings.rides.close} variant="text" compact disabled={busy} onPress={close} />
          </View>
          {error && <Banner text={error} tone="warning" />}
          {stage === 'scope' && !blocked && <>
            <RideText kind="headline" header>{copy.whichRides}</RideText>
            {currentDay && <RideButton label={copy.thisDay} variant="outline" disabled={busy}
              onPress={() => openScope('one_day')} />}
            {days.length > 0 && <RideButton label={copy.chooseDays} variant="outline" disabled={busy}
              onPress={() => openScope('chosen_days')} />}
            <RideButton label={copy.allRides} variant="outline" disabled={busy} onPress={() => openScope('all')} />
          </>}
          {stage === 'days' && <>
            <RideText kind="headline" header>{copy.chooseDays}</RideText>
            <RideText kind="footnote" muted>{copy.chooseDaysNote}</RideText>
            {days.map(day => <CheckboxRow key={day.ride_id} label={formatRideDate(day.ride_date)}
              checked={selectedDays.includes(day.ride_id)} onPress={() => setSelectedDays(previous =>
                previous.includes(day.ride_id) ? previous.filter(id => id !== day.ride_id) : [...previous, day.ride_id])} />)}
            <RideButton label={copy.cancelDays(chosenIds.length)} disabled={!chosenIds.length}
              onPress={() => setStage('reason')} />
            <RideButton label={strings.back} variant="text" onPress={() => setStage('scope')} />
          </>}
          {stage === 'reason' && !blocked && <>
            {cancellingOneDay && onlyDate && <RideText>{copy.cancelOnly(formatRideDate(onlyDate))}</RideText>}
            {weekdays && scope === 'one_day' && <RideText>{copy.otherDaysContinue}</RideText>}
            {weekdays && scope === 'all' && <RideText>{copy.stopSeriesNote}</RideText>}
            {weekdays && scope === 'chosen_days' && <RideText>{copy.cancelDays(chosenIds.length)}</RideText>}
            <RideText kind="footnote" muted>{copy.cancelRecordNote}</RideText>
            {owner ? ownerReasons.map(value => <RideChoice key={value} radio label={copy.cancelReasons[value]}
              selected={ownerReason === value} onPress={() => { if (!running.current) setOwnerReason(value); }} />)
              : riderReasons.map(value => <RideChoice key={value} radio label={copy.cancelReasons[value]}
                selected={riderReason === value} onPress={() => { if (!running.current) setRiderReason(value); }} />)}
            <Pressable testID="cancel-sheet-submit" accessibilityRole="button"
              accessibilityState={{ disabled: submitDisabled, busy }} disabled={submitDisabled}
              onPress={() => void submit()} style={({ pressed }) => [styles.submit, {
                backgroundColor: theme[pressed ? 'brand/primary-pressed' : 'brand/primary'],
                opacity: submitDisabled ? 0.5 : 1,
              }]}>
              <RideText kind="headline" color="brand/on-primary" align="center">{title}</RideText>
            </Pressable>
            {weekdays && <RideButton label={strings.back} variant="text" disabled={busy}
              onPress={() => setStage(scope === 'chosen_days' ? 'days' : 'scope')} />}
          </>}
        </ScrollView>
      </SafeAreaView>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '85%', overflow: 'hidden',
    borderTopLeftRadius: radius['radius/28'], borderTopRightRadius: radius['radius/28'],
  },
  scroll: { flexGrow: 0 },
  submit: {
    minHeight: spacing['space/40'] + spacing['space/12'], justifyContent: 'center',
    borderRadius: radius['radius/full'], padding: spacing['space/12'],
  },
});
