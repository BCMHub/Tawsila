import { randomUUID } from 'expo-crypto';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner } from '../../components/Banner';
import { LoadingState } from '../../components/States';
import { strings } from '../../strings';
import { RideDetail } from '../rides/RideDetail';
import { NotVerifiedRide } from '../rides/NotVerifiedRide';
import { RideButton } from '../rides/RidePresentation';
import { RideCard, RideText } from '../rides/RideScreen';
import { RequestsError, type MyRideStatus, type RequestsErrorCode, type RequestState } from './api';
import { getAttemptSession } from './attemptSession';
import {
  getPendingAttempt, reconcilePendingAttempt, savePendingAttempt, sendPendingAttempt,
  type PendingAttemptInput,
} from './pendingAttempt';
import { driverFirstName, RequestSeatForm, RequestSeatLayout, RequestTripSummary, type RequestDraft } from './RequestSeatForm';
import { CtaBar, RequestButton } from './RequestUi';
import { useRequestsApi } from './RequestsApiProvider';

const copy = strings.requests;
const emptyDraft: RequestDraft = { seats: 1, pickupText: '', message: '', editingPickup: false };
type Gate = 'phone_unverified' | 'profile_incomplete';

type State =
  | { kind: 'loading' | 'redirecting' | 'phone_unverified' | 'not_found' }
  | { kind: 'error'; message?: string }
  | { kind: 'status'; status: MyRideStatus; refusal?: RequestsErrorCode }
  | { kind: 'locked'; attempt: PendingAttemptInput; status?: MyRideStatus; draft: RequestDraft;
      retry: 'lookup' | 'send'; gate?: Gate };

type Action = { kind: 'refresh' } | { kind: 'retry'; locked: Extract<State, { kind: 'locked' }> } |
  { kind: 'submit'; draft: RequestDraft; status: MyRideStatus };

function backToBoard() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

function openBoard() {
  router.push('/');
}

function isOpenRequest(state: RequestState) {
  return state === 'pending' || state === 'accepted';
}

export function RequestSeatScreen({ rideId }: { rideId: string }) {
  return <RequestSeat key={rideId} rideId={rideId} />;
}

