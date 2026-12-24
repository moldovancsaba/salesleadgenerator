import path from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// React cannot serialize a function passed from a server component to a client
// component. `next build` does not catch this on dynamically rendered routes;
// the request fails with HTTP 500.

const root = process.cwd();
const ENTRY = /^app[\\/](?!api[\\/])(.*[\\/])?(page|layout|template|default|not-found|loading)\.tsx$/;

const config = ts.getParsedCommandLineOfConfigFile(
  path.join(root, 'tsconfig.json'),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
)!;

function hasDirective(file: ts.SourceFile, directive: string): boolean {
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    if (statement.expression.text === directive) return true;
  }
  return false;
}

function localImport(specifier: string, from: string): string | undefined {
  const resolved = ts.resolveModuleName(specifier, from, config.options, ts.sys).resolvedModule;
  if (!resolved || resolved.isExternalLibraryImport || resolved.resolvedFileName.endsWith('.d.ts')) return undefined;
  return path.resolve(resolved.resolvedFileName);
}

/** Server modules: route entries plus their local imports, stopping at 'use client'. */
function serverModules(program: ts.Program, entries: string[]): ts.SourceFile[] {
  const seen = new Set<string>();
  const found: ts.SourceFile[] = [];
  const queue = [...entries];
  while (queue.length) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const file = program.getSourceFile(name);
    if (!file || hasDirective(file, 'use client') || hasDirective(file, 'use server')) continue;
    found.push(file);
    for (const statement of file.statements) {
      if (
        (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const target = localImport(statement.moduleSpecifier.text, name);
        if (target) queue.push(target);
      }
    }
  }
  return found;
}

/** True when the element is rendered by a client module or an external package. */
function isClientBoundary(tag: ts.JsxTagNameExpression, checker: ts.TypeChecker): boolean {
  if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) return false;
  let base: ts.Node = tag;
  while (ts.isPropertyAccessExpression(base)) base = base.expression;
  const declaration = checker.getSymbolAtLocation(base)?.declarations?.[0];
  if (!declaration) return false;
  let node: ts.Node = declaration;
  while (!ts.isSourceFile(node) && !ts.isImportDeclaration(node)) node = node.parent;
  if (!ts.isImportDeclaration(node)) return false;
  const specifier = (node.moduleSpecifier as ts.StringLiteral).text;
  const target = localImport(specifier, node.getSourceFile().fileName);
  if (!target) return true;
  const imported = ts.createSourceFile(target, ts.sys.readFile(target) ?? '', ts.ScriptTarget.Latest);
  return hasDirective(imported, 'use client');
}

function containsFunction(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isObjectLiteralExpression(expression)) {
    return expression.properties.some((property) => {
      if (ts.isMethodDeclaration(property)) return true;
      if (ts.isPropertyAssignment(property)) return containsFunction(property.initializer, checker);
      if (ts.isShorthandPropertyAssignment(property)) return containsFunction(property.name, checker);
      return false;
    });
  }
  if (ts.isArrayLiteralExpression(expression)) {
    return expression.elements.some((element) => containsFunction(element, checker));
  }
  const type = checker.getTypeAtLocation(expression);
  const members = type.isUnion() ? type.types : [type];
  return members.some((t) => t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0);
}

function violations(program: ts.Program, entries: string[]): string[] {
  const checker = program.getTypeChecker();
  const found: string[] = [];
  for (const file of serverModules(program, entries)) {
    const visit = (node: ts.Node) => {
      if (
        ts.isJsxAttribute(node) &&
        node.initializer &&
        ts.isJsxExpression(node.initializer) &&
        node.initializer.expression &&
        isClientBoundary(node.parent.parent.tagName, checker) &&
        containsFunction(node.initializer.expression, checker)
      ) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path.relative(root, file.fileName)}:${line + 1} ${node.getText()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

describe('server to client component props', () => {
  it('passes no functions from server modules to client components', () => {
    const entries = config.fileNames
      .filter((name) => ENTRY.test(path.relative(root, name)))
      .map((name) => path.resolve(name));
    expect(entries.length).toBeGreaterThan(0);

    const program = ts.createProgram(entries, config.options);
    expect(violations(program, entries)).toEqual([]);
  }, 60_000);
});
