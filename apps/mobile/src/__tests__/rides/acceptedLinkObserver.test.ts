// TAW-9 R-T11c-3: the test-only acceptance observer stops delivering after unsubscribe.
import { expect, jest, test } from '@jest/globals';

type Module = typeof import('../../features/rides/pendingSharedRide');

function freshModule(): Module {
  let loaded: Module | undefined;
  jest.isolateModules(() => { loaded = require('../../features/rides/pendingSharedRide'); });
  return loaded!;
}

test('subscribeAcceptedLink unsubscribe stops delivery while another observer keeps receiving', () => {
  const { subscribeAcceptedLink, retainAcceptedLink } = freshModule();
  const removed: ({ href: string } | null)[] = [];
  const kept: ({ href: string } | null)[] = [];

  const unsubscribe = subscribeAcceptedLink(entry => { removed.push(entry); });
  subscribeAcceptedLink(entry => { kept.push(entry); });
  unsubscribe();

  retainAcceptedLink('/request/0b8e7d6c-5a4f-4e3d-8c2b-1a0f9e8d7c6b');

  expect({ removed, kept }).toEqual({
    removed: [],
    kept: [{ href: '/request/0b8e7d6c-5a4f-4e3d-8c2b-1a0f9e8d7c6b' }],
  });
});
