// Does a cited file hold the symbol a citation names, and where (_plans/one-citation-reader-and-
// shared-helpers.md, 3.5)? One lookup for the design gate's `symbol` citations and the judge's
// `path — name`, so the two never disagree about a file again (D15: `AcpSession#close`,
// `harness.run.error`).
//
// "Holds" means: occurs outside a comment. CR-5's design cited a file for a log event the file only
// mentioned in a comment — a comment saying an event exists is not the code emitting it.
//
// In a TypeScript or JavaScript file the file is parsed (`ts-declarations.ts`), and the symbol is,
// in this order:
//   1. a declaration: `Name`, `Class.member`, `Class#member` (the JSDoc spelling); a trailing call
//      — `()`, or `(ctx)` and any other arguments — is not part of the name, in any file;
//   2. a string or template literal (or JSX text) holding it as a whole word —
//      `log.error({}, 'harness.run.error')` holds `harness.run.error`, never `harness.run.errorCount`;
//   3. a reference: an identifier, or a dotted property access or qualified name, spelled exactly so
//      (`runHeadless`, not `runHeadlessly`);
//   4. for `Class#member` with neither, each part found by 1–3 on its own, as code never spells it.
// Comments are not nodes of the tree, so a symbol only in a comment is never found. An occurrence in
// an import or re-export is taken only when the file has no other. A file the parser cannot read
// falls back to the word search below.
//
// Any other file: a whole-word search over its lines, skipping the comment lines of its language —
// `//`, `/*` and `<!--` everywhere, `#` only where it opens a comment (Python, shell, Ruby, YAML,
// TOML, Dockerfile, Makefile, `.env`), `*` only in a C-family file, `--` only in SQL and Lua. A
// markdown heading (`# Title`) or bullet (`* item`) is text, never a comment. A trailing comment on
// a code line still counts, as the code line does.

import { splitLines } from '@rogo/api-schemas/primitives';
import ts from 'typescript';

import {
  type Declaration,
  declarationNameOf,
  enclosingDeclaration,
  namedDeclaration,
  SCRIPT_KINDS,
  scriptOf,
} from './ts-declarations.js';
import type { DeclarationSpan } from './types.js';

/**
 * How a symbol was found: as a `declaration`, in a string `literal`, as a `reference` in code
 * (TypeScript and JavaScript), or by a `word` search over a file's non-comment lines (any other
 * file, or a script the parser could not read).
 */
export type SymbolMatch = 'declaration' | 'literal' | 'reference' | 'word';

/**
 * Where a symbol is in its file — the fields of the citation reader's `MatchPlace` (`types.ts`)
 * less its `how`, which the lookup sets.
 */
export interface SymbolHit {
  /** The 1-based line the symbol is on; a declaration's own `startLine` when it is the declaration. */
  readonly line: number;
  /** The declaration that holds it, or is it; absent, `line` is read as a cited line. */
  readonly declaration?: DeclarationSpan;
  /** How it was found. */
  readonly match: SymbolMatch;
}

/**
 * Where `content`, the file at `path`, holds `symbol` outside a comment; null when it does not
 * (only in a comment, or nowhere). See the header for what counts in which language.
 */
export function findSymbol(path: string, content: string, symbol: string): SymbolHit | null {
  const wanted = calleeOf(symbol.trim());
  if (wanted === '') return null;
  const source = isScriptPath(path) ? parsedScript(path, content) : null;
  return source === null ? wordHit(path, content, wanted) : scriptHit(source, wanted);
}

// A symbol written as a call — `close()`, `runHeadless(ctx)`, `Foo.bar(a, b)`, `f(g(x))` — less its
// final `(…)`, whatever it holds: the name is the callee. Any other symbol as it is.
function calleeOf(symbol: string): string {
  if (!symbol.endsWith(')')) return symbol;
  let depth = 0;
  for (let at = symbol.length - 1; at > 0; at -= 1) {
    const char = symbol.charAt(at);
    if (char === ')') depth += 1;
    if (char !== '(') continue;
    depth -= 1;
    if (depth === 0) return symbol.slice(0, at).trimEnd();
  }
  return symbol;
}

// ── TypeScript and JavaScript ────────────────────────────────────────────────

