/**
 * TAW-30 T5 red-phase contract for R9a, R9b, R9e and R9f, including the once variant.
 *
 * Modules and exports expected:
 * - features/requests/CancelSheet.tsx (T7): named CancelSheet({ target, onClose, onCancelled }),
 *   mounted while open. Rider target: { role: 'rider', requestId, rideDate }.
 *   Owner target: { role: 'owner', seriesId, repeat, cancellableDays, rideId }; rideId is
 *   the R4 origin id or null for the R3 series entry. Parent supplies the reader snapshot.
 *   On refusal the sheet refreshes the origin through the provider and renders the updated
 *   choices and message. onClose and onCancelled are no-argument host callbacks.
 *   testIDs "cancel-sheet", "cancel-sheet-submit" follow trips.test.tsx and requestDetail.test.tsx.
 * - features/requests/api.ts (T6, slice 1): RequestsError(code, classification, messageKey);
 *   types RequestsApi, RequestView, RiderCancelReason, OwnerCancelReason, CancelMyRideInput,
 *   CancelMyRideResult, RideRequestsPage, MySeriesResult. Reads: listRideRequests(rideId),
 *   listMySeries(). Writes: cancelMySeat(requestId, reason), cancelMyRide(input) with camelCase
 *   keys and null rideIds for all (slice 1). features/rides/api.ts: RideProjection (existing).
 * - features/requests/RequestsApiProvider.tsx (T6): RequestsApiProvider({ api, children }),
 *   useRequestsApi(). The sheet receives identifiers from its host and needs no router or
 *   pending-attempt session mock.
 *
 * Strings asserted (line numbers refer to spec-wrapped.md):
 * - "this day" and "Which rides?" (case-insensitive), "Choose days", "All rides"
 *   (11.1 lines 659–660, 668–669; 11.2 line 691; scope labels per spec).
 * - "Change of plans" (R-13 addendum), "Found another ride", "The owner changed the plan",
 *   "Something else", "Car not available", "Not enough riders" (3.3 line 123 has the codes;
 *   English labels from the approved R9a/R9b frames referenced at 11.1 lines 668–669).
 * - "Sun 22 Nov", "Mon 23 Nov", "Tue 24 Nov", "Wed 25 Nov" (fixture days formatted as in
 *   R9e, 11.1 lines 668–669; available rows come from cancellable_days, 5.7 lines 331, 337).
 * - "Cancel 1 day" and "Cancel 2 days" (R9e day-selection action from the frame at line 668,
 *   singular inferred). It advances to the reason step, where "cancel-sheet-submit" commits.
 * - "No penalty; the reason and time are recorded." (approved R9a/R9b/R9f note clause,
 *   11.1 lines 668–669, 3.3 lines 123–126); "Cancels Sun 22 Nov only" (R9a/R9b note with
 *   the fixture date), "your other weekday rides continue." (R9b note),
 *   "The ride stays on the days you don’t tick.
 *   We’ll ask for a reason next. No penalty." (approved R9e note, 11.1 lines 668–669).
 *   "No more days of this ride will run." is the R9f spec copy (11.2 line 688).
 * - "Some days changed. Check and try again." (11.1 line 669, 11.4 line 710).
 *   "This weekday ride was already stopped." (11.4 lines 710–711, 5.6 line 280).
 */
import { afterEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ComponentProps } from 'react';
import { Animated, PanResponder, type GestureResponderEvent, type PanResponderGestureState } from 'react-native';
import * as theme from '../../theme';
import type { RideProjection } from '../../features/rides/api';
import { CancelSheet } from '../../features/requests/CancelSheet';
import { RequestsError, type CancelMyRideInput, type CancelMyRideResult, type MySeriesResult, type OwnerCancelReason, type RequestView, type RequestsApi, type RideRequestsPage, type RiderCancelReason } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import { PinBox } from '../../features/requests/RequestUi';
import { WithSafeArea } from './withSafeArea';

