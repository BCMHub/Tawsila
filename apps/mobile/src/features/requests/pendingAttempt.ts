import { getHost, type AuthHost } from '../../lib/supabase';
import { checkSeatOwner } from './attemptSession';
import {
  adaptRequestsClient, createRequestsApi, RequestsError,
  type RequestSeatInput, type RequestSeatResult, type RequestsClient,
  type RequestsErrorCode, type RequestsRpcResponse, type RequestView,
} from './api';

type Owner = NonNullable<ReturnType<AuthHost['ownerHandle']>>;

export type AttemptSession = { userId: string; owner: Owner };
export type PendingAttemptInput = RequestSeatInput;
export type PendingAttempt = PendingAttemptInput & AttemptSession;
export type AttemptRpcResponse = RequestsRpcResponse;
export type AttemptRpcClient = RequestsClient;
export type AttemptClientMaker = (owner: Owner) => AttemptRpcClient;

type GateCode = 'phone_unverified' | 'profile_incomplete';
const settlingRefusals = new Set<RequestsErrorCode>([
  'request_conflict', 'own_ride', 'ride_unavailable', 'invalid_seats', 'not_enough_seats',
  'invalid_pickup_text', 'invalid_message', 'contact_details_not_allowed', 'rate_limited',
  'too_many_pending', 'already_declined', 'already_requested',
]);

type MissingAttempt = { kind: 'none' } | { kind: 'discarded' };

export type SendOutcome =
  | MissingAttempt
  | ({ kind: 'created' } & RequestSeatResult)
  | { kind: 'refused'; code: RequestsErrorCode }
  | { kind: 'gate'; code: GateCode }
  | { kind: 'saved' };

export type ReconcileOutcome =
  | MissingAttempt
  | { kind: 'found'; request: RequestView }
  | { kind: 'not_found' }
  | { kind: 'failed' };

const attempts = new Map<string, Map<string, PendingAttempt>>();
// Preserve the outcome if send and lookup both observe the same account mismatch.
let lastDiscard: (AttemptSession & { rideId: string }) | undefined;

export function savePendingAttempt(input: PendingAttemptInput, session: AttemptSession) {
  if (checkSeatOwner(session.owner) !== 'ok') return;
  const rides = attempts.get(session.userId) ?? new Map<string, PendingAttempt>();
  rides.set(input.rideId, { ...input, userId: session.userId, owner: session.owner });
  attempts.set(session.userId, rides);
  lastDiscard = undefined;
}

export function getPendingAttempt(session: AttemptSession, rideId: string): PendingAttempt | null {
  if (checkSeatOwner(session.owner) !== 'ok') return null;
  const attempt = attempts.get(session.userId)?.get(rideId);
  return attempt?.owner === session.owner ? { ...attempt } : null;
}

export function listPendingAttempts(session: AttemptSession): PendingAttempt[] {
  if (checkSeatOwner(session.owner) !== 'ok') return [];
  const rides = attempts.get(session.userId);
  if (!rides) return [];
  return Array.from(rides.values())
    .filter(attempt => attempt.owner === session.owner)
    .map(attempt => ({ ...attempt }));
}

export function clearPendingAttempts() {
  attempts.clear();
  lastDiscard = undefined;
}

const defaultMakeClient: AttemptClientMaker = owner => adaptRequestsClient(getHost().dataClient(owner));

function prepareAttempt(rideId: string, session: AttemptSession): MissingAttempt | { kind: 'ready'; attempt: PendingAttempt } {
  if (checkSeatOwner(session.owner) !== 'ok') return { kind: 'discarded' };
  const attempt = attempts.get(session.userId)?.get(rideId);
  if (attempt) {
    if (attempt.owner !== session.owner || checkSeatOwner(attempt.owner) !== 'ok') return { kind: 'discarded' };
    return { kind: 'ready', attempt };
  }
  if (Array.from(attempts.keys()).some(userId => userId !== session.userId)) {
    clearPendingAttempts();
    lastDiscard = { userId: session.userId, owner: session.owner, rideId };
  }
  if (lastDiscard?.owner === session.owner && lastDiscard.userId === session.userId && lastDiscard.rideId === rideId) {
    return { kind: 'discarded' };
  }
  return { kind: 'none' };
}

function isCurrent(attempt: PendingAttempt) {
  return attempts.get(attempt.userId)?.get(attempt.rideId) === attempt;
}

function canUseResult(attempt: PendingAttempt) {
  return checkSeatOwner(attempt.owner) === 'ok' && isCurrent(attempt);
}

function settle(attempt: PendingAttempt) {
  const rides = attempts.get(attempt.userId);
  rides?.delete(attempt.rideId);
  if (rides?.size === 0) attempts.delete(attempt.userId);
}

export async function sendPendingAttempt(
  rideId: string, session: AttemptSession, makeClient: AttemptClientMaker = defaultMakeClient,
): Promise<SendOutcome> {
  const prepared = prepareAttempt(rideId, session);
  if (prepared.kind !== 'ready') return prepared;
  const { attempt } = prepared;

  try {
    const result = await createRequestsApi(makeClient(attempt.owner)).requestSeat(attempt);
    if (!canUseResult(attempt)) return { kind: 'discarded' };
    settle(attempt);
    return { kind: 'created', ...result };
  } catch (error) {
    if (!canUseResult(attempt)) return { kind: 'discarded' };
    if (error instanceof RequestsError && error.classification === 'rejected') {
      const { code } = error;
      if (settlingRefusals.has(code)) {
        settle(attempt);
        return { kind: 'refused', code };
      }
      if (code === 'phone_unverified' || code === 'profile_incomplete') return { kind: 'gate', code };
    }
    return { kind: 'saved' };
  }
}

export async function reconcilePendingAttempt(
  rideId: string, session: AttemptSession, makeClient: AttemptClientMaker = defaultMakeClient,
): Promise<ReconcileOutcome> {
  const prepared = prepareAttempt(rideId, session);
  if (prepared.kind !== 'ready') return prepared;
  const { attempt } = prepared;

  try {
    const request = await createRequestsApi(makeClient(attempt.owner)).getRequestByClientId(attempt.clientRequestId);
    if (!canUseResult(attempt)) return { kind: 'discarded' };
    if (!request) return { kind: 'not_found' };
    settle(attempt);
    return { kind: 'found', request };
  } catch {
    return canUseResult(attempt) ? { kind: 'failed' } : { kind: 'discarded' };
  }
}
