import { afterEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Animated, Linking, Share } from 'react-native';
import { ShareRideSheet } from '../../features/rides/ShareRideSheet';
import { PublishedRide } from '../../features/rides/PublishedRide';
import { WithSafeArea } from '../requests/withSafeArea';

const message = 'Arabic عربي & ? # +\nMaadi → New Cairo';
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

test('the modal share sheet has a gesture region and Close waits for the exit animation', async () => {
  jest.useFakeTimers();
  const timing = Animated.timing;
  // Run the actual animation on the JS driver so Jest can advance its frames.
  jest.spyOn(Animated, 'timing').mockImplementation((value, config) =>
    timing(value, { ...config, useNativeDriver: false }));
  const onClose = jest.fn();

  const { container } = await render(<ShareRideSheet message={message} developmentLink={false} onClose={onClose} />,
    { wrapper: WithSafeArea });
  expect(container.queryAll(node => node.type === 'Modal')).toHaveLength(1);
  const header = within(screen.getByTestId('share-sheet-gesture'));
  expect(header.getByRole('header', { name: 'Share this ride' })).toBeTruthy();
  await fireEvent.press(header.getByRole('button', { name: 'Close' }));

  await act(() => { jest.advanceTimersByTime(199); });
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

test('the inline share sheet renders without a Modal', async () => {
  const { container } = await render(<ShareRideSheet message={message} developmentLink={false} />);
  expect(container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
  expect(screen.getByRole('header', { name: 'Share this ride' })).toBeTruthy();
});

test('Open WhatsApp URL-encodes the whole message exactly once', async () => {
  let finishOpening = () => {};
  const opening = new Promise<void>(resolve => { finishOpening = resolve; });
  const open = jest.spyOn(Linking, 'openURL').mockReturnValue(opening);
  await render(<ShareRideSheet message={message} developmentLink={false} onClose={jest.fn()} />, { wrapper: WithSafeArea });
  const close = screen.getByRole('button', { name: 'Close' });
  const share = screen.getByRole('button', { name: 'Open WhatsApp' });

  expect(close).toBeEnabled();
  await fireEvent.press(share);
  expect(open).toHaveBeenCalledWith(`https://wa.me/?text=${encodeURIComponent(message)}`);
  expect(open).toHaveBeenCalledTimes(1);
  expect(share).toBeDisabled();
  expect(close).toBeDisabled();

  await act(finishOpening);
  expect(share).toBeEnabled();
  expect(close).toBeEnabled();
});
test('opening failure falls back to the system share with identical text and no visible error', async () => {
 jest.spyOn(Linking, 'openURL').mockRejectedValue(Error('unavailable')); const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
 await render(<ShareRideSheet message={message} developmentLink={false} />); await fireEvent.press(screen.getByRole('button', { name: 'Open WhatsApp' }));
 await waitFor(() => expect(share).toHaveBeenCalledWith({ message })); expect(share).toHaveBeenCalledTimes(1); expect(screen.queryByRole('alert')).toBeNull();
});
test('both share mechanisms failing shows a sanitized error', async () => {
 jest.spyOn(Linking, 'openURL').mockRejectedValue(Error('private')); jest.spyOn(Share, 'share').mockRejectedValue(Error('private'));
 await render(<ShareRideSheet message={message} developmentLink />); expect(screen.getByText('Development link')).toBeTruthy(); await fireEvent.press(screen.getByRole('button', { name: 'Open WhatsApp' }));
 expect(await screen.findByRole('alert')).toBeTruthy(); expect(screen.queryByText('private')).toBeNull();
});
test('P2 Share on WhatsApp opens P3 with the exact generated message', async () => {
  await render(<PublishedRide rideId="ride" message={message} />, { wrapper: WithSafeArea });
  await fireEvent.press(screen.getByRole('button', { name: 'Share on WhatsApp' }));
  const sheet = within(screen.getByTestId('share-sheet'));
  expect(sheet.getByText(message)).toBeTruthy();
  expect(sheet.getByRole('button', { name: 'Open WhatsApp' })).toBeTruthy();
});

test('P2 Done dismisses the post flow to the Board', async () => {
 const dismissTo = jest.spyOn(router, 'dismissTo').mockImplementation(() => {});
 await render(<PublishedRide rideId="ride" />);
 await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
 expect(dismissTo).toHaveBeenCalledWith('/');
});

test('P2 View my ride dismisses to the Board before pushing the published ride', async () => {
 const dismissTo = jest.spyOn(router, 'dismissTo').mockImplementation(() => {});
 const push = jest.spyOn(router, 'push').mockImplementation(() => {});
 await render(<PublishedRide rideId="ride" />);
 await fireEvent.press(screen.getByRole('button', { name: 'View my ride' }));
 expect(dismissTo).toHaveBeenCalledWith('/');
 expect(push).toHaveBeenCalledWith({ pathname: '/ride/[id]', params: { id: 'ride', source: 'published' } });
 expect(dismissTo.mock.invocationCallOrder[0]).toBeLessThan(push.mock.invocationCallOrder[0]);
});
