import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Session } from '@supabase/supabase-js';
import { assertNoOpenHolds, invalidGrant, nowSec, sessionJson, settle, tokenResponse } from './harness';
import { createAppStateSource, createRecordingTransport } from './host2Harness';
import { createTestHost } from './testHost';

const refreshGrant = (url: string) => new URL(url).searchParams.get('grant_type') === 'refresh_token';
const disposals: (() => void)[] = [];
const releases: (() => void)[] = [];

function coldSnapshot(f: ReturnType<typeof createTestHost>) {
  return { markerBytes: f.file.bytes(), map: new Map(f.native.map) };
}

async function adopted() {
  const initial = Promise.withResolvers<Session | null>();
  const f = createTestHost({
    appState: createAppStateSource('background'),
    wrapAuthClient(client) {
      const register = client.onAuthStateChange.bind(client);
      client.onAuthStateChange = cb => register((event, session) => {
        const result = cb(event, session);
        if (event === 'INITIAL_SESSION') initial.resolve(session);
        return result;
      });
      return client;
    },
  });
  disposals.push(f.host.dispose);
  await f.toSignedIn();
  await initial.promise;
  return { ...f, handle: f.host.ownerHandle()!, view: f.factory.options[0].storage };
}

function restart(snapshot: ReturnType<typeof coldSnapshot>, accepts = false) {
  const transport = createRecordingTransport();
  const fresh = createTestHost({
    markerBytes: snapshot.markerBytes,
    appState: createAppStateSource('background'),
    dataUrl: 'https://restart.example',
    publishableKey: 'test-key',
    fetch: transport.fetch,
  });
  disposals.push(fresh.host.dispose);
  for (const [key, value] of snapshot.map) fresh.native.map.set(key, value);
  fresh.factory.respond(refreshGrant, accepts ? tokenResponse : invalidGrant);
  fresh.factory.respond(url => new URL(url).pathname.endsWith('/logout'), () => Response.json({}));
  // Let the first explicit host read reach Auth before the bridge's eager INITIAL_SESSION read.
  // The SDK was already initialized for adoption. The held bridge read still runs on release.
  const release = Promise.withResolvers<void>();
  releases.push(() => release.resolve());
  const unsubscribe = fresh.host.subscribe(() => {
    if (fresh.host.snapshot().state !== 'signedIn') return;
    unsubscribe();
    const view = fresh.factory.options.at(-1)!.storage;
    const read = view.getItem.bind(view);
    jest.spyOn(view, 'getItem').mockImplementationOnce(async key => {
      await release.promise;
      return read(key);
    });
  });
  fresh.host.start();
  return { ...fresh, transport, release: () => release.resolve() };
}

async function primePreservedRefusal(f: Awaited<ReturnType<typeof adopted>>) {
  const expiry = nowSec() + 15;
  await f.raw.setItem(f.storageKey, sessionJson({ expires_at: expiry }));
  f.factory.respond(refreshGrant, invalidGrant);
  await expect(f.host.readSession(f.handle, 'derive')).resolves.toMatchObject({ kind: 'session', userId: 'u1' });
  expect(f.factory.requests).toHaveLength(1);
  // Advance only the SDK clock. The refusal is still in its 60-second cooldown.
  jest.setSystemTime((expiry + 1) * 1000);
}

async function saveThenReject(f: Awaited<ReturnType<typeof adopted>>) {
  f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey + '.chunk.0.0');
  await f.view.setItem(f.storageKey, sessionJson({ access_token: 'committed-at', refresh_token: 'committed-rt' }));
  expect(f.host.sessionStatus(f.handle)).toBe('unpersisted');
  expect(JSON.parse((await f.raw.getItem(f.storageKey))!).access_token).toBe('committed-at');
}

