import React from 'react';
import { act, waitFor } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ProviderResult } from '../../features/auth/AuthProvider';
import type { AuthHost } from '../../lib/supabase';
import { createHostProviderFixture, isGrant } from '../helpers/hostProviderFixture';
import { assertNoOpenHolds, settle, sessionJson, tokenResponse } from './host/harness';

type Fixture = ReturnType<typeof createHostProviderFixture>;
type Read = Awaited<ReturnType<AuthHost['readSession']>>;
const budget = 15_000;
const fault: Read = { kind: 'transient', reason: 'fault', deadline: budget };
const absent: Read = { kind: 'ended', cause: 'absent', deadline: budget };
const refused: Read = { kind: 'ended', cause: 'refused', deadline: budget };
const discard: Read = { kind: 'transient', reason: 'discard', deadline: budget };
const fresh: Read = { kind: 'session', userId: 'u1', accessToken: 'at-1', email: null, rev: 0, deadline: budget };
const run = { id: 'run', kind: 'signout', phase: 'requested' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const fixtures: Fixture[] = [];

function fixture(options?: Parameters<typeof createHostProviderFixture>[0]) {
  const value = createHostProviderFixture(options);
  fixtures.push(value);
  return value;
}

function display(f: Fixture, state: Fixture['auth']['state'], notice = null as Fixture['auth']['notice']) {
  expect(f.auth).toMatchObject({
    state, notice, canRetry: state === 'account_provision_error' || (state === 'signed_out' && notice === 'failed'),
  });
}

function asHost(f: Fixture, patch: Partial<AuthHost> = {}) {
  return { ...f.host, ...patch };
}

async function signedOut(f: Fixture, host?: AuthHost) {
  const view = await f.mount({ host });
  await waitFor(() => display(f, 'signed_out'));
  return view;
}

async function signedIn(f: Fixture, host?: AuthHost) {
  await f.toSignedIn();
  await f.mount({ host });
  await waitFor(() => display(f, 'needs_profile'));
}

async function tick(f: Fixture, ms: number) {
  await act(async () => { f.clock.advance(ms); await settle(); });
}

async function events(f: Fixture, ...names: Parameters<Fixture['emit']>[0][]) {
  await act(async () => {
    for (const name of names) await f.emit(name);
    await new Promise(resolve => setTimeout(resolve, 0));
    await settle();
  });
}

async function beginHeld(f: Fixture) {
  const admission = f.host.beginAttempt({ token: 'held' })!;
  await admission.result;
  const derive = f.host.beginDerive(admission.id)!;
  f.host.hold(admission.id, derive.seq, null);
  return admission.id;
}

function callback(promise: Promise<void>) {
  const completed = jest.fn();
  void promise.then(completed);
  return completed;
}

afterEach(async () => {
  while (fixtures.length) await fixtures.pop()!.teardown();
  assertNoOpenHolds();
});

describe('hostProvider', () => {
  it('B1_startingRow', async () => {
    const f = fixture();
    await f.mount({ host: asHost(f, { start: () => null }) });
    display(f, 'checking');
  });

  it('B1_hostRows', async () => {
    const clean = fixture();
    await act(async () => {
      clean.host.start();
      await clean.subs.next(s => s.state === 'signedOut');
      await clean.mount({ host: clean.host });
    });
    expect(clean.values[0]).toMatchObject({ state: 'signed_out', notice: null, canRetry: false });

    const failed = fixture({ markerBytes: 'verified-v1' });
    failed.file.failText(1);
    await act(async () => {
      failed.host.start();
      await failed.subs.next(s => s.state === 'startFailed');
      await failed.mount({ host: failed.host });
    });
    expect(failed.values[0]).toMatchObject({ state: 'signed_out', notice: 'failed', canRetry: true });

    const leaving = fixture();
    await leaving.toSigningOut(run);
    await leaving.mount({ host: leaving.host });
    expect(leaving.values[0]).toMatchObject({ state: 'checking', notice: null, canRetry: false });

    const cleaning = fixture();
    const removal = cleaning.native.hold(op => op.op === 'delete');
    cleaning.host.start();
    await removal.arrived;
    expect(cleaning.host.snapshot().state).toBe('cleaning');
    await cleaning.mount({ host: cleaning.host });
    expect(cleaning.values[0]).toMatchObject({ state: 'checking', notice: null, canRetry: false });
    await act(async () => { removal.release(); await cleaning.subs.next(s => s.state === 'signedOut'); });
  });

  it('B1_attemptRows', async () => {
    const f = fixture();
    const grant = f.factory.hold(isGrant);
    const row = deferred<Response>();
    f.respondWith(() => row.promise);
    await signedOut(f);
    const preclear = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    let signing!: Promise<void>;
    await act(async () => { signing = f.auth.signIn('google'); await preclear.arrived; });
    expect(f.host.snapshot().attempt?.phase).toBe('preparing');
    display(f, 'authenticating');
    await act(async () => { preclear.release(); await grant.arrived; });
    expect(f.host.snapshot().attempt?.phase).toBe('exchanging');
    display(f, 'authenticating');
    await act(async () => { grant.release(tokenResponse()); await f.subs.next(s => s.attempt?.phase === 'provisioning'); });
    display(f, 'checking');
    await act(async () => { row.resolve(Response.json(null)); await signing; });
    display(f, 'account_provision_error');
  });

  it('B1_retryTransitions', async () => {
    const f = fixture();
    await signedOut(f);
    const grant = f.factory.hold(isGrant);
    let sign!: Promise<void>;
    await act(async () => { sign = f.auth.signIn('google'); await grant.arrived; });
    const oldDelete = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    await tick(f, budget);
    await sign;
    await oldDelete.arrived;
    display(f, 'checking');
    await tick(f, budget);
    display(f, 'account_provision_error', 'failed');
    const retryDelete = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
    let retry!: Promise<void>;
    await act(async () => { retry = f.auth.retry(); await settle(); });
    display(f, 'checking');
    await act(async () => { oldDelete.release(); await retryDelete.arrived; });
    const whileRetryIsPending = f.auth;
    await act(async () => { retryDelete.release(); grant.release(tokenResponse()); await retry; await settle(); });
    expect(whileRetryIsPending).toMatchObject({ state: 'signed_out', notice: 'provider_failed', canRetry: false });
    display(f, 'signed_out', 'provider_failed');
  });

  it('B2_sheetNotices', async () => {
    for (const [code, notice] of [
      ['cancelled', 'cancelled'], ['unavailable', 'unavailable'], ['offline', 'offline'],
      ['unexpected', 'provider_failed'], ['blank', 'provider_failed'],
    ] as const) {
      const f = fixture({ providers: { google: async () => {
        if (code === 'blank') return { idToken: '  ' };
        throw { code };
      } } });
      const view = await signedOut(f);
      await act(async () => { await f.auth.signIn('google'); });
      display(f, 'signed_out', notice);
      expect(f.factory.requests.filter(request => isGrant(request.url))).toHaveLength(0);
      await view.rerender(f.element({ providers: { google: async () => ({ idToken: 'new-revision' }) } }));
      display(f, 'signed_out');
      await f.unmount();
      await f.mount({ host: f.host });
      display(f, 'signed_out');
    }
  });

  it('B2_twoSheets', async () => {
    const old = deferred<ProviderResult>();
    const next = deferred<ProviderResult>();
    const f = fixture({ providers: { google: jest.fn(() => old.promise).mockImplementationOnce(() => old.promise).mockImplementationOnce(() => next.promise) } });
    await signedOut(f);
    let oldSign!: Promise<void>;
    await act(async () => { oldSign = f.auth.signIn('google'); });
    display(f, 'authenticating');

    await act(async () => {
      const external = f.host.beginAttempt({ token: 'independent' })!;
      f.host.abandon(external.id, null);
      await oldSign;
      await f.subs.next(s => s.state === 'signedOut' && s.outcome?.result === 'clean');
    });
    await act(async () => { void f.auth.signIn('google'); });
    display(f, 'authenticating');
    await act(async () => { old.resolve({ idToken: 'obsolete' }); await settle(); });
    display(f, 'authenticating');
    await act(async () => { next.resolve({ idToken: 'new', nonce: 'raw' }); await settle(); });
    await waitFor(() => display(f, 'needs_profile'));
    expect(f.factory.requests.filter(request => isGrant(request.url)).map(request => request.body))
      .toEqual([expect.objectContaining({ id_token: 'new', nonce: 'raw' })]);
  });

  it('B2_doubleTapAndUnmountedSheet', async () => {
    const sheet = deferred<ProviderResult>();
    const google = jest.fn(() => sheet.promise);
    const f = fixture({ providers: { google } });
    await signedOut(f);
    let sign!: Promise<void>;
    await act(async () => { sign = f.auth.signIn('google'); void f.auth.signIn('google'); });
    expect(google).toHaveBeenCalledTimes(1);
    await f.unmount();
    await sign;
    sheet.resolve({ idToken: 'obsolete' });
    await settle();
    expect(f.factory.requests.filter(request => isGrant(request.url))).toHaveLength(0);

    const result = deferred<ProviderResult>();
    const live = fixture({ providers: { google: () => result.promise } });
    await signedOut(live);
    await act(async () => {
      const first = live.auth.signIn('google');
      const second = live.auth.signIn('google');
      result.resolve({ idToken: 'single-grant', nonce: 'raw' });
      await Promise.all([first, second]);
    });
    display(live, 'needs_profile');
    expect(live.factory.requests.filter(request => isGrant(request.url))).toHaveLength(1);
  });

  it('B2_refusedAdmissionAndRetainedAction', async () => {
    const google = jest.fn(async () => ({ idToken: 'test' }));
    const f = fixture({ providers: { google } });
    const beginAttempt = jest.fn<AuthHost['beginAttempt']>(() => null);
    await signedOut(f, asHost(f, { beginAttempt }));
    await act(async () => { await f.auth.signIn('google'); });
    expect(beginAttempt).toHaveBeenCalledTimes(1);
    display(f, 'signed_out');
    const retained = f.auth.signIn;
    await act(async () => {
      const blocker = f.host.beginAttempt({ token: 'external' })!;
      await retained('google');
      f.host.abandon(blocker.id, null);
      await settle();
    });
    expect(google).toHaveBeenCalledTimes(1);

    const failed = fixture({ markerBytes: 'verified-v1', providers: { google } });
    failed.file.failText(1);
    await failed.mount();
    await waitFor(() => display(failed, 'signed_out', 'failed'));
    await act(async () => { await failed.auth.signIn('google'); });
    expect(google).toHaveBeenCalledTimes(1);
  });

  it('B3_startAndRestart', async () => {
    for (const restart of [false, true]) {
      const f = fixture({ markerBytes: 'verified-v1' });
      await f.raw.setItem(f.storageKey, sessionJson());
      if (restart) f.file.failText(1);
      await f.mount();
      expect(f.values[0].state).toBe('checking');
      if (restart) {
        await waitFor(() => display(f, 'signed_out', 'failed'));
        await act(async () => { await f.auth.retry(); });
      }
      await waitFor(() => display(f, 'needs_profile'));
      expect(f.requests).toHaveLength(1);
    }
  });

  it('B3_holdAndRetry', async () => {
    const f = fixture();
    f.respondWith(async () => Response.json({ message: 'error' }, { status: 503 }));
    await signedOut(f);
    await act(async () => { await f.auth.signIn('google'); });
    display(f, 'account_provision_error', 'offline');

    f.respondWith(async () => Response.json(null));
    await act(async () => { await f.auth.retry(); });
    display(f, 'account_provision_error');

    const late = deferred<Response>();
    f.respondWith(() => late.promise);
    let retry!: Promise<void>;
    await act(async () => { retry = f.auth.retry(); await settle(); });
    display(f, 'checking');
    await tick(f, budget);
    await retry;
    display(f, 'account_provision_error', 'failed');
    await act(async () => { late.resolve(Response.json({ profile_completed_at: 'late' })); await settle(); });
    display(f, 'account_provision_error', 'failed');
  });

  it('B3_failedStalledPromotion', async () => {
    const f = fixture({ markerBytes: 'signed-out-v1' });
    await signedOut(f);
    f.file.rejectNextWrite();
    await act(async () => { await f.auth.signIn('google'); });
    display(f, 'account_provision_error', 'failed');

    const write = f.file.holdNext('write');
    let retry!: Promise<void>;
    await act(async () => { retry = f.auth.retry(); await write.arrived; });
    display(f, 'checking');
    await tick(f, budget);
    await retry;
    display(f, 'account_provision_error', 'failed');
    await act(async () => { write.release(); await f.marker.idle(); });
    display(f, 'account_provision_error', 'failed');
    await act(async () => { await f.auth.retry(); });
    display(f, 'needs_profile');
  });

  it('A9_route', async () => {
    const f = fixture();
    const committed = deferred<void>();
    const entering = deferred<void>();
    const promote: AuthHost['promote'] = async (...args) => {
      const result = await f.host.promote(...args);
      entering.resolve();
      await committed.promise;
      return result;
    };
    await signedOut(f, asHost(f, { promote }));
    let sign!: Promise<void>;
    await act(async () => { sign = f.auth.signIn('google'); await entering.promise; });
    expect(f.host.snapshot().state).toBe('signedIn');
    display(f, 'checking');
    await act(async () => { committed.resolve(); await sign; });
    display(f, 'needs_profile');
  });

  it('A12_unmount', async () => {
    for (const phase of ['preparing', 'exchanging']) {
      const f = fixture();
      await signedOut(f);
      const hold = phase === 'preparing' ? f.native.hold(op => op.op === 'delete') : f.factory.hold(isGrant);
      await act(async () => { void f.auth.signIn('google'); await hold.arrived; });
      expect(f.host.snapshot().attempt?.phase).toBe(phase);
      await f.unmount();
      const abandoned = f.host.snapshot();
      await act(async () => { hold.release(tokenResponse()); await settle(); });
      expect(abandoned.state).toBe('signedOut');
      expect(abandoned.outcome?.kind).toBe('abandon');
      expect(f.requests).toHaveLength(0);
    }

    const f = fixture();
    let unmount: (() => void) | undefined;
    const stop = f.host.subscribe(() => {
      if (f.host.snapshot().attempt?.phase === 'preparing') unmount?.();
    });
    let cleanedUpDuringDelivery = false;
    let subscribed = true;
    const host = asHost(f, {
      subscribe(listener) {
        const unregister = f.host.subscribe(listener);
        return () => { subscribed = false; unregister(); };
      },
      beginAttempt(input) {
        const admission = f.host.beginAttempt(input);
        cleanedUpDuringDelivery = !subscribed;
        return admission;
      },
    });
    // Deliver the real layout cleanup synchronously in the host round. The
    // test renderer normally defers its unmount until that round has finished.
    const layout = React.useLayoutEffect;
    const spy = jest.spyOn(React, 'useLayoutEffect').mockImplementation((effect, deps) => {
      layout(() => {
        const cleanup = effect();
        if (!deps?.includes(host) || !cleanup) return cleanup;
        unmount = () => { unmount = undefined; cleanup(); };
        return () => { unmount?.(); };
      }, deps);
    });
    try {
      await signedOut(f, host);
      await act(async () => { await f.auth.signIn('google'); });
      expect(cleanedUpDuringDelivery).toBe(true);
      await f.subs.next(s => s.state === 'signedOut');
      expect(f.host.snapshot().outcome?.kind).toBe('abandon');
      expect(f.factory.requests.filter(request => isGrant(request.url))).toHaveLength(0);
    } finally {
      stop();
      await f.unmount();
      spy.mockRestore();
    }
  });

  it('B4_readDisposition', async () => {
    const f = fixture();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    await signedIn(f, asHost(f, { readSession: read }));
    for (const [result, first, second] of [
      [refused, 'failed', 'offline'], [discard, 'failed', 'offline'], [fault, 'offline', 'offline'],
      [{ kind: 'timeout', deadline: budget } as const, 'failed', 'failed'],
    ] as const) {
      read.mockResolvedValueOnce(result);
      await act(async () => { await f.auth.retry(); });
      display(f, 'account_provision_error', first);
      expect(f.host.ownerHandle()).not.toBeNull();

      read.mockResolvedValueOnce(fresh).mockResolvedValueOnce(result);
      await act(async () => { await f.auth.retry(); });
      display(f, 'account_provision_error', second);
      expect(f.host.ownerHandle()).not.toBeNull();
    }
    await f.raw.removeItem(f.storageKey);
    read.mockResolvedValueOnce(absent);
    await act(async () => { await f.auth.retry(); await settle(); });
    display(f, 'signed_out');
  });

  it('B4_sameBudget', async () => {
    const f = fixture();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    const end = jest.fn<AuthHost['endSession']>((...args) => f.host.endSession(...args));
    await signedIn(f, asHost(f, { readSession: read, endSession: end }));
    read.mockClear();
    read.mockResolvedValueOnce(absent)
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce({ ...fresh, accessToken: 'changed' })
      .mockResolvedValueOnce({ ...fresh, accessToken: 'changed' })
      .mockResolvedValueOnce({ ...fresh, accessToken: 'changed' });
    end.mockImplementationOnce(async () => { f.clock.advance(2_000); return 'live'; });
    await act(async () => { await f.auth.retry(); });
    display(f, 'needs_profile');
    expect(read.mock.calls.map(([, , options]) => options?.deadline)).toEqual(Array(5).fill(budget));
    expect(end.mock.calls[0]?.[1]?.deadline).toBe(budget);

    for (const [outcome, notice] of [['transient', 'offline'], ['timeout', 'failed']] as const) {
      read.mockResolvedValueOnce(fresh).mockResolvedValueOnce(absent);
      end.mockResolvedValueOnce(outcome);
      await act(async () => { await f.auth.retry(); });
      display(f, 'account_provision_error', notice);
    }
  });

  it('B4_heldTokenLookup', async () => {
    const f = fixture();
    await signedIn(f);
    const sdk = f.clients.at(-1)!;
    const original = sdk.getSession.bind(sdk);
    const entered = deferred<void>();
    const release = deferred<void>();
    let reads = 0;
    jest.spyOn(sdk, 'getSession').mockImplementation(async () => {
      reads++;
      if (reads === 2) { entered.resolve(); await release.promise; }
      return original();
    });
    let done!: ReturnType<typeof callback>;
    await act(async () => { done = callback(f.auth.retry()); await entered.promise; });
    await tick(f, budget);
    expect(done).toHaveBeenCalledTimes(1);
    display(f, 'account_provision_error', 'failed');
    await act(async () => { release.resolve(); await settle(); });
    expect(f.requests).toHaveLength(1);
  });

  it('B4_heldResponseBody', async () => {
    const f = fixture();
    await signedIn(f);
    const reading = deferred<void>();
    const body = deferred<string>();
    f.respondWith(async () => {
      const response = new Response();
      response.text = () => { reading.resolve(); return body.promise; };
      return response;
    });
    let done!: ReturnType<typeof callback>;
    await act(async () => { done = callback(f.auth.retry()); await reading.promise; });
    await tick(f, budget);
    expect(done).toHaveBeenCalledTimes(1);
    display(f, 'account_provision_error', 'failed');
    await act(async () => { body.resolve(JSON.stringify({ profile_completed_at: 'late' })); await settle(); });
    display(f, 'account_provision_error', 'failed');
    expect(f.requests).toHaveLength(2);
  });

  it('B5_failedSaveChecks', async () => {
    for (const position of ['entry', 'completion', 'refusal', 'deadline', 'active', 'remount'] as const) {
      const f = fixture();
      const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
      const host = asHost(f, { readSession: read });
      await signedIn(f, host);
      const original = f.factory.options.at(-1)!.storage;
      const fail = async () => {
        f.native.rejectNext(op => op.op === 'set');
        await Promise.resolve(original.setItem(f.storageKey, sessionJson({ access_token: 'failed-save' }))).catch(() => undefined);
        expect(f.host.sessionStatus(f.host.ownerHandle())).toBe('unpersisted');
      };
      if (position === 'completion' || position === 'refusal' || position === 'deadline') {
        const entered = deferred<void>();
        const release = deferred<Read>();
        read.mockImplementationOnce(() => { entered.resolve(); return release.promise; });
        let retry!: Promise<void>;
        await act(async () => { retry = f.auth.retry(); await entered.promise; await fail(); });
        if (position === 'deadline') {
          await tick(f, budget);
          release.resolve(fresh);
        } else {
          await act(async () => { release.resolve(position === 'completion' ? fresh : refused); await retry; });
        }
        await retry;
      } else {
        await fail();
        if (position === 'entry') await act(async () => { await f.auth.refresh(); });
        if (position === 'active') {
          await act(async () => { f.appState.set('active'); await new Promise(resolve => setTimeout(resolve, 0)); });
        }
        if (position === 'remount') { await f.unmount(); await f.mount({ host }); }
      }
      await waitFor(() => display(f, 'signed_out'));
      expect(f.host.ownerHandle()).toBeNull();
    }
  });

  it('B5_promotingRemount', async () => {
    const f = fixture();
    await signedOut(f);
    const preclear = f.native.hold(op => op.op === 'delete');
    await act(async () => { void f.auth.signIn('google'); await preclear.arrived; });
    const write = f.file.holdNext('write');
    await act(async () => { preclear.release(); await f.subs.next(s => s.attempt?.phase === 'promoting'); });
    await write.arrived;
    await f.unmount();
    const storage = f.factory.options.at(-1)!.storage;
    f.native.rejectNext(op => op.op === 'set');
    await Promise.resolve(storage.setItem(f.storageKey, sessionJson())).catch(() => undefined);
    await f.mount();
    await waitFor(() => display(f, 'signed_out'));
    expect(f.host.ownerHandle()).toBeNull();
    await act(async () => { write.release(); await settle(); });
  });

  it('B6_cleanupRetry', async () => {
    for (const kind of ['ended', 'abandon'] as const) {
      const f = fixture();
      const retryCleanup = jest.fn<AuthHost['retryCleanup']>((...args) => f.host.retryCleanup(...args));
      const host = asHost(f, { retryCleanup });
      if (kind === 'ended') await signedIn(f, host);
      else await signedOut(f, host);
      let heldGrant: ReturnType<Fixture['factory']['hold']> | undefined;
      if (kind === 'ended') await f.raw.removeItem(f.storageKey);
      else {
        heldGrant = f.factory.hold(isGrant);
        await act(async () => { void f.auth.signIn('google'); await heldGrant!.arrived; });
      }
      const removal = f.native.hold(op => op.op === 'delete' && op.key === f.storageKey);
      if (kind === 'ended') {
        await act(async () => { void f.host.endSession(f.host.ownerHandle()!); await removal.arrived; });
      } else {
        await tick(f, budget);
        await removal.arrived;
      }
      display(f, 'checking');
      await tick(f, budget);
      display(f, kind === 'ended' ? 'signed_out' : 'account_provision_error', 'failed');
      const outcome = f.host.snapshot().outcome!;
      let done!: ReturnType<typeof callback>;
      try {
        await act(async () => { done = callback(f.auth.retry()); await f.auth.retry(); });
        expect(retryCleanup.mock.calls).toEqual([[outcome.id, outcome.request?.seq]]);
        display(f, 'checking');
        await tick(f, budget);
        display(f, kind === 'ended' ? 'signed_out' : 'account_provision_error', 'failed');
        expect(done).toHaveBeenCalledTimes(1);
      } finally {
        await act(async () => { removal.release(); heldGrant?.release(tokenResponse()); await settle(); });
      }
    }
  });

  it('B7_replayedTermination', async () => {
    const f = fixture();
    const round = deferred<Read>();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    await signedIn(f, asHost(f, { readSession: read }));
    read.mockClear().mockImplementationOnce(() => round.promise).mockResolvedValueOnce(absent);
    await f.raw.removeItem(f.storageKey);
    await events(f, 'SIGNED_OUT');
    await events(f, 'SIGNED_OUT', 'SIGNED_OUT');
    expect(read.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination']);
    display(f, 'needs_profile');
    await act(async () => { round.resolve(fresh); await settle(); });
    await waitFor(() => display(f, 'signed_out'));
    expect(read.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination', 'termination']);

    const replay = fixture();
    const derive = jest.fn<AuthHost['readSession']>((...args) => replay.host.readSession(...args));
    await signedIn(replay, asHost(replay, { readSession: derive }));
    await replay.raw.removeItem(replay.storageKey);
    derive.mockImplementationOnce(async () => { await replay.emit('SIGNED_OUT'); return refused; });
    await act(async () => { await replay.auth.refresh(); });
    await waitFor(() => display(replay, 'signed_out'));
    expect(derive.mock.calls.map(([, purpose]) => purpose).slice(-2)).toEqual(['derive', 'termination']);
  });

  it('B7_faultsAndOwedCheck', async () => {
    const f = fixture();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    const end = jest.fn<AuthHost['endSession']>(async () => 'live');
    await signedIn(f, asHost(f, { readSession: read, endSession: end }));
    read.mockResolvedValueOnce(discard);
    await events(f, 'SIGNED_OUT');
    display(f, 'needs_profile');
    for (const result of [refused, fault, { kind: 'timeout', deadline: budget }] as const) {
      read.mockResolvedValueOnce(result);
      await events(f, 'SIGNED_OUT');
      display(f, 'needs_profile', 'offline');
      read.mockClear().mockResolvedValueOnce(absent);
      await act(async () => { await f.auth.refresh(); });
      expect(read.mock.calls[0]?.[1]).toBe('termination');
      display(f, 'needs_profile');
    }
    read.mockResolvedValueOnce(absent);
    end.mockResolvedValueOnce('transient');
    await events(f, 'SIGNED_OUT');
    display(f, 'needs_profile', 'offline');

    const active = fixture();
    const stalled = deferred<Read>();
    const activeRead = jest.fn<AuthHost['readSession']>((...args) => active.host.readSession(...args));
    await signedIn(active, asHost(active, { readSession: activeRead }));
    activeRead.mockClear().mockImplementationOnce(() => stalled.promise);
    await act(async () => { active.appState.set('active'); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(activeRead.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination']);
    await tick(active, budget);
    display(active, 'needs_profile', 'offline');
    await events(active, 'SIGNED_OUT');
    display(active, 'needs_profile');
    await act(async () => { stalled.resolve(absent); await settle(); });
    expect(active.host.snapshot().state).toBe('signedIn');
  });

  it('B7_obsoleteTermination', async () => {
    const f = fixture();
    const round = deferred<Read>();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    const end = jest.fn<AuthHost['endSession']>((...args) => f.host.endSession(...args));
    const host = asHost(f, { readSession: read, endSession: end });
    await signedIn(f, host);
    read.mockImplementationOnce(() => round.promise);
    await events(f, 'SIGNED_OUT');
    await f.unmount();
    await f.mount({ host });
    await waitFor(() => display(f, 'needs_profile'));
    await act(async () => { round.resolve(absent); await settle(); });
    expect(end).not.toHaveBeenCalled();
    display(f, 'needs_profile');
  });

  it('B8_terminationFirst', async () => {
    const f = fixture();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    await signedIn(f, asHost(f, { readSession: read }));
    read.mockClear();
    await events(f, 'TOKEN_REFRESHED', 'SIGNED_OUT');
    await waitFor(() => expect(read.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination', 'derive', 'derive']));
  });

  it('B8_committedCutoff', async () => {
    const f = fixture();
    const delivering = deferred<void>();
    const write = deferred<void>();
    let buffered: (() => void) | undefined;
    const onEvent: AuthHost['onEvent'] = listener => f.host.onEvent(event => {
      if (event.kind === 'auth' && buffered === undefined) {
        buffered = () => listener(event);
        delivering.resolve();
      }
    });
    await signedOut(f, asHost(f, { onEvent, promote: async (...args) => {
      await write.promise;
      return f.host.promote(...args);
    } }));
    let sign!: Promise<void>;
    await act(async () => { sign = f.auth.signIn('google'); await f.subs.next(s => s.attempt?.phase === 'provisioning'); });
    await events(f, 'TOKEN_REFRESHED');
    await delivering.promise;
    await act(async () => { write.resolve(); await sign; });
    expect(f.host.snapshot().committedRev).toBeGreaterThan(0);
    await act(async () => { buffered!(); await settle(); });
    expect(f.requests).toHaveLength(1);
  });

  it('B8_queuedRefresh', async () => {
    const f = fixture();
    const first = deferred<Read>();
    const second = deferred<Read>();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    await signedIn(f, asHost(f, { readSession: read }));
    read.mockClear().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    await events(f, 'SIGNED_OUT');
    await events(f, 'SIGNED_OUT', 'SIGNED_OUT');
    let a!: ReturnType<typeof callback>;
    let b!: ReturnType<typeof callback>;
    await act(async () => { a = callback(f.auth.refresh()); b = callback(f.auth.refresh()); });
    display(f, 'needs_profile');
    expect(a).not.toHaveBeenCalled();
    await act(async () => { first.resolve(fresh); await settle(); });
    expect(read.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination', 'termination']);
    expect(b).not.toHaveBeenCalled();
    await act(async () => { second.resolve(fresh); await settle(); });
    await waitFor(() => expect(a).toHaveBeenCalledTimes(1));
    expect(b).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination', 'termination', 'derive', 'derive']);

    const retired = deferred<Read>();
    read.mockClear().mockImplementationOnce(() => retired.promise);
    await events(f, 'SIGNED_OUT');
    let queued!: Promise<void>;
    await act(async () => { queued = f.auth.refresh(); });
    const handle = f.host.ownerHandle()!;
    await f.raw.removeItem(f.storageKey);
    await act(async () => { await f.host.endSession(handle); await queued; retired.resolve(fresh); await settle(); });
    await waitFor(() => display(f, 'signed_out'));
    expect(read.mock.calls.map(([, purpose]) => purpose)).toEqual(['termination']);
  });

  it('B9_liveHeldAndRemount', async () => {
    const f = fixture();
    f.respondWith(async () => Response.json(null));
    await signedOut(f);
    await act(async () => { await f.auth.signIn('google'); await settle(); });
    display(f, 'account_provision_error');
    await events(f, 'TOKEN_REFRESHED', 'SIGNED_OUT');
    await act(async () => { await f.auth.refresh(); });
    expect(f.requests).toHaveLength(1);
    display(f, 'account_provision_error');
    await f.unmount();
    f.respondWith(async () => Response.json({ profile_completed_at: null }));
    const first = f.values.length;
    await f.mount();
    expect(f.values[first].state).toBe('checking');
    await waitFor(() => display(f, 'needs_profile'));
    expect(f.requests).toHaveLength(2);
  });

  it('B9_firstOwnerRows', async () => {
    for (const phase of ['provisioning', 'held', 'signedIn']) {
      const f = fixture();
      if (phase === 'signedIn') await f.toSignedIn();
      else {
        f.host.start();
        await f.subs.next(s => s.state === 'signedOut');
        if (phase === 'held') await beginHeld(f);
        else await f.host.beginAttempt({ token: 'admitted' })!.result;
      }
      await f.mount();
      expect(f.values[0].state).toBe('checking');
      await waitFor(() => display(f, 'needs_profile'));
      expect(f.requests).toHaveLength(1);
    }
  });

  it('B10_unmountAbortsDerive', async () => {
    for (const phase of ['provisioning', 'held'] as const) {
      const f = fixture();
      f.host.start();
      await f.subs.next(s => s.state === 'signedOut');
      if (phase === 'held') await beginHeld(f);
      else await f.host.beginAttempt({ token: 'provisioning' })!.result;
      const sdk = f.clients.at(-1)!;
      const original = sdk.getSession.bind(sdk);
      const entered = deferred<void>();
      const release = deferred<void>();
      let reads = 0;
      jest.spyOn(sdk, 'getSession').mockImplementation(async () => {
        if (++reads === 2) { entered.resolve(); await release.promise; }
        return original();
      });
      const invalidateDerive = jest.fn(f.host.invalidateDerive);
      await f.mount({ host: asHost(f, { invalidateDerive }) });
      await entered.promise;
      await f.unmount();
      expect(invalidateDerive).toHaveBeenCalledTimes(1);
      await act(async () => { release.resolve(); await settle(); });
      expect(f.requests).toHaveLength(0);
      expect(f.host.snapshot().attempt?.phase).toBe(phase);
    }
  });

  it('B10_promotingContinues', async () => {
    const f = fixture({ markerBytes: 'signed-out-v1' });
    await signedOut(f);
    const write = f.file.holdNext('write');
    let sign!: Promise<void>;
    await act(async () => { sign = f.auth.signIn('google'); await write.arrived; });
    expect(f.host.snapshot().attempt?.phase).toBe('promoting');
    await f.unmount();
    await sign;
    await f.mount();
    display(f, 'checking');
    await act(async () => { write.release(); await f.subs.next(s => s.state === 'signedIn'); });
    await waitFor(() => display(f, 'needs_profile'));

    for (const outcome of ['held', 'ended'] as const) {
      const pending = fixture({ markerBytes: 'signed-out-v1' });
      await signedOut(pending);
      const write = pending.file.holdNext('write');
      await act(async () => { void pending.auth.signIn('google'); await write.arrived; });
      await pending.unmount();
      await pending.mount();
      display(pending, 'checking');
      if (outcome === 'held') {
        await act(async () => { write.fail(); await pending.subs.next(s => s.attempt?.phase === 'held'); });
        display(pending, 'account_provision_error', 'failed');
      } else {
        await pending.raw.removeItem(pending.storageKey);
        await act(async () => {
          await pending.host.endSession(pending.host.ownerHandle()!);
          write.release();
          await settle();
        });
        await waitFor(() => display(pending, 'signed_out'));
      }
      expect(pending.requests).toHaveLength(1);
    }
  });

  it('B11_retryDispatch', async () => {
    const f = fixture();
    await signedOut(f);
    await act(async () => { await f.auth.retry(); await f.auth.refresh(); });
    expect(f.requests).toHaveLength(0);
    const retained = f.auth;
    await act(async () => { await f.auth.signIn('google'); });
    display(f, 'needs_profile');
    f.respondWith(async () => Response.json({ profile_completed_at: 'complete' }));
    await act(async () => { await f.auth.retry(); });
    display(f, 'ready_to_browse');
    f.respondWith(async () => Response.json({ profile_completed_at: null }));
    await act(async () => { await f.auth.retry(); });
    display(f, 'needs_profile');
    await f.unmount();
    await act(async () => { await retained.retry(); await retained.refresh(); await retained.signIn('google'); });
    expect(f.requests).toHaveLength(3);

    const failed = fixture();
    const retryCleanup = jest.fn<AuthHost['retryCleanup']>(() => null);
    failed.factory.respond(isGrant, () => Response.json({ message: 'rejected' }, { status: 400 }));
    const grant = failed.factory.hold(isGrant);
    await signedOut(failed, asHost(failed, { retryCleanup }));
    await act(async () => { void failed.auth.signIn('google'); await grant.arrived; });
    failed.native.rejectNext(op => op.op === 'delete' && op.key === failed.storageKey);
    await act(async () => {
      grant.release(Response.json({ message: 'rejected' }, { status: 400 }));
      await failed.subs.next(s => s.outcome?.kind === 'abandon' && s.outcome.result === 'incomplete');
    });
    display(failed, 'account_provision_error', 'failed');
    await act(async () => { await failed.auth.retry(); });
    expect(retryCleanup).toHaveBeenCalledTimes(1);
    display(failed, 'account_provision_error', 'failed');
  });

  it('B12_publicationFence', async () => {
    const f = fixture();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    const status = jest.fn(f.host.sessionStatus);
    const host = asHost(f, { readSession: read, sessionStatus: status });
    await signedIn(f, host);
    status.mockReturnValue('none');
    f.respondWith(async () => Response.json({ profile_completed_at: 'would-open' }));
    await act(async () => { await f.auth.refresh(); });
    display(f, 'needs_profile');
    status.mockImplementation(f.host.sessionStatus);
    await act(async () => { await f.auth.refresh(); });
    display(f, 'ready_to_browse');

    const late = deferred<Read>();
    const checking = deferred<void>();
    const priorRequests = f.requests.length;
    read.mockResolvedValueOnce(fresh).mockImplementationOnce(() => { checking.resolve(); return late.promise; });
    f.respondWith(async () => Response.json({ profile_completed_at: null }));
    let refreshing!: Promise<void>;
    await act(async () => { refreshing = f.auth.refresh(); await checking.promise; });
    await act(async () => { f.host.beginSignOut(run); await refreshing; late.resolve(fresh); await settle(); });
    display(f, 'checking');
    expect(f.requests).toHaveLength(priorRequests + 1);
    expect(f.values.at(-1)?.state).not.toBe('needs_profile');

    const recovering = fixture();
    let statusReads = 0;
    let committed = false;
    await signedOut(recovering, asHost(recovering, {
      async promote(...args) {
        const verdict = await recovering.host.promote(...args);
        committed = verdict === 'committed';
        return verdict;
      },
      sessionStatus(handle) {
        if (committed && ++statusReads <= 3) return 'none';
        return recovering.host.sessionStatus(handle);
      },
    }));
    await act(async () => { await recovering.auth.signIn('google'); });
    await waitFor(() => display(recovering, 'needs_profile'));
    expect(recovering.requests).toHaveLength(2);
  });

  it('B12_committedDeadlineAndRevision', async () => {
    for (const unmount of [false, true]) {
      const f = fixture();
      const ready = deferred<void>();
      const release = deferred<void>();
      const host = asHost(f, { promote: async (...args) => {
        const result = await f.host.promote(...args);
        ready.resolve();
        await release.promise;
        return result;
      } });
      await signedOut(f, host);
      let signing!: Promise<void>;
      await act(async () => { signing = f.auth.signIn('google'); await ready.promise; });
      if (unmount) {
        await f.unmount();
        await signing;
      } else {
        await tick(f, budget);
        display(f, 'checking');
      }
      await act(async () => { release.resolve(); await signing; });
      if (unmount) {
        expect(f.values.some(value => value.state === 'needs_profile')).toBe(false);
        await f.mount({ host });
        await waitFor(() => display(f, 'needs_profile'));
        expect(f.requests).toHaveLength(2);
      } else {
        display(f, 'needs_profile');
        expect(f.requests).toHaveLength(1);
      }
    }
  });

  it('B13_faultSettlement', async () => {
    const f = fixture();
    const read = jest.fn<AuthHost['readSession']>((...args) => f.host.readSession(...args));
    const fail = () => { throw Error('injected step fault'); };
    const dataClient = jest.fn(f.host.dataClient);
    const isOwner = jest.fn(f.host.isOwner);
    await signedIn(f, asHost(f, { readSession: read, dataClient, isOwner }));
    dataClient.mockImplementationOnce(fail);
    await act(async () => { await expect(f.auth.retry()).resolves.toBeUndefined(); });
    display(f, 'account_provision_error', 'offline');
    read.mockRejectedValueOnce(Error('injected read rejection'));
    await act(async () => { await expect(f.auth.retry()).resolves.toBeUndefined(); });
    display(f, 'account_provision_error', 'offline');
    read.mockImplementationOnce(fail);
    await events(f, 'SIGNED_OUT');
    display(f, 'account_provision_error', 'offline');
    await act(async () => { await f.auth.refresh(); });
    display(f, 'needs_profile');
    isOwner.mockImplementationOnce(fail);
    await act(async () => { await expect(f.auth.refresh()).resolves.toBeUndefined(); });
    display(f, 'account_provision_error', 'offline');
  });

  it('B13_refusedAttemptDerive', async () => {
    for (const throws of [false, true]) {
      const f = fixture();
      const beginDerive = jest.fn<AuthHost['beginDerive']>((...args) => f.host.beginDerive(...args));
      beginDerive.mockImplementationOnce(() => {
        if (throws) throw Error('injected beginDerive fault');
        return null;
      });
      await signedOut(f, asHost(f, { beginDerive }));
      await act(async () => { await expect(f.auth.signIn('google')).resolves.toBeUndefined(); });
      display(f, 'checking');
      expect(beginDerive).toHaveBeenCalledTimes(1);
      await act(async () => { await f.auth.retry(); });
      expect(beginDerive).toHaveBeenCalledTimes(1);
      await tick(f, budget);
      display(f, 'account_provision_error', 'failed');
      await act(async () => { await f.auth.retry(); });
      display(f, 'needs_profile');
    }
  });
});
