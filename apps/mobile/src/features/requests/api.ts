import { getSupabase } from '../../lib/supabase';
import type { RideDirection, RideProjection, RideRepeat, RideState } from '../rides/api';

const requestStates = ['pending', 'accepted', 'declined', 'withdrawn', 'expired', 'cancelled'] as const;
const requestGates = ['ok', 'phone_unverified', 'profile_incomplete'] as const;
const rideStates = ['available', 'full', 'departed', 'cancelled', 'withdrawn'] as const;
const rideRequestGates = [...requestGates, 'own_ride', 'ride_unavailable', 'already_declined', 'already_requested'] as const;

export type RequestGate = typeof requestGates[number];
export type RequestState = typeof requestStates[number];
export type RequestDecision = 'accept' | 'decline';
export type RequestTab = 'upcoming' | 'past';
export type RiderCancelReason = 'change_of_plans' | 'found_another_ride' | 'owner_changed_plan' | 'something_else';
export type OwnerCancelReason = 'change_of_plans' | 'car_not_available' | 'not_enough_riders' | 'something_else';
export type CancelScope = 'one_day' | 'chosen_days' | 'all';

type SeriesStatus = 'active' | 'cancelled';
type ClosedRequestState = Exclude<RequestState, 'pending' | 'accepted'>;
type ActorSide = 'rider' | 'owner';
type HoldState = 'confirmed' | 'unavailable' | 'departed' | 'cancelled';

export type PersonView = {
  display: string;
  initials: string;
  member_since: string;
  phone_verified: boolean;
};

type RequestViewBase = {
  request_id: string;
  seats: number;
  state: RequestState;
  expired_cause: 'departed' | 'ride_cancelled' | null;
  closed_by_side: ActorSide | 'system' | null;
  created_at: string;
  decided_at: string | null;
  closed_at: string | null;
  ride_id: string;
  ride_date: string;
  pickup_text: string | null;
  message: string | null;
  ride: RideProjection;
  day_state: RideState;
  series_id: string;
  series_repeat: RideRepeat;
  series_status: SeriesStatus;
  hold: { state: HoldState; by: ActorSide | null; cancelled_at: string | null } | null;
};

export type RequestView = RequestViewBase & {
  role: 'rider';
  client_request_id: string;
  driver: PersonView;
  cancellable: boolean;
  last_cancel_reason: OwnerCancelReason | null;
};

export type OwnerRequestView = RequestViewBase & {
  role: 'owner';
  rider: PersonView;
  last_cancel_reason: RiderCancelReason | null;
};

export type RequestSeatInput = {
  clientRequestId: string;
  rideId: string;
  seats: number;
  pickupText: string | null;
  message: string | null;
};

export type RequestSeatResult = { requestId: string; state: RequestState; replayed: boolean };

export type DecideResult =
  | { result: 'accepted' | 'declined'; request: OwnerRequestView }
  | { result: 'seats_unavailable'; request: OwnerRequestView; seatsLeft: number };

export type CancelMyRideInput = {
  seriesId: string;
  scope: CancelScope;
  rideIds: string[] | null;
  reason: OwnerCancelReason;
};

export type CancelMyRideResult = {
  seriesId: string;
  seriesStatus: SeriesStatus;
  cancelledRideIds: string[];
};

export type MyRideStatus = {
  ride: RideProjection;
  is_owner: boolean;
  day_state: RideState;
  seats_left: number;
  can_request: typeof rideRequestGates[number];
  requests: RequestView[];
  owner?: {
    series_id: string;
    series_repeat: RideRepeat;
    series_status: SeriesStatus;
    pending_count: number;
    riders_count: number;
  } | null;
};

type CancellableDay = { ride_id: string; ride_date: string; departure_time: string; seats_taken: number };

export type RideRequestsPage = {
  ride: RideProjection;
  day_state: RideState;
  series: { series_id: string; repeat: RideRepeat; status: SeriesStatus };
  pending: OwnerRequestView[];
  recent: {
    request_id: string;
    rider: PersonView;
    seats: number;
    state: ClosedRequestState;
    closed_by_side: ActorSide | 'system';
    closed_at: string;
  }[];
  riders: {
    request_id: string;
    rider: PersonView;
    seats: number;
    hold_state: HoldState;
    by: ActorSide | null;
    cancelled_at: string | null;
  }[];
  cancellable_days: CancellableDay[];
};

export type MySeriesResult = {
  series: {
    series_id: string;
    repeat: RideRepeat;
    status: SeriesStatus;
    from_name: string;
    to_name: string;
    direction: RideDirection;
    departure_time: string;
    first_date: string;
    seats_offered: number;
    riders_upcoming: number;
    next_ride_id: string | null;
    cancellable_days: CancellableDay[];
  }[];
};

