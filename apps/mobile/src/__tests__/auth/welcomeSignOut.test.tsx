import React from 'react';
import { afterEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, Pressable } from 'react-native';
import { AuthScreen } from '../../components/AuthScreen';
import type { SignOutDisplay } from '../../features/auth/AuthProvider';
import { light } from '../../theme';

const google = 'Continue with Google';
const tryAgain = 'Try again';
const w1Copy = 'Signing out… We’re removing your session from this phone. This only takes a moment.';
const l4Copy = "You’re signed out on this phone. We couldn’t confirm this with Tawsila, but your session was removed here.";
const v1Copy = 'We couldn’t finish signing out on this phone. Your session may still be stored here, so signing in is paused until it’s removed.';

let mockDisplay: SignOutDisplay;
let mockCanRetry: boolean;
const mockRetry = jest.fn(async () => {});
const mockSignIn = jest.fn<(provider: 'google') => Promise<void>>(async () => {});

jest.mock('../../features/auth/AuthProvider', () => ({
  useAuth: () => ({
    state: 'signed_out',
    notice: mockDisplay === 'V1' ? 'failed' : null,
    signOutDisplay: mockDisplay,
    canRetry: mockCanRetry,
    retry: mockRetry,
    signIn: mockSignIn,
  }),
}));
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 59, bottom: 34 }) }));

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

function renderWelcome(display: SignOutDisplay, canRetry = false) {
  mockDisplay = display;
  mockCanRetry = canRetry;
  return render(<AuthScreen />);
}

function nativeDisabled(label: string) {
  const button = screen.queryByRole('button', { name: label });
  // Pressable's host view exposes accessibilityState but consumes the disabled prop.
  for (let fiber = button?.unstable_fiber; fiber; fiber = fiber.return) {
    if (fiber.elementType === Pressable) return fiber.memoizedProps.disabled;
  }
}

test.each([
  ['W1', w1Copy],
  ['L4', l4Copy],
  ['V1', v1Copy],
] as const)('%s uses the exact approved Welcome banner copy', async (display, copy) => {
  await renderWelcome(display);

  const [banner] = screen.container.queryAll(view => Boolean(view.props.accessibilityLiveRegion));
  expect(banner?.props.accessibilityLabel).toBe(copy);
  expect(screen.getByText(copy).props.children).toBe(copy);
});

test.each([
  ['W1', w1Copy],
  ['L4', l4Copy],
] as const)('%s has a polite live region and queues the iOS announcement', async (display, copy) => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  await renderWelcome(display);

  expect(screen.queryByLabelText(copy)?.props.accessibilityLiveRegion).toBe('polite');
  expect(announce).toHaveBeenCalledWith(copy, { queue: true });
});

test('L4 keeps the usual Google sign-in enabled', async () => {
  await renderWelcome('L4');

  expect(screen.queryByLabelText(l4Copy)?.props.accessibilityLiveRegion).toBe('polite');
  expect(nativeDisabled(google)).toBe(false);
  const button = screen.getByRole('button', { name: google });
  expect(button.props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(button);
  expect(mockSignIn).toHaveBeenCalledWith('google');
});

test('V1 uses the warning variant and an assertive live region', async () => {
  const native = jest.requireActual<typeof import('react-native')>('react-native');
  jest.spyOn(native, 'useColorScheme').mockReturnValue('light');
  await renderWelcome('V1');

  const banner = screen.getByRole('alert');
  expect(banner).toHaveStyle({ backgroundColor: light['system/orange-tint'] });
  expect(banner.props.accessibilityLiveRegion).toBe('assertive');
  expect(screen.queryByText('Something went wrong with Google. Please try again.')).toBeNull();
});

test('W1 renders only the disabled Google button', async () => {
  await renderWelcome('W1');

  const buttons = screen.queryAllByRole('button');
  expect(buttons.map(button => button.props.accessibilityLabel)).toEqual([google]);
  expect(nativeDisabled(google)).toBe(true);
  expect(buttons[0].props.accessibilityState.disabled).toBe(true);
  expect(screen.queryByText(/Apple/i)).toBeNull();
});

test('V1 keeps Try again disabled while retry is unavailable', async () => {
  await renderWelcome('V1');

  expect(nativeDisabled(tryAgain)).toBe(true);
  const button = screen.getByRole('button', { name: tryAgain });
  expect(button.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(button);
  expect(mockRetry).not.toHaveBeenCalled();
});

test('V1 disables Google and sends an enabled Try again press to retry', async () => {
  await renderWelcome('V1', true);

  expect(nativeDisabled(google)).toBe(true);
  const googleButton = screen.getByRole('button', { name: google });
  expect(googleButton.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(googleButton);
  expect(mockSignIn).not.toHaveBeenCalled();

  expect(nativeDisabled(tryAgain)).toBe(false);
  const retryButton = screen.getByRole('button', { name: tryAgain });
  expect(retryButton.props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(retryButton);
  expect(mockRetry).toHaveBeenCalledTimes(1);
});

test('V1 renders Try again before Continue with Google in accessibility order', async () => {
  await renderWelcome('V1', true);

  expect(screen.getAllByRole('button').map(button => button.props.accessibilityLabel))
    .toEqual(['Try again', 'Continue with Google']);
});