const first = { ride_id: 'ride-1', ride_date: '2026-11-22', departure_time: '07:30', seats_taken: 2 };
const second = { ...first, ride_id: 'ride-2', ride_date: '2026-11-23', seats_taken: 0 };
const third = { ...first, ride_id: 'ride-3', ride_date: '2026-11-24', seats_taken: 1 };
const fourth = { ...first, ride_id: 'ride-4', ride_date: '2026-11-25', seats_taken: 0 };
const ride: RideProjection = {
  ride_id: first.ride_id, share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: first.ride_date, departure_time: first.departure_time, departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 4, seats_left: 2, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: true,
  owner_display: 'Sherif E.', owner_initials: 'SE', owner_member_since: 'Oct 2026',
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const cancelledSeat: RequestView = {
  request_id: 'req-1', client_request_id: 'key-1', role: 'rider', seats: 2, state: 'cancelled',
  expired_cause: null, closed_by_side: 'rider', created_at: '2026-11-21T18:00:00Z',
  decided_at: '2026-11-21T19:00:00Z', closed_at: '2026-11-21T20:00:00Z',
  ride_id: first.ride_id, ride_date: first.ride_date, pickup_text: null, message: null,
  driver: { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true },
  ride: { ...ride, is_own: false, seats_left: 4 }, day_state: 'available',
  series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active',
  hold: { state: 'cancelled', by: 'rider', cancelled_at: '2026-11-21T20:00:00Z' },
  cancellable: false, last_cancel_reason: null,
};

function ridePage(cancellableDays: RideRequestsPage['cancellable_days']): RideRequestsPage {
  return {
    ride: { ...ride, state: 'departed' }, day_state: 'departed',
    series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
    pending: [], recent: [], riders: [], cancellable_days: cancellableDays,
  };
}

function seriesPage(cancellableDays: MySeriesResult['series'][number]['cancellable_days']): MySeriesResult {
  return {
    series: [{
      series_id: 'series-1', repeat: 'weekdays', status: 'active', from_name: 'Maadi',
      to_name: 'New Cairo', direction: 'a_to_b', departure_time: '07:30', first_date: '2026-11-22',
      seats_offered: 4, riders_upcoming: 0, next_ride_id: cancellableDays[0]?.ride_id ?? null,
      cancellable_days: cancellableDays,
    }],
  };
}

const riderTarget = { role: 'rider', requestId: 'req-1', rideDate: first.ride_date, driverName: cancelledSeat.driver.display } as const;
const ownerTarget = {
  role: 'owner' as const, seriesId: 'series-1', repeat: 'weekdays' as const,
  rideId: first.ride_id, cancellableDays: [first, second, third],
};

function fixture() {
  const listRideRequests = jest.fn<(id: string) => Promise<RideRequestsPage>>();
  const listMySeries = jest.fn<() => Promise<MySeriesResult>>();
  const cancelMySeat = jest.fn<(id: string, reason: RiderCancelReason) => Promise<RequestView>>();
  const cancelMyRide = jest.fn<(input: CancelMyRideInput) => Promise<CancelMyRideResult>>();
  const onCancelled = jest.fn<() => void>();
  const onClose = jest.fn<() => void>();
  const api = { cancelMySeat, cancelMyRide, listRideRequests, listMySeries } as unknown as RequestsApi;
  return {
    cancelMySeat, cancelMyRide, listRideRequests, listMySeries, onCancelled, onClose,
    start: (target: ComponentProps<typeof CancelSheet>['target']) => render(
      <RequestsApiProvider api={api}>
        <CancelSheet target={target} onClose={onClose} onCancelled={onCancelled} />
      </RequestsApiProvider>,
      { wrapper: WithSafeArea },
    ),
  };
}

const riderReasons: { label: string; reason: RiderCancelReason }[] = [
  { label: 'Change of plans', reason: 'change_of_plans' },
  { label: 'Found another ride', reason: 'found_another_ride' },
  { label: 'The owner changed the plan', reason: 'owner_changed_plan' },
  { label: 'Something else', reason: 'something_else' },
];
const ownerReasons: { label: string; reason: OwnerCancelReason }[] = [
  { label: 'Change of plans', reason: 'change_of_plans' },
  { label: 'Car not available', reason: 'car_not_available' },
  { label: 'Not enough riders', reason: 'not_enough_riders' },
  { label: 'Something else', reason: 'something_else' },
];

function expectOnlyRiderReasons(sheet: ReturnType<typeof within>) {
  for (const { label } of riderReasons) expect(sheet.getByText(label)).toBeTruthy();
  expect(sheet.queryByText('Car not available')).toBeNull();
  expect(sheet.queryByText('Not enough riders')).toBeNull();
}

function expectOnlyOwnerReasons(sheet: ReturnType<typeof within>) {
  for (const { label } of ownerReasons) expect(sheet.getByText(label)).toBeTruthy();
  expect(sheet.queryByText('Found another ride')).toBeNull();
  expect(sheet.queryByText('The owner changed the plan')).toBeNull();
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const auditNote = 'No penalty; the reason and time are recorded.';

test.each(riderReasons)('3.3 / 5.5 / 11.1 R9a applies only to this seat day and submits $reason', async ({ label, reason }) => {
  const f = fixture();
  f.cancelMySeat.mockResolvedValue(cancelledSeat);
  await f.start(riderTarget);
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  expect(sheet.queryByText('Choose days')).toBeNull();
  expect(sheet.queryByText('All rides')).toBeNull();
  expect(sheet.getByText('Cancels Sun 22 Nov only', { exact: false })).toBeTruthy();
  expect(sheet.getByText(auditNote, { exact: false })).toBeTruthy();
  expectOnlyRiderReasons(sheet);
  await fireEvent.press(sheet.getByText(label));
  expect(f.cancelMySeat).not.toHaveBeenCalled();

  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMySeat.mock.calls).toEqual([['req-1', reason]]);
  expect(f.cancelMyRide).not.toHaveBeenCalled();
  await waitFor(() => expect(f.onCancelled).toHaveBeenCalledTimes(1));
});

test.each(ownerReasons)('3.3 / 5.6 step 5 / 11.1 R9b submits one_day with the current id and $reason', async ({ label, reason }) => {
  const f = fixture();
  f.cancelMyRide.mockResolvedValue({ seriesId: 'series-1', seriesStatus: 'active', cancelledRideIds: ['ride-1'] });
  await f.start(ownerTarget);
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(sheet.getByText('Choose days')).toBeTruthy();
  expect(sheet.getByText('All rides')).toBeTruthy();
  expect(sheet.getByText('Sun 22 Nov')).toBeTruthy();
  await fireEvent.press(sheet.getByRole('button', { name: 'This day' }));
  expect(sheet.getByRole('button', { name: 'This day', selected: true })).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Cancel ride' })).toBeDisabled();
  expect(sheet.getByRole('header', { name: 'Cancel this ride?' })).toBeTruthy();
  expect(sheet.getByText('Riders on this day, and anyone with a pending request, are told right away.')).toBeTruthy();
  expect(sheet.getByText('Cancels Sun 22 Nov only', { exact: false })).toBeTruthy();
  expect(sheet.getByText('your other weekday rides continue.', { exact: false })).toBeTruthy();
  expect(sheet.getByText(auditNote, { exact: false })).toBeTruthy();
  expectOnlyOwnerReasons(sheet);
  await fireEvent.press(sheet.getByText(label));
  expect(f.cancelMyRide).not.toHaveBeenCalled();

  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'one_day', rideIds: ['ride-1'], reason },
  ]]);
  expect(f.cancelMySeat).not.toHaveBeenCalled();
  await waitFor(() => expect(f.onCancelled).toHaveBeenCalledTimes(1));
});

