/* eslint-disable @typescript-eslint/no-require-imports -- Load the singleton in each runtime. */
import { expect, jest, test } from '@jest/globals';
import type { AuthHost, AuthHostDeps } from '../../features/auth/host';
import { sessionJson } from './host/harness';
import { createSignOutFixtures, signOutBaseUrl, signOutSessionKey, signOutUserId, withSignOutRuntimes } from './signOutHarness';

type Runtime = Parameters<Parameters<typeof withSignOutRuntimes>[1]['first']>[0];
const loadRun = () => require('../../features/auth/signOutRun') as typeof import('../../features/auth/signOutRun');
const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
const logout = signOutBaseUrl + '/auth/v1/logout?scope=local';
const neutral = 'signed-out-v1';
const conservative = 'signed-out-unconfirmed-v1';
const finalMarker = 'signed-out-unconfirmed-reload-v1';
const enabled = { phase: 'stuck', display: 'V1', busy: false };
const reloading = { phase: 'reloading', busy: true };
const held = { phase: 'running', display: 'V1', busy: true };

async function startHost(runtime: Runtime) {
  runtime.host.start();
  await tick();
  return runtime.host.snapshot();
}

function exercise(assert: (c: LocalFixture) => Promise<void>, options: {
  delayEnd?: Promise<void>;
  hideEnd?: boolean;
  exposeEndRequest?: () => boolean;
  hideRetryClean?: boolean;
  failClear?: boolean;
  reload?: () => Promise<void>;
  fresh?: 'L4' | 'conservative L4' | 'plain Welcome';
  beforeFresh?: () => void;
  appState?: string;
} = {}) {
  const f = createSignOutFixtures();
  f.server.respond('POST', logout, () => new Response(null, { status: 204 }));
  let ownerStorage!: Parameters<AuthHostDeps['newAuthClient']>[0]['storage'];
  const retirements: number[] = [];
  const recoveries: { id: string; seq: number; accepted: number | null }[] = [];
  const sdkSignOut = jest.fn();
  let clearAttempts = 0;
  let endMask: ReturnType<AuthHost['snapshot']>['outcome'];

  return withSignOutRuntimes(f, {
    async first(runtime) {
      await runtime.seedSignedIn();
      expect((await startHost(runtime)).state).toBe('signedIn');
      const { host } = runtime;
      const owner = host.ownerHandle()!;
      endMask = host.snapshot().outcome;
      runtime.rawStorage.rejectNext('set', signOutSessionKey, 'before');
      await ownerStorage.setItem(signOutSessionKey, sessionJson({ user: { id: signOutUserId } }));
      expect(host.sessionStatus(owner)).toBe('unpersisted');
      expect(f.rawStore.has(signOutSessionKey)).toBe(true);
      const { signOutRun: run } = loadRun();
      const fileStart = runtime.observations.file.length;
      const calls = (method: keyof AuthHost) => runtime.observations.hostCalls.filter(call => call === method).length;
      await assert({
        runtime, host, owner, snapshot: run.getSnapshot, recoveries, sdkSignOut, retirements,
        tap: () => run.start(owner),
        press(snapshot = run.getSnapshot()) { if (snapshot) run.retry(snapshot.id, snapshot.cycle); },
        writes: () => runtime.observations.file.slice(fileStart).flatMap(op => op.op === 'write' ? [op.value] : []),
        reads: () => runtime.observations.file.slice(fileStart).filter(op => op.op === 'text').length,
        calls,
        clears: () => clearAttempts,
        rawSize: () => f.rawStore.size,
        disk: () => f.markerBytes && new TextDecoder().decode(f.markerBytes),
        replaceDiskMarker: value => { f.markerBytes = new TextEncoder().encode(value); },
      });
      expect(retirements.filter(seq => seq > 0)).toEqual([]);
      expect(calls('finishSignOut')).toBe(0);
    },
    async afterFirst(runtime) {
      options.beforeFresh?.();
      await tick();
      expect(runtime.leakedAtDispose()).toEqual([]);
      expect(runtime.leakedAppStateAtDispose()).toEqual([]);
      expect(runtime.leakedHostSubscriptionsAtRunDispose()).toEqual([]);
    },
    async second(runtime) {
      if (!options.fresh) return;
      const result = await startHost(runtime);
      expect(result).toMatchObject({
        state: 'signedOut',
        startupMarker: options.fresh === 'plain Welcome' ? neutral : options.fresh === 'L4' ? finalMarker : conservative,
        outcome: { kind: 'startup', notice: null },
      });
      expect(runtime.host.canAdmit()).toBe(true);
      expect(f.rawStore.size).toBe(0);
      expect(f.markerBytes && new TextDecoder().decode(f.markerBytes)).toBe(neutral);
      expect(runtime.observations.requests.filter(request => request.url === logout))
        .toHaveLength(options.fresh === 'plain Welcome' ? 1 : 0);
    },
  }, {
    appState: options.appState ?? 'background',
    reload: options.reload,
    linkIntake(sources) {
      return {
        ...sources,
        expoLinking: {
          ...sources.expoLinking,
          clearInitialURL() {
            clearAttempts += 1;
            if (options.failClear && clearAttempts === 1) throw Error('Native clear failed');
            sources.expoLinking.clearInitialURL();
          },
        },
      };
    },
    disposeRun: () => loadRun().disposeRun(),
    hostFactory(createHost, deps) {
      const host = createHost({
        ...deps,
        newAuthClient(config) {
          const client = deps.newAuthClient(config);
          const subscribe = client.onAuthStateChange.bind(client);
          client.onAuthStateChange = listener => {
            ownerStorage = config.storage;
            return subscribe(listener);
          };
          const signOut = client.signOut.bind(client);
          client.signOut = (...args) => { sdkSignOut(); return signOut(...args); };
          return client;
        },
      });
      return {
        ...host,
        async endSession(owner, opts) {
          if (options.delayEnd) await options.delayEnd;
          return host.endSession(owner, opts);
        },
        snapshot() {
          const snapshot = host.snapshot();
          const { outcome } = snapshot;
          if (outcome?.kind === 'ended') {
            if (options.hideEnd) return { ...snapshot, outcome: endMask };
            if (options.exposeEndRequest && !options.exposeEndRequest()) {
              return { ...snapshot, outcome: { ...outcome, request: undefined } };
            }
          }
          if (options.hideRetryClean && outcome?.request?.tag.kind === 'retry' && outcome.result === 'clean') {
            return { ...snapshot, outcome: { ...outcome, result: 'pending' } };
          }
          return snapshot;
        },
        retryCleanup(id, seq) {
          const request = host.retryCleanup(id, seq);
          recoveries.push({ id, seq, accepted: request?.seq ?? null });
          return request;
        },
        finishSignOut(ticket) {
          const result = host.finishSignOut(ticket);
          retirements.push(result.seq);
          return result;
        },
      };
    },
  });
}

