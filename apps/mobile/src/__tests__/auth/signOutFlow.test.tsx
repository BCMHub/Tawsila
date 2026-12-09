/* eslint-disable @typescript-eslint/no-require-imports -- Load router and fixtures in the harness isolate. */

import { expect, jest, test } from '@jest/globals';
import { resolve } from 'node:path';
import ts from 'typescript';
import {
  createSignOutFixtures, signOutBaseUrl, signOutSessionKey, signOutUserId, withSignOutRuntimes,
} from './signOutHarness';

test('H1_destroyedRuntimeIsInertAndNextRuntimeReadsDurableState', async () => {
  const fixtures = createSignOutFixtures();
  const pendingRide = 'CODE1234';
  const pendingSeat = {
    rideId: 'fixture-ride', clientRequestId: 'fixture-request', seats: 1, pickupText: '', message: '',
  };
  let firstReact: unknown;
  let firstHost: unknown;
  let storedSession: string | undefined;
  let releaseLateWork: () => Promise<void>;
  let deadlineHandle: unknown;
  let activations = 0;

  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      firstReact = runtime.React;
      firstHost = runtime.host;
      await runtime.seedSignedIn();
      storedSession = fixtures.rawStore.get(signOutSessionKey);
      expect(storedSession).toBeDefined();

      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      const owner = runtime.host.ownerHandle();
      expect(owner).not.toBeNull();
      if (!owner) throw Error('Fixture owner was lost');
      await runtime.ui.waitFor(() => expect(runtime.observations.requests).toContainEqual(expect.objectContaining({
        method: 'POST', url: `${signOutBaseUrl}/rest/v1/rpc/list_rides`,
      })));
      expect(runtime.observations.listeners).toContainEqual(expect.objectContaining({ source: 'appState', action: 'add' }));

      runtime.pendingRide.storePendingSharedRide(pendingRide);
      const { getAttemptSession } = require('../../features/requests/attemptSession') as
        typeof import('../../features/requests/attemptSession');
      const session = await getAttemptSession(owner);
      if (!session) throw Error('Fixture session was lost');
      runtime.pendingSeat.savePendingAttempt(pendingSeat, session);
      expect(runtime.pendingSeat.listPendingAttempts(session)).toHaveLength(1);

      const markerRead = runtime.markerFile.hold('text');
      const work = runtime.marker.readAfterWrites().then(async () => {
        if (!runtime.isAlive()) return;
        await runtime.secureStorage.setItem(signOutSessionKey + '-user', JSON.stringify({ late: true }));
        runtime.host.snapshot();
        await runtime.reload();
      });
      const url = `${signOutBaseUrl}/rest/v1/rpc/teardown_probe`;
      const response = runtime.transport.hold('POST', url);
      const request = Promise.resolve(runtime.host.dataClient(owner).rpc('teardown_probe'));
      await Promise.all([markerRead.arrived, response.arrived]);
      releaseLateWork = async () => {
        markerRead.release();
        response.release(Response.json({}));
        await Promise.all([work, request]);
      };

      runtime.host.onEvent(event => { if (event.kind === 'appActive') activations += 1; });
      await runtime.ui.act(async () => {
        await runtime.emitAppState('active');
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(activations).toBe(1);
      expect(runtime.observations.timers).toContainEqual(expect.objectContaining({ kind: 'interval', action: 'add' }));
      deadlineHandle = runtime.host.clock.setTimeout(() => { void runtime.reload(); }, 60_000);
      expect(runtime.observations.timers).toContainEqual(expect.objectContaining({ handle: deadlineHandle, action: 'add' }));
    },
    async afterFirst(runtime) {
      const before = runtime.activity();
      await releaseLateWork();
      await runtime.ui.act(async () => {
        await jest.advanceTimersByTimeAsync(61_000);
        await runtime.emitAppState('background');
        await runtime.emitAppState('active');
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(runtime.activity()).toEqual(before);
      expect(activations).toBe(1);
      expect(runtime.host.ownerHandle()).toBeNull();
      expect(runtime.observations.listeners).toContainEqual(expect.objectContaining({ source: 'appState', action: 'remove' }));
      expect(runtime.observations.timers).toContainEqual(expect.objectContaining({ handle: deadlineHandle, action: 'clear' }));
      expect(runtime.pendingTimers()).toEqual([]);
    },
    async second(runtime) {
      expect(runtime.React).not.toBe(firstReact);
      expect(runtime.host).not.toBe(firstHost);
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      expect(fixtures.rawStore.get(signOutSessionKey)).toBe(storedSession);
      expect(await runtime.marker.readAfterWrites()).toBe('verified-v1');
      expect(await runtime.secureStorage.getItem(signOutSessionKey)).toContain(signOutUserId);

      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      expect(runtime.host.ownerHandle()).not.toBeNull();
      const { getAttemptSession } = require('../../features/requests/attemptSession') as
        typeof import('../../features/requests/attemptSession');
      const session = await getAttemptSession(runtime.host.ownerHandle());
      if (!session) throw Error('Fixture session was lost');
      expect(runtime.pendingSeat.listPendingAttempts(session)).toEqual([]);
    },
  });
});

const requestsDirectory = resolve(__dirname, '../../features/requests');
const pendingAttemptFile = resolve(requestsDirectory, 'pendingAttempt.ts');
const attemptSessionFile = resolve(requestsDirectory, 'attemptSession.ts');

function seatSourceProgram(fileName: string, fixture?: string) {
  const options: ts.CompilerOptions = { noResolve: true, noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, target, ...args) => name === fileName && fixture !== undefined
    ? ts.createSourceFile(name, fixture, target, true)
    : getSourceFile(name, target, ...args);
  const program = ts.createProgram([fileName], options, host);
  const source = program.getSourceFile(fileName);
  if (!source) throw Error(`Missing scan input ${fileName}`);
  return { source, checker: program.getTypeChecker() };
}

function forbiddenImports(source: ts.SourceFile, module: string, exported: string): string[] {
  return source.statements.flatMap(statement => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== module) return [];
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) return [];
    if (ts.isNamespaceImport(bindings)) return [bindings.name.text];
    // propertyName is the export name even when name is a local alias.
    return bindings.elements
      .filter(item => (item.propertyName ?? item.name).text === exported)
      .map(item => item.name.text);
  });
}

function seatMakerArguments(source: ts.SourceFile, checker: ts.TypeChecker) {
  return source.statements.flatMap(statement => {
    if (!ts.isFunctionDeclaration(statement) || !statement.body) return [];
    const maker = statement.parameters.find(parameter => parameter.name.getText(source) === 'makeClient');
    if (!maker) return [];
    const makerBinding = checker.getSymbolAtLocation(maker.name);
    const functionName = statement.name?.text;
    const calls: { functionName: string | undefined; arguments: string[]; usesAttemptOwner: boolean }[] = [];
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && checker.getSymbolAtLocation(node.expression) === makerBinding) {
        const [argument] = node.arguments;
        const binding = argument && ts.isPropertyAccessExpression(argument)
          ? checker.getSymbolAtLocation(argument.expression)?.valueDeclaration
          : undefined;
        const usesAttemptOwner = argument !== undefined && ts.isPropertyAccessExpression(argument) &&
          argument.name.text === 'owner' && binding !== undefined && ts.isBindingElement(binding) &&
          (binding.propertyName ?? binding.name).getText(source) === 'attempt';
        calls.push({
          functionName,
          arguments: node.arguments.map(value => value.getText(source)),
          usesAttemptOwner,
        });
      }
      ts.forEachChild(node, visit);
    }
    visit(statement.body);
    return calls;
  });
}

test('T11 seat code: pendingAttempt does not import createClient', () => {
  const { source } = seatSourceProgram(pendingAttemptFile);
  expect(forbiddenImports(source, '@supabase/supabase-js', 'createClient')).toEqual([]);
});

test('T11 seat code: the scan rejects an aliased createClient import', () => {
  const { source } = seatSourceProgram(pendingAttemptFile, `
    import { createClient as unguardedClient } from '@supabase/supabase-js';
    const misleadingString = 'import { createClient } from nowhere';
  `);
  expect(forbiddenImports(source, '@supabase/supabase-js', 'createClient')).toEqual(['unguardedClient']);
  const safeFixture = seatSourceProgram(pendingAttemptFile, `
    import { AuthClient as createClient } from '@supabase/supabase-js';
  `);
  expect(forbiddenImports(safeFixture.source, '@supabase/supabase-js', 'createClient')).toEqual([]);
});