type TripsInput = { tab: RequestTab; after?: { sortAt: string; itemKey: string }; limit?: number };
type TripItem =
  | { type: 'trip'; item_key: string; sort_at: string; request: RequestView }
  | {
    type: 'drive';
    item_key: string;
    sort_at: string;
    ride: RideProjection;
    series_id: string;
    day_state: RideState;
    seats_taken: number;
    seats_offered: number;
    pending_count: number;
  };

export type TripsResult = {
  items: TripItem[];
  next_cursor: { sort_at: string; item_key: string } | null;
  next: TripItem | null;
};

export type RequestsRpcResponse = { data: unknown; error: { message?: string } | null; status?: number };

export type RequestsClient = {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<RequestsRpcResponse>;
};

export interface RequestsApi {
  canRequest(): Promise<RequestGate>;
  requestSeat(input: RequestSeatInput): Promise<RequestSeatResult>;
  withdrawRequest(id: string): Promise<RequestView>;
  decideRequest(id: string, decision: RequestDecision): Promise<DecideResult>;
  cancelMySeat(id: string, reason: RiderCancelReason): Promise<RequestView>;
  cancelMyRide(input: CancelMyRideInput): Promise<CancelMyRideResult>;
  getMyRideStatus(rideId: string): Promise<MyRideStatus>;
  listRideRequests(rideId: string): Promise<RideRequestsPage>;
  getSeatRequest(id: string): Promise<RequestView | OwnerRequestView>;
  getRequestByClientId(key: string): Promise<RequestView | null>;
  listMySeries(): Promise<MySeriesResult>;
  listMyTrips(input: TripsInput): Promise<TripsResult>;
}

const serverErrorCodes = [
  'not_authenticated', 'missing_argument', 'unsupported_isolation', 'phone_unverified',
  'profile_incomplete', 'ride_not_found', 'account_missing', 'try_again', 'request_conflict',
  'own_ride', 'ride_unavailable', 'invalid_seats', 'not_enough_seats', 'invalid_pickup_text',
  'invalid_message', 'contact_details_not_allowed', 'rate_limited', 'too_many_pending',
  'already_declined', 'already_requested', 'request_not_found', 'request_not_pending',
  'invalid_decision', 'requester_unavailable', 'invalid_reason', 'request_not_cancellable',
  'invalid_scope', 'series_not_found', 'series_not_active', 'invalid_days', 'invalid_tab',
  'invalid_cursor', 'invalid_limit',
] as const;
const errorCodes = [...serverErrorCodes, 'rejected', 'uncertain'] as const;

export type RequestsErrorCode = typeof errorCodes[number];
export type RequestsMessageKey = `requests.errors.${RequestsErrorCode}`;

export class RequestsError extends Error {
  constructor(
    public readonly code: RequestsErrorCode,
    public readonly classification: 'uncertain' | 'rejected',
    public readonly messageKey: RequestsMessageKey,
  ) {
    super(code);
    this.name = 'RequestsError';
  }
}

export function requestsErrorMessageKey(code: string): RequestsMessageKey {
  return `requests.errors.${isOneOf(code, errorCodes) ? code : 'rejected'}`;
}

