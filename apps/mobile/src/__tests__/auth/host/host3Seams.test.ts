import 'react-native-url-polyfill/auto';
import { describe, expect, it, jest } from '@jest/globals';
import { AuthClient } from '@supabase/auth-js';
import { createClient } from '@supabase/supabase-js';
import { createCleanupQueue } from '../../../features/auth/host/cleanup';
import { createClients } from '../../../features/auth/host/clients';
import { createData } from '../../../features/auth/host/data';
import { createSession } from '../../../features/auth/host/session';
import { createHostCore, type CleanupTag, type HostCore } from '../../../features/auth/host/state';
import { newRecord, retireLive } from '../../../features/auth/host/views';
import { createClock, sessionJson, settle, STORAGE_KEY } from './harness';
import { createAppStateSource } from './host2Harness';
import { createTestHost } from './testHost';

const projectUrl = 'https://host3-probe.example';
const publishableKey = 'test-publishable-key';

function postAbandon(core: HostCore): string {
  const seq = ++core.nextSeq;
  const id = `abandon:${seq}`;
  core.commit(() => {
    core.state = 'signedOut';
    core.mustClean ??= { since: seq };
    core.post({ id, kind: 'abandon', seq, notice: 'offline', canRetry: false });
  });
  return id;
}

function attach(core: HostCore, outcomeId: string, tag: CleanupTag): number {
  const seq = ++core.nextSeq;
  core.stageAttach({ seq, tag, outcomeId });
  core.commitAttach(seq);
  return seq;
}

