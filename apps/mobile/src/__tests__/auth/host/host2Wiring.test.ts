import { readFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import ts from 'typescript';

type HostImport = { file: string; specifier: string; target: string };
type ModuleImport = { specifier: string; target: string; isReexport: boolean };

const sourceRoot = resolve(__dirname, '../../..');
const hostRoot = join(sourceRoot, 'features/auth/host');
const hostEntry = join(hostRoot, 'index.ts');
const supabaseEntry = join(sourceRoot, 'lib/supabase.ts');
const jsFixture = join(__dirname, 'fixtures/host2JsImport.fixture.js');
const aliasImport = { file: jsFixture, specifier: '@/features/auth/host', target: hostEntry };
const reexportImport = { file: jsFixture, specifier: './reexport.fixture', target: hostEntry };
const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];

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
    if (expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(expression) && expression.text === 'require')) {
      specifier = node.arguments[0];
    }
  }
  return specifier && ts.isStringLiteralLike(specifier) ? specifier.text : undefined;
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

function isAllowedHostImport(file: string, { specifier, target }: ModuleImport): boolean {
  return file === supabaseEntry && specifier === '../features/auth/host' && target === hostEntry;
}

function findHostImports(
  files: readonly string[],
  readSource = (file: string) => readFileSync(file, 'utf8'),
): HostImport[] {
  const mobileRoot = resolve(sourceRoot, '..');
  const options = readCompilerOptions(mobileRoot);
  const canonicalName = (file: string) => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase();
  const resolutionCache = ts.createModuleResolutionCache(mobileRoot, canonicalName, options);
  const hostPrefix = canonicalName(hostRoot + sep);
  const importsByFile = new Map<string, ModuleImport[]>();

  function resolveImports(file: string): readonly ModuleImport[] {
    if (!sourceExtensions.includes(extname(file))) return [];
    const key = canonicalName(file);
    const cached = importsByFile.get(key);
    if (cached) return cached;

    const imports: ModuleImport[] = [];
    const source = ts.createSourceFile(file, readSource(file), ts.ScriptTarget.Latest, true);
    walkAst(source, node => {
      const specifier = moduleSpecifier(node);
      if (specifier === undefined) return;

      const { resolvedModule } = ts.resolveModuleName(specifier, file, options, ts.sys, resolutionCache);
      if (resolvedModule) {
        imports.push({
          specifier,
          target: resolve(mobileRoot, resolvedModule.resolvedFileName),
          isReexport: ts.isExportDeclaration(node),
        });
      }
    });
    importsByFile.set(key, imports);
    return imports;
  }

  function findHostTarget(file: string, visited: Set<string>): string | undefined {
    const key = canonicalName(file);
    if (key.startsWith(hostPrefix)) return file;
    if (visited.has(key)) return undefined;
    visited.add(key);

    for (const entry of resolveImports(file)) {
      if (!entry.isReexport || isAllowedHostImport(file, entry)) continue;
      const hostTarget = findHostTarget(entry.target, visited);
      if (hostTarget !== undefined) return hostTarget;
    }
    return undefined;
  }

  const reports: HostImport[] = [];
  for (const file of files) {
    for (const entry of resolveImports(file)) {
      if (isAllowedHostImport(file, entry)) continue;
      const hostTarget = findHostTarget(entry.target, new Set());
      if (hostTarget !== undefined) reports.push({ file, specifier: entry.specifier, target: hostTarget });
    }
  }
  return reports;
}

describe('host2Wiring', () => {
  it('F1_noAppImport', () => {
    const appFiles = ts.sys.readDirectory(sourceRoot, sourceExtensions, [
      '**/__tests__/**', '**/__integration__/**', 'features/auth/host',
    ]);
    expect(findHostImports(appFiles)).toEqual([]);
    expect(findHostImports([...appFiles, jsFixture])).toEqual([aliasImport, reexportImport]);
    const otherLibFile = join(sourceRoot, 'lib/hostImport.fixture.ts');
    const specifier = '../features/auth/host';
    const directImport = () => `import '${specifier}';`;
    expect(findHostImports([supabaseEntry], directImport)).toEqual([]);
    expect(findHostImports([otherLibFile], directImport)).toEqual([{ file: otherLibFile, specifier, target: hostEntry }]);
  });

  it('F1_jsFixtureDetected', () => {
    const findings = findHostImports([jsFixture]);
    expect(findings).toContainEqual(aliasImport);
    expect(findings).toContainEqual(reexportImport);
  });
});
