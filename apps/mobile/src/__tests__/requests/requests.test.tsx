/**
 * TAW-30 T5 red-phase contract for R4 and its R6 and R9 entry points.
 *
 * Modules and exports expected:
 * - features/requests/RideRequestsScreen.tsx (T7): RideRequestsScreen({ rideId: string }),
 *   rendered by the thin app/ride/[id]/requests.tsx route. The refresh surface exposes
 *   testID "ride-requests-scroll". R6 is an alert, as on R5 in requestDetail.test.tsx.
 * - features/requests/api.ts (T6): types DecideResult, OwnerRequestView, RequestsApi and
 *   RideRequestsPage (slice 1). The screen calls listRideRequests(rideId) and
 *   decideRequest(requestId, decision), with the slice-1 reader and decision shapes.
 * - features/requests/RequestsApiProvider.tsx (T6): RequestsApiProvider({ api, children }),
 *   useRequestsApi(). features/rides/api.ts: RideProjection (existing).
 * - features/requests/CancelSheet.tsx (T7): CancelSheet, with testID "cancel-sheet"
 *   as in trips.test.tsx and requestDetail.test.tsx. See cancelSheet.test.tsx for its props.
 * - expo-router: useFocusEffect, useLocalSearchParams and router.push/replace/back/canGoBack
 *   (mocked as in requestDetail.test.tsx). R4 needs no pending-attempt store or session mock.
 *
 * Strings asserted (line numbers refer to spec-wrapped.md):
 * - "Requests · 2", "Requests · 1", "Requests · 0", "Riders · 2" and "Riders · 1"
 *   are fixture counts in the templates at 11.1 line 658 (F91, 13 lines 806–807).
 * - "Omar H.", "Sara N.", "Hana M.", "Karim A." and "Nour S." are reader fixture names
 *   (5.7 lines 300, 329–331). "Accept" and "Decline" are pending-only (lines 330, 658).
 * - "Couldn't accept Omar's request. They asked for 3 seats and only 1 is left on
 *   Sun 22 Nov. Nothing was confirmed; you can decline it."
 *   (R-14 (owner ruling, 2026-11-27) over spec 11.1 R6 template).
 * - "Cancel this ride", "this day" (case-insensitive), "Choose days", "All rides",
 *   and absence of "Which rides?" on once rides (F77, 11.1 lines 659–660, 11.2 line 691).
 */
import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, userEvent, waitFor, within } from '@testing-library/react-native';
import type { RideProjection } from '../../features/rides/api';
import { RideRequestsScreen } from '../../features/requests/RideRequestsScreen';
import { type DecideResult, type OwnerRequestView, type RequestsApi, type RideRequestsPage } from '../../features/requests/api';
import { RequestsApiProvider } from '../../features/requests/RequestsApiProvider';
import * as theme from '../../theme';
import { WithSafeArea } from './withSafeArea';

const mockPush = jest.fn<(href: unknown) => void>();

jest.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ id: 'ride-1' }),
  router: { push: (href: unknown) => mockPush(href), replace: () => {}, back: () => {}, canGoBack: () => false },
}));