function scriptHit(source: ts.SourceFile, wanted: string): SymbolHit | null {
  const hashed = hashMemberOf(wanted);
  const dotted = hashed === null ? wanted : `${hashed.owner}.${hashed.member}`;
  const found = declarationOrOccurrence(source, dotted);
  if (found !== null || hashed === null) return found;
  // Each part on its own; the place is the member's.
  const owner = declarationOrOccurrence(source, hashed.owner);
  return owner === null ? null : declarationOrOccurrence(source, hashed.member);
}

// `Class#member`, the JSDoc spelling: an owner (itself possibly dotted) and one member; null for
// any other name.
function hashMemberOf(wanted: string): { owner: string; member: string } | null {
  const at = wanted.indexOf('#');
  if (at <= 0 || at !== wanted.lastIndexOf('#')) return null;
  const owner = wanted.slice(0, at);
  const member = wanted.slice(at + 1);
  return /^[\w$.]+$/u.test(owner) && /^[\w$]+$/u.test(member) ? { owner, member } : null;
}

function declarationOrOccurrence(source: ts.SourceFile, name: string): SymbolHit | null {
  const parts = declarationNameOf(name);
  const declared = parts === null ? null : namedDeclaration(source, parts.owner, parts.member);
  if (declared !== null) {
    return { line: declared.startLine, declaration: spanOf(declared), match: 'declaration' };
  }
  return occurrenceOf(source, name);
}

// The first literal holding `name` as a word, else the first reference spelled `name` — each
// outside an import or re-export first, inside one only when there is no other.
function occurrenceOf(source: ts.SourceFile, name: string): SymbolHit | null {
  // Assigned in the walk's callbacks, which the compiler's narrowing does not follow.
  let literal = null as Occurrence | null;
  let reference = null as Occurrence | null;
  let imported = null as Occurrence | null;
  const visit = (node: ts.Node, inImport: boolean): void => {
    if (literal !== null) return;
    const within = inImport || isImportLike(node);
    const found = occurrenceAt(source, node, name);
    if (found !== null && within) imported ??= found;
    else if (found?.match === 'literal') literal = found;
    else if (found !== null) reference ??= found;
    ts.forEachChild(node, (child) => {
      visit(child, within);
    });
  };
  ts.forEachChild(source, (child) => {
    visit(child, false);
  });
  const first = literal ?? reference ?? imported;
  return first === null ? null : placeAt(source, first);
}

// One occurrence of a name in the tree: where, and as what.
interface Occurrence {
  position: number;
  match: SymbolMatch;
}

// The node as an occurrence of `name`: a literal holding it, or a reference spelled so.
function occurrenceAt(source: ts.SourceFile, node: ts.Node, name: string): Occurrence | null {
  const at = literalPosition(source, node, name);
  if (at !== null) return { position: at, match: 'literal' };
  return referenceName(node) === name
    ? { position: node.getStart(source), match: 'reference' }
    : null;
}

