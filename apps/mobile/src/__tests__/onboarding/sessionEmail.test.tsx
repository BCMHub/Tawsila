import { expect, jest, test } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { useSessionEmail } from '../../features/onboarding/useSessionEmail';
import { setHostForTests, type AuthHost } from '../../lib/supabase';
import { createHostProviderFixture } from '../helpers/hostProviderFixture';

function Display() { return <Text>{useSessionEmail()}</Text>; }

async function setup(email: string) {
 const fixture = createHostProviderFixture();
 await fixture.toSignedIn();
 let release!: () => void;
 let entered!: () => void;
 const gate = new Promise<void>(resolve => { release = resolve; });
 const reading = new Promise<void>(resolve => { entered = resolve; });
 const sessionOf: AuthHost['sessionOf'] = async handle => {
  const session = await fixture.host.sessionOf(handle);
  entered();
  await gate;
  return session && { ...session, email };
 };
 const mockUnsubscribe = jest.fn();
 const onEvent: AuthHost['onEvent'] = listener => {
  const unsubscribe = fixture.host.onEvent(listener);
  return () => { unsubscribe(); mockUnsubscribe(); };
 };
 setHostForTests({ ...fixture.host, sessionOf, onEvent });
 return { fixture, reading, release, mockUnsubscribe };
}

test('session email reads display data and unsubscribes on unmount', async () => {
 const { fixture, reading, release, mockUnsubscribe } = await setup('demo@example.test');
 try {
  const view = await render(<Display />);
  await reading;
  await act(async () => release());
  expect(screen.getByText('demo@example.test')).toBeTruthy();
  await view.unmount();
  expect(mockUnsubscribe).toHaveBeenCalled();
 } finally { await fixture.teardown(); }
});

test('new auth event cannot be overwritten by an older session read', async () => {
 const { fixture, reading, release } = await setup('old@example.test');
 try {
  const view = await render(<Display />);
  await reading;
  await act(async () => { await fixture.emit('SIGNED_OUT'); await new Promise(resolve => setTimeout(resolve, 0)); });
  await act(async () => release());
  expect(screen.queryByText('old@example.test')).toBeNull();
  await view.unmount();
 } finally { await fixture.teardown(); }
});
