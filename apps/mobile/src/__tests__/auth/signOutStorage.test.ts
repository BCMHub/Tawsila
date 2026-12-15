/* eslint-disable @typescript-eslint/no-require-imports -- Load the real SDK, host and storage in each isolate. */
import { expect, jest, test } from '@jest/globals';
import type { AuthHost, AuthHostDeps } from '../../features/auth/host';
import { sessionJson, tokenResponse } from './host/harness';
import { createSignOutFixtures, signOutBaseUrl, signOutSessionKey as key, signOutUserId, withSignOutRuntimes } from './signOutHarness';

type Client = NonNullable<ReturnType<AuthHost['beginSignOut']>>['client'];
type Runtime = Parameters<Parameters<typeof withSignOutRuntimes>[1]['first']>[0];
const logout = signOutBaseUrl + '/auth/v1/logout?scope=local';
const keys = [key, key + '-user', key + '-code-verifier', key + '-flows-code-verifier'];
const chunk = (bank: number, i: number) => `${key}.chunk.${bank}.${i}`;
const decode = (value: Uint8Array | null) => value && new TextDecoder().decode(value);
const runs = () => require('../../features/auth/signOutRun') as typeof import('../../features/auth/signOutRun');
const tick = () => jest.advanceTimersByTimeAsync(0);
const session = (token: string) => sessionJson({
  access_token: token,
  refresh_token: 'refresh-' + token,
  user: { id: signOutUserId, email: 'storage-fixture@example.test', user_metadata: { padding: 'x'.repeat(450) } },
});

async function hostReady(runtime: Runtime) {
  runtime.host.start();
  await tick();
  return runtime.host.snapshot();
}

async function restoreNewSession(runtime: Runtime, raw: Map<string, string>, adapter: AuthHostDeps['rawStorage']) {
  const admission = runtime.host.beginAttempt({ token: 'new-fixture-token' });
  expect(admission).not.toBeNull();
  const outcome = await admission!.result;
  expect(outcome.kind).toBe('provisioning');
  const derive = runtime.host.beginDerive(admission!.id);
  expect(derive).not.toBeNull();
  expect(await runtime.host.promote(admission!.id, derive!.seq, signOutUserId)).toBe('committed');
  const manifest = JSON.parse(raw.get(key)!) as { bank: number; count: number };
  expect([...raw.keys()].sort()).toEqual([key, ...Array.from({ length: manifest.count }, (_, i) => chunk(manifest.bank, i))].sort());
  expect(JSON.parse((await adapter.getItem(key))!).access_token).toBe('S3');
}

function storageCase(options: {
  first: (runtime: Runtime, values: Map<string, string>, adapter: AuthHostDeps['rawStorage'], client: Client) => Promise<void>;
  second: (runtime: Runtime, values: Map<string, string>, adapter: AuthHostDeps['rawStorage']) => Promise<void>;
  persistentDelete?: string;
}) {
  const fixtures = createSignOutFixtures();
  fixtures.server.respond('POST', logout, () => new Response(null, { status: 204 }));
  fixtures.server.respond('POST', signOutBaseUrl + '/auth/v1/token?grant_type=id_token', async () => {
    const response = await tokenResponse({ access_token: 'S3', refresh_token: 'refresh-S3' }).json();
    return Response.json({ ...response, user: { id: signOutUserId, email: 'storage-fixture@example.test' } });
  });
  const bytes = (value: string) => new TextEncoder().encode(value);
  let client: Client;
  let adapter: AuthHostDeps['rawStorage'];
  let deleteFails = false;

  return withSignOutRuntimes(fixtures, {
    async first(runtime) {
      // Seed a healthy S1 in bank 1 and let the owner view sweep once at startup.
      const host = runtime.host;
      await adapter.setItem(key, session('previous'));
      await adapter.setItem(key, session('S1'));
      fixtures.markerBytes = bytes('verified-v1');
      const transport = globalThis.fetch;
      await runtime.mount();
      // Expo's first load in the router isolate can install its own global fetch.
      // The production auth wrapper reads the global at dispatch time.
      globalThis.fetch = transport;
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      expect(host.sessionStatus(host.ownerHandle()!)).toBe('ok');
      deleteFails = Boolean(options.persistentDelete);
      await options.first(runtime, fixtures.rawStore, adapter, client);
      expect(decode(fixtures.markerBytes)).toBe('signed-out-reload-v1');
    },
    async second(runtime) {
      const host = runtime.host; // Build this isolate's adapter before passing it to the case.
      expect(host.snapshot().state).toBe('starting');
      await options.second(runtime, fixtures.rawStore, adapter);
    },
  }, {
    appState: 'background',
    disposeRun: () => runs().disposeRun(),
    hostFactory(create, deps) {
      const { createSecureStorage } = require('../../features/auth/secureStorage') as typeof import('../../features/auth/secureStorage');
      const store = require('expo-secure-store') as typeof import('expo-secure-store');
      adapter = createSecureStorage({
        ...store,
        async deleteItemAsync(name) {
          if (deleteFails && options.persistentDelete === name) throw Error('Persistent fixture delete rejection');
          await store.deleteItemAsync(name);
        },
      }, { chunkSize: 128 });
      return create({
        ...deps,
        rawStorage: adapter,
        newAuthClient(sdkOptions) {
          const instance = deps.newAuthClient(sdkOptions);
          const subscribe = instance.onAuthStateChange.bind(instance);
          instance.onAuthStateChange = listener => { client = instance; return subscribe(listener); };
          return instance;
        },
      });
    },
  });
}

