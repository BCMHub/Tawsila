import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { ClientRecord } from '../../../features/auth/host/state';
import type { Ticket } from '../../../features/auth/host/signOut';
import { assertNoOpenHolds, expiredAt, inRefreshMargin, invalidGrant, sessionJson, settle, spyOnView, STORAGE_KEY, tokenResponse } from './harness';
import { createTestHost } from './testHost';

const FLOW_INDEX = STORAGE_KEY + '-flows-code-verifier';
const VERIFIER = STORAGE_KEY + '-code-verifier';
const USER = STORAGE_KEY + '-user';
const SDK_REMOVAL_ORDER = [STORAGE_KEY, FLOW_INDEX, VERIFIER, USER];

const isRefresh = (url: string, method: string) => method === 'POST' && url.endsWith('/token?grant_type=refresh_token');
const isLogout = (url: string, method: string) => method === 'POST' && url.endsWith('/logout?scope=local');
const isMainRead = ({ op, key }: { op: string; key: string }) => op === 'getItem' && key === STORAGE_KEY;

async function replaceSession(f: ReturnType<typeof createTestHost>, ticket: Ticket) {
  await expect(f.host.finishSignOut(ticket).result).resolves.toBe('clean');
  f.assertClean();
  const bytes = sessionJson({ access_token: 'later-access', refresh_token: 'later-refresh', user: { id: 'later-user' } });
  await f.raw.setItem(STORAGE_KEY, bytes);
  return bytes;
}

