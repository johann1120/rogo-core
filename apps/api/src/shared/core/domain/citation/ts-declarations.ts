// The declarations of a TypeScript or JavaScript file, as a reader would open them to judge a
// line (_plans/one-citation-reader-and-shared-helpers.md, Phase 3): a function, method,
// constructor or accessor, a class, interface, type or enum, a `const` holding a function or class
// (any top-level `const` of more than one line), an object's function-valued property, or a
// statement-level call taking a callback — `describe` / `it` in a spec, `router.get(...)` — that
// is not inside a function. Its leading comment comes with it. The innermost one wins, so a line
// in a method sends the method, not its class.
//
// Moved verbatim from the obligation judge's excerpt (`obligation-judge-excerpt.ts`), so the judge,
// the citation reader and the symbol search read one notion of a declaration.
//
// Parsed with the TypeScript compiler API — already a runtime dependency of the api — rather than
// braces or indentation: a template literal, a regex or a brace in a string never confuses it, and
// a file that does not parse still yields the declarations it could read.

import { truncate } from '@rogo/api-schemas/primitives';
import ts from 'typescript';

/** One declaration, by its 1-based lines (its leading comment included) and what it is called. */
export interface Declaration {
  startLine: number;
  endLine: number;
  label: string;
}

/** The script kind of each TypeScript or JavaScript extension the parser reads. */
export const SCRIPT_KINDS: ReadonlyMap<string, ts.ScriptKind> = new Map([
  ['ts', ts.ScriptKind.TS],
  ['mts', ts.ScriptKind.TS],
  ['cts', ts.ScriptKind.TS],
  ['tsx', ts.ScriptKind.TSX],
  ['js', ts.ScriptKind.JS],
  ['mjs', ts.ScriptKind.JS],
  ['cjs', ts.ScriptKind.JS],
  ['jsx', ts.ScriptKind.JSX],
]);

/**
 * The file parsed, when it is TypeScript or JavaScript by its extension; null otherwise, or when
 * the parser throws.
 */
export function scriptOf(relPath: string, content: string): ts.SourceFile | null {
  const extension = /\.([a-z]+)$/i.exec(relPath)?.[1]?.toLowerCase();
  const kind = extension === undefined ? undefined : SCRIPT_KINDS.get(extension);
  if (kind === undefined) return null;
  try {
    return ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, kind);
  } catch {
    // silent-catch-ok: a file the parser cannot read is read as text — every caller falls back to
    // its lines (the lines around a citation, a word search for a symbol)
    return null;
  }
}