test('5.6 step 5 / 5.7 / 11.1 R9e lets the owner choose only reader days and submits only the selected ids', async () => {
  const f = fixture();
  f.cancelMyRide.mockResolvedValue({
    seriesId: 'series-1', seriesStatus: 'active', cancelledRideIds: ['ride-2', 'ride-3'],
  });
  await f.start({ ...ownerTarget, rideId: null, cancellableDays: [second, third, fourth] });
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(sheet.queryByRole('button', { name: 'This day' })).toBeNull();
  await fireEvent.press(sheet.getByText('Choose days'));

  expect(sheet.queryByText('Sun 22 Nov')).toBeNull();
  expect(sheet.getByRole('header', { name: 'Cancel these days?' })).toBeTruthy();
  expect(sheet.getByText('Riders on each day are told right away.')).toBeTruthy();
  expect(sheet.getByRole('header', { name: 'TICK THE DAYS TO CANCEL' })).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Choose days', selected: true })).toBeTruthy();
  expect(sheet.getByRole('checkbox', { name: 'Wed 25 Nov', checked: false })).toBeTruthy();
  expect(sheet.queryByRole('radio')).toBeNull();
  expect(sheet.getByRole('button', { name: 'Cancel 0 days' })).toBeDisabled();
  expect(sheet.getByText('The ride stays on the days you don’t tick. We’ll ask for a reason next. No penalty.')).toBeTruthy();
  await fireEvent.press(sheet.getByText('Mon 23 Nov'));
  await fireEvent.press(sheet.getByText('Tue 24 Nov'));
  await fireEvent.press(sheet.getByText('Cancel 2 days'));
  expect(f.cancelMyRide).not.toHaveBeenCalled();
  expect(sheet.getByRole('button', { name: 'Cancel 2 days' })).toBeDisabled();
  await fireEvent.press(sheet.getByRole('button', { name: 'Choose days', selected: true }));
  expect(sheet.getByRole('checkbox', { name: 'Mon 23 Nov', checked: true })).toBeTruthy();
  expect(sheet.getByRole('checkbox', { name: 'Tue 24 Nov', checked: true })).toBeTruthy();
  expect(sheet.getByRole('checkbox', { name: 'Wed 25 Nov', checked: false })).toBeTruthy();
  expect(sheet.queryByRole('radio')).toBeNull();
  await fireEvent.press(sheet.getByRole('button', { name: 'Cancel 2 days' }));
  expect(sheet.queryByRole('button', { name: 'Go back' })).toBeNull();
  await fireEvent.press(await sheet.findByText('Not enough riders'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'chosen_days', rideIds: ['ride-2', 'ride-3'], reason: 'not_enough_riders' },
  ]]);
});