test.each([
  ['(a) raw-adapter failure before tap', 'raw', 'S1'],
  ['(b1) tracked S2 save fails after tap (R-T5-0/HB2)', 'failed', 'S1'],
  ['(b2) tracked S2 save commits after tap', 'committed', 'S2'],
] as const)('T12 %s retains a healthy ticket entry and hands off L5', (_label, path, token) =>
  storageCase({
    async first(runtime, raw, adapter, client) {
      const original = raw.get(key)!;
      const manifest = JSON.parse(original) as { bank: number; count: number };
      expect(manifest.bank).toBe(1);
      expect(manifest.count).toBeGreaterThanOrEqual(3);
      const chunks = Array.from({ length: manifest.count }, (_, i) => raw.get(chunk(1, i)));
      const owner = runtime.host.ownerHandle()!;
      const tracked = (client as unknown as { storage: AuthHostDeps['rawStorage'] }).storage;
      const held = path === 'raw' ? undefined : runtime.rawStorage.hold('set', chunk(0, 1));
      const { signOutRun } = runs();
      if (path === 'raw') {
        runtime.rawStorage.rejectNext('set', chunk(0, 1), 'before');
        runtime.rawStorage.rejectNext('delete', chunk(0, 0), 'before');
      }
      const write = (path === 'raw' ? adapter : tracked).setItem(key, session('S2'));
      if (held) await held.arrived;
      else await expect(write).rejects.toThrow();
      expect(raw.get(key)).toBe(original);
      expect(Array.from({ length: manifest.count }, (_, i) => raw.get(chunk(1, i)))).toEqual(chunks);
      expect(raw.has(chunk(0, 0))).toBe(true);
      expect(runtime.host.snapshot().state).toBe('signedIn');
      expect(runtime.host.ownerHandle()).toBe(owner);
      expect(runtime.host.sessionStatus(owner)).toBe('ok');
      let accepted: string | undefined;
      await runtime.ui.act(async () => {
        accepted = signOutRun.start(owner);
        if (path === 'failed') held?.reject('before');
        else held?.release();
        if (held) await write;
        await tick();
      });
      expect(accepted).toBe('started');
      const requests = runtime.observations.requests.filter(request => request.url === logout);
      expect(requests).toHaveLength(1);
      expect(new Headers(requests[0].init?.headers).get('authorization')).toBe('Bearer ' + token);
      expect(runtime.observations.reloads).toHaveLength(1);
      expect(raw.size).toBe(0);
    },
    async second(runtime, raw, adapter) {
      expect(await hostReady(runtime)).toMatchObject({ state: 'signedOut', startupMarker: 'signed-out-reload-v1' });
      expect(runtime.host.canAdmit()).toBe(true);
      expect(raw.size).toBe(0);
      await restoreNewSession(runtime, raw, adapter);
    },
  }));

