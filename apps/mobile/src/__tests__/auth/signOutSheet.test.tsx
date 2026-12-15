import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Animated, Pressable, StyleSheet } from 'react-native';
import type { SheetOwner } from '../../features/auth/SignOutSheet';
import Screen from '../../app/(tabs)/profile';
import { dark, light } from '../../theme';
import { WithSafeArea } from '../requests/withSafeArea';

const originalOwner: SheetOwner = {};
const otherOwner: SheetOwner = {};
let mockOwner: SheetOwner;
let mockHostState: string;
const mockSignOut = jest.fn<(owner: SheetOwner) => 'started' | 'ignored'>();

jest.mock('../../lib/supabase', () => ({
  getHost: (() => {
    const host = {
      ownerHandle: () => mockOwner,
      snapshot: () => ({ state: mockHostState }),
      isOwner: (owner: SheetOwner) => owner === mockOwner,
    };
    return () => host;
  })(),
}));
jest.mock('../../features/auth/AuthProvider', () => ({
  useAuth: () => ({ state: 'ready_to_browse', signOut: mockSignOut }),
}));
jest.mock('../../features/verification/CarEntryPoints', () => {
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { CarEntryPoints: () => <Pressable accessibilityRole="button" accessibilityLabel="I have a car">
    <Text>I have a car</Text>
  </Pressable> };
});
jest.mock('expo-symbols', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SymbolView: (props: object) => <View {...props} testID="test-symbol" /> };
});

const native = jest.requireActual<typeof import('react-native')>('react-native');
const row = () => screen.queryByTestId('profile-sign-out');
const sheet = () => screen.queryByTestId('sign-out-sheet');
const confirm = () => screen.queryByTestId('sign-out-confirm');
const cancel = () => sheet() && screen.queryByRole('button', { name: 'Cancel' });

