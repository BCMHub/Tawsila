import { createClient } from '@supabase/supabase-js';
import {
  adaptRequestsClient, createRequestsApi, RequestsError,
  type RequestSeatInput, type RequestSeatResult, type RequestsClient,
  type RequestsErrorCode, type RequestsRpcResponse, type RequestView,
} from './api';

export type AttemptSession = { userId: string; accessToken: string };
export type PendingAttemptInput = RequestSeatInput;
export type PendingAttempt = PendingAttemptInput & AttemptSession;
export type AttemptRpcResponse = RequestsRpcResponse;
export type AttemptRpcClient = RequestsClient;
export type AttemptClientMaker = (token: string) => AttemptRpcClient;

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
let lastDiscard: { userId: string; rideId: string } | undefined;

export function savePendingAttempt(input: PendingAttemptInput, session: AttemptSession) {
  const rides = attempts.get(session.userId) ?? new Map<string, PendingAttempt>();
  rides.set(input.rideId, { ...input, ...session });
  attempts.set(session.userId, rides);
  lastDiscard = undefined;
}

export function getPendingAttempt(userId: string, rideId: string): PendingAttempt | null {
  const attempt = attempts.get(userId)?.get(rideId);
  return attempt ? { ...attempt } : null;
}

export function listPendingAttempts(userId: string): PendingAttempt[] {
  const rides = attempts.get(userId);
  return rides ? Array.from(rides.values(), attempt => ({ ...attempt })) : [];
}

export function clearPendingAttempts() {
  attempts.clear();
  lastDiscard = undefined;
}

export function createAttemptClient(url: string, anonKey: string, token: string): AttemptRpcClient {
  return adaptRequestsClient(createClient(url, anonKey, {
    global: { headers: { Authorization: 'Bearer ' + token } },
    auth: { persistSession: false, autoRefreshToken: false },
  }));
}

const defaultMakeClient: AttemptClientMaker = token => {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('Requests configuration required');
  return createAttemptClient(url, key, token);
};

function prepareAttempt(rideId: string, session: AttemptSession): MissingAttempt | { kind: 'ready'; attempt: PendingAttempt } {
  const attempt = attempts.get(session.userId)?.get(rideId);
  if (attempt) {
    attempt.accessToken = session.accessToken;
    return { kind: 'ready', attempt };
  }
  if (Array.from(attempts.keys()).some(userId => userId !== session.userId)) {
    clearPendingAttempts();
    lastDiscard = { userId: session.userId, rideId };
  }
  if (lastDiscard?.userId === session.userId && lastDiscard.rideId === rideId) {
    return { kind: 'discarded' };
  }
  return { kind: 'none' };
}

function isCurrent(attempt: PendingAttempt) {
  return attempts.get(attempt.userId)?.get(attempt.rideId) === attempt;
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
    const result = await createRequestsApi(makeClient(attempt.accessToken)).requestSeat(attempt);
    if (!isCurrent(attempt)) return { kind: 'discarded' };
    settle(attempt);
    return { kind: 'created', ...result };
  } catch (error) {
    if (!isCurrent(attempt)) return { kind: 'discarded' };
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
    const request = await createRequestsApi(makeClient(attempt.accessToken)).getRequestByClientId(attempt.clientRequestId);
    if (!isCurrent(attempt)) return { kind: 'discarded' };
    if (!request) return { kind: 'not_found' };
    settle(attempt);
    return { kind: 'found', request };
  } catch {
    return isCurrent(attempt) ? { kind: 'failed' } : { kind: 'discarded' };
  }
}
