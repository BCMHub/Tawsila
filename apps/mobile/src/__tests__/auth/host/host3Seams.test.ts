import 'react-native-url-polyfill/auto';
import { describe, expect, it, jest } from '@jest/globals';
import { AuthClient } from '@supabase/auth-js';
import { createClient } from '@supabase/supabase-js';
import { createAppStateSource } from './host2Harness';
import { createTestHost } from './testHost';

const projectUrl = 'https://host3-probe.example';
const publishableKey = 'test-publishable-key';

describe('host3Seams', () => {
  it('P_url', async () => {
    for (const projectBase of [projectUrl, `${projectUrl}/gateway`]) {
      for (const configuredUrl of [projectBase, `${projectBase}/`]) {
        const trimmed = configuredUrl.trim();
        const base = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
        const authUrl = new URL('auth/v1', base).href;
        const authFetch = jest.fn<typeof fetch>(async () => Response.json(
          { message: 'Probe response' }, { status: 400 },
        ));
        const auth = new AuthClient({
          url: authUrl,
          headers: { apikey: publishableKey, Authorization: `Bearer ${publishableKey}` },
          fetch: authFetch,
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
          skipAutoInitialize: true,
        });

        const restFetch = jest.fn<typeof fetch>(async () => Response.json([]));
        const client = createClient(configuredUrl, publishableKey, {
          accessToken: async () => null,
          global: { fetch: restFetch },
        });
        await client.from('probe').select();
        expect(restFetch.mock.calls.map(([url]) => String(url))).toEqual([
          `${projectBase}/rest/v1/probe?select=*`,
        ]);

        try {
          await auth.signInWithIdToken({ provider: 'google', token: 'probe-id-token' });
          expect(authFetch.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
            [`${projectBase}/auth/v1/token?grant_type=id_token`, 'POST'],
          ]);
        } finally {
          await auth.dispose();
        }
      }
    }
  });

  it('P_polyfill', () => {
    const { host } = createTestHost({
      appState: createAppStateSource('background'),
      dataUrl: projectUrl,
      publishableKey,
      fetch: async () => { throw new Error('Unexpected fetch during data-client construction'); },
    });

    try {
      expect(() => host.dataClient(null)).not.toThrow();
    } finally {
      host.dispose();
    }
  });
});