test('5.6 step 5 / 11.1 R9f uses all with null day ids even when the weekday series has cancellable days', async () => {
  const f = fixture();
  f.cancelMyRide.mockResolvedValue({
    seriesId: 'series-1', seriesStatus: 'cancelled', cancelledRideIds: ['ride-1', 'ride-2', 'ride-3'],
  });
  await f.start(ownerTarget);
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  await fireEvent.press(sheet.getByText('All rides'));
  expect(sheet.getByRole('button', { name: 'All rides', selected: true })).toBeTruthy();
  expect(sheet.getByRole('header', { name: 'Cancel all rides?' })).toBeTruthy();
  expect(sheet.getByText('Every upcoming weekday ride in this series will be cancelled.')).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Cancel all rides' })).toBeDisabled();
  expect(sheet.getByText('No more days of this ride will run.', { exact: false })).toBeTruthy();
  expect(sheet.getByText(auditNote, { exact: false })).toBeTruthy();
  await fireEvent.press(sheet.getByText('Something else'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'all', rideIds: null, reason: 'something_else' },
  ]]);
});

test('5.6 step 5 F28 / 11.2 deviation 13 submits the once ride as all without a scope segment', async () => {
  const f = fixture();
  f.cancelMyRide.mockResolvedValue({ seriesId: 'series-1', seriesStatus: 'cancelled', cancelledRideIds: ['ride-1'] });
  await f.start({ ...ownerTarget, repeat: 'once', cancellableDays: [first] });
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  expect(sheet.queryByText(/^which rides\?$/i)).toBeNull();
  expect(sheet.queryByRole('button', { name: 'This day' })).toBeNull();
  expect(sheet.queryByText('Choose days')).toBeNull();
  expect(sheet.queryByText('All rides')).toBeNull();
  await fireEvent.press(sheet.getByText('Car not available'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'all', rideIds: null, reason: 'car_not_available' },
  ]]);
});

test.each([
  { source: 'R3', rideId: null },
  { source: 'R4', rideId: 'ride-1' },
])('5.6 step 5 / 11.1 R9f F62 stops a zero-day weekday series from $source with All rides only', async ({ rideId }) => {
  const f = fixture();
  f.cancelMyRide.mockResolvedValue({ seriesId: 'series-1', seriesStatus: 'cancelled', cancelledRideIds: [] });
  await f.start({ ...ownerTarget, rideId, cancellableDays: [] });
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  expect(sheet.queryByRole('button', { name: 'This day' })).toBeNull();
  expect(sheet.queryByText('Choose days')).toBeNull();
  await fireEvent.press(sheet.getByText('All rides'));
  await fireEvent.press(sheet.getByText('Change of plans'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'all', rideIds: null, reason: 'change_of_plans' },
  ]]);
});

