// Where a symbol is used, apart from where it is declared (model-step-tools 10.6): the premises a
// claim verifier lists for "is X reached from Y" — each call, each place it is passed or registered
// (an argument, a property's value), each import and re-export (a barrel's line), each use as a
// type. Read from the TypeScript parse (`scriptOf`) for a script, so a name in a string, a comment
// or an unrelated longer identifier is never one; any other file by whole-word lines, as mentions.
//
// Pure: a file's path and text in, its references out, 1-based lines.

import { splitLines } from '@rogo/api-schemas/primitives';
import ts from 'typescript';

import { scriptOf } from './ts-declarations.js';

export type ReferenceKind =
  // called: `name(…)`, `new name(…)`, `x.name(…)`
  | 'call'
  // handed on: an argument, a property's value, an array element — a registration
  | 'passed'
  | 'import'
  // `export { name } from …`, `export * as name`: a barrel or an alias
  | 're_export'
  | 'type'
  // read in any other way: assigned, compared, returned, spread
  | 'reference'
  // a non-script file's whole-word line
  | 'mention';

export interface Reference {
  readonly line: number;
  readonly kind: ReferenceKind;
  readonly text: string;
}

const TEXT_CHARS = 200;

// The name a node declares, when `node` is that name: a use is everything else.
function declaresIt(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isParameter(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  );
}

// `x.name` reads as its whole access; `name` as itself.
function outerOf(node: ts.Identifier): ts.Node {
  const parent = node.parent;
  return ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
}

function kindOf(node: ts.Identifier): ReferenceKind {
  const parent = node.parent;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isImportEqualsDeclaration(parent)
  )
    return 'import';
  if (ts.isExportSpecifier(parent) || ts.isNamespaceExport(parent)) return 're_export';
  if (ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent)) return 'type';
  if (ts.isQualifiedName(parent)) return 'type';
  const outer = outerOf(node);
  const holder = outer.parent;
  if ((ts.isCallExpression(holder) || ts.isNewExpression(holder)) && holder.expression === outer)
    return 'call';
  if (ts.isCallExpression(holder) || ts.isNewExpression(holder)) return 'passed';
  if (ts.isShorthandPropertyAssignment(holder)) return 'passed';
  if (ts.isPropertyAssignment(holder) && holder.initializer === outer) return 'passed';
  if (ts.isArrayLiteralExpression(holder)) return 'passed';
  if (ts.isPropertyAssignment(holder) && holder.name === outer) return 'reference';
  return 'reference';
}

function lineText(lines: readonly string[], line: number): string {
  const text = lines[line - 1]?.trim() ?? '';
  return text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS)}…` : text;
}

function wordPattern(name: string): RegExp {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  // eslint-disable-next-line security/detect-non-literal-regexp -- the name is escaped above: a literal word.
  return new RegExp(`(^|[^A-Za-z0-9_$])${escaped}($|[^A-Za-z0-9_$])`, 'u');
}

/**
 * Every use of `symbol` in one file, declarations left out; a script read from its parse, any other
 * file by whole-word lines. `symbol` is a bare name (`registerAskJudge`), or `Owner.member` for a
 * member (its member name is searched).
 */
export function referencesIn(path: string, content: string, symbol: string): Reference[] {
  const name = symbol.split('.').at(-1)?.trim() ?? '';
  if (name === '') return [];
  const lines = splitLines(content);
  const source = scriptOf(path, content);
  if (source === null) {
    const pattern = wordPattern(name);
    return lines.flatMap((text, index) =>
      pattern.test(text)
        ? [{ line: index + 1, kind: 'mention' as const, text: lineText(lines, index + 1) }]
        : [],
    );
  }
  const found: Reference[] = [];
  const seen = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && !declaresIt(node)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      const kind = kindOf(node);
      const key = `${String(line)}:${kind}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ line, kind, text: lineText(lines, line) });
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return found;
}