type LocalFixture = {
  runtime: Runtime;
  host: AuthHost;
  owner: NonNullable<ReturnType<AuthHost['ownerHandle']>>;
  snapshot: ReturnType<typeof loadRun>['signOutRun']['getSnapshot'];
  tap(): ReturnType<ReturnType<typeof loadRun>['signOutRun']['start']>;
  press(snapshot?: ReturnType<LocalFixture['snapshot']>): void;
  recoveries: { id: string; seq: number; accepted: number | null }[];
  sdkSignOut: ReturnType<typeof jest.fn>;
  retirements: number[];
  writes(): (string | undefined)[];
  reads(): number;
  calls(method: keyof AuthHost): number;
  clears(): number;
  disk(): string | null;
  replaceDiskMarker(value: string): void;
  rawSize(): number;
};

test('T17 tap commits W1 and ends the unpersisted owner once without a ticket, SDK call or logout', async () => {
  const releaseReload = Promise.withResolvers<void>();
  await exercise(async c => {
    const deleteMain = c.runtime.rawStorage.hold('delete', signOutSessionKey);
    const read = c.runtime.markerFile.hold('text');
    let admitted: ReturnType<LocalFixture['tap']> | undefined;
    const stop = c.host.subscribe(() => {
      if (c.host.isOwner(c.owner) && admitted === undefined) admitted = c.tap();
    });
    const sameRound = jest.fn(() => c.host.isOwner(c.owner));
    const stopRound = c.host.subscribe(() => { sameRound(); });
    c.host.postOutcome({ id: 'fixture:round', kind: 'signout', phase: 'probe' });
    stopRound();
    stop();
    try {
      expect({ admitted, snapshot: c.snapshot(), ownerInCallingRound: sameRound.mock.results[0]?.value })
        .toMatchObject({ admitted: 'started', snapshot: { display: 'W1', busy: true }, ownerInCallingRound: true });
      await tick();
      expect(c.host.snapshot()).toMatchObject({ state: 'signedOut', outcome: { kind: 'ended', result: 'pending' } });
      expect(c.writes()).toEqual([neutral]);
      expect(c.runtime.observations.reloads).toHaveLength(0);
      expect(c.calls('beginSignOut')).toBe(0);
      expect(c.calls('endSession')).toBe(1);
      expect(c.sdkSignOut).not.toHaveBeenCalled();
      expect(c.runtime.observations.requests.filter(request => request.url === logout)).toEqual([]);

      deleteMain.release();
      await tick();
      expect(c.host.canAdmit()).toBe(true);
      expect(c.rawSize()).toBe(0);
      expect(c.reads()).toBe(1);
      expect(c.runtime.observations.reloads).toHaveLength(0);
      expect(c.snapshot()).toMatchObject({ display: 'W1', busy: true });
      read.release();
      await tick();
      expect(c.snapshot()).toEqual(expect.objectContaining(reloading));
      expect(c.writes()).toEqual([neutral, finalMarker]);
      expect(c.runtime.observations.reloads).toHaveLength(1);
    } finally {
      deleteMain.release();
      read.release();
      releaseReload.resolve();
    }
  }, { fresh: 'L4', reload: () => releaseReload.promise });
});