test('T11 seat code: both makers receive the selected attempt owner', () => {
  const { source, checker } = seatSourceProgram(pendingAttemptFile);
  expect(seatMakerArguments(source, checker)).toEqual([
    { functionName: 'sendPendingAttempt', arguments: ['attempt.owner'], usesAttemptOwner: true },
    { functionName: 'reconcilePendingAttempt', arguments: ['attempt.owner'], usesAttemptOwner: true },
  ]);
});

test('T11 seat code: session lookup does not import getSupabase', () => {
  const { source } = seatSourceProgram(attemptSessionFile);
  expect(forbiddenImports(source, '../../lib/supabase', 'getSupabase')).toEqual([]);
});

const seatCallerFiles = [
  resolve(requestsDirectory, 'RequestSeatScreen.tsx'),
  resolve(requestsDirectory, 'TripsScreen.tsx'),
  resolve(requestsDirectory, 'RequestDetailScreen.tsx'),
  resolve(requestsDirectory, '../rides/RideDetailRoute.tsx'),
  resolve(requestsDirectory, '../rides/RideBoard.tsx'),
];

function callName(expression: ts.Expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
}

function callsIn(source: ts.SourceFile) {
  const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return calls;
}

function seatReaderIsBound(call: ts.CallExpression) {
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  const factory = call.expression.expression;
  if (!ts.isCallExpression(factory) || callName(factory.expression) !== 'createRequestsApi') return false;
  const [adapter] = factory.arguments;
  if (!adapter || !ts.isCallExpression(adapter) || callName(adapter.expression) !== 'adaptRequestsClient') return false;
  const [client] = adapter.arguments;
  return client && ts.isCallExpression(client) && ts.isPropertyAccessExpression(client.expression) &&
    client.expression.name.text === 'dataClient' && client.arguments[0]?.getText() === 'owner' &&
    ts.isCallExpression(client.expression.expression) &&
    callName(client.expression.expression.expression) === 'getHost';
}

test('T11 seat code: gate and status calls use host dataClient(owner)', () => {
  const readers = [seatCallerFiles[0], seatCallerFiles[3]].flatMap(file => {
    const { source } = seatSourceProgram(file);
    expect(forbiddenImports(source, '../../lib/supabase', 'getSupabase')).toEqual([]);
    return callsIn(source).filter(call => ['canRequest', 'getMyRideStatus'].includes(callName(call.expression) ?? ''));
  });
  expect(readers).toHaveLength(3);
  expect(readers.filter(call => !seatReaderIsBound(call)).map(call => call.getText())).toEqual([]);
});

function isAttemptSession(node: ts.Expression | undefined, checker: ts.TypeChecker): boolean {
  if (!node) return false;
  if (ts.isAwaitExpression(node)) return isAttemptSession(node.expression, checker);
  if (ts.isCallExpression(node)) {
    const binding = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
    return !!binding && ts.isImportSpecifier(binding) && (binding.propertyName ?? binding.name).text === 'getAttemptSession';
  }
  if (!ts.isIdentifier(node)) return false;
  const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (binding && ts.isVariableDeclaration(binding)) return isAttemptSession(binding.initializer, checker);
  if (!binding || !ts.isParameter(binding) || !ts.isArrowFunction(binding.parent)) return false;
  const continuation = binding.parent.parent;
  return ts.isCallExpression(continuation) && ts.isPropertyAccessExpression(continuation.expression) &&
    continuation.expression.name.text === 'then' && isAttemptSession(continuation.expression.expression, checker);
}

test('T11 seat code: store and reader sessions originate at getAttemptSession', () => {
  const sessionArgument: Record<string, number> = {
    listPendingAttempts: 0, getPendingAttempt: 0, savePendingAttempt: 1, sendPendingAttempt: 1, reconcilePendingAttempt: 1,
  };
  const unbound = seatCallerFiles.flatMap(file => {
    const { source, checker } = seatSourceProgram(file);
    return callsIn(source).flatMap(call => {
      const name = callName(call.expression);
      const index = name ? sessionArgument[name] : undefined;
      return index !== undefined && !isAttemptSession(call.arguments[index], checker) ? [call.getText()] : [];
    });
  });
  expect(unbound).toEqual([]);
});

function isOwnerCheck(
  condition: ts.Expression, operator: ts.SyntaxKind, owner: ts.Symbol, checker: ts.TypeChecker,
) {
  if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== operator ||
      !ts.isStringLiteral(condition.right) || condition.right.text !== 'ok' ||
      !ts.isCallExpression(condition.left)) return false;
  const { expression, arguments: [handle] } = condition.left;
  const imported = checker.getSymbolAtLocation(expression)?.declarations?.[0];
  return !!imported && ts.isImportSpecifier(imported) &&
    (imported.propertyName ?? imported.name).text === 'checkSeatOwner' &&
    !!handle && checker.getSymbolAtLocation(handle) === owner;
}