// An `import …`, `import x = require(…)` or `export … from …` statement.
function isImportLike(node: ts.Node): boolean {
  return (
    ts.isImportDeclaration(node) ||
    ts.isImportEqualsDeclaration(node) ||
    (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
  );
}

// Where in a string literal, a template part or JSX text `name` occurs as a whole word; null when
// the node is none of those or does not hold it. Read from the source as written, so the position
// is the occurrence's own.
function literalPosition(source: ts.SourceFile, node: ts.Node, name: string): number | null {
  if (
    !ts.isStringLiteral(node) &&
    !ts.isNoSubstitutionTemplateLiteral(node) &&
    !ts.isTemplateHead(node) &&
    !ts.isTemplateMiddle(node) &&
    !ts.isTemplateTail(node) &&
    !ts.isJsxText(node)
  ) {
    return null;
  }
  const start = node.getStart(source);
  const at = wordIndex(source.text.slice(start, node.end), name);
  return at === -1 ? null : start + at;
}

// How code spells a reference: an identifier, or a dotted chain of them (`harness.run.error`,
// `this.close`, `ts.ScriptKind.TS`); null for any other node.
function referenceName(node: ts.Node): string | null {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return 'this';
  if (ts.isPropertyAccessExpression(node)) {
    const owner = referenceName(node.expression);
    return owner === null ? null : `${owner}.${node.name.text}`;
  }
  if (ts.isQualifiedName(node)) {
    const owner = referenceName(node.left);
    return owner === null ? null : `${owner}.${node.right.text}`;
  }
  return null;
}

// An occurrence, placed in the declaration around its line when one holds it.
function placeAt(source: ts.SourceFile, { position, match }: Occurrence): SymbolHit {
  const line = source.getLineAndCharacterOfPosition(position).line + 1;
  const declaration = enclosingDeclaration(source, line);
  return declaration === null ? { line, match } : { line, declaration: spanOf(declaration), match };
}

function spanOf(declaration: Declaration): DeclarationSpan {
  return {
    startLine: declaration.startLine,
    endLine: declaration.endLine,
    label: declaration.label,
  };
}

// ── parsed sources, the last few kept ────────────────────────────────────────

// A gate looks up several symbols in one file, and the judge reads the file again for its
// excerpt: the last parses are kept by path, reused while the content is the same.
const PARSED_KEPT = 16;
const parsed = new Map<string, { content: string; source: ts.SourceFile | null }>();

function parsedScript(path: string, content: string): ts.SourceFile | null {
  const kept = parsed.get(path);
  parsed.delete(path);
  const entry = kept?.content === content ? kept : { content, source: scriptOf(path, content) };
  parsed.set(path, entry);
  for (const oldest of parsed.keys()) {
    if (parsed.size <= PARSED_KEPT) break;
    parsed.delete(oldest);
  }
  return entry.source;
}

// ── any other file: a word search ────────────────────────────────────────────

// The comment openers of every file, of hash-comment files, of C-family files and of SQL and Lua.
const ANY_COMMENT = ['//', '/*', '<!--'] as const;
const HASH_COMMENT_EXTENSIONS = new Set([
  'py',
  'sh',
  'bash',
  'zsh',
  'rb',
  'yaml',
  'yml',
  'toml',
  'dockerfile',
  'mk',
  'env',
]);
const HASH_COMMENT_NAMES_RE = /^(?:Dockerfile|Makefile|GNUmakefile|\.env)(?:\.|$)/u;
const C_FAMILY_EXTENSIONS = new Set([
  ...SCRIPT_KINDS.keys(),
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'cs',
  'java',
  'kt',
  'kts',
  'scala',
  'go',
  'rs',
  'swift',
  'dart',
  'groovy',
  'gradle',
  'php',
  'css',
  'scss',
  'less',
]);
const DASH_COMMENT_EXTENSIONS = new Set(['sql', 'lua']);

function wordHit(path: string, content: string, wanted: string): SymbolHit | null {
  const lines = splitLines(content);
  const openers = commentOpenersOf(path);
  const code = (line: string): boolean => {
    const trimmed = line.trimStart();
    return !openers.some((opener) => trimmed.startsWith(opener));
  };
  const lineOf = (word: string): number | null => {
    const at = lines.findIndex((line) => code(line) && wordIndex(line, word) !== -1);
    return at === -1 ? null : at + 1;
  };
  const whole = lineOf(wanted);
  if (whole !== null) return { line: whole, match: 'word' };
  // `Class#member`: code never spells it so — each part on its own; the place is the member's.
  const parts = wanted.split('#').filter((part) => part !== '');
  if (parts.length < 2) return null;
  const partLines = parts.map((part) => lineOf(part));
  const member = partLines.at(-1) ?? null;
  return member === null || partLines.includes(null) ? null : { line: member, match: 'word' };
}

function commentOpenersOf(path: string): readonly string[] {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return [
    ...ANY_COMMENT,
    ...(HASH_COMMENT_EXTENSIONS.has(extension) || HASH_COMMENT_NAMES_RE.test(name) ? ['#'] : []),
    ...(C_FAMILY_EXTENSIONS.has(extension) ? ['*'] : []),
    ...(DASH_COMMENT_EXTENSIONS.has(extension) ? ['--'] : []),
  ];
}

function isScriptPath(path: string): boolean {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension !== undefined && SCRIPT_KINDS.has(extension);
}

// ── words ────────────────────────────────────────────────────────────────────

// Where `word` occurs in `text` with no identifier character on either side (`[\w$-]`), so
// `runHeadless` is not found in `runHeadlessly` nor `harness.run.error` in
// `harness.run.errorCount`; -1 when it does not.
function wordIndex(text: string, word: string): number {
  for (let from = 0; ; ) {
    const at = text.indexOf(word, from);
    if (at === -1) return -1;
    if (!isWordChar(text[at - 1]) && !isWordChar(text[at + word.length])) return at;
    from = at + 1;
  }
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\w$-]/u.test(char);
}