test('T17 normal tap has no beginSignOut, SDK sign-out, logout transport or accepted retirement', async () => {
  await exercise(async c => {
    const admitted = c.tap();
    await tick();
    expect({
      admitted,
      beginSignOut: c.calls('beginSignOut'),
      sdk: c.sdkSignOut.mock.calls.length,
      logout: c.runtime.observations.requests.filter(request => request.url === logout).length,
      endSession: c.calls('endSession'),
      positiveRetirements: c.retirements.filter(seq => seq > 0),
    }).toEqual({ admitted: 'started', beginSignOut: 0, sdk: 0, logout: 0, endSession: 1, positiveRetirements: [] });
  });
});

test('T17 substate 1 refused end keeps the owner current and Retry repeats only endSession', async () => {
  await exercise(async c => {
    const input = new Proxy({ id: 'fixture:busy', kind: 'signout' as const, phase: 'probe' }, {
      getPrototypeOf(target) {
        // Outcome validation holds the host's transition guard during the tap.
        c.tap();
        return Reflect.getPrototypeOf(target);
      },
    });
    c.host.postOutcome(input);
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    expect(c.host.isOwner(c.owner)).toBe(true);
    expect(c.writes()).toEqual([]);
    const prior = c.snapshot();
    c.press(prior);
    c.press(prior);
    await tick();
    expect(c.calls('endSession')).toBe(2);
    expect(c.recoveries).toEqual([]);
    expect(c.writes()).toEqual([neutral, finalMarker]);
    expect(c.runtime.observations.reloads).toHaveLength(1);
  });
});

