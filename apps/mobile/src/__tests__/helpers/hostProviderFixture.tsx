import 'react-native-url-polyfill/auto';
import type { AuthChangeEvent } from '@supabase/supabase-js';
import { render } from '@testing-library/react-native';
import { AuthProvider, useAuth, type ProviderHandlers } from '../../features/auth/AuthProvider';
import { setHostForTests, type AuthHost } from '../../lib/supabase';
import { tokenResponse } from '../auth/host/harness';
import { createAppStateSource, sdkInternals } from '../auth/host/host2Harness';
import { createTestHost } from '../auth/host/testHost';

type FixtureOptions = Parameters<typeof createTestHost>[0] & { providers?: ProviderHandlers };
type AuthValue = ReturnType<typeof useAuth>;

export function createHostProviderFixture(options: FixtureOptions = {}) {
  const clients: ReturnType<NonNullable<FixtureOptions['wrapAuthClient']>>[] = [];
  const appState = createAppStateSource('background');
  const requests: Parameters<typeof fetch>[] = [];
  let respond: typeof fetch = async () => Response.json({ profile_completed_at: null });
  const fixture = createTestHost({
    dataUrl: 'https://provider-fixture.example',
    publishableKey: 'provider-fixture-key',
    appState,
    ...options,
    fetch(input, init) {
      requests.push([input, init]);
      return (options.fetch ?? respond)(input, init);
    },
    wrapAuthClient(client) {
      clients.push(client);
      return options.wrapAuthClient?.(client) ?? client;
    },
  });
  const { host, factory } = fixture;
  factory.respond(isGrant, () => tokenResponse());
  factory.respond(url => url.includes('/logout'), () => new Response(null, { status: 204 }));

  setHostForTests(host);
  const values: AuthValue[] = [];
  const defaults = options.providers ?? { google: async () => ({ idToken: 'fixture-token', nonce: 'raw' }) };
  let view: Awaited<ReturnType<typeof render>> | undefined;

  function Probe() {
    values.push(useAuth());
    return null;
  }

  function element(props: { host?: AuthHost; providers?: ProviderHandlers } = {}) {
    return <AuthProvider host={props.host} providers={props.providers ?? defaults}><Probe /></AuthProvider>;
  }

  async function mount(props?: Parameters<typeof element>[0]) {
    view = await render(element(props));
    return view;
  }

  async function unmount() {
    const mounted = view;
    view = undefined;
    await mounted?.unmount();
  }

  return {
    appState,
    clients,
    requests,
    values,
    get auth() {
      const value = values.at(-1);
      if (!value) throw Error('Provider has not rendered');
      return value;
    },
    respondWith(next: typeof fetch) { respond = next; },
    emit(event: AuthChangeEvent) {
      const client = clients.at(-1);
      if (!client) throw Error('No SDK client');
      const listeners = [...sdkInternals(client).stateChangeEmitters.values()];
      return Promise.all(listeners.map(listener => listener.callback(event, null)));
    },
    element,
    mount,
    unmount,
    async teardown() {
      await unmount();
      host.dispose();
      setHostForTests();
    },
    ...fixture,
  };
}

export function isGrant(url: string) {
  return url.includes('/token?grant_type=id_token');
}
