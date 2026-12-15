import 'react-native-url-polyfill/auto';
import { Platform } from 'react-native';
import {
  getAndroidRideLinkIntake, getIOSLinking, getLinkDrainSnapshot, isBrowsingLinkIntakeEnabled,
  isLinkIntakeOpen, registerLinkRouterListener, retainAcceptedLink, storePendingSharedRide, takeAcceptedLink,
} from '../features/rides/pendingSharedRide';
import { getShareLinkOrigin } from '../features/rides/shareLinkBase';

// Accept the ambiguous characters that the server normalizes on lookup.
const ridePath = /^\/r\/([0-9A-TV-Z]{8})$/i;
const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
// Exactly /ride/<id>/request, /ride/<id>/requests and /request/<id> (R-15); nothing is stored for them.
const requestPath = new RegExp(`^/(?:ride/${uuid}/requests?|request/${uuid})$`);
// The path as written, so URL normalization cannot turn another route into a request link.
const rawHttpsPath = /^https:\/\/[^/\\?#\s]+(\/[^?#]*)$/i;
const rawSchemePath = /^tawsila:\/\/([^?#]*)$/i;

type Link = { href: string; code?: string };

function parseLink(path: string): Link | null {
  let pathname = path;
  if (path.startsWith('/')) {
    if (requestPath.test(path)) return { href: path };
  } else {
    try {
      const url = new URL(path);
      if (/^https:\/\//i.test(path) && url.hostname && !url.username && !url.password) {
        pathname = url.pathname;
        if (rawHttpsPath.exec(path)?.[1] === pathname && requestPath.test(pathname) &&
          url.origin === getShareLinkOrigin(process.env.EXPO_PUBLIC_SHARE_LINK_BASE_URL)) {
          return { href: pathname };
        }
      } else if (/^tawsila:\/\//i.test(path) && url.host === 'r' && !url.username && !url.password) {
        pathname = `/r${url.pathname}`;
      } else if (/^tawsila:\/\//i.test(path)) {
        const request = `/${rawSchemePath.exec(path)?.[1] ?? ''}`;
        return request === `/${url.host}${url.pathname}` && requestPath.test(request) ? { href: request } : null;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  const code = ridePath.exec(pathname)?.[1];
  return code ? { href: `/r/${code}`, code } : null;
}

let latestHref: string | null = null;
let initialIOSHref: string | null = null;
let firstStackCommit = false;
let iosSubscription: { remove(): void } | undefined;

function acceptLink(link: Link | null): string | null {
  if (!link || !isLinkIntakeOpen()) return null;
  if (!isBrowsingLinkIntakeEnabled()) {
    if (!link.code) return null;
    storePendingSharedRide(link.code);
  } else {
    retainAcceptedLink(link.href);
  }
  latestHref = link.href;
  return link.href;
}

function startIOSEvents(): void {
  if (iosSubscription || !isLinkIntakeOpen()) return;
  iosSubscription = getIOSLinking()?.addListener?.('onURLReceived', ({ url }) => {
    const link = parseLink(url);
    if (!firstStackCommit && link && link.href === initialIOSHref) {
      initialIOSHref = null;
      return;
    }
    acceptLink(link);
  });
}

// Expo Router reads the Expo launch registry before calling redirectSystemPath.
if (Platform.OS === 'ios' && typeof window !== 'undefined') startIOSEvents();

export function markLinkStackCommitted(): void {
  firstStackCommit = true;
  initialIOSHref = null;
}

function acceptAndroidReceipt(): void {
  if (!isLinkIntakeOpen()) return;
  const receipt = getAndroidRideLinkIntake()?.take?.();
  if (receipt) acceptLink(parseLink(receipt.uri));
}

function returnInitialHref(): string {
  takeAcceptedLink(getLinkDrainSnapshot());
  return latestHref ?? '/';
}

function existingRoute(link: Link | null): string {
  if (link?.code) storePendingSharedRide(link.code);
  return link?.href ?? '/';
}

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return existingRoute(parseLink(path));
  if (!isLinkIntakeOpen()) return initial ? '/' : null;
  if (Platform.OS === 'android') {
    acceptAndroidReceipt();
    if (initial) return returnInitialHref();
    return parseLink(path) ? null : '/';
  }

  startIOSEvents();
  const linking = getIOSLinking();
  if (!initial) return parseLink(path) ? null : '/';
  if (!linking?.getLinkingURL) return existingRoute(parseLink(path));
  if (!latestHref) {
    const url = linking.getLinkingURL();
    if (url) initialIOSHref = acceptLink(parseLink(url));
  }
  return returnInitialHref();
}

export function legacy_subscribe(listener: (href: string) => void): () => void {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return () => {};
  const unregister = registerLinkRouterListener(listener);
  if (Platform.OS === 'ios') {
    startIOSEvents();
    return () => {
      iosSubscription?.remove();
      iosSubscription = undefined;
      unregister();
    };
  }

  const subscription = getAndroidRideLinkIntake()?.addListener?.('onReceiptAvailable', acceptAndroidReceipt);
  acceptAndroidReceipt();
  return () => {
    subscription?.remove();
    unregister();
  };
}