function seatFormHref(node: ts.Expression | undefined, checker: ts.TypeChecker): boolean {
  if (!node) return false;
  if (ts.isStringLiteral(node)) return /^\/ride\/[^/]+\/request(?:[?#]|$)/.test(node.text);
  if (ts.isTemplateExpression(node)) return node.head.text === '/ride/' && node.templateSpans.length === 1 &&
    /^\/request(?:[?#]|$)/.test(node.templateSpans[0].literal.text);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.some(property => ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === 'pathname' && seatFormHref(property.initializer, checker));
  }
  if (!ts.isIdentifier(node)) return false;
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  return !!declaration && ts.isVariableDeclaration(declaration) &&
    declaration.initializer !== node && seatFormHref(declaration.initializer, checker);
}

function unguardedSeatPushes(source: ts.SourceFile, checker: ts.TypeChecker) {
  return callsIn(source).filter(call => {
    if (callName(call.expression) !== 'push') return false;
    if (!seatFormHref(call.arguments[0], checker)) return false;

    const owner = checker.resolveName('owner', call, ts.SymbolFlags.Value, false);
    if (!owner) return true;
    for (let child: ts.Node = call; child.parent && !ts.isFunctionLike(child.parent); child = child.parent) {
      const parent = child.parent;
      if (ts.isIfStatement(parent) && parent.thenStatement === child &&
          isOwnerCheck(parent.expression, ts.SyntaxKind.EqualsEqualsEqualsToken, owner, checker)) return false;
      if (!ts.isBlock(parent) || !ts.isStatement(child)) continue;
      const earlier = parent.statements.slice(0, parent.statements.indexOf(child));
      if (earlier.some(statement => ts.isIfStatement(statement) &&
          (ts.isReturnStatement(statement.thenStatement) || (ts.isBlock(statement.thenStatement) &&
            statement.thenStatement.statements.length === 1 && ts.isReturnStatement(statement.thenStatement.statements[0]))) &&
          isOwnerCheck(statement.expression, ts.SyntaxKind.ExclamationEqualsEqualsToken, owner, checker))) return false;
    }
    return true;
  }).map(call => call.getText());
}

test('T11 seat code: every seat form push depends on the originating owner check', () => {
  expect(seatCallerFiles.flatMap(file => {
    const { source, checker } = seatSourceProgram(file);
    return unguardedSeatPushes(source, checker);
  })).toEqual([]);
});

test.each([
  '',
  'checkSeatOwner(owner);',
  "if (checkSeatOwner(otherOwner) !== 'ok') return;",
])('T11 seat code: a direct form push without the owner check fails the scan (%p)', guard => {
  const push = "router.push({ pathname: '/ride/[id]/request', params: { id } })";
  const { source, checker } = seatSourceProgram(seatCallerFiles[0], `
    import { checkSeatOwner } from './attemptSession';
    function enter(id: string, owner: object, otherOwner: object) {
      ${guard}
      ${push};
    }
  `);
  expect(unguardedSeatPushes(source, checker)).toEqual([push]);
});

type MatrixRuntime = Parameters<Parameters<typeof withSignOutRuntimes>[1]['first']>[0];
type MatrixFixtures = ReturnType<typeof createSignOutFixtures>;
const rpc = (name: string) => `${signOutBaseUrl}/rest/v1/rpc/${name}`;
const matrixRide = {
  ride_id: 'matrix-ride', share_code: 'CODE1234', route_id: 'route-1', direction: 'a_to_b',
  from_name: 'Maadi', to_name: 'New Cairo', from_area: null, to_area: null, duration_minutes: 45,
  ride_date: '2026-12-22', departure_time: '07:30', departs_at: '2026-12-22T05:30:00Z',
  flex_minutes: 10, seats_offered: 2, seats_left: 1, repeat: 'once', pickup_note: 'Gate 2',
  notes: null, created_at: '2026-11-19T09:55:00Z', state: 'available', is_own: false,
  owner_display: 'Matrix Driver', owner_initials: 'MD', owner_member_since: 'Oct 2026',
  owner_phone_verified: true, car_label: 'Sedan',
} satisfies import('../../features/rides/api').RideProjection;
const matrixRequest = {
  request_id: 'matrix-request', client_request_id: 'matrix-key', role: 'rider', seats: 1, state: 'accepted',
  ride_id: matrixRide.ride_id, ride_date: matrixRide.ride_date, ride: matrixRide, day_state: 'available',
  driver: { display: 'Matrix Driver', initials: 'MD', member_since: 'Oct 2026', phone_verified: true },
  hold: { state: 'confirmed' }, cancellable: true, series_repeat: 'once',
};

function routerFixture(fixtures: MatrixFixtures) {
  fixtures.server.respond('POST', rpc('get_ride'), () => Response.json(matrixRide));
  fixtures.server.respond('POST', rpc('get_my_ride_status'), () => Response.json({
    ride: matrixRide, can_request: 'ok', is_owner: false, day_state: 'available', seats_left: 1, requests: [],
  }));
  fixtures.server.respond('POST', rpc('list_my_trips'), () => Response.json({
    items: [], next: null, next_cursor: null,
  }));
  fixtures.server.respond('POST', rpc('list_my_series'), () => Response.json({ series: [] }));
  fixtures.server.respond('POST', rpc('get_seat_request'), () => Response.json(matrixRequest));
  fixtures.server.respond('POST', rpc('cancel_my_seat'), () => Response.json({ ...matrixRequest, state: 'cancelled' }));
  fixtures.server.respond('POST', rpc('can_publish'), () => Response.json('ok'));
  fixtures.server.respond('GET', `${signOutBaseUrl}/rest/v1/vehicles?select=brand%3Acar_brands%28name%29%2Cmodel%3Acar_models%28name%29%2Ctype%3Acar_types%28name%2Cpassenger_seats%29`,
    () => Response.json({ brand: null, model: null, type: { name: 'Sedan', passenger_seats: 4 } }));
}

async function startMatrix(runtime: MatrixRuntime) {
  await runtime.seedSignedIn();
  await runtime.mount();
  await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
  await runtime.ui.screen.findByRole('header', { name: 'Rides' });
  return (require('expo-router') as typeof import('expo-router')).router;
}

function tapSignOut(runtime: MatrixRuntime) {
  type Owner = NonNullable<ReturnType<typeof runtime.host.ownerHandle>>;
  const owner = runtime.host.ownerHandle();
  if (!owner) throw Error('The matrix requires a committed owner at the tap');
  const auth = runtime.auth as typeof runtime.auth & { signOut?: (owner: Owner) => 'started' | 'ignored' };
  // Task 9 publishes this entry through the real provider. The baseline still runs
  // the held work and exercises the guards when the entry is absent.
  return auth?.signOut?.(owner);
}

function welcomeMounted(runtime: MatrixRuntime) {
  return runtime.ui.screen.queryByRole('button', { name: 'Continue with Google' }) !== null;
}

test.each([
  'Trips refresh', 'Trips loadMore', 'cancel confirmation', 'Profile myProfile',
  'Profile setRole', 'post-ride publish', 'ride-detail load', 'ride-detail gate', 'seat form status',
] as const)('[stage:9] T7 %s held across sign-out cannot reopen a protected route', async work => {
  const fixtures = createSignOutFixtures();
  routerFixture(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const router = await startMatrix(runtime);
      const { act, fireEvent, screen } = runtime.ui;
      type Hold = ReturnType<typeof runtime.transport.hold>;
      let held: Hold;
      let reply: Response;
      if (work === 'Trips refresh' || work === 'Trips loadMore') {
        const empty = { items: [], next: null, next_cursor: null };
        const cursor = { sort_at: matrixRide.departs_at, item_key: 'trip:matrix-request' };
        fixtures.server.respond('POST', rpc('list_my_trips'), () => Response.json({ ...empty, next_cursor: cursor }));
        await act(async () => { router.push('/(tabs)/trips'); });
        await screen.findByTestId('trips-list');
        const list = screen.getByTestId('trips-list');
        await runtime.ui.waitFor(() => expect(runtime.observations.requests.some(call => call.url === rpc('list_my_trips'))).toBe(true));
        await act(async () => {});
        held = runtime.transport.hold('POST', rpc('list_my_trips'));
        if (work === 'Trips refresh') await runtime.ui.userEvent.setup().pullToRefresh(list);
        else await fireEvent(list, 'onEndReached', { distanceFromEnd: 0 });
        reply = Response.json(empty);
      } else if (work === 'cancel confirmation') {
        await act(async () => { router.push('/request/matrix-request'); });
        await fireEvent.press(await screen.findByRole('button', { name: 'Cancel my seat' }));
        await fireEvent.press(await screen.findByRole('radio', { name: 'Change of plans' }));
        held = runtime.transport.hold('POST', rpc('cancel_my_seat'));
        await fireEvent.press(await screen.findByTestId('cancel-sheet-submit'));
        reply = Response.json({ ...matrixRequest, state: 'cancelled' });
      } else if (work === 'Profile myProfile') {
        held = runtime.transport.hold('GET', `${signOutBaseUrl}/rest/v1/profiles?select=role`);
        await act(async () => { router.push('/(tabs)/profile'); });
        reply = Response.json([{ role: 'both' }]);
      } else if (work === 'Profile setRole') {
        await act(async () => { router.push('/(tabs)/profile'); });
        held = runtime.transport.hold('POST', rpc('set_role'));
        await fireEvent.press(await screen.findByRole('button', { name: 'I have a car' }));
        reply = Response.json({});
      } else if (work === 'post-ride publish') {
        await act(async () => { router.push('/post'); });
        await fireEvent.press(await screen.findByRole('button', { name: 'Continue' }));
        await fireEvent.press(await screen.findByRole('button', { name: 'Continue' }));
        held = runtime.transport.hold('POST', rpc('publish_ride'));
        await fireEvent.press(await screen.findByRole('button', { name: 'Publish ride' }));
        reply = Response.json({ ride_id: matrixRide.ride_id, series_id: 'series', ride_count: 1,
          share_code: matrixRide.share_code, replayed: false });
      } else if (work === 'ride-detail gate') {
        await act(async () => { router.push('/ride/matrix-ride'); });
        held = runtime.transport.hold('POST', rpc('can_request'));
        await fireEvent.press(await screen.findByRole('button', { name: 'Request a seat' }));
        reply = Response.json('ok');
      } else if (work === 'seat form status') {
        held = runtime.transport.hold('POST', rpc('get_my_ride_status'));
        await act(async () => { router.push('/ride/matrix-ride/request'); });
        reply = Response.json({ ride: matrixRide, is_owner: false, day_state: 'available',
          seats_left: 1, can_request: 'ok', requests: [] });
      } else {
        held = runtime.transport.hold('POST', rpc('get_ride'));
        await act(async () => { router.push('/ride/matrix-ride'); });
        reply = Response.json(matrixRide);
      }

      const arrived = jest.fn();
      void held.arrived.then(arrived);
      await runtime.ui.waitFor(() => expect(arrived).toHaveBeenCalled());
      const markerWrite = runtime.markerFile.hold('write');
      try {
        await act(async () => { tapSignOut(runtime); });
        const atTap = runtime.observations.requests.length;
        await act(async () => { held.release(reply); });
        await act(async () => { router.push('/ride/matrix-ride'); });
        const followUps = runtime.observations.requests.slice(atTap)
          .filter(call => call.url.startsWith(`${signOutBaseUrl}/rest/`) &&
            /^Bearer (?!fixture-publishable-key$).+/.test(new Headers(call.init?.headers).get('authorization') ?? ''));
        expect({
          welcome: welcomeMounted(runtime),
          rideMounted: screen.queryByRole('button', { name: 'Request a seat' }) !== null,
          authenticatedFollowUps: followUps.map(call => new URL(call.url).pathname),
        }).toEqual({ welcome: true, rideMounted: false, authenticatedFollowUps: [] });
      } finally {
        markerWrite.release();
      }
    },
    async second() {},
  });
});

test.each(['ticket', 'local', 'local after cleanup', 'local during held reload'] as const)(
  '[stage:9] T7 %s refuses retained sign-in and protected mounts across provider remount',
  async mode => {
    const fixtures = createSignOutFixtures();
    routerFixture(fixtures);
    const providerGoogle = jest.fn(async () => { throw Object.assign(Error('Fixture sign-in cancelled'), { code: 'cancelled' }); });
    type HostDeps = import('../../features/auth/host').AuthHostDeps;
    let ownerStorage: Parameters<HostDeps['newAuthClient']>[0]['storage'];
    const releaseEnd = Promise.withResolvers<void>();
    const releaseReload = Promise.withResolvers<void>();
    let holdEnd = false;
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        const router = await startMatrix(runtime);
        const retained = runtime.auth!.signIn;
        if (mode !== 'ticket') {
          const { sessionJson } = require('./host/harness') as typeof import('./host/harness');
          runtime.rawStorage.rejectNext('set', signOutSessionKey, 'before');
          await ownerStorage.setItem(signOutSessionKey, sessionJson({ user: { id: signOutUserId } }));
          expect(runtime.host.sessionStatus(runtime.host.ownerHandle()!)).toBe('unpersisted');
        }

        const logout = mode === 'ticket' ? runtime.transport.hold('POST', `${signOutBaseUrl}/auth/v1/logout?scope=local`) : undefined;
        const marker = mode === 'local after cleanup' ? runtime.markerFile.hold('write') : undefined;
        const protectedView = async (signin: typeof retained) => {
          await runtime.ui.act(async () => { await signin('google'); });
          await runtime.ui.act(async () => { router.push('/(tabs)/trips'); });
          return {
            welcome: welcomeMounted(runtime),
            tripsMounted: runtime.ui.screen.queryByTestId('trips-list') !== null,
          };
        };

        let finalMarker: typeof marker;
        try {
          let started: ReturnType<typeof tapSignOut>;
          await runtime.ui.act(async () => {
            holdEnd = mode === 'local' && !!runtime.auth && 'signOut' in runtime.auth;
            started = tapSignOut(runtime);
          });
          // Hold the reload-certifying write after the host's sign-out marker.
          if (marker && started! === 'started') {
            const arrived = jest.fn();
            void marker.arrived.then(arrived);
            await runtime.ui.waitFor(() => expect(arrived).toHaveBeenCalled());
            finalMarker = runtime.markerFile.hold('write');
            marker.release();
            await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
          }
          if (mode === 'local during held reload' && started! === 'started') {
            await runtime.ui.waitFor(() => {
              expect(runtime.host.canAdmit()).toBe(true);
              expect(runtime.observations.reloads).toHaveLength(1);
            });
          }
          const first = await protectedView(retained);
          await runtime.unmount();
          await runtime.mount();
          const remount = await protectedView(runtime.auth!.signIn);
          expect({ started, first, remount, providerCalls: providerGoogle.mock.calls.length,
            beginAttempt: runtime.observations.hostCalls.filter(call => call === 'beginAttempt').length }).toEqual({
            started: 'started',
            first: { welcome: true, tripsMounted: false },
            remount: { welcome: true, tripsMounted: false },
            providerCalls: 0, beginAttempt: 0,
          });
          if (mode === 'ticket') expect(runtime.host.beginAttempt({ token: 'retained-tap' })).toBeNull();
        } finally {
          logout?.release(new Response(null, { status: 204 }));
          marker?.release();
          finalMarker?.release();
          releaseEnd.resolve();
          releaseReload.resolve();
        }
      },
      async second() {},
    }, {
      disposeRun: () => ticketModule().disposeRun(),
      reload: mode === 'local during held reload' ? () => releaseReload.promise : undefined,
      hostFactory(createHost, deps) {
        const host = createHost({
          ...deps,
          newAuthClient(options) {
            ownerStorage ??= options.storage;
            return deps.newAuthClient(options);
          },
        });
        return mode === 'local' ? {
          ...host,
          endSession: async (owner, opts) => {
            if (holdEnd) await releaseEnd.promise;
            return host.endSession(owner, opts);
          },
        } : host;
      },
      providerFactory(Provider) {
        return function MatrixProvider(props) {
          return <Provider {...props} providers={{ ...props.providers, google: providerGoogle }} />;
        };
      },
    });
  },
);

