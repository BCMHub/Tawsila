import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { AuthHost } from '../../../features/auth/host';
import type { Snapshot } from '../../../features/auth/host/state';
import { assertNoOpenHolds, STORAGE_KEY } from './harness';
import { createTestHost } from './testHost';

const INPUT = { id: 'run', kind: 'signout', phase: 'requested' };
const TAG = { kind: 'signout', run: 'run' };

function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('reentry', () => {
  afterEach(assertNoOpenHolds);

  it('T10_signOutAcceptance', async () => {
    const order: string[] = [];
    const f = createTestHost({ lifecycle: { signOutAccepted: () => { order.push('accepted'); } } });
    const { host } = f;
    await f.toSignedIn();
    const old = host.ownerHandle();
    expect(old).not.toBeNull();
    expect(host.isOwner(old)).toBe(true);
    const mark = f.probe.mark();
    const seen: unknown[] = [];
    host.onOwnershipLost(handle => {
      order.push('first loss');
      seen.push(
        handle, host.isOwner(old), host.ownerHandle(),
        host.beginSignOut(INPUT),
        thrownBy(() => host.postOutcome({ ...INPUT, id: 'nested' })),
        thrownBy(() => host.cleanup(TAG)),
      );
      throw new Error('test: ownership listener');
    });
    host.onOwnershipLost(() => { order.push('second loss'); });
    const notified = jest.fn(() => {
      order.push('subscriber');
      return host.snapshot();
    });
    host.subscribe(notified);

    const ticket = host.beginSignOut(INPUT)!;
    expect(ticket).not.toBeNull();
    expect(seen).toEqual([
      old, false, null, null, new TypeError('postOutcome refused'), new TypeError('cleanup refused'),
    ]);
    expect(seen[0]).toBe(old);
    expect(seen[4]).toBeInstanceOf(TypeError);
    expect(seen[5]).toBeInstanceOf(TypeError);
    expect(order).toEqual(['accepted', 'first loss', 'second loss', 'subscriber']);
    expect(notified).toHaveBeenCalledTimes(1);
    expect(notified.mock.results[0]).toMatchObject({
      value: { state: 'signingOut', outcome: { id: 'run', phase: 'requested' } },
    });
    expect(f.probe.since(mark)).toEqual([]);

    host.postOutcome({ ...INPUT, phase: 'after-loss' });
    expect(host.snapshot().outcome).toMatchObject({ id: 'run', phase: 'after-loss' });
    const finish = host.finishSignOut(ticket);
    const retry = host.cleanup(TAG);
    expect(retry.seq).toBeGreaterThan(finish.seq);
    await expect(Promise.all([finish.result, retry.result])).resolves.toEqual(['clean', 'clean']);
  });

  it('G97_subscriberIsolation', async () => {
    const f = createTestHost();
    const { host } = f;
    await f.toSignedIn();
    const first = jest.fn(() => { throw new Error('test: subscriber'); });
    const second = jest.fn(() => host.snapshot());
    host.subscribe(first);
    host.subscribe(second);

    const ticket = host.beginSignOut(INPUT)!;
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.results[0]?.value).toBe(host.snapshot());
    expect(host.snapshot()).toMatchObject({ state: 'signingOut', outcome: { id: 'run' } });
    expect(ticket).not.toBeNull();
    expect(host.failedSince(ticket, 'read')).toBe(false);
    f.native.rejectNext(({ op, key }) => op === 'get' && key === STORAGE_KEY);
    await ticket.client.getSession();
    expect(host.failedSince(ticket, 'read')).toBe(true);
    await expect(host.finishSignOut(ticket).result).resolves.toBe('clean');
    f.assertClean();
  });

  it('T16_T18_restartDeferral', async () => {
    const f = createTestHost({ markerBytes: 'verified-v1' });
    const { host } = f;
    const typed: { restart(): void | Promise<void> } = host;
    f.file.failText(1);
    const seen: [string, string, string | undefined][] = [];
    let requested = false;
    let retry: ReturnType<typeof typed.restart>;
    let timersDuringFailedRound: [number, number] | undefined;
    host.subscribe(() => {
      const snapshot = host.snapshot();
      seen.push(['first', snapshot.state, snapshot.outcome?.id]);
      if (snapshot.state !== 'startFailed' || requested) return;
      requested = true;
      const before = f.clock.pending();
      retry = typed.restart();
      timersDuringFailedRound = [before, f.clock.pending()];
    });
    host.subscribe(() => {
      const snapshot = host.snapshot();
      seen.push(['second', snapshot.state, snapshot.outcome?.id]);
    });
    const failed = f.subs.next(snapshot => snapshot.state === 'startFailed');

    host.start();
    const firstFailure = await failed;
    expect(retry!).toBeInstanceOf(Promise);
    expect(timersDuringFailedRound).toEqual([0, 0]);
    const firstId = firstFailure.outcome?.id;
    const nextId = f.subs.rounds.find(round => round.outcome?.data?.predecessor === firstId)?.outcome?.id;
    expect(nextId).toEqual(expect.any(String));
    expect(nextId).not.toBe(firstId);
    const failedRound = seen.findIndex(([subscriber, state]) => subscriber === 'first' && state === 'startFailed');
    expect(seen.slice(failedRound, failedRound + 4)).toEqual([
      ['first', 'startFailed', firstId], ['second', 'startFailed', firstId],
      ['first', 'starting', nextId], ['second', 'starting', nextId],
    ]);
    await retry!;
    expect(host.snapshot().state).toBe('signedOut');
  });

  it('T18_beginSignOutInRound', async () => {
    const f = createTestHost();
    const { host } = f;
    const lost = jest.fn();
    const attempt = jest.fn(() => host.beginSignOut(INPUT));
    const owners: ReturnType<typeof host.ownerHandle>[] = [];
    host.onOwnershipLost(lost);
    host.subscribe(() => {
      if (host.snapshot().state !== 'signedIn') return;
      owners.push(host.ownerHandle());
      attempt();
    });
    host.subscribe(() => {
      if (host.snapshot().state === 'signedIn') owners.push(host.ownerHandle());
    });

    await f.toSignedIn();
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(attempt.mock.results[0]).toMatchObject({ type: 'return', value: null });
    expect(owners).toHaveLength(2);
    expect(owners[0]).not.toBeNull();
    expect(owners[1]).toBe(owners[0]);
    expect(host.ownerHandle()).toBe(owners[0]);
    expect(lost).not.toHaveBeenCalled();

    expect(attempt()).not.toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(host.snapshot().state).toBe('signingOut');
  });

  it('T18_proxyOutcome', async () => {
    const f = createTestHost();
    const { host } = f;
    await f.toSignedIn();
    const before = host.snapshot();
    const owner = host.ownerHandle();
    const mark = f.probe.mark();
    const pending = f.clock.pending();
    const roundCount = f.subs.rounds.length;
    const nested = jest.fn(() => ({
      begin: host.beginSignOut(INPUT),
      cleanup: thrownBy(() => host.cleanup(TAG)),
      snapshot: host.snapshot(),
    }));
    const invalid = new Proxy({ ...INPUT, phase: 0 }, {
      ownKeys(target) {
        nested();
        return Reflect.ownKeys(target);
      },
    });

    expect(host.beginSignOut(invalid)).toBeNull();
    expect(nested).toHaveBeenCalledTimes(1);
    const observed = nested.mock.results[0];
    const during = observed?.type === 'return' ? observed.value : undefined;
    expect(during).toMatchObject({ begin: null, cleanup: new TypeError('cleanup refused') });
    expect(during?.cleanup).toBeInstanceOf(TypeError);
    expect(during?.snapshot).toBe(before);
    expect(host.snapshot()).toBe(before);
    expect(host.ownerHandle()).toBe(owner);
    expect(f.subs.rounds).toHaveLength(roundCount);
    expect(f.clock.pending()).toBe(pending);
    expect(f.probe.since(mark)).toEqual([]);

    const ticket = host.beginSignOut(INPUT)!;
    expect(ticket).not.toBeNull();
    const finish = host.finishSignOut(ticket);
    const retry = host.cleanup(TAG);
    expect(retry.seq).toBeGreaterThan(finish.seq);
    await expect(Promise.all([finish.result, retry.result])).resolves.toEqual(['clean', 'clean']);
  });

  it.each([
    ['T18_accessorKind', 'kind'],
    ['T18_accessorRun', 'run'],
  ] as const)('%s', async (_id, key) => {
    const f = createTestHost();
    const { host } = f;
    const ticket = await f.toSigningOut();
    const finish = host.finishSignOut(ticket);
    await expect(finish.result).resolves.toBe('clean');
    const get = jest.fn(() => TAG[key]);
    const tag = Object.defineProperty({ ...TAG }, key, { get });
    const before = host.snapshot();
    const pending = f.clock.pending();
    const mark = f.probe.mark();

    expect(() => host.cleanup(tag)).toThrow(new TypeError('cleanup refused'));
    expect(get).not.toHaveBeenCalled();
    expect(host.snapshot()).toBe(before);
    expect(f.clock.pending()).toBe(pending);
    expect(f.probe.since(mark)).toEqual([]);

    const retry = host.cleanup(TAG);
    expect(retry.seq).toBe(finish.seq + 1);
    await expect(retry.result).resolves.toBe('clean');
    expect(host.snapshot().outcome?.request?.seq).toBe(retry.seq);
  });

  it('T18_finishAccessorTag', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const get = jest.fn(() => 'foreign');
    const tag = { kind: 'signout', get run() { return get(); } };

    const request = f.host.finishSignOut(ticket, tag);
    expect(request.tag).toEqual(TAG);
    expect(request.tag).not.toBe(tag);
    expect(Object.isFrozen(request.tag)).toBe(true);
    expect(get).not.toHaveBeenCalled();
    await expect(request.result).resolves.toBe('clean');
    expect(f.host.snapshot().outcome).toMatchObject({
      id: 'run', request: { seq: request.seq, tag: TAG }, result: 'clean',
    });
    f.assertClean();
  });

  it('T19_deferredDispose', async () => {
    const retired = jest.fn();
    const f = createTestHost({ lifecycle: { retired } });
    const { host } = f;
    type Observation = { snapshot: Snapshot; owner: ReturnType<AuthHost['ownerHandle']>; retired: number };
    const seen: Observation[] = [];
    const capture = () => {
      seen.push({ snapshot: host.snapshot(), owner: host.ownerHandle(), retired: retired.mock.calls.length });
    };
    host.subscribe(() => {
      if (host.snapshot().state !== 'signedIn') return;
      capture();
      host.dispose();
      capture();
    });
    host.subscribe(() => {
      if (host.snapshot().state === 'signedIn') capture();
    });

    await f.toSignedIn();
    expect(seen).toHaveLength(3);
    const { owner, snapshot } = seen[0];
    expect(owner).not.toBeNull();
    expect(seen[1].owner).toBe(owner);
    expect(seen[2].owner).toBe(owner);
    expect(seen[1].snapshot).toBe(snapshot);
    expect(seen[2].snapshot).toBe(snapshot);
    expect(seen.map(observation => observation.retired)).toEqual([0, 0, 0]);
    expect(snapshot.state).toBe('signedIn');
    expect(retired).toHaveBeenCalledTimes(1);
    expect(host.snapshot()).toBe(snapshot);
    expect(host.ownerHandle()).toBeNull();
    expect(host.isOwner(owner)).toBe(false);
  });
});