test.each([
  { source: 'R4', rideId: 'ride-1' },
  { source: 'R3', rideId: null },
])('5.6 step 5 / 7 lines 427–428 / 11.1 R9e and 11.4 recover invalid_days using the $source reader', async ({ rideId }) => {
  const f = fixture();
  f.listRideRequests.mockResolvedValue(ridePage([fourth]));
  f.listMySeries.mockResolvedValue(seriesPage([fourth]));
  f.cancelMyRide
    .mockRejectedValueOnce(new RequestsError('invalid_days', 'rejected', 'requests.errors.invalid_days'))
    .mockResolvedValueOnce({ seriesId: 'series-1', seriesStatus: 'active', cancelledRideIds: ['ride-4'] });
  await f.start({ ...ownerTarget, rideId, cancellableDays: [second, third] });
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  await fireEvent.press(sheet.getByText('Choose days'));
  await fireEvent.press(sheet.getByText('Mon 23 Nov'));
  await fireEvent.press(sheet.getByText('Cancel 1 day'));
  await fireEvent.press(await sheet.findByText('Change of plans'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'chosen_days', rideIds: ['ride-2'], reason: 'change_of_plans' },
  ]]);
  expect(await sheet.findByText('Some days changed. Check and try again.')).toBeTruthy();
  expect(f.listRideRequests.mock.calls).toEqual(rideId ? [['ride-1']] : []);
  expect(f.listMySeries.mock.calls).toEqual(rideId ? [] : [[]]);
  expect(f.onCancelled).not.toHaveBeenCalled();

  await fireEvent.press(sheet.getByText('Choose days'));
  expect(await sheet.findByText('Wed 25 Nov')).toBeTruthy();
  expect(sheet.queryByText('Mon 23 Nov')).toBeNull();
  expect(sheet.queryByText('Tue 24 Nov')).toBeNull();
  expect(f.cancelMyRide).toHaveBeenCalledTimes(1);

  await fireEvent.press(sheet.getByText('Wed 25 Nov'));
  await fireEvent.press(sheet.getByText('Cancel 1 day'));
  await fireEvent.press(await sheet.findByText('Change of plans'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide).toHaveBeenNthCalledWith(2, {
    seriesId: 'series-1', scope: 'chosen_days', rideIds: ['ride-4'], reason: 'change_of_plans',
  });
  await waitFor(() => expect(f.onCancelled).toHaveBeenCalledTimes(1));
});

test('5.6 step 4 F65 / 5.7 / 7 lines 427–428 / 11.4 refetches a stopped series and prevents another submit', async () => {
  const f = fixture();
  f.listMySeries.mockResolvedValue({ series: [{ ...seriesPage([fourth]).series[0], series_id: 'another-series' }] });
  f.cancelMyRide.mockRejectedValueOnce(new RequestsError('series_not_active', 'rejected', 'requests.errors.series_not_active'));
  await f.start({ ...ownerTarget, rideId: null, cancellableDays: [first] });
  const sheet = within(await screen.findByTestId('cancel-sheet'));
  await fireEvent.press(sheet.getByText('All rides'));
  await fireEvent.press(sheet.getByText('Change of plans'));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.cancelMyRide.mock.calls).toEqual([[
    { seriesId: 'series-1', scope: 'all', rideIds: null, reason: 'change_of_plans' },
  ]]);
  expect(await screen.findByText('This weekday ride was already stopped.')).toBeTruthy();
  await waitFor(() => {
    expect(f.listMySeries.mock.calls).toEqual([[]]);
    expect(f.listRideRequests).not.toHaveBeenCalled();
    const submit = screen.queryByTestId('cancel-sheet-submit');
    if (submit) expect(submit).toBeDisabled();
  });
  expect(f.onCancelled).not.toHaveBeenCalled();
  expect(f.cancelMyRide).toHaveBeenCalledTimes(1);
});