const logoutEndpoint = signOutBaseUrl + '/auth/v1/logout?scope=local';
const ticketModule = () => require('../../features/auth/signOutRun') as typeof import('../../features/auth/signOutRun');
async function startLogoutMatrix(runtime: MatrixRuntime) {
  const transport = globalThis.fetch;
  const router = await startMatrix(runtime);
  // Keep the harness transport when Expo's runtime setup installs global fetch.
  globalThis.fetch = transport;
  return router;
}
const noConfirmation = "You're signed out on this phone. We couldn't confirm this with Tawsila, but your session was removed here.";

test('[stage:9] T1 joined ticket handoff preserves order, cleans both stores and renders L5 without a protected route', async () => {
  const fixtures = createSignOutFixtures();
  const trace: string[] = [];
  fixtures.server.respond('POST', logoutEndpoint, () => {
    trace.push('logout');
    return new Response(null, { status: 204 });
  });
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const owner = runtime.host.ownerHandle()!;
      const { getAttemptSession } = require('../../features/requests/attemptSession') as typeof import('../../features/requests/attemptSession');
      const seat = (await getAttemptSession(owner))!;
      runtime.pendingSeat.savePendingAttempt({
        rideId: matrixRide.ride_id, clientRequestId: 'joined-seat', seats: 1, pickupText: '', message: '',
      }, seat);
      expect(runtime.pendingSeat.listPendingAttempts(seat)).toHaveLength(1);
      runtime.pendingRide.storePendingSharedRide('CODE1234');
      // Leave a pre-manifest S2 chunk via the real adapter's failed catch-path sweep.
      const { sessionJson } = require('./host/harness') as typeof import('./host/harness');
      runtime.rawStorage.rejectNext('set', signOutSessionKey + '.chunk.1.1', 'before');
      runtime.rawStorage.rejectNext('delete', signOutSessionKey + '.chunk.0.1', 'before');
      await expect(runtime.secureStorage.setItem(signOutSessionKey, sessionJson({
        access_token: 'x'.repeat(2_000), user: { id: signOutUserId },
      }))).rejects.toThrow();
      expect(fixtures.rawStore.has(signOutSessionKey + '.chunk.1.0')).toBe(true);
      const { logoutObserver } = require('../../lib/supabase') as typeof import('../../lib/supabase');
      const expo = require('expo') as typeof import('expo');
      const { arm } = logoutObserver;
      const { write, readAfterWrites } = runtime.marker;
      const { reloadAppAsync } = expo;
      const observations = [
        jest.spyOn(logoutObserver, 'arm').mockImplementation((...args) => { trace.push('arm'); arm(...args); }),
        jest.spyOn(runtime.marker, 'write').mockImplementation(value => { trace.push(value); return write(value); }),
        jest.spyOn(runtime.marker, 'readAfterWrites').mockImplementation(() => { trace.push('read'); return readAfterWrites(); }),
        jest.spyOn(expo, 'reloadAppAsync').mockImplementation(reason => {
          if (reason) trace.push(reason);
          return reloadAppAsync(reason);
        }),
      ];
      try {
        let admitted: ReturnType<typeof tapSignOut>;
        await runtime.ui.act(async () => {
          trace.push('tap');
          admitted = tapSignOut(runtime);
          await jest.advanceTimersByTimeAsync(0);
        });
        expect(admitted!).toBe('started');
        expect(trace).toEqual([
          'tap', 'signed-out-unconfirmed-v1', 'arm', 'logout', 'retire', 'drain clean',
          'signed-out-reload-v1', 'read', 'clear', 'signout',
        ]);
        expect(runtime.pendingSeat.listPendingAttempts(seat)).toEqual([]);
        expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      } finally {
        for (const observation of observations) observation.mockRestore();
      }
    },
    async second(runtime) {
      expect(fixtures.rawStore.size).toBe(0);
      await runtime.mount({ location: new URL('tawsila://ride/matrix-ride') });
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('signed_out'));
      expect(runtime.host.snapshot().startupMarker).toBe('signed-out-reload-v1');
      expect(runtime.ui.screen.getByRole('button', { name: 'Continue with Google' }).props.accessibilityState.disabled).toBe(false);
      expect(runtime.ui.screen.queryByText(noConfirmation)).toBeNull();
      expect(runtime.ui.screen.queryByRole('header', { name: 'Rides' })).toBeNull();
      expect(runtime.ui.screen.queryByRole('button', { name: 'Request a seat' })).toBeNull();
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      expect(runtime.host.ownerHandle()).toBeNull();
    },
  }, {
    hostFactory(create, deps) {
      const host = create(deps);
      return {
        ...host,
        finishSignOut(ticket) {
          const request = host.finishSignOut(ticket);
          if (request.seq > 0) {
            trace.push('retire');
            void request.result.then(result => { trace.push('drain ' + result); });
          }
          return request;
        },
      };
    },
    linkIntake(sources) {
      return {
        ...sources,
        expoLinking: {
          ...sources.expoLinking,
          clearInitialURL() { trace.push('clear'); sources.expoLinking.clearInitialURL(); },
        },
      };
    },
    disposeRun: () => ticketModule().disposeRun(),
  });
});

