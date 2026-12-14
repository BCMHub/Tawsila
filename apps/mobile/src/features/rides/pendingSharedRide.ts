import { Platform } from 'react-native';

const maxAgeMs = 30 * 60 * 1000;

let intakeClosed = false;
let pending: { code: string; arrivedAt: number } | null = null;
let requestsEnabled = false;
let browsingCommitted = false;

type AcceptedLink = Readonly<{ href: string }>;
type RouterListener = (href: string) => void;
type DrainSnapshot = Readonly<{
  entry: AcceptedLink | null;
  listener: RouterListener | null;
  generation: number;
}>;

let drain: DrainSnapshot = { entry: null, listener: null, generation: 0 };
const drainListeners = new Set<() => void>();
const acceptanceObservers = new Set<(entry: AcceptedLink | null) => void>();

function updateDrain(next: DrainSnapshot): void {
  const entryChanged = next.entry !== drain.entry;
  drain = next;
  for (const listener of drainListeners) listener();
  if (entryChanged) {
    for (const observer of acceptanceObservers) {
      try { observer(next.entry); } catch { /* Diagnostic observers cannot interrupt intake. */ }
    }
  }
}

export function isLinkIntakeOpen(): boolean {
  return !intakeClosed;
}

export function isBrowsingLinkIntakeEnabled(): boolean {
  return requestsEnabled;
}

export function setLinkBrowsingCommitted(ready: boolean): void {
  if (!ready) {
    requestsEnabled = false;
    return;
  }
  if (intakeClosed) return;
  if (!browsingCommitted && Platform.OS === 'android') {
    getAndroidRideLinkIntake()?.clear?.();
  }
  requestsEnabled = true;
  browsingCommitted = true;
}

export function retainAcceptedLink(href: string): void {
  updateDrain({ ...drain, entry: Object.freeze({ href }) });
}

export function takeAcceptedLink(snapshot: DrainSnapshot): AcceptedLink | null {
  if (snapshot !== drain || !drain.entry) return null;
  const { entry } = drain;
  updateDrain({ ...drain, entry: null });
  return entry;
}

export function getLinkDrainSnapshot(): DrainSnapshot {
  return drain;
}

export function subscribeLinkDrain(listener: () => void): () => void {
  drainListeners.add(listener);
  return () => { drainListeners.delete(listener); };
}

/** Test-observability seam for the retained slot. Observers receive immutable entries. */
export function subscribeAcceptedLink(observer: (entry: AcceptedLink | null) => void): () => void {
  acceptanceObservers.add(observer);
  return () => { acceptanceObservers.delete(observer); };
}

export function registerLinkRouterListener(listener: RouterListener): () => void {
  updateDrain({ ...drain, listener });
  return () => {
    if (drain.listener === listener) updateDrain({ ...drain, listener: null });
  };
}

type NativeSubscription = { remove(): void };
type IOSLinking = {
  getLinkingURL(): string | null;
  clearInitialURL?: () => void;
  addListener(event: 'onURLReceived', listener: (event: { url: string }) => void): NativeSubscription;
};
type AndroidRideLinkIntake = {
  take(): { deliveryId: string; uri: string } | null;
  clear(): void;
  addListener(event: 'onReceiptAvailable', listener: () => void): NativeSubscription;
};

function getNativeModule<T>(name: string): T | null {
  // Resolve native delivery on demand. Importing Expo itself installs globals.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  return requireOptionalNativeModule<T>(name);
}

export function getIOSLinking(): IOSLinking | null {
  return getNativeModule<IOSLinking>('ExpoLinking');
}

export function getAndroidRideLinkIntake(): AndroidRideLinkIntake | null {
  return getNativeModule<AndroidRideLinkIntake>('RideLinkIntake');
}

export function storePendingSharedRide(code: string, arrivedAt = new Date()): void {
  if (intakeClosed) return;
  pending = { code, arrivedAt: arrivedAt.getTime() };
}

export function takePendingSharedRide(now = new Date()): string | null {
  const link = pending;
  clearPendingSharedRide();
  if (!link || now.getTime() - link.arrivedAt >= maxAgeMs) return null;
  return link.code;
}

export function clearPendingSharedRide(): void {
  pending = null;
}

export function closeSharedRideIntake(): void {
  intakeClosed = true;
  requestsEnabled = false;
  clearPendingSharedRide();
  updateDrain({ ...drain, entry: null, generation: drain.generation + 1 });
}

export function clearNativeRideDelivery(): void {
  if (Platform.OS === 'ios') {
    const linking = getIOSLinking();
    if (typeof linking?.clearInitialURL !== 'function') throw Error('ExpoLinking.clearInitialURL is unavailable');
    linking.clearInitialURL();
    return;
  }
  if (Platform.OS === 'android') {
    const receipt = getAndroidRideLinkIntake();
    if (typeof receipt?.clear !== 'function') throw Error('RideLinkIntake.clear is unavailable');
    receipt.clear();
    return;
  }
  throw Error('Native ride delivery is unavailable on this platform');
}
