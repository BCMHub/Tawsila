import type { Marker } from '../installGuard';
import { createAttempt, unavailableAttempt } from './attempt';
import type { AttemptModule } from './attempt';
import { createCleanupQueue } from './cleanup';
import { createClients } from './clients';
import type { AppStateSource, ClientsModule } from './clients';
import { createData, unavailableData } from './data';
import type { DataModule } from './data';
import { createSession, unavailableSession } from './session';
import type { SessionModule } from './session';
import { createSignOut } from './signOut';
import { createStartup } from './startup';
import { createHostCore } from './state';
import type { Clock, HostCore, Lifecycle, NewAuthClient, StorageAdapter } from './state';
import { newDeadClient, newRecord, retireLive } from './views';

export type { AttemptResult } from './attempt';
export type { AppStateSource, DeepReadonly, HostEvent } from './clients';
export type { DataClient } from './data';
export type { ReadResult } from './session';

export type AuthHostDeps = Readonly<{
  newAuthClient: NewAuthClient;
  rawStorage: StorageAdapter;
  storageKey: string;
  marker: Marker;
  clock: Clock;
  lifecycle?: Partial<Lifecycle>;
  appState?: AppStateSource;
  dataUrl?: string;
  publishableKey?: string;
  fetch?: typeof fetch;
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
  clock: Clock;
} & Pick<ClientsModule, 'onEvent' | 'sessionEventRev'>
  & Omit<DataModule, 'abortIssuer' | 'teardown'>
  & Omit<SessionModule, 'teardown'>
  & AttemptModule>;

function restBaseFor(dataUrl: string): string {
  const trimmed = dataUrl.trim();
  if (!trimmed) throw new Error('supabaseUrl is required.');
  if (!/^https?:\/\//i.test(trimmed)) throw new Error('Invalid supabaseUrl: Must be a valid HTTP or HTTPS URL.');
  let baseUrl: URL;
  try {
    baseUrl = new URL(trimmed.endsWith('/') ? trimmed : `${trimmed}/`);
  } catch {
    throw new Error('Invalid supabaseUrl: Provided URL is malformed.');
  }
  return new URL('rest/v1/', baseUrl).href;
}

export function createAuthHost(deps: AuthHostDeps): AuthHost {
  const { appState } = deps;
  if (appState !== undefined && deps.lifecycle !== undefined) throw new TypeError('lifecycle and appState are exclusive');

  let lifecycle!: Lifecycle;
  const delegates: Lifecycle | undefined = appState === undefined ? undefined : {
    adopted: record => lifecycle.adopted(record),
    signOutAccepted: record => lifecycle.signOutAccepted(record),
    retired: record => lifecycle.retired(record),
    persistFailed: record => lifecycle.persistFailed(record),
  };
  const core = delegates
    ? createHostCore({ clock: deps.clock, storageKey: deps.storageKey, lifecycle: delegates })
    : createHostCore(deps);
  core.onDispose(() => retireLive(core));
  const queue = createCleanupQueue({ core, raw: deps.rawStorage, storageKey: deps.storageKey, clock: deps.clock });
  core.onDispose(() => queue.onDispose());
  const signOut = createSignOut({ core, queue });
  const startup = createStartup({
    core, queue, marker: deps.marker, raw: deps.rawStorage, storageKey: deps.storageKey, clock: deps.clock,
    newRecord: () => newRecord(core, deps.rawStorage, deps.newAuthClient),
    newDeadClient: () => newDeadClient(deps.newAuthClient, deps.storageKey),
  });
  let clients: ClientsModule | undefined;
  let data = unavailableData;
  let session = unavailableSession;
  let attempt = unavailableAttempt;
  if (appState !== undefined) {
    const transport = deps.fetch ?? globalThis.fetch;
    const publishableKey = deps.publishableKey;
    const dataUrl = deps.dataUrl;
    const restBase = dataUrl === undefined ? undefined : restBaseFor(dataUrl);
    clients = createClients({ core, appState });
    data = createData({ core, transport, publishableKey, dataUrl, restBase });
    session = createSession({
      core, clients, rawStorage: deps.rawStorage, storageKey: deps.storageKey, clock: deps.clock, queue, marker: deps.marker,
    });
    attempt = createAttempt({
      core, queue, marker: deps.marker,
      sessionEventRev: clients.sessionEventRev,
      sessionStatus: session.sessionStatus,
      newRecord: () => newRecord(core, deps.rawStorage, deps.newAuthClient),
      newDeadClient: () => newDeadClient(deps.newAuthClient, deps.storageKey),
    });
    clients.abortIssuer = data.abortIssuer;
    clients.teardowns = [data.teardown, session.teardown];
    lifecycle = clients.lifecycle;
    core.fenceFailedReads = true;
  }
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
    onEvent: clients?.onEvent ?? (() => () => undefined),
    sessionEventRev: clients?.sessionEventRev ?? (() => 0),
    dataClient: data.dataClient,
    accessToken: data.accessToken,
    dataFetch: data.dataFetch,
    readSession: session.readSession,
    sessionOf: session.sessionOf,
    sessionStatus: session.sessionStatus,
    endSession: session.endSession,
    retryCleanup: session.retryCleanup,
    beginAttempt: attempt.beginAttempt,
    beginDerive: attempt.beginDerive,
    isDeriveCurrent: attempt.isDeriveCurrent,
    invalidateDerive: attempt.invalidateDerive,
    hold: attempt.hold,
    expireDerive: attempt.expireDerive,
    promote: attempt.promote,
    abandon: attempt.abandon,
    clock: deps.clock,
    get lifecycleErrors() { return core.lifecycleErrors; },
  });
}