test('R9a shows the grab handle, header, unselected reasons and pinned actions without scope or Close', async () => {
  jest.useFakeTimers();
  const f = fixture();
  await f.start(riderTarget);
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  expect(sheet.getByTestId('cancel-sheet-handle')).toBeTruthy();
  expect(sheet.getByRole('header', { name: 'Cancel your seat?' })).toBeTruthy();
  expect(sheet.getByText('Sherif E. is told right away and your seat goes back to the ride.')).toBeTruthy();
  expect(sheet.getByRole('header', { name: 'WHY?' })).toBeTruthy();
  expect(sheet.getAllByRole('radio', { checked: false })).toHaveLength(4);
  expect(sheet.getByText('Cancels Sun 22 Nov only. No penalty; the reason and time are recorded.')).toBeTruthy();
  expect(sheet.queryByTestId('cancel-sheet-scope')).toBeNull();
  expect(sheet.queryByText('Close')).toBeNull();
  expect(sheet.getByRole('button', { name: 'Cancel my seat' })).toBeDisabled();

  await fireEvent.press(sheet.getByRole('radio', { name: 'Change of plans' }));
  expect(sheet.getByRole('radio', { name: 'Change of plans', checked: true, selected: true })).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Cancel my seat' })).toBeEnabled();
  await fireEvent.press(sheet.getByRole('button', { name: 'Keep my seat' }));
  expect(f.onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(f.onClose).toHaveBeenCalledTimes(1));
  expect(f.onCancelled).not.toHaveBeenCalled();
  expect(f.cancelMySeat).not.toHaveBeenCalled();
});

test.each(['scrim', 'Android back'] as const)('%s closes without confirming even with a reason selected', async (source) => {
  jest.useFakeTimers();
  const f = fixture();
  await f.start(ownerTarget);
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  await fireEvent.press(sheet.getByRole('button', { name: 'All rides' }));
  await fireEvent.press(sheet.getByRole('radio', { name: 'Change of plans' }));
  expect(sheet.getByRole('button', { name: 'Keep the ride' })).toBeEnabled();
  expect(sheet.queryByText('Close')).toBeNull();
  if (source === 'scrim') {
    await fireEvent.press(screen.getByTestId('cancel-sheet-scrim', { includeHiddenElements: true }));
  } else {
    await fireEvent(screen.root!, 'requestClose');
  }

  expect(f.onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(f.onClose).toHaveBeenCalledTimes(1));
  expect(f.onCancelled).not.toHaveBeenCalled();
  expect(f.cancelMyRide).not.toHaveBeenCalled();
});

test('Keep, scrim, Android back, swipe and another confirmation are ignored during an in-flight cancel', async () => {
  const responder = jest.spyOn(PanResponder, 'create');
  const f = fixture();
  let finishCancel!: (request: RequestView) => void;
  f.cancelMySeat.mockReturnValue(new Promise(resolve => { finishCancel = resolve; }));
  await f.start(riderTarget);
  const sheet = within(await screen.findByTestId('cancel-sheet'));

  await fireEvent.press(sheet.getByRole('radio', { name: 'Change of plans' }));
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));
  expect(sheet.getByRole('button', { name: 'Cancel my seat', busy: true })).toBeDisabled();
  expect(sheet.getByRole('button', { name: 'Keep my seat' })).toBeDisabled();
  await fireEvent.press(sheet.getByRole('button', { name: 'Keep my seat' }));
  await fireEvent.press(screen.getByTestId('cancel-sheet-scrim', { includeHiddenElements: true }));
  await fireEvent(screen.root!, 'requestClose');
  const [pan] = responder.mock.lastCall!;
  expect(pan.onStartShouldSetPanResponder?.(gestureEvent, downwardSwipe)).toBe(false);
  expect(pan.onMoveShouldSetPanResponder?.(gestureEvent, downwardSwipe)).toBe(false);
  pan.onPanResponderRelease?.(gestureEvent, downwardSwipe);
  await fireEvent.press(sheet.getByTestId('cancel-sheet-submit'));

  expect(f.onClose).not.toHaveBeenCalled();
  expect(f.onCancelled).not.toHaveBeenCalled();
  expect(f.cancelMySeat.mock.calls).toEqual([['req-1', 'change_of_plans']]);
  await act(async () => { finishCancel(cancelledSeat); });
  expect(f.onCancelled).toHaveBeenCalledTimes(1);
  expect(f.onClose).not.toHaveBeenCalled();
});

const gestureEvent = {} as GestureResponderEvent;
const downwardSwipe = { dx: 2, dy: 60, numberActiveTouches: 1 } as PanResponderGestureState;

