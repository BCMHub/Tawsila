/* eslint-disable @typescript-eslint/no-require-imports -- Load router and fixtures in the harness isolate. */

import { expect, jest, test } from '@jest/globals';
import { dirname, relative, resolve } from 'node:path';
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

function seatSourceProgram(fileName: string, fixture?: string, resolveImports = false) {
  const options: ts.CompilerOptions = { noResolve: !resolveImports, noLib: true, types: [] };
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
  const writes = bindingWrites(source, checker);
  return source.statements.flatMap(statement => {
    if (!ts.isFunctionDeclaration(statement) || !statement.body) return [];
    const maker = statement.parameters.find(parameter => parameter.name.getText(source) === 'makeClient');
    if (!maker) return [];
    const makerBinding = checker.getSymbolAtLocation(maker.name);
    const functionName = statement.name?.text;
    const calls: { functionName: string | undefined; arguments: string[]; usesAttemptOwner: boolean; mutableBindings: string[] }[] = [];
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
          mutableBindings: mutableBindingSites(argument, checker, writes, node).map(
            site => scanFinding(site, 'mutable seat owner binding'),
          ),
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
    { functionName: 'sendPendingAttempt', arguments: ['attempt.owner'], usesAttemptOwner: true, mutableBindings: [] },
    { functionName: 'reconcilePendingAttempt', arguments: ['attempt.owner'], usesAttemptOwner: true, mutableBindings: [] },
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

function callsIn(root: ts.Node) {
  const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return calls;
}

function seatReaderOwner(call: ts.CallExpression) {
  if (!ts.isPropertyAccessExpression(call.expression)) return;
  const factory = call.expression.expression;
  if (!ts.isCallExpression(factory) || callName(factory.expression) !== 'createRequestsApi') return;
  const [adapter] = factory.arguments;
  if (!adapter || !ts.isCallExpression(adapter) || callName(adapter.expression) !== 'adaptRequestsClient') return;
  const [client] = adapter.arguments;
  if (client && ts.isCallExpression(client) && ts.isPropertyAccessExpression(client.expression) &&
    client.expression.name.text === 'dataClient' && client.arguments[0]?.getText() === 'owner' &&
    ts.isCallExpression(client.expression.expression) &&
    callName(client.expression.expression.expression) === 'getHost') return client.arguments[0];
}

test('T11 seat code: gate and status calls use host dataClient(owner)', () => {
  const readers = [seatCallerFiles[0], seatCallerFiles[3]].flatMap(file => {
    const { source, checker } = seatSourceProgram(file);
    const writes = bindingWrites(source, checker);
    expect(forbiddenImports(source, '../../lib/supabase', 'getSupabase')).toEqual([]);
    return callsIn(source).filter(call => ['canRequest', 'getMyRideStatus'].includes(callName(call.expression) ?? ''))
      .map(call => ({ call, checker, writes }));
  });
  expect(readers).toHaveLength(3);
  expect(readers.flatMap(({ call, checker, writes }) => {
    const owner = seatReaderOwner(call);
    if (!owner) return [scanFinding(call, 'seat reader without host dataClient(owner)')];
    return mutableBindingSites(owner, checker, writes, call).map(site => scanFinding(site, 'mutable seat owner binding'));
  })).toEqual([]);
});

function isAttemptSession(
  node: ts.Expression | undefined, checker: ts.TypeChecker,
  bindingIsStable: (expression: ts.Expression) => boolean,
): boolean {
  if (!node) return false;
  if (ts.isAwaitExpression(node)) return isAttemptSession(node.expression, checker, bindingIsStable);
  if (ts.isCallExpression(node)) return isCallTo(node.expression, attemptSessionFile, 'getAttemptSession', checker);
  if (!ts.isIdentifier(node)) return false;
  const binding = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (binding && ts.isVariableDeclaration(binding)) {
    return isAttemptSession(binding.initializer, checker, bindingIsStable) && bindingIsStable(node);
  }
  if (!binding || !ts.isParameter(binding) || !ts.isArrowFunction(binding.parent)) return false;
  const continuation = binding.parent.parent;
  return ts.isCallExpression(continuation) && ts.isPropertyAccessExpression(continuation.expression) &&
    continuation.expression.name.text === 'then' &&
    isAttemptSession(continuation.expression.expression, checker, bindingIsStable) && bindingIsStable(node);
}

test('T11 seat code: store and reader sessions originate at getAttemptSession', () => {
  const sessionArgument: Record<string, number> = {
    listPendingAttempts: 0, getPendingAttempt: 0, savePendingAttempt: 1, sendPendingAttempt: 1, reconcilePendingAttempt: 1,
  };
  const unbound = seatCallerFiles.flatMap(file => {
    const { source, checker } = seatSourceProgram(file);
    const writes = bindingWrites(source, checker);
    return callsIn(source).flatMap(call => {
      const name = callName(call.expression);
      const index = name ? sessionArgument[name] : undefined;
      const stable = (node: ts.Expression) => mutableBindingSites(node, checker, writes, node).length === 0;
      return index !== undefined && !isAttemptSession(call.arguments[index], checker, stable)
        ? [scanFinding(call, 'seat operation without a stable attempt session')] : [];
    });
  });
  expect(unbound).toEqual([]);
});

function isHostOwnerType(type: ts.TypeNode | undefined, checker: ts.TypeChecker): boolean {
  const visited = new Set<ts.TypeNode>();
  while (type && ts.isTypeReferenceNode(type) && !visited.has(type)) {
    visited.add(type);
    const [indexed] = type.typeArguments ?? [];
    if (ts.isIdentifier(type.typeName) && type.typeName.text === 'ReturnType' &&
        indexed && ts.isIndexedAccessTypeNode(indexed) && ts.isLiteralTypeNode(indexed.indexType) &&
        ts.isStringLiteral(indexed.indexType.literal) && indexed.indexType.literal.text === 'ownerHandle' &&
        ts.isTypeReferenceNode(indexed.objectType)) {
      const symbol = checker.getSymbolAtLocation(indexed.objectType.typeName);
      const host = symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
      // Resolve the declaration directly since the scan runs without ambient utility types.
      return host?.getName() === 'AuthHost' && (host.declarations?.some(
        declaration => declaration.getSourceFile().fileName === resolve(authDirectory, 'host/index.ts'),
      ) ?? false);
    }
    const alias = checker.getSymbolAtLocation(type.typeName)?.declarations?.find(ts.isTypeAliasDeclaration);
    type = alias?.type;
  }
  return false;
}

function isCallTo(expression: ts.Expression, file: string, exported: string, checker: ts.TypeChecker) {
  const { name, declaration } = scanReference(expression, checker);
  if (name !== exported) return false;
  if (declaration) return declaration.getSourceFile().fileName === file;
  // The in-memory fixture program does not load dependencies.
  const imported = checker.getSymbolAtLocation(expression)?.declarations?.find(ts.isImportSpecifier);
  const module = imported?.parent.parent.parent.moduleSpecifier;
  return !!module && ts.isStringLiteral(module) &&
    resolve(dirname(expression.getSourceFile().fileName), `${module.text}.ts`) === file;
}

function seatOwnerSource(
  symbol: ts.Symbol | undefined, checker: ts.TypeChecker,
  bindingIsStable: (expression: ts.Expression) => boolean, visited = new Set<ts.Symbol>(),
): ts.Declaration | undefined {
  const binding = symbol?.valueDeclaration;
  if (!symbol || !binding || visited.has(symbol)) return;
  visited.add(symbol);
  if (ts.isParameter(binding)) return isHostOwnerType(binding.type, checker) ? binding : undefined;
  if (ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)) {
    const key = binding.propertyName ?? binding.name;
    const container = binding.parent.parent;
    if (ts.isParameter(container) && (ts.isIdentifier(key) || ts.isStringLiteral(key))) {
      const prop = checker.getTypeAtLocation(container).getProperty(key.text)?.valueDeclaration;
      if (prop && ts.isPropertySignature(prop) && isHostOwnerType(prop.type, checker)) return binding;
    }
    if (ts.isVariableDeclaration(container) && (ts.isIdentifier(key) || ts.isStringLiteral(key)) &&
        key.text === 'owner' &&
        isAttemptSession(container.initializer, checker, bindingIsStable)) return binding;
  }
  if (!ts.isVariableDeclaration(binding) || !binding.initializer ||
      !(binding.parent.flags & ts.NodeFlags.Const)) return;
  const value = unwrapScanExpression(binding.initializer);
  if (ts.isIdentifier(value)) return seatOwnerSource(checker.getSymbolAtLocation(value), checker, bindingIsStable, visited);
  if (ts.isPropertyAccessExpression(value) && value.name.text === 'owner' &&
      isAttemptSession(value.expression, checker, bindingIsStable)) return binding;
  if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression) &&
      value.expression.name.text === 'ownerHandle') {
    const input = value.expression.expression;
    const receiver = scanReference(input, checker).value;
    if (ts.isCallExpression(receiver) && isCallTo(receiver.expression, supabaseFile, 'getHost', checker) &&
        (ts.isCallExpression(unwrapScanExpression(input)) || bindingIsStable(input))) return binding;
  }
}

function isOwnerCheck(
  condition: ts.Expression, operator: ts.SyntaxKind, owner: ts.Declaration, checker: ts.TypeChecker,
  bindingIsStable: (expression: ts.Expression) => boolean,
) {
  if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== operator ||
      !ts.isStringLiteral(condition.right) || condition.right.text !== 'ok' ||
      !ts.isCallExpression(condition.left)) return false;
  const { expression, arguments: [handle] } = condition.left;
  return isCallTo(expression, attemptSessionFile, 'checkSeatOwner', checker) &&
    !!handle && seatOwnerSource(checker.getSymbolAtLocation(unwrapScanExpression(handle)), checker, bindingIsStable) === owner;
}

const routerMethods = new Set(['push', 'replace', 'navigate']);

function hasRouterType(node: ts.Node, checker: ts.TypeChecker) {
  const type = checker.getTypeAtLocation(node).getNonNullableType();
  return [...routerMethods].some(name => type.getProperty(name)?.declarations?.some(
    declaration => declaration.getSourceFile().fileName.includes('/node_modules/expo-router/'),
  ));
}

function isRouter(expression: ts.Expression, checker: ts.TypeChecker) {
  if (hasRouterType(expression, checker)) return true;
  // The small fixture program does not load Expo's declarations.
  const { value } = scanReference(expression, checker);
  const target = ts.isCallExpression(value) ? value.expression : value;
  const imported = checker.getSymbolAtLocation(target)?.declarations?.find(ts.isImportSpecifier);
  const module = imported?.parent.parent.parent.moduleSpecifier;
  return !!imported && !!module && ts.isStringLiteral(module) && module.text === 'expo-router' &&
    (imported.propertyName ?? imported.name).text === (ts.isCallExpression(value) ? 'useRouter' : 'router');
}

function directRouterCall(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  if (!ts.isCallExpression(node) || node.questionDotToken || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name, questionDotToken } = node.expression;
  if (!questionDotToken && routerMethods.has(name.text) && isRouter(receiver, checker)) return name.text;
}

function propertyName(name: ts.Node) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
}

function routerReference(node: ts.Node, checker: ts.TypeChecker): string | undefined {
  if (ts.isPropertyAccessExpression(node) && routerMethods.has(node.name.text) &&
      isRouter(node.expression, checker) && !(ts.isCallExpression(node.parent) && node.parent.expression === node &&
        directRouterCall(node.parent, checker))) return node.name.text;
  if (ts.isElementAccessExpression(node) && isRouter(node.expression, checker)) {
    const key = unwrapScanExpression(node.argumentExpression);
    if (!ts.isStringLiteralLike(key)) return 'method (computed access)';
    if (routerMethods.has(key.text)) return key.text;
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const container = node.parent.parent;
    const initializer = ts.isVariableDeclaration(container) || ts.isParameter(container) ? container.initializer : undefined;
    if (!hasRouterType(node.parent, checker) && !(initializer && isRouter(initializer, checker))) return;
    const key = propertyName(node.propertyName ?? node.name);
    if (node.dotDotDotToken || key === undefined) return 'method (destructuring)';
    if (routerMethods.has(key)) return key;
  }
  if (ts.isObjectLiteralExpression(node) && ts.isBinaryExpression(node.parent) &&
      node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isRouter(node.parent.right, checker)) {
    for (const property of node.properties) {
      const key = property.name && propertyName(property.name);
      if (key === undefined) return 'method (destructuring assignment)';
      if (routerMethods.has(key)) return key;
    }
  }
  if (ts.isSpreadAssignment(node) && isRouter(node.expression, checker)) return 'method (spread)';
}

function isSeatFormLiteral(node: ts.Node) {
  const route = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node)
    ? node.head.text + node.templateSpans.map(span => `x${span.literal.text}`).join('') : '';
  return /^\/ride\/[^/?#]+\/request(?:[?#]|$)/.test(route);
}

