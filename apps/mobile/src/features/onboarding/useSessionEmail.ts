import { useEffect, useState } from 'react';
import { getHost, type AuthHost } from '../../lib/supabase';

type Owner = NonNullable<ReturnType<AuthHost['ownerHandle']>>;
const noop = () => undefined;

// Session display only; never part of the profile payload.
export function useSessionEmail() {
  const [email, setEmail] = useState('');
  useEffect(() => {
    let host: AuthHost;
    try {
      host = getHost();
    } catch {
      return;
    }

    let mounted = true;
    let selected: Owner | null = null;
    let readRev = 0;
    const unsubscribes: (() => void)[] = [];

    function clearEmail() {
      readRev += 1;
      if (mounted) setEmail('');
    }

    function hasHealthyOwner(owner: Owner): boolean {
      try {
        if (!host.isOwner(owner)) return false;
        const status = host.sessionStatus(owner);
        if (status === 'unpersisted') void host.endSession(owner).catch(noop);
        return status === 'ok';
      } catch {
        return false;
      }
    }

    async function readEmail(owner: Owner) {
      const revision = ++readRev;
      if (!hasHealthyOwner(owner)) return;
      let healthy: boolean;
      let session: Awaited<ReturnType<AuthHost['sessionOf']>>;
      try {
        session = await host.sessionOf(owner);
      } catch {
        return;
      } finally {
        healthy = hasHealthyOwner(owner);
      }
      if (mounted && revision === readRev && healthy) setEmail(session?.email ?? '');
    }

    function observeOwner() {
      if (!mounted) return;
      try {
        const owner = host.snapshot().state === 'signedIn' ? host.ownerHandle() : null;
        if (owner === selected) return;
        selected = owner;
        if (owner === null) clearEmail();
        else void readEmail(owner).catch(noop);
      } catch {
        if (selected !== null) hasHealthyOwner(selected);
      }
    }

    function listen(register: () => () => void) {
      try {
        unsubscribes.push(register());
      } catch {
        if (selected !== null) hasHealthyOwner(selected);
      }
    }

    listen(() => host.subscribe(observeOwner));
    listen(() => host.onOwnershipLost(owner => {
      if (owner !== selected) return;
      selected = null;
      clearEmail();
    }));
    listen(() => host.onEvent(event => {
      if (!mounted || selected === null || !('handle' in event) || event.handle !== selected) return;
      if (event.kind === 'recheck') {
        void readEmail(selected).catch(noop);
      } else if (event.kind === 'auth') {
        if (event.event === 'SIGNED_OUT') clearEmail();
        else if (hasHealthyOwner(selected)) {
          readRev += 1;
          setEmail(event.email ?? '');
        }
      }
    }));
    observeOwner();

    return () => {
      mounted = false;
      for (const unsubscribe of unsubscribes) {
        try { unsubscribe(); } catch { /* Continue removing the other listeners. */ }
      }
    };
  }, []);
  return email;
}