test('[stage:9] T5 ticket tap commits W1, unmounts protected routes and refuses retained signIn', async () => {
  const fixtures = createSignOutFixtures();
  const exchange = jest.fn(async () => ({ idToken: 'should-not-be-used' }));
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const retained = runtime.auth!.signIn;
      const held = runtime.transport.hold('POST', logoutEndpoint);
      let result: ReturnType<typeof tapSignOut>;
      await runtime.ui.act(async () => { result = tapSignOut(runtime); });
      expect(result!).toBe('started');
      const screen = runtime.ui.screen;
      expect(screen.queryByRole('header', { name: 'Rides' })).toBeNull();
      expect(screen.getByText(/^Signing out/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Continue with Google' }).props.accessibilityState.disabled).toBe(true);
      expect(screen.queryByRole('button', { name: /Apple/ })).toBeNull();
      const calls = runtime.observations.hostCalls.filter(call => call === 'beginAttempt').length;
      await runtime.ui.act(async () => { await retained('google'); });
      expect(exchange).not.toHaveBeenCalled();
      expect(runtime.observations.hostCalls.filter(call => call === 'beginAttempt')).toHaveLength(calls);
      held.release(new Response(null, { status: 204 }));
    },
    async second() {},
  }, {
    providerFactory: Provider => function ProviderWithExchange(props) {
      const React = require('react') as typeof import('react');
      return React.createElement(Provider, { ...props, providers: { google: exchange } });
    },
    disposeRun: () => ticketModule().disposeRun(),
  });
});

test.each(['W1', 'busy V1', 'enabled V1'] as const)(
  '[stage:9] T5/T21(g) %s appears on the remounted provider first frame',
  display => {
    const fixtures = createSignOutFixtures();
    const frames: string[] = [];
    fixtures.server.respond('POST', logoutEndpoint, () => new Response(null, { status: 204 }));
    return withSignOutRuntimes(fixtures, {
      async first(runtime) {
        await startLogoutMatrix(runtime);
        const read = runtime.markerFile.hold('text');
        let result: ReturnType<typeof tapSignOut>;
        await runtime.ui.act(async () => { result = tapSignOut(runtime); });
        expect(result!).toBe('started');
        if (display !== 'W1') {
          await runtime.ui.act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
          expect(runtime.ui.screen.getByRole('button', { name: 'Try again' }).props.accessibilityState.disabled).toBe(true);
          if (display === 'enabled V1') {
            const hostSnapshot = runtime.host.snapshot();
            await runtime.ui.act(async () => { read.reject('before'); await jest.advanceTimersByTimeAsync(0); });
            expect(runtime.host.snapshot()).toBe(hostSnapshot);
          }
        }
        await runtime.unmount();
        frames.length = 0;
        await runtime.mount();
        expect(frames[0]).toBe('signed_out');
        expect(runtime.ui.screen.getByRole('button', { name: 'Continue with Google' }).props.accessibilityState.disabled).toBe(true);
        if (display === 'W1') expect(runtime.ui.screen.getByText(/^Signing out/)).toBeTruthy();
        else expect(runtime.ui.screen.getByRole('button', { name: 'Try again' }).props.accessibilityState.disabled).toBe(display === 'busy V1');
      },
      async second() {},
    }, {
      providerFactory: Provider => function ProviderWithFrames({ children, ...props }) {
        const React = require('react') as typeof import('react');
        const { useAuth } = jest.requireActual<typeof import('../../features/auth/AuthProvider')>('../../features/auth/AuthProvider');
        function Frame() { frames.push(useAuth().state); return null; }
        return React.createElement(Provider, props, React.createElement(Frame), children);
      },
      disposeRun: () => ticketModule().disposeRun(),
    });
  },
);

test.each(['ios', 'android'] as const)('[stage:11] T8 %s old runtime declines both initial and warm paths after the tap', platform => {
  const fixtures = createSignOutFixtures();
  return withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const path = '/r/CODE1234';
      const { redirectSystemPath } = require('../../app/+native-intent') as typeof import('../../app/+native-intent');
      fixtures.links.iosRegistry = 'tawsila://r/CODE1234';
      fixtures.links.androidReceipt = { deliveryId: 'outgoing', uri: 'tawsila://r/CODE1234' };
      ticketModule().signOutRun.start(runtime.host.ownerHandle()!);
      const initial = await redirectSystemPath({ path, initial: true });
      const warm = await redirectSystemPath({ path, initial: false });
      expect(initial).toBe('/');
      expect([undefined, null, '']).toContain(warm);
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
    },
    async second() {},
  }, { platform, disposeRun: () => ticketModule().disposeRun() });
});

test.each([
  ['L4', 'signed-out-unconfirmed-reload-v1'],
  ['fresh V1', 'signed-out-reload-v1'],
] as const)('[stage:9] T2/T15 %s renders from the fresh startup result', async (display, marker) => {
  const fixtures = createSignOutFixtures();
  fixtures.markerBytes = new TextEncoder().encode(marker);
  await withSignOutRuntimes(fixtures, {
    async first() {},
    async second(runtime) {
      if (display === 'fresh V1') {
        runtime.rawStorage.rejectNext('delete', signOutSessionKey + '-user', 'before');
      }
      await runtime.mount();
      await runtime.ui.act(async () => { await jest.advanceTimersByTimeAsync(0); });
      if (display === 'L4') {
        expect(runtime.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: marker });
        expect(runtime.ui.screen.queryByText(noConfirmation)).not.toBeNull();
      } else {
        expect(runtime.host.snapshot().state).toBe('startFailed');
        expect(runtime.ui.screen.queryByText(/couldn.t finish signing out on this phone/i)).not.toBeNull();
        expect(runtime.ui.screen.getByRole('button', { name: 'Try again' }).props.accessibilityState.disabled).toBe(false);
        expect(runtime.host.beginAttempt({ token: 'blocked-fixture-token' })).toBeNull();
      }
    },
  });
});

type LossOptions = NonNullable<Parameters<typeof withSignOutRuntimes>[2]>;
type LossHost = MatrixRuntime['host'];
type LossOwner = NonNullable<ReturnType<LossHost['ownerHandle']>>;

// On the baseline the run entry is absent. Drive the real host either way so
// assertions describe observable behavior, including before installation exists.
function lossRun() {
  return ticketModule() as ReturnType<typeof ticketModule> & {
    installLossMode?: (host: LossHost) => void;
    signOutRun: ReturnType<typeof ticketModule>['signOutRun'] & {
      lossRetryCleanup?: LossHost['retryCleanup'];
      retryLoss?: (id: string, cycle: number) => void;
    };
  };
}

function lossOptions(options: LossOptions = {}) {
  return { disposeRun: () => ticketModule().disposeRun(), ...options };
}

const lossPaths = ['absent-session termination', 'failed-save end', 'direct end'] as const;
type LossPath = typeof lossPaths[number];

function lossHostFixture() {
  let ownerStorage!: Parameters<import('../../features/auth/host').AuthHostDeps['newAuthClient']>[0]['storage'];
  const hostFactory: LossOptions['hostFactory'] = (createHost, deps) => {
    return createHost({
      ...deps,
      newAuthClient(config) {
        const client = deps.newAuthClient(config);
        const subscribe = client.onAuthStateChange.bind(client);
        client.onAuthStateChange = listener => {
          ownerStorage = config.storage;
          return subscribe(listener);
        };
        return client;
      },
    });
  };

  async function failSave(runtime: MatrixRuntime, owner: LossOwner) {
    const { sessionJson } = require('./host/harness') as typeof import('./host/harness');
    runtime.rawStorage.rejectNext('set', signOutSessionKey, 'before');
    await ownerStorage.setItem(signOutSessionKey, sessionJson({ user: { id: signOutUserId } }));
    expect(runtime.host.sessionStatus(owner)).toBe('unpersisted');
  }

  return { hostFactory, failSave };
}

