/**
 * TAW-30 T5, P-F16/P-F36 (plan-wrapped.md 304–307), spec 11.3 and 13.
 * renderRouter loads the real app directory. Expected default exports (spec-wrapped.md
 * 654–661, 703–705, 810; plan 314–318): app/_layout.tsx, ride/_layout.tsx,
 * ride/[id]/index.tsx, ride/[id]/request.tsx, ride/[id]/requests.tsx, request/_layout.tsx
 * and request/[id].tsx, plus the existing onboarding, tabs and shared-link routes.
 * Thin routes use RequestSeatScreen({ rideId }), RideRequestsScreen({ rideId }),
 * RequestDetailScreen({ requestId }) and the moved ListRideRoute. The T6 requests API
 * exposes createRequestsApi and the types below. RequestsApiProvider({ api, children })
 * and useRequestsApi() are mocked. Existing boundaries: AuthProvider/useAuth,
 * createOnboardingApi and lib/supabase.getSupabase/getHost.
 * Test-only testID "request-route-pathname" exposes the real usePathname. Both auth
 * screens live at "/" (the group is omitted from usePathname).
 * Asserted copy: "Continue with Google", "Tell us about you" and absent
 * "Authentication configuration required" and its alert (existing strings.ts 5, 12–17;
 * guard spec 704, plan 305–307); "Send request" (spec 655), "Requests · 0" (658),
 * "View my trips" (656) and "1 seat left" (404–408, existing strings.ts 114).
 */

import { type MyRideStatus, type RequestView, type RequestsApi, type RideRequestsPage } from '../../features/requests/api';
import { afterEach, expect, jest, test } from '@jest/globals';
import { createContext, useEffect, useState, type PropsWithChildren } from 'react';
import { Text } from 'react-native';
import { router, usePathname } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import type { AuthState } from '../../features/auth/AuthProvider';
import type { OnboardingApi } from '../../features/onboarding/api';
import type { RideProjection } from '../../features/rides/api';
import { clearPendingSharedRide, takePendingSharedRide } from '../../features/rides/pendingSharedRide';
import * as pendingRide from '../../features/rides/pendingSharedRide';
import { clearPendingAttempts, sendPendingAttempt } from '../../features/requests/pendingAttempt';
import { strings } from '../../strings';
import { installIOSLinkEvents } from '../auth/signOutHarness';

jest.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000002' }));
jest.mock('../../features/requests/pendingAttempt', () => ({
  ...jest.requireActual<typeof import('../../features/requests/pendingAttempt')>('../../features/requests/pendingAttempt'),
  sendPendingAttempt: jest.fn<typeof sendPendingAttempt>(),
}));

jest.mock('../../features/requests/RequestsApiProvider', () => ({
  RequestsApiProvider: ({ children }: PropsWithChildren) => children,
  useRequestsApi: () => mockRequestsApi,
}));

const mockAuthState = createContext<AuthState>('signed_out');
const mockAuthActions = {
  notice: null, canRetry: false, signIn: async () => {}, retry: async () => {}, refresh: async () => {},
};

function PathnameProbe() {
  return <Text testID="request-route-pathname">{usePathname()}</Text>;
}

const mockAuthProvider = ({ children }: PropsWithChildren) => <><PathnameProbe />{children}</>;
jest.mock('../../features/auth/AuthProvider', () => ({
  AuthProvider: mockAuthProvider,
  useAuth: () => {
    const { useContext } = jest.requireActual<typeof import('react')>('react');
    return { ...mockAuthActions, state: useContext(mockAuthState) };
  },
}));

const mockProfileApi = {
  myProfile: async () => ({ role: 'rider' as const }),
  myVerification: async () => ({ car_owner: null, has_car_details: false }),
  currentLegalVersions: async () => ({ terms: 'test-terms', privacy: 'test-privacy' }),
  listCommunities: async () => [],
} satisfies Partial<OnboardingApi>;

jest.mock('../../features/onboarding/api', () => ({
  ...jest.requireActual<typeof import('../../features/onboarding/api')>('../../features/onboarding/api'),
  createOnboardingApi: () => mockProfileApi,
}));

