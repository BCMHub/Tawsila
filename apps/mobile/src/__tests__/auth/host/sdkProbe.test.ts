import { describe, expect, it } from '@jest/globals';
import { AuthClient, type SupportedStorage } from '@supabase/supabase-js';
describe('sdkProbe', () => {
  it('S0', async () => {   // S0: construction with skipAutoInitialize makes no storage call; initialize() does
    const calls: string[] = [];
    const storage: SupportedStorage = {
      getItem: async k => { calls.push(`get ${k}`); return null; },
      setItem: async k => { calls.push(`set ${k}`); },
      removeItem: async k => { calls.push(`remove ${k}`); },
    };
    const fetchCalls: string[] = [];
    const client = new AuthClient({ url: 'http://127.0.0.1:1/auth/v1', headers: { apikey: 'k', Authorization: 'Bearer k' }, storageKey: 'sb-test-auth-token', storage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true, fetch: async (u: any) => { fetchCalls.push(String(u)); return new Response('{}'); } });
    await new Promise(r => setImmediate(r));          // let any constructor-started work reach storage
    expect(calls).toEqual([]);                         // control under test (S0)
    expect(fetchCalls).toEqual([]);
    await client.initialize();                         // positive sibling: the spy does see SDK storage reads
    expect(calls).toContain('get sb-test-auth-token');
  });
});
