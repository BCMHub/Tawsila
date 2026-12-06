import { expect } from '@jest/globals';
import { createAuthHost } from '../../../features/auth/host';
import type { AuthHostDeps } from '../../../features/auth/host';
import type { Snapshot } from '../../../features/auth/host/state';
import { createMarker } from '../../../features/auth/installGuard';
import { createSecureStorage } from '../../../features/auth/secureStorage';
import { createAdapterProbe, createAuthClientFactory, createClock, createFileDouble, createNativeStore, sessionJson, STORAGE_KEY } from './harness';

type TestHostOptions = Pick<Partial<AuthHostDeps>, 'storageKey' | 'lifecycle'> & {
  markerBytes?: string | null;
  clockStart?: number;
  chunkSize?: number;
};

export function createTestHost(opts: TestHostOptions = {}) {
  const storageKey = opts.storageKey ?? STORAGE_KEY;
  const native = createNativeStore();
  const raw = createSecureStorage(native.store, { chunkSize: opts.chunkSize });
  const probe = createAdapterProbe(raw);
  const file = createFileDouble(opts.markerBytes ?? null);
  const marker = createMarker(file.getFile);
  const clock = createClock(opts.clockStart);
  const factory = createAuthClientFactory();
  const deps: AuthHostDeps = {
    newAuthClient: factory.newAuthClient,
    rawStorage: probe.adapter,
    storageKey,
    marker,
    clock: clock.clock,
    lifecycle: opts.lifecycle,
  };
  const host = createAuthHost(deps);
  const rounds: Snapshot[] = [];
  const waiters = new Set<{ pred: (snapshot: Snapshot) => boolean; resolve: (snapshot: Snapshot) => void }>();
  host.subscribe(() => {
    const snapshot = host.snapshot();
    rounds.push(snapshot);
    for (const waiter of waiters) {
      if (waiter.pred(snapshot)) {
        waiters.delete(waiter);
        waiter.resolve(snapshot);
      }
    }
  });

  const subs = {
    rounds,
    next(pred: (snapshot: Snapshot) => boolean): Promise<Snapshot> {
      const current = rounds.at(-1);
      if (current && pred(current)) return Promise.resolve(current);
      return new Promise(resolve => { waiters.add({ pred, resolve }); });
    },
  };

  function assertClean(): void {
    expect([...native.map.keys()].filter(key => key.startsWith(storageKey))).toEqual([]);
  }

  async function toSignedIn(): Promise<void> {
    await marker.write('verified-v1');
    await raw.setItem(storageKey, sessionJson());
    host.start();
    await subs.next(snapshot => snapshot.state === 'signedIn');
  }

  async function toSigningOut(initial: unknown = { id: 'run', kind: 'signout', phase: 'requested' }) {
    await toSignedIn();
    const ticket = host.beginSignOut(initial);
    if (!ticket) throw new Error('test host: sign-out was not accepted');
    return ticket;
  }

  return { host, deps, storageKey, native, raw, probe, file, marker, clock, factory, subs, assertClean, toSignedIn, toSigningOut };
}
