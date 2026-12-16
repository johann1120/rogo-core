// Runs a module-private function without the module exporting it, for the Phase 0 baseline specs
// (_plans/one-citation-reader-and-shared-helpers.md): the source is transpiled to JS, the named
// top-level function or const and every top-level declaration it reaches are cut out in source
// order, and the result is compiled on its own. A reached import from a node builtin is
// required; any other reached import must be handed in through `provide`, or the call throws
// naming it — such a copy is pinned through `provide` or through its exported caller.

import { readFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

interface ImportBinding {
  readonly module: string;
  // `default`, `*` (a namespace import) or the imported name.
  readonly imported: string;
}

interface TopLevel {
  readonly declarations: ReadonlyMap<string, ts.Statement>;
  readonly imports: ReadonlyMap<string, ImportBinding>;
}

const BUILTINS = new Set(builtinModules);

function isBuiltin(module: string): boolean {
  return module.startsWith('node:') || BUILTINS.has(module);
}

function bindingNames(name: ts.BindingName, into: string[]): void {
  if (ts.isIdentifier(name)) {
    into.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) bindingNames(element.name, into);
  }
}

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return statement.name ? [statement.name.text] : [];
  }
  const names: string[] = [];
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      bindingNames(declaration.name, names);
    }
  }
  return names;
}

function importsOf(statement: ts.ImportDeclaration): [string, ImportBinding][] {
  const module = (statement.moduleSpecifier as ts.StringLiteral).text;
  const clause = statement.importClause;
  if (!clause) return [];
  const out: [string, ImportBinding][] = [];
  if (clause.name) out.push([clause.name.text, { module, imported: 'default' }]);
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) {
    out.push([bindings.name.text, { module, imported: '*' }]);
  }
  if (bindings && ts.isNamedImports(bindings)) {
    for (const element of bindings.elements) {
      out.push([
        element.name.text,
        { module, imported: (element.propertyName ?? element.name).text },
      ]);
    }
  }
  return out;
}

function topLevelOf(parsed: ts.SourceFile): TopLevel {
  const declarations = new Map<string, ts.Statement>();
  const imports = new Map<string, ImportBinding>();
  for (const statement of parsed.statements) {
    if (ts.isImportDeclaration(statement)) {
      for (const [local, binding] of importsOf(statement)) imports.set(local, binding);
    }
    for (const declared of declaredNames(statement)) declarations.set(declared, statement);
  }
  return { declarations, imports };
}

function identifiersIn(node: ts.Node, into: Set<string>): void {
  if (ts.isIdentifier(node)) into.add(node.text);
  ts.forEachChild(node, (child) => {
    identifiersIn(child, into);
  });
}

// Every top-level statement and import `name` reaches, a provided name ending the walk.
function reached(
  name: string,
  top: TopLevel,
  provide: Readonly<Record<string, unknown>>,
): { statements: Set<ts.Statement>; imports: Map<string, ImportBinding> } {
  const statements = new Set<ts.Statement>();
  const imports = new Map<string, ImportBinding>();
  const seen = new Set<string>();
  const queue = [name];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (seen.has(next) || next in provide) continue;
    seen.add(next);
    const statement = top.declarations.get(next);
    const binding = top.imports.get(next);
    if (statement && !statements.has(statement)) {
      statements.add(statement);
      const ids = new Set<string>();
      identifiersIn(statement, ids);
      queue.push(...[...ids].filter((id) => !seen.has(id)));
    } else if (binding) {
      imports.set(next, binding);
    }
  }
  return { statements, imports };
}

function requireLine(local: string, binding: ImportBinding): string {
  const required = `require(${JSON.stringify(binding.module)})`;
  if (binding.imported === '*' || binding.imported === 'default')
    return `const ${local} = ${required};`;
  return `const ${local} = ${required}[${JSON.stringify(binding.imported)}];`;
}

function withoutExport(text: string): string {
  if (!text.startsWith('export ')) return text;
  const rest = text.slice('export '.length).trimStart();
  return rest.startsWith('default ') ? rest.slice('default '.length) : rest;
}

/**
 * The top-level function (or const) `name` of `file`, runnable. `provide` supplies values for
 * reached imports that are not node builtins, by local name. The caller names its type.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller states the extracted function's type; nothing in the source can
export function extractFunction<F extends (...args: never[]) => unknown>(
  file: string,
  name: string,
  provide: Readonly<Record<string, unknown>> = {},
): F {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a source file the spec names
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const parsed = ts.createSourceFile(
    `${file}.js`,
    js,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.JS,
  );
  const top = topLevelOf(parsed);
  if (!top.declarations.has(name))
    throw new Error(`extractFunction: no top-level "${name}" in ${file}`);

  const cut = reached(name, top, provide);
  const lines: string[] = [];
  for (const [local, binding] of cut.imports) {
    if (!isBuiltin(binding.module)) {
      throw new Error(
        `extractFunction: "${name}" in ${file} reaches "${local}" from "${binding.module}"; pass it in provide`,
      );
    }
    lines.push(requireLine(local, binding));
  }
  for (const local of Object.keys(provide))
    lines.push(`const ${local} = __provided[${JSON.stringify(local)}];`);
  for (const statement of parsed.statements) {
    if (cut.statements.has(statement)) lines.push(withoutExport(statement.getText(parsed)));
  }
  lines.push(`return ${name};`);

  const run = compileFunction(lines.join('\n'), ['require', '__provided'], { filename: file }) as (
    require: NodeJS.Require,
    provided: Readonly<Record<string, unknown>>,
  ) => F;
  return run(createRequire(file), provide);
}