async function endBy(path: LossPath, fixtures: MatrixFixtures, runtime: MatrixRuntime, fixture: ReturnType<typeof lossHostFixture>) {
  const owner = runtime.host.ownerHandle()!;
  if (path !== 'failed-save end') fixtures.rawStore.delete(signOutSessionKey);
  await runtime.ui.act(async () => {
    if (path === 'direct end') expect(await runtime.host.endSession(owner)).toBe('ended');
    else {
      if (path === 'failed-save end') await fixture.failSave(runtime, owner);
      await runtime.emitAppState('active');
    }
  });
  await runtime.ui.waitFor(() => {
    expect(runtime.host.snapshot()).toMatchObject({ state: 'signedOut', outcome: { kind: 'ended' } });
  });
}

function lossState() {
  return lossRun().signOutRun.getSnapshot();
}

function endRequest(runtime: MatrixRuntime) {
  const outcome = runtime.host.snapshot().outcome!;
  expect(outcome).toMatchObject({ kind: 'ended', result: 'incomplete' });
  return { id: outcome.id, seq: outcome.request!.seq };
}

function handoffs(runtime: MatrixRuntime) {
  return {
    clears: runtime.observations.nativeLinks.filter(link => link === 'expo:clearInitialURL').length,
    reloads: [...runtime.observations.reloadReasons],
  };
}

const noHandoff = { clears: 0, reloads: [] };
const endedHandoff = { clears: 1, reloads: ['ended'] };

async function lossTick(runtime: MatrixRuntime, ms = 0) {
  await runtime.ui.act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

test.each(lossPaths)('8.1 T22 %s closes the JS link queue in the loss callback and reloads only after cleanup and the marker write', async path => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  let atLoss: unknown;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const cleanup = runtime.rawStorage.hold('delete', signOutSessionKey);
      const write = runtime.markerFile.hold('write');
      runtime.pendingRide.storePendingSharedRide('BEFORE01');
      const stop = runtime.host.onOwnershipLost(() => {
        const queued = runtime.pendingRide.takePendingSharedRide();
        runtime.pendingRide.storePendingSharedRide('AFTER001');
        atLoss = {
          queued,
          accepted: runtime.pendingRide.takePendingSharedRide(),
          mode: lossState()?.mode,
          phase: lossState()?.phase,
          handoffs: handoffs(runtime),
        };
      });
      try {
        await endBy(path, fixtures, runtime, fixture);
        await Promise.all([cleanup.arrived, write.arrived]);
        expect(runtime.host.canAdmit()).toBe(false);
        expect(handoffs(runtime)).toEqual(noHandoff);
        await runtime.ui.act(async () => { cleanup.release(); });
        await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
        expect(handoffs(runtime)).toEqual(noHandoff);
        await runtime.ui.act(async () => { write.release(); await runtime.marker.idle(); });
        expect({ atLoss, final: handoffs(runtime) }).toEqual({
          atLoss: { queued: null, accepted: null, mode: 'loss', phase: 'cleanup', handoffs: noHandoff },
          final: endedHandoff,
        });
      } finally {
        stop();
        cleanup.release();
        write.release();
      }
    },
    async second(runtime) {
      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth).toMatchObject({ state: 'signed_out', notice: null }));
      expect(runtime.host.snapshot()).toMatchObject({ startupMarker: 'signed-out-v1' });
      expect(welcomeMounted(runtime)).toBe(true);
      expect(runtime.ui.screen.queryByText(noConfirmation)).toBeNull();
      expect(lossState()).toBeNull();
    },
  }, lossOptions({ hostFactory: fixture.hostFactory }));
});

test.each(lossPaths)('8.1 T22 %s waits for a Retry result even after the original cleanup permits admission', async path => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const original = runtime.rawStorage.hold('delete', signOutSessionKey);
      await endBy(path, fixtures, runtime, fixture);
      await original.arrived;
      await lossTick(runtime, 15_000);
      const { id, seq } = endRequest(runtime);
      const retryDelete = runtime.rawStorage.hold('delete', signOutSessionKey);
      const run = lossRun().signOutRun;
      let retry: ReturnType<LossHost['retryCleanup']> = null;
      try {
        await runtime.ui.act(async () => {
          retry = run.lossRetryCleanup ? run.lossRetryCleanup(id, seq) : runtime.host.retryCleanup(id, seq);
        });
        expect(retry).toMatchObject({ tag: { kind: 'retry' } });
        await runtime.ui.act(async () => { original.release(); });
        await retryDelete.arrived;
        expect(runtime.host.canAdmit()).toBe(true);
        expect(handoffs(runtime)).toEqual(noHandoff);
        await runtime.ui.act(async () => {
          retryDelete.release();
          await (retry as ReturnType<LossHost['retryCleanup']>)?.result;
        });
        await lossTick(runtime);
        expect(handoffs(runtime)).toEqual(endedHandoff);
      } finally {
        original.release();
        retryDelete.release();
      }
    },
    async second() {},
  }, lossOptions({ hostFactory: fixture.hostFactory }));
});

test.each(lossPaths)('8.1 T22 %s can reload after a successful Retry of a failed cleanup', async path => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      runtime.rawStorage.rejectNext('delete', signOutSessionKey + '-user', 'before');
      await endBy(path, fixtures, runtime, fixture);
      await runtime.ui.waitFor(() => expect(runtime.auth).toMatchObject({ state: 'signed_out', notice: 'failed' }));
      expect(runtime.auth?.canRetry).toBe(true);
      expect(runtime.ui.screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(handoffs(runtime)).toEqual(noHandoff);
      const { id, seq } = endRequest(runtime);
      const run = lossRun().signOutRun;
      await runtime.ui.act(async () => {
        const request = run.lossRetryCleanup ? run.lossRetryCleanup(id, seq) : runtime.host.retryCleanup(id, seq);
        expect(request).toMatchObject({ tag: { kind: 'retry' } });
        await expect(request?.result).resolves.toBe('clean');
      });
      await lossTick(runtime);
      expect(handoffs(runtime)).toEqual(endedHandoff);
    },
    async second() {},
  }, lossOptions({ hostFactory: fixture.hostFactory }));
});

test.each(lossPaths)('[stage:9] 8.1 T22 %s unmounts protected screens at loss and blocks retained signIn when admissible', async path => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  const exchange = jest.fn(async () => { throw Object.assign(Error('Fixture sign-in cancelled'), { code: 'cancelled' }); });
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const router = await startLogoutMatrix(runtime);
      const retained = runtime.auth!.signIn;
      const cleanup = runtime.rawStorage.hold('delete', signOutSessionKey);
      const write = runtime.markerFile.hold('write');
      try {
        await endBy(path, fixtures, runtime, fixture);
        const protectedAtLoss = runtime.ui.screen.queryByRole('header', { name: 'Rides' }) !== null;
        await runtime.ui.act(async () => { cleanup.release(); });
        await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
        await runtime.ui.act(async () => { await retained('google'); });
        await runtime.ui.act(async () => { router.push('/(tabs)/trips'); });
        expect({
          protectedAtLoss,
          tripsMounted: runtime.ui.screen.queryByTestId('trips-list') !== null,
          providerCalls: exchange.mock.calls.length,
          state: runtime.auth?.state,
        }).toEqual({ protectedAtLoss: false, tripsMounted: false, providerCalls: 0, state: 'checking' });
      } finally {
        cleanup.release();
        write.release();
      }
    },
    async second() {},
  }, lossOptions({
    hostFactory: fixture.hostFactory,
    providerFactory: Provider => function LossExchange(props) {
      const React = require('react') as typeof import('react');
      return React.createElement(Provider, { ...props, providers: { google: exchange } });
    },
  }));
});

const lossTokenEndpoint = signOutBaseUrl + '/auth/v1/token?grant_type=id_token';
async function mountForAttempt(runtime: MatrixRuntime) {
  const transport = globalThis.fetch;
  await runtime.mount();
  globalThis.fetch = transport;
  await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
}

