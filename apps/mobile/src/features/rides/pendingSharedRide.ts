import { Platform } from 'react-native';

const maxAgeMs = 30 * 60 * 1000;

let intakeClosed = false;
let pending: { code: string; arrivedAt: number } | null = null;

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
  clearPendingSharedRide();
}

export function clearNativeRideDelivery(): void {
  // Resolve native delivery on demand. Importing Expo itself installs globals.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
  if (Platform.OS === 'ios') {
    const linking = requireOptionalNativeModule<{ clearInitialURL?: () => void }>('ExpoLinking');
    if (typeof linking?.clearInitialURL !== 'function') throw Error('ExpoLinking.clearInitialURL is unavailable');
    linking.clearInitialURL();
    return;
  }
  if (Platform.OS === 'android') {
    const receipt = requireOptionalNativeModule<{ clear?: () => void }>('RideLinkIntake');
    if (typeof receipt?.clear !== 'function') throw Error('RideLinkIntake.clear is unavailable');
    receipt.clear();
    return;
  }
  throw Error('Native ride delivery is unavailable on this platform');
}
