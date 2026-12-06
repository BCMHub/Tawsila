import type { AuthClient, SupportedStorage } from '@supabase/supabase-js';

export type StorageAdapter = { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void> };
export type StorageView = SupportedStorage;

// Options the host supplies for every client. The factory adds only url, headers and fetch.
export type HostClientOptions = Readonly<{ storage: StorageView; storageKey: string; persistSession: true; autoRefreshToken: false; detectSessionInUrl: false; skipAutoInitialize: true }>;
export type AuthClientInstance = InstanceType<typeof AuthClient>;
export type NewAuthClient = (options: HostClientOptions) => AuthClientInstance;
export type Clock = { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