function scriptLossAttempt(fixtures: MatrixFixtures) {
  fixtures.server.respond('POST', lossTokenEndpoint, () => Response.json({
    access_token: 'loss-access-token', refresh_token: 'loss-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: signOutUserId, email: 'rider@example.test' },
  }));
  fixtures.server.respond('POST', logoutEndpoint, () => new Response(null, { status: 204 }));
}

function watchLossRegistration(runtime: MatrixRuntime) {
  return runtime.outstandingListeners('host:onOwnershipLost').length - 1; // lib/supabase owns the first listener.
}

test('8.1 T22 a provisional owner lost through real endSession leaves the runtime open', async () => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await mountForAttempt(runtime);
      let lossDelivered = false;
      let modeAtLoss: string | undefined;
      const stop = runtime.host.onOwnershipLost(() => {
        lossDelivered = true;
        modeAtLoss = lossState()?.mode;
      });
      const registrations = watchLossRegistration(runtime) - 1;
      try {
        await runtime.ui.act(async () => {
          const attempt = runtime.host.beginAttempt({ token: 'fixture' })!;
          await expect(attempt.result).resolves.toMatchObject({ kind: 'provisioning' });
          expect(runtime.host.snapshot().state).toBe('attempt');
          fixtures.rawStore.delete(signOutSessionKey);
          await expect(runtime.host.endSession(runtime.host.ownerHandle()!)).resolves.toBe('ended');
        });
        await lossTick(runtime);
        runtime.pendingRide.storePendingSharedRide('NEXT0001');
        expect({ lossDelivered, modeAtLoss, handoffs: handoffs(runtime), link: runtime.pendingRide.takePendingSharedRide(),
          registrations }).toEqual({
          lossDelivered: true, modeAtLoss: undefined, handoffs: noHandoff, link: 'NEXT0001', registrations: 1,
        });
      } finally { stop(); }
    },
    async second() {},
  }, lossOptions());
});

test.each(['ticket', 'local'] as const)('8.1 T22 the seeded tracker recognizes its own staged %s run inside the host loss callback', async mode => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  const fixture = lossHostFixture();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await runtime.seedSignedIn();
      runtime.host.start();
      await runtime.ui.waitFor(() => expect(runtime.host.snapshot().state).toBe('signedIn'));
      const owner = runtime.host.ownerHandle()!;
      lossRun().installLossMode?.(runtime.host);
      const registrations = watchLossRegistration(runtime);
      const observed = Promise.withResolvers<ReturnType<typeof lossState>>();
      const stop = runtime.host.onOwnershipLost(old => {
        if (old === owner) observed.resolve(lossState());
      });
      try {
        if (mode === 'local') await fixture.failSave(runtime, owner);
        expect(lossRun().signOutRun.start(owner)).toBe('started');
        expect({ registrations, atLoss: (await observed.promise)?.mode }).toEqual({ registrations: 1, atLoss: mode });
        await runtime.ui.waitFor(() => expect(handoffs(runtime)).toEqual({ clears: 1, reloads: ['signout'] }));
        expect(lossState()?.mode).toBe(mode);
      } finally { stop(); }
    },
    async second() {},
  }, lossOptions({ hostFactory: fixture.hostFactory }));
});

test('8.1 T22 a refused local end cannot mask a later committed-owner loss', async () => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await runtime.unmount();
      const { host } = runtime;
      const owner = host.ownerHandle()!;
      await fixture.failSave(runtime, owner);
      // Outcome validation runs under the real host's transition guard.
      let tapped: ReturnType<typeof tapSignOut>;
      host.postOutcome(new Proxy({ id: 'refuse-local-end', kind: 'signout', phase: 'running' }, {
        getOwnPropertyDescriptor(target, key) {
          if (key === 'id' && tapped === undefined) tapped = lossRun().signOutRun.start(owner);
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      }));
      expect(tapped).toBe('started');
      await runtime.ui.waitFor(() => expect(lossState()).toMatchObject({ mode: 'local', phase: 'stuck' }));
      expect(host.isOwner(owner)).toBe(true);
      await runtime.ui.act(async () => { await expect(host.endSession(owner)).resolves.toBe('ended'); });
      await lossTick(runtime);
      expect({ run: lossState()?.mode, handoffs: handoffs(runtime) }).toEqual({ run: 'loss', handoffs: endedHandoff });
    },
    async second() {},
  }, lossOptions({ hostFactory: fixture.hostFactory }));
});

test.each(['late installation after startup adoption', 'attempt promotion'] as const)(
  '8.1 T22 recognizes committed loss after %s', async source => {
    const fixtures = createSignOutFixtures();
    scriptLossAttempt(fixtures);
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        if (source === 'late installation after startup adoption') {
          await runtime.seedSignedIn();
          runtime.host.start();
          await runtime.ui.waitFor(() => expect(runtime.host.snapshot().state).toBe('signedIn'));
          lossRun().installLossMode?.(runtime.host);
        } else {
          await mountForAttempt(runtime);
          await runtime.ui.act(async () => {
            const attempt = runtime.host.beginAttempt({ token: 'fixture' })!;
            await expect(attempt.result).resolves.toMatchObject({ kind: 'provisioning' });
            const derive = runtime.host.beginDerive(attempt.id)!;
            await expect(runtime.host.promote(attempt.id, derive.seq, signOutUserId)).resolves.toBe('committed');
          });
        }
        await endBy('direct end', fixtures, runtime, lossHostFixture());
        await lossTick(runtime);
        expect(handoffs(runtime)).toEqual(endedHandoff);
      },
      async second() {},
    }, lossOptions());
  },
);

test('8.1 T22 a queued marker write gives busy V1 at exactly tLoss + 15 s and reloads after the write', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      let tLoss = 0;
      const stop = runtime.host.onOwnershipLost(() => { tLoss = Date.now(); });
      const write = runtime.markerFile.hold('write');
      try {
        await endBy('direct end', fixtures, runtime, lossHostFixture());
        await write.arrived;
        await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
        await lossTick(runtime, tLoss + 14_999 - Date.now());
        expect({ at: Date.now(), v1: lossState()?.display === 'V1', handoffs: handoffs(runtime) })
          .toEqual({ at: tLoss + 14_999, v1: false, handoffs: noHandoff });
        await lossTick(runtime, 1);
        expect(lossState()).toMatchObject({ mode: 'loss', phase: 'handoff', display: 'V1', busy: true });
        expect(handoffs(runtime)).toEqual(noHandoff);
        await runtime.ui.act(async () => { write.release(); await runtime.marker.idle(); });
        expect(handoffs(runtime)).toEqual(endedHandoff);
      } finally { stop(); write.release(); }
    },
    async second() {},
  }, lossOptions());
});

test('8.1 T22 a failed native clear enables the loss handoff press and never repeats host or marker work', async () => {
  const fixtures = createSignOutFixtures();
  let attempts = 0;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await endBy('direct end', fixtures, runtime, lossHostFixture());
      await lossTick(runtime);
      const enabled = lossState();
      expect({ enabled, attempts, handoffs: handoffs(runtime) }).toMatchObject({
        enabled: { mode: 'loss', phase: 'handoff', display: 'V1', busy: false },
        attempts: 1, handoffs: noHandoff,
      });
      const before = runtime.activity();
      await runtime.ui.act(async () => {
        const { signOutRun } = lossRun();
        signOutRun.retryLoss?.(enabled!.id, enabled!.cycle);
        signOutRun.retryLoss?.(enabled!.id, enabled!.cycle);
      });
      expect({ attempts, handoffs: handoffs(runtime) }).toEqual({ attempts: 2, handoffs: endedHandoff });
      expect(runtime.activity().writes).toBe(before.writes);
      expect(runtime.observations.hostCalls.filter(call => ['endSession', 'retryCleanup', 'cleanup'].includes(call)))
        .toEqual(['endSession']);
    },
    async second() {},
  }, lossOptions({
    linkIntake(sources) {
      return {
        ...sources,
        expoLinking: {
          ...sources.expoLinking,
          clearInitialURL() {
            attempts += 1;
            if (attempts === 1) throw Error('fixture native clear failed');
            sources.expoLinking.clearInitialURL();
          },
        },
      };
    },
  }));
});