test('T17 substate 2 superseded reference uses the conservative marker and then snapshot-only Retry', async () => {
  await exercise(async c => {
    c.runtime.markerFile.rejectNext('text', 'before');
    c.tap();
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    const id = c.host.snapshot().outcome!.id;
    c.host.postOutcome({ id: 'fixture:successor', kind: 'signout', phase: 'probe' });
    expect(c.host.snapshot().outcome?.id).not.toBe(id);
    c.press();
    await tick();
    expect(c.disk()).toBe(conservative);
    expect(c.reads()).toBe(2);
    const markerOps = [...c.runtime.observations.file];
    const snapshots = c.calls('snapshot');
    c.press();
    await tick();
    expect(c.calls('snapshot')).toBeGreaterThan(snapshots);
    expect(c.runtime.observations.file).toEqual(markerOps);
    expect(c.calls('endSession')).toBe(1);
    expect(c.calls('cleanup')).toBe(0);
    expect(c.recoveries).toEqual([]);
    expect(c.runtime.observations.reloads).toEqual([]);
  });
});

test('T17 substate 2 missing reference retries a failed conservative read before snapshot-only recovery and manual restart', async () => {
  await exercise(async c => {
    c.runtime.markerFile.rejectNext('text', 'before');
    c.tap();
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    expect(c.writes()).toEqual([neutral, conservative]);
    expect(c.reads()).toBe(1);
    c.press();
    await tick();
    expect(c.writes()).toEqual([neutral, conservative, conservative]);
    expect(c.reads()).toBe(2);
    const snapshotReads = c.calls('snapshot');
    c.press();
    await tick();
    expect(c.calls('snapshot')).toBeGreaterThan(snapshotReads);
    expect(c.reads()).toBe(2);
    expect(c.writes()).toEqual([neutral, conservative, conservative]);
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    expect(c.host.canAdmit()).toBe(true);
    expect(c.calls('endSession')).toBe(1);
    expect(c.calls('cleanup')).toBe(0);
    expect(c.recoveries).toEqual([]);
    expect(c.runtime.observations.reloads).toEqual([]);
  }, { hideEnd: true, fresh: 'conservative L4' });
});

test('T17 substate 2 snapshot-only Retry adopts a revealed request from the owner end without handing off', async () => {
  let exposeRequest = false;
  await exercise(async c => {
    c.tap();
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    expect(c.writes()).toEqual([neutral, conservative]);
    exposeRequest = true;
    c.press();
    await tick();
    expect(c.writes()).toEqual([neutral, conservative]);
    expect(c.reads()).toBe(1);
    expect(c.recoveries).toEqual([]);
    expect(c.runtime.observations.reloads).toEqual([]);
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));

    c.press();
    await tick();
    expect(c.writes()).toEqual([neutral, conservative, finalMarker]);
    expect(c.runtime.observations.reloads).toHaveLength(1);
  }, { exposeEndRequest: () => exposeRequest });
});

test('T17 substate 3 pending delete enables V1 at its UI deadline and null re-enables the next cycle', async () => {
  const endGate = Promise.withResolvers<void>();
  await exercise(async c => {
    const deleteMain = c.runtime.rawStorage.hold('delete', signOutSessionKey);
    try {
      c.tap();
      await tick(10);
      endGate.resolve();
      await tick();
      await tick(14_990);
      expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
      const { outcome } = c.host.snapshot();
      expect(outcome).toMatchObject({ kind: 'ended', result: 'pending' });
      const first = c.snapshot()!;
      c.press(first);
      await tick();
      expect(c.recoveries).toEqual([{ id: outcome!.id, seq: outcome!.request!.seq, accepted: null }]);
      expect(c.snapshot()).toMatchObject({ ...enabled, cycle: expect.any(Number) });
      expect(c.snapshot()!.cycle).toBeGreaterThan(first.cycle);
      await tick(10);
      expect(c.host.snapshot().outcome?.result).toBe('incomplete');
      c.press(first);
      expect(c.recoveries).toHaveLength(1);
      c.press();
      expect(c.recoveries[1]).toEqual({ id: outcome!.id, seq: outcome!.request!.seq, accepted: expect.any(Number) });
      expect(c.snapshot()).toMatchObject(held);
      expect(c.runtime.observations.reloads).toEqual([]);
    } finally {
      endGate.resolve();
      deleteMain.release();
    }
  }, { delayEnd: endGate.promise });
});

