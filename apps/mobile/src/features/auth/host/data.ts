import type { SupabaseClient } from '@supabase/supabase-js';
import type { ClientRecord, Handle, HostCore } from './state';

export type DataClient = Readonly<{ from: SupabaseClient['from']; rpc: SupabaseClient['rpc'] }>;

export type DataModule = {
  dataClient(handle: Handle | null): DataClient;
  accessToken(): Promise<string | null>;
  dataFetch(input: string | URL, init?: RequestInit): Promise<Response>;
  abortIssuer(record: ClientRecord): void;
  teardown(): void;
};

type DataDeps = {
  core: HostCore;
  transport: typeof fetch;
  publishableKey: string | undefined;
  dataUrl: string | undefined;
  restBase: string | undefined;
};

export function host2Required(): never {
  throw new TypeError('HOST-2 mode required');
}

export async function rejectHost2Required(): Promise<never> {
  return host2Required();
}

export const unavailableData: DataModule = {
  dataClient: host2Required,
  accessToken: rejectHost2Required,
  dataFetch: rejectHost2Required,
  abortIssuer() {},
  teardown() {},
};

export function createData(_deps: DataDeps): DataModule {
  return unavailableData;
}
