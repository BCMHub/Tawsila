import { expect, jest, test } from '@jest/globals';
import {
  createSignOutFixtures, signOutBaseUrl, signOutSessionKey, signOutUserId, withSignOutRuntimes,
} from './signOutHarness';

test('H1_destroyedRuntimeIsInertAndNextRuntimeReadsDurableState', async () => {
  const fixtures = createSignOutFixtures();
  const pendingRide = 'CODE1234';
  const pendingSeat = {
    rideId: 'fixture-ride', clientRequestId: 'fixture-request', seats: 1, pickupText: '', message: '',
  };
  let firstReact: unknown;
  let firstHost: unknown;
  let storedSession: string | undefined;
  let releaseLateWork: () => Promise<void>;
  let deadlineHandle: unknown;
  let activations = 0;

  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      firstReact = runtime.React;
      firstHost = runtime.host;
      await runtime.seedSignedIn();
      storedSession = fixtures.rawStore.get(signOutSessionKey);
      expect(storedSession).toBeDefined();

      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      const owner = runtime.host.ownerHandle();
      expect(owner).not.toBeNull();
      if (!owner) throw Error('Fixture owner was lost');
      await runtime.ui.waitFor(() => expect(runtime.observations.requests).toContainEqual(expect.objectContaining({
        method: 'POST', url: `${signOutBaseUrl}/rest/v1/rpc/list_rides`,
      })));
      expect(runtime.observations.listeners).toContainEqual(expect.objectContaining({ source: 'appState', action: 'add' }));

      runtime.pendingRide.storePendingSharedRide(pendingRide);
      runtime.pendingSeat.savePendingAttempt(pendingSeat, { userId: signOutUserId, accessToken: 'at-1' });
      expect(runtime.pendingSeat.listPendingAttempts(signOutUserId)).toHaveLength(1);

      const markerRead = runtime.markerFile.hold('text');
      const work = runtime.marker.readAfterWrites().then(async () => {
        if (!runtime.isAlive()) return;
        await runtime.secureStorage.setItem(signOutSessionKey + '-user', JSON.stringify({ late: true }));
        runtime.host.snapshot();
        await runtime.reload();
      });
      const url = `${signOutBaseUrl}/rest/v1/rpc/teardown_probe`;
      const response = runtime.transport.hold('POST', url);
      const request = Promise.resolve(runtime.host.dataClient(owner).rpc('teardown_probe'));
      await Promise.all([markerRead.arrived, response.arrived]);
      releaseLateWork = async () => {
        markerRead.release();
        response.release(Response.json({}));
        await Promise.all([work, request]);
      };

      runtime.host.onEvent(event => { if (event.kind === 'appActive') activations += 1; });
      await runtime.ui.act(async () => {
        await runtime.emitAppState('active');
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(activations).toBe(1);
      expect(runtime.observations.timers).toContainEqual(expect.objectContaining({ kind: 'interval', action: 'add' }));
      deadlineHandle = runtime.host.clock.setTimeout(() => { void runtime.reload(); }, 60_000);
      expect(runtime.observations.timers).toContainEqual(expect.objectContaining({ handle: deadlineHandle, action: 'add' }));
    },
    async afterFirst(runtime) {
      const before = runtime.activity();
      await releaseLateWork();
      await runtime.ui.act(async () => {
        await jest.advanceTimersByTimeAsync(61_000);
        await runtime.emitAppState('background');
        await runtime.emitAppState('active');
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(runtime.activity()).toEqual(before);
      expect(activations).toBe(1);
      expect(runtime.host.ownerHandle()).toBeNull();
      expect(runtime.observations.listeners).toContainEqual(expect.objectContaining({ source: 'appState', action: 'remove' }));
      expect(runtime.observations.timers).toContainEqual(expect.objectContaining({ handle: deadlineHandle, action: 'clear' }));
      expect(runtime.pendingTimers()).toEqual([]);
    },
    async second(runtime) {
      expect(runtime.React).not.toBe(firstReact);
      expect(runtime.host).not.toBe(firstHost);
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      expect(runtime.pendingSeat.listPendingAttempts(signOutUserId)).toEqual([]);
      expect(fixtures.rawStore.get(signOutSessionKey)).toBe(storedSession);
      expect(await runtime.marker.readAfterWrites()).toBe('verified-v1');
      expect(await runtime.secureStorage.getItem(signOutSessionKey)).toContain(signOutUserId);

      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      expect(runtime.host.ownerHandle()).not.toBeNull();
    },
  });
});