test('T17 substate 4 accepted retry stays busy through the old failure and its own deadline, then certifies clean once', async () => {
  await exercise(async c => {
    const first = c.runtime.rawStorage.hold('delete', signOutSessionKey);
    const retry = c.runtime.rawStorage.hold('delete', signOutSessionKey);
    try {
      c.tap();
      await tick();
      await tick(15_000);
      expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
      const { outcome } = c.host.snapshot();
      expect(outcome).toMatchObject({ kind: 'ended', result: 'incomplete' });
      const callback = c.snapshot();
      c.press(callback);
      c.press(callback);
      expect(c.snapshot()).toMatchObject(held);
      expect(c.recoveries).toEqual([{ id: outcome!.id, seq: outcome!.request!.seq, accepted: expect.any(Number) }]);
      first.reject('before');
      await retry.arrived;
      expect(c.host.snapshot().outcome).toMatchObject({ request: { seq: c.recoveries[0].accepted }, result: 'pending' });
      await tick(15_000);
      expect(c.host.snapshot().outcome?.result).toBe('incomplete');
      expect(c.snapshot()).toMatchObject(held);
      expect(c.writes()).toEqual([neutral]);
      expect(c.runtime.observations.reloads).toEqual([]);
      retry.release();
      await tick();
      expect(c.host.snapshot().outcome?.result).toBe('clean');
      expect(c.writes()).toEqual([neutral, finalMarker]);
      expect(c.reads()).toBe(1);
      expect(c.runtime.observations.reloads).toHaveLength(1);
      expect(c.rawSize()).toBe(0);
      expect(c.calls('endSession')).toBe(1);
    } finally {
      first.release();
      retry.release();
    }
  }, { fresh: 'L4' });
});

test('T17 immediate physical incomplete keeps W1 and enables V1 at the UI deadline', async () => {
  await exercise(async c => {
    c.runtime.rawStorage.rejectNext('delete', signOutSessionKey, 'before');
    c.tap();
    await tick();
    expect({ snapshot: c.snapshot(), result: c.host.snapshot().outcome?.result })
      .toMatchObject({ snapshot: { display: 'W1', busy: true }, result: 'incomplete' });
    await tick(14_999);
    expect(c.snapshot()).toMatchObject({ display: 'W1' });
    await tick(1);
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    c.press();
    await tick();
    expect(c.recoveries).toHaveLength(1);
    expect(c.writes()).toEqual([neutral, finalMarker]);
    expect(c.runtime.observations.reloads).toHaveLength(1);
  });
});

test('T17 substate 4 retries the latest incomplete sequence and can certify from the retry promise', async () => {
  await exercise(async c => {
    c.runtime.rawStorage.rejectNext('delete', signOutSessionKey, 'before');
    c.tap();
    await tick(15_000);
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    const first = c.host.snapshot().outcome!.request!.seq;
    c.runtime.rawStorage.rejectNext('delete', signOutSessionKey, 'before');
    c.press();
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    const retry = c.host.snapshot().outcome!.request!.seq;
    expect(retry).toBeGreaterThan(first);
    c.press();
    await tick();
    expect(c.recoveries.map(entry => entry.seq)).toEqual([first, retry]);
    expect(c.host.canAdmit()).toBe(true);
    expect(c.writes()).toEqual([neutral, finalMarker]);
    expect(c.reads()).toBe(1);
    expect(c.runtime.observations.reloads).toHaveLength(1);
  }, { hideRetryClean: true });
});