test.each(['startup', '[stage:9] render'] as const)('%s 8.1 T22 unreadable fresh marker uses the fresh V1 restart path', async check => {
  const fixtures = createSignOutFixtures();
  let firstHandoff: ReturnType<typeof handoffs>;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await endBy('direct end', fixtures, runtime, lossHostFixture());
      await lossTick(runtime);
      firstHandoff = handoffs(runtime);
    },
    async second(runtime) {
      runtime.markerFile.rejectNext('text', 'before');
      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.host.snapshot().state).toBe('startFailed'));
      if (check === '[stage:9] render') {
        expect(runtime.ui.screen.queryByText(/couldn.t finish signing out on this phone/i)).not.toBeNull();
        await runtime.ui.fireEvent.press(runtime.ui.screen.getByRole('button', { name: 'Try again' }));
      } else {
        await runtime.ui.act(async () => { await runtime.host.restart(); });
      }
      await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
      expect(runtime.observations.hostCalls.filter(call => call === 'restart')).toHaveLength(1);
      expect(lossState()).toBeNull();
      expect(firstHandoff).toEqual(endedHandoff);
    },
  }, lossOptions());
});

test('8.1 T22 remount and repeated install attach once and host replacement disposes all loss work', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const subscriptions = runtime.outstandingListeners('host:subscribe').length;
      await runtime.unmount();
      await runtime.mount();
      lossRun().installLossMode?.(runtime.host);
      lossRun().installLossMode?.(runtime.host);
      const watch = watchLossRegistration(runtime);
      expect({ watch, subscriptions: runtime.outstandingListeners('host:subscribe').length })
        .toEqual({ watch: 1, subscriptions });

      const write = runtime.markerFile.hold('write');
      try {
        await endBy('direct end', fixtures, runtime, lossHostFixture());
        await write.arrived;
        await runtime.ui.waitFor(() => expect(lossState()?.phase).toBe('handoff'));
        expect(runtime.pendingTimers().length).toBeGreaterThan(0);
        const { setHostForTests } = require('../../lib/supabase') as typeof import('../../lib/supabase');
        setHostForTests();
        expect(runtime.outstandingListeners('host:onOwnershipLost')).toHaveLength(1);
        await runtime.ui.act(async () => { write.release(); await runtime.marker.idle(); });
        await lossTick(runtime);
        expect(handoffs(runtime)).toEqual(noHandoff);
      } finally { write.release(); await runtime.unmount(); }
    },
    async afterFirst(runtime) {
      expect(runtime.leakedAtDispose()).toEqual([]);
      expect(runtime.leakedHostSubscriptionsAtRunDispose()).toEqual([]);
      expect(runtime.leakedAppStateAtDispose()).toEqual([]);
      expect(runtime.leakedOwnershipListenersAtRunDispose().map(listener => listener.source)).toEqual(['host:onOwnershipLost']);
      expect(runtime.outstandingListeners('host:onOwnershipLost')).toEqual([]);
    },
    async second() {},
  }, lossOptions());
});

test.each(lossPaths)('[stage:11] 8.1 T22 %s closes native initial and warm link intake', async path => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const write = runtime.markerFile.hold('write');
      try {
        await endBy(path, fixtures, runtime, fixture);
        expect(handoffs(runtime)).toEqual(noHandoff);
        fixtures.links.iosRegistry = 'tawsila://r/CODE1234';
        const { redirectSystemPath } = require('../../app/+native-intent') as typeof import('../../app/+native-intent');
        const initial = await redirectSystemPath({ path: '/r/CODE1234', initial: true });
        const warm = await redirectSystemPath({ path: '/r/CODE1234', initial: false });
        expect(initial).toBe('/');
        expect([undefined, null, '']).toContain(warm);
        expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      } finally { write.release(); }
    },
    async second() {},
  }, lossOptions({ hostFactory: fixture.hostFactory }));
});

test.each(['late seat result', 'queued seat result navigation'] as const)(
  '8.1 T22 %s cannot make a follow-up request or open the result in the fresh runtime', async work => {
    const fixtures = createSignOutFixtures();
    routerFixture(fixtures);
    const reply = () => Response.json({ request_id: 'matrix-request', state: 'accepted', replayed: false });
    let outgoingHandoff: ReturnType<typeof handoffs>;
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        const router = await startLogoutMatrix(runtime);
        const { act, fireEvent, screen } = runtime.ui;
        await act(async () => { router.push('/ride/matrix-ride/request'); });
        const submit = await screen.findByRole('button', { name: 'Send request' });
        const result = runtime.transport.hold('POST', rpc('request_seat'));
        const marker = runtime.markerFile.hold('write');
        const originalReplace = router.replace;
        let queued: (() => void) | undefined;
        const replace = jest.spyOn(router, 'replace').mockImplementation((href, opts) => {
          if (typeof href === 'object' && href.pathname === '/request/[id]' && work === 'queued seat result navigation') {
            queued = () => originalReplace(href, opts);
          } else originalReplace(href, opts);
        });
        try {
          await fireEvent.press(submit);
          await result.arrived;
          if (work === 'queued seat result navigation') {
            await act(async () => { result.release(reply()); });
            await runtime.ui.waitFor(() => expect(queued).toEqual(expect.any(Function)));
          }
          await endBy('direct end', fixtures, runtime, lossHostFixture());
          const requests = runtime.observations.requests.length;
          const navigation = runtime.observations.navigation.length;
          await act(async () => {
            if (queued) queued();
            else result.release(reply());
          });
          expect(runtime.observations.requests.slice(requests)).toEqual([]);
          if (!queued) expect(runtime.observations.navigation.slice(navigation)).toEqual([]);
          await act(async () => { marker.release(); await runtime.marker.idle(); });
          outgoingHandoff = handoffs(runtime);
        } finally {
          replace.mockRestore();
          marker.release();
          result.release(reply());
        }
      },
      async second(runtime) {
        await runtime.mount();
        await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('signed_out'));
        expect({
          outgoingHandoff,
          welcome: welcomeMounted(runtime),
          resultNavigation: runtime.observations.navigation.filter(route => route && route !== '(onboarding)/index'),
          requestLoads: runtime.observations.requests.filter(call => call.url === rpc('get_seat_request')),
        }).toEqual({ outgoingHandoff: endedHandoff, welcome: true, resultNavigation: [], requestLoads: [] });
      },
    }, lossOptions());
  },
);

test('8.1 T7 loss shares the six-attempt watchdog and the single exhausted-cycle press', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await endBy('direct end', fixtures, runtime, lossHostFixture());
      await lossTick(runtime);
      expect(handoffs(runtime)).toEqual(endedHandoff);
      const first = runtime.observations.reloads[0];
      await lossTick(runtime, 22_000 - (Date.now() - first));
      expect(runtime.observations.reloads.map(at => at - first)).toEqual([0, 2_000, 7_000, 12_000, 17_000, 22_000]);
      const exhausted = lossState()!;
      expect(exhausted).toMatchObject({ mode: 'loss', phase: 'reload-exhausted', display: 'V1', busy: false });
      const { signOutRun } = lossRun();
      await runtime.ui.act(async () => {
        signOutRun.retryLoss?.(exhausted.id, exhausted.cycle);
        signOutRun.retryLoss?.(exhausted.id, exhausted.cycle);
      });
      expect(handoffs(runtime)).toEqual({ clears: 7, reloads: Array<string>(7).fill('ended') });
      await lossTick(runtime, 10_000);
      expect(runtime.observations.reloads).toHaveLength(7);
      expect(lossState()).toMatchObject({ phase: 'reload-exhausted', busy: false });
    },
    async afterFirst(runtime) {
      expect(runtime.leakedAtDispose()).toEqual([]);
      expect(runtime.leakedAppStateAtDispose()).toEqual([]);
      expect(runtime.leakedOwnershipListenersAtRunDispose().map(listener => listener.source)).toEqual(['host:onOwnershipLost']);
      expect(runtime.outstandingListeners('host:onOwnershipLost')).toEqual([]);
    },
    async second() {},
  }, lossOptions({ appState: 'active' }));
});

test('8.1 T22 a settled marker cannot bypass the admission gate while physical cleanup is held', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const cleanup = runtime.rawStorage.hold('delete', signOutSessionKey);
      try {
        await endBy('direct end', fixtures, runtime, lossHostFixture());
        await cleanup.arrived;
        await runtime.marker.idle();
        await lossTick(runtime);
        expect({ canAdmit: runtime.host.canAdmit(), handoffs: handoffs(runtime) })
          .toEqual({ canAdmit: false, handoffs: noHandoff });
        await runtime.ui.act(async () => { cleanup.release(); });
        await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
        expect(handoffs(runtime)).toEqual(endedHandoff);
      } finally { cleanup.release(); }
    },
    async second() {},
  }, lossOptions());
});