function seatFormPush(literal: ts.Node, checker: ts.TypeChecker) {
  const property = literal.parent;
  const argument = ts.isPropertyAssignment(property) && property.initializer === literal &&
    propertyName(property.name) === 'pathname' && ts.isObjectLiteralExpression(property.parent)
    ? property.parent : literal;
  const call = argument.parent;
  if (ts.isCallExpression(call) && call.arguments[0] === argument && directRouterCall(call, checker) === 'push') return call;
}

function hasSeatOwnerGuard(
  call: ts.CallExpression, checker: ts.TypeChecker, bindingIsStable: (expression: ts.Expression) => boolean,
) {
  // Identify the control's owner source independently of the argument in the guard.
  const origins = new Set(checker.getSymbolsInScope(call, ts.SymbolFlags.Value)
    .filter(symbol => symbol.valueDeclaration?.getSourceFile() === call.getSourceFile())
    .map(symbol => seatOwnerSource(symbol, checker, bindingIsStable))
    .filter(origin => origin !== undefined));
  const [owner] = origins;
  if (origins.size !== 1) return false;
  for (let child: ts.Node = call; child.parent && !ts.isFunctionLike(child.parent); child = child.parent) {
    const parent = child.parent;
    if (ts.isIfStatement(parent) && parent.thenStatement === child &&
        isOwnerCheck(parent.expression, ts.SyntaxKind.EqualsEqualsEqualsToken, owner, checker, bindingIsStable)) return true;
    if (!ts.isBlock(parent) || !ts.isStatement(child)) continue;
    const earlier = parent.statements.slice(0, parent.statements.indexOf(child));
    if (earlier.some(statement => ts.isIfStatement(statement) &&
        (ts.isReturnStatement(statement.thenStatement) || (ts.isBlock(statement.thenStatement) &&
          statement.thenStatement.statements.length === 1 && ts.isReturnStatement(statement.thenStatement.statements[0]))) &&
        isOwnerCheck(statement.expression, ts.SyntaxKind.ExclamationEqualsEqualsToken, owner, checker, bindingIsStable))) return true;
  }
  return false;
}

function seatRouteViolations(source: ts.SourceFile, checker: ts.TypeChecker) {
  const findings = new Set<string>();
  const writes = bindingWrites(source, checker);
  function bindingIsStable(expression: ts.Expression | undefined, fallback: ts.Node = source) {
    const sites = mutableBindingSites(expression, checker, writes, fallback);
    for (const site of sites) findings.add(scanFinding(site, 'mutable seat owner binding'));
    return sites.length === 0;
  }
  function visit(node: ts.Node) {
    const method = routerReference(node, checker);
    if (method) findings.add(scanFinding(node, `indirect router.${method} reference`));
    if (isSeatFormLiteral(node)) {
      const push = seatFormPush(node, checker);
      if (!push) findings.add(scanFinding(node, 'seat form route outside direct router.push'));
      else if (!hasSeatOwnerGuard(push, checker, bindingIsStable)) findings.add(scanFinding(push, 'unguarded seat form push'));
    }
    if (ts.isCallExpression(node) && isCallTo(node.expression, attemptSessionFile, 'checkSeatOwner', checker)) {
      bindingIsStable(node.arguments[0], node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...findings];
}

test('T11 seat code: every seat form push depends on the originating owner check', () => {
  const { sources, checker } = applicationSourceProgram();
  expect(sources.map(source => source.fileName)).toEqual(expect.arrayContaining([
    ...seatCallerFiles, resolve(mobileDirectory, 'src/app/(tabs)/trips.tsx'),
  ]));
  expect(sources.flatMap(source => seatRouteViolations(source, checker))).toEqual([]);
});

test.each([
  '',
  'checkSeatOwner(owner);',
  "if (checkSeatOwner(otherOwner) !== 'ok') return;",
])('T11 seat code: a direct form push without the owner check fails the scan (%p)', guard => {
  const push = "router.push({ pathname: '/ride/[id]/request', params: { id } })";
  const { source, checker } = seatSourceProgram(seatCallerFiles[0], `
    import { router } from 'expo-router'; import { checkSeatOwner } from './attemptSession';
    function enter(id: string, owner: object, otherOwner: object) {
      ${guard}
      ${push};
    }
  `);
  expect(seatRouteViolations(source, checker)).toEqual([
    expect.stringContaining('RequestSeatScreen.tsx:5 unguarded seat form push'),
  ]);
});

test.each([
  ['k1 destructured push', "const { push } = router; push('/ride/x/request');"],
  ['k1 renamed destructured push', "const { push: go } = router; go('/ride/x/request');"],
  ['k1b element-access push', "router['push']('/ride/x/request');"],
  ['k2 assigned push', "const go = router.push; go('/ride/x/request');"],
])('T11 seat code: rejects %s', (_name, fixture) => {
  const { source, checker } = seatSourceProgram(seatCallerFiles[0], `import { router } from 'expo-router'; ${fixture}`);
  expect(seatRouteViolations(source, checker)).toEqual([
    expect.stringContaining('RequestSeatScreen.tsx:1 indirect router.push reference'),
    expect.stringContaining('RequestSeatScreen.tsx:1 seat form route outside direct router.push'),
  ]);
});

test('T11 seat code: rejects k3 wrong owner binding', () => {
  const { source, checker } = seatSourceProgram(seatCallerFiles[0], `import { router } from 'expo-router';
    import { checkSeatOwner } from './attemptSession';
    import { getHost } from '../../lib/supabase';
    const seatOwner = getHost().ownerHandle();
    function enter(unrelated: typeof seatOwner) {
      const owner = unrelated;
      if (checkSeatOwner(owner) === 'ok') router.push('/ride/x/request');
    }
  `);
  expect(seatRouteViolations(source, checker)).toEqual([
    expect.stringMatching(/RequestSeatScreen\.tsx:\d+ unguarded seat form push$/),
  ]);
});

test.each([
  ['the originating owner binding', 'seatOwner', "router.push({ pathname: '/ride/[id]/request', params: { id } })"],
  ['an alias of the originating owner binding', 'savedHandle', "router.push('/ride/x/request')"],
])('T11 seat code: accepts a guard on %s', (_name, handle, push) => {
  const { source, checker } = seatSourceProgram(seatCallerFiles[0], `import { router } from 'expo-router';
    import { checkSeatOwner } from './attemptSession';
    import { getHost } from '../../lib/supabase';
    const seatOwner = getHost().ownerHandle();
    function enter(id: string) {
      const savedHandle = seatOwner;
      if (checkSeatOwner(${handle}) === 'ok') ${push};
    }
  `);
  expect(seatRouteViolations(source, checker)).toEqual([]);
});

test.each([
  ['f1 late-assigned push alias', "let go; go = router.push; go('/ride/x/request');", 'indirect router.push reference'],
  ['f2 pathname binding', "const pathname = '/ride/[id]/request'; router.push({ pathname, params });", 'seat form route outside direct router.push'],
  ['f5 bound template seat route', "import { checkSeatOwner } from './attemptSession'; import { getHost } from '../../lib/supabase'; const owner = getHost().ownerHandle(); function enter(id: string) { const href = `/ride/${id}/request`; if (checkSeatOwner(owner) === 'ok') router.push(href); }", 'seat form route outside direct router.push'],
  ['f6 replace alias', "const go = router.replace; go('/');", 'indirect router.replace reference'],
])('T11 seat code: rejects %s', (_name, fixture, finding) => {
  const { source, checker } = seatSourceProgram(seatCallerFiles[0],
    `import { router } from 'expo-router'; ${fixture}`);
  expect(seatRouteViolations(source, checker)).toEqual(expect.arrayContaining([
    expect.stringContaining(`RequestSeatScreen.tsx:1 ${finding}`),
  ]));
});

test('T11 seat code: rejects f3 owner reassigned before the guard', () => {
  const { source, checker } = seatSourceProgram(seatCallerFiles[0], `import { router } from 'expo-router';
    import { checkSeatOwner } from './attemptSession';
    import { getHost, type AuthHost } from '../../lib/supabase';
    function enter(owner: ReturnType<AuthHost['ownerHandle']>) {
      owner = getHost().ownerHandle();
      if (checkSeatOwner(owner) === 'ok') router.push('/ride/x/request');
    }
  `, true);
  expect(seatRouteViolations(source, checker)).toEqual(expect.arrayContaining([
    expect.stringContaining('RequestSeatScreen.tsx:5 mutable seat owner binding'),
  ]));
});

const mobileDirectory = resolve(__dirname, '../../..');
const supabaseFile = resolve(mobileDirectory, 'src/lib/supabase.ts');
const authDirectory = resolve(mobileDirectory, 'src/features/auth');
const signOutRunFile = resolve(authDirectory, 'signOutRun.ts');
const installGuardFile = resolve(authDirectory, 'installGuard.ts');
const authProviderFile = resolve(authDirectory, 'AuthProvider.tsx');
const signOutScanFixtureFile = resolve(authDirectory, 't11Fixture.ts');

function applicationSourceProgram() {
  const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
  const excludes = [
    '**/__tests__/**', '**/__integration__/**', '**/fixtures/**', '**/__fixtures__/**',
    '**/*.fixture.*', '**/*.d.ts', '**/*.d.mts', '**/*.d.cts',
  ];
  const files = ['src', 'plugins', 'modules'].flatMap(directory =>
    ts.sys.readDirectory(resolve(mobileDirectory, directory), extensions, excludes));
  files.push(resolve(mobileDirectory, 'app.config.ts'));
  const program = ts.createProgram(files, {
    allowJs: true, noLib: true, types: [],
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { '@/*': [resolve(mobileDirectory, 'src/*')] },
  });
  return {
    sources: files.map(file => {
      const source = program.getSourceFile(file);
      if (!source) throw Error(`Missing scan input ${file}`);
      return source;
    }),
    checker: program.getTypeChecker(),
  };
}

function unwrapScanExpression(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) || ts.isNonNullExpression(expression) ||
      ts.isSatisfiesExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

type ScanReference = { name?: string; declaration?: ts.Declaration; value: ts.Expression };

function scanReference(input: ts.Expression, checker: ts.TypeChecker, seen = new Set<ts.Symbol>()): ScanReference {
  const value = unwrapScanExpression(input);
  const key = ts.isPropertyAccessExpression(value) ? value.name
    : ts.isElementAccessExpression(value) ? value.argumentExpression : value;
  let name = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
  const symbol = ts.isElementAccessExpression(value) && ts.isStringLiteralLike(key)
    ? checker.getTypeAtLocation(value.expression).getNonNullableType().getProperty(key.text)
    : checker.getSymbolAtLocation(key);
  if (!symbol || seen.has(symbol)) return { name, value };
  seen.add(symbol);
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const imported = symbol.declarations?.find(ts.isImportSpecifier);
  let declaration = target.valueDeclaration ?? target.declarations?.[0];
  if (target !== symbol && declaration) name = target.getName();
  else if (imported) name = (imported.propertyName ?? imported.name).text;

  if (declaration && ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)) {
    const key = declaration.propertyName ?? declaration.name;
    if (ts.isIdentifier(key) || ts.isStringLiteral(key)) {
      name = key.text;
      const member = checker.getTypeAtLocation(declaration.parent).getProperty(name);
      declaration = member?.valueDeclaration ?? member?.declarations?.[0];
    }
  }
  if (declaration && (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)) &&
      declaration.initializer) return scanReference(declaration.initializer, checker, seen);
  return { name, declaration, value };
}

