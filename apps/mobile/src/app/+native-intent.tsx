import 'react-native-url-polyfill/auto';
import { storePendingSharedRide } from '../features/rides/pendingSharedRide';
import { getShareLinkOrigin } from '../features/rides/shareLinkBase';

// Accept the ambiguous characters that the server normalizes on lookup.
const ridePath = /^\/r\/([0-9A-TV-Z]{8})$/i;
const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
// Exactly /ride/<id>/request, /ride/<id>/requests and /request/<id> (R-15); nothing is stored for them.
const requestPath = new RegExp(`^/(?:ride/${uuid}/requests?|request/${uuid})$`);
// The path as written, so URL normalization cannot turn another route into a request link.
const rawHttpsPath = /^https:\/\/[^/\\?#\s]+(\/[^?#]*)$/i;
const rawSchemePath = /^tawsila:\/\/([^?#]*)$/i;

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  let pathname = path;
  if (path.startsWith('/')) {
    if (requestPath.test(path)) return path;
  } else {
    try {
      const url = new URL(path);
      if (/^https:\/\//i.test(path) && url.hostname && !url.username && !url.password) {
        pathname = url.pathname;
        if (rawHttpsPath.exec(path)?.[1] === pathname && requestPath.test(pathname) &&
          url.origin === getShareLinkOrigin(process.env.EXPO_PUBLIC_SHARE_LINK_BASE_URL)) {
          return pathname;
        }
      } else if (/^tawsila:\/\//i.test(path) && url.host === 'r' && !url.username && !url.password) {
        pathname = `/r${url.pathname}`;
      } else if (/^tawsila:\/\//i.test(path)) {
        const request = `/${rawSchemePath.exec(path)?.[1] ?? ''}`;
        return request === `/${url.host}${url.pathname}` && requestPath.test(request) ? request : '/';
      } else {
        return '/';
      }
    } catch {
      return '/';
    }
  }

  const code = ridePath.exec(pathname)?.[1];
  if (!code) return '/';

  storePendingSharedRide(code);
  return `/r/${code}`;
}
