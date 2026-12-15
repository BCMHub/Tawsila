import { afterEach, expect, jest, test } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';
import { ExpoRoot, Slot, usePathname } from 'expo-router';
import { createContext, useEffect } from 'react';
import { Text } from 'react-native';
import { AuthRoutes } from '../../app/_layout';
import * as nativeIntent from '../../app/+native-intent';
import RideRoute from '../../app/ride/[id]/index';
import type { AuthState } from '../../features/auth/AuthProvider';
import * as pendingRide from '../../features/rides/pendingSharedRide';
import { installIOSLinkEvents } from '../auth/signOutHarness';

const mockAuthState = createContext<AuthState>('signed_out');
jest.mock('../../features/auth/AuthProvider', () => ({
  useAuth: () => ({
    state: jest.requireActual<typeof import('react')>('react').useContext(mockAuthState),
  }),
}));
let restoreLinks: (() => void) | undefined;
afterEach(() => {
  restoreLinks?.();
  restoreLinks = undefined;
  pendingRide.clearPendingSharedRide();
  jest.restoreAllMocks();
});

test('real router resumes a pending link after the protected route redirects', async () => {
  const visits: string[] = [];
  function Board() {
    useEffect(() => { visits.push('Board'); }, []);
    return <Text>Board</Text>;
  }
  function SharedRide() {
    const path = usePathname();
    useEffect(() => { visits.push(path); }, [path]);
    return <Text>{path}</Text>;
  }
  const paths: Record<string, { default: React.ComponentType } | typeof nativeIntent> = {
    './+native-intent.tsx': nativeIntent,
    './_layout.tsx': { default: AuthRoutes },
    './(onboarding)/index.tsx': { default: () => <Text>Welcome</Text> },
    './(tabs)/_layout.tsx': { default: Slot },
    './(tabs)/index.tsx': { default: Board },
    './(verify)/_layout.tsx': { default: Slot },
    './(verify)/index.tsx': { default: () => null },
    './debug.tsx': { default: () => null },
    './post/_layout.tsx': { default: Slot },
    './post/index.tsx': { default: () => null },
    './ride/_layout.tsx': { default: Slot },
    // Spec 11.3 line 704 moves the ride detail route into the [id] directory.
    './ride/[id]/index.tsx': { default: RideRoute }, // TAW-30 T6 checkpoint
    './r/_layout.tsx': { default: Slot },
    './r/[code].tsx': { default: SharedRide },
  };
  const context = Object.assign((key: string) => paths[key], {
    keys: () => Object.keys(paths), id: 'router-trace', resolve: (key: string) => key,
  });
  const app = (state: AuthState) => (
    <mockAuthState.Provider value={state}>
      <ExpoRoot context={context} location="/(onboarding)" />
    </mockAuthState.Provider>
  );
  const links = installIOSLinkEvents();
  restoreLinks = links.restore;
  const store = jest.spyOn(pendingRide, 'storePendingSharedRide');
  const view = await render(app('signed_out'));
  expect(screen.getByText('Welcome')).toBeTruthy();
  await act(async () => links.deliver('tawsila://r/E4CJREZW'));
  expect(store).toHaveBeenCalledWith('E4CJREZW');
  await view.rerender(app('ready_to_browse'));
  expect(await screen.findByText('/r/E4CJREZW')).toBeTruthy();
  expect(visits).toEqual(['Board', '/r/E4CJREZW']);
});
