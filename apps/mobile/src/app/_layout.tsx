import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { router, Stack, useRootNavigationState } from 'expo-router';
import { navigationRef } from 'expo-router/build/global-state/navigationRef';
import { StatusBar } from 'expo-status-bar';
import { Platform, Text, View, useColorScheme } from 'react-native';
import { useTheme, typography, spacing } from '../theme';
import { AuthProvider, useAuth } from '../features/auth/AuthProvider';
import { createProviderHandlers } from '../features/auth/providers';
import { getHost } from '../lib/supabase';
import { installLossMode } from '../features/auth/signOutRun';
import { createOnboardingApi } from '../features/onboarding/api';
import { OnboardingApiProvider } from '../features/onboarding/OnboardingApiProvider';
import { createRidesApi } from '../features/rides/api';
import { RidesApiProvider } from '../features/rides/RidesApiProvider';
import {
  clearPendingSharedRide, getLinkDrainSnapshot, isLinkIntakeOpen, setLinkBrowsingCommitted,
  subscribeLinkDrain, takeAcceptedLink, takePendingSharedRide,
} from '../features/rides/pendingSharedRide';
import { createRequestsApi } from '../features/requests/api';
import { clearPendingAttempts } from '../features/requests/pendingAttempt';
import { RequestsApiProvider } from '../features/requests/RequestsApiProvider';
import { strings } from '../strings';
import { markLinkStackCommitted } from './+native-intent';

function ResumePendingSharedRide({ ready }: { ready: boolean }) {
  const root = useRootNavigationState();
  // Expo Router wraps the app's Stack in the root layout route.
  const stack = root?.routes[root.index]?.state;
  const focusedRoute = stack?.routes[stack.index ?? 0];
  const focusedGroup = focusedRoute?.name.split('/')[0];
  const navigationReady = Boolean(root?.key && stack?.key && focusedGroup && focusedGroup !== '(onboarding)');
  const rideRoute = focusedRoute?.name === 'r' ? focusedRoute.state : undefined;
  const params = rideRoute?.routes[rideRoute.index ?? 0]?.params;
  const openCode = params && 'code' in params ? params.code : undefined;
  const checkedPendingLink = useRef(false);

  useEffect(() => {
    if (!ready) {
      checkedPendingLink.current = false;
      return;
    }
    // The protected onboarding screen queues its own redirect when auth changes.
    // Wait until the committed stack has focused a ready screen before taking the link.
    if (!navigationReady || checkedPendingLink.current) return;
    checkedPendingLink.current = true;
    const code = takePendingSharedRide();
    if (code && code !== openCode) router.replace(`/r/${code}`);
  }, [ready, navigationReady, openCode]);

  return null;
}

function LinkIntakeDrain() {
  const root = useRootNavigationState();
  const stack = root?.routes[root.index]?.state;
  const focused = stack?.routes[stack.index ?? 0];
  const drain = useSyncExternalStore(subscribeLinkDrain, getLinkDrainSnapshot, getLinkDrainSnapshot);

  useEffect(() => {
    if (!root?.key || !stack?.key || !focused || !navigationRef.isReady()) return;
    markLinkStackCommitted();
    const { listener } = drain;
    if (!listener || !isLinkIntakeOpen()) return;
    const entry = takeAcceptedLink(drain);
    if (entry) listener(entry.href);
  }, [root, stack, focused, drain]);

  return null;
}

export function AuthRoutes() {
  const { state } = useAuth();
  const t = useTheme();
  const ready = state === 'ready_to_browse';
  const hadSession = useRef(false);

  // The provider can commit before the navigator mounts its stack layout.
  useLayoutEffect(() => {
    setLinkBrowsingCommitted(ready);
    return () => setLinkBrowsingCommitted(false);
  }, [ready]);

  useEffect(() => {
    if (state === 'signed_out') clearPendingAttempts();
    if (ready || state === 'needs_profile') {
      hadSession.current = true;
    } else if (state === 'signed_out' && hadSession.current) {
      // Visiting sign-in on a cold start must preserve the incoming link.
      clearPendingSharedRide();
      hadSession.current = false;
    }
  }, [ready, state]);

  return <Stack
    layout={({ children }) => <>{children}<ResumePendingSharedRide ready={ready} /><LinkIntakeDrain /></>}
    screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t['bg/base'] } }}
  >
    <Stack.Protected guard={!ready}><Stack.Screen name="(onboarding)" /></Stack.Protected>
    <Stack.Protected guard={ready}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="(verify)" />
      <Stack.Screen name="debug" />
      <Stack.Screen name="post" />
      <Stack.Screen name="ride" />
      <Stack.Screen name="request" />
      <Stack.Screen name="r" />
    </Stack.Protected>
  </Stack>;
}
export default function RootLayout() {
  const t = useTheme();
  const dark = useColorScheme() === 'dark';
  const [configuration] = useState(() => {
    try {
      const host = getHost();
      installLossMode(host);
      return {
        host,
        onboarding: createOnboardingApi(),
        rides: createRidesApi(),
        requests: createRequestsApi(),
        providers: createProviderHandlers(Platform.OS === 'ios' ? 'ios' : 'android'),
      };
    }
    catch { return null; }
  });
  return <><StatusBar style={dark ? 'light' : 'dark'} />{configuration ? <AuthProvider host={configuration.host} providers={configuration.providers}>
    <OnboardingApiProvider api={configuration.onboarding}>
      <RidesApiProvider api={configuration.rides}>
        <RequestsApiProvider api={configuration.requests}><AuthRoutes /></RequestsApiProvider>
      </RidesApiProvider>
    </OnboardingApiProvider>
  </AuthProvider> : <View style={{ flex: 1, justifyContent: 'center', padding: spacing['space/24'], backgroundColor: t['bg/base'] }}>
    <Text accessibilityRole="header" style={{ ...typography.title2, color: t['label/primary'] }}>{strings.auth.configuration}</Text>
    <Text accessibilityRole="alert" style={{ ...typography.body, color: t['label/primary'] }}>{strings.auth.configurationBody}</Text>
  </View>}</>;
}