function scanFinding(node: ts.Node, operation: string): string {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${relative(mobileDirectory, source.fileName)}:${line + 1} ${operation}`;
}

function bindingContainer(node: ts.Declaration) {
  while (ts.isBindingElement(node)) node = node.parent.parent;
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) return node;
}

type BindingWrites = Map<ts.Symbol, ts.Node[]>;

function bindingWrites(source: ts.SourceFile, checker: ts.TypeChecker): BindingWrites {
  const writes: BindingWrites = new Map();
  function record(target: ts.Expression, site: ts.Node, member = false, seen = new Set<ts.Symbol>()) {
    target = unwrapScanExpression(target);
    if (ts.isIdentifier(target)) {
      const symbol = ts.isShorthandPropertyAssignment(target.parent)
        ? checker.getShorthandAssignmentValueSymbol(target.parent) : checker.getSymbolAtLocation(target);
      if (!symbol || seen.has(symbol)) return;
      seen.add(symbol);
      const sites = writes.get(symbol) ?? [];
      sites.push(site);
      writes.set(symbol, sites);
      const binding = symbol.valueDeclaration;
      if (member && binding && ts.isVariableDeclaration(binding) && binding.initializer) {
        record(binding.initializer, site, true, seen);
      }
    } else if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      record(target.expression, site, true, seen);
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        if (ts.isPropertyAssignment(property)) record(property.initializer, site);
        if (ts.isShorthandPropertyAssignment(property)) record(property.name, site);
        if (ts.isSpreadAssignment(property)) record(property.expression, site);
      }
    } else if (ts.isArrayLiteralExpression(target)) {
      for (const element of target.elements) record(element, site);
    } else if (ts.isSpreadElement(target)) {
      record(target.expression, site);
    } else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      record(target.left, site);
    }
  }

  function visit(node: ts.Node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) record(node.left, node);
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) record(node.operand, node);
    if (ts.isDeleteExpression(node)) record(node.expression, node);
    if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
      record(node.initializer, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return writes;
}

function mutableBindingSites(
  input: ts.Expression | undefined, checker: ts.TypeChecker, writes: BindingWrites, fallback: ts.Node,
  seen = new Set<ts.Symbol>(),
): ts.Node[] {
  if (!input) return [fallback];
  const value = unwrapScanExpression(input);
  if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
    return mutableBindingSites(value.expression, checker, writes, fallback, seen);
  }
  if (!ts.isIdentifier(value)) return [value];
  const symbol = checker.getSymbolAtLocation(value);
  if (!symbol || seen.has(symbol)) return [value];
  seen.add(symbol);
  const declaration = symbol.valueDeclaration;
  const binding = declaration && bindingContainer(declaration);
  if (!binding) return [value];
  const sites = [...(writes.get(symbol) ?? [])];
  if (ts.isVariableDeclaration(binding) && !(binding.parent.flags & ts.NodeFlags.Const)) sites.push(binding);
  const initializer = binding.initializer && unwrapScanExpression(binding.initializer);
  if (initializer && (ts.isIdentifier(initializer) || ts.isPropertyAccessExpression(initializer) ||
      ts.isElementAccessExpression(initializer))) {
    sites.push(...mutableBindingSites(initializer, checker, writes, fallback, seen));
  }
  return sites;
}

function staticOptionValue(input: ts.Expression, checker: ts.TypeChecker, writes: BindingWrites, seen = new Set<ts.Node>()): ts.Expression | undefined {
  const value = unwrapScanExpression(input);
  if (seen.has(value)) return;
  if (!ts.isIdentifier(value)) return value;
  const symbol = ts.isShorthandPropertyAssignment(value.parent)
    ? checker.getShorthandAssignmentValueSymbol(value.parent) : checker.getSymbolAtLocation(value);
  if (value.text === 'undefined' && !symbol?.valueDeclaration) return value;
  const binding = symbol?.valueDeclaration;
  if (!symbol || writes.has(symbol) || !binding || !ts.isVariableDeclaration(binding) ||
      !(binding.parent.flags & ts.NodeFlags.Const) || !binding.initializer) return;
  seen.add(value);
  return staticOptionValue(binding.initializer, checker, writes, seen);
}

function safeSignOutOptions(input: ts.Expression, checker: ts.TypeChecker, writes: BindingWrites) {
  const options = staticOptionValue(input, checker, writes);
  if (!options) return false;
  if (ts.isIdentifier(options)) return options.text === 'undefined';
  return ts.isObjectLiteralExpression(options) && options.properties.every(property => {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return false;
    const key = propertyName(property.name);
    if (key === undefined) return false;
    const value = staticOptionValue(ts.isPropertyAssignment(property) ? property.initializer : property.name, checker, writes);
    if (!value) return false;
    if (key === 'scope') {
      return ts.isStringLiteralLike(value) && (value.text === 'global' || value.text === 'others');
    }
    return ts.isStringLiteralLike(value) || ts.isNumericLiteral(value) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(value.kind);
  });
}

const hostRevocationAllowlist = [
  { file: 'src/features/auth/host/startup.ts', reason: 'Revokes a retained session during host startup.' },
  { file: 'src/features/auth/host/attempt.ts', reason: 'Revokes the session from an abandoned sign-in attempt.' },
];

function signOutCallViolations(sources: ts.SourceFile[], checker: ts.TypeChecker) {
  const hostRevocations = new Map(hostRevocationAllowlist.map(entry => [resolve(mobileDirectory, entry.file), entry]));
  const matchedHostRevocations: { file: string; reason: string; site: string }[] = [];
  const restricted = new Set(['reloadAppAsync', 'beginSignOut', 'finishSignOut']);
  const violations = sources.flatMap(source => {
    if (source.fileName === signOutRunFile) return [];
    let writes: BindingWrites | undefined;
    return callsIn(source).flatMap(call => {
      const { name, value } = scanReference(call.expression, checker);
      if (name && restricted.has(name)) return [scanFinding(call, name)];
      if (name !== 'signOut') return [];

      // The app's useAuth().signOut takes a sheet owner. The SDK takes options.
      const signature = checker.getResolvedSignature(call)?.declaration;
      if (signature && signature.getSourceFile().fileName === authProviderFile && ts.isMethodSignature(signature) &&
          ts.findAncestor(signature.parent, ts.isTypeAliasDeclaration)?.name.text === 'Value' &&
          signature.parameters[0]?.name.getText() === 'sheetOwner') return [];

      const owner = ts.findAncestor(call.parent, ts.isFunctionLike);
      const entry = hostRevocations.get(source.fileName);
      const [argument, scope] = call.arguments;
      if (entry && call.arguments.length === 2 && scope && ts.isStringLiteralLike(scope) && scope.text === 'local' &&
          owner && ts.isFunctionDeclaration(owner) && owner.name?.text === 'revoke' && value === call.expression &&
          ts.isPropertyAccessExpression(value) && ts.isPropertyAccessExpression(value.expression) &&
          value.expression.name.text === 'admin' && ts.isIdentifier(value.expression.expression) &&
          value.expression.expression.text === 'client' && argument.getText() === 'token') {
        hostRevocations.delete(source.fileName);
        matchedHostRevocations.push({ ...entry, site: scanFinding(call, name) });
        return [];
      }
      if (call.arguments.length === 0) return [];
      writes ??= bindingWrites(source, checker);
      if (call.arguments.length === 1 && safeSignOutOptions(argument, checker, writes)) return [];
      return [scanFinding(call, name)];
    });
  });
  return { violations, matchedHostRevocations };
}

function markerLinkViolations(sources: ts.SourceFile[], checker: ts.TypeChecker) {
  const markerReads = new Set(['readAfterWrites', 'classify', 'known', 'isFreshInstall']);
  const sourceSet = new Set(sources);
  const visited = new Set<ts.Node>();
  const violations = new Set<string>();

  function inspect(root: ts.Node) {
    if (visited.has(root) || !sourceSet.has(root.getSourceFile())) return;
    visited.add(root);
    for (const call of callsIn(root)) {
      const target = scanReference(call.expression, checker);
      const { name, declaration } = target;
      const receiptClear = name === 'clear' && declaration && ts.isMethodSignature(declaration) &&
        ts.isTypeLiteralNode(declaration.parent) && ts.isTypeAliasDeclaration(declaration.parent.parent) &&
        declaration.parent.parent.name.text === 'AndroidRideLinkIntake';
      if (name === 'clearPendingSharedRide' || name === 'clearInitialURL') violations.add(scanFinding(call, name));
      if (receiptClear) violations.add(scanFinding(call, 'AndroidRideLinkIntake.clear'));
      for (const reference of [target, ...call.arguments.map(argument => scanReference(argument, checker))]) {
        if (reference.declaration && ts.isFunctionLike(reference.declaration)) inspect(reference.declaration);
        else if (ts.isFunctionLike(reference.value)) inspect(reference.value);
      }
    }
  }

  for (const source of sources) {
    for (const call of callsIn(source)) {
      const { name } = scanReference(call.expression, checker);
      if (source.fileName === installGuardFile && name === 'createMarker') inspect(call);
      if (name && markerReads.has(name)) {
        // Include the read's surrounding operation, including an inline IIFE's caller.
        const owner = ts.findAncestor(call.parent, node => ts.isFunctionLike(node) &&
          !ts.isParenthesizedExpression(node.parent));
        inspect(owner ?? source);
      }
    }
    if (source.fileName !== installGuardFile && source.fileName !== authProviderFile) continue;
    function visit(node: ts.Node) {
      if (source.fileName === installGuardFile && ts.isMethodDeclaration(node) &&
          (node.name.getText() === 'read' || markerReads.has(node.name.getText()))) inspect(node);
      if (source.fileName === authProviderFile &&
          ts.isFunctionDeclaration(node) && node.name?.text === 'startupNotice') inspect(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return [...violations];
}

test('T11 application source confines sign-out calls and keeps marker reads from clearing links', () => {
  const { sources, checker } = applicationSourceProgram();
  const { violations, matchedHostRevocations } = signOutCallViolations(sources, checker);
  expect(violations).toEqual([]);
  expect(hostRevocationAllowlist.map(entry => entry.file).sort()).toEqual([
    'src/features/auth/host/attempt.ts', 'src/features/auth/host/startup.ts',
  ]);
  expect(matchedHostRevocations).toEqual(expect.arrayContaining(hostRevocationAllowlist.map(entry => ({
    ...entry, site: expect.stringContaining(entry.file),
  }))));
  expect(matchedHostRevocations).toHaveLength(hostRevocationAllowlist.length);
  expect(markerLinkViolations(sources, checker)).toEqual([]);
});

test.each([
  ['reload import alias', "import { reloadAppAsync as r } from 'expo'; r();", 'reloadAppAsync'],
  ['extra reloadAppAsync', "import { reloadAppAsync } from 'expo'; reloadAppAsync();", 'reloadAppAsync'],
  ['extra beginSignOut', 'host.beginSignOut({});', 'beginSignOut'],
  ['extra finishSignOut', 'host.finishSignOut(ticket);', 'finishSignOut'],
  ['extra local signOut', "client.signOut({ scope: 'local' });", 'signOut'],
  ['k4 local signOut with shorthand scope', "const scope = 'local'; client.signOut({ scope });", 'signOut'],
  ['k4 local signOut with aliased scope and options', "const local = 'local'; const scope = local; const options = { scope }; client.signOut(options);", 'signOut'],
  ['f4 spread local scope', "const options = { scope: 'local' as const }; client.signOut({ ...options });", 'signOut'],
])('T11 call sites: rejects %s outside signOutRun', (_name, fixture, operation) => {
  const { source, checker } = seatSourceProgram(signOutScanFixtureFile, fixture);
  expect(signOutCallViolations([source], checker).violations).toEqual([
    expect.stringContaining(`t11Fixture.ts:1 ${operation}`),
  ]);
});

test('T11 links: rejects a marker read that clears a link through a helper', () => {
  const { source, checker } = seatSourceProgram(signOutScanFixtureFile, `import { clearPendingSharedRide as clear } from '../rides/pendingSharedRide';
    function clearLink() { clear(); }
    async function readMarker(marker: { readAfterWrites(): Promise<string> }) {
      const value = await marker.readAfterWrites();
      clearLink();
      return value;
    }
  `);
  expect(markerLinkViolations([source], checker)).toEqual([
    expect.stringContaining('t11Fixture.ts:2 clearPendingSharedRide'),
  ]);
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
  const owner = runtime.host.ownerHandle();
  if (!owner) throw Error('The matrix requires a committed owner at the tap');
  return runtime.auth?.signOut(owner);
}

function welcomeMounted(runtime: MatrixRuntime) {
  return runtime.ui.screen.queryByRole('button', { name: 'Continue with Google' }) !== null;
}

test.each([
  'Trips refresh', 'Trips loadMore', 'cancel confirmation', 'Profile myProfile',
  'Profile setRole', 'post-ride publish', 'ride-detail load', 'ride-detail gate', 'seat form status',
] as const)('T7 %s held across sign-out cannot reopen a protected route', async work => {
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
        if (work === 'Trips refresh') await runtime.ui.userEvent.setup({ advanceTimers: jest.advanceTimersByTimeAsync }).pullToRefresh(list);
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
  'T7 %s refuses retained sign-in and protected mounts across provider remount',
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
const noConfirmation = "You’re signed out on this phone. We couldn’t confirm this with Tawsila, but your session was removed here.";

test('T1 joined ticket handoff preserves order, cleans both stores and renders L5 without a protected route', async () => {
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

test.each([
  ['L5', 204, 'signed-out-reload-v1'],
  ['L4', 403, 'signed-out-unconfirmed-reload-v1'],
  ['V1', 204, 'signed-out-reload-v1'],
] as const)('T13 Profile confirmation reaches W1 and then %s after reload', async (outcome, status, marker) => {
  const fixtures = createSignOutFixtures();
  const w1 = 'Signing out… We’re removing your session from this phone. This only takes a moment.';
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const router = await startLogoutMatrix(runtime);
      const { act, fireEvent, screen } = runtime.ui;
      await act(async () => { router.push('/(tabs)/profile'); });
      await screen.findByRole('header', { name: 'Profile' });
      const row = screen.queryByRole('button', { name: 'Sign out' });
      if (row) await fireEvent.press(row);
      expect(screen.queryByRole('header', { name: 'Sign out of Tawsila?' })).toBeTruthy();

      const confirm = screen.getByTestId('sign-out-confirm');
      await fireEvent.press(confirm);
      expect(runtime.host.snapshot().state).toBe('signedIn');
      expect(screen.getByTestId('sign-out-confirm').props.accessibilityState.disabled).toBe(false);
      expect(screen.queryByLabelText(w1)).toBeNull();
      expect(runtime.observations.reloadReasons).toEqual([]);

      const logout = runtime.transport.hold('POST', logoutEndpoint);
      try {
        await fireEvent.press(screen.getByTestId('sign-out-confirm'));
        expect(screen.queryByRole('header', { name: 'Profile' })).toBeNull();
        expect(screen.queryByRole('header', { name: 'Sign out of Tawsila?' })).toBeNull();
        expect(screen.getByLabelText(w1).props.accessibilityLiveRegion).toBe('polite');
        expect(screen.getByRole('button', { name: 'Continue with Google' }).props.accessibilityState.disabled).toBe(true);
        expect(screen.queryByRole('button', { name: /Apple/ })).toBeNull();
      } finally {
        logout.release(new Response(null, { status }));
      }
      await runtime.ui.waitFor(() => expect(runtime.observations.reloadReasons).toEqual(['signout']));
    },
    async second(runtime) {
      if (outcome === 'V1') runtime.rawStorage.rejectNext('delete', signOutSessionKey + '-user', 'before');
      await runtime.mount();
      const { act, screen } = runtime.ui;
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });

      expect(screen.queryByRole('header', { name: 'Profile' })).toBeNull();
      expect(screen.queryByLabelText(w1)).toBeNull();
      expect(screen.getByRole('button', { name: 'Continue with Google' }).props.accessibilityState.disabled)
        .toBe(outcome === 'V1');
      expect(screen.queryByLabelText(noConfirmation)?.props.accessibilityLiveRegion).toBe(outcome === 'L4' ? 'polite' : undefined);
      if (outcome === 'V1') {
        expect(runtime.host.snapshot().state).toBe('startFailed');
        expect(screen.getByRole('button', { name: 'Try again' }).props.accessibilityState.disabled).toBe(false);
      } else {
        expect(runtime.host.snapshot()).toMatchObject({ state: 'signedOut', startupMarker: marker });
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      }
    },
  }, {
    hostFactory(create, deps) {
      const host = create(deps);
      let refuseFirstTap = true;
      return {
        ...host,
        beginSignOut(...args) {
          if (!refuseFirstTap) return host.beginSignOut(...args);
          refuseFirstTap = false;
          return null;
        },
      };
    },
    disposeRun: () => ticketModule().disposeRun(),
  });
});

test('T5 ticket tap commits W1, unmounts protected routes and refuses retained signIn', async () => {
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
  'T5/T21(g) %s appears on the remounted provider first frame',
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

test.each(['ios', 'android'] as const)('T8 %s old runtime declines both initial and warm paths after the tap', platform => {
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
] as const)('T2/T15 %s renders from the fresh startup result', async (display, marker) => {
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

test.each(lossPaths)('8.1 T22 %s unmounts protected screens at loss and blocks retained signIn when admissible', async path => {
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

test.each(['startup', 'render'] as const)('%s 8.1 T22 unreadable fresh marker uses the fresh V1 restart path', async check => {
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
      if (check === 'render') {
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

test.each(lossPaths)('8.1 T22 %s closes native initial and warm link intake', async path => {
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

function providerFrame(runtime: MatrixRuntime) {
  return {
    state: runtime.auth?.state,
    signOutDisplay: runtime.auth?.signOutDisplay,
    canRetry: runtime.auth?.canRetry,
  };
}

const w1Frame = { state: 'signed_out', signOutDisplay: 'W1', canRetry: false };
const busyV1Frame = { state: 'signed_out', signOutDisplay: 'V1', canRetry: false };
const enabledV1Frame = { ...busyV1Frame, canRetry: true };

function hostCalls(runtime: MatrixRuntime, method: keyof LossHost) {
  return runtime.observations.hostCalls.filter(call => call === method).length;
}

async function pressWelcomeRetry(runtime: MatrixRuntime) {
  const button = runtime.ui.screen.queryByRole('button', { name: 'Try again' });
  if (button) await runtime.ui.fireEvent.press(button);
}

test.each(['stuck cleanup', 'unaccepted finish', 'reload exhausted'] as const)(
  '9.1 PG32 mounted Welcome ticket Retry dispatches %s without retryCleanup', async row => {
    const fixtures = createSignOutFixtures();
    fixtures.server.respond('POST', logoutEndpoint, () => new Response(null, { status: 204 }));
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        await startLogoutMatrix(runtime);
        if (row === 'stuck cleanup') {
          runtime.rawStorage.rejectNext('delete', signOutSessionKey + '-user', 'before');
          runtime.markerFile.rejectNext('text', 'before');
        }
        await runtime.ui.act(async () => { ticketModule().signOutRun.start(runtime.host.ownerHandle()!); });
        await lossTick(runtime, row === 'unaccepted finish' ? 15_000 : row === 'reload exhausted' ? 23_000 : 0);
        expect(ticketModule().signOutRun.getSnapshot()).toMatchObject({ display: 'V1', busy: false });
        const before = [hostCalls(runtime, 'cleanup'), hostCalls(runtime, 'finishSignOut'), runtime.observations.reloads.length];
        await pressWelcomeRetry(runtime);
        const after = [hostCalls(runtime, 'cleanup'), hostCalls(runtime, 'finishSignOut'), runtime.observations.reloads.length];
        expect(after.map((value, index) => value - before[index])).toEqual([
          row === 'stuck cleanup' ? 1 : 0,
          row === 'unaccepted finish' ? 1 : 0,
          row === 'unaccepted finish' ? 0 : 1,
        ]);
        expect(hostCalls(runtime, 'retryCleanup')).toBe(0);
      },
      async second() {},
    }, lossOptions({
      appState: 'active',
      hostFactory(createHost, deps) {
        const host = createHost(row === 'stuck cleanup' ? {
          ...deps, newAuthClient(config) {
            const client = deps.newAuthClient(config);
            client.signOut = async () => { throw Error('Fixture SDK refusal before storage cleanup'); };
            return client;
          },
        } : deps);
        return row === 'unaccepted finish' ? {
          ...host, finishSignOut: () => ({ seq: 0, tag: { kind: 'signout' }, result: Promise.resolve('incomplete') }),
        } : host;
      },
    }));
  },
);

const localRows = ['refused end', 'missing reference', 'pending cleanup', 'accepted cleanup', 'failed read', 'failed clear'] as const;
test.each(localRows)('9.1 PG40 mounted Welcome local Retry dispatches %s', async row => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  const endGate = Promise.withResolvers<void>();
  let refuseEnd = row === 'refused end';
  let clears = 0;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await fixture.failSave(runtime, runtime.host.ownerHandle()!);
      const firstDelete = row === 'pending cleanup' ? runtime.rawStorage.hold('delete', signOutSessionKey) : undefined;
      if (row === 'accepted cleanup') runtime.rawStorage.rejectNext('delete', signOutSessionKey, 'before');
      const retryDelete = row === 'accepted cleanup' ? runtime.rawStorage.hold('delete', signOutSessionKey) : undefined;
      if (row === 'failed read' || row === 'missing reference') runtime.markerFile.rejectNext('text', 'before');
      try {
        await runtime.ui.act(async () => { ticketModule().signOutRun.start(runtime.host.ownerHandle()!); });
        if (row === 'pending cleanup') {
          await lossTick(runtime, 10);
          await runtime.ui.act(async () => { endGate.resolve(); });
          await lossTick(runtime, 14_990);
        } else {
          endGate.resolve();
          await lossTick(runtime, row === 'accepted cleanup' ? 15_010 : 0);
        }
        expect(lossState()).toMatchObject({ display: 'V1', busy: false });
        if (row === 'accepted cleanup') expect(runtime.host.snapshot().outcome?.result).toBe('incomplete');
        const endBefore = hostCalls(runtime, 'endSession');
        const retryBefore = hostCalls(runtime, 'retryCleanup');
        const fileBefore = runtime.observations.file.length;
        const clearsBefore = clears;
        refuseEnd = false;
        await pressWelcomeRetry(runtime);
        const fileCalls = runtime.observations.file.slice(fileBefore);
        expect({
          end: hostCalls(runtime, 'endSession') - endBefore,
          retry: hostCalls(runtime, 'retryCleanup') - retryBefore,
          writes: fileCalls.filter(op => op.op === 'write').map(op => op.value),
          reads: fileCalls.filter(op => op.op === 'text').length,
          clears: clears - clearsBefore,
        }).toEqual({
          end: row === 'refused end' ? 1 : 0,
          retry: firstDelete || retryDelete ? 1 : 0,
          writes: row === 'missing reference' ? ['signed-out-unconfirmed-v1']
            : row === 'failed read' ? ['signed-out-unconfirmed-reload-v1']
            : row === 'refused end' ? ['signed-out-v1', 'signed-out-unconfirmed-reload-v1'] : [],
          reads: row === 'missing reference' || row === 'failed read' || row === 'refused end' ? 1 : 0,
          clears: row === 'failed read' || row === 'failed clear' || row === 'refused end' ? 1 : 0,
        });
        expect(hostCalls(runtime, 'cleanup')).toBe(0);
        expect(hostCalls(runtime, 'finishSignOut')).toBe(0);
        expect(hostCalls(runtime, 'beginSignOut')).toBe(0);
        if (row === 'missing reference') {
          const before = runtime.observations.file.length;
          const snapshotReads = hostCalls(runtime, 'snapshot');
          const cycle = lossState()!.cycle;
          await pressWelcomeRetry(runtime);
          expect(hostCalls(runtime, 'snapshot')).toBeGreaterThan(snapshotReads);
          expect(lossState()!.cycle).toBeGreaterThan(cycle);
          expect(runtime.observations.file).toHaveLength(before);
          expect(runtime.observations.reloads).toHaveLength(0);
        }
        if (row === 'pending cleanup') {
          expect(providerFrame(runtime)).toEqual(enabledV1Frame);
          await lossTick(runtime, 10);
          await pressWelcomeRetry(runtime);
          expect(hostCalls(runtime, 'retryCleanup')).toBe(2);
          expect(providerFrame(runtime)).toEqual(busyV1Frame);
        }
        if (row === 'accepted cleanup') {
          expect(providerFrame(runtime)).toEqual(busyV1Frame);
          await retryDelete?.arrived;
          expect(providerFrame(runtime)).toEqual(busyV1Frame);
          await runtime.ui.act(async () => { retryDelete?.release(); });
          expect(runtime.observations.reloads).toHaveLength(1);
        }
      } finally {
        firstDelete?.release();
        retryDelete?.release();
        endGate.resolve();
      }
    },
    async second() {},
  }, lossOptions({
    hostFactory(createHost, deps) {
      const host = fixture.hostFactory!(createHost, deps);
      return {
        ...host,
        async endSession(owner, options) {
          if (row === 'pending cleanup') await endGate.promise;
          return refuseEnd ? 'transient' : host.endSession(owner, options);
        },
        snapshot() {
          const snap = host.snapshot();
          return row === 'missing reference' && snap.outcome?.kind === 'ended'
            ? { ...snap, outcome: { ...snap.outcome, request: undefined } } : snap;
        },
      };
    },
    linkIntake: sources => ({
      ...sources, expoLinking: { ...sources.expoLinking, clearInitialURL() {
        clears++;
        if (row === 'failed clear' && clears === 1) throw Error('Fixture clear refused');
        sources.expoLinking.clearInitialURL();
      } },
    }),
  }));
});

test('9.1 PG11/PG38/PG40 one sampled local frame presses the current cycle before any publisher runs', async () => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  let rerender!: () => void;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await fixture.failSave(runtime, runtime.host.ownerHandle()!);
      const run = ticketModule().signOutRun;
      const cleanup = runtime.rawStorage.hold('delete', signOutSessionKey);
      const onPublish = jest.fn();
      const stop = run.subscribe(onPublish);
      try {
        await runtime.ui.act(async () => { run.start(runtime.host.ownerHandle()!); });
        const before = providerFrame(runtime);
        const t0 = run.getSnapshot()!.t0;
        const callCount = onPublish.mock.calls.length;
        await runtime.ui.act(async () => { jest.setSystemTime(t0 + 15_001); rerender(); });
        const sampled = providerFrame(runtime);
        expect(onPublish).toHaveBeenCalledTimes(callCount);
        await pressWelcomeRetry(runtime);
        expect({ before, sampled, retryCleanup: hostCalls(runtime, 'retryCleanup') })
          .toEqual({ before: w1Frame, sampled: enabledV1Frame, retryCleanup: 1 });
      } finally {
        stop();
        cleanup.release();
      }
    },
    async second() {},
  }, lossOptions({
    hostFactory: fixture.hostFactory,
    providerFactory: Provider => function SampledProvider(props) {
      const React = require('react') as typeof import('react');
      const [, setCount] = React.useState(0);
      rerender = () => setCount(count => count + 1);
      return React.createElement(Provider, props);
    },
  }));
});

test('9.1 T21(g) run subscription publishes the failed-read cycle and each remount renders its current display first', async () => {
  const fixtures = createSignOutFixtures();
  fixtures.server.respond('POST', logoutEndpoint, () => new Response(null, { status: 204 }));
  const frames: unknown[] = [];
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const read = runtime.markerFile.hold('text');
      const run = ticketModule().signOutRun;
      const activeSubscriptions = new Set<() => void>();
      const subscribe = run.subscribe;
      const spy = jest.spyOn(run, 'subscribe').mockImplementation(listener => {
        const stop = subscribe(listener);
        activeSubscriptions.add(listener);
        return () => { activeSubscriptions.delete(listener); stop(); };
      });
      try {
        await runtime.ui.act(async () => { run.start(runtime.host.ownerHandle()!); });
        const mountedW1 = providerFrame(runtime);
        await runtime.unmount();
        frames.length = 0;
        await runtime.mount();
        const remountedW1 = frames[0];
        await lossTick(runtime, 15_000);
        const mountedBusy = providerFrame(runtime);
        await runtime.unmount();
        const subscriptionsAfterUnmount = activeSubscriptions.size;
        frames.length = 0;
        await runtime.mount();
        const remountedBusy = frames[0];
        const hostSnapshot = runtime.host.snapshot();
        await runtime.ui.act(async () => { read.reject('before'); });
        await lossTick(runtime);
        const mountedEnabled = providerFrame(runtime);
        expect(runtime.host.snapshot()).toBe(hostSnapshot);
        await runtime.unmount();
        frames.length = 0;
        await runtime.mount();
        expect({ mountedW1, remountedW1, mountedBusy, remountedBusy, mountedEnabled, remountedEnabled: frames[0],
          subscriptionsAfterUnmount, subscriptionsAfterRemount: activeSubscriptions.size })
          .toEqual({ mountedW1: w1Frame, remountedW1: w1Frame, mountedBusy: busyV1Frame, remountedBusy: busyV1Frame,
            mountedEnabled: enabledV1Frame, remountedEnabled: enabledV1Frame, subscriptionsAfterUnmount: 0,
            subscriptionsAfterRemount: 1 });
      } finally { read.release(); spy.mockRestore(); }
    },
    async second() {},
  }, lossOptions({
    providerFactory: Provider => function FrameProvider({ children, ...props }) {
      const React = require('react') as typeof import('react');
      const { useAuth } = jest.requireActual<typeof import('../../features/auth/AuthProvider')>('../../features/auth/AuthProvider');
      function Frame() {
        const value = useAuth();
        frames.push({ state: value.state, signOutDisplay: value.signOutDisplay, canRetry: value.canRetry });
        return null;
      }
      return React.createElement(Provider, props, React.createElement(Frame), children);
    },
  }));
});

test('9.1 PG38 a retained Welcome Retry cannot dispatch for an older enabled cycle', async () => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await fixture.failSave(runtime, runtime.host.ownerHandle()!);
      await runtime.ui.act(async () => { ticketModule().signOutRun.start(runtime.host.ownerHandle()!); });
      const retained = runtime.auth!.retry;
      const first = lossState()!.cycle;
      await pressWelcomeRetry(runtime);
      const second = lossState()!.cycle;
      await runtime.ui.act(async () => { await retained(); });
      expect({ end: hostCalls(runtime, 'endSession'), advanced: second > first }).toEqual({ end: 2, advanced: true });
      await pressWelcomeRetry(runtime);
      expect(hostCalls(runtime, 'endSession')).toBe(3);
    },
    async second() {},
  }, lossOptions({
    hostFactory(createHost, deps) {
      const host = fixture.hostFactory!(createHost, deps);
      return { ...host, endSession: () => Promise.resolve('transient') };
    },
  }));
});

test('9.1 loss display and mounted Welcome Retry use the ended outcome before entering the handoff', async () => {
  const fixtures = createSignOutFixtures();
  let clears = 0;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const pending = runtime.rawStorage.hold('delete', signOutSessionKey + '-user');
      const markerWrite = runtime.markerFile.hold('write');
      const run = ticketModule().signOutRun;
      const throughRun = jest.spyOn(run, 'lossRetryCleanup');
      try {
        await endBy('direct end', fixtures, runtime, lossHostFixture());
        const duringCleanup = providerFrame(runtime);
        await runtime.ui.act(async () => { pending.reject('before'); });
        const incomplete = providerFrame(runtime);
        const { id, seq } = endRequest(runtime);
        await pressWelcomeRetry(runtime);
        const handoff = providerFrame(runtime);
        await lossTick(runtime, 15_000);
        const busy = providerFrame(runtime);
        await runtime.ui.act(async () => { markerWrite.release(); await runtime.marker.idle(); });
        const enabled = providerFrame(runtime);
        await pressWelcomeRetry(runtime);
        expect({ duringCleanup, incomplete, handoff, busy, enabled, retry: throughRun.mock.calls, reloads: runtime.observations.reloadReasons })
          .toEqual({
            duringCleanup: { state: 'checking', signOutDisplay: null, canRetry: false },
            incomplete: { state: 'signed_out', signOutDisplay: null, canRetry: true },
            handoff: { state: 'checking', signOutDisplay: null, canRetry: false },
            busy: busyV1Frame, enabled: enabledV1Frame, retry: [[id, seq]], reloads: ['ended'],
          });
      } finally { pending.release(); markerWrite.release(); throughRun.mockRestore(); }
    },
    async second() {},
  }, lossOptions({
    linkIntake: sources => ({
      ...sources, expoLinking: { ...sources.expoLinking, clearInitialURL() {
        if (++clears === 1) throw Error('Fixture clear refused');
        sources.expoLinking.clearInitialURL();
      } },
    }),
  }));
});

test.each(['ticket', 'local', 'loss'] as const)('9.1 T14 %s run blocks signIn with admission otherwise open', async mode => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  const google = jest.fn(async () => { throw Object.assign(Error('Fixture sign-in cancelled'), { code: 'cancelled' }); });
  let admissionView = false;
  let admissible = false;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const owner = runtime.host.ownerHandle()!;
      const marker = runtime.markerFile.hold('write');
      const logout = runtime.transport.hold('POST', logoutEndpoint);
      try {
        if (mode === 'loss') {
          runtime.rawStorage.rejectNext('delete', signOutSessionKey + '-user', 'before');
          await endBy('direct end', fixtures, runtime, fixture);
          endRequest(runtime);
        } else {
          if (mode === 'local') await fixture.failSave(runtime, owner);
          await runtime.ui.act(async () => { ticketModule().signOutRun.start(owner); });
        }
        expect(lossState()?.mode).toBe(mode);
        admissionView = true;
        const signIn = runtime.auth!.signIn;
        await runtime.ui.act(async () => { await signIn('google'); });
        const whileClosed = google.mock.calls.length;
        admissible = true;
        await runtime.ui.act(async () => { await signIn('google'); });
        expect({ whileClosed, whileOpen: google.mock.calls.length, beginAttempt: hostCalls(runtime, 'beginAttempt'),
          display: providerFrame(runtime) }).toEqual({
          whileClosed: 0, whileOpen: 0, beginAttempt: 0,
          display: mode === 'loss' ? { state: 'signed_out', signOutDisplay: null, canRetry: true } : w1Frame,
        });
      } finally { marker.release(); logout.release(new Response(null, { status: 204 })); }
    },
    async second() {},
  }, lossOptions({
    hostFactory(createHost, deps) {
      const host = fixture.hostFactory!(createHost, deps);
      return {
        ...host,
        snapshot: () => {
          const snapshot = host.snapshot();
          // Only the provider's guard is under test here. A real ticket keeps
          // signingOut; the admission view lets the remaining checks all pass.
          return admissionView && mode === 'ticket' ? { ...snapshot, state: 'signedOut' } : snapshot;
        },
        canAdmit: () => admissionView ? admissible : host.canAdmit(),
      };
    },
    providerFactory: Provider => function GuardProvider(props) {
      const React = require('react') as typeof import('react');
      return React.createElement(Provider, { ...props, providers: { ...props.providers, google } });
    },
  }));
});

test.each(['ticket', 'local'] as const)('9.1 T14 synchronous %s entry releases its guard on ignored and started', async mode => {
  const fixtures = createSignOutFixtures();
  const fixture = lossHostFixture();
  let statusMissing = false;
  let refuseTicket = true;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const owner = runtime.host.ownerHandle()!;
      const entry = runtime.auth!;
      const logout = runtime.transport.hold('POST', logoutEndpoint);
      const marker = runtime.markerFile.hold('write');
      const actions = () => [hostCalls(runtime, 'beginSignOut'), hostCalls(runtime, 'endSession'),
        runtime.observations.file.filter(op => op.op === 'write').length, runtime.observations.reloads.length];
      try {
        const initial = actions();
        const stale = entry.signOut({} as LossOwner);
        statusMissing = true;
        const none = entry.signOut(owner);
        const afterIgnored = actions();
        statusMissing = false;
        const nullTicket = mode === 'ticket' ? entry.signOut(owner) : undefined;
        const afterRefusal = actions();
        refuseTicket = false;
        if (mode === 'local') await fixture.failSave(runtime, owner);
        let started: 'started' | 'ignored' | undefined;
        let repeated: typeof started;
        await runtime.ui.act(async () => {
          started = entry.signOut(owner);
          repeated = entry.signOut(owner);
        });
        await runtime.unmount();
        expect({
          stale, none, afterIgnored, nullTicket, afterRefusal, started, repeated,
          unmounted: entry.signOut(owner), mode: lossState()?.mode,
          begin: hostCalls(runtime, 'beginSignOut'), ends: hostCalls(runtime, 'endSession'),
        }).toEqual({
          stale: 'ignored', none: 'ignored', afterIgnored: initial,
          nullTicket: mode === 'ticket' ? 'ignored' : undefined,
          afterRefusal: mode === 'ticket' ? [initial[0] + 1, ...initial.slice(1)] : initial,
          started: 'started', repeated: 'ignored', unmounted: 'ignored', mode,
          begin: mode === 'ticket' ? 2 : 0, ends: mode === 'local' ? 1 : 0,
        });
      } finally { logout.release(new Response(null, { status: 204 })); marker.release(); }
    },
    async second() {},
  }, lossOptions({
    hostFactory(createHost, deps) {
      const host = fixture.hostFactory!(createHost, deps);
      return {
        ...host,
        beginSignOut: input => refuseTicket ? null : host.beginSignOut(input),
        sessionStatus: owner => statusMissing ? 'none' : host.sessionStatus(owner),
      };
    },
  }));
});

const signOutMarkers = [
  ['signed-out-v1', null],
  ['signed-out-unconfirmed-v1', 'L4'],
  ['signed-out-unconfirmed-reload-v1', 'L4'],
  ['signed-out-reload-v1', 'L5'],
] as const;
const neutralMarker = 'signed-out-v1';
const markerBytes = (value: string) => new TextEncoder().encode(value);

test.each(signOutMarkers)('9.1 T6 %s derives its startup notice and leaves neutral bytes for the next runtime', async (marker, notice) => {
  const fixtures = createSignOutFixtures();
  fixtures.markerBytes = markerBytes(marker);
  let first: ReturnType<typeof providerFrame>;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await mountForAttempt(runtime);
      expect(runtime.host.snapshot().startupMarker).toBe(marker);
      expect(fixtures.markerBytes).toEqual(markerBytes(neutralMarker));
      first = providerFrame(runtime);
      if (!notice) expect(first).toEqual({ state: 'signed_out', signOutDisplay: null, canRetry: false });
      await runtime.unmount();
      await runtime.mount();
      if (notice) expect(providerFrame(runtime)).toEqual({ ...w1Frame, signOutDisplay: notice });
    },
    async second(runtime) {
      await mountForAttempt(runtime);
      expect({ first, second: providerFrame(runtime) }).toEqual({
        first: { ...w1Frame, signOutDisplay: notice },
        second: { ...w1Frame, signOutDisplay: null },
      });
    },
  }, lossOptions());
});

const restartFaults = ['rejected after write', 'late write', 'mismatching read'] as const;
const restartMarkers = [['signed-out-unconfirmed-reload-v1', 'L4'], ['signed-out-reload-v1', 'L5']] as const;

test.each(restartMarkers.flatMap(([marker, notice]) => restartFaults.map(fault => [marker, notice, fault] as const)))(
  '9.1 T6 %s preserves %s across %s and restart', async (marker, notice, fault) => {
    const fixtures = createSignOutFixtures();
    fixtures.markerBytes = markerBytes(marker);
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        const rewrite = runtime.markerFile.hold('write');
        try {
          await runtime.mount();
          await rewrite.arrived;
          if (fault === 'rejected after write') rewrite.reject('after');
          if (fault === 'late write') await lossTick(runtime, 20_000);
          if (fault === 'mismatching read') {
            const read = runtime.markerFile.hold('text');
            rewrite.release();
            await read.arrived;
            fixtures.markerBytes = markerBytes(marker);
            read.release();
          }
          await lossTick(runtime);
          const failure = runtime.host.snapshot().outcome?.id;
          const failedDisplay = providerFrame(runtime);
          expect(runtime.host.snapshot().state).toBe('startFailed');
          expect(runtime.host.canAdmit()).toBe(false);
          if (fault === 'late write') {
            await runtime.ui.act(async () => { rewrite.release(); await runtime.marker.idle(); });
            expect(runtime.host.snapshot()).toMatchObject({ state: 'startFailed', outcome: { id: failure } });
          }
          if (notice === 'L4') {
            await runtime.unmount();
            await runtime.mount();
          }
          await pressWelcomeRetry(runtime);
          await lossTick(runtime);
          expect({ failedDisplay, recovered: providerFrame(runtime), admitted: runtime.host.canAdmit() })
            .toEqual({ failedDisplay: enabledV1Frame, recovered: { ...w1Frame, signOutDisplay: notice }, admitted: true });
          expect(fixtures.markerBytes).toEqual(markerBytes(neutralMarker));
        } finally { rewrite.release(); }
      },
      async second(runtime) {
        await mountForAttempt(runtime);
        expect(providerFrame(runtime)).toEqual({ ...w1Frame, signOutDisplay: null });
      },
    }, lossOptions());
  },
);

test.each(restartMarkers.flatMap(([marker, notice]) =>
  (['provider failure', 'exchange failure', 'promotion'] as const).map(next => [marker, notice, next] as const)))(
  '9.1 T6/T14 %s clears %s when sign-in reaches %s and the provider remounts', async (marker, notice, next) => {
    const fixtures = createSignOutFixtures();
    fixtures.markerBytes = markerBytes(marker);
    scriptLossAttempt(fixtures);
    if (next === 'exchange failure') {
      fixtures.server.respond('POST', lossTokenEndpoint, () => Response.json({ msg: 'fixture refusal' }, { status: 400 }));
    }
    const google = jest.fn(async () => {
      if (next === 'provider failure') throw Error('Fixture provider failed');
      return { idToken: 'fresh-fixture-token' };
    });
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        await mountForAttempt(runtime);
        const initial = providerFrame(runtime);
        await runtime.ui.act(async () => { await runtime.auth!.signIn('google'); });
        await lossTick(runtime);
        const afterward = providerFrame(runtime);
        const newerNotice = runtime.auth?.notice;
        await runtime.unmount();
        await runtime.mount();
        if (next === 'promotion') expect(runtime.host.snapshot().state).toBe('signedIn');
        expect({ initial, afterward: afterward.signOutDisplay, remount: providerFrame(runtime).signOutDisplay,
          google: google.mock.calls.length, admissions: hostCalls(runtime, 'beginAttempt') })
          .toEqual({ initial: { ...w1Frame, signOutDisplay: notice }, afterward: null, remount: null,
            google: 1, admissions: next === 'provider failure' ? 0 : 1 });
        if (next === 'exchange failure') {
          expect(newerNotice).toBe('provider_failed');
          expect(runtime.auth?.notice).toBe('provider_failed');
        }
      },
      async second() {},
    }, lossOptions({
      providerFactory: Provider => function FreshProvider(props) {
        const React = require('react') as typeof import('react');
        return React.createElement(Provider, { ...props, providers: { ...props.providers, google } });
      },
    }));
  },
);

test.each(['undefined', 'settles without successor', 'failed successor'] as const)(
  '9.1 T16/T21(h) fresh Retry is single-flight and recovers after %s', async firstResult => {
    const fixtures = createSignOutFixtures();
    fixtures.markerBytes = markerBytes('signed-out-unconfirmed-reload-v1');
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const google = jest.fn(async () => { throw Error('Fixture sign-in after recovery'); });
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        runtime.markerFile.rejectNext('text', 'before');
        await runtime.mount();
        await lossTick(runtime);
        const initial = providerFrame(runtime);
        const failureId = runtime.host.snapshot().outcome!.id;
        expect(runtime.host.snapshot().startupMarker).toBeNull();
        const retained = runtime.auth!.retry;
        if (firstResult === 'failed successor') runtime.markerFile.rejectNext('text', 'before');
        let first!: Promise<void>;
        await runtime.ui.act(async () => { first = retained(); void retained(); });
        const firstCalls = hostCalls(runtime, 'restart');
        if (firstResult === 'settles without successor') {
          expect(providerFrame(runtime).canRetry).toBe(false);
          await runtime.unmount();
          await runtime.mount();
          expect(providerFrame(runtime).canRetry).toBe(false);
          release.resolve();
        }
        await runtime.ui.act(async () => { await first; });
        const reopened = providerFrame(runtime);
        expect(runtime.host.snapshot().outcome?.id === failureId).toBe(firstResult !== 'failed successor');
        await pressWelcomeRetry(runtime);
        const recovered = providerFrame(runtime);
        await runtime.ui.act(async () => { await runtime.auth!.signIn('google'); await retained(); });
        expect({ initial, firstCalls, reopened, recovered, restart: hostCalls(runtime, 'restart'), h5: hostCalls(runtime, 'cleanup') })
          .toEqual({ initial: enabledV1Frame, firstCalls: 1, reopened: enabledV1Frame,
            recovered: { ...w1Frame, signOutDisplay: 'L4' }, restart: 2, h5: 0 });
        expect(google).toHaveBeenCalledTimes(1);
      },
      async second() {},
    }, lossOptions({
      hostFactory(createHost, deps) {
        const host = createHost(deps);
        return { ...host, restart() {
          if (++calls === 1 && firstResult !== 'failed successor') {
            return firstResult === 'undefined' ? undefined : release.promise;
          }
          return host.restart();
        } };
      },
      providerFactory: Provider => function FreshProvider(props) {
        const React = require('react') as typeof import('react');
        return React.createElement(Provider, { ...props, providers: { ...props.providers, google } });
      },
    }));
  },
);

test('9.1 T21(g) unchanged display publishes a new frame on either a run revision or cycle change', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const run = ticketModule().signOutRun;
      const subscribe = run.subscribe;
      const sample = run.getSnapshot;
      let notify: (() => void) | undefined;
      let revision = 0;
      let cycle = 0;
      const subscription = jest.spyOn(run, 'subscribe').mockImplementation(listener => {
        notify = listener;
        return subscribe(listener);
      });
      const snapshot = jest.spyOn(run, 'getSnapshot').mockImplementation(() => {
        const current = sample();
        return current && { ...current, revision: current.revision + revision, cycle: current.cycle + cycle };
      });
      const logout = runtime.transport.hold('POST', logoutEndpoint);
      try {
        await startLogoutMatrix(runtime);
        await runtime.ui.act(async () => { run.start(runtime.host.ownerHandle()!); });
        const initial = runtime.auth;
        await runtime.ui.act(async () => { revision++; notify?.(); });
        const revised = runtime.auth;
        await runtime.ui.act(async () => { cycle++; notify?.(); });
        expect({ revised: revised !== initial, cycled: runtime.auth !== revised, display: providerFrame(runtime) })
          .toEqual({ revised: true, cycled: true, display: w1Frame });
      } finally {
        logout.release(new Response(null, { status: 204 }));
        subscription.mockRestore();
        snapshot.mockRestore();
      }
    },
    async second() {},
  }, lossOptions());
});

test('9.1 T14 entry ignores a pending derivation and a retained controller after unmount', async () => {
  const fixtures = createSignOutFixtures();
  const release = Promise.withResolvers<void>();
  const held = jest.fn();
  let holdRead = false;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const owner = runtime.host.ownerHandle()!;
      const value = runtime.auth!;
      holdRead = true;
      try {
        await runtime.ui.act(async () => { void runtime.auth!.refresh(); });
        expect(held).toHaveBeenCalledTimes(1);
        expect(runtime.auth?.state).toBe('ready_to_browse');
        const active = value.signOut(owner);
        release.resolve();
        await lossTick(runtime);
        await runtime.unmount();
        expect({ active, unmounted: value.signOut(owner), begin: hostCalls(runtime, 'beginSignOut') })
          .toEqual({ active: 'ignored', unmounted: 'ignored', begin: 0 });
      } finally { release.resolve(); }
    },
    async second() {},
  }, lossOptions({
    hostFactory(createHost, deps) {
      const host = createHost(deps);
      return { ...host, async readSession(...args) {
        if (holdRead) { held(); await release.promise; }
        return host.readSession(...args);
      } };
    },
  }));
});

const rideX = '/r/E4CJREZW';
const rideY = '/r/CODE1234';
const requestLink = '/request/0b8e7d6c-5a4f-4e3d-8c2b-1a0f9e8d7c6b';
const nativeUri = (path: string) => 'tawsila:/' + path;
const linkPlatforms = ['ios', 'android'] as const;
type LinkPlatform = typeof linkPlatforms[number];

function deliverLink(fixtures: MatrixFixtures, platform: LinkPlatform, path: string) {
  const url = nativeUri(path);
  if (platform === 'android') fixtures.deliverView(url);
  else fixtures.links.events.emit('onURLReceived', { url });
}

function deliverRN(fixtures: MatrixFixtures, path: string) {
  fixtures.links.events.emit('url', { url: nativeUri(path) });
}

function settleLinks(runtime: MatrixRuntime, work: () => unknown = () => {}) {
  return runtime.ui.act(async () => {
    work();
    await jest.advanceTimersByTimeAsync(0);
  });
}

function linkOptions(platform: LinkPlatform) {
  return {
    platform,
    traceLinks: true,
    providerFactory: ((Provider) => function ProviderWithLinkSignIn(props) {
      const React = require('react') as typeof import('react');
      return React.createElement(Provider, {
        ...props, providers: { google: async () => ({ idToken: 'fresh-fixture-token' }) },
      });
    }) satisfies NonNullable<Parameters<typeof withSignOutRuntimes>[2]>['providerFactory'],
  };
}

async function browseAfterLink(runtime: MatrixRuntime) {
  await runtime.ui.act(async () => { await runtime.auth!.signIn('google'); });
  await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
  await settleLinks(runtime);
}

function seedNativeLaunch(fixtures: MatrixFixtures, platform: LinkPlatform, path: string) {
  if (platform === 'ios') fixtures.links.iosRegistry = nativeUri(path);
  else {
    fixtures.links.rnInitialURL = nativeUri(path);
    fixtures.links.expoCache = nativeUri(path);
  }
}

function linkCalls(runtime: MatrixRuntime, path: string) {
  return runtime.observations.linkSubmissions.filter(call => call.path === path);
}

function watchAcceptedLinks(runtime: MatrixRuntime) {
  // The slot observer is introduced by 11b. Keep the behavioral red ahead of
  // the existence assertion while still requiring direct slot evidence.
  const { subscribeAcceptedLink } = runtime.pendingRide as typeof runtime.pendingRide & {
    subscribeAcceptedLink?: (listener: (entry: { href: string } | null) => void) => () => void;
  };
  const hrefs: string[] = [];
  const stop = subscribeAcceptedLink?.(entry => { if (entry) hrefs.push(entry.href); });
  return { hrefs, subscribeAcceptedLink, stop };
}

test.each(linkPlatforms)('T21(i) %s warm request waits for the first stack commit, then submits without another event', async platform => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await runtime.mount();
      await runtime.ui.waitFor(() => {
        expect(runtime.auth?.state).toBe('ready_to_browse');
        expect(runtime.outstandingListeners('rn:url')).toHaveLength(1);
      });
      expect(runtime.ui.screen.queryByRole('header', { name: 'Rides' })).toBeNull();
      await settleLinks(runtime, () => deliverLink(fixtures, platform, requestLink));
      expect(linkCalls(runtime, requestLink)).toEqual([]);
      await settleLinks(runtime, runtime.releaseStack);
      expect(linkCalls(runtime, requestLink)).toEqual([{ path: requestLink, via: 'listener' }]);
    },
    async second() {},
  }, { ...linkOptions(platform), holdStack: true });
});

test.each(linkPlatforms)('T21(i) %s declines a Welcome request and never replays it on sign-in', async platform => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await mountForAttempt(runtime);
      const accepted = watchAcceptedLinks(runtime);
      try {
        await settleLinks(runtime, () => {
          deliverLink(fixtures, platform, requestLink);
          deliverRN(fixtures, requestLink);
        });
        const whileSignedOut = [...runtime.observations.linkSubmissions];
        await browseAfterLink(runtime);
        expect({ whileSignedOut, afterSignIn: runtime.observations.linkSubmissions }).toEqual({
          whileSignedOut: [], afterSignIn: [],
        });
        expect(accepted.subscribeAcceptedLink).toEqual(expect.any(Function));
        expect(accepted.hrefs).toEqual([]);
        expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
      } finally {
        accepted.stop?.();
      }
    },
    async second() {},
  }, linkOptions(platform));
});

test.each(['Welcome', 'sign-in'] as const)('T22 Android clears a request receipt held on %s at the browsing boundary', async when => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  let holdTake = true;
  let blockedTakes = 0;
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await mountForAttempt(runtime);
      const exchange = runtime.transport.hold('POST', lossTokenEndpoint);
      const beforeDelivery = blockedTakes;
      if (when === 'Welcome') await settleLinks(runtime, () => deliverLink(fixtures, 'android', requestLink));
      let signIn: Promise<void> | undefined;
      await settleLinks(runtime, () => { signIn = runtime.auth!.signIn('google'); });
      await exchange.arrived;
      if (when === 'sign-in') await settleLinks(runtime, () => deliverLink(fixtures, 'android', requestLink));
      expect(fixtures.links.androidReceipt?.uri).toBe(nativeUri(requestLink));
      await runtime.ui.act(async () => {
        exchange.release();
        await signIn;
      });
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      expect({
        receipt: fixtures.links.androidReceipt,
        clears: runtime.observations.nativeLinks.filter(event => event === 'android:clear'),
        blockedTakes: blockedTakes - beforeDelivery,
      }).toEqual({ receipt: null, clears: ['android:clear'], blockedTakes: 1 });
      holdTake = false;
      await settleLinks(runtime, () => fixtures.links.events.emit('onReceiptAvailable'));
      expect(linkCalls(runtime, requestLink)).toEqual([]);
    },
    async second() {},
  }, {
    ...linkOptions('android'),
    linkIntake: sources => ({
      ...sources, androidLinking: {
        ...sources.androidLinking,
        take() {
          if (!holdTake) return sources.androidLinking.take();
          blockedTakes += 1;
          return null;
        },
      },
    }),
  });
});

test.each(linkPlatforms)('T22 %s warm request after the stack settles submits once without another event', async platform => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await settleLinks(runtime, () => deliverLink(fixtures, platform, requestLink));
      expect(linkCalls(runtime, requestLink)).toEqual([{ path: requestLink, via: 'listener' }]);
    },
    async second() {},
  }, linkOptions(platform));
});

test.each(linkPlatforms)('T22 %s one shared delivery has exactly one Router submission across the browsing commit (GT10)', async platform => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await mountForAttempt(runtime);
      await settleLinks(runtime, () => deliverLink(fixtures, platform, rideY));
      const whileSignedOut = linkCalls(runtime, rideY);
      await browseAfterLink(runtime);
      expect({ whileSignedOut, submissions: linkCalls(runtime, rideY) }).toEqual({
        whileSignedOut: [], submissions: [{ path: rideY, via: 'replace' }],
      });
    },
    async second() {},
  }, linkOptions(platform));
});

test.each(['sign-out tap', 'owner loss'] as const)('PG15 accepted request cannot submit after %s', async cutoff => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      const owner = runtime.host.ownerHandle()!;
      const accepted = watchAcceptedLinks(runtime);
      try {
        await settleLinks(runtime, () => deliverLink(fixtures, 'android', requestLink));
        const tookReceipt = fixtures.links.androidReceipt === null;
        if (cutoff === 'owner loss') fixtures.rawStore.delete(signOutSessionKey);
        await runtime.ui.act(async () => {
          if (cutoff === 'sign-out tap') expect(tapSignOut(runtime)).toBe('started');
          else await expect(runtime.host.endSession(owner)).resolves.toBe('ended');
          runtime.releaseStack();
        });
        expect({ tookReceipt, submissions: linkCalls(runtime, requestLink) }).toEqual({
          tookReceipt: true, submissions: [],
        });
        expect(accepted.subscribeAcceptedLink).toEqual(expect.any(Function));
        expect(accepted.hrefs).toEqual([requestLink]);
      } finally {
        accepted.stop?.();
      }
    },
    async second() {},
  }, { ...linkOptions('android'), holdStack: true });
});

test('PG15 cut-off invalidates a retained request before navigator readiness returns', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const { navigationRef } = require('expo-router/build/global-state/navigationRef') as
        typeof import('expo-router/build/global-state/navigationRef');
      const intake: Partial<typeof runtime.pendingRide> = runtime.pendingRide;
      const readiness = jest.spyOn(navigationRef, 'isReady').mockReturnValue(false);
      try {
        await settleLinks(runtime, () => deliverLink(fixtures, 'ios', requestLink));
        expect(intake.getLinkDrainSnapshot?.().entry?.href).toBe(requestLink);
        await settleLinks(runtime, intake.closeSharedRideIntake);
        expect(intake.getLinkDrainSnapshot?.().entry).toBeNull();
      } finally {
        readiness.mockRestore();
      }
      // Re-present the retained href at the drain boundary to exercise its own
      // closed-intake check independently of the slot clear at cut-off.
      await settleLinks(runtime, () => intake.retainAcceptedLink?.(requestLink));
      expect(linkCalls(runtime, requestLink)).toEqual([]);
    },
    async second() {},
  }, linkOptions('ios'));
});

test('GT11 a committed stack retains a warm request while the navigation ref is unready', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      const { navigationRef } = require('expo-router/build/global-state/navigationRef') as
        typeof import('expo-router/build/global-state/navigationRef');
      const intake: Partial<typeof runtime.pendingRide> = runtime.pendingRide;
      const readiness = jest.spyOn(navigationRef, 'isReady').mockReturnValue(false);
      try {
        await settleLinks(runtime, () => deliverLink(fixtures, 'ios', requestLink));
        expect({
          retained: intake.getLinkDrainSnapshot?.().entry?.href,
          submissions: linkCalls(runtime, requestLink),
        }).toEqual({ retained: requestLink, submissions: [] });
      } finally {
        readiness.mockRestore();
      }
    },
    async second() {},
  }, linkOptions('ios'));
});

test('PG33 a VIEW after outgoing clear survives to exactly one take in fresh JS', async () => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  let outgoingTakes = 0;
  let deliveryId: string | undefined;
  const taken: string[] = [];
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      await settleLinks(runtime, () => tapSignOut(runtime));
      await runtime.ui.waitFor(() => expect(runtime.observations.reloadReasons).toEqual(['signout']));
      expect(runtime.observations.nativeLinks.at(-1)).toBe('android:clear');
      const before = runtime.observations.nativeLinks.length;
      await settleLinks(runtime, () => { deliveryId = fixtures.deliverView(nativeUri(rideY))?.deliveryId; });
      outgoingTakes = runtime.observations.nativeLinks.slice(before).filter(event => event === 'android:take').length;
    },
    async second(runtime) {
      await mountForAttempt(runtime);
      expect({ outgoingTakes, taken, remainingReceipt: fixtures.links.androidReceipt }).toEqual({
        outgoingTakes: 0, taken: [deliveryId], remainingReceipt: null,
      });
      await browseAfterLink(runtime);
      expect(linkCalls(runtime, rideY)).toEqual([{ path: rideY, via: 'replace' }]);
    },
  }, {
    ...linkOptions('android'),
    linkIntake: sources => ({
      ...sources, androidLinking: { ...sources.androidLinking, take() {
        const receipt = sources.androidLinking.take();
        if (receipt) taken.push(receipt.deliveryId);
        return receipt;
      } },
    }),
  });
});

test('T22 iOS request retained before Router listener registration submits once on registration', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      expect(runtime.outstandingListeners('rn:url')).toHaveLength(0);
      await settleLinks(runtime, () => deliverLink(fixtures, 'ios', requestLink));
      expect(linkCalls(runtime, requestLink)).toEqual([]);
      await settleLinks(runtime, runtime.releaseLinkListener);
      expect(linkCalls(runtime, requestLink)).toEqual([{ path: requestLink, via: 'listener' }]);
    },
    async second() {},
  }, { ...linkOptions('ios'), holdLinkListener: true });
});

test.each(linkPlatforms.flatMap(platform =>
  (['normal', 'final rejects', 'final times out then rejects'] as const).map(fault => [platform, fault] as const)))(
  'T8 %s reload (%s) discards old X and still accepts a fresh warm ride',
  async (platform, fault) => {
    const fixtures = createSignOutFixtures();
    scriptLossAttempt(fixtures);
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        await startLogoutMatrix(runtime);
        seedNativeLaunch(fixtures, platform, rideX);
        if (platform === 'android') fixtures.deliverView(nativeUri(rideX));
        if (fault === 'normal') {
          await settleLinks(runtime, () => tapSignOut(runtime));
        } else {
          const sdk = runtime.transport.hold('POST', logoutEndpoint);
          await settleLinks(runtime, () => tapSignOut(runtime));
          const final = runtime.markerFile.hold('write');
          await settleLinks(runtime, () => sdk.release(new Response(null, { status: 500 })));
          expect(runtime.observations.file.filter(op => op.op === 'write').at(-1)?.value)
            .toBe('signed-out-unconfirmed-reload-v1');
          if (fault === 'final times out then rejects') await lossTick(runtime, 2_001);
          expect(runtime.observations.reloads).toEqual([]);
          await settleLinks(runtime, () => final.reject('before'));
        }
        await runtime.ui.waitFor(() => expect(runtime.observations.reloadReasons).toEqual(['signout']));
        if (platform === 'android') seedNativeLaunch(fixtures, platform, rideX);
      },
      async second(runtime) {
        await mountForAttempt(runtime);
        const old = {
          initial: runtime.observations.initialRoutes,
          queued: runtime.pendingRide.takePendingSharedRide(),
          submissions: linkCalls(runtime, rideX),
        };
        if (fault !== 'normal') expect(runtime.ui.screen.queryByLabelText(noConfirmation)).toBeTruthy();
        await settleLinks(runtime, () => deliverLink(fixtures, platform, rideY));
        await browseAfterLink(runtime);
        expect({ old, fresh: linkCalls(runtime, rideY) }).toEqual({
          old: { initial: ['/'], queued: null, submissions: [] },
          fresh: [{ path: rideY, via: 'replace' }],
        });
      },
    }, linkOptions(platform));
  },
);

test.each(['matching twice before commit', 'matching after commit', 'different before matching', 'warm before initial callback'] as const)(
  'T8 iOS registry and native event provenance: %s',
  async timing => {
    const fixtures = createSignOutFixtures();
    seedNativeLaunch(fixtures, 'ios', rideX);
    const afterCommit = timing === 'matching after commit';
    const beforeInitial = timing === 'warm before initial callback';
    const different = timing === 'different before matching';
    await withSignOutRuntimes(fixtures, {
      async first(runtime) {
        const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
        const marker = runtime.markerFile.hold('text');
        fixtures.markerBytes = new TextEncoder().encode('signed-out-reload-v1');
        try {
          await runtime.mount();
          if (afterCommit) expect(runtime.committedStackRoute()).toMatch(/^\(onboarding\)/);
          let firstMatch: number | undefined;
          if (!beforeInitial) {
            if (different) await settleLinks(runtime, () => deliverLink(fixtures, 'ios', rideY));
            await settleLinks(runtime, () => deliverLink(fixtures, 'ios', rideX));
            firstMatch = store.mock.calls.length;
            if (!afterCommit && !different) await settleLinks(runtime, () => deliverLink(fixtures, 'ios', rideX));
          }
          expect({
            initial: runtime.observations.initialRoutes,
            firstMatch,
            queuedCodes: store.mock.calls.map(([code]) => code),
            pending: runtime.pendingRide.takePendingSharedRide(),
            submissions: runtime.observations.linkSubmissions,
          }).toEqual({
            initial: [beforeInitial ? rideY : rideX],
            firstMatch: beforeInitial ? undefined : afterCommit || different ? 2 : 1,
            queuedCodes: beforeInitial ? [rideY.slice(3)] : different ? [rideX.slice(3), rideY.slice(3)] : [rideX.slice(3), rideX.slice(3)],
            pending: (beforeInitial || different ? rideY : rideX).slice(3),
            submissions: [],
          });
        } finally {
          marker.release();
          await settleLinks(runtime, runtime.releaseStack);
        }
      },
      async second() {},
    }, {
      ...linkOptions('ios'),
      holdStack: !afterCommit,
      beforeInitialRedirect: beforeInitial ? () => deliverLink(fixtures, 'ios', rideY) : undefined,
    });
  },
);

test.each([
  ['signed-out-reload-v1', rideX, true],
  ['signed-out-unconfirmed-reload-v1', rideY, true],
  ['signed-out-reload-v1', rideY, false],
] as const)('T8 cold launch with %s, ride %s and surviving session=%s', async (suffix, path, session) => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  let oldDelivery: ReturnType<typeof fixtures.deliverView>;
  const freshTaken: string[] = [];
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      if (session) await runtime.seedSignedIn();
      oldDelivery = fixtures.deliverView(nativeUri(rideX));
      fixtures.markerBytes = new TextEncoder().encode(suffix);
    },
    async second(runtime) {
      // Process death drops the process-local receipt and both launch URL caches.
      fixtures.links.androidReceipt = null;
      fixtures.links.rnInitialURL = null;
      fixtures.links.expoCache = null;
      const delivery = fixtures.deliverView(nativeUri(path));
      expect(delivery?.deliveryId).not.toBe(oldDelivery?.deliveryId);
      const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
      await mountForAttempt(runtime);
      await browseAfterLink(runtime);
      expect({
        initial: runtime.observations.initialRoutes,
        takes: freshTaken,
        queued: store.mock.calls.map(([code]) => code),
        opened: runtime.currentRoute()?.params,
      }).toEqual({
        initial: [path], takes: [delivery?.deliveryId], queued: [path.slice(3)],
        opened: expect.objectContaining({ code: path.slice(3) }),
      });
    },
  }, {
    ...linkOptions('android'),
    linkIntake: sources => ({
      ...sources, androidLinking: { ...sources.androidLinking, take() {
        const receipt = sources.androidLinking.take();
        if (receipt) freshTaken.push(receipt.deliveryId);
        return receipt;
      } },
    }),
  });
});

test('T8 Android history launch and two identical VIEWs produce two distinct one-use receipts', async () => {
  const fixtures = createSignOutFixtures();
  seedNativeLaunch(fixtures, 'android', rideY);
  fixtures.deliverView(nativeUri(rideY), 'history');
  const taken: string[] = [];
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await runtime.seedSignedIn();
      await runtime.mount();
      await runtime.ui.waitFor(() => expect(runtime.auth?.state).toBe('ready_to_browse'));
      const restored = {
        initial: runtime.observations.initialRoutes,
        receipt: fixtures.links.androidReceipt,
        taken: [...taken],
        submissions: linkCalls(runtime, rideY),
      };
      const ids: (string | undefined)[] = [];
      for (let delivery = 0; delivery < 2; delivery += 1) {
        await settleLinks(runtime, () => { ids.push(fixtures.deliverView(nativeUri(rideY))?.deliveryId); });
        await settleLinks(runtime, () => fixtures.links.events.emit('onReceiptAvailable'));
      }
      expect(new Set(ids).size).toBe(2);
      expect({ restored, taken, submissions: linkCalls(runtime, rideY) }).toEqual({
        restored: { initial: ['/'], receipt: null, taken: [], submissions: [] },
        taken: ids, submissions: [{ path: rideY, via: 'listener' }, { path: rideY, via: 'listener' }],
      });
    },
    async second() {},
  }, {
    ...linkOptions('android'),
    linkIntake: sources => ({
      ...sources, androidLinking: { ...sources.androidLinking, take() {
        const receipt = sources.androidLinking.take();
        if (receipt) taken.push(receipt.deliveryId);
        return receipt;
      } },
    }),
  });
});

test.each([
  ['ios', 'throw'],
  ['android', 'throw'],
  ['ios', 'missing method (S2-17)'],
] as const)('T8 %s old warm callbacks stay inert through clear %s and retry', async (platform, fault) => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  let failClear = false;
  let restoreClear: (() => void) | undefined;
  const clear = (work: () => void) => {
    if (failClear) throw Error('Fixture native clear refused');
    work();
  };
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      await startLogoutMatrix(runtime);
      failClear = true;
      if (fault !== 'throw') {
        const linking = require('expo-linking') as typeof import('expo-linking');
        expect(() => linking.clearInitialURL()).not.toThrow();
      }
      await settleLinks(runtime, () => tapSignOut(runtime));
      await lossTick(runtime, 15_000);
      expect(runtime.observations.reloadReasons).toEqual([]);
      const retry = runtime.ui.screen.getByRole('button', { name: 'Try again' });
      expect(retry.props.accessibilityState.disabled).toBe(false);
      await settleLinks(runtime, () => {
        deliverLink(fixtures, platform, rideX);
        deliverRN(fixtures, rideX);
      });
      const oldSubmissions = linkCalls(runtime, rideX);
      failClear = false;
      restoreClear?.();
      await runtime.ui.fireEvent.press(retry);
      await runtime.ui.waitFor(() => expect(runtime.observations.reloadReasons).toEqual(['signout']));
      expect(oldSubmissions).toEqual([]);
      expect(runtime.pendingRide.takePendingSharedRide()).toBeNull();
    },
    async second(runtime) {
      await mountForAttempt(runtime);
      await settleLinks(runtime, () => deliverLink(fixtures, platform, rideY));
      await browseAfterLink(runtime);
      expect(linkCalls(runtime, rideY)).toEqual([{ path: rideY, via: 'replace' }]);
    },
  }, {
    ...linkOptions(platform),
    linkIntake(sources) {
      const { clearInitialURL, ...methods } = sources.expoLinking;
      const expoLinking: typeof methods & { clearInitialURL?: () => void } = methods;
      restoreClear = () => { expoLinking.clearInitialURL = () => clear(clearInitialURL); };
      if (fault === 'throw') restoreClear();
      return {
        ...sources,
        expoLinking,
        androidLinking: { ...sources.androidLinking, clear: () => clear(sources.androidLinking.clear) },
      };
    },
  });
});

test('S2-17 clearNativeRideDelivery throws when ExpoLinking.clearInitialURL is unavailable', async () => {
  const fixtures = createSignOutFixtures();
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      expect(() => runtime.pendingRide.clearNativeRideDelivery())
        .toThrow('ExpoLinking.clearInitialURL is unavailable');
    },
    async second() {},
  }, {
    ...linkOptions('ios'),
    linkIntake({ expoLinking: { clearInitialURL: _clearInitialURL, ...expoLinking }, ...sources }) {
      return { ...sources, expoLinking };
    },
  });
});

test.each(['root', 'stale RN and Expo X'] as const)('T8 Android selects receipt Y with %s as the raw initial input', async raw => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  if (raw !== 'root') seedNativeLaunch(fixtures, 'android', rideX);
  fixtures.deliverView(nativeUri(rideY));
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
      await mountForAttempt(runtime);
      await settleLinks(runtime, () => deliverRN(fixtures, rideX));
      const before = {
        initial: runtime.observations.initialRoutes,
        queued: store.mock.calls.map(([code]) => code),
        submissions: [...runtime.observations.linkSubmissions],
      };
      await browseAfterLink(runtime);
      expect({ before, opened: runtime.currentRoute()?.params }).toEqual({
        before: { initial: [rideY], queued: [rideY.slice(3)], submissions: [] },
        opened: expect.objectContaining({ code: rideY.slice(3) }),
      });
    },
    async second() {},
  }, linkOptions('android'));
});

test('PG13 Android takes across the listener-registration gap and on events, preserving the PG14 unrelated path', async () => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
      await mountForAttempt(runtime);
      const beforeRegistration = runtime.observations.nativeLinks.slice();
      await settleLinks(runtime, () => deliverLink(fixtures, 'android', rideY));
      await settleLinks(runtime, runtime.releaseLinkListener);
      const registration = runtime.observations.nativeLinks.slice(beforeRegistration.length);
      await settleLinks(runtime, () => deliverRN(fixtures, rideX));
      const gap = store.mock.calls.map(([code]) => code);
      await browseAfterLink(runtime);
      await settleLinks(runtime, () => deliverLink(fixtures, 'android', requestLink));
      await settleLinks(runtime, () => deliverRN(fixtures, '/profile'));
      expect({
        initialTakes: beforeRegistration.filter(event => event === 'android:take'),
        registrationTakes: registration.filter(event => event === 'android:take'),
        gap, queuedRide: linkCalls(runtime, rideY), warmRequest: linkCalls(runtime, requestLink),
        unrelated: linkCalls(runtime, '/'),
      }).toEqual({
        initialTakes: ['android:take'], registrationTakes: ['android:take'],
        gap: [rideY.slice(3)], queuedRide: [{ path: rideY, via: 'replace' }],
        warmRequest: [{ path: requestLink, via: 'listener' }], unrelated: [{ path: '/', via: 'listener' }],
      });
    },
    async second() {},
  }, { ...linkOptions('android'), holdLinkListener: true });
});

test('T8 Android validates receipts and expires a queued shared ride before sign-in', async () => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
      await mountForAttempt(runtime);
      for (const path of ['/r/short', '/request/not-a-uuid', `${requestLink}?source=native`, rideY]) {
        await settleLinks(runtime, () => deliverLink(fixtures, 'android', path));
      }
      expect({ queued: store.mock.calls.map(([code]) => code), submitted: runtime.observations.linkSubmissions }).toEqual({
        queued: [rideY.slice(3)], submitted: [],
      });
      await lossTick(runtime, 30 * 60_000);
      await browseAfterLink(runtime);
      expect(linkCalls(runtime, rideY)).toEqual([]);
      const ride = '/ride/6f1c2b0e-3d4a-4c8e-9b7a-1e2f3a4b5c6d';
      for (const path of [requestLink, `${ride}/request`, `${ride}/requests`]) {
        await settleLinks(runtime, () => deliverLink(fixtures, 'android', path));
        expect(linkCalls(runtime, path)).toEqual([{ path, via: 'listener' }]);
      }
    },
    async second() {},
  }, linkOptions('android'));
});

test.each([rideX, rideY])('T8 Android consumes fresh %s before the marker read and resumes once', async path => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  fixtures.markerBytes = new TextEncoder().encode('signed-out-reload-v1');
  seedNativeLaunch(fixtures, 'android', rideX);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      const marker = runtime.markerFile.hold('text');
      const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
      try {
        const transport = globalThis.fetch;
        try {
          await runtime.mount();
        } finally {
          globalThis.fetch = transport;
        }
        await settleLinks(runtime, () => deliverLink(fixtures, 'android', path));
        await settleLinks(runtime, runtime.releaseLinkListener);
        await settleLinks(runtime, () => deliverRN(fixtures, rideX));
        expect({
          initial: runtime.observations.initialRoutes,
          remainingReceipt: fixtures.links.androidReceipt,
          queueWrites: store.mock.calls.map(([code]) => code),
          submissions: runtime.observations.linkSubmissions,
        }).toEqual({
          initial: ['/'], remainingReceipt: null, queueWrites: [path.slice(3)], submissions: [],
        });
      } finally {
        marker.release();
        await settleLinks(runtime);
      }
      await runtime.ui.waitFor(() => expect(runtime.host.canAdmit()).toBe(true));
      await browseAfterLink(runtime);
      expect(linkCalls(runtime, path)).toEqual([{ path, via: 'replace' }]);
    },
    async second() {},
  }, { ...linkOptions('android'), holdLinkListener: true });
});

test.each([
  ['signed-out-reload-v1', rideX, true],
  ['signed-out-unconfirmed-reload-v1', rideY, true],
  ['signed-out-reload-v1', rideY, false],
] as const)('T8 iOS cold launch with %s, ride %s and surviving session=%s still accepts a new tap', async (suffix, path, session) => {
  const fixtures = createSignOutFixtures();
  scriptLossAttempt(fixtures);
  await withSignOutRuntimes(fixtures, {
    async first(runtime) {
      if (session) await runtime.seedSignedIn();
      seedNativeLaunch(fixtures, 'ios', rideX);
      fixtures.markerBytes = new TextEncoder().encode(suffix);
    },
    async second(runtime) {
      seedNativeLaunch(fixtures, 'ios', path);
      const store = jest.spyOn(runtime.pendingRide, 'storePendingSharedRide');
      await mountForAttempt(runtime);
      await browseAfterLink(runtime);
      expect({
        initial: runtime.observations.initialRoutes,
        queued: store.mock.calls.map(([code]) => code),
        opened: runtime.currentRoute()?.params,
      }).toEqual({
        initial: [path], queued: [path.slice(3)], opened: expect.objectContaining({ code: path.slice(3) }),
      });
      const before = linkCalls(runtime, path).length;
      await settleLinks(runtime, () => deliverLink(fixtures, 'ios', path));
      expect(linkCalls(runtime, path).slice(before)).toEqual([{ path, via: 'listener' }]);
    },
  }, linkOptions('ios'));
});