describe('coldStart', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: 1_800_000_000_000, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  });

  afterEach(async () => {
    try {
      for (const release of releases.splice(0).reverse()) release();
      for (const dispose of disposals.splice(0).reverse()) dispose();
      assertNoOpenHolds();
      await settle();
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it.each([
    ['E15_markerLandedCleanupFailed', 'ordinary'],
    ['E15_HG38_markerLanded', 'failedSave'],
  ] as const)('%s', async (_id, mode) => {
    const f = await adopted();
    if (mode === 'ordinary') await primePreservedRefusal(f);
    else await saveThenReject(f);
    f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    await expect(f.host.endSession(f.handle)).resolves.toBe('ended');
    await f.marker.idle();
    await settle();
    expect(f.host.snapshot().outcome).toMatchObject({ kind: 'ended', result: 'incomplete' });
    const snapshot = coldSnapshot(f);
    expect(snapshot.markerBytes).toBe('signed-out-v1');
    expect(snapshot.map.has(f.storageKey)).toBe(true);
    const fresh = restart(snapshot);
    await expect(fresh.subs.next(s => s.state === 'signedOut')).resolves.toMatchObject({ startupMarker: 'signed-out-v1' });
    expect(fresh.host.ownerHandle()).toBeNull();
    fresh.assertClean();
  });

  it.each([
    ['E15_markerPendingStillRefuses', false, true],
    ['E15_R14a_accepts', true, true],
    ['E15_HG76_uncutRefuses', false, false],
    ['E15_HG76_uncutAccepts', true, false],
  ] as const)('%s', async (_id, accepts, markerHeld) => {
    const f = await adopted();
    await primePreservedRefusal(f);
    const hold = markerHeld ? f.file.holdNext('write') : undefined;
    if (hold) releases.push(hold.release);
    let cut: ReturnType<typeof coldSnapshot> | undefined;
    f.host.subscribe(() => {
      if (!cut && f.host.snapshot().state === 'signedOut') cut = coldSnapshot(f);
    });
    const ending = f.host.endSession(f.handle);
    if (hold) await hold.arrived;
    await expect(Promise.race([ending, settle().then(() => 'still pending')])).resolves.toBe('ended');
    expect(f.factory.requests).toHaveLength(1);
    expect(cut?.markerBytes).toBe('verified-v1');
    expect(cut?.map.has(f.storageKey)).toBe(true);
    const fresh = restart(cut!, accepts);
    await fresh.subs.next(s => s.state === 'signedIn');
    const handle = fresh.host.ownerHandle()!;
    expect(handle).not.toBeNull();
    expect(fresh.factory.requests).toEqual([]);
    const observed = await fresh.host.readSession(handle, 'derive');
    if (accepts) expect(observed).toMatchObject({ kind: 'session', userId: 'u1', accessToken: 'at-2' });
    else {
      expect(observed).toMatchObject({ kind: 'ended', cause: 'refused' });
      await expect(fresh.host.endSession(handle)).resolves.toBe('ended');
    }
    fresh.release();
    expect(fresh.factory.requests.filter(request => refreshGrant(request.url))).toHaveLength(1);
    expect(fresh.transport.calls).toEqual([]);
    hold?.release();
  });

  it('E15_HG38_beforeDurableEnd', async () => {
    const f = await adopted();
    await saveThenReject(f);
    let cut: ReturnType<typeof coldSnapshot> | undefined;
    f.host.subscribe(() => {
      if (!cut && f.host.snapshot().state === 'signedOut') cut = coldSnapshot(f);
    });
    await expect(f.host.endSession(f.handle)).resolves.toBe('ended');
    expect(cut?.markerBytes).toBe('verified-v1');
    const fresh = restart(cut!);
    await fresh.subs.next(s => s.state === 'signedIn');
    await expect(fresh.host.readSession(fresh.host.ownerHandle()!, 'derive')).resolves.toMatchObject({
      kind: 'session', userId: 'u1', accessToken: 'committed-at',
    });
    fresh.release();
    expect(fresh.factory.requests).toEqual([]);
  });
});
