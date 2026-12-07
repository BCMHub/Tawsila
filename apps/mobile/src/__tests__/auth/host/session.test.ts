import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import type { AuthHost, HostEvent } from '../../../features/auth/host';
import { createCleanupQueue } from '../../../features/auth/host/cleanup';
import { createClients } from '../../../features/auth/host/clients';
import { createSession } from '../../../features/auth/host/session';
import { createHostCore, type AuthClientInstance, type Handle, type StorageView } from '../../../features/auth/host/state';
import { newRecord, retireLive } from '../../../features/auth/host/views';
import {
  assertNoOpenHolds, expiredAt, inRefreshMargin, invalidGrant, sessionJson, settle, spyOnView, tokenResponse,
} from './harness';
import { createAppStateSource, createRecordingTransport, sdkInternals } from './host2Harness';
import { createTestHost } from './testHost';

const refreshGrant = (url: string) => new URL(url).searchParams.get('grant_type') === 'refresh_token';
const deadline = 15_000;
const signOut = { id: 'run', kind: 'signout', phase: 'requested' };
const target = 'https://session.example/rest/v1/items';
const token = { userId: 'u1', email: null, accessToken: 'at-1' };
const disposals: (() => void)[] = [];
const releases: (() => void)[] = [];

function fixture() {
  const initial = Promise.withResolvers<Session | null>();
  const appState = createAppStateSource('background');
  const transport = createRecordingTransport();
  const bridge: ((event: AuthChangeEvent, session: Session | null) => void)[] = [];
  const sdks: AuthClientInstance[] = [];
  const f = createTestHost({
    appState,
    dataUrl: 'https://session.example',
    publishableKey: 'test-key',
    fetch: transport.fetch,
    wrapAuthClient(client) {
      sdks.push(client);
      const register = client.onAuthStateChange.bind(client);
      client.onAuthStateChange = callback => {
        bridge.push(callback);
        return register((event, session) => {
          const result = callback(event, session);
          if (event === 'INITIAL_SESSION') initial.resolve(session);
          return result;
        });
      };
      return client;
    },
  });
  disposals.push(f.host.dispose);
  const expires = (Math.floor(Date.now() / 1000) + 3600) * 1000;
  return {
    ...f, appState, transport,
    async adopt(phase: 'valid' | 'expired' | 'ticker' = 'valid') {
      await f.toSignedIn();
      const session = (await initial.promise)!;
      if (phase !== 'valid') jest.setSystemTime(expires + (phase === 'expired' ? 1000 : -95_000));
      return {
        handle: f.host.ownerHandle()!,
        client: sdks[0],
        view: f.factory.options[0].storage,
        authEvent(event: AuthChangeEvent = 'TOKEN_REFRESHED') { bridge[0](event, session); },
      };
    },
  };
}

function unit() {
  const f = createTestHost();
  disposals.push(f.host.dispose);
  const { clock, probe, storageKey, marker, factory } = f;
  const core = createHostCore({ clock: clock.clock, storageKey });
  const queue = createCleanupQueue({ core, raw: probe.adapter, storageKey, clock: clock.clock });
  core.onDispose(() => retireLive(core));
  core.onDispose(queue.onDispose);
  const clients = createClients({ core, appState: createAppStateSource('background') });
  const session = createSession({ core, clients, rawStorage: probe.adapter, storageKey, clock: clock.clock, queue, marker });
  clients.teardowns.push(session.teardown);
  disposals.push(core.dispose);
  const record = newRecord(core, probe.adapter, factory.newAuthClient);
  core.current = record;
  core.state = 'signedIn';
  const handle = core.makeOwner(record);
  return { ...f, core, session, record, handle, queue };
}

function seedRetryableEnd({ core }: ReturnType<typeof unit>) {
  const id = 'ended:unit';
  core.post({ kind: 'ended', canRetry: false, id, seq: ++core.nextSeq, notice: null });
  const seq = ++core.nextSeq;
  core.commitFallback({ seq, tag: { kind: 'ended' }, outcomeId: id });
  return { id, seq };
}

function track<T extends { release(): void }>(hold: T): T {
  releases.push(() => hold.release());
  return hold;
}

async function failSave(f: ReturnType<typeof fixture>, view: StorageView) {
  f.native.rejectNext(op => op.op === 'set');
  await view.setItem(f.storageKey, sessionJson());
}

function mainGet(f: ReturnType<typeof fixture>) {
  return f.native.hold(op => op.op === 'get' && op.key === f.storageKey);
}

function sdkReadWithReReadFault(f: ReturnType<typeof fixture>) {
  f.factory.respond(refreshGrant, () => {
    f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey);
    return invalidGrant();
  });
}

async function expireAfterControl(f: ReturnType<typeof fixture>, handle: Handle) {
  await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'session', ...token });
  await f.raw.setItem(f.storageKey, sessionJson({ expires_at: expiredAt() }));
}

async function readQueuedBehindFailedSave(host2: boolean) {
  const initial = Promise.withResolvers<void>();
  let sdk!: AuthClientInstance;
  const f = createTestHost({
    ...(host2 && { appState: createAppStateSource('background') }),
    wrapAuthClient(client) {
      sdk = client;
      const register = client.onAuthStateChange.bind(client);
      client.onAuthStateChange = callback => register((event, session) => {
        const result = callback(event, session);
        if (event === 'INITIAL_SESSION') initial.resolve();
        return result;
      });
      return client;
    },
  });
  disposals.push(f.host.dispose);
  await f.toSignedIn();
  if (host2) await initial.promise;
  const bytes = sessionJson({ expires_at: inRefreshMargin() });
  await f.raw.setItem(f.storageKey, bytes);
  f.factory.respond(refreshGrant, tokenResponse);
  const view = f.factory.options[0].storage;
  const spy = spyOnView(view);
  const hold = track(f.native.hold(op => op.op === 'set' && op.key.startsWith(f.storageKey + '.chunk.')));
  const save = view.setItem(f.storageKey, sessionJson());
  await hold.arrived;
  const mark = f.probe.mark();
  const read = sdk.getSession();
  await settle();
  expect(f.probe.since(mark)).toMatchObject([{ op: 'getItem', key: f.storageKey }]);
  expect(spy.calls).toEqual([]);
  hold.fail();
  await save;
  const result = await read;
  expect(spy.calls.find(call => call.op === 'getItem')).toMatchObject({ value: host2 ? null : bytes });
  expect(result.data.session?.access_token ?? null).toBe(host2 ? null : 'at-2');
  expect(f.factory.requests).toHaveLength(host2 ? 0 : 1);
  expect(f.probe.since(mark).filter(op => op.op === 'removeItem')).toEqual([]);
}

