// The citation tools (model-step-tools 5.6, 10.6): `check_citation`, `quote_at`, `locate_symbol`,
// `references` — what the gate's citation reader would answer on a citation, asked before the
// submit, and where a symbol is called, passed or re-exported. Presentation
// only: the name, the input, the description and one call into `citation-reads.ts`, paged within
// the run's result ceiling.

import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import {
  type SessionToolServer,
  ToolCallRefusedError,
} from '../../../agent-execution/core/ports/session-tools.js';
import { bindEntry, runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import {
  CitationReadRefused,
  checkCitation,
  locateSymbol,
  quoteAt,
  references,
} from '../../core/citation-reads.js';
import type { ReferenceKind } from '../../core/domain/citation/index.js';
import type { GitRunFacts } from '../../core/ports/run-git.js';

const citationTool = runTool<GitRunFacts>();

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');

async function answered(read: () => Promise<unknown>): Promise<unknown> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof CitationReadRefused) throw new ToolCallRefusedError(error.message);
    throw error;
  }
}

function pageOf(input: Record<string, unknown>): string | null {
  return typeof input['page'] === 'string' ? input['page'] : null;
}

export const checkCitationTool = citationTool({
  name: 'check_citation',
  description:
    'Whether a locator resolves in the working tree as the submit gate reads it — `path`, ' +
    '`path:12`, `path:12-20`, `path#Section`, `path — name` — with the excerpt a reviewer is ' +
    'shown; with `quote` (or the locator’s own `path:12 — text`), whether that text is at the ' +
    'place it names.',
  inputShape: {
    locator: z.string().min(1).max(500),
    quote: z.string().min(1).max(1000).optional(),
    page: PAGE,
  },
  needs: ['readWorking', 'listWorking', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await answered(() =>
        checkCitation(
          facts,
          String(input['locator']),
          typeof input['quote'] === 'string' ? input['quote'] : undefined,
        ),
      ),
      facts.responseLimit,
      pageOf(input),
    ),
});

export const quoteAtTool = citationTool({
  name: 'quote_at',
  description:
    'The exact text of a line (or `line` to `lineEnd`) of a working-tree file, numbered, with its ' +
    'locator: what to quote and cite.',
  inputShape: {
    path: z.string().min(1).max(300),
    line: z.number().int().min(1),
    lineEnd: z.number().int().min(1).optional(),
    page: PAGE,
  },
  needs: ['readWorking', 'listWorking', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await answered(() =>
        quoteAt(
          facts,
          String(input['path']),
          Number(input['line']),
          typeof input['lineEnd'] === 'number' ? input['lineEnd'] : undefined,
        ),
      ),
      facts.responseLimit,
      pageOf(input),
    ),
});

export const locateSymbolTool = citationTool({
  name: 'locate_symbol',
  description:
    'Where a symbol is in the working tree — declared (or emitted, for a log event) apart from ' +
    'only mentioned, as an `exists` claim is decided — in `paths`, or every source file under ' +
    '`under` (the whole tree by default, at most 400 files read).',
  inputShape: {
    name: z.string().min(1).max(200),
    paths: z.array(z.string().min(1).max(300)).min(1).max(50).optional(),
    under: z.string().max(300).optional(),
    page: PAGE,
  },
  needs: ['readWorking', 'listWorking', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await answered(() =>
        locateSymbol(facts, String(input['name']), {
          ...(Array.isArray(input['paths']) && { paths: input['paths'] as string[] }),
          ...(typeof input['under'] === 'string' && { under: input['under'] }),
        }),
      ),
      facts.responseLimit,
      pageOf(input),
    ),
});

const REFERENCE_KINDS = [
  'call',
  'passed',
  'import',
  're_export',
  'type',
  'reference',
  'mention',
] as const satisfies readonly ReferenceKind[];

export const referencesTool = citationTool({
  name: 'references',
  description:
    'Where a symbol is used in the working tree, its declarations left out (`locate_symbol` has ' +
    'them): each call, each place it is passed or registered (an argument, a property value), each ' +
    'import and re-export (a barrel, an alias), each use as a type — read from the parse, never a ' +
    'name in a string or comment. In `paths`, or every source file under `under` (the whole tree ' +
    'by default, at most 400 files read); `kinds` keeps only those.',
  inputShape: {
    name: z.string().min(1).max(200),
    paths: z.array(z.string().min(1).max(300)).min(1).max(50).optional(),
    under: z.string().max(300).optional(),
    kinds: z.array(z.enum(REFERENCE_KINDS)).min(1).optional(),
    page: PAGE,
  },
  needs: ['readWorking', 'listWorking', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await answered(() =>
        references(facts, String(input['name']), {
          ...(Array.isArray(input['paths']) && { paths: input['paths'] as string[] }),
          ...(typeof input['under'] === 'string' && { under: input['under'] }),
          ...(Array.isArray(input['kinds']) && { kinds: input['kinds'] as ReferenceKind[] }),
        }),
      ),
      facts.responseLimit,
      pageOf(input),
    ),
});

/** The citation tools, for the composition root's table. */
export const citationRunTools = [
  checkCitationTool,
  quoteAtTool,
  locateSymbolTool,
  referencesTool,
] as const;

// The claim verifier's reads (10.6): quoting a line, finding a declaration and its uses — never a
// gate's citation check, which a verifier does not make.
const CLAIM_VERIFIER_CITATION_TOOLS = [quoteAtTool, locateSymbolTool, referencesTool] as const;
export const CLAIM_VERIFIER_CODE_SERVER = 'rogo_code';

/** The claim verifier's server over one worktree: its citation tools, bound to its reads. */
export function claimVerifierCodeServer(
  facts: Required<Pick<GitRunFacts, 'readWorking' | 'listWorking' | 'responseLimit'>>,
): SessionToolServer {
  return {
    serverName: CLAIM_VERIFIER_CODE_SERVER,
    responseLimit: facts.responseLimit,
    tools: CLAIM_VERIFIER_CITATION_TOOLS.map((entry) => bindEntry(entry, facts)),
  };
}
