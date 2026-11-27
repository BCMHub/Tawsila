import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { Banner } from '../../components/Banner';
import { strings } from '../../strings';
import type { RideRepeat } from '../rides/api';
import { formatRideDate } from '../rides/format';
import { RideButton } from '../rides/RidePresentation';
import { rideStyles } from '../rides/RideScreen';
import {
  RequestsError, type CancelScope, type OwnerCancelReason, type RiderCancelReason, type RideRequestsPage,
} from './api';
import { useRequestsApi } from './RequestsApiProvider';
import { CapsLabel, ChoiceListCard, CtaBar, DestructiveButton, PlainButton, SegmentedControl, SheetFrame, SheetNote } from './RequestUi';

const copy = strings.requests;
const riderReasons: readonly RiderCancelReason[] = [
  'change_of_plans', 'found_another_ride', 'owner_changed_plan', 'something_else',
];
const ownerReasons: readonly OwnerCancelReason[] = [
  'change_of_plans', 'car_not_available', 'not_enough_riders', 'something_else',
];

type RiderTarget = { role: 'rider'; requestId: string; rideDate: string; driverName: string };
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
    if (running.current || (stage !== 'scope' && next === scope)) return;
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

  const close = useCallback(() => {
    if (!running.current) onClose();
  }, [onClose]);

  const choosingDays = stage === 'days';
  const chosenScope = weekdays && stage !== 'scope' ? scope : undefined;
  const allWeekdays = chosenScope === 'all';
  const chosenWeekdays = chosenScope === 'chosen_days';
  const title = target.role === 'rider' ? copy.cancelSeatTitle
    : allWeekdays ? copy.cancelAllTitle : chosenWeekdays ? copy.cancelDaysTitle : copy.cancelRideTitle;
  const subtitle = target.role === 'rider' ? copy.cancelSeatSubtitle(target.driverName)
    : allWeekdays ? copy.cancelAllSubtitle : chosenWeekdays ? copy.cancelDaysSubtitle
      : stage === 'reason' ? copy.cancelRideSubtitle : undefined;
  const keepLabel = owner ? copy.keepRide : copy.keepSeat;
  const selectedDayLabel = copy.cancelDays(chosenIds.length);
  const confirmLabel = owner ? allWeekdays ? copy.cancelAllRides : chosenWeekdays ? selectedDayLabel : copy.cancelRide
    : copy.cancelMySeat;

  const onlyDate = target.role === 'rider' ? target.rideDate : currentDay?.ride_date;
  let reasonNote: string = copy.cancelRecordNote;
  if (allWeekdays) {
    reasonNote = copy.cancelNote(copy.stopSeriesNote);
  } else if (chosenWeekdays) {
    reasonNote = copy.cancelNote(copy.cancelSentence(selectedDayLabel));
  } else if (onlyDate) {
    const dayNote = copy.cancelOnly(formatRideDate(onlyDate));
    reasonNote = copy.cancelNote(weekdays ? copy.cancelWeekdayNote(dayNote) : copy.cancelSentence(dayNote));
  }

  function toggleDay(id: string) {
    setSelectedDays(previous => previous.includes(id) ? previous.filter(day => day !== id) : [...previous, id]);
  }

  const scopeOptions: { value: CancelScope; label: string; accessibilityLabel?: string }[] = [];
  if (currentDay) scopeOptions.push({
    value: 'one_day', label: formatRideDate(currentDay.ride_date), accessibilityLabel: copy.thisDay,
  });
  if (days.length) scopeOptions.push({ value: 'chosen_days', label: copy.chooseDays });
  scopeOptions.push({ value: 'all', label: copy.allRides });

  return <SheetFrame testID="cancel-sheet" title={title} subtitle={subtitle}
    dismissDisabled={busy} onDismiss={close}
    headerAction={weekdays && stage !== 'scope' && !blocked && <RideButton
      label={strings.back} variant="text" compact disabled={busy}
      onPress={() => setStage(stage === 'reason' && chosenWeekdays ? 'days' : 'scope')} />}
    footer={<CtaBar>
      {choosingDays && <DestructiveButton label={selectedDayLabel} disabled={!chosenIds.length}
        onPress={() => setStage('reason')} />}
      {stage === 'reason' && !blocked && <DestructiveButton testID="cancel-sheet-submit"
        label={confirmLabel} busy={busy} disabled={!canSubmit || !reason || busy} onPress={() => void submit()} />}
      <PlainButton label={keepLabel} disabled={busy} onPress={close} />
    </CtaBar>}>
    {error && <Banner text={error} tone="warning" />}
    {weekdays && !blocked && <View style={rideStyles.stack}>
      <CapsLabel>{copy.cancelScopeLabel}</CapsLabel>
      <SegmentedControl testID="cancel-sheet-scope" options={scopeOptions} value={chosenScope}
        disabled={busy} onChange={openScope} />
    </View>}
    {choosingDays && <>
      <CapsLabel>{copy.cancelDayListLabel}</CapsLabel>
      <ChoiceListCard role="checkbox"
        options={days.map(day => ({ value: day.ride_id, label: formatRideDate(day.ride_date) }))}
        isChecked={id => selectedDays.includes(id)} onChange={toggleDay} />
      <SheetNote text={copy.chooseDaysNote} />
    </>}
    {stage === 'reason' && !blocked && <>
      <CapsLabel>{copy.cancelReasonLabel}</CapsLabel>
      {owner ? <ChoiceListCard options={ownerReasons.map(value => ({ value, label: copy.cancelReasons[value] }))}
        isChecked={value => ownerReason === value}
        onChange={value => { if (!running.current) setOwnerReason(value); }} />
        : <ChoiceListCard options={riderReasons.map(value => ({ value, label: copy.cancelReasons[value] }))}
          isChecked={value => riderReason === value}
          onChange={value => { if (!running.current) setRiderReason(value); }} />}
      <SheetNote text={reasonNote} warning={allWeekdays} />
    </>}
  </SheetFrame>;
}