function watch(host: AuthHost) {
  const events: HostEvent[] = [];
  host.onEvent(event => { events.push(event); });
  return events;
}

async function drain() {
  await jest.advanceTimersByTimeAsync(0);
}

describe('session', () => {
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

  it('E1_unpersistedAtEntry', async () => {
    const f = unit();
    const read = jest.spyOn(f.record.client, 'getSession');
    await f.raw.setItem(f.storageKey, sessionJson());
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toMatchObject({ kind: 'session' });
    f.record.persistFailed = true;
    read.mockClear();
    const mark = f.probe.mark();
    await expect(f.session.readSession(f.handle, 'derive', { deadline: 71 })).resolves.toEqual({
      kind: 'unpersisted', deadline: 71,
    });
    expect(read).not.toHaveBeenCalled();
    expect(f.probe.since(mark)).toEqual([]);
    expect(f.clock.pending()).toBe(0);
  });

  it('E1_unpersistedDuringRead', async () => {
    const f = fixture();
    const { view, handle } = await f.adopt();
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'session' });
    const gate = spyOnView(view).gate(op => op.op === 'getItem' && op.key === f.storageKey);
    releases.push(gate.release);
    const result = f.host.readSession(handle, 'derive');
    await gate.settled;
    await failSave(f, view);
    gate.release();
    await expect(result).resolves.toEqual({ kind: 'unpersisted', deadline });
    expect(f.host.ownerHandle()).toBe(handle);
  });

  it.each([
    ['E1_thrown', () => Response.json(null), { kind: 'transient', reason: 'fault' }],
    ['E1_refused', invalidGrant, { kind: 'ended', cause: 'refused' }],
    ['E1_nonJson401', () => new Response('denied', { status: 401 }), { kind: 'ended', cause: 'refused' }],
    ['E1_malformed', () => {
      const response = { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600, user: {} };
      return Response.json(response);
    }, { kind: 'ended', cause: 'absent' }],
  ] as const)('%s', async (_id, reply, expected) => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expireAfterControl(f, handle);
    f.factory.respond(refreshGrant, reply);
    const orig = f.host.snapshot();
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ ...expected, deadline });
    expect(f.factory.requests).toHaveLength(1);
    expect(f.host.snapshot()).toBe(orig);
    expect(f.host.isOwner(handle)).toBe(true);
  });

  it('E1_nonJson401DeleteFault', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expireAfterControl(f, handle);
    f.factory.respond(refreshGrant, () => new Response('denied', { status: 401 }));
    f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'ended', cause: 'refused' });
    expect(await f.raw.getItem(f.storageKey)).not.toBeNull();
    expect(f.host.isOwner(handle)).toBe(true);
  });

  it('E1_emailAndAbsence', async () => {
    const f = unit();
    await f.raw.setItem(f.storageKey, sessionJson({ user: { id: 'u1', email: 42 } }));
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toEqual({
      kind: 'session', ...token, rev: 0, deadline,
    });
    await f.raw.setItem(f.storageKey, sessionJson({ user: { id: 'u1', email: 'rider@example.com' } }));
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toMatchObject({ email: 'rider@example.com' });
    await f.raw.removeItem(f.storageKey);
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toEqual({ kind: 'ended', cause: 'absent', deadline });
    expect(f.core.isOwner(f.handle)).toBe(true);
  });

  it('E1_validWins', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    const viewSpy = spyOnView(view);
    const gate = viewSpy.gate(op => op.op === 'getItem' && op.key === f.storageKey);
    releases.push(gate.release);
    f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    const reading = f.host.readSession(handle, 'derive');
    await gate.settled;
    await view.removeItem(f.storageKey);
    gate.release();
    await expect(reading).resolves.toMatchObject({ kind: 'session', ...token });
  });

  it.each([
    ['E1_HG2_cooldown', 'reject'],
    ['E1_HG80_sync', 'throw'],
    ['E1_HG31_expired', 'expired'],
    ['E1_HG31_valid', 'valid'],
    ['E1_HG31_absent', 'absent'],
  ] as const)('%s', async (_id, evidence) => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expireAfterControl(f, handle);
    sdkReadWithReReadFault(f);
    const first = f.probe.mark();
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'transient', reason: 'fault' });
    expect(f.probe.since(first).slice(0, 3).map(op => [op.op, op.key])).toEqual([
      ['getItem', f.storageKey], ['getItem', f.storageKey], ['getItem', f.storageKey],
    ]);
    expect(f.probe.since(first).filter(op => op.op === 'removeItem')).toEqual([]);
    expect(f.factory.requests).toHaveLength(1);

    if (evidence === 'absent') await f.raw.removeItem(f.storageKey);
    const mark = f.probe.mark();
    const rawGet = f.deps.rawStorage.getItem;
    const readsBeforeEvidence = evidence === 'absent' ? 1 : 2;
    const counted = (op: { op: string; key: string; seq: number }) =>
      op.op === 'getItem' && op.key === f.storageKey && op.seq === mark + readsBeforeEvidence + 1;
    if (evidence === 'throw') f.probe.throwSyncNext(counted);
    if (evidence === 'reject') {
      let gets = 0;
      f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey && ++gets === 3);
    }
    if (evidence === 'valid') {
      jest.spyOn(f.deps.rawStorage, 'getItem').mockImplementation(async key => {
        if (f.probe.mark() === mark + 2) await f.raw.setItem(key, sessionJson());
        return rawGet(key);
      });
    }
    const expected = evidence === 'expired' || evidence === 'absent'
      ? { kind: 'ended', cause: evidence === 'expired' ? 'refused' : 'absent' }
      : { kind: 'transient', reason: 'fault' };
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject(expected);
    expect(f.probe.since(mark).map(op => [op.op, op.key])).toEqual(
      Array.from({ length: readsBeforeEvidence + 1 }, () => ['getItem', f.storageKey]),
    );
    expect(f.factory.requests).toHaveLength(1);
    expect(f.host.isOwner(handle)).toBe(true);
  });

  it('E1_discard', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expireAfterControl(f, handle);
    const hold = f.factory.hold(refreshGrant);
    releases.push(() => hold.release(tokenResponse()));
    const result = f.host.readSession(handle, 'derive');
    await hold.arrived;
    await f.raw.removeItem(f.storageKey);
    hold.release(tokenResponse());
    await expect(result).resolves.toMatchObject({ kind: 'transient', reason: 'discard' });
    expect(f.host.isOwner(handle)).toBe(true);
  });

  it('E1_retryable503', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expireAfterControl(f, handle);
    f.factory.respond(refreshGrant, () => Response.json({ message: 'unavailable' }, { status: 503 }));
    const result = f.host.readSession(handle, 'derive');
    // The SDK exhausts backoff on platform time. The separate host clock stays at zero.
    await settle();
    await jest.advanceTimersByTimeAsync(30_000);
    await expect(result).resolves.toMatchObject({ kind: 'transient', reason: 'fault' });
    expect(f.factory.requests.length).toBeGreaterThan(1);
    expect(f.host.isOwner(handle)).toBe(true);
  });

  it.each([
    ['E2_HG29_spentBudget', 'spent', { kind: 'timeout', deadline: 0 }],
    ['E2_HG29_beforeSubmit', 'afterArm', { kind: 'timeout', deadline: 1 }],
    ['E2_startClockThrow', 'throwNow', { kind: 'transient', reason: 'fault', deadline: 0 }],
    ['E2_HG56_nanNow', 'nanNow', { kind: 'transient', reason: 'fault', deadline: 0 }],
    ['E2_startArmThrow', 'throwArm', { kind: 'transient', reason: 'fault', deadline }],
    ['E2_submitClockThrow', 'throwSubmit', { kind: 'transient', reason: 'fault', deadline }],
  ] as const)('%s', async (_id, mode, expected) => {
    const f = unit();
    const { clock } = f.clock;
    const sdk = jest.spyOn(f.record.client, 'getSession');
    if (mode === 'afterArm') jest.spyOn(clock, 'now').mockReturnValueOnce(0).mockReturnValueOnce(1);
    if (mode === 'throwNow') jest.spyOn(clock, 'now').mockImplementationOnce(() => { throw Error('clock'); });
    if (mode === 'nanNow') jest.spyOn(clock, 'now').mockReturnValueOnce(NaN);
    if (mode === 'throwArm') f.clock.throwOnNextSetTimeout();
    if (mode === 'throwSubmit') jest.spyOn(clock, 'now').mockReturnValueOnce(0).mockImplementationOnce(() => { throw Error('clock'); });
    const carried = mode === 'spent' ? 0 : mode === 'afterArm' ? 1 : undefined;
    await expect(f.session.readSession(f.handle, 'derive', { deadline: carried })).resolves.toEqual(expected);
    expect(sdk).not.toHaveBeenCalled();
    expect(f.clock.pending()).toBe(0);
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toMatchObject({ kind: 'ended', cause: 'absent' });
    expect(sdk).toHaveBeenCalledTimes(1);
    expect(f.clock.pending()).toBe(0);
  });

  it.each([
    ['E2_HG56_nanDeadline', { deadline: NaN }],
    ['E2_HG56_infiniteDeadline', { deadline: Infinity }],
    ['E2_HG72_throwingGetter', { get deadline(): number { throw Error('deadline getter'); } }],
  ] as const)('%s', async (_id, opts) => {
    const f = unit();
    const sdk = jest.spyOn(f.record.client, 'getSession');
    const mark = f.probe.mark();
    await expect(f.session.readSession(f.handle, 'derive', opts)).rejects.toThrow(new TypeError('bad deadline'));
    f.record.persistFailed = true;
    await expect(f.session.endSession(f.handle, opts)).rejects.toThrow(new TypeError('bad deadline'));
    expect(f.probe.since(mark)).toEqual([]);
    expect(sdk).not.toHaveBeenCalled();
    expect(f.core.isOwner(f.handle)).toBe(true);
    await expect(f.session.readSession(f.handle, 'derive', { deadline: 42 })).resolves.toEqual({ kind: 'unpersisted', deadline: 42 });
  });

  it.each([
    ['E2_continuationClockThrow', 'throw', 'transient'],
    ['E2_HG56_nanContinuation', 'nan', 'transient'],
    ['E2_disposeInContinuation', 'dispose', 'stale'],
    ['E2_HG30_disposeInClear', 'disposeClear', 'stale'],
    ['E2_overdueContinuation', 'overdue', 'timeout'],
    ['E2_overduePersistLatch', 'overduePersist', 'timeout'],
  ] as const)('%s', async (_id, mode, kind) => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'session' });
    const gate = spyOnView(view).gate(op => op.op === 'getItem' && op.key === f.storageKey);
    releases.push(gate.release);
    const reading = f.host.readSession(handle, 'derive');
    await gate.settled;
    if (mode === 'throw') jest.spyOn(f.clock.clock, 'now').mockImplementationOnce(() => { throw Error('clock'); });
    if (mode === 'nan') jest.spyOn(f.clock.clock, 'now').mockReturnValueOnce(NaN);
    if (mode === 'dispose') jest.spyOn(f.clock.clock, 'now').mockImplementationOnce(() => { f.host.dispose(); return 0; });
    if (mode === 'disposeClear') {
      const clear = f.clock.clock.clearTimeout;
      jest.spyOn(f.clock.clock, 'clearTimeout').mockImplementationOnce(handleToClear => {
        f.host.dispose();
        clear(handleToClear);
      });
    }
    if (mode === 'overduePersist') await failSave(f, view);
    if (mode === 'overdue' || mode === 'overduePersist') {
      f.clock.delayTimers(true);
      f.clock.advance(deadline);
    }
    gate.release();
    const expected = kind === 'transient' ? { kind, reason: 'fault', deadline } : { kind, deadline };
    await expect(reading).resolves.toEqual(expected);
    expect(f.clock.pending()).toBe(0);
    expect(f.factory.requests).toEqual([]);
  });

  it.each([
    ['E2_disposeInStart', 'now', 0],
    ['E2_HG30_lateHandle', 'setTimeout', deadline],
  ] as const)('%s', async (_id, method, carried) => {
    const f = unit();
    const read = jest.spyOn(f.record.client, 'getSession');
    const { clock } = f.clock;
    if (method === 'now') {
      jest.spyOn(clock, 'now').mockImplementationOnce(() => { f.core.dispose(); return 0; });
    } else {
      const arm = clock.setTimeout;
      jest.spyOn(clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
        f.core.dispose();
        return arm(fn, ms);
      });
    }
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toEqual({ kind: 'stale', deadline: carried });
    expect(clock[method]).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(f.clock.pending()).toBe(0);
    const control = unit();
    await expect(control.session.readSession(control.handle, 'derive')).resolves.toMatchObject({ kind: 'ended', cause: 'absent' });
  });

  it('E2_heldRefresh', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt('expired');
    const events = watch(f.host);
    const hold = f.factory.hold(refreshGrant);
    releases.push(() => hold.release(tokenResponse()));
    const reading = f.host.readSession(handle, 'termination');
    await hold.arrived;
    f.clock.advance(deadline);
    await expect(reading).resolves.toEqual({ kind: 'timeout', deadline });
    const saved = spyOnView(view).onCall(op => op.op === 'setItem' && op.key === f.storageKey);
    hold.release(tokenResponse());
    await saved;
    await settle();
    await drain();
    expect(events).toMatchObject([{ kind: 'auth', event: 'TOKEN_REFRESHED' }]);
    await expect(reading).resolves.toEqual({ kind: 'timeout', deadline });
    expect(f.clock.pending()).toBe(0);
  });

  it('E2_HG55_freshEvidenceHeld', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expireAfterControl(f, handle);
    sdkReadWithReReadFault(f);
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'transient' });
    let reads = 0;
    const hold = track(f.native.hold(op => op.op === 'get' && op.key === f.storageKey && ++reads === 3));
    const ending = f.host.endSession(handle);
    await hold.arrived;
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    hold.release();
    await expect(ending).resolves.toBe('stale');
    expect(f.host.snapshot()).toMatchObject({ state: 'signingOut', outcome: { id: 'run' } });
  });

  it('E3_staleAfterSignOut', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    await expect(f.host.readSession(handle, 'session')).resolves.toMatchObject({ kind: 'session' });
    const hold = track(mainGet(f));
    const reading = f.host.readSession(handle, 'session');
    await hold.arrived;
    expect(f.host.beginSignOut(signOut)).not.toBeNull();
    hold.release();
    await expect(reading).resolves.toEqual({ kind: 'stale', deadline });
  });

  it.each([
    ['E4_delivers', 'deliver'],
    ['E4_revisionDuringRead', 'during'],
    ['E4_revisionBeforeDrain', 'after'],
    ['E4_persistBeforeDrain', 'persist'],
    ['E4_perListener', 'signOut'],
  ] as const)('%s', async (_id, change) => {
    const f = fixture();
    const { handle, view, authEvent } = await f.adopt();
    if (change !== 'deliver') {
      const control = jest.fn();
      const stop = f.host.onEvent(control);
      await expect(f.host.readSession(handle, 'termination')).resolves.toMatchObject({ kind: 'session' });
      await drain();
      expect(control).toHaveBeenCalledWith({ kind: 'sessionConfirmed', handle, rev: f.host.sessionEventRev() });
      stop();
    }
    const first = jest.fn((event: HostEvent) => {
      if (event.kind === 'sessionConfirmed' && change === 'signOut') f.host.beginSignOut(signOut);
    });
    const second = jest.fn();
    f.host.onEvent(first);
    f.host.onEvent(second);
    const rev = f.host.sessionEventRev();
    let armed: number | undefined;
    if (change === 'during') {
      const gate = spyOnView(view).gate(op => op.op === 'getItem' && op.key === f.storageKey);
      releases.push(gate.release);
      const reading = f.host.readSession(handle, 'termination');
      await gate.settled;
      authEvent();
      gate.release();
      await expect(reading).resolves.toMatchObject({ kind: 'session', rev });
    } else {
      await expect(f.host.readSession(handle, 'termination')).resolves.toMatchObject({ kind: 'session', rev });
      if (change === 'after') {
        armed = jest.getTimerCount();
        authEvent();
      }
      if (change === 'persist') await failSave(f, view);
    }
    await drain();
    const confirmed = { kind: 'sessionConfirmed', handle, rev };
    const firstConfirmations = first.mock.calls.map(([e]) => e).filter(e => e.kind === 'sessionConfirmed');
    const secondConfirmations = second.mock.calls.map(([e]) => e).filter((e: unknown) => (e as HostEvent).kind === 'sessionConfirmed');
    expect(firstConfirmations).toEqual(change === 'deliver' || change === 'signOut' ? [confirmed] : []);
    expect(secondConfirmations).toEqual(change === 'deliver' ? [confirmed] : []);
    if (change === 'after') expect(armed).toBe(1);
  });

  it('E5_fieldsNeverIssued', async () => {
    const f = fixture();
    const { handle, client, view } = await f.adopt();
    const sdk = jest.spyOn(client, 'getSession');
    expect(f.host.sessionStatus(handle)).toBe('ok');
    await expect(f.host.sessionOf(null)).resolves.toBeNull();
    expect(sdk).not.toHaveBeenCalled();
    const result = await f.host.sessionOf(handle);
    expect(result).toEqual(token);
    const init = { headers: { Authorization: 'Bearer at-1' } };
    await expect(f.host.dataFetch(target, init)).rejects.toThrow('session ended');
    await expect(f.host.accessToken()).resolves.toBe(result?.accessToken);
    await expect(f.host.dataFetch(target, init)).resolves.toMatchObject({ status: 200 });
    await failSave(f, view);
    expect(f.host.sessionStatus(handle)).toBe('unpersisted');
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    expect(f.host.sessionStatus(handle)).toBe('none');
    await expect(f.host.sessionOf(handle)).resolves.toBeNull();
  });

  it.each([
    ['E5_latePersist', 'persist'], ['E5_lateOwnershipLoss', 'loss'],
  ] as const)('%s', async (_id, kind) => {
    const f = unit();
    await f.raw.setItem(f.storageKey, sessionJson());
    await expect(f.session.sessionOf(f.handle)).resolves.toEqual(token);
    const clear = f.clock.clock.clearTimeout;
    jest.spyOn(f.clock.clock, 'clearTimeout').mockImplementationOnce(h => {
      clear(h);
      queueMicrotask(() => {
        if (kind === 'persist') f.record.persistFailed = true;
        else f.core.dropOwner(f.record);
      });
    });
    await expect(f.session.sessionOf(f.handle)).resolves.toBeNull();
  });

  it.each([
    ['E6_HG92_finalSample', 'overdue'],
    ['E6_HG92_finalThrow', 'throw'],
    ['E6_HG92_finalNonFinite', 'nan'],
    ['E6_PG2_inertBeforeClear', 'inert'],
  ] as const)('%s', async (_id, mode) => {
    const f = unit();
    const { clock } = f.clock;
    const arm = clock.setTimeout;
    const clear = clock.clearTimeout;
    let callback: (() => void) | undefined;
    let inert: boolean | undefined;
    const clearTimer = jest.spyOn(clock, 'clearTimeout');
    jest.spyOn(clock, 'setTimeout').mockImplementationOnce((fn, ms) => {
      callback = fn;
      return arm(fn, ms);
    });
    clearTimer.mockImplementationOnce(h => {
      clear(h);
      if (mode === 'inert') {
        const clears = clearTimer.mock.calls.length;
        callback?.();
        inert = callback !== undefined && clearTimer.mock.calls.length === clears;
      }
      if (mode === 'overdue' || mode === 'inert') f.clock.advance(deadline);
      if (mode === 'throw') jest.spyOn(clock, 'now').mockImplementationOnce(() => { throw Error('final sample'); });
      if (mode === 'nan') jest.spyOn(clock, 'now').mockReturnValueOnce(NaN);
    });
    const before = f.core.snapshot();
    await expect(f.session.endSession(f.handle)).resolves.toBe('timeout');
    expect(f.core.snapshot()).toBe(before);
    expect(f.core.isOwner(f.handle)).toBe(true);
    expect(f.clock.pending()).toBe(0);
    if (mode === 'inert') expect(inert).toBe(true);
    await expect(f.session.endSession(f.handle)).resolves.toBe('ended');
  });

  it.each([
    ['E6_HG71_snapshot', 'snapshot'],
    ['E6_HG71_loss', 'loss'],
  ] as const)('%s', async (_id, mode) => {
    const f = fixture();
    const { handle } = await f.adopt('expired');
    f.factory.respond(refreshGrant, invalidGrant);
    let endTimerCount: number | undefined;
    let observation: unknown;
    let observed = false;
    const observer = () => {
      if (observed || f.host.snapshot().state !== 'signedOut') return;
      observed = true;
      endTimerCount = f.clock.pending();
      f.clock.advance(deadline + 1);
      observation = f.host.snapshot().state;
    };
    if (mode === 'loss') f.host.onOwnershipLost(observer);
    else f.host.subscribe(observer);
    const ending = f.host.endSession(handle, { deadline: 10 });
    await expect(ending).resolves.toBe('ended');
    expect(endTimerCount).toBe(1);
    expect(observation).toBe('signedOut');
    expect(f.clock.pending()).toBe(0);
  });

  it('E6_HG72_captureOnce', async () => {
    const f = unit();
    let value = 30;
    const getter = jest.fn(() => value);
    const opts = Object.defineProperty({}, 'deadline', { get: getter });
    const ending = f.session.endSession(f.handle, opts);
    expect(getter).toHaveBeenCalledTimes(1);
    value = NaN;
    await expect(ending).resolves.toBe('ended');
    expect(getter).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['E6_HG93_cleanSelection', false],
    ['E6_HG107_incompleteSelection', true],
  ] as const)('%s', async (_id, fail) => {
    const f = fixture();
    const { handle, client } = await f.adopt('expired');
    f.factory.respond(refreshGrant, invalidGrant);
    const loss = jest.fn();
    f.host.onOwnershipLost(loss);
    const signOutSdk = jest.spyOn(client, 'signOut');
    const observations: { owner: ReturnType<AuthHost['ownerHandle']>; admitted: boolean; id?: string }[] = [];
    let posted = false;
    let pendingId: string | undefined;
    f.host.subscribe(() => {
      const snapshot = f.host.snapshot();
      if (snapshot.state !== 'signedOut' || snapshot.outcome?.result !== 'pending') return;
      observations.push({ owner: f.host.ownerHandle(), admitted: f.host.canAdmit(), id: snapshot.outcome?.id });
      if (posted) return;
      posted = true;
      pendingId = snapshot.outcome?.id;
      f.host.postOutcome(signOut);
      if (fail) f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    });
    const writes = jest.spyOn(f.marker, 'queueWrite');
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    expect(pendingId).toMatch(/^ended:/);
    expect(observations.length).toBeGreaterThan(1);
    expect(observations.every(x => x.owner === null && !x.admitted && x.id === pendingId)).toBe(true);
    expect(loss).toHaveBeenCalledTimes(1);
    expect(loss).toHaveBeenCalledWith(handle);
    expect(writes).toHaveBeenCalledWith('signed-out-v1');
    expect(signOutSdk).not.toHaveBeenCalled();
    expect(f.factory.requests).toHaveLength(1);
    await settle();
    if (fail) {
      const outcome = f.host.snapshot().outcome!;
      expect(f.host.canAdmit()).toBe(false);
      expect(outcome).toMatchObject({ id: pendingId, kind: 'ended', result: 'incomplete', notice: 'failed', canRetry: true });
      await expect(f.host.retryCleanup(outcome.id, outcome.request!.seq)?.result).resolves.toBe('clean');
    }
    expect(f.host.canAdmit()).toBe(true);
    expect(f.host.snapshot().outcome).toMatchObject({ id: signOut.id });
  });

  it('E6_liveAndTransient', async () => {
    const f = unit();
    await f.raw.setItem(f.storageKey, sessionJson());
    const before = f.core.snapshot();
    await expect(f.session.endSession(f.handle)).resolves.toBe('live');
    jest.spyOn(f.record.client, 'getSession').mockRejectedValueOnce(new Error('read'));
    await expect(f.session.endSession(f.handle)).resolves.toBe('transient');
    expect(f.core.snapshot()).toBe(before);
    expect(f.core.isOwner(f.handle)).toBe(true);
    expect(f.clock.pending()).toBe(0);
  });

  it('E6_readSuspectFault', async () => {
    const f = fixture();
    const { handle } = await f.adopt('expired');
    sdkReadWithReReadFault(f);
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'transient' });
    let reads = 0;
    f.native.rejectNext(op => op.op === 'get' && op.key === f.storageKey && ++reads === 3);
    const before = f.host.snapshot();
    await expect(f.host.endSession(handle)).resolves.toBe('transient');
    expect(f.host.snapshot()).toBe(before);
    expect(f.host.isOwner(handle)).toBe(true);
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
  });

  it('E6_HG28_afterRound', async () => {
    const f = fixture();
    const { handle, view, client } = await f.adopt();
    await failSave(f, view);
    const read = jest.spyOn(client, 'getSession');
    let ending: ReturnType<AuthHost['endSession']> | undefined;
    const observed: { state: string; owns: boolean; status: string }[] = [];
    f.host.subscribe(() => {
      if (f.host.snapshot().state === 'signedIn' && !ending) ending = f.host.endSession(handle);
    });
    f.host.subscribe(() => {
      observed.push({
        state: f.host.snapshot().state, owns: f.host.isOwner(handle), status: f.host.sessionStatus(handle),
      });
    });
    f.host.postOutcome(signOut);
    expect(ending).toBeInstanceOf(Promise);
    expect(observed).toEqual([{ state: 'signedIn', owns: true, status: 'unpersisted' }]);
    await expect(ending).resolves.toBe('ended');
    expect(observed[1]).toEqual({ state: 'signedOut', owns: false, status: 'none' });
    expect(read).not.toHaveBeenCalled();
  });

  it('E6_PG31_stopsTicker', async () => {
    const f = fixture();
    const { handle, client } = await f.adopt('ticker');
    const start = jest.spyOn(client, 'startAutoRefresh');
    const stopped = jest.spyOn(client, 'stopAutoRefresh');
    f.appState.set('active');
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    expect(sdkInternals(client).autoRefreshTicker).not.toBeNull();
    f.factory.respond(refreshGrant, invalidGrant);
    jest.setSystemTime(Date.now() + 96_000);
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    await settle();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(sdkInternals(client).autoRefreshTicker).toBeNull();
    expect(sdkInternals(client).autoRefreshTickTimeout).toBeNull();
  });

  it('E7_tokenAcrossEnd', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    const issued = await f.host.accessToken();
    const init = { headers: { Authorization: 'Bearer ' + issued } };
    await expect(f.host.dataFetch(target, init)).resolves.toMatchObject({ status: 200 });
    await f.raw.removeItem(f.storageKey);
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    await expect(f.host.dataFetch(target, init)).rejects.toThrow('session ended');
    expect(f.transport.calls).toHaveLength(1);
  });

  it('E8_refusedEnqueueFallback', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    await failSave(f, view);
    f.clock.throwOnNextSetTimeout();
    const mark = f.probe.mark();
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    const outcome = f.host.snapshot().outcome!;
    expect(outcome).toMatchObject({ kind: 'ended', obligation: 'incomplete', result: 'incomplete' });
    expect(f.probe.since(mark)).toEqual([]);
    f.host.postOutcome(signOut);
    expect(f.host.canAdmit()).toBe(false);
    await expect(f.host.retryCleanup(outcome.id, outcome.request!.seq)?.result).resolves.toBe('clean');
    expect(f.host.canAdmit()).toBe(true);
    f.assertClean();
  });

  it('E9_ownerFree', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    await failSave(f, view);
    f.native.rejectNext(op => op.op === 'delete' && op.key === f.storageKey);
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    await settle();
    const outcome = f.host.snapshot().outcome!;
    expect(outcome).toMatchObject({ kind: 'ended', result: 'incomplete', obligation: 'incomplete' });
    const seq = outcome.request!.seq;
    expect(f.host.ownerHandle()).toBeNull();
    const mark = f.probe.mark();
    expect(f.host.retryCleanup(signOut.id, seq)).toBeNull();
    expect(f.host.retryCleanup(outcome.id, seq - 1)).toBeNull();
    expect(f.probe.since(mark)).toEqual([]);
    const retry = f.host.retryCleanup(outcome.id, seq);
    expect(retry?.tag).toEqual({ kind: 'retry' });
    expect(f.host.retryCleanup(outcome.id, retry!.seq)).toBeNull();
    await expect(retry?.result).resolves.toBe('clean');
    expect(f.host.canAdmit()).toBe(true);
    expect(f.host.snapshot().outcome).toMatchObject({ result: 'clean' });
  });

  it('E9_HG104_pendingRetry', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    await failSave(f, view);
    const heldOld = track(f.native.hold(op => op.op === 'delete' && op.key === f.storageKey));
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    await heldOld.arrived;
    const prior = f.host.snapshot().outcome!;
    const oldSeq = prior.request!.seq;
    expect(f.host.retryCleanup(prior.id, oldSeq)).toBeNull();
    const attempts: (ReturnType<AuthHost['retryCleanup']>)[] = [];
    const unsubscribe = f.host.subscribe(() => {
      if (attempts.length || f.host.snapshot().outcome?.result !== 'incomplete') return;
      attempts.push(f.host.retryCleanup(prior.id, oldSeq), f.host.retryCleanup(prior.id, oldSeq));
    });
    f.clock.advance(deadline);
    unsubscribe();
    expect(attempts).toHaveLength(2);
    const [request, duplicate] = attempts;
    expect(request?.tag).toEqual({ kind: 'retry' });
    expect(duplicate).toBeNull();
    expect(f.host.canAdmit()).toBe(false);
    expect(f.host.snapshot().outcome).toMatchObject({ result: 'pending', request: { seq: request?.seq } });

    const heldRetry = track(f.native.hold(op => op.op === 'delete' && op.key === f.storageKey));
    heldOld.release();
    await heldRetry.arrived;
    expect(f.host.canAdmit()).toBe(true);
    expect(f.host.snapshot().outcome).toMatchObject({ result: 'pending', request: { seq: request?.seq } });
    expect(f.host.retryCleanup(prior.id, request!.seq)).toBeNull();
    heldRetry.release();
    await expect(request?.result).resolves.toBe('clean');
  });

  it('E9_refusalReleasesClaim', async () => {
    const f = unit();
    f.core.state = 'signedOut';
    f.core.current = null;
    const { id, seq } = seedRetryableEnd(f);
    f.clock.throwOnNextSetTimeout();
    const mark = f.probe.mark();
    expect(f.session.retryCleanup(id, seq)).toBeNull();
    expect(f.probe.since(mark)).toEqual([]);
    await expect(f.session.retryCleanup(id, seq)?.result).resolves.toBe('clean');
  });

  it('E10_silentTickerFailure', async () => {
    const f = fixture();
    const { handle, client, authEvent, view } = await f.adopt('ticker');
    await expect(f.host.accessToken()).resolves.toBe('at-1');
    const events = watch(f.host);
    f.appState.set('active');
    await settle();
    const before = f.host.snapshot();
    let drainArmed = false;
    f.factory.respond(refreshGrant, () => {
      const priorTimers = jest.getTimerCount();
      authEvent();
      drainArmed = jest.getTimerCount() === priorTimers + 1;
      return tokenResponse();
    });
    const observed = spyOnView(view).onCall(op => op.op === 'setItem' && op.key === f.storageKey);
    f.native.rejectNext(op => op.op === 'set');
    // Start the SDK's first tick. Its three-tick threshold reaches 95 seconds.
    jest.advanceTimersByTime(0);
    events.length = 0;
    await observed;
    await settle();
    await jest.advanceTimersByTimeAsync(1);
    expect(drainArmed).toBe(true);
    expect(f.host.snapshot()).toBe(before);
    expect(events).toEqual([]);
    const mark = f.probe.mark();
    const count = f.factory.requests.length;
    expect(count).toBe(1);
    const read = jest.spyOn(client, 'getSession');
    await expect(f.host.readSession(handle, 'derive')).resolves.toEqual({ kind: 'unpersisted', deadline: 0 });
    expect(f.host.sessionStatus(handle)).toBe('unpersisted');
    await expect(f.host.dataFetch(target, { headers: { Authorization: 'Bearer at-1' } })).rejects.toThrow('session ended');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(sdkInternals(client).autoRefreshTicker).toBeNull();
    expect(f.factory.requests).toHaveLength(count);
    expect(f.probe.since(mark)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    expect(read).not.toHaveBeenCalled();
    expect(f.factory.requests).toHaveLength(count);
    await settle();
    f.assertClean();
    expect(f.host.canAdmit()).toBe(true);
    await readQueuedBehindFailedSave(true);
    await readQueuedBehindFailedSave(false);
  });

  it('E11_heldCheckUnpersisted', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    const gate = spyOnView(view).gate(op => op.op === 'getItem' && op.key === f.storageKey);
    releases.push(gate.release);
    const ending = f.host.endSession(handle);
    await gate.settled;
    await failSave(f, view);
    gate.release();
    await expect(ending).resolves.toBe('ended');
    expect(f.host.snapshot().state).toBe('signedOut');
    expect(f.factory.requests).toEqual([]);
    await settle();
    f.assertClean();
  });

  it('E11_nonAsciiSave', async () => {
    const f = fixture();
    const { handle } = await f.adopt('expired');
    f.factory.respond(refreshGrant, () => Response.json({
      access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600, user: { id: 'u1', name: 'علي' },
    }));
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'unpersisted' });
    const count = f.factory.requests.length;
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
    expect(f.factory.requests).toHaveLength(count);
    await settle();
    f.assertClean();
  });

  it('E12_carriedBudget', async () => {
    const f = fixture();
    const { handle } = await f.adopt('expired');
    f.factory.respond(refreshGrant, invalidGrant);
    f.clock.advance(41);
    const read = await f.host.readSession(handle, 'termination', { deadline: 80_000 });
    expect(read).toMatchObject({ kind: 'ended', deadline: deadline + 41 });
    f.clock.advance(11_000);
    const hold = track(mainGet(f));
    const before = f.host.snapshot();
    const end = f.host.endSession(handle, { deadline: read.deadline });
    await hold.arrived;
    f.clock.advance(4_000);
    await expect(Promise.race([end, settle().then(() => 'still pending')])).resolves.toBe('timeout');
    hold.release();
    await settle();
    expect(f.host.snapshot()).toBe(before);
    expect(f.host.isOwner(handle)).toBe(true);
    await expect(f.host.endSession(handle)).resolves.toBe('ended');
  });

  it('E16_modeChannels', async () => {
    const legacy = createTestHost();
    disposals.push(legacy.host.dispose);
    const mode = new TypeError('HOST-2 mode required');
    await expect(legacy.host.readSession({}, 'derive')).rejects.toThrow(mode);
    await expect(legacy.host.sessionOf(null)).rejects.toThrow(mode);
    await expect(legacy.host.endSession({})).rejects.toThrow(mode);
    expect(() => legacy.host.sessionStatus(null)).toThrow(mode);
    expect(() => legacy.host.retryCleanup('x', 1)).toThrow(mode);

    const f = unit();
    await f.raw.setItem(f.storageKey, sessionJson());
    await expect(f.session.readSession(f.handle, 'derive')).resolves.toMatchObject({ kind: 'session' });
    expect(f.session.sessionStatus(f.handle)).toBe('ok');
    await expect(f.session.sessionOf(f.handle)).resolves.toEqual(token);
    await expect(f.session.endSession(f.handle)).resolves.toBe('live');
    const { id, seq } = seedRetryableEnd(f);
    expect(f.session.retryCleanup(id, seq)).toMatchObject({ tag: { kind: 'retry' } });
  });

  it('E16_busyAndDisposed', async () => {
    const f = unit();
    await f.raw.setItem(f.storageKey, sessionJson());
    const { id, seq } = seedRetryableEnd(f);
    const mark = f.probe.mark();
    for (const guard of ['transition', 'clock'] as const) {
      const check = () => {
        expect(f.session.sessionStatus(f.handle)).toBe('ok');
        expect(f.session.retryCleanup(id, seq)).toBeNull();
        return [
          f.session.readSession(f.handle, 'session'), f.session.sessionOf(f.handle), f.session.endSession(f.handle),
        ];
      };
      f.core.inTransition = guard === 'transition';
      try {
        const results = guard === 'clock' ? f.core.callClock(check) : check();
        const assertions = results.map(result => expect(result).rejects.toThrow(new TypeError('host busy')));
        await Promise.all(assertions);
      } finally {
        f.core.inTransition = false;
      }
    }
    expect(f.probe.since(mark)).toEqual([]);
    await expect(f.session.sessionOf(f.handle)).resolves.toEqual(token);
    await expect(f.session.endSession(f.handle)).resolves.toBe('live');
    expect(f.session.retryCleanup(id, seq)).toMatchObject({ tag: { kind: 'retry' } });
    f.core.dispose();
    await expect(f.session.readSession(f.handle, 'derive', { deadline: 42 })).resolves.toEqual({ kind: 'stale', deadline: 42 });
    await expect(f.session.sessionOf(f.handle)).resolves.toBeNull();
    await expect(f.session.endSession(f.handle)).resolves.toBe('stale');
    expect(f.session.sessionStatus(f.handle)).toBe('none');
    expect(f.session.retryCleanup('x', 1)).toBeNull();
  });

  it('E16_roundAllowsReads', async () => {
    const f = fixture();
    const { handle } = await f.adopt();
    const result = Promise.withResolvers<PromiseSettledResult<unknown>[]>();
    const unsubscribe = f.host.subscribe(() => {
      if (f.host.snapshot().outcome?.id !== signOut.id) return;
      expect(f.host.sessionStatus(handle)).toBe('ok');
      result.resolve(Promise.allSettled([
        f.host.readSession(handle, 'derive'), f.host.sessionOf(handle), f.host.endSession(handle),
      ]));
    });
    f.host.postOutcome(signOut);
    unsubscribe();
    await expect(result.promise).resolves.toMatchObject([
      { status: 'fulfilled', value: { kind: 'session' } },
      { status: 'fulfilled', value: token },
      { status: 'fulfilled', value: 'live' },
    ]);
  });

  it('E2_teardownPending', async () => {
    const f = fixture();
    const { handle, view } = await f.adopt();
    await expect(f.host.readSession(handle, 'derive')).resolves.toMatchObject({ kind: 'session' });
    const spy = spyOnView(view);
    const match = (op: { op: string; key: string }) => op.op === 'getItem' && op.key === f.storageKey;
    const gate = spy.gate(match);
    const endGate = spy.gate(match);
    releases.push(gate.release, endGate.release);
    const reading = f.host.readSession(handle, 'derive');
    const ending = f.host.endSession(handle);
    await Promise.all([gate.settled, endGate.settled]);
    f.host.dispose();
    const pending = Symbol('pending');
    await expect(Promise.race([reading, settle().then(() => pending)])).resolves.toEqual({ kind: 'stale', deadline });
    await expect(Promise.race([ending, settle().then(() => pending)])).resolves.toBe('stale');
    expect(f.clock.pending()).toBe(0);
    gate.release();
    endGate.release();
  });
});
