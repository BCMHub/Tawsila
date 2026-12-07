import type { Marker } from '../installGuard';
import { createCleanupQueue } from './cleanup';
import { createSignOut } from './signOut';
import { createStartup } from './startup';
import { createHostCore } from './state';
import type { Clock, HostCore, Lifecycle, NewAuthClient, StorageAdapter } from './state';
import { newDeadClient, newRecord, retireLive } from './views';

export type AuthHostDeps = Readonly<{
  newAuthClient: NewAuthClient;
  rawStorage: StorageAdapter;
  storageKey: string;
  marker: Marker;
  clock: Clock;
  lifecycle?: Partial<Lifecycle>;
}>;

export type AuthHost = Readonly<{
  start(): null | undefined;
  restart(): undefined | Promise<void>;
  snapshot: HostCore['snapshot'];
  subscribe: HostCore['subscribe'];
  ownerHandle: HostCore['ownerHandle'];
  isOwner: HostCore['isOwner'];
  onOwnershipLost: HostCore['onOwnershipLost'];
  canAdmit: HostCore['canAdmit'];
  postOutcome: HostCore['postOutcome'];
  beginSignOut: ReturnType<typeof createSignOut>['beginSignOut'];
  failedSince: ReturnType<typeof createSignOut>['failedSince'];
  finishSignOut: ReturnType<typeof createSignOut>['finishSignOut'];
  cleanup: ReturnType<typeof createSignOut>['cleanup'];
  dispose: HostCore['dispose'];
  readonly lifecycleErrors: number;
}>;

export function createAuthHost(deps: AuthHostDeps): AuthHost {
  const core = createHostCore(deps);
  core.onDispose(() => retireLive(core));
  const queue = createCleanupQueue({ core, raw: deps.rawStorage, storageKey: deps.storageKey, clock: deps.clock });
  core.onDispose(() => queue.onDispose());
  const signOut = createSignOut({ core, queue });
  const startup = createStartup({
    core, queue, marker: deps.marker, raw: deps.rawStorage, storageKey: deps.storageKey, clock: deps.clock,
    newRecord: () => newRecord(core, deps.rawStorage, deps.newAuthClient),
    newDeadClient: () => newDeadClient(deps.newAuthClient, deps.storageKey),
  });
  return Object.freeze({
    start: startup.start,
    restart: startup.restart,
    snapshot: core.snapshot,
    subscribe: core.subscribe,
    ownerHandle: core.ownerHandle,
    isOwner: core.isOwner,
    onOwnershipLost: core.onOwnershipLost,
    canAdmit: core.canAdmit,
    postOutcome: core.postOutcome,
    beginSignOut: signOut.beginSignOut,
    failedSince: signOut.failedSince,
    finishSignOut: signOut.finishSignOut,
    cleanup: signOut.cleanup,
    dispose: core.dispose,
    get lifecycleErrors() { return core.lifecycleErrors; },
  });
}
