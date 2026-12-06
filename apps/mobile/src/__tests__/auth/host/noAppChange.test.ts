import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import ts from 'typescript';
import { createInstallGuard, type MarkerFile } from '../../../features/auth/installGuard';
import { assertNoOpenHolds, createFileDouble } from './harness';

type HostImport = { file: string; specifier: string; target: string };
type GuardViolation = { kind: 'statement' | 'reference'; text: string };

const sourceRoot = resolve(__dirname, '../../..');
const hostRoot = join(sourceRoot, 'features/auth/host');
const guardPath = join(sourceRoot, 'features/auth/installGuard.ts');
const relativeHost = '../../../../features/auth/host';
const documentPath = 'document';
const markerTypes = new Set(['MarkerFile', 'Classification', 'MarkerWriteError', 'Marker']);
const privateMarkerHelpers = new Set(['knownFromValue', 'markerWriteError']);
const existingGuardNames = new Set(['installGuard', 'createInstallGuard']);

function fixture(name: string): string {
  return join(__dirname, 'fixtures', `${name}.fixture.ts`);
}

function walkAst(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, child => walkAst(child, visit));
}

function moduleSpecifier(node: ts.Node): string | undefined {
  let specifier: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    specifier = node.moduleSpecifier;
  } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    specifier = node.moduleReference.expression;
  } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    specifier = node.argument.literal;
  } else if (ts.isCallExpression(node)) {
    const { expression } = node;
    const argument = node.arguments[0];
    if (expression.kind === ts.SyntaxKind.ImportKeyword) {
      return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
    }
    if (ts.isIdentifier(expression) && expression.text === 'require') {
      specifier = argument;
    }
  }
  return specifier && ts.isStringLiteral(specifier) ? specifier.text : undefined;
}

function readCompilerOptions(mobileRoot: string): ts.CompilerOptions {
  const configPath = join(mobileRoot, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));

  const { options, errors } = ts.parseJsonConfigFileContent(config, ts.sys, mobileRoot, undefined, configPath);
  if (errors.length > 0) {
    throw new Error(errors.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')).join('\n'));
  }
  return options;
}

function findHostImports(files: readonly string[]): HostImport[] {
  const mobileRoot = resolve(sourceRoot, '..');
  const options = readCompilerOptions(mobileRoot);
  const canonicalName = (file: string) => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase();
  const cache = ts.createModuleResolutionCache(mobileRoot, canonicalName, options);
  const hostPrefix = canonicalName(hostRoot + sep);
  const reports: HostImport[] = [];

  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    walkAst(source, node => {
      const specifier = moduleSpecifier(node);
      if (specifier === undefined) return;

      const { resolvedModule } = ts.resolveModuleName(specifier, file, options, ts.sys, cache);
      if (!resolvedModule) return;

      const target = resolve(mobileRoot, resolvedModule.resolvedFileName);
      if (canonicalName(target).startsWith(hostPrefix)) reports.push({ file, specifier, target });
    });
  }
  return reports;
}

function isExportOnly(modifiers: readonly ts.ModifierLike[] | undefined): boolean {
  return modifiers?.length === 1 && modifiers[0].kind === ts.SyntaxKind.ExportKeyword;
}

