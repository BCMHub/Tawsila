import type { Marker } from '../installGuard';
import type { ClientsModule } from './clients';
import { host2Required, rejectHost2Required } from './data';
import type { CleanupQueueApi, CleanupRequest, Clock, Handle, HostCore, StorageAdapter } from './state';

export type ReadResult = (
    { kind: 'session'; userId: string; email: string | null; accessToken: string; rev: number }
  | { kind: 'ended'; cause: 'refused' | 'absent' }
  | { kind: 'transient'; reason: 'fault' | 'discard' }
  | { kind: 'unpersisted' | 'stale' | 'timeout' }
) & { deadline: number };

export type SessionModule = {
  readSession(handle: Handle, purpose: 'derive' | 'termination' | 'session', opts?: { deadline?: number }): Promise<ReadResult>;
  sessionOf(handle: Handle | null): Promise<{ userId: string; email: string | null; accessToken: string } | null>;
  sessionStatus(handle: Handle | null): 'ok' | 'unpersisted' | 'none';
  endSession(handle: Handle, opts?: { deadline?: number }): Promise<'ended' | 'live' | 'transient' | 'stale' | 'timeout'>;
  retryCleanup(outcomeId: string, requestSeq: number): CleanupRequest | null;
  teardown(): void;
};

type SessionDeps = {
  core: HostCore;
  clients: ClientsModule;
  rawStorage: StorageAdapter;
  storageKey: string;
  clock: Clock;
  queue: CleanupQueueApi;
  marker: Marker;
};

export const unavailableSession: SessionModule = {
  readSession: rejectHost2Required,
  sessionOf: rejectHost2Required,
  sessionStatus: host2Required,
  endSession: rejectHost2Required,
  retryCleanup: host2Required,
  teardown() {},
};

export function createSession(_deps: SessionDeps): SessionModule {
  return unavailableSession;
}