beforeEach(() => {
  mockOwner = originalOwner;
  mockHostState = 'signedIn';
  mockSignOut.mockReset().mockReturnValue('started');
  jest.useFakeTimers();
  const timing = Animated.timing;
  jest.spyOn(Animated, 'timing').mockImplementation((value, config) =>
    timing(value, { ...config, useNativeDriver: false }));
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function press(element: ReturnType<typeof row>) {
  if (element) await fireEvent.press(element);
}

async function openSheet() {
  await render(<Screen />, { wrapper: WithSafeArea });
  await press(row());
}

function pressable(element: ReturnType<typeof row>) {
  for (let fiber = element?.unstable_fiber; fiber; fiber = fiber.return) {
    if (fiber.elementType === Pressable) return fiber.memoizedProps;
  }
}

async function finishAnimation() {
  await act(async () => { await jest.advanceTimersByTimeAsync(250); });
}

test('L1 uses the exact sign-out row label and hint', async () => {
  await render(<Screen />, { wrapper: WithSafeArea });

  expect(row()?.props.accessibilityLabel).toBe('Sign out');
  expect(row()?.props.accessibilityHint).toBe('Opens a confirmation');
  expect(row() && within(row()!).queryByText('Sign out')?.props.children).toBe('Sign out');
});

test('L1 follows the car entry and has a 48 dp target with only the logout symbol', async () => {
  await render(<Screen />, { wrapper: WithSafeArea });

  const labels = screen.queryAllByRole('button', { name: /^(I have a car|Sign out)$/ })
    .map(button => button.props.accessibilityLabel);
  expect(labels).toEqual(['I have a car', 'Sign out']);
  expect(StyleSheet.flatten(row()?.props.style).minHeight).toBeGreaterThanOrEqual(48);
  expect(within(row()!).queryAllByTestId('test-symbol').map(symbol => symbol.props.name)).toEqual([
    { ios: 'rectangle.portrait.and.arrow.right', android: 'logout', web: 'logout' },
  ]);
});

test('L2 uses the exact approved title, subtitle, information and button copy', async () => {
  await openSheet();

  expect(screen.queryByRole('header', { name: 'Sign out of Tawsila?' })?.props.children).toBe('Sign out of Tawsila?');
  expect(screen.queryByText('You can sign in again with Google.')?.props.children).toBe('You can sign in again with Google.');
  expect(screen.queryByText('Your account, profile, rides and phone verification stay saved. Signing out only removes your session from this phone.')?.props.children)
    .toBe('Your account, profile, rides and phone verification stay saved. Signing out only removes your session from this phone.');
  expect(confirm()?.props.accessibilityLabel).toBe('Sign out');
  expect(within(confirm()!).getByText('Sign out').props.children).toBe('Sign out');
  expect(cancel()).toBeTruthy();
  expect(within(cancel()!).getByText('Cancel').props.children).toBe('Cancel');
});

test.each([
  ['light', light, light['bg/base']],
  ['dark', dark, dark['bg/elevated']],
] as const)('L2 uses the %s sheet surface and a neutral primary action', async (scheme, theme, surface) => {
  jest.spyOn(native, 'useColorScheme').mockReturnValue(scheme);
  await openSheet();

  expect(StyleSheet.flatten(sheet()?.props.style)?.backgroundColor).toBe(surface);
  expect(StyleSheet.flatten(confirm()?.props.style)?.backgroundColor).toBe(theme['brand/primary']);
  expect(StyleSheet.flatten(cancel()?.props.style)?.backgroundColor).toBeUndefined();
});

test('L2 confirms exactly once with the owner captured by L1', async () => {
  await openSheet();

  mockOwner = otherOwner;
  mockSignOut.mockImplementation(owner => owner === mockOwner ? 'started' : 'ignored');
  await press(confirm());

  expect(mockSignOut.mock.calls).toHaveLength(1);
  expect(mockSignOut.mock.calls[0][0]).toBe(originalOwner);
  expect(confirm()).toBeEnabled();
});

test('L2 stays enabled after an ignored tap and can start on a later tap', async () => {
  mockSignOut.mockReturnValueOnce('ignored');
  await openSheet();
  await press(confirm());

  expect(mockSignOut).toHaveBeenCalledTimes(1);
  expect(confirm()).toBeEnabled();
  expect(sheet()).toBeTruthy();

  await press(confirm());
  expect(mockSignOut).toHaveBeenCalledTimes(2);
  expect(sheet()).toBeNull();
});

test.each(['Cancel', 'scrim', 'system back'])('L2 %s dismisses without calling signOut', async method => {
  await openSheet();
  expect(sheet()).toBeTruthy();

  if (method === 'Cancel') await press(cancel());
  else if (method === 'scrim') await press(screen.getByTestId('sign-out-sheet-scrim', { includeHiddenElements: true }));
  else await fireEvent(sheet()!, 'onRequestClose');

  await finishAnimation();
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(sheet()).toBeNull();
  expect(row()).toBeTruthy();
});

test.each(['the owner changed', 'the host left signedIn'])('a retained L1 press opens no sheet after %s', async change => {
  await render(<Screen />, { wrapper: WithSafeArea });
  const retained = pressable(row())?.onPress;

  if (change === 'the owner changed') mockOwner = otherOwner;
  else mockHostState = 'signingOut';
  await act(async () => { retained?.(); });

  expect({ hadCallback: Boolean(retained), sheetOpen: sheet() !== null })
    .toEqual({ hadCallback: true, sheetOpen: false });
});

test.each(['close', 'unmount'])('a retained L2 confirm returns ignored after %s without calling signOut', async end => {
  const mounted = await render(<Screen />, { wrapper: WithSafeArea });
  await press(row());
  const retained = pressable(confirm())?.onPress;

  if (end === 'close') {
    await press(cancel());
    await finishAnimation();
    // Reopening for the same owner must not reactivate the previous sheet's callback.
    await press(row());
  } else await mounted.unmount();

  let result: unknown;
  await act(async () => { result = retained?.(); });
  expect(result).toBe('ignored');
  expect(mockSignOut).not.toHaveBeenCalled();
  if (end === 'close') expect(confirm()).toBeEnabled();
});

test('L2 focuses its title on show and restores L1 focus after Cancel', async () => {
  jest.spyOn(native, 'findNodeHandle').mockImplementation(node => {
    const props = (node as { props?: { children?: unknown; accessibilityLabel?: string } } | null)?.props;
    if (props?.children === 'Sign out of Tawsila?') return 101;
    if (props?.accessibilityLabel === 'Sign out') return 102;
    return undefined;
  });
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  focus.mockClear();
  await openSheet();

  expect(focus).not.toHaveBeenCalled();
  if (sheet()) await fireEvent(sheet()!, 'onShow');
  await finishAnimation();
  expect(focus.mock.calls).toEqual([[101]]);

  await press(cancel());
  await finishAnimation();
  await act(async () => { await jest.advanceTimersByTimeAsync(20); });
  expect(focus.mock.calls).toEqual([[101], [102]]);
});

test('an accepted L2 confirmation makes no focus request for the removed row', async () => {
  jest.spyOn(native, 'findNodeHandle').mockReturnValue(101);
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  focus.mockClear();
  const mounted = await render(<Screen />, { wrapper: WithSafeArea });
  await press(row());
  if (sheet()) await fireEvent(sheet()!, 'onShow');
  await finishAnimation();

  await press(confirm());
  await finishAnimation();
  await mounted.unmount();

  expect(focus.mock.calls).toEqual([[101]]);
});
