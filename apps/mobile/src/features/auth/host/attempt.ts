import type { Marker } from '../installGuard';
import { host2Required, rejectHost2Required } from './data';
import type { AuthClientInstance, CleanupQueueApi, ClientRecord, Failures, Handle, HostCore, Outcome } from './state';
import { changed, failuresOf, retire, validSessionShape } from './views';

type AttemptInput = { token: string; nonce: string };
type AttemptNotice = Outcome['notice'];
type HeldNotice = NonNullable<HostCore['attempt']>['notice'];

export type AttemptResult = { kind: 'provisioning'; handle: Handle }
  | { kind: 'abandoned'; notice: AttemptNotice }
  | { kind: 'stale' };

type Admission = { id: string; result: Promise<AttemptResult> };
type Derive = { seq: number; deadline: number };
type PromotionResult = 'committed' | 'failed' | 'unpersisted' | 'stale';

export type AttemptModule = {
  beginAttempt(input: AttemptInput): Admission | null;
  beginDerive(id: string): Derive | null;
  isDeriveCurrent(id: string, seq: number): boolean;
  invalidateDerive(id: string, seq: number): void;
  hold(id: string, seq: number, notice: HeldNotice): void;
  expireDerive(id: string, seq: number): void;
  promote(id: string, seq: number, userId: string): Promise<PromotionResult>;
  abandon(id: string, notice: AttemptNotice): void;
};

type AttemptDeps = {
  core: HostCore;
  queue: CleanupQueueApi;
  marker: Marker;
  newRecord(): ClientRecord;
  newDeadClient(): AuthClientInstance;
};

export const unavailableAttempt: AttemptModule = {
  beginAttempt: host2Required,
  beginDerive: host2Required,
  isDeriveCurrent: host2Required,
  invalidateDerive: host2Required,
  hold: host2Required,
  expireDerive: host2Required,
  promote: rejectHost2Required,
  abandon: host2Required,
};

const ATTEMPT_MS = 15_000;
const failureOps = ['read', 'shape', 'write', 'remove'] as const;
const noop = () => undefined;

type Phase = NonNullable<HostCore['attempt']>['phase'];
type Timer = { handle: unknown };
type Promotion = Derive & { timer: Timer; resolve(result: PromotionResult): void };
type Slot = {
  id: string;
  phase: Phase;
  record: ClientRecord | null;
  deadline: number;
  timer: Timer | null;
  derive: Derive;
  promotion: Promotion | null;
  exchangeToken: string | null;
  abandoned: boolean;
  revoked: boolean;
  outcomeId: string;
  notice: HeldNotice;
  result: ((result: AttemptResult) => void) | null;
};

function isInitial(phase: Phase): phase is 'preparing' | 'exchanging' {
  return phase === 'preparing' || phase === 'exchanging';
}

function exchangeNotice(error: unknown): 'offline' | 'provider_failed' {
  const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
  return !status || (typeof status === 'number' && status >= 500) ? 'offline' : 'provider_failed';
}

function verifiedReadback(raw: string | null, slot: Slot, record: ClientRecord, baseline: Failures): boolean {
  if (raw === null) return false;
  const parsed: unknown = JSON.parse(raw);
  return validSessionShape(parsed) && parsed.access_token === slot.exchangeToken
    && failureOps.every(op => !changed(record, baseline, op));
}