test.each(['clean', ...keys])('T15 cleans four keys or publishes incomplete promptly when delete fails for %s', failure =>
  storageCase({
    persistentDelete: failure === 'clean' ? undefined : failure,
    async first(runtime, raw, adapter) {
      await adapter.setItem(keys[1], JSON.stringify({ id: signOutUserId }));
      await adapter.setItem(keys[2], 'fixture-pkce');
      await adapter.setItem(keys[3], '[]');
      expect(keys.every(name => raw.has(name))).toBe(true);
      const owner = runtime.host.ownerHandle()!;
      const at = Date.now();
      await runtime.ui.act(async () => {
        runs().signOutRun.start(owner);
        await tick();
      });
      expect(runtime.host.snapshot().outcome).toMatchObject({
        kind: 'signout', result: failure === 'clean' ? 'clean' : 'incomplete',
      });
      expect(runtime.observations.reloads).toHaveLength(1);
      expect(runtime.observations.reloads[0] - at).toBeLessThan(15_000);
      if (failure === 'clean') expect(raw.size).toBe(0);
    },
    async second(runtime, raw) {
      await runtime.mount();
      await runtime.ui.act(tick);
      if (failure === 'clean') {
        expect(runtime.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: 'signed-out-reload-v1' });
        expect(raw.size).toBe(0);
      } else {
        expect(runtime.host.snapshot().state).toBe('startFailed');
        expect(runtime.host.beginAttempt({ token: 'blocked-fixture-token' })).toBeNull();
      }
    },
  }));

test.each(['R2-a', 'R12'] as const)('T21(d) %s local-only crash boundary preserves the host startup contract', async residual => {
  const fixtures = createSignOutFixtures();
  fixtures.server.respond('POST', logout, () => new Response(null, { status: 204 }));
  let releaseOldOperation!: () => void;
  let client!: Client;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await runtime.seedSignedIn();
      expect((await hostReady(runtime)).state).toBe('signedIn');
      const owner = runtime.host.ownerHandle()!;
      const tracked = (client as unknown as { storage: AuthHostDeps['rawStorage'] }).storage;
      runtime.rawStorage.rejectNext('set', key, 'before');
      await tracked.setItem(key, session('unpersisted'));
      expect(runtime.host.sessionStatus(owner)).toBe('unpersisted');
      const markerWrite = residual === 'R2-a' ? runtime.markerFile.hold('write') : undefined;
      const mainDelete = runtime.rawStorage.hold('delete', key);
      void runtime.host.endSession(owner);
      await tick();
      // Verify the operation reached its physical boundary before simulating process death.
      if (residual === 'R2-a') expect(runtime.observations.file).toContainEqual({ op: 'write', value: 'signed-out-v1' });
      else expect(runtime.observations.storage).toContainEqual(expect.objectContaining({ op: 'delete', key }));
      expect(decode(fixtures.markerBytes)).toBe(residual === 'R2-a' ? 'verified-v1' : 'signed-out-v1');
      expect(fixtures.rawStore.has(key)).toBe(true);
      // A killed process abandons the held native operation without changing its bytes.
      releaseOldOperation = () => { markerWrite?.reject('before'); mainDelete.reject('before'); };
    },
    async afterFirst() { releaseOldOperation(); await tick(); },
    async second(runtime) {
      const result = await hostReady(runtime);
      expect(result.state).toBe(residual === 'R2-a' ? 'signedIn' : 'signedOut');
      expect(runtime.observations.requests.filter(request => request.url === logout)).toHaveLength(residual === 'R2-a' ? 0 : 1);
      if (residual === 'R12') {
        expect(result.startupMarker).toBe('signed-out-v1');
        expect(fixtures.rawStore.size).toBe(0);
      }
    },
  }, {
    appState: 'background',
    hostFactory(create, deps) {
      return create({
        ...deps,
        newAuthClient(options) {
          const created = deps.newAuthClient(options);
          const subscribe = created.onAuthStateChange.bind(created);
          created.onAuthStateChange = listener => { client = created; return subscribe(listener); };
          return created;
        },
      });
    },
  });
});
