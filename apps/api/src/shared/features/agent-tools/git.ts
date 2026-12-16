// Git's tool layer (model-step-tools 4.1): `diff`, `file_at`, `history`, `read_file` — a run's
// reads of its own repository by refs and paths, in place of raw `git` in a shell. Presentation
// only: the name, the input shape, the description and one call into the run's `RunGitReads`; a
// named scope is resolved by the change request (`resolveScope`), every long answer paged within
// the run's result ceiling.

import { normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import {
  DIFF_SPLIT,
  pagedResult,
  pageItems,
  TEXT_SPLIT,
} from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import {
  type GitRunFacts,
  RUN_SCOPES,
  type RunScope,
  type ScopeRange,
} from '../../core/ports/run-git.js';

const gitTool = runTool<GitRunFacts>();

const PAGE = z
  .string()
  .max(20)
  .optional()
  .describe('Only to read on: the `next` an earlier answer to the same input returned.');
const SCOPE = z
  .enum(RUN_SCOPES)
  .optional()
  .describe(
    'cr: the whole change against its base (the default). phase: the running phase. ' +
      'since_review: since the tree the last review judged. target_since_base: what landed on ' +
      'the target branch since the change began.',
  );
const REF = z
  .string()
  .min(4)
  .max(80)
  .regex(/^[\w./-]+$/u);
const HISTORY_LIMIT = 30;

// A repository-relative path, or a refusal naming why.
function repoPath(raw: unknown): string {
  const path = typeof raw === 'string' ? normalizeRepoPath(raw) : null;
  if (path === null || path.split('/').includes('..'))
    throw new ToolCallRefusedError(
      `"${String(raw)}" is not a repository-relative path inside the repository.`,
    );
  return path;
}

async function rangeOf(
  facts: { resolveScope: (scope: RunScope) => Promise<ScopeRange> },
  input: Record<string, unknown>,
): Promise<ScopeRange> {
  const from = input['from'];
  if (typeof from === 'string') {
    const to = input['to'];
    return { from, to: typeof to === 'string' ? to : null };
  }
  const scope = (input['scope'] as RunScope | undefined) ?? 'cr';
  return await facts.resolveScope(scope);
}

// `<n>: <line>` from line `start` (1-based).
function numbered(text: string, start = 1): string {
  return splitLines(text)
    .map((line, index) => `${String(start + index)}: ${line}`)
    .join('\n');
}

export const diffTool = gitTool({
  name: 'diff',
  description:
    'What changed, from git: with no `path`, every changed file and its counts; with `path`, ' +
    "that file's unified diff, paged by hunk. Name a `scope` (the change against its base by " +
    'default), or `from` / `to` refs; `to` absent is the working tree, untracked files included.',
  inputShape: {
    scope: SCOPE,
    from: REF.optional(),
    to: REF.optional(),
    path: z.string().min(1).max(300).optional(),
    page: PAGE,
  },
  needs: ['git', 'resolveScope', 'responseLimit'],
  bind: (facts) => async (input) => {
    const range = await rangeOf(facts, input);
    const page = typeof input['page'] === 'string' ? input['page'] : null;
    if (input['path'] === undefined) {
      const files = await facts.git.changedFiles(range.from, range.to);
      return pagedResult({ ...range, files }, facts.responseLimit, page);
    }
    const path = repoPath(input['path']);
    const diff = await facts.git.fileDiff(range.from, range.to, path);
    return pageItems([diff.diff], {
      cursor: page,
      limit: facts.responseLimit,
      split: DIFF_SPLIT,
      render: (piece) => ({
        ...range,
        path,
        diff: piece.items.join(''),
        truncated: diff.truncated,
        next: piece.next,
      }),
    });
  },
});

export const fileAtTool = gitTool({
  name: 'file_at',
  description:
    "One file as it was at a ref — a commit, the change's base, a branch tip — with numbered " +
    'lines, paged. Null content: the file is not there at that ref.',
  inputShape: {
    path: z.string().min(1).max(300),
    ref: REF.optional().describe('A sha or ref; absent, the start of `scope`.'),
    scope: SCOPE,
    page: PAGE,
  },
  needs: ['git', 'resolveScope', 'responseLimit'],
  bind: (facts) => async (input) => {
    const path = repoPath(input['path']);
    const scoped =
      typeof input['ref'] === 'string'
        ? null
        : await facts.resolveScope((input['scope'] as RunScope | undefined) ?? 'cr');
    const ref = scoped === null ? String(input['ref']) : scoped.from;
    const content = await facts.git.fileAt(ref, path);
    if (content === null) return { path, ref, content: null };
    return pageItems([numbered(content)], {
      cursor: typeof input['page'] === 'string' ? input['page'] : null,
      limit: facts.responseLimit,
      split: TEXT_SPLIT,
      render: (piece) => ({ path, ref, content: piece.items.join(''), next: piece.next }),
    });
  },
});

export const historyTool = gitTool({
  name: 'history',
  description:
    'The commits of a range, newest first: a `scope` (the change by default) or `from` / `to` ' +
    'refs. With `sha`, that one commit: its files and counts, and with `path` its diff of that ' +
    'file.',
  inputShape: {
    scope: SCOPE,
    from: REF.optional(),
    to: REF.optional(),
    sha: REF.optional(),
    path: z.string().min(1).max(300).optional(),
    page: PAGE,
  },
  needs: ['git', 'resolveScope', 'responseLimit'],
  bind: (facts) => async (input) => {
    const page = typeof input['page'] === 'string' ? input['page'] : null;
    const sha = input['sha'];
    if (typeof sha === 'string') {
      const parent = await facts.git.parentOf(sha);
      if (parent === null) return { sha, parent: null, files: [] };
      if (input['path'] !== undefined) {
        const path = repoPath(input['path']);
        const diff = await facts.git.fileDiff(parent, sha, path);
        return pagedResult({ sha, parent, path, ...diff }, facts.responseLimit, page);
      }
      return pagedResult(
        { sha, parent, files: await facts.git.changedFiles(parent, sha) },
        facts.responseLimit,
        page,
      );
    }
    const range = await rangeOf(facts, input);
    // The commits stop at the branch head: the working tree has none.
    const to = range.to ?? 'HEAD';
    const commits = await facts.git.history(range.from, to, HISTORY_LIMIT);
    return pagedResult({ from: range.from, to, ...commits }, facts.responseLimit, page);
  },
});

export const readFileTool = gitTool({
  name: 'read_file',
  description:
    'One file of the working tree with numbered lines, as a citation counts them, paged; ' +
    '`fromLine` and `lineCount` narrow it. Null content: the file is not there.',
  inputShape: {
    path: z.string().min(1).max(300),
    fromLine: z.number().int().min(1).optional(),
    lineCount: z.number().int().min(1).max(5000).optional(),
    page: PAGE,
  },
  needs: ['readWorking', 'responseLimit'],
  bind: (facts) => async (input) => {
    const path = repoPath(input['path']);
    const content = await facts.readWorking(path);
    if (content === null) return { path, content: null };
    const lines = splitLines(content);
    const from = typeof input['fromLine'] === 'number' ? input['fromLine'] : 1;
    const count = typeof input['lineCount'] === 'number' ? input['lineCount'] : lines.length;
    const slice = lines.slice(from - 1, from - 1 + count).join('\n');
    return pageItems([numbered(slice, from)], {
      cursor: typeof input['page'] === 'string' ? input['page'] : null,
      limit: facts.responseLimit,
      split: TEXT_SPLIT,
      render: (piece) => ({
        path,
        lines: lines.length,
        content: piece.items.join(''),
        next: piece.next,
      }),
    });
  },
});

export const gitRunTools = [diffTool, fileAtTool, historyTool, readFileTool];
