// A run's search and listing of its working tree: `search_files` and `list_files`, beside
// `read_file` (`git.ts`) — what a step reads its repository with in place of a shell's `grep`,
// `find` and `ls`. Read-only, repository-relative paths, answered from the run's own reads
// (`listWorking`, `readWorking`): ignored files and build output are not listed, and one is read
// only when its path is asked for by name. Every answer is paged within the run's result ceiling.

import path from 'node:path';
import { errorMessage, isUnder, normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import {
  cursorOf,
  fitsResponseLimit,
  pageItems,
  parseCursor,
} from '../../../agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolDefinition } from '../../../agent-execution/core/ports/session-tools.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { bindEntry, runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import type { GitRunFacts } from '../../core/ports/run-git.js';
import { readFileTool } from './git.js';

const searchTool = runTool<GitRunFacts>();

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');
const PREFIX = z
  .string()
  .max(300)
  .optional()
  .describe('A directory or file, repository-relative: only paths at or under it. Absent: all.');
const GLOB = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    'A glob over the repository-relative path, such as `**/*.spec.ts`; one without a `/` matches ' +
      'the file name in any directory (`*.md`).',
  );

/** The bounds one `search_files` call works within. */
export const SEARCH_BOUNDS = {
  // The matches one answer holds at most; the result ceiling may end it sooner.
  matches: 200,
  // The files one call reads at most.
  files: 400,
  // A file larger than this is not searched.
  fileChars: 1_000_000,
  // A line is matched on its first characters only, and shown cut to `shownChars`.
  lineChars: 400,
  shownChars: 300,
  // What a regular expression may hold: its length and its repetitions.
  patternChars: 200,
  repetitions: 3,
  // The time one call searches for, checked between lines; the answer's `next` carries on.
  budgetMs: 2000,
} as const;

function repoPrefix(raw: unknown): string {
  if (raw === undefined) return '';
  const prefix = typeof raw === 'string' ? normalizeRepoPath(raw) : null;
  if (prefix === null)
    throw new ToolCallRefusedError(
      `${JSON.stringify(raw)} is not a repository-relative path inside the repository.`,
    );
  return prefix;
}

function globOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.startsWith('/') || raw.split('/').includes('..'))
    throw new ToolCallRefusedError(
      `"${raw}" is not a glob over repository-relative paths: no leading "/" and no "..".`,
    );
  return raw.includes('/') ? raw : `**/${raw}`;
}

// The listed paths at or under `prefix` that match `glob`; a file asked for by its own path is
// there even when the listing leaves it out (an ignored file, read by name).
async function pathsOf(
  facts: Required<Pick<GitRunFacts, 'listWorking' | 'readWorking'>>,
  prefix: string,
  glob: string | null,
): Promise<string[]> {
  const working = await facts.listWorking();
  const listed = working.filter(
    (file) => isUnder(file, prefix) && (glob === null || path.posix.matchesGlob(file, glob)),
  );
  if (listed.length > 0 || prefix === '') return listed;
  return (await facts.readWorking(prefix)) === null ? [] : [prefix];
}

export const listFilesTool = searchTool({
  name: 'list_files',
  description:
    "The working tree's files, repository-relative, sorted, paged: all of them, or those at or " +
    'under `prefix`, or those matching `glob`. Ignored files and build output are left out; one ' +
    'is listed when `prefix` is its own path.',
  inputShape: { prefix: PREFIX, glob: GLOB, page: PAGE },
  needs: ['listWorking', 'readWorking', 'responseLimit'],
  bind: (facts) => async (input) => {
    const prefix = repoPrefix(input['prefix']);
    const paths = await pathsOf(facts, prefix, globOf(input['glob']));
    return pageItems(paths, {
      cursor: typeof input['page'] === 'string' ? input['page'] : null,
      limit: facts.responseLimit,
      render: (page) => ({ total: page.total, paths: page.items, next: page.next }),
    });
  },
});