function sessionFixture() {
  const f = createTestHost();
  const { clock, probe, storageKey, marker, factory } = f;
  const core = createHostCore({ clock: clock.clock, storageKey });
  const queue = createCleanupQueue({ core, raw: probe.adapter, storageKey, clock: clock.clock });
  const clients = createClients({ core, appState: createAppStateSource('background') });
  const session = createSession({ core, clients, rawStorage: probe.adapter, storageKey, clock: clock.clock, queue, marker });
  core.onDispose(() => retireLive(core));
  core.onDispose(queue.onDispose);
  core.onDispose(session.teardown);
  const record = newRecord(core, probe.adapter, factory.newAuthClient);
  const handle = core.makeOwner(record);
  core.commit(() => {
    core.current = record;
    core.state = 'signedIn';
  });
  return { ...f, core, record, handle, session, dispose: () => { core.dispose(); f.host.dispose(); } };
}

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

  it('A14_core_abandonClaim', () => {
    const core = createHostCore({ clock: createClock().clock, storageKey: STORAGE_KEY });
    const id = postAbandon(core);
    const seq = ++core.nextSeq;
    core.commitFallback({ seq, tag: { kind: 'abandon' }, outcomeId: id });

    expect(core.claimRetry(id, seq)).toBe(true);
    expect(core.retryPending()).toBe(true);
    core.releaseRetryClaim();
    expect(core.retryPending()).toBe(false);
  });

  it('A14_core_higherSeqReleasesBoundClaim', () => {
    const core = createHostCore({ clock: createClock().clock, storageKey: STORAGE_KEY });
    const id = postAbandon(core);
    const seq = attach(core, id, { kind: 'abandon' });
    core.publish(seq, 'deadline', 'incomplete');
    expect(core.claimRetry(id, seq)).toBe(true);
    const retrySeq = attach(core, id, { kind: 'retry' });

    core.publish(seq, 'completion', 'clean');
    expect(core.canAdmit()).toBe(true);
    expect(core.retryPending()).toBe(true);

    const laterId = postAbandon(core);
    const laterSeq = ++core.nextSeq;
    expect(laterSeq).toBeGreaterThan(retrySeq);
    core.commitFallback({ seq: laterSeq, tag: { kind: 'abandon' }, outcomeId: laterId });
    expect(core.retryPending()).toBe(false);
    expect(core.claimRetry(laterId, laterSeq)).toBe(true);
  });

  it('A15_core_postOutcomeKeepsAbandonSelected', () => {
    const core = createHostCore({ clock: createClock().clock, storageKey: STORAGE_KEY });
    const id = postAbandon(core);
    const seq = attach(core, id, { kind: 'abandon' });
    core.postOutcome({ id: 'caller-pending', kind: 'signout', phase: 'requested' });
    expect(core.snapshot().outcome).toMatchObject({ id, kind: 'abandon', result: 'pending', request: { seq } });

    core.publish(seq, 'completion', 'incomplete');
    core.postOutcome({ id: 'caller-incomplete', kind: 'signout', phase: 'requested' });
    expect(core.snapshot().outcome).toMatchObject({ id, kind: 'abandon', result: 'incomplete', obligation: 'incomplete' });
  });

  it('S1_45_retainedSnapshot', () => {
    const core = createHostCore({ clock: createClock().clock, storageKey: STORAGE_KEY });
    const initial = core.snapshot();
    expect(initial).toMatchObject({ attempt: null, committedRev: null });

    const visible: { id: string; phase: 'preparing' | 'exchanging'; notice: null } = {
      id: 'attempt:1', phase: 'preparing', notice: null,
    };
    core.commit(() => {
      core.state = 'attempt';
      core.attempt = visible;
    });
    const retained = core.snapshot();
    const preparing = { id: 'attempt:1', phase: 'preparing', notice: null };
    expect(retained).toMatchObject({ state: 'attempt', attempt: preparing, committedRev: null });
    expect(Object.isFrozen(retained.attempt)).toBe(true);

    visible.phase = 'exchanging';
    core.commit(() => { core.attempt = visible; });
    expect(core.snapshot()).toMatchObject({ attempt: { id: 'attempt:1', phase: 'exchanging', notice: null } });
    core.commit(() => {
      core.state = 'signedOut';
      core.attempt = null;
    });
    expect(core.snapshot()).toMatchObject({ attempt: null, committedRev: null });
    expect(retained).toMatchObject({ state: 'attempt', attempt: preparing, committedRev: null });
    expect(initial).toMatchObject({ state: 'starting', attempt: null, committedRev: null });
  });

  it('C6_classifyRejects', async () => {
    const f = sessionFixture();
    try {
      jest.spyOn(f.record.client, 'getSession').mockResolvedValueOnce({
        get data(): never { throw new Error('test classification fault'); },
        error: null,
      });
      let settled = false;
      const result = f.session.readSession(f.handle, 'derive').then(value => {
        settled = true;
        return value;
      });

      await settle();
      expect(settled).toBe(true);
      await expect(result).resolves.toEqual({ kind: 'transient', reason: 'fault', deadline: 15_000 });
      expect(f.core.lifecycleErrors).toBe(1);
      expect(f.clock.pending()).toBe(0);
    } finally {
      f.dispose();
    }
  });

  it('C6_throwAfterInert', async () => {
    const f = sessionFixture();
    try {
      jest.spyOn(f.marker, 'queueWrite').mockImplementationOnce(() => { throw new Error('test end fault'); });
      let settled = false;
      const results: string[] = [];
      void f.session.endSession(f.handle).then(value => {
        settled = true;
        results.push(value);
      });

      await settle();
      expect(settled).toBe(true);
      expect(f.clock.pending()).toBe(0);
      expect(f.core.isOwner(f.handle)).toBe(true);
      f.clock.advance(15_000);
      await settle();
      expect(results).toEqual(['transient']);
    } finally {
      f.dispose();
    }
  });

  it('C6_abortIsolation', async () => {
    const f = sessionFixture();
    try {
      await f.raw.setItem(f.storageKey, sessionJson());
      const restBase = `${projectUrl}/rest/v1/`;
      for (const end of ['abortIssuer', 'teardown'] as const) {
        const signals: AbortSignal[] = [];
        const response = Promise.withResolvers<Response>();
        const data = createData({
          core: f.core, dataUrl: projectUrl, publishableKey, restBase,
          transport: async (_input, init) => {
            signals.push(init!.signal!);
            return response.promise;
          },
        });
        const token = await data.accessToken();
        const init = { headers: { Authorization: `Bearer ${token}` } };
        const requests = [data.dataFetch(`${restBase}items`, init), data.dataFetch(`${restBase}items`, init)];
        const abort = jest.spyOn(AbortController.prototype, 'abort').mockImplementationOnce(() => {
          throw new Error('test abort fault');
        });
        try {
          expect(signals.map(signal => signal.aborted)).toEqual([false, false]);
          let abortError: unknown;
          try {
            data[end](f.record);
          } catch (error) {
            abortError = error;
          }
          expect(signals[1].aborted).toBe(true);
          expect(abortError).toBeUndefined();
        } finally {
          abort.mockRestore();
          response.resolve(Response.json([]));
          await Promise.all(requests);
          data.teardown();
        }
      }
    } finally {
      f.dispose();
    }
  });

  it('C6_invalidPurpose', async () => {
    const f = sessionFixture();
    try {
      await f.raw.setItem(f.storageKey, sessionJson());
      const mark = f.probe.mark();
      const now = jest.spyOn(f.clock.clock, 'now');
      const invalid = 'invalid' as unknown as Parameters<typeof f.session.readSession>[1];

      await expect(f.session.readSession(f.handle, invalid)).rejects.toThrow(TypeError);
      expect(now).not.toHaveBeenCalled();
      expect(f.probe.since(mark)).toEqual([]);
      expect(f.clock.pending()).toBe(0);
      await expect(f.session.readSession(f.handle, 'derive')).resolves.toMatchObject({ kind: 'session', userId: 'u1' });
    } finally {
      f.dispose();
    }
  });
});