function RequestSeat({ rideId }: { rideId: string }) {
  const api = useRequestsApi();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [draft, setDraft] = useState(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const mounted = useRef(false);
  const running = useRef(false);
  const formUser = useRef<string | null>(null);

  const run = useCallback(async (action: Action, fromPull = false) => {
    if (running.current || !mounted.current) return;
    running.current = true;
    if (fromPull) setPulling(true);

    function navigateToRequest(id: string, replace: boolean) {
      setState({ kind: 'redirecting' });
      const href = { pathname: '/request/[id]', params: { id } } as const;
      if (replace) router.replace(href);
      else router.push(href);
    }

    function showGate(code: Gate) {
      if (code === 'profile_incomplete') {
        setState({ kind: 'redirecting' });
        router.replace('/(onboarding)');
      } else {
        setState({ kind: 'phone_unverified' });
      }
    }

    async function readStatus(refusal?: RequestsErrorCode) {
      const status = await api.getMyRideStatus(rideId);
      if (!mounted.current) return;
      switch (status.can_request) {
        case 'profile_incomplete':
        case 'phone_unverified':
          showGate(status.can_request);
          return;
        case 'own_ride':
          setState({ kind: 'redirecting' });
          router.push({ pathname: '/ride/[id]/requests', params: { id: rideId } });
          return;
        case 'already_requested':
          if (status.requests[0]) navigateToRequest(status.requests[0].request_id, true);
          else setState({ kind: 'error' });
          return;
        default:
          if (status.seats_left > 0) {
            setDraft(current => ({ ...current, seats: Math.min(current.seats, status.seats_left) }));
          }
          setState({ kind: 'status', status, refusal });
      }
    }

    try {
      const session = await getAttemptSession();
      if (!mounted.current) return;
      setBusy(true);
      if (!session) {
        if (action.kind !== 'retry') setState({ kind: 'error', message: copy.errors.not_authenticated });
        return;
      }
      const sameUser = formUser.current === session.userId;
      if (!sameUser) {
        setDraft(emptyDraft);
        setState({ kind: 'loading' });
        formUser.current = session.userId;
      }
      let attempt = getPendingAttempt(session.userId, rideId);
      if (!attempt && sameUser && action.kind === 'submit') {
        const input = {
          rideId,
          clientRequestId: randomUUID(),
          seats: action.draft.seats,
          pickupText: action.draft.pickupText.trim() || null,
          message: action.draft.message.trim() || null,
        };
        savePendingAttempt(input, session);
        attempt = { ...input, ...session };
      }
      if (!attempt) {
        await readStatus();
        return;
      }

      const locked: Extract<State, { kind: 'locked' }> = {
        kind: 'locked',
        attempt: {
          rideId: attempt.rideId, clientRequestId: attempt.clientRequestId, seats: attempt.seats,
          pickupText: attempt.pickupText, message: attempt.message,
        },
        status: sameUser && action.kind === 'submit' ? action.status : undefined,
        draft: {
          seats: attempt.seats,
          pickupText: attempt.pickupText ?? '',
          message: attempt.message ?? '',
          editingPickup: attempt.pickupText !== null,
        },
        retry: 'lookup',
      };
      const prior = action.kind === 'retry' && sameUser &&
        action.locked.attempt.clientRequestId === attempt.clientRequestId ? action.locked : undefined;
      locked.status ??= prior?.status;
      setState(locked);

      async function lookup(gate?: Gate) {
        const result = await reconcilePendingAttempt(rideId, session!);
        if (!mounted.current) return false;
        if (result.kind === 'found') {
          if (gate === 'profile_incomplete') showGate(gate);
          else navigateToRequest(result.request.request_id, isOpenRequest(result.request.state));
        } else if (result.kind === 'not_found') {
          if (gate) showGate(gate);
          else return true;
        } else if (result.kind === 'failed') {
          setState({ ...locked, gate });
        } else {
          setDraft(emptyDraft);
          setState({ kind: 'error', message: copy.errors.not_authenticated });
        }
        return false;
      }

      const sendingNew = action.kind === 'submit' && sameUser && locked.status !== undefined;
      if (!sendingNew && prior?.retry !== 'send' && !await lookup(prior?.gate)) return;
      const result = await sendPendingAttempt(rideId, session);
      if (!mounted.current) return;
      switch (result.kind) {
        case 'created':
          navigateToRequest(result.requestId, isOpenRequest(result.state));
          break;
        case 'refused':
          await readStatus(result.code);
          break;
        case 'gate':
          await lookup(result.code);
          break;
        case 'saved':
          setState({ ...locked, retry: 'send' });
          break;
        default:
          setDraft(emptyDraft);
          setState({ kind: 'error', message: copy.errors.not_authenticated });
      }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof RequestsError && error.code === 'profile_incomplete') showGate(error.code);
      else if (error instanceof RequestsError && error.code === 'ride_not_found') setState({ kind: 'not_found' });
      else setState({ kind: 'error' });
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setPulling(false);
      }
    }
  }, [api, rideId]);

  const refresh = useCallback(() => { void run({ kind: 'refresh' }); }, [run]);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) refresh();
    });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [refresh]);
  useFocusEffect(refresh);

  if (state.kind === 'phone_unverified') return <NotVerifiedRide purpose="request" onBack={backToBoard} />;
  if (state.kind === 'not_found') return <RideDetail onBack={backToBoard} onShare={() => {}} />;

  const status = state.kind === 'status' || state.kind === 'locked' ? state.status : undefined;
  const ride = status?.ride;
  const ready = state.kind === 'status' && state.status.can_request === 'ok';
  function send() {
    if (ready) void run({ kind: 'submit', draft, status: state.status });
  }
  const message = (() => {
    if (status?.can_request === 'already_declined') return copy.declinedForDay(driverFirstName(status.ride));
    if (status?.can_request === 'ride_unavailable') {
      return status.day_state === 'full' ? copy.noFreeSeats : copy.noLongerAvailable;
    }
  })();

  return <RequestSeatLayout onBack={backToBoard} refresh={() => void run({ kind: 'refresh' }, true)} refreshing={pulling}
    footer={(ready || state.kind === 'locked') && <CtaBar>
      <RequestButton label={copy.send} disabled={!ready || busy} busy={state.kind === 'locked' && busy} onPress={send} />
    </CtaBar>}>
    {(state.kind === 'loading' || state.kind === 'redirecting') && <LoadingState />}
    {state.kind === 'error' && <RideCard>
      <RideText>{state.message ?? copy.statusError}</RideText>
      <RideButton label={copy.retry} onPress={refresh} disabled={busy} />
    </RideCard>}
    {state.kind === 'locked' && <RideCard>
      <RideText>{copy.checking}</RideText>
      {!busy && <RideButton label={copy.retry} onPress={() => { void run({ kind: 'retry', locked: state }); }} />}
    </RideCard>}
    {ride && <RequestTripSummary ride={ride} />}
    {message && <RideCard>
      <RideText kind="headline" header>{message}</RideText>
      <RideButton label={copy.seeOtherRides} onPress={openBoard} />
    </RideCard>}
    {ready && <>
      {state.refusal && <Banner text={copy.errors[state.refusal]} tone="warning" />}
      <RequestSeatForm ride={ride} seatsLeft={state.status.seats_left} draft={draft}
        changeDraft={patch => setDraft(current => ({ ...current, ...patch }))} locked={busy} />
    </>}
    {state.kind === 'locked' && <RequestSeatForm ride={ride} seatsLeft={status?.seats_left} draft={state.draft}
      changeDraft={() => {}} locked />}
  </RequestSeatLayout>;
}
