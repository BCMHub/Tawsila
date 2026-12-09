import { afterEach, expect, it, jest } from '@jest/globals';
import { act, waitFor } from '@testing-library/react-native';
import { createHostProviderFixture, isGrant } from '../helpers/hostProviderFixture';
import { sessionJson, tokenResponse } from './host/harness';
import { sdkInternals } from './host/host2Harness';

type Fixture = ReturnType<typeof createHostProviderFixture>;
type Options = Parameters<typeof createHostProviderFixture>[0];
const fixtures = new Set<Fixture>();
const budget = 15_000;

function fixture(options?: Options) {
  const f = createHostProviderFixture(options);
  fixtures.add(f);
  return f;
}

async function teardown(f: Fixture) {
  await f.teardown();
  fixtures.delete(f);
}

afterEach(async () => {
  for (const f of fixtures) await teardown(f);
  jest.useRealTimers();
});

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function drain() {
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

async function events(f: Fixture, ...names: Parameters<Fixture['emit']>[0][]) {
  await act(async () => {
    for (const name of names) await f.emit(name);
    await new Promise(resolve => setTimeout(resolve, 0));
    await drain();
  });
}

async function tick(f: Fixture, ms = budget) {
  await act(async () => { f.clock.advance(ms); await drain(); });
}

async function signedIn(f: Fixture) {
  await f.toSignedIn();
  await f.mount();
  await waitFor(() => expect(f.auth.state).not.toBe('checking'));
}

function clears(f: Fixture, from: number) {
  return f.probe.since(from).filter(({ op, key }) => op === 'removeItem' && key === f.storageKey).length;
}

const failedRow = () => Response.json({ message: 'offline' }, { status: 503 });
const incompleteRow = () => Response.json({ profile_completed_at: null });

it('retry during termination cannot strand busy or swallow future events', async () => {
  const f = fixture(); f.respondWith(async () => failedRow());
  await signedIn(f);
  const held = gate(); const retryRead = gate();
  const client = f.clients[0];
  const read = client.getSession.bind(client);
  jest.spyOn(client, 'getSession')
    .mockImplementationOnce(async () => { const result = await read(); await held.promise; return result; })
    .mockImplementationOnce(async () => { const result = await read(); await retryRead.promise; return result; });
  await f.raw.removeItem(f.storageKey);
  const mark = f.probe.mark();
  await events(f, 'SIGNED_OUT');
  let retry!: Promise<void>;
  await act(async () => {
    retry = f.auth.retry(); await drain();
    held.resolve(); await drain();
    retryRead.resolve(); await retry; await drain();
  });
  expect(f.auth.state).toBe('signed_out');
  expect(clears(f, mark)).toBe(1);
  expect(f.native.map.size).toBe(0);
  f.respondWith(async () => incompleteRow());
  await act(async () => { await f.auth.signIn('google'); });
  expect(f.factory.requests.filter(({ url }) => isGrant(url))).toHaveLength(1);
  const newRead = jest.spyOn(f.clients.at(-1)!, 'getSession');
  const before = newRead.mock.calls.length;
  await events(f, 'TOKEN_REFRESHED');
  expect(newRead.mock.calls.length).toBeGreaterThan(before);
});

it('committed exchange resets termination deduplication before its derive times out', async () => {
  const f = fixture();
  await signedIn(f);
  await f.raw.removeItem(f.storageKey);
  const firstMark = f.probe.mark();
  await events(f, 'SIGNED_OUT');
  const firstClearCount = clears(f, firstMark);
  const held = gate(); const entered = gate();
  f.respondWith(async () => { entered.resolve(); await held.promise; return incompleteRow(); });
  let pending!: Promise<void>;
  await act(async () => { pending = f.auth.signIn('google'); await entered.promise; });
  await tick(f);
  await act(async () => { held.resolve(); await pending; });
  await f.raw.removeItem(f.storageKey); f.native.map.set(f.storageKey + '-user', 'residue');
  const beforeEvent = f.probe.mark();
  const read = jest.spyOn(f.clients.at(-1)!, 'getSession');
  const beforeRead = read.mock.calls.length;
  await events(f, 'SIGNED_OUT');
  expect(read).toHaveBeenCalledTimes(beforeRead);
  expect(f.auth.state).toBe('account_provision_error');
  await act(async () => { await f.auth.retry(); await drain(); });
  expect(f.auth.state).toBe('signed_out'); expect(f.native.map.size).toBe(0);
  expect(firstClearCount + clears(f, beforeEvent)).toBe(2);
});

it('late initialize cannot release a newer retry guard', async () => {
  const f = fixture(); const first = gate(), second = gate(); let rows = 0;
  f.respondWith(async () => { if (++rows === 1) await first.promise; else await second.promise; return failedRow(); });
  await f.toSignedIn();
  await f.mount();
  await waitFor(() => expect(rows).toBe(1));
  await tick(f);
  const read = jest.spyOn(f.clients[0], 'getSession');
  let pending!: Promise<void>;
  await act(async () => { pending = f.auth.retry(); await drain(); first.resolve(); await drain(); });
  const before = read.mock.calls.length;
  await events(f, 'TOKEN_REFRESHED');
  expect(read).toHaveBeenCalledTimes(before);
  await act(async () => { second.resolve(); await pending; });
});

it('seeded interleavings preserve ownership, session authority, cleanup and late-answer isolation', async () => {
  jest.useFakeTimers();
  for (let seed = 1; seed <= 250; seed++) {
    let rng = seed;
    const random = (n: number) => { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; return rng % n; };
    let chaotic = true, deadline = 0, serial = 0;
    const legitimate = new Set(['at-1']);
    const trace: unknown[] = [];
    const pending: Promise<void>[] = [];
    const gates: (() => void)[] = [];
    const delay = async () => {
      if (!chaotic) return;
      const choice = random(8);
      if (choice === 0) throw Error('synthetic offline');
      if (choice < 4) {
        const held = gate(); gates.push(held.resolve);
        setTimeout(held.resolve, choice === 1 ? 30 : random(12));
        await held.promise;
      }
    };
    const f = fixture({
      providers: { google: async () => {
        await delay(); deadline = f.clock.clock.now() + budget; return { idToken: 'fixture' };
      } },
      wrapAuthClient(client) {
        const read = client.getSession.bind(client);
        client.getSession = async () => {
          const snapshot = await read();
          trace.push(['read', f.clock.clock.now(), snapshot.data.session?.access_token]);
          await delay();
          trace.push(['answer', f.clock.clock.now(), snapshot.data.session?.access_token]);
          return snapshot;
        };
        return client;
      },
    });
    f.respondWith(async () => { await delay(); return Response.json({ profile_completed_at: random(2) ? null : 'complete' }); });
    f.factory.respond(isGrant, async () => {
      await delay();
      const accessToken = `seed-${seed}-${++serial}`;
      if (f.clock.clock.now() < deadline) legitimate.add(accessToken);
      return tokenResponse({ access_token: accessToken, refresh_token: `refresh-${accessToken}` });
    });

    async function emit(event: Parameters<Fixture['emit']>[0]) {
      for (const client of f.clients) {
        const listeners = [...sdkInternals(client).stateChangeEmitters.values()];
        await Promise.all(listeners.map(listener => listener.callback(event, null)));
      }
    }
    async function flush(ms: number) {
      await drain();
      f.clock.advance(ms * 750);
      jest.advanceTimersByTime(ms);
      await drain();
    }
    const session = async () => {
      const client = f.clients.findLast(client => sdkInternals(client).stateChangeEmitters.size > 0);
      return client ? (await client.getSession()).data.session : null;
    };
    const remove = async () => {
      await f.raw.removeItem(f.storageKey);
      f.native.map.set(f.storageKey + '-user', 'residue');
    };

    if (seed % 2) {
      await f.marker.write('verified-v1');
      await f.raw.setItem(f.storageKey, sessionJson());
    }
    await f.mount();
    try {
      for (let step = 0; step < 28; step++) {
        await act(async () => {
          const action = random(8); trace.push([step, f.clock.clock.now(), action, f.auth.state]);
          switch (action) {
            case 0: pending.push(f.auth.signIn('google')); break;
            case 1: pending.push(f.auth.retry()); break;
            case 2: await emit('INITIAL_SESSION'); break;
            case 3: await emit('SIGNED_IN'); break;
            case 4: await emit('TOKEN_REFRESHED'); break;
            case 5: if (f.host.ownerHandle()) { await remove(); await emit('SIGNED_OUT'); } break;
            case 6: gates.shift()?.(); break;
          }
          await flush(random(15));
        });
      }
      chaotic = false;
      await act(async () => {
        for (let i = 0; i < 8; i++) { gates.splice(0).forEach(resolve => resolve()); await flush(40); }
        await Promise.all(pending);
      });
      if (f.auth.state === 'needs_profile' || f.auth.state === 'ready_to_browse') {
        const live = await session();
        if (live) expect(legitimate.has(live.access_token)).toBe(true);
        else expect(f.auth.notice).toBe('offline');
      }

      // Reach a committed owner before delivering a genuine revocation.
      if (f.auth.canRetry) await act(async () => { await f.auth.retry(); await drain(); });
      if (f.auth.state === 'signed_out') await act(async () => { await f.auth.signIn('google'); });
      expect(f.host.snapshot().state).toBe('signedIn');
      const mark = f.probe.mark();
      await act(async () => { await remove(); await emit('SIGNED_OUT'); await flush(1); });
      expect(f.auth.state).toBe('signed_out'); expect(f.native.map.size).toBe(0);
      expect(clears(f, mark)).toBeGreaterThan(0);

      // A subsequent operation proves the invocation released its lock.
      await act(async () => { await f.auth.signIn('google'); });
      expect(f.auth.state === 'needs_profile' || f.auth.state === 'ready_to_browse').toBe(true);
      if (f.auth.state === 'needs_profile' || f.auth.state === 'ready_to_browse') {
        const live = await session();
        expect(live).not.toBeNull(); expect(legitimate.has(live!.access_token)).toBe(true);
      }

      const late = gate();
      f.respondWith(async () => { await late.promise; return Response.json({ profile_completed_at: 'complete' }); });
      let retry!: Promise<void>;
      await act(async () => { retry = f.auth.retry(); await drain(); f.clock.advance(budget); });
      expect(f.auth.canRetry).toBe(true); const state = f.auth.state, notice = f.auth.notice;
      await act(async () => { late.resolve(); await retry; });
      expect(f.auth.state).toBe(state); expect(f.auth.notice).toBe(notice);
      f.respondWith(async () => incompleteRow());
      await act(async () => { await f.auth.retry(); }); expect(f.auth.state).toBe('needs_profile');
    } catch (error) {
      throw new Error(`Interleaving seed ${seed}: ${String(error)} trace=${JSON.stringify(trace)}`);
    } finally {
      await teardown(f);
      jest.clearAllTimers();
    }
  }
});