const ESCAPE = /[.*+?^${}()|[\]\\]/gu;

type PatternToken = 'backreference' | 'group_end' | 'repeat' | 'other';

// A regular expression as the tokens its bound reads: an escape is one token, a character class
// one, so a `*` or a `)` inside either is not counted.
function patternTokens(pattern: string): PatternToken[] {
  const tokens: PatternToken[] = [];
  let at = 0;
  while (at < pattern.length) {
    const char = pattern.charAt(at);
    if (char === '\\') {
      const next = pattern.charAt(at + 1);
      tokens.push(/[1-9k]/u.test(next) ? 'backreference' : 'other');
      at += 2;
    } else if (char === '[') {
      at = classEnd(pattern, at) + 1;
      tokens.push('other');
    } else {
      tokens.push(tokenOf(char));
      at += 1;
    }
  }
  return tokens;
}

// The index of the `]` that closes the class opened at `start`, or the pattern's end.
function classEnd(pattern: string, start: number): number {
  let at = start + 1;
  while (at < pattern.length && pattern.charAt(at) !== ']')
    at += pattern.charAt(at) === '\\' ? 2 : 1;
  return at;
}

function tokenOf(char: string): PatternToken {
  if (char === ')') return 'group_end';
  return char === '*' || char === '+' || char === '{' ? 'repeat' : 'other';
}

// What a regular expression is refused for, or null: a repeated group, a backreference, or more
// repetitions than the bound. Without them a match of one line is polynomial in its length, and
// the line is cut (`SEARCH_BOUNDS.lineChars`).
export function unboundedPattern(pattern: string): string | null {
  const tokens = patternTokens(pattern);
  if (tokens.includes('backreference')) return 'a backreference (`\\1`, `\\k<name>`) is not taken';
  if (tokens.some((token, at) => token === 'repeat' && tokens[at - 1] === 'group_end'))
    return 'a repeated group (`(…)*`, `(…)+`, `(…){n}`) is not taken: repeat a character or a class';
  return tokens.filter((token) => token === 'repeat').length > SEARCH_BOUNDS.repetitions
    ? `more than ${String(SEARCH_BOUNDS.repetitions)} repetitions (\`*\`, \`+\`, \`{n}\`) are not taken: search for a narrower text`
    : null;
}

function matcherOf(input: Record<string, unknown>): RegExp {
  const query = typeof input['query'] === 'string' ? input['query'] : '';
  const flags = input['ignoreCase'] === true ? 'iu' : 'u';
  if (input['regex'] !== true) {
    // eslint-disable-next-line security/detect-non-literal-regexp -- the query, escaped: a literal text
    return new RegExp(query.replaceAll(ESCAPE, String.raw`\$&`), flags);
  }
  const refused = unboundedPattern(query);
  if (refused !== null)
    throw new ToolCallRefusedError(`The regular expression is refused: ${refused}.`);
  try {
    // eslint-disable-next-line security/detect-non-literal-regexp -- bounded by `unboundedPattern` and the line cut
    return new RegExp(query, flags);
  } catch (error) {
    throw new ToolCallRefusedError(
      `"${query}" is not a regular expression: ${errorMessage(error)}`,
    );
  }
}

interface Match {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

interface SearchAnswer {
  readonly files: number;
  readonly matches: readonly Match[];
  readonly notSearched?: readonly string[];
  readonly next: string | null;
}

// One call's search: what it has found, what it left out, and the bounds it stops at.
class Search {
  readonly matches: Match[] = [];
  readonly skipped: string[] = [];
  private readonly deadline = Date.now() + SEARCH_BOUNDS.budgetMs;

  constructor(
    private readonly matcher: RegExp,
    private readonly files: number,
    private readonly fits: (value: unknown) => boolean,
  ) {}

  answer(next: string | null, matches: readonly Match[] = this.matches): SearchAnswer {
    return {
      files: this.files,
      matches,
      ...(this.skipped.length > 0 && { notSearched: this.skipped }),
      next,
    };
  }

