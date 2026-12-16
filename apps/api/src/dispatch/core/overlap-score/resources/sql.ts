import type { PlannedDatabaseTarget } from '@rogo/api-schemas';
import { collapseWhitespace } from '@rogo/api-schemas/primitives';
import { resourceFact, unknownResource } from './facts.js';
import type { ResourceExtractor, ResourceFact, ResourceInput, ResourceUnknown } from './types.js';

const ID = 'sql-targets';
const SQL_IDENTIFIER = String.raw`(?:"[^"]+"|[a-zA-Z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[a-zA-Z_][\w$]*))?`;
const SQL_TARGETS = String.raw`(?:\b(?:CREATE|ALTER|DROP|TRUNCATE)\s+TABLE\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?|\bINSERT\s+INTO\s+|\bUPDATE\s+|\bDELETE\s+FROM\s+|\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+${SQL_IDENTIFIER}\s+ON\s+)(${SQL_IDENTIFIER})`;
function withoutSqlComments(text: string | null): string {
  return (text ?? '').replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/--[^\n]*/g, '');
}
// Validate block termination outside quoted strings/identifiers. The legacy regex treated an
// unclosed comment's apparent DDL as a write; that cannot establish a factual collision.
interface CommentScan {
  depth: number;
  quote: string | undefined;
  line: boolean;
}
function blockCharacter(
  state: CommentScan,
  char: string | undefined,
  next: string | undefined,
): number {
  if (char === '/' && next === '*') {
    state.depth += 1;
    return 1;
  }
  if (state.depth > 0 && char === '*' && next === '/') {
    state.depth -= 1;
    return 1;
  }
  return 0;
}
function quotedCharacter(
  state: CommentScan,
  char: string | undefined,
  next: string | undefined,
): number {
  if (char !== state.quote) return 0;
  if (next === state.quote) return 1;
  state.quote = undefined;
  return 0;
}
function commentCharacter(
  state: CommentScan,
  char: string | undefined,
  next: string | undefined,
): number {
  if (state.line) {
    state.line = char !== '\n';
    return 0;
  }
  if (state.depth > 0) return blockCharacter(state, char, next);
  if (state.quote !== undefined) return quotedCharacter(state, char, next);
  if (char === "'" || char === '"') {
    state.quote = char;
    return 0;
  }
  if (char === '-' && next === '-') {
    state.line = true;
    return 1;
  }
  return blockCharacter(state, char, next);
}
function unclosedBlock(text: string | null): boolean {
  const state: CommentScan = { depth: 0, quote: undefined, line: false };
  for (let at = 0; at < (text?.length ?? 0); at += 1)
    at += commentCharacter(state, text?.at(at), text?.at(at + 1));
  return state.depth > 0;
}
function sqlTargets(text: string | null): string[] {
  const sql = withoutSqlComments(text);
  // eslint-disable-next-line security/detect-non-literal-regexp -- built only from the two fixed grammar constants above.
  const targets = new RegExp(SQL_TARGETS, 'gi');
  return [...sql.matchAll(targets)].flatMap((match) => {
    const target = match[1];
    if (target === undefined) return [];
    const names = [...target.matchAll(/"[^"]+"|[a-zA-Z_][\w$]*/g)].map((part) =>
      part[0].startsWith('"') ? part[0].slice(1, -1) : part[0].toLowerCase(),
    );
    return [JSON.stringify(names.length === 1 ? ['public', names[0]] : names)];
  });
}
function statements(text: string | null): string[] {
  return withoutSqlComments(text)
    .split(';')
    .map((statement) => collapseWhitespace(statement))
    .filter(Boolean);
}
function changedTargets(before: string | null, after: string | null): string[] {
  const old = statements(before);
  const next = statements(after);
  return [
    ...old.filter((statement) => !next.includes(statement)),
    ...next.filter((statement) => !old.includes(statement)),
  ].flatMap((statement) => sqlTargets(statement));
}
const NAME = /^[A-Za-z_]\w*$/;
function qualifiedTable(symbol: string): [string, string] | null {
  const parts = symbol.split('.');
  const [schema, table] = parts;
  if (parts.length !== 2 || schema === undefined || table === undefined) return null;
  return NAME.test(schema) && NAME.test(table) ? [schema, table] : null;
}
function committed(
  input: ResourceInput,
  facts: ResourceFact[],
  unknown: ResourceUnknown[],
  handledPaths: string[],
): void {
  for (const [index, change] of input.changes.entries()) {
    if (!change.path.endsWith('.sql')) continue;
    handledPaths.push(change.path);
    if (change.before === change.after) continue;
    if (
      unclosedBlock(change.before) ||
      unclosedBlock(change.after) ||
      change.before?.includes('\0') ||
      change.after?.includes('\0')
    ) {
      unknown.push(unknownResource(ID, change.path, 'committed', 'malformed_source'));
      continue;
    }
    const targets = changedTargets(change.before, change.after);
    for (const table of targets)
      facts.push(resourceFact(ID, 'database', `table:${table}`, change.path, 'committed', index));
    if (targets.length === 0 && (change.after ?? change.before ?? '').trim() !== '')
      unknown.push(unknownResource(ID, change.path, 'committed', 'unsupported_source'));
  }
}
function citedTable(
  target: Extract<PlannedDatabaseTarget, { kind: 'citation' }>,
  input: ResourceInput,
  index: number,
): { facts: ResourceFact[]; unknown: ResourceUnknown[] } {
  const facts: ResourceFact[] = [];
  const unknown: ResourceUnknown[] = [];
  const source = input.sources?.get(target.path) ?? null;
  const parts = qualifiedTable(target.symbol);
  if (source === null)
    unknown.push(unknownResource(ID, target.path, 'planned', 'source_unavailable'));
  else if (unclosedBlock(source))
    unknown.push(unknownResource(ID, target.path, 'planned', 'malformed_source'));
  else if (parts === null)
    unknown.push(unknownResource(ID, target.path, 'planned', 'unresolved_target'));
  else {
    const found = new Set(sqlTargets(source));
    const exact = JSON.stringify(parts);
    const unquoted = JSON.stringify(parts.map((part) => part.toLowerCase()));
    let table: string | null = null;
    if (found.has(exact)) table = exact;
    else if (found.has(unquoted)) table = unquoted;
    if (table === null)
      unknown.push(unknownResource(ID, target.path, 'planned', 'unresolved_target'));
    else facts.push(resourceFact(ID, 'database', `table:${table}`, target.path, 'planned', index));
  }
  return { facts, unknown };
}
function planned(
  input: ResourceInput,
  facts: ResourceFact[],
  unknown: ResourceUnknown[],
  handledTargets: number[],
): void {
  for (const [index, target] of (input.plannedTargets ?? []).entries()) {
    if (target.kind === 'sql_table') {
      handledTargets.push(index);
      facts.push(
        resourceFact(
          ID,
          'database',
          `table:${JSON.stringify([target.schema, target.table])}`,
          null,
          'planned',
          index,
        ),
      );
    } else if (target.kind === 'citation' && target.path.endsWith('.sql')) {
      handledTargets.push(index);
      const read = citedTable(target, input, index);
      facts.push(...read.facts);
      unknown.push(...read.unknown);
    }
  }
}
export const sqlResourceExtractor: ResourceExtractor = Object.freeze({
  id: ID,
  version: '2-malformed-comment',
  description:
    'SQL DDL/DML targets include database schema/table; references, comments and unchanged statements are not writes. Distinct targets remain independent appends.',
  extract(input: ResourceInput) {
    const facts: ResourceFact[] = [];
    const unknown: ResourceUnknown[] = [];
    const handledPaths: string[] = [];
    const handledTargets: number[] = [];
    committed(input, facts, unknown, handledPaths);
    planned(input, facts, unknown, handledTargets);
    return { facts, unknown, handledPaths, handledTargets };
  },
});