function isLazyMarkerExport(statement: ts.VariableStatement): boolean {
  const { declarationList, modifiers } = statement;
  const [declaration] = declarationList.declarations;
  if (!isExportOnly(modifiers)
    || (declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const
    || declarationList.declarations.length !== 1
    || !ts.isIdentifier(declaration.name)
    || declaration.name.text !== 'marker') return false;

  const { initializer } = declaration;
  if (!initializer || !ts.isCallExpression(initializer)
    || !ts.isIdentifier(initializer.expression) || initializer.expression.text !== 'createMarker'
    || initializer.arguments.length !== 1) return false;

  const [getFile] = initializer.arguments;
  return ts.isArrowFunction(getFile) && getFile.parameters.length === 0
    && getFile.modifiers?.length === 1 && getFile.modifiers[0].kind === ts.SyntaxKind.AsyncKeyword;
}

function isAllowedMarkerStatement(statement: ts.Statement): boolean {
  if (ts.isImportDeclaration(statement)) {
    const { importClause } = statement;
    const bindings = importClause?.namedBindings;
    return !!bindings && !importClause.name && ts.isNamedImports(bindings) && bindings.elements.length > 0
      && bindings.elements.every(element => (importClause.isTypeOnly || element.isTypeOnly)
        && (element.propertyName ?? element.name).text === 'MarkerFile');
  }
  if (ts.isTypeAliasDeclaration(statement)) {
    return markerTypes.has(statement.name.text) && (!statement.modifiers || isExportOnly(statement.modifiers));
  }
  if (ts.isFunctionDeclaration(statement) && statement.name && statement.body && !statement.asteriskToken) {
    const name = statement.name.text;
    if (name === 'createMarker') return isExportOnly(statement.modifiers);
    return privateMarkerHelpers.has(name) && !statement.modifiers;
  }
  return ts.isVariableStatement(statement) && isLazyMarkerExport(statement);
}

function findGuardSuffixViolations(text: string): GuardViolation[] {
  const suffix = text.split(/\r?\n/).slice(19).join('\n');
  const source = ts.createSourceFile(guardPath, suffix, ts.ScriptTarget.Latest, true);
  const violations: GuardViolation[] = [];

  for (const statement of source.statements) {
    if (!isAllowedMarkerStatement(statement)) {
      violations.push({ kind: 'statement', text: statement.getText(source) });
    }
  }
  walkAst(source, node => {
    if (ts.isIdentifier(node) && existingGuardNames.has(node.text)) {
      violations.push({ kind: 'reference', text: node.text });
    }
  });
  return violations;
}

function appendFixture(source: string, name: string): string {
  return `${source}\n${readFileSync(fixture(name), 'utf8')}`;
}

async function withInstallGuard(
  constructFile: (directory: string, name: string) => MarkerFile,
  run: (guard: typeof import('../../../features/auth/installGuard').installGuard) => Promise<void>,
): Promise<void> {
  try {
    await jest.isolateModulesAsync(async () => {
      jest.doMock('expo-file-system', () => ({ File: constructFile, Paths: { document: documentPath } }));
      const { installGuard } = await import('../../../features/auth/installGuard');
      await run(installGuard);
    });
  } finally {
    jest.dontMock('expo-file-system');
  }
}

describe('noAppChange', () => {
  afterEach(assertNoOpenHolds);

  it.each([
    ['T14_sideEffect', 'sideEffect', relativeHost],
    ['T14_named', 'named', relativeHost],
    ['T14_typeOnly', 'typeOnly', relativeHost],
    ['T14_importType', 'importType', relativeHost],
    ['T14_importEquals', 'importEquals', relativeHost],
    ['T14_reexport', 'reexport', relativeHost],
    ['T14_reexportAll', 'reexportAll', relativeHost],
    ['T14_nsReexport', 'nsReexport', relativeHost],
    ['T14_dynamic', 'dynamic', relativeHost],
    ['T14_require', 'require', relativeHost],
    ['T14_alias', 'alias', '@/features/auth/host'],
  ])('%s', (_id, fixtureName, specifier) => {
    const file = fixture(fixtureName);
    expect(findHostImports([file])).toEqual([{ file, specifier, target: join(hostRoot, 'index.ts') }]);
  });

  it('T14_clean', () => {
    const knownBad = fixture('sideEffect');
    expect(findHostImports([fixture('clean')])).toEqual([]);
    expect(findHostImports([knownBad])).toEqual([
      { file: knownBad, specifier: relativeHost, target: join(hostRoot, 'index.ts') },
    ]);
  });

  it('T14_appTree', () => {
    const appFiles = ts.sys.readDirectory(sourceRoot, ['.ts', '.tsx'], ['__tests__', 'features/auth/host']);
    const knownBad = fixture('alias');
    expect(findHostImports(appFiles)).toEqual([]);
    expect(findHostImports([...appFiles, knownBad])).toEqual([
      { file: knownBad, specifier: '@/features/auth/host', target: join(hostRoot, 'index.ts') },
    ]);
  });

  it.each<[string, (text: string) => string, GuardViolation['kind'], string]>([
    ['PG31_guardOverride', text => appendFixture(text, 'guardOverride'), 'reference', 'installGuard'],
    ['PG36_guardAliasOverride', text => appendFixture(text, 'guardAliasOverride'), 'reference', 'installGuard'],
    ['PG37_unlistedFunction', text => `${text}\nfunction extraMarkerHelper() {}`, 'statement', 'function extraMarkerHelper() {}'],
    ['PG37_exportedHelper', text => text.replace('function knownFromValue(', 'export function knownFromValue('),
      'statement', 'export function knownFromValue('],
    ['PG37_helperReference', text => text.replace('function knownFromValue(value: string) {',
      '$&\n  const g = installGuard;\n  g.isFreshInstall = async () => false;'), 'reference', 'installGuard'],
  ])('%s', (_id, edit, kind, expected) => {
    const source = readFileSync(guardPath, 'utf8');
    expect(findGuardSuffixViolations(source)).toEqual([]);
    expect(findGuardSuffixViolations(edit(source))).toContainEqual({ kind, text: expect.stringContaining(expected) });
  });

  it('PG31_factoryReads', async () => {
    const read = jest.fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('verified-v1')
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('read failed'));
    const guard = createInstallGuard({ read, write: async () => {} });

    await expect(guard.isFreshInstall()).resolves.toBe(false);
    await expect(guard.isFreshInstall()).resolves.toBe(true);
    await expect(guard.isFreshInstall()).resolves.toBe(true);
  });

  it('PG31_factoryWrites', async () => {
    const writeError = new Error('write failed');
    const write = jest.fn<(value: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(writeError);
    const guard = createInstallGuard({ read: async () => null, write });

    await expect(guard.markVerified()).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith('verified-v1');
    await expect(guard.markVerified()).rejects.toBe(writeError);
  });

  it('PG31_singletonReads', async () => {
    const missing = createFileDouble(null);
    const verified = createFileDouble('verified-v1');
    const signedOut = createFileDouble('signed-out-v1');
    const unreadable = createFileDouble('verified-v1');
    unreadable.failText(1);
    const constructFile = jest.fn<(directory: string, name: string) => MarkerFile>()
      .mockReturnValueOnce(await missing.getFile())
      .mockReturnValueOnce(await verified.getFile())
      .mockReturnValueOnce(await signedOut.getFile())
      .mockReturnValueOnce(await unreadable.getFile());

    await withInstallGuard(constructFile, async guard => {
      await expect(guard.isFreshInstall()).resolves.toBe(true);
      expect(missing.calls.text).toBe(0);
      await expect(guard.isFreshInstall()).resolves.toBe(false);
      expect(verified.calls.text).toBe(1);
      await expect(guard.isFreshInstall()).resolves.toBe(true);
      expect(signedOut.calls.text).toBe(1);
      await expect(guard.isFreshInstall()).resolves.toBe(true);
      expect(unreadable.calls.text).toBe(1);
    });
  });

  it('PG31_singletonWrite', async () => {
    const file = await createFileDouble(null).getFile();
    const write = jest.spyOn(file, 'write');
    const constructFile = jest.fn<(directory: string, name: string) => MarkerFile>(() => file);

    await withInstallGuard(constructFile, async guard => {
      await expect(guard.markVerified()).resolves.toBeUndefined();
      expect(constructFile).toHaveBeenCalledTimes(1);
      expect(constructFile).toHaveBeenCalledWith(documentPath, 'install-session-guard');
      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith('verified-v1');
    });
  });
});