const ride: RideProjection = {
  ride_id: '6f1c2b0e-3d4a-4c8e-9b7a-1e2f3a4b5c6d', share_code: 'E4CJREZW', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', to_name: 'New Cairo', from_area: null, to_area: null, duration_minutes: 45,
  ride_date: '2026-11-22', departure_time: '07:30', departs_at: '2026-11-22T05:30:00Z', flex_minutes: 10,
  seats_offered: 2, seats_left: 1, repeat: 'weekdays', pickup_note: 'Gate 2', notes: null,
  created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false, owner_display: 'Sherif E.',
  owner_initials: 'SE', owner_member_since: 'Oct 2026', owner_phone_verified: true, car_label: 'Catalogue car · Sedan',
};
const status: MyRideStatus = {
  ride, is_owner: false, day_state: 'available', seats_left: 1, can_request: 'ok', requests: [],
};
const requests: RideRequestsPage = {
  ride: { ...ride, is_own: true }, day_state: 'available',
  series: { series_id: 'series-1', repeat: 'weekdays', status: 'active' },
  pending: [], recent: [], riders: [], cancellable_days: [],
};
const request: RequestView = {
  request_id: '0b8e7d6c-5a4f-4e3d-8c2b-1a0f9e8d7c6b', role: 'rider',
  driver: { display: 'Sherif E.', initials: 'SE', member_since: 'Oct 2026', phone_verified: true },
  ride, ride_id: ride.ride_id, ride_date: ride.ride_date, client_request_id: 'key-1', seats: 1,
  state: 'pending', expired_cause: null, closed_by_side: null, created_at: '2026-11-21T18:00:00Z',
  decided_at: null, closed_at: null, pickup_text: null, message: null, day_state: 'available',
  series_id: 'series-1', series_repeat: 'weekdays', series_status: 'active', hold: null,
  cancellable: false, last_cancel_reason: null,
};
const mockRequestsApi = {
  getMyRideStatus: jest.fn(async (_rideId: string) => status),
  listRideRequests: jest.fn(async (_rideId: string) => requests),
  getSeatRequest: jest.fn(async (_requestId: string) => request),
  listMyTrips: jest.fn<RequestsApi['listMyTrips']>().mockResolvedValue({ items: [], next: null, next_cursor: null }),
  listMySeries: jest.fn<RequestsApi['listMySeries']>().mockResolvedValue({ series: [] }),
} satisfies Partial<RequestsApi>;

const mockRootHost = {
  ownerHandle: () => mockRouteOwner,
  isOwner: (handle: object) => handle === mockRouteOwner,
  snapshot: () => ({ state: 'signedIn' }),
  sessionStatus: () => 'ok',
  sessionOf: async () => ({ userId: 'user-1' }),
  dataClient: (owner: object) => {
    if (owner !== mockRouteOwner) throw Error('Unexpected owner');
    return { rpc: async (name: string, args?: { p_ride_id: string }) => {
      switch (name) {
        case 'can_request': return { data: 'ok', error: null };
        case 'get_my_ride_status': return { data: await mockRequestsApi.getMyRideStatus(args!.p_ride_id), error: null };
        case 'get_request_by_client_id': return { data: { request: null }, error: null };
        case 'request_seat': return { data: { request_id: request.request_id, state: 'pending', replayed: false }, error: null };
        default: throw Error(`Unexpected seat RPC: ${name}`);
      }
    } };
  },
  subscribe: () => () => {},
  onOwnershipLost: () => () => {},
  onEvent: () => () => {},
};
const mockRouteOwner = Object.freeze({});
const mockRouteQuery = {
  select: () => mockRouteQuery,
  eq: () => mockRouteQuery,
  order: () => mockRouteQuery,
  returns: async () => ({ data: [], error: null }),
};
const mockSupabase = {
  from: () => mockRouteQuery,
  rpc: async (name: string) => {
    if (name === 'resolve_shared_ride') return { data: { state: 'available', ride }, error: null };
    throw new Error(`Unexpected RPC in request route test: ${name}`);
  },
};
jest.mock('../../lib/supabase', () => ({
  getSupabase: () => mockSupabase,
  getHost: () => mockRootHost,
}));

function openRoute(initialUrl: string, initialState: AuthState) {
  let updateAuth: (state: AuthState) => void = () => { throw new Error('Auth wrapper is not mounted'); };
  function Wrapper({ children }: PropsWithChildren) {
    const [state, setState] = useState(initialState);
    useEffect(() => { updateAuth = setState; }, []);
    return <mockAuthState.Provider value={state}>{children}</mockAuthState.Provider>;
  }

  return renderRouter('./src/app', { initialUrl, wrapper: Wrapper }).then(() => ({
    setAuthState: (state: AuthState) => act(() => updateAuth(state)),
  }));
}