const ride: RideProjection = {
  ride_id: 'ride-1', share_code: 'ABCD2345', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', from_area: null, to_name: 'New Cairo', to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 5, seats_left: 3, repeat: 'weekdays', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: true,
  owner_display: 'Sherif E.', owner_initials: 'SE', owner_member_since: 'Oct 2026',
  owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const omar = { display: 'Omar H.', initials: 'OH', member_since: 'Nov 2026', phone_verified: true };
const sara = { ...omar, display: 'Sara N.', initials: 'SN' };
const hana = { ...omar, display: 'Hana M.', initials: 'HM' };
const karim = { ...omar, display: 'Karim A.', initials: 'KA' };
const nour = { ...omar, display: 'Nour S.', initials: 'NS' };
const currentDay = { ride_id: 'ride-1', ride_date: '2026-11-22', departure_time: '07:30', seats_taken: 2 };
const nextDay = { ...currentDay, ride_id: 'ride-2', ride_date: '2026-11-23', seats_taken: 0 };
const closedAt = '2026-11-21T20:00:00Z';

const pending: OwnerRequestView = {
  request_id: 'req-1', role: 'owner', rider: omar, seats: 2, state: 'pending',
  expired_cause: null, closed_by_side: null, created_at: '2026-11-21T18:00:00Z',
  decided_at: null, closed_at: null, ride_id: ride.ride_id, ride_date: ride.ride_date,
  pickup_text: 'Corner of 9th', message: null, ride, day_state: 'available',
  series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active',
  hold: null, last_cancel_reason: null,
};
const recent = {
  request_id: 'req-3', rider: hana, seats: 1, state: 'withdrawn',
  closed_by_side: 'rider', closed_at: closedAt,
} as const;
const held = {
  request_id: 'req-4', rider: karim, seats: 2, hold_state: 'confirmed', by: null, cancelled_at: null,
} as const;
const heldSecond = { ...held, request_id: 'req-5', rider: nour, seats: 1 };
const cancelledSecond = { ...heldSecond, hold_state: 'cancelled', by: 'rider', cancelled_at: closedAt } as const;

function page(overrides: Partial<RideRequestsPage> = {}): RideRequestsPage {
  return {
    ride, day_state: 'available', series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
    pending: [], recent: [], riders: [], cancellable_days: [currentDay, nextDay], ...overrides,
  };
}

function fixture(initial: RideRequestsPage) {
  const listRideRequests = jest.fn<(rideId: string) => Promise<RideRequestsPage>>().mockResolvedValue(initial);
  const decideRequest = jest.fn<(id: string, decision: 'accept' | 'decline') => Promise<DecideResult>>();
  const api = { listRideRequests, decideRequest } as unknown as RequestsApi;
  return {
    listRideRequests, decideRequest,
    start: () => render(
      <RequestsApiProvider api={api}><RideRequestsScreen rideId="ride-1" /></RequestsApiProvider>,
      { wrapper: WithSafeArea },
    ),
  };
}

test.each(['light', 'dark'] as const)('S3 R4 renders the summary and opens the request from its person row in %s mode', async scheme => {
  const colors = scheme === 'light' ? theme.light : theme.dark;
  const useTheme = jest.spyOn(theme, 'useTheme').mockReturnValue(colors);
  try {
    const second = { ...pending, request_id: 'req-2', seats: 1, rider: { ...sara, phone_verified: false }, message: 'At the gate' };
    await fixture(page({ pending: [pending, second], riders: [held] })).start();
    expect(await screen.findByRole('header', { name: 'Sun 22 Nov · New Cairo' })).toBeTruthy();
    expect(screen.getByText('Maadi → New Cairo')).toBeTruthy();
    expect(screen.getByText('Open')).toBeTruthy();
    expect(screen.getByText('Leaves 7:30 AM · weekdays')).toBeTruthy();
    expect(screen.getByText('Seats')).toBeTruthy();
    expect(screen.getByText('2 of 5 filled')).toBeTruthy();
    expect(screen.getByText('2 requests waiting')).toHaveStyle({ color: colors['brand/primary'] });
    expect(screen.getByRole('button', { name: 'Requests · 2' })).toBeSelected();
    expect(screen.getByText('2 seats · no message')).toBeTruthy();
    expect(screen.getByText('1 seat · “At the gate”')).toBeTruthy();
    const row = screen.getByRole('button', { name: /Omar H\./ });
    expect(within(row).getByText('Phone verified')).toBeTruthy();
    expect(within(row).getByText('No ratings yet · phone verified')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Sara N\./ })).getByText('No ratings yet')).toBeTruthy();
    const decisions = screen.getAllByRole('button', { name: /^(Accept|Decline)$/ });
    expect(decisions.map(button => button.props.accessibilityLabel)).toEqual(['Accept', 'Decline', 'Accept', 'Decline']);
    await fireEvent.press(row);
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/request/[id]', params: { id: 'req-1' } });
    await fireEvent.press(screen.getByRole('button', { name: 'Riders · 1' }));
    expect(screen.getByText('2 seats')).toBeTruthy();
    expect(screen.getByText('Phone verified')).toBeTruthy();
  } finally {
    useTheme.mockRestore();
  }
});

