import { getHost } from '../../lib/supabase';
import type { AttemptSession } from './pendingAttempt';

const noop = () => undefined;

export async function getAttemptSession(): Promise<AttemptSession | null> {
  try {
    const host = getHost();
    if (host.snapshot().state !== 'signedIn') return null;
    const owner = host.ownerHandle();
    if (owner === null) return null;

    const hasHealthyOwner = () => {
      if (!host.isOwner(owner)) return false;
      const status = host.sessionStatus(owner);
      if (status === 'unpersisted') void host.endSession(owner).catch(noop);
      return status === 'ok';
    };

    if (!hasHealthyOwner()) return null;
    let healthy: boolean;
    let session: Awaited<ReturnType<typeof host.sessionOf>>;
    try {
      session = await host.sessionOf(owner);
    } finally {
      healthy = hasHealthyOwner();
    }
    return healthy && session ? { userId: session.userId, accessToken: session.accessToken } : null;
  } catch {
    return null;
  }
}