describe('isolation', () => {
  afterEach(assertNoOpenHolds);

  it('T4_a', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    for (const key of SDK_REMOVAL_ORDER) await f.raw.removeItem(key);
    f.assertClean();

    const token = f.factory.hold(isRefresh);
    const refresh = ticket.client.refreshSession({ refresh_token: 'rt-1' });
    await token.arrived;

    let later: string;
    let spy: ReturnType<typeof spyOnView>;
    let mark: number;
    try {
      later = await replaceSession(f, ticket);
      spy = spyOnView(f.factory.options[0].storage);
      mark = f.probe.mark();
    } finally {
      token.release(tokenResponse());
    }
    const refreshed = await refresh;
    expect(spy.calls).toContainEqual(expect.objectContaining({ op: 'setItem', key: STORAGE_KEY }));
    expect(f.probe.since(mark)).toEqual([]);
    expect(await f.raw.getItem(STORAGE_KEY)).toBe(later);
    expect(refreshed.error).toBeNull();
  });

  it('T4_b', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const token = f.factory.hold(isRefresh);
    const refresh = ticket.client.refreshSession();
    await token.arrived;

    let later: string;
    let spy: ReturnType<typeof spyOnView>;
    let mark: number;
    try {
      later = await replaceSession(f, ticket);
      spy = spyOnView(f.factory.options[0].storage);
      mark = f.probe.mark();
    } finally {
      token.release(invalidGrant());
    }
    expect((await refresh).error).toMatchObject({ status: 400 });
    expect(f.probe.since(mark)).toEqual([]);
    expect(spy.calls).toContainEqual({ op: 'removeItem', key: STORAGE_KEY });
    expect(await f.raw.getItem(STORAGE_KEY)).toBe(later);
  });

  it('T4_c', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const logout = f.factory.hold(isLogout);
    const signOut = ticket.client.signOut({ scope: 'local' });
    await logout.arrived;

    let later: string;
    let spy: ReturnType<typeof spyOnView>;
    let mark: number;
    try {
      later = await replaceSession(f, ticket);
      spy = spyOnView(f.factory.options[0].storage);
      mark = f.probe.mark();
    } finally {
      logout.release(new Response(null, { status: 204 }));
    }
    expect((await signOut).error).toBeNull();
    expect(spy.calls).toContainEqual({ op: 'removeItem', key: STORAGE_KEY });
    expect(f.probe.since(mark)).toEqual([]);
    expect(await f.raw.getItem(STORAGE_KEY)).toBe(later);
  });

  it('T4_d', async () => {
    const f = createTestHost();
    const ticket = await f.toSigningOut();
    const held = f.native.hold(({ op, key }) => op === 'get' && key === STORAGE_KEY);
    const mark = f.probe.mark();
    const read = ticket.client.getSession();
    await held.arrived;

    const nativeMark = f.native.log.length;
    const request = f.host.finishSignOut(ticket);
    const completed = jest.fn();
    void request.result.then(completed);
    try {
      await settle();
      expect(f.probe.since(mark)[0]).toMatchObject({ op: 'getItem', key: STORAGE_KEY });
      expect(f.native.log.slice(nativeMark)).toEqual([]);
      expect(completed).not.toHaveBeenCalled();
    } finally {
      held.release();
    }

    await expect(read).resolves.toEqual({ data: { session: null }, error: null });
    await expect(request.result).resolves.toBe('clean');
    f.assertClean();
    const retiredMark = f.probe.mark();
    await expect(ticket.client.getSession()).resolves.toEqual({ data: { session: null }, error: null });
    expect(f.probe.since(retiredMark)).toEqual([]);
  });

  it('T6_suppressed', async () => {
    const adopted = jest.fn<(r: ClientRecord) => void>();
    const f = createTestHost({ lifecycle: { adopted } });
    await f.toSignedIn();
    const record = adopted.mock.calls[0][0];
    const bytes = sessionJson({ expires_at: inRefreshMargin() });
    await f.raw.setItem(STORAGE_KEY, bytes);
    const spy = spyOnView(record.view);
    const mark = f.probe.mark();
    const token = f.factory.hold(isRefresh);

    const refresh = record.client.refreshSession();
    await token.arrived;
    f.native.rejectNext(({ op, key }) => op === 'get' && key === STORAGE_KEY);
    const postRefreshRead = spy.onCall(isMainRead);
    token.release(invalidGrant());
    expect((await refresh).error).toMatchObject({ status: 400 });

    expect(f.factory.requests).toHaveLength(1);
    expect((await postRefreshRead).value).toBeNull();
    expect(record.failures.suppressedRemove).toBeGreaterThan(0);
    expect(f.probe.since(mark).filter(({ op }) => op === 'removeItem')).toEqual([]);
    expect(await f.raw.getItem(STORAGE_KEY)).toBe(bytes);
  });

  it('T6_interleaving', async () => {
    const adopted = jest.fn<(r: ClientRecord) => void>();
    const f = createTestHost({ lifecycle: { adopted } });
    await f.toSignedIn();
    const { client, view } = adopted.mock.calls[0][0];
    const bytes = sessionJson({ expires_at: inRefreshMargin() });
    await f.raw.setItem(STORAGE_KEY, bytes);
    const spy = spyOnView(view);
    const token = f.factory.hold(isRefresh);
    const removal = client.refreshSession();
    await token.arrived;
    f.native.rejectNext(({ op, key }) => op === 'get' && key === STORAGE_KEY);

    const gate = spy.gate(call => call.op === 'getItem' && call.key === FLOW_INDEX);
    const mark = f.probe.mark();
    let read: ReturnType<typeof client.getSession>;
    try {
      token.release(invalidGrant());
      await gate.settled;
      const main = spy.onCall(isMainRead);
      read = client.getSession();
      expect((await main).value).toBe(bytes);
    } finally {
      gate.release();
    }
    await Promise.all([removal, read]);

    const firstRemoval = spy.trace.findIndex(call =>
      call.event === 'delivered' && call.op === 'removeItem' && call.key === STORAGE_KEY,
    );
    const orderedCalls = spy.trace.slice(firstRemoval).filter(call =>
      call.event === 'delivered' || (call.op === 'getItem' && call.key === FLOW_INDEX),
    );
    expect(orderedCalls.slice(0, 7).map(({ event, op, key }) => [event, op, key])).toEqual([
      ['delivered', 'removeItem', STORAGE_KEY],
      ['settled', 'getItem', FLOW_INDEX],
      ['delivered', 'getItem', STORAGE_KEY],
      ['delivered', 'getItem', FLOW_INDEX],
      ['delivered', 'removeItem', FLOW_INDEX],
      ['delivered', 'removeItem', VERIFIER],
      ['delivered', 'removeItem', USER],
    ]);
    expect(f.probe.since(mark).filter(({ op }) => op === 'removeItem')).toEqual([]);
    expect(await f.raw.getItem(STORAGE_KEY)).toBe(bytes);
  });

  it('T6_control', async () => {
    const adopted = jest.fn<(r: ClientRecord) => void>();
    const f = createTestHost({ lifecycle: { adopted } });
    await f.toSignedIn();
    const { client } = adopted.mock.calls[0][0];
    await f.raw.setItem(STORAGE_KEY, sessionJson({ expires_at: expiredAt() }));
    await f.raw.setItem(USER, JSON.stringify({ user: { id: 'u1' } }));
    await f.raw.setItem(VERIFIER, 'verifier');
    await f.raw.setItem(FLOW_INDEX, '[]');
    const mark = f.probe.mark();
    f.factory.respond(isRefresh, invalidGrant);

    expect((await client.refreshSession()).error).toMatchObject({ status: 400 });
    expect(f.factory.requests).toEqual([expect.objectContaining({
      method: 'POST', url: expect.stringMatching(/\/token\?grant_type=refresh_token$/),
    })]);
    expect(f.probe.since(mark).filter(({ op }) => op === 'removeItem').map(({ key }) => key)).toEqual(SDK_REMOVAL_ORDER);
    f.assertClean();
  });
});