test.each([
  { day_state: 'available', left: 2, pill: 'Open', availability: '2 seats left' },
  { day_state: 'available', left: 1, pill: 'Open', availability: '1 seat left' },
  { day_state: 'full', left: 0 },
  { day_state: 'departed', left: 0, pill: 'Ride left' },
  { day_state: 'cancelled', left: 0, pill: 'Ride cancelled' },
  { day_state: 'withdrawn', left: 0, pill: 'Ride not available' },
] as const)('S3 R4 summary for $day_state with $left seats left', async scenario => {
  const { day_state, left } = scenario;
  await fixture(page({ day_state, ride: { ...ride, seats_left: left, repeat: 'once' } })).start();
  expect(await screen.findByText('Leaves 7:30 AM · one ride')).toBeTruthy();
  expect(screen.getByText(`${ride.seats_offered - left} of 5 filled`)).toBeTruthy();
  const pills = screen.queryAllByText(/^(Open|Ride left|Ride cancelled|Ride not available)$/);
  expect(pills.map(pill => pill.props.children)).toEqual('pill' in scenario ? [scenario.pill] : []);
  const availability = screen.queryAllByText(/^\d+ seats? left$/);
  expect(availability.map(line => line.props.children)).toEqual('availability' in scenario ? [scenario.availability] : []);
});