function uncertainError() {
  return new RequestsError('uncertain', 'uncertain', 'requests.errors.uncertain');
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return allowed.some(item => item === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRide(value: unknown): value is RideProjection {
  return isRecord(value) && typeof value.ride_id === 'string';
}

function isRequestView(value: unknown): value is RequestView | OwnerRequestView {
  return isRecord(value) && typeof value.request_id === 'string' &&
    isOneOf(value.state, requestStates) && (value.role === 'rider' || value.role === 'owner');
}

function isRiderView(value: unknown): value is RequestView {
  return isRequestView(value) && value.role === 'rider' && typeof value.client_request_id === 'string';
}

async function request(run: () => PromiseLike<RequestsRpcResponse>): Promise<unknown> {
  let response: RequestsRpcResponse;
  try {
    response = await run();
  } catch {
    throw uncertainError();
  }

  if (!response) throw uncertainError();
  const { data, error, status } = response;
  if (status === 0 || status === 401 || status === 408 || status === 429 || (status !== undefined && status >= 500)) {
    throw uncertainError();
  }
  if (error || (status !== undefined && status >= 400)) {
    const message = error?.message;
    if (isOneOf(message, serverErrorCodes)) {
      throw new RequestsError(message, 'rejected', requestsErrorMessageKey(message));
    }
    if (status === undefined) throw uncertainError();
    throw new RequestsError('rejected', 'rejected', 'requests.errors.rejected');
  }

  if (data == null) throw uncertainError();
  return data;
}

export function adaptRequestsClient(client: Pick<ReturnType<typeof getSupabase>, 'rpc'>): RequestsClient {
  return {
    rpc: async (name, args) => {
      const { data, error, status } = await client.rpc(name, args);
      return { data, error, status };
    },
  };
}

export function createRequestsApi(client: RequestsClient = adaptRequestsClient(getSupabase())): RequestsApi {
  const rpc = (name: string, args?: Record<string, unknown>) => request(() => client.rpc(name, args));
  const riderWrite = async (name: string, args: Record<string, unknown>) => {
    const data = await rpc(name, args);
    if (!isRiderView(data)) throw uncertainError();
    return data;
  };

  return {
    async canRequest() {
      const data = await rpc('can_request');
      if (!isOneOf(data, requestGates)) throw uncertainError();
      return data;
    },
    async requestSeat(input) {
      const data = await rpc('request_seat', {
        p_client_request_id: input.clientRequestId,
        p_ride_id: input.rideId,
        p_seats: input.seats,
        p_pickup_text: input.pickupText,
        p_message: input.message,
      });
      if (!isRecord(data) || typeof data.request_id !== 'string' ||
          !isOneOf(data.state, requestStates) || typeof data.replayed !== 'boolean') throw uncertainError();
      return { requestId: data.request_id, state: data.state, replayed: data.replayed };
    },
    withdrawRequest(id) {
      return riderWrite('withdraw_request', { p_request_id: id });
    },
    async decideRequest(id, decision) {
      const data = await rpc('decide_request', { p_request_id: id, p_decision: decision });
      if (!isRecord(data) || !isRequestView(data.request) || data.request.role !== 'owner') throw uncertainError();
      if (data.result === 'seats_unavailable' && typeof data.seats_left === 'number') {
        return { result: data.result, request: data.request, seatsLeft: data.seats_left };
      }
      if (data.result === 'accepted' || data.result === 'declined') {
        return { result: data.result, request: data.request };
      }
      throw uncertainError();
    },
    cancelMySeat(id, reason) {
      return riderWrite('cancel_my_seat', { p_request_id: id, p_reason: reason });
    },
    async cancelMyRide(input) {
      const data = await rpc('cancel_my_ride', {
        p_series_id: input.seriesId,
        p_scope: input.scope,
        p_ride_ids: input.rideIds,
        p_reason: input.reason,
      });
      if (!isRecord(data) || typeof data.series_id !== 'string' ||
          (data.series_status !== 'active' && data.series_status !== 'cancelled') ||
          !Array.isArray(data.cancelled_ride_ids) ||
          !data.cancelled_ride_ids.every(id => typeof id === 'string')) throw uncertainError();
      return { seriesId: data.series_id, seriesStatus: data.series_status, cancelledRideIds: data.cancelled_ride_ids };
    },
    async getMyRideStatus(rideId) {
      const data = await rpc('get_my_ride_status', { p_ride_id: rideId });
      if (!isRecord(data) || !isRide(data.ride) || typeof data.is_owner !== 'boolean' ||
          !isOneOf(data.day_state, rideStates) || typeof data.seats_left !== 'number' ||
          !isOneOf(data.can_request, rideRequestGates) || !Array.isArray(data.requests)) throw uncertainError();
      return data as MyRideStatus;
    },
    async listRideRequests(rideId) {
      const data = await rpc('list_ride_requests', { p_ride_id: rideId });
      if (!isRecord(data) || !isRide(data.ride) || !isOneOf(data.day_state, rideStates) ||
          !isRecord(data.series) || !Array.isArray(data.pending) || !Array.isArray(data.recent) ||
          !Array.isArray(data.riders) || !Array.isArray(data.cancellable_days)) throw uncertainError();
      return data as RideRequestsPage;
    },
    async getSeatRequest(id) {
      const data = await rpc('get_seat_request', { p_request_id: id });
      if (!isRequestView(data)) throw uncertainError();
      return data;
    },
    async getRequestByClientId(key) {
      const data = await rpc('get_request_by_client_id', { p_client_request_id: key });
      if (!isRecord(data) || (data.request !== null && !isRiderView(data.request))) throw uncertainError();
      return data.request;
    },
    async listMySeries() {
      const data = await rpc('list_my_series');
      if (!isRecord(data) || !Array.isArray(data.series)) throw uncertainError();
      return data as MySeriesResult;
    },
    async listMyTrips({ tab, after, limit = 50 }) {
      const data = await rpc('list_my_trips', {
        p_tab: tab,
        p_after_sort_at: after?.sortAt ?? null,
        p_after_key: after?.itemKey ?? null,
        p_limit: limit,
      });
      if (!isRecord(data) || !Array.isArray(data.items) ||
          (data.next_cursor !== null && !isRecord(data.next_cursor)) ||
          (data.next !== null && !isRecord(data.next))) throw uncertainError();
      return data as TripsResult;
    },
  };
}