function expectConfigured() {
  expect(screen.queryByText(strings.auth.configuration)).toBeNull();
  expect(screen.queryByText(strings.auth.configurationBody)).toBeNull();
}

function expectPathname(path: string) {
  expect(screen.getByTestId('request-route-pathname')).toHaveTextContent(path, { exact: true });
}

let restoreLinks: (() => void) | undefined;
afterEach(() => {
  restoreLinks?.();
  restoreLinks = undefined;
  jest.restoreAllMocks();
  clearPendingSharedRide();
  clearPendingAttempts();
  jest.clearAllMocks();
  jest.useRealTimers();
});

const entries = [
  { url: '/ride/6f1c2b0e-3d4a-4c8e-9b7a-1e2f3a4b5c6d/request', marker: 'Send request', read: mockRequestsApi.getMyRideStatus, id: '6f1c2b0e-3d4a-4c8e-9b7a-1e2f3a4b5c6d' },
  { url: '/ride/6f1c2b0e-3d4a-4c8e-9b7a-1e2f3a4b5c6d/requests', marker: 'Requests · 0', read: mockRequestsApi.listRideRequests, id: '6f1c2b0e-3d4a-4c8e-9b7a-1e2f3a4b5c6d' },
  { url: '/request/0b8e7d6c-5a4f-4e3d-8c2b-1a0f9e8d7c6b', marker: 'View my trips', read: mockRequestsApi.getSeatRequest, id: '0b8e7d6c-5a4f-4e3d-8c2b-1a0f9e8d7c6b' },
];

test.each(entries)('P-F16/P-F36, spec 11.3: signed-out direct entry at $url lands on sign-in', async ({ url, marker, read }) => {
  await openRoute(url, 'signed_out');
  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  expectPathname('/');
  expectConfigured();
  expect(screen.queryByText(marker)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test.each(entries)('P-F16/P-F36, spec 11.3: incomplete profile at $url lands on onboarding', async ({ url, marker, read }) => {
  await openRoute(url, 'needs_profile');
  expect(await screen.findByRole('header', { name: 'Tell us about you' })).toBeTruthy();
  expectPathname('/');
  expectConfigured();
  expect(screen.queryByText(marker)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test.each(entries)('P-F16/P-F36, spec 11.3: ready direct entry at $url renders the request screen', async ({ url, marker, read, id }) => {
  await openRoute(url, 'ready_to_browse');
  expect(await screen.findByText(marker)).toBeTruthy();
  expectPathname(url);
  expectConfigured();
  expect(read).toHaveBeenCalledWith(id);
});

test('P-F16/P-F36, spec 13: TAW-29 pending shared link resumes after sign-in with the moved ride route tree', async () => {
  const links = installIOSLinkEvents();
  restoreLinks = links.restore;
  const store = jest.spyOn(pendingRide, 'storePendingSharedRide');
  const app = await openRoute('/(onboarding)', 'signed_out');
  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  expectPathname('/');
  expectConfigured();

  await act(async () => links.deliver('tawsila://r/E4CJREZW'));
  expect(store).toHaveBeenCalledWith('E4CJREZW');
  await app.setAuthState('ready_to_browse');

  await waitFor(() => expectPathname('/r/E4CJREZW'));
  expect(await screen.findByText('1 seat left')).toBeTruthy();
  expectConfigured();
  expect(takePendingSharedRide()).toBeNull();
});


test.each(['send', 'entry redirect'] as const)('finding 4: Back from R2 returns to the previous route after %s', async path => {
  await openRoute('/', 'ready_to_browse');
  expectPathname('/');
  if (path === 'entry redirect') {
    mockRequestsApi.getMyRideStatus.mockResolvedValueOnce({
      ...status, can_request: 'already_requested', requests: [request],
    });
  } else {
    jest.mocked(sendPendingAttempt).mockResolvedValueOnce({
      kind: 'created', requestId: request.request_id, state: 'pending', replayed: false,
    });
  }

  await act(() => router.push({ pathname: '/ride/[id]/request', params: { id: ride.ride_id } }));
  if (path === 'send') await fireEvent.press(await screen.findByRole('button', { name: 'Send request' }));
  expect(await screen.findByRole('header', { name: 'Request sent' })).toBeTruthy();
  expectPathname(`/request/${request.request_id}`);
  expect(router.canGoBack()).toBe(true);

  await act(() => router.back());
  await waitFor(() => expectPathname('/'));
  expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
});
