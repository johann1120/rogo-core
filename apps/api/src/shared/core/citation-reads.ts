// A run's citation checks over its own working tree (model-step-tools 5.6): whether a locator
// resolves and holds a quote, the exact text at a line, where a symbol is declared or only
// mentioned, and where it is called, passed, imported or re-exported (10.6) — each decided by the
// citation reader (`lookup`, `excerptOf`, `checkClaim`'s
// `doc_fact`, `symbolPresence`), over bytes read here through the run's `readWorking`. What a
// gate would answer on a citation, asked before the submit instead of after it.

import { normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';

import {
  checkClaim,
  excerptOf,
  isClaimLocator,
  lookup,
  type Presence,
  parseLocator,
  type ReferenceKind,
  referencesIn,
  type SourceEntry,
  symbolPresence,
} from './domain/citation/index.js';

export interface CitationReads {
  readonly readWorking: (path: string) => Promise<string | null>;
  // The working tree's files, repo-relative; what a directory's entries and a symbol search read.
  readonly listWorking: () => Promise<readonly string[]>;
}

export class CitationReadRefused extends Error {
  override readonly name = 'CitationReadRefused';
}

const EXCERPT_CHARS = 1500;
// The most files `locate_symbol` reads, and the hits it returns.
export const SYMBOL_SEARCH_FILES = 400;
const SYMBOL_HITS = 40;
const SEARCHED = /\.(?:[cm]?[jt]sx?|prisma|sh|bash|zsh|py|go|rb|ya?ml|json|md)$/u;

// The bytes the reader holds for one path: the file, a directory's entries, or nothing there.
async function entryOf(reads: CitationReads, path: string): Promise<SourceEntry> {
  const content = path === '' ? null : await reads.readWorking(path);
  if (content !== null) return { kind: 'file', content };
  const prefix = path === '' ? '' : `${path}/`;
  const entries = new Set<string>();
  for (const file of await reads.listWorking()) {
    if (!file.startsWith(prefix)) continue;
    const rest = file.slice(prefix.length);
    const cut = rest.indexOf('/');
    entries.add(cut === -1 ? rest : `${rest.slice(0, cut)}/`);
  }
  return entries.size === 0
    ? { kind: 'unread', why: 'absent' }
    : { kind: 'directory', entries: [...entries].toSorted((a, b) => a.localeCompare(b)) };
}

/**
 * Whether `locatorText` resolves in the working tree, as the gate's citation reader resolves it,
 * with the excerpt a reviewer is shown; with a quote (given, or the locator's own `— text`), whether
 * the quote is at the place it names (`doc_fact`, whitespace collapsed).
 */
export async function checkCitation(
  reads: CitationReads,
  locatorText: string,
  quote?: string,
): Promise<unknown> {
  const locator = parseLocator(locatorText);
  if (isClaimLocator(locator))
    return {
      locator: locatorText,
      found: null,
      why: 'A claim locator is checked against the claims a delivery states, at its submit.',
    };
  if (locator.path === null)
    return { locator: locatorText, found: false, why: 'no_file', says: 'Not a repository path.' };
  const entry = await entryOf(reads, locator.path);
  const result = lookup(
    locator,
    { contents: new Map([[locator.path, entry]]) },
    { need: 'excerpt' },
  );
  const wanted = quote ?? locator.quote;
  const quoted =
    wanted === undefined || entry.kind !== 'file'
      ? null
      : checkClaim(
          {
            kind: 'doc_fact',
            subject: {
              path: locator.path,
              ...(locator.section !== undefined && { symbol: locator.section }),
            },
            locators: [locatorText],
            expected: wanted,
          },
          { files: new Map([[locator.path, { read: 'ok', content: entry.content }]]) },
        );
  return {
    locator: locatorText,
    ...(result.found === true
      ? { found: true, path: result.path, excerpt: excerptOf(result, EXCERPT_CHARS) }
      : result),
    ...(quoted !== null && { quote: wanted, quoted }),
  };
}

/** The exact text of lines `line`..`lineEnd` (1-based) of one file, numbered: what to quote. */
export async function quoteAt(
  reads: CitationReads,
  rawPath: string,
  line: number,
  lineEnd?: number,
): Promise<unknown> {
  const path = repoPathOf(rawPath);
  const content = await reads.readWorking(path);
  if (content === null) throw new CitationReadRefused(`No file ${path} in the working tree.`);
  const lines = splitLines(content);
  if (line > lines.length)
    throw new CitationReadRefused(
      `${path} has ${String(lines.length)} lines; line ${String(line)} is past its end.`,
    );
  const end = Math.min(lines.length, Math.max(line, lineEnd ?? line));
  return {
    path,
    from: line,
    to: end,
    locator: end === line ? `${path}:${String(line)}` : `${path}:${String(line)}-${String(end)}`,
    lines: lines.slice(line - 1, end).map((text, index) => `${String(line + index)}: ${text}`),
  };
}

export interface SymbolLocation {
  readonly path: string;
  readonly how: Exclude<Presence['how'], 'nowhere'>;
  readonly line: number;
  readonly text: string;
}

/**
 * Where `name` is in the working tree, declared (or emitted) apart from only mentioned, as an
 * `exists` claim tells them: in `paths` when given, else every source file under `under` (the whole
 * tree by default), at most `SYMBOL_SEARCH_FILES` read. Declarations first.
 */
export async function locateSymbol(
  reads: CitationReads,
  name: string,
  scope: { paths?: readonly string[]; under?: string },
): Promise<unknown> {
  const symbol = name.trim();
  if (symbol === '') throw new CitationReadRefused('Name the symbol.');
  const candidates = await candidatesOf(reads, scope);
  const searched = candidates.slice(0, SYMBOL_SEARCH_FILES);
  const hits: SymbolLocation[] = [];
  for (const path of searched) {
    const content = await reads.readWorking(path);
    if (content === null) continue;
    const presence = symbolPresence(path, content, symbol);
    if (presence.how === 'nowhere') continue;
    hits.push({
      path,
      how: presence.how,
      line: presence.line,
      text: splitLines(content)[presence.line - 1]?.trim() ?? '',
    });
  }
  const rank = (hit: SymbolLocation) => (hit.how === 'mentioned' ? 1 : 0);
  const ordered = hits.toSorted((a, b) => rank(a) - rank(b));
  return {
    symbol,
    searched: searched.length,
    ...(candidates.length > searched.length && {
      notSearched: candidates.length - searched.length,
      says: `Only the first ${String(SYMBOL_SEARCH_FILES)} files were read: narrow it with \`under\` or \`paths\`.`,
    }),
    declared: ordered.filter((hit) => hit.how !== 'mentioned').slice(0, SYMBOL_HITS),
    mentioned: ordered.filter((hit) => hit.how === 'mentioned').slice(0, SYMBOL_HITS),
  };
}

// The most references one answer lists.
const REFERENCE_HITS = 100;

export interface SymbolReference {
  readonly path: string;
  readonly line: number;
  readonly kind: ReferenceKind;
  readonly text: string;
}

/**
 * Where `name` is used in the working tree — each call, each place it is passed or registered, each
 * import and re-export, each use as a type — its declarations left out (`locate_symbol` has them):
 * in `paths` when given, else every source file under `under`, at most `SYMBOL_SEARCH_FILES` read.
 * Calls first, then what passes it on, then the rest; `kinds` keeps only those.
 */
export async function references(
  reads: CitationReads,
  name: string,
  scope: { paths?: readonly string[]; under?: string; kinds?: readonly ReferenceKind[] },
): Promise<unknown> {
  const symbol = name.trim();
  if (symbol === '') throw new CitationReadRefused('Name the symbol.');
  const candidates = await candidatesOf(reads, scope);
  const searched = candidates.slice(0, SYMBOL_SEARCH_FILES);
  const wanted = scope.kinds === undefined ? null : new Set(scope.kinds);
  const hits: SymbolReference[] = [];
  for (const path of searched) {
    const content = await reads.readWorking(path);
    if (content === null) continue;
    for (const hit of referencesIn(path, content, symbol))
      if (wanted === null || wanted.has(hit.kind)) hits.push({ path, ...hit });
  }
  const RANK: readonly ReferenceKind[] = ['call', 'passed', 're_export', 'import', 'type'];
  const rank = (hit: SymbolReference): number => {
    const at = RANK.indexOf(hit.kind);
    return at === -1 ? RANK.length : at;
  };
  const ordered = hits.toSorted((a, b) => rank(a) - rank(b));
  const counts: Partial<Record<ReferenceKind, number>> = {};
  for (const hit of hits) counts[hit.kind] = (counts[hit.kind] ?? 0) + 1;
  return {
    symbol,
    searched: searched.length,
    ...(candidates.length > searched.length && {
      notSearched: candidates.length - searched.length,
      says: `Only the first ${String(SYMBOL_SEARCH_FILES)} files were read: narrow it with \`under\` or \`paths\`.`,
    }),
    counts,
    references: ordered.slice(0, REFERENCE_HITS),
    ...(ordered.length > REFERENCE_HITS && { more: ordered.length - REFERENCE_HITS }),
  };
}

async function candidatesOf(
  reads: CitationReads,
  scope: { paths?: readonly string[]; under?: string },
): Promise<string[]> {
  if (scope.paths !== undefined) return scope.paths.map((path) => repoPathOf(path));
  const under =
    scope.under === undefined || scope.under === '' ? '' : `${repoPathOf(scope.under)}/`;
  const files = await reads.listWorking();
  return files.filter((path) => path.startsWith(under) && SEARCHED.test(path));
}

function repoPathOf(raw: string): string {
  const path = normalizeRepoPath(raw);
  if (path === null || path.split('/').includes('..'))
    throw new CitationReadRefused(`"${raw}" is not a repository-relative path.`);
  return path;
}
