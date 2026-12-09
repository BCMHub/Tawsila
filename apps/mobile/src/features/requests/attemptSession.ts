import { getHost, type AuthHost } from '../../lib/supabase';
import type { AttemptSession } from './pendingAttempt';

type Owner = ReturnType<AuthHost['ownerHandle']>;
const noop = () => undefined;

export function checkSeatOwner(owner: Owner): 'ok' | 'ended' | 'stale' {
  if (!owner) return 'stale';
  const host = getHost();
  if (host.snapshot().state !== 'signedIn' || !host.isOwner(owner)) return 'stale';
  const status = host.sessionStatus(owner);
  if (status === 'unpersisted') {
    void host.endSession(owner).catch(noop);
    return 'ended';
  }
  return status === 'ok' ? 'ok' : 'stale';
}

export async function getAttemptSession(expectedOwner?: Owner): Promise<AttemptSession | null> {
  try {
    const host = getHost();
    const owner = expectedOwner === undefined ? host.ownerHandle() : expectedOwner;
    if (!owner || checkSeatOwner(owner) !== 'ok') return null;

    let healthy: boolean;
    let session: Awaited<ReturnType<typeof host.sessionOf>>;
    try {
      session = await host.sessionOf(owner);
    } finally {
      healthy = checkSeatOwner(owner) === 'ok';
    }
    return healthy && session ? { userId: session.userId, owner } : null;
  } catch {
    return null;
  }
}