  // The lines of one file from `fromLine`; the cursor the call stops at when a bound is reached
  // (the time, the matches an answer holds, the result ceiling), else null.
  lines(file: number, path: string, lines: readonly string[], fromLine: number): string | null {
    for (let line = fromLine; line < lines.length; line += 1) {
      const here = cursorOf({ item: file, piece: line });
      if (Date.now() > this.deadline) return here;
      const text = lines.at(line) ?? '';
      if (!this.matcher.test(text.slice(0, SEARCH_BOUNDS.lineChars))) continue;
      const match = { path, line: line + 1, text: text.slice(0, SEARCH_BOUNDS.shownChars) };
      if (this.full(match, here)) return here;
      this.matches.push(match);
    }
    return null;
  }

  private full(match: Match, here: string): boolean {
    return (
      this.matches.length >= SEARCH_BOUNDS.matches ||
      !this.fits(this.answer(here, [...this.matches, match]))
    );
  }
}

// A file's lines, or null when it is not searched: not there, too large, or not a text.
async function searchableLines(
  facts: Required<Pick<GitRunFacts, 'readWorking'>>,
  file: string,
  skipped: string[],
): Promise<string[] | null> {
  const content = await facts.readWorking(file);
  if (content === null) return null;
  if (content.length > SEARCH_BOUNDS.fileChars || content.includes('\0')) {
    skipped.push(file);
    return null;
  }
  return splitLines(content);
}

export const searchFilesTool = searchTool({
  name: 'search_files',
  description:
    "Search the working tree's files for a text: every line holding `query`, as path, line " +
    'number and the line. `regex: true` reads `query` as a regular expression (no repeated ' +
    'group, no backreference); `ignoreCase` matches either case. Narrow it with `prefix` and ' +
    '`glob`. Ignored files and build output are not searched unless `prefix` is the file ' +
    'itself. One call reads a bounded number of files: `next` carries the search on.',
  inputShape: {
    query: z.string().min(1).max(SEARCH_BOUNDS.patternChars),
    regex: z.boolean().optional(),
    ignoreCase: z.boolean().optional(),
    prefix: PREFIX,
    glob: GLOB,
    page: PAGE,
  },
  needs: ['listWorking', 'readWorking', 'responseLimit'],
  bind: (facts) => async (input) => {
    const matcher = matcherOf(input);
    const paths = await pathsOf(facts, repoPrefix(input['prefix']), globOf(input['glob']));
    const start = parseCursor(typeof input['page'] === 'string' ? input['page'] : null);
    if (start.item > paths.length)
      throw new ToolCallRefusedError(
        `The cursor ${cursorOf(start)} is past the end: there are ${String(paths.length)} files.`,
      );
    const search = new Search(matcher, paths.length, fitsResponseLimit(facts.responseLimit));
    const last = Math.min(paths.length, start.item + SEARCH_BOUNDS.files);
    for (let at = start.item; at < last; at += 1) {
      const file = paths.at(at) ?? '';
      const lines = await searchableLines(facts, file, search.skipped);
      if (lines === null) continue;
      const stop = search.lines(at, file, lines, at === start.item ? start.piece : 0);
      if (stop !== null) return search.answer(stop);
    }
    return search.answer(last < paths.length ? cursorOf({ item: last, piece: 0 }) : null);
  },
});

export const searchRunTools = [searchFilesTool, listFilesTool];

/**
 * `read_file`, `search_files` and `list_files` over one working tree: what a run reads it with
 * where its harness has no tool of its own (`WorkingTreeTools`).
 */
export function workingTreeReadTools(
  facts: Required<Pick<GitRunFacts, 'readWorking' | 'listWorking' | 'responseLimit'>>,
): SessionToolDefinition[] {
  return [readFileTool, searchFilesTool, listFilesTool].map((entry) => bindEntry(entry, facts));
}