test('5.7 / 11.1 R4 renders pending oldest first, recent without decisions, and held riders before cancelled history', async () => {
  const second = { ...pending, request_id: 'req-2', rider: sara, created_at: '2026-11-21T19:00:00Z' };
  const f = fixture(page({ pending: [pending, second], recent: [recent], riders: [held, cancelledSecond] }));
  await f.start();
  await screen.findByText('Requests · 2');

  expect(f.listRideRequests).toHaveBeenCalledWith('ride-1');
  const requestNames = screen.getAllByText(/^(Omar H\.|Sara N\.|Hana M\.)$/);
  expect(requestNames).toHaveLength(3);
  expect(requestNames[0]).toHaveTextContent('Omar H.');
  expect(requestNames[1]).toHaveTextContent('Sara N.');
  expect(requestNames[2]).toHaveTextContent('Hana M.');
  expect(screen.getAllByRole('button', { name: 'Accept' })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Decline' })).toHaveLength(2);

  await fireEvent.press(screen.getByText('Riders · 1'));
  const riderNames = screen.getAllByText(/^(Karim A\.|Nour S\.)$/);
  expect(riderNames).toHaveLength(2);
  expect(riderNames[0]).toHaveTextContent('Karim A.');
  expect(riderNames[1]).toHaveTextContent('Nour S.');
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
});

test('5.4 step 6 / 7 line 418 / 11.1 R4 Accept decides the pending request and reloads the riders list', async () => {
  const f = fixture(page({ pending: [pending] }));
  f.listRideRequests.mockResolvedValueOnce(page({ pending: [pending] })).mockResolvedValue(
    page({ riders: [{ ...held, request_id: 'req-1', rider: omar }] }),
  );
  f.decideRequest.mockResolvedValue({
    result: 'accepted',
    request: { ...pending, state: 'accepted', decided_at: closedAt, hold: { state: 'confirmed', by: null, cancelled_at: null } },
  });
  await f.start();
  await fireEvent.press(await screen.findByRole('button', { name: 'Accept' }));

  expect(f.decideRequest.mock.calls).toEqual([['req-1', 'accept']]);
  await screen.findByText('Requests · 0');
  expect(f.listRideRequests.mock.calls).toEqual([['ride-1'], ['ride-1']]);
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  await fireEvent.press(screen.getByText('Riders · 1'));
  expect(screen.getByText('Omar H.')).toBeTruthy();
});

test('5.4 step 5 / 7 line 418 / 11.1 R4 Decline decides the pending request and reloads it as recent', async () => {
  const f = fixture(page({ pending: [pending] }));
  f.listRideRequests.mockResolvedValueOnce(page({ pending: [pending] })).mockResolvedValue(page({
    recent: [{ ...recent, request_id: 'req-1', rider: omar, seats: 2, state: 'declined', closed_by_side: 'owner' }],
  }));
  f.decideRequest.mockResolvedValue({
    result: 'declined',
    request: { ...pending, state: 'declined', decided_at: closedAt, closed_at: closedAt, closed_by_side: 'owner' },
  });
  await f.start();
  await fireEvent.press(await screen.findByRole('button', { name: 'Decline' }));

  expect(f.decideRequest.mock.calls).toEqual([['req-1', 'decline']]);
  await screen.findByText('Requests · 0');
  expect(f.listRideRequests.mock.calls).toEqual([['ride-1'], ['ride-1']]);
  expect(screen.getByText('Omar H.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
});

test.each([
  {
    requestedSeats: 3, seatsLeft: 1,
    banner: "Couldn't accept Omar's request. They asked for 3 seats and only 1 is left on Sun 22 Nov. Nothing was confirmed; you can decline it.",
  },
  {
    requestedSeats: 1, seatsLeft: 0,
    banner: "Couldn't accept Omar's request. They asked for 1 seat and no seats are left on Sun 22 Nov. Nothing was confirmed; you can decline it.",
  },
  {
    requestedSeats: 3, seatsLeft: 0,
    banner: "Couldn't accept Omar's request. They asked for 3 seats and no seats are left on Sun 22 Nov. Nothing was confirmed; you can decline it.",
  },
  {
    requestedSeats: 4, seatsLeft: 2,
    banner: "Couldn't accept Omar's request. They asked for 4 seats and only 2 are left on Sun 22 Nov. Nothing was confirmed; you can decline it.",
  },
])('5.4 step 6.3 / 7 line 418 / P-F17 R6 on R4 / R-14 shows $requestedSeats requested and $seatsLeft left, refetching the still-pending request', async ({ requestedSeats, seatsLeft, banner }) => {
  const f = fixture(page({ pending: [pending] }));
  // Distinguish the writer snapshot from both list reads and the embedded projection.
  const decisionSnapshot = { ...pending, seats: requestedSeats };
  f.listRideRequests.mockResolvedValueOnce(page({ pending: [pending] })).mockResolvedValue(
    page({
      ride: { ...ride, seats_left: 2 },
      pending: [pending],
      recent: [recent],
    }),
  );
  f.decideRequest.mockResolvedValue({ result: 'seats_unavailable', request: decisionSnapshot, seatsLeft });
  await f.start();
  await fireEvent.press(await screen.findByRole('button', { name: 'Accept' }));

  expect(f.decideRequest.mock.calls).toEqual([['req-1', 'accept']]);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(banner);
  expect(alert).toHaveProp('accessibilityLiveRegion', 'assertive');
  expect(screen.getAllByText(/^(Couldn't accept|Maadi → New Cairo)/).map(line => line.props.children))
    .toEqual([banner, 'Maadi → New Cairo']);
  await waitFor(() => {
    expect(f.listRideRequests.mock.calls).toEqual([['ride-1'], ['ride-1']]);
    expect(screen.getByText('Requests · 1')).toBeTruthy();
    expect(screen.getByText('1 request waiting')).toBeTruthy();
    expect(screen.getByText('Omar H.')).toBeTruthy();
    expect(screen.getByText('Hana M.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept' })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Decline' })).not.toBeDisabled();
  });
});

test('7 line 403 / 11.1 R4 / 13 F91 refresh counts holds, keeps cancelled history and does not count seats as riders', async () => {
  const f = fixture(page({ riders: [held, heldSecond] }));
  f.listRideRequests.mockResolvedValueOnce(page({ riders: [held, heldSecond] })).mockResolvedValue(
    page({ riders: [held, cancelledSecond] }),
  );
  await f.start();
  await fireEvent.press(await screen.findByText('Riders · 2'));
  expect(screen.getByText('Nour S.')).toBeTruthy();

  await userEvent.setup().pullToRefresh(screen.getByTestId('ride-requests-scroll'));

  await screen.findByText('Riders · 1');
  expect(f.listRideRequests.mock.calls).toEqual([['ride-1'], ['ride-1']]);
  expect(screen.getByText('Karim A.')).toBeTruthy();
  expect(screen.getByText('Nour S.')).toBeTruthy();
});

test.each([
  { scenario: 'stopped weekdays series', response: page({
    series: { series_id: 'series-1', repeat: 'weekdays', status: 'cancelled' },
    day_state: 'cancelled', cancellable_days: [],
  }) },
  { scenario: 'departed once day', response: page({
    series: { series_id: 'series-1', repeat: 'once', status: 'active' },
    day_state: 'departed', cancellable_days: [],
  }) },
])('11.1 R4 / 13 F77 hides the cancel action for a $scenario', async ({ response }) => {
  // Both projections still advertise an available weekday ride.
  await fixture(response).start();
  await screen.findByText('Requests · 0');
  expect(screen.queryByRole('button', { name: 'Cancel this ride' })).toBeNull();
  expect(screen.queryByTestId('cancel-sheet')).toBeNull();
});

test.each([
  {
    scenario: 'active once ride', repeat: 'once', days: [currentDay],
    thisDay: false, chooseDays: false, allRides: false,
  },
  {
    scenario: 'active weekday ride in cancellable_days', repeat: 'weekdays', days: [currentDay, nextDay],
    thisDay: true, chooseDays: true, allRides: true,
  },
  {
    scenario: 'departed weekday ride with another cancellable day', repeat: 'weekdays', days: [nextDay],
    thisDay: false, chooseDays: true, allRides: true,
  },
  {
    scenario: 'departed weekday ride with zero cancellable days', repeat: 'weekdays', days: [],
    thisDay: false, chooseDays: false, allRides: true,
  },
] as const)('11.1 R4 / 13 F77 opens the permitted scopes for an $scenario', async ({ repeat, days, thisDay, chooseDays, allRides }) => {
  await fixture(page({
    series: { series_id: 'series-1', repeat, status: 'active' },
    day_state: days.some(day => day.ride_id === 'ride-1') ? 'available' : 'departed',
    cancellable_days: [...days],
  })).start();
  const cancel = await screen.findByRole('button', { name: 'Cancel this ride' });
  expect(within(screen.getByTestId('ride-requests-scroll')).queryByRole('button', { name: 'Cancel this ride' })).toBeNull();
  expect(cancel).toHaveStyle({ borderWidth: 1.5, borderColor: theme.light['brand/primary'] });
  await fireEvent.press(cancel);

  const sheet = within(await screen.findByTestId('cancel-sheet'));
  expect(Boolean(sheet.queryByRole('button', { name: 'This day' }))).toBe(thisDay);
  expect(Boolean(sheet.queryByText('Sun 22 Nov'))).toBe(thisDay);
  expect(Boolean(sheet.queryByTestId('cancel-sheet-scope'))).toBe(repeat === 'weekdays');
  expect(Boolean(sheet.queryByText('Choose days'))).toBe(chooseDays);
  expect(Boolean(sheet.queryByText('All rides'))).toBe(allRides);
  if (repeat === 'once') expect(sheet.queryByText(/^which rides\?$/i)).toBeNull();
});