/** The innermost declaration whose lines hold `line`; null when none does. */
export function enclosingDeclaration(
  source: ts.SourceFile | null,
  line: number,
): Declaration | null {
  if (source === null) return null;
  let found = null as Declaration | null;
  const visit = (node: ts.Node): void => {
    const span = linesOf(source, node);
    if (line < span.startLine || line > span.endLine) return;
    if (isDeclaration(node)) found = { ...span, label: labelOf(source, node) };
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

/**
 * A declaration's name as `namedDeclaration` takes it: `Class.member` names a member of that class,
 * `name` a declaration of any owner; a trailing `()` is not part of the name. Null when it is not
 * one or two identifier segments.
 */
export function declarationNameOf(name: string): { owner: string | null; member: string } | null {
  const segments = name.replace(/\(\)$/u, '').trim().split('.');
  if (segments.length > 2 || !segments.every((segment) => /^[\w$]+$/u.test(segment))) return null;
  const member: string = segments.at(-1) ?? '';
  const owner = segments.length === 2 ? (segments.at(0) ?? null) : null;
  return { owner, member };
}

/**
 * The first declaration, in file order, called `member` — with an `owner`, a member of the class of
 * that name. Null when none is.
 */
export function namedDeclaration(
  source: ts.SourceFile | null,
  owner: string | null,
  member: string,
): Declaration | null {
  if (source === null) return null;
  let found = null as Declaration | null;
  const visit = (node: ts.Node): void => {
    if (found !== null) return;
    if (isDeclaration(node) && nameOf(node) === member) {
      const parentName = ts.isClassLike(node.parent) ? (node.parent.name?.text ?? null) : null;
      if (owner === null || parentName === owner) {
        found = { ...linesOf(source, node), label: labelOf(source, node) };
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}

/** What counts as a declaration a reader opens (header of this file). */
export function isDeclaration(node: ts.Node): boolean {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  ) {
    return true;
  }
  if (ts.isVariableStatement(node)) {
    // A top-level `const` of one line is no more than its line: the lines around say more.
    return (
      node.declarationList.declarations.some((declaration) =>
        holdsFunction(declaration.initializer),
      ) ||
      (isTopLevel(node) && node.getText().includes('\n'))
    );
  }
  if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) {
    return holdsFunction(node.initializer);
  }
  if (ts.isExpressionStatement(node)) return isCallbackCall(node);
  return false;
}

/** Whether an initializer is a function or a class, under any parentheses, casts or `await`. */
export function holdsFunction(initializer: ts.Expression | undefined): boolean {
  if (initializer === undefined) return false;
  const inner = skipWrappers(initializer);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner) || ts.isClassExpression(inner);
}

/** An expression under its parentheses, `as`, `satisfies` and `await`. */
export function skipWrappers(expression: ts.Expression): ts.Expression {
  let inner = expression;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isAwaitExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/** Whether a node is a statement of the file or of a namespace body. */
export function isTopLevel(node: ts.Node): boolean {
  return ts.isSourceFile(node.parent) || ts.isModuleBlock(node.parent);
}

/**
 * A statement-level call with a callback (`it('…', () => {…})`), not inside a function — or
 * inside only another such call's callback, as an `it` is inside its `describe`.
 */
export function isCallbackCall(node: ts.ExpressionStatement): boolean {
  const call = skipWrappers(node.expression);
  if (!ts.isCallExpression(call)) return false;
  if (!call.arguments.some((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
    return false;
  }
  for (let up: ts.Node = node.parent; !ts.isSourceFile(up); up = up.parent) {
    if (!ts.isFunctionLike(up)) continue;
    const holder = up.parent;
    const statement = ts.isCallExpression(holder) ? holder.parent : undefined;
    if (statement === undefined || !ts.isExpressionStatement(statement)) return false;
    if (!isCallbackCall(statement)) return false;
    return true;
  }
  return true;
}

/** A declaration's name — a `const`'s first binding, `constructor` — or null when it has none. */
export function nameOf(node: ts.Node): string | null {
  if (ts.isVariableStatement(node)) {
    const [first] = node.declarationList.declarations;
    return first !== undefined && ts.isIdentifier(first.name) ? first.name.text : null;
  }
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (ts.isExpressionStatement(node)) return null;
  const name = (node as ts.Node & { name?: ts.Node }).name;
  if (name === undefined) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name)) {
    return name.text;
  }
  return null;
}

/** The kind a header names a declaration by, by the first predicate that holds; else `property`. */
export const KINDS: readonly (readonly [(node: ts.Node) => boolean, string])[] = [
  [ts.isFunctionDeclaration, 'function'],
  [ts.isClassDeclaration, 'class'],
  [ts.isMethodDeclaration, 'method'],
  [ts.isConstructorDeclaration, 'constructor'],
  [ts.isGetAccessorDeclaration, 'accessor'],
  [ts.isSetAccessorDeclaration, 'accessor'],
  [ts.isInterfaceDeclaration, 'interface'],
  [ts.isTypeAliasDeclaration, 'type'],
  [ts.isEnumDeclaration, 'enum'],
  [ts.isVariableStatement, 'const'],
];

/** How the header names a declaration: its kind and name (`method retry`, `it("stops")`). */
export function labelOf(source: ts.SourceFile, node: ts.Node): string {
  if (ts.isExpressionStatement(node)) return callLabelOf(source, node);
  const kind = KINDS.find(([is]) => is(node))?.[1] ?? 'property';
  const name = nameOf(node);
  return name === null || kind === 'constructor' ? kind : `${kind} ${name}`;
}

/** A callback call by its callee and its first argument when that is a title (`it("stops")`). */
export function callLabelOf(source: ts.SourceFile, node: ts.ExpressionStatement): string {
  const call = skipWrappers(node.expression);
  if (!ts.isCallExpression(call)) return 'call';
  const [first] = call.arguments;
  const title =
    first !== undefined && ts.isStringLiteralLike(first) ? JSON.stringify(first.text) : '…';
  return `${call.expression.getText(source)}(${title})`;
}

/**
 * A node's 1-based first and last line: from its leading comment — the run of comments directly
 * above it, no blank line between — to its end.
 */
export function linesOf(
  source: ts.SourceFile,
  node: ts.Node,
): { startLine: number; endLine: number } {
  const text = source.text;
  let start = node.getStart(source);
  const comments = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
  for (const comment of comments.toReversed()) {
    if (/\n[ \t]*\r?\n/u.test(text.slice(comment.end, start))) break;
    start = comment.pos;
  }
  return {
    startLine: source.getLineAndCharacterOfPosition(start).line + 1,
    endLine: source.getLineAndCharacterOfPosition(Math.max(start, node.end - 1)).line + 1,
  };
}

/**
 * The declaration whole when it fits in `max` characters; else a window of it centred on `line`,
 * under a header naming the declaration and the lines shown.
 */
export function declarationExcerpt(
  lines: readonly string[],
  declaration: Declaration,
  line: number,
  max: number,
): string {
  const { startLine, endLine } = declaration;
  const whole = lines.slice(startLine - 1, endLine).join('\n');
  if (whole.length <= max) return whole;
  const header = (from: number, to: number): string =>
    `// … ${declaration.label}, lines ${String(startLine)}–${String(endLine)} of the file: ` +
    `lines ${String(from)}–${String(to)} shown …`;
  // The header at its longest, then the window grown a line at a time either side of `line`.
  const room = max - header(endLine, endLine).length - 1;
  const at = Math.min(Math.max(line, startLine), endLine);
  let from = at;
  let to = at;
  let size = (lines[at - 1] ?? '').length;
  for (let grew = true; grew; ) {
    grew = false;
    for (const next of [to + 1, from - 1]) {
      if (next < startLine || next > endLine) continue;
      const added = (lines[next - 1] ?? '').length + 1;
      if (size + added > room) continue;
      size += added;
      if (next > to) to = next;
      else from = next;
      grew = true;
    }
  }
  const body = truncate(lines.slice(from - 1, to).join('\n'), Math.max(0, room));
  return `${header(from, to)}\n${body}`;
}