test.each(['rejected read', 'neutral token', 'conservative token'] as const)(
  'T17 substate 5 %s after clean makes Retry repeat only the final marker and read-back',
  async fault => {
    await exercise(async c => {
      const read = fault === 'conservative token' ? c.runtime.markerFile.hold('text') : undefined;
      if (fault === 'rejected read') {
        c.runtime.markerFile.rejectNext('text', 'before');
        c.tap();
      } else {
        const hostWrite = c.runtime.markerFile.hold('write');
        c.runtime.markerFile.rejectNext('write', 'before');
        c.tap();
        hostWrite.release();
      }
      await tick();
      if (read) {
        c.replaceDiskMarker(conservative);
        read.release();
        await tick();
      }
      expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
      expect(c.host.snapshot().outcome?.result).toBe('clean');
      expect(c.writes()).toEqual([neutral, finalMarker]);
      expect(c.reads()).toBe(1);
      expect(c.clears()).toBe(0);
      expect(c.runtime.observations.reloads).toEqual([]);
      c.press();
      await tick();
      expect(c.calls('endSession')).toBe(1);
      expect(c.recoveries).toEqual([]);
      expect(c.calls('cleanup')).toBe(0);
      expect(c.writes()).toEqual([neutral, finalMarker, finalMarker]);
      expect(c.reads()).toBe(2);
      expect(c.clears()).toBe(1);
      expect(c.runtime.observations.reloads).toHaveLength(1);
    });
  },
);

test('T17 substate 6 clear failure preserves certification and Retry repeats only the clear and reload', async () => {
  await exercise(async c => {
    c.tap();
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(enabled));
    expect(c.clears()).toBe(1);
    expect(c.disk()).toBe(finalMarker);
    expect(c.reads()).toBe(1);
    expect(c.runtime.observations.reloads).toEqual([]);
    const prior = c.snapshot();
    c.press(prior);
    c.press(prior);
    await tick();
    expect(c.clears()).toBe(2);
    expect(c.runtime.observations.reloads).toHaveLength(1);
    expect(c.calls('endSession')).toBe(1);
    expect(c.recoveries).toEqual([]);
    expect(c.writes()).toEqual([neutral, finalMarker]);
    expect(c.reads()).toBe(1);
  }, { failClear: true });
});

test('T17 R12 crash after the neutral marker lands cleans and gives plain Welcome on fresh start-up', async () => {
  let abortDelete: (() => void) | undefined;
  await exercise(async c => {
    const deletion = c.runtime.rawStorage.hold('delete', signOutSessionKey);
    abortDelete = () => deletion.reject('before');
    c.tap();
    await tick();
    expect(c.disk()).toBe(neutral);
    expect(c.runtime.observations.storage).toContainEqual({ op: 'delete', key: signOutSessionKey });
    expect(c.rawSize()).toBeGreaterThan(0);
    expect(c.runtime.observations.reloads).toEqual([]);
  }, { beforeFresh: () => abortDelete?.(), fresh: 'plain Welcome' });
});

test('T7 local mode shares the bounded reload watchdog and run-scoped manual reload claim', async () => {
  await exercise(async c => {
    c.tap();
    await tick();
    expect(c.snapshot()).toEqual(expect.objectContaining(reloading));
    await tick(1_999);
    expect(c.runtime.observations.reloads).toHaveLength(1);
    await tick(1);
    expect(c.runtime.observations.reloads).toHaveLength(2);
    await tick(20_000);
    expect(c.snapshot()).toMatchObject({ display: 'V1', phase: 'reload-exhausted', busy: false });
    expect(c.runtime.observations.reloads).toHaveLength(6);
    const callback = c.snapshot();
    c.press(callback);
    c.press(callback);
    expect(c.runtime.observations.reloads).toHaveLength(7);
    await tick(2_000);
    expect(c.snapshot()).toMatchObject({ display: 'V1', phase: 'reload-exhausted', busy: false });
    expect(c.writes()).toEqual([neutral, finalMarker]);
    expect(c.calls('endSession')).toBe(1);
    expect(c.recoveries).toEqual([]);
  }, { appState: 'active' });
});