export function createAttempt({ core, queue, marker, newRecord, newDeadClient }: AttemptDeps): AttemptModule {
  const { clock, storageKey } = core.deps;
  const now = () => core.callClock(() => clock.now());
  const busy = () => core.inTransition || core.inClock > 0;
  let active: Slot | null = null;
  // retireLive can end an owned slot before the attempt's dispose hook runs.
  let disposalSlot: Slot | null = null;

  function publishPhase(slot: Slot, phase: Phase, notice: HeldNotice = null): void {
    slot.phase = phase;
    slot.notice = notice;
    core.attempt = { id: slot.id, phase, notice };
  }

  function settleAdmission(slot: Slot, result: AttemptResult): void {
    const resolve = slot.result;
    slot.result = null;
    resolve?.(result);
  }

  function clearTimer(timer: Timer | null): void {
    if (timer) core.callClock(() => clock.clearTimeout(timer.handle));
  }

  function endSlot(slot: Slot, result: AttemptResult): void {
    if (active !== slot) return;
    const { timer, promotion } = slot;
    slot.timer = null;
    slot.promotion = null;
    clearTimer(timer);
    clearTimer(promotion?.timer ?? null);
    active = null;
    core.attempt = null;
    if (!core.disposed) disposalSlot = null;
    settleAdmission(slot, result);
    promotion?.resolve('stale');
  }

  function onRecordRetired(record: ClientRecord): void {
    const slot = active;
    if (slot?.record === record && !isInitial(slot.phase)) endSlot(slot, { kind: 'stale' });
  }

  function finalizeDisposal(): void {
    const slot = disposalSlot;
    disposalSlot = null;
    if (!slot) return;
    if (isInitial(slot.phase)) {
      slot.abandoned = true;
      if (slot.exchangeToken !== null) void revoke(slot, slot.exchangeToken);
    }
    endSlot(slot, { kind: 'stale' });
  }

  core.attemptRecord = () => active?.record ?? null;
  core.onRecordRetired = onRecordRetired;
  core.onDispose(finalizeDisposal);

  async function revoke(slot: Slot, token: string): Promise<void> {
    if (slot.revoked) return;
    slot.revoked = true;
    let client: AuthClientInstance | undefined;
    try {
      client = newDeadClient();
      await client.admin.signOut(token, 'local');
    } catch {
      // Revocation is best effort. The cleanup queue verifies local storage.
    } finally {
      if (client) {
        try {
          await client.dispose();
        } catch {
          // The dead client has no live storage or ownership to release.
        }
      }
    }
  }

  function noteExchangeToken(slot: Slot, token: string): void {
    slot.exchangeToken = token;
    if (slot.abandoned) void revoke(slot, token);
  }

  function abandon(id: string, notice: AttemptNotice): void {
    if (core.disposed || busy()) return;
    if (core.inRound()) {
      core.defer(() => abandon(id, notice));
      return;
    }
    const slot = active;
    if (!slot || slot.id !== id || !isInitial(slot.phase)) return;

    core.commit(() => {
      slot.abandoned = true;
      endSlot(slot, { kind: 'abandoned', notice });
      const record = slot.record;
      if (record) retire(core, record);
      core.state = 'signedOut';
      core.mustClean ??= { since: core.nextSeq };
      const seq = ++core.nextSeq;
      core.post({ id: slot.outcomeId, kind: 'abandon', seq, notice, canRetry: false });

      const reservation = queue.reserve({ kind: 'abandon', attempt: id }, slot.outcomeId);
      const drain = record?.drain ?? null;
      if (core.disposed) {
        queue.settleDisposed(reservation, drain);
        return;
      }

      try {
        queue.runReserved(reservation, drain, noop);
      } catch {
        if (core.disposed) {
          queue.settleDisposed(reservation, drain);
        } else {
          queue.fallback(reservation, drain, noop);
        }
      }
      if (slot.exchangeToken !== null) void revoke(slot, slot.exchangeToken);
    });
  }

  function expireAttempt(slot: Slot): void {
    if (core.disposed || active !== slot) return;
    if (core.inRound()) {
      core.defer(() => expireAttempt(slot));
      return;
    }
    if (now() < slot.deadline) return;
    if (isInitial(slot.phase)) {
      abandon(slot.id, 'provider_failed');
    } else if (slot.phase === 'provisioning') {
      core.commit(() => {
        const timer = slot.timer;
        slot.timer = null;
        clearTimer(timer);
        slot.derive.seq += 1;
        publishPhase(slot, 'held', 'failed');
      });
    }
  }

  function forward(slot: Slot, phase: Phase, record?: ClientRecord): boolean {
    if (core.disposed || active !== slot || slot.phase !== phase
      || (record && (record !== slot.record || record.retired))) return false;
    if (now() < slot.deadline) return true;
    expireAttempt(slot);
    return false;
  }

  async function initialWork(slot: Slot, input: AttemptInput): Promise<void> {
    try {
      if (marker.known() !== 'notVerified') {
        if (!forward(slot, 'preparing')) return;
        await marker.write('signed-out-v1');
      }

      if (!forward(slot, 'preparing')) return;
      const request = queue.enqueue({ kind: 'preclear', attempt: slot.id }, slot.outcomeId);
      if (!forward(slot, 'preparing')) return;
      const verdict = await request.result;
      if (!forward(slot, 'preparing')) return;
      if (verdict !== 'clean') {
        abandon(slot.id, 'provider_failed');
        return;
      }

      const record = newRecord();
      slot.record = record;
      const baseline = failuresOf(record);
      if (!forward(slot, 'preparing', record)) {
        retire(core, record);
        return;
      }
      const initialized = await record.client.initialize();
      if (!forward(slot, 'preparing', record)) return;
      if (initialized.error) {
        abandon(slot.id, 'provider_failed');
        return;
      }

      core.commit(() => publishPhase(slot, 'exchanging'));
      if (!forward(slot, 'exchanging', record)) return;
      const { token, nonce } = input;
      if (!forward(slot, 'exchanging', record)) return;
      let response;
      try {
        const exchange = record.client.signInWithIdToken({ provider: 'google', token, nonce });
        void exchange.then(res => {
          if (res?.data?.session) noteExchangeToken(slot, res.data.session.access_token);
        }, noop);
        response = await exchange;
      } catch (error) {
        if (forward(slot, 'exchanging', record)) abandon(slot.id, exchangeNotice(error));
        return;
      }

      if (!forward(slot, 'exchanging', record)) return;
      if (response.error || !response.data.session) {
        abandon(slot.id, response.error ? exchangeNotice(response.error) : 'provider_failed');
        return;
      }

      if (!forward(slot, 'exchanging', record)) return;
      const raw = await record.view.getItem(storageKey);
      if (!forward(slot, 'exchanging', record)) return;
      if (!verifiedReadback(raw, slot, record, baseline)) {
        abandon(slot.id, 'provider_failed');
        return;
      }

      core.commit(() => {
        publishPhase(slot, 'provisioning');
        core.current = record;
        const handle = core.makeOwner(record);
        core.callHook('adopted', record);
        settleAdmission(slot, { kind: 'provisioning', handle });
      });
      forward(slot, 'provisioning', record);
    } catch {
      if (isInitial(slot.phase) && forward(slot, slot.phase, slot.record ?? undefined)) {
        abandon(slot.id, 'provider_failed');
      }
    }
  }

  function beginAttempt(input: AttemptInput): Admission | null {
    if (busy() || core.inRound() || !core.canAdmit() || core.retryPending()) return null;
    const n = ++core.nextSeq;
    const deadline = now() + ATTEMPT_MS;
    let resolve!: (value: AttemptResult) => void;
    const result = new Promise<AttemptResult>(done => { resolve = done; });
    const slot: Slot = {
      id: 'attempt:' + n,
      phase: 'preparing',
      record: null,
      deadline,
      timer: null,
      derive: { seq: 0, deadline: 0 },
      promotion: null,
      exchangeToken: null,
      abandoned: false,
      revoked: false,
      outcomeId: 'abandon:' + n,
      notice: null,
      result: resolve,
    };
    slot.timer = { handle: core.callClock(() => clock.setTimeout(() => expireAttempt(slot), ATTEMPT_MS)) };
    core.commit(() => {
      active = slot;
      disposalSlot = slot;
      core.state = 'attempt';
      publishPhase(slot, 'preparing');
    });
    if (forward(slot, 'preparing')) void initialWork(slot, input);
    return { id: slot.id, result };
  }

  return {
    beginAttempt,
    beginDerive: () => null,
    isDeriveCurrent: () => false,
    invalidateDerive() {},
    hold() {},
    expireDerive() {},
    promote: async () => 'stale',
    abandon,
  };
}