function headerTouch(x: number, y: number, timeStamp: number) {
  return {
    nativeEvent: { touches: [{}] },
    touchHistory: {
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: timeStamp,
      touchBank: [{
        touchActive: true,
        currentPageX: x,
        currentPageY: y,
        currentTimeStamp: timeStamp,
        previousPageX: 0,
        previousPageY: 0,
      }],
    },
  };
}

test('only a qualifying swipe on the handle or header closes without confirming', async () => {
  jest.useFakeTimers();
  const springAnimation = Animated.spring;
  // The native Jest driver reports completion without rendering animation frames.
  const spring = jest.spyOn(Animated, 'spring').mockImplementation((value, config) =>
    springAnimation(value, { ...config, useNativeDriver: false }));
  const f = fixture();
  await f.start(riderTarget);
  const sheet = screen.getByTestId('cancel-sheet');
  const header = within(sheet).getByTestId('cancel-sheet-gesture');
  expect(within(header).getByTestId('cancel-sheet-handle')).toBeTruthy();
  expect(within(header).getByRole('header', { name: 'Cancel your seat?' })).toBeTruthy();
  expect(within(header).queryByRole('radio')).toBeNull();
  expect(sheet.props.onResponderRelease).toBeUndefined();

  async function swipe(dx: number, dy: number) {
    const start = headerTouch(0, 0, 1);
    const move = headerTouch(dx, dy, 2);
    header.props.onStartShouldSetResponderCapture(start);
    expect(header.props.onStartShouldSetResponder(start)).toBe(true);
    await fireEvent(header, 'responderGrant', start);
    await fireEvent(header, 'responderMove', move);
    expect(sheet).toHaveStyle({ transform: [{ translateY: Math.max(0, dy) }] });
    await fireEvent(header, 'responderRelease', move);
  }

  await swipe(2, 39);
  expect(spring).toHaveBeenCalledWith(expect.any(Animated.Value), expect.objectContaining({ toValue: 0 }));
  await waitFor(() => expect(sheet).toHaveStyle({ transform: [{ translateY: 0 }] }));
  expect(f.onClose).not.toHaveBeenCalled();
  await swipe(2, -60);
  await swipe(65, 60);
  expect(f.onClose).not.toHaveBeenCalled();
  await swipe(2, 40);
  expect(f.onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(f.onClose).toHaveBeenCalledTimes(1));
  expect(f.onCancelled).not.toHaveBeenCalled();
  expect(f.cancelMySeat).not.toHaveBeenCalled();
});

test.each([
  ['light', theme.light, 'bg/base', 'bg/elevated'],
  ['dark', theme.dark, 'bg/elevated', 'bg/elevated-2'],
] as const)('the %s sheet and footer share a surface and the choice card has its own surface',
  async (_scheme, tokens, surface, cardSurface) => {
    jest.spyOn(theme, 'useTheme').mockReturnValue(tokens);
    const f = fixture();
    await f.start(riderTarget);
    const sheet = await screen.findByTestId('cancel-sheet');
    const content = within(sheet);
    const keep = content.getByRole('button', { name: 'Keep my seat' });
    const confirm = content.getByRole('button', { name: 'Cancel my seat' });
    expect(sheet).toHaveStyle({ backgroundColor: tokens[surface] });
    expect(keep.parent).toHaveStyle({ backgroundColor: tokens[surface] });
    expect(keep).toHaveStyle({ borderWidth: 1, borderColor: tokens['brand/primary'], borderRadius: 999, minHeight: 52 });
    expect(confirm).toHaveStyle({ minHeight: 52 });
    expect(content.getByRole('radio', { name: 'Change of plans' }).parent)
      .toHaveStyle({ backgroundColor: tokens[cardSurface] });
  });

test.each([
  ['dark', theme.dark, 'bg/elevated-2'],
  ['light', theme.light, 'fill/tertiary'],
] as const)('PinBox uses the %s fill', async (_scheme, tokens, fill) => {
  jest.spyOn(theme, 'useTheme').mockReturnValue(tokens);
  await render(<PinBox title="Gate 2" />);
  expect(screen.getByText('Gate 2').parent?.parent).toHaveStyle({ backgroundColor: tokens[fill] });
});
