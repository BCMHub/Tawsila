import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { AuthClientInstance, ClientRecord } from '../../../features/auth/host/state';
import { assertNoOpenHolds, sessionJson, settle, spyOnView, STORAGE_KEY } from './harness';
import { createTestHost } from './testHost';

const TAG = { kind: 'signout', run: 'run' };
const KEYS = [STORAGE_KEY, STORAGE_KEY + '-user', STORAGE_KEY + '-code-verifier', STORAGE_KEY + '-flows-code-verifier'];
const CLEANUP_CALLS = [
  ...KEYS.map(key => ({ op: 'removeItem', key })),
  ...KEYS.map(key => ({ op: 'getItem', key })),
];

describe('disposal', () => {
  afterEach(assertNoOpenHolds);

  it('PG15_provisional', async () => {
    for (const disposes of [false, true]) {
      const retired = jest.fn<(r: ClientRecord) => void>();
      const adopted = jest.fn();
      const lost = jest.fn();
      const f = createTestHost({ markerBytes: 'verified-v1', lifecycle: { adopted, retired } });
      const bytes = sessionJson();
      await f.raw.setItem(STORAGE_KEY, bytes);
      f.host.onOwnershipLost(lost);

      const construct = f.deps.newAuthClient;
      const arrived = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let initialize!: ReturnType<AuthClientInstance['initialize']>;
      let spy!: ReturnType<typeof spyOnView>;
      jest.spyOn(f.deps, 'newAuthClient').mockImplementationOnce(options => {
        spy = spyOnView(options.storage);
        const client = construct(options);
        const run = client.initialize.bind(client);
        jest.spyOn(client, 'initialize').mockImplementationOnce(() => {
          initialize = release.promise.then(run);
          arrived.resolve();
          return initialize;
        });
        return client;
      });

      f.host.start();
      await arrived.promise;
      const before = f.host.snapshot();
      const mark = f.probe.mark();
      try {
        if (disposes) {
          f.host.dispose();
          expect(retired).toHaveBeenCalledTimes(1);
          expect(retired.mock.calls[0][0].retired).toBe(true);
          expect(f.host.ownerHandle()).toBeNull();
        }
      } finally {
        release.resolve();
      }
      await initialize;

      if (disposes) {
        await settle();
        expect(spy.calls).toContainEqual({ op: 'getItem', key: STORAGE_KEY, value: null });
        expect(f.probe.since(mark)).toEqual([]);
        expect(f.host.snapshot()).toBe(before);
        expect(f.host.ownerHandle()).toBeNull();
        expect(adopted).not.toHaveBeenCalled();
        expect(lost).not.toHaveBeenCalled();
      } else {
        await f.subs.next(snapshot => snapshot.state === 'signedIn');
        expect(spy.calls).toContainEqual({ op: 'getItem', key: STORAGE_KEY, value: bytes });
        expect(f.probe.since(mark)).toEqual([expect.objectContaining({ op: 'getItem', key: STORAGE_KEY })]);
        expect(f.host.ownerHandle()).not.toBeNull();
        expect(adopted).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('PG15_adoptedOwner', async () => {
    const adopted = jest.fn<(r: ClientRecord) => void>();
    const retired = jest.fn();
    const lost = jest.fn();
    const f = createTestHost({ lifecycle: { adopted, retired } });
    await f.toSignedIn();
    const record = adopted.mock.calls[0][0];
    f.host.onOwnershipLost(lost);
    const handle = f.host.ownerHandle();
    expect(f.host.isOwner(handle)).toBe(true);

    const liveMark = f.probe.mark();
    expect((await record.client.getSession()).data.session?.access_token).toBe('at-1');
    expect(f.probe.since(liveMark)).toEqual([expect.objectContaining({ op: 'getItem', key: STORAGE_KEY })]);
    const before = f.host.snapshot();
    f.host.dispose();
    expect(retired).toHaveBeenCalledTimes(1);
    expect(retired).toHaveBeenCalledWith(record);
    expect(f.host.ownerHandle()).toBeNull();
    expect(f.host.isOwner(handle)).toBe(false);
    expect(lost).not.toHaveBeenCalled();
    expect(f.host.snapshot()).toBe(before);

    const deadMark = f.probe.mark();
    await expect(record.client.getSession()).resolves.toEqual({ data: { session: null }, error: null });
    expect(f.probe.since(deadMark)).toEqual([]);
  });

  it('PG15_unretiredLeaving', async () => {
    for (const disposes of [false, true]) {
      const adopted = jest.fn<(r: ClientRecord) => void>();
      const retired = jest.fn();
      const f = createTestHost({ lifecycle: { adopted, retired } });
      const ticket = await f.toSigningOut();
      const record = adopted.mock.calls[0][0];
      f.factory.respond((url, method) => method === 'POST' && url.endsWith('/logout?scope=local'),
        () => new Response(null, { status: 204 }));
      expect(retired).not.toHaveBeenCalled();
      const before = f.host.snapshot();
      if (disposes) {
        f.host.dispose();
        expect(retired).toHaveBeenCalledTimes(1);
        expect(retired).toHaveBeenCalledWith(record);
      }

      const mark = f.probe.mark();
      expect((await ticket.client.signOut({ scope: 'local' })).error).toBeNull();
      if (disposes) {
        expect(f.probe.since(mark)).toEqual([]);
        const refused = f.host.finishSignOut(ticket);
        expect(refused.seq).toBe(0);
        await expect(refused.result).resolves.toBe('incomplete');
        expect(f.host.snapshot()).toBe(before);
        expect(f.probe.since(mark)).toEqual([]);
      } else {
        expect(f.probe.since(mark).filter(({ op }) => op === 'removeItem')).toHaveLength(4);
        await expect(f.host.finishSignOut(ticket).result).resolves.toBe('clean');
        f.assertClean();
      }
    }
  });

  it('T11_timers', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const held = f.native.hold(({ op, key }) => op === 'delete' && key === STORAGE_KEY);
    const before = f.clock.pending();
    const finish = f.host.finishSignOut(ticket);
    await held.arrived;
    const retry = f.host.cleanup(TAG);
    const armed = f.clock.pending();
    try {
      expect(armed - before).toBe(2);
      f.host.dispose();
      expect(armed - f.clock.pending()).toBe(armed - before);
    } finally {
      held.release();
    }
    await expect(Promise.all([finish.result, retry.result])).resolves.toEqual(['incomplete', 'incomplete']);
  });

  it('G110_multiCallAndQueued', async () => {
    for (const disposes of [false, true]) {
      const f = createTestHost();
      const ticket = await f.toSigningOut();
      const subscriber = jest.fn();
      const lost = jest.fn();
      f.host.subscribe(subscriber);
      f.host.onOwnershipLost(lost);
      const markerHold = f.file.holdNext('write');
      const write = f.marker.write('signed-out-v1');
      const idle = f.marker.idle();
      await markerHold.arrived;

      const firstDelete = f.native.hold(({ op, key }) => op === 'delete' && key === STORAGE_KEY);
      const runMark = f.probe.mark();
      const first = f.host.finishSignOut(ticket);
      await firstDelete.arrived;
      const second = f.host.cleanup(TAG);
      const afterFirst = f.probe.mark();
      const before = f.host.snapshot();
      const rounds = f.subs.rounds.length;
      const notified = subscriber.mock.calls.length;
      const firstSettled = jest.fn();
      const secondSettled = jest.fn();
      const markerIdle = jest.fn();
      const results = Promise.all([first.result, second.result]);
      void first.result.then(firstSettled);
      void second.result.then(secondSettled);
      void idle.then(markerIdle);
      try {
        if (disposes) f.host.dispose();
        await settle();
        expect(f.probe.since(runMark)).toEqual([expect.objectContaining(CLEANUP_CALLS[0])]);
        expect(firstSettled).not.toHaveBeenCalled();
        expect(secondSettled).not.toHaveBeenCalled();
        expect(markerIdle).not.toHaveBeenCalled();
      } finally {
        firstDelete.release();
        markerHold.release();
      }

      const verdicts = await results;
      await Promise.all([write, idle]);
      expect(f.file.bytes()).toBe('signed-out-v1');
      if (disposes) {
        expect(f.probe.since(afterFirst)).toEqual([]);
        expect(verdicts).toEqual(['incomplete', 'incomplete']);
        expect(f.host.snapshot()).toBe(before);
        expect(f.subs.rounds).toHaveLength(rounds);
        expect(subscriber).toHaveBeenCalledTimes(notified);
        expect(lost).not.toHaveBeenCalled();
      } else {
        expect(verdicts).toEqual(['clean', 'clean']);
        expect(f.probe.since(runMark).map(({ op, key }) => ({ op, key }))).toEqual([...CLEANUP_CALLS, ...CLEANUP_CALLS]);
        expect(subscriber.mock.calls.length).toBeGreaterThan(notified);
        f.assertClean();
      }
    }
  });

  it('G110_finishDrain', async () => {
    for (const disposes of [false, true]) {
      const f = createTestHost();
      const ticket = await f.toSigningOut();
      const held = f.native.hold(({ op, key }) => op === 'set' && key.startsWith(STORAGE_KEY + '.chunk.'));
      const bytes = sessionJson({ access_token: 'forwarded-write' });
      const write = f.factory.options[0].storage.setItem(STORAGE_KEY, bytes);
      await held.arrived;
      const mark = f.probe.mark();
      const request = f.host.finishSignOut(ticket);
      const published = f.host.snapshot();
      const completed = jest.fn();
      void request.result.then(completed);
      try {
        if (disposes) f.host.dispose();
        await settle();
        expect(completed).not.toHaveBeenCalled();
        if (disposes) expect(f.probe.since(mark)).toEqual([]);
      } finally {
        held.release();
      }
      await write;

      if (disposes) {
        await expect(request.result).resolves.toBe('incomplete');
        expect(f.probe.since(mark)).toEqual([]);
        expect(f.host.snapshot()).toBe(published);
        expect(await f.raw.getItem(STORAGE_KEY)).toBe(bytes);
      } else {
        await expect(request.result).resolves.toBe('clean');
        expect(f.probe.since(mark).map(({ op, key }) => ({ op, key }))).toEqual(CLEANUP_CALLS);
        f.assertClean();
      }
    }
  });

  it('G115_pinnedMarker', async () => {
    for (const [markerBytes, disposes] of [
      ['signed-out-v1', false], ['signed-out-v1', true],
      ['verified-v1', false], ['verified-v1', true],
    ] as const) {
      const f = createTestHost({ markerBytes });
      const pinned = f.subs.next(snapshot => snapshot.startupMarker === markerBytes);
      f.host.subscribe(() => {
        if (disposes && f.host.snapshot().startupMarker === markerBytes) f.host.dispose();
      });

      f.host.start();
      const round = await pinned;
      expect(round.state).toBe('starting');
      expect(round.outcome?.data?.startupMarker).toBe(markerBytes);
      if (disposes) {
        await f.marker.idle();
        await settle();
        expect(f.probe.log).toEqual([]);
        expect(f.native.log).toEqual([]);
        expect(f.file.calls).toEqual({ getFile: 1, text: 1, write: 0, exists: 0 });
        expect(f.subs.rounds).toHaveLength(2);
        expect(f.host.snapshot()).toBe(round);
      } else {
        await f.subs.next(snapshot => snapshot.state === 'signedOut');
        const preRead = markerBytes === 'verified-v1' ? [{ op: 'getItem', key: STORAGE_KEY }] : [];
        expect(f.probe.log.map(({ op, key }) => ({ op, key }))).toEqual([
          ...preRead, { op: 'getItem', key: STORAGE_KEY }, ...CLEANUP_CALLS,
        ]);
      }
    }
  });
});
