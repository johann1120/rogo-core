import { RetainedGateHistory } from './retained-gate-history.js';
// Gate trails for the comment ledger's specs (_plans/jev/jev-pilots-implementation.md 5.5): the
// payloads a gate's producer and reviewers deliver, the step folders they land in — in memory for
// `FakeGateTrails`, or on disk in a temp worktree for the history builder — and a git port that
// answers by its arguments, as the 0.5 baseline's does.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree the spec creates */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type {
  StepFolder,
  StepFolderFile,
} from '../../src/change-requests/core/gate-history/trail.js';
import {
  type ChangedFile,
  type IGitService,
  type PathCommit,
  registerGitService,
} from '../../src/shared/core/ports/GitService.port.js';

export const DOCS = '_rogo/change-requests/CR-7-retry-bound';
export const STEPS = `${DOCS}/steps`;

export const DESIGN_OPENING = 'default-cr-2--solution_architect';
export const DESIGN_GATE = 'default-cr-3';
// Two further on since the detailed design and its gate (_plans/mvp-rework/07-design-split.md),
// one back since the planning triage left the table (_plans/mvp-rework/08-planner.md), one on
// since the test decision (_plans/test-determination.md).
export const PLAN_OPENING = 'default-cr-7--release_planner';
export const PLAN_GATE = 'default-cr-8';
export const PHASE_OPENING = 'phase-1--default-phase-1--developer';
export const PHASE_GATE = 'phase-1--default-phase-2';

// A value a spec knows is there; throws when it is not.
export function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected a ${what}`);
  return value;
}

// ── Payloads ───────────────────────────────────────────────────────────────────────────────────

export function design(summary: string[], component: string): Record<string, unknown> {
  return {
    depth: 'minimal',
    context: ['A failed webhook delivery is retried forever.'],
    goals: ['Bound the webhook retry'],
    nonGoals: [],
    approach: { summary, narrative: 'The retry loop lives in one place.', diagrams: [] },
    components: [
      {
        name: component,
        change: 'modified',
        responsibility: ['Retry a failed webhook delivery.'],
        satisfies: ['R1'],
        areas: ['unmapped'],
        citations: [{ path: 'README.md', line: 1, justification: 'Documents the retry.' }],
      },
    ],
    mapProposal: [],
    interfaceChanges: [],
    dataModelChanges: [],
    decisions: [],
    derivedRequirements: [],
    alternatives: [],
    risks: [],
    assumptions: { none: true, reason: ['The bound was stated exactly.'] },
    verification: [],
    openQuestions: [],
    notAddressed: [],
    documentConformance: [],
    mustCoverEcho: [],
  };
}

export interface DesignComment {
  id: string;
  sectionId: string;
  comment: string[];
  kind: 'must_fix' | 'question' | 'suggestion';
  conditionId?: string;
}

export function designReview(
  verdict: 'approve' | 'revise',
  comments: DesignComment[] = [],
  conditions: { id: string; condition: string }[] = [],
): Record<string, unknown> {
  return {
    verdict,
    revisionId: 1,
    conditions: conditions.map((c) => ({ ...c, checkAt: 'final_review' })),
    comments: comments.map((c) => ({ doc: 'design/design.md', ...c })),
  };
}

export interface CodeFinding {
  id: string;
  file: string;
  line: number;
  finding: string[];
  severity?: 'blocking' | 'major' | 'minor';
}

export function codeReview(
  verdict: 'approve' | 'revise',
  findings: CodeFinding[] = [],
): Record<string, unknown> {
  return {
    verdict,
    findings: findings.map((f) => ({
      quote: 'for (let i = 0; i <= max; i++) {',
      category: 'correctness',
      verification: 'static_confirmed',
      severity: 'major',
      ...f,
    })),
    summary: [verdict === 'approve' ? 'Approve.' : 'Revise: see the findings.'],
  };
}

export function planReview(
  verdict: 'approve' | 'revise',
  comments: { id: string; phaseId?: string; comment: string[]; kind?: string }[] = [],
): Record<string, unknown> {
  return { verdict, comments: comments.map((c) => ({ kind: 'must_fix', ...c })) };
}

export function developer(
  summary: string[],
  files: [filePath: string, isTest: boolean][],
): Record<string, unknown> {
  return {
    summary,
    fileChanges: files.map(([filePath, isTest]) => ({
      filePath,
      operation: 'modify',
      isTest,
      summary: ['changed'],
    })),
  };
}

// A result.json as each delivery mode commits it: the executor pretty-prints the payload
// (`resultFilesFor`); a hosted session's scribe and a person's own editor write it as they will.
export type DeliveryMode = 'headless' | 'hosted' | 'user_session';

export function resultJson(payload: unknown, mode: DeliveryMode = 'headless'): string {
  switch (mode) {
    case 'headless': {
      return `${JSON.stringify(payload, null, 2)}\n`;
    }
    case 'hosted': {
      return JSON.stringify(payload);
    }
    case 'user_session': {
      return `${JSON.stringify(payload, null, 4)}\n\n`;
    }
  }
}

// ── Folders ────────────────────────────────────────────────────────────────────────────────────

// One file of a step folder, committed at `at` (sha `sha-<at>`, padded) or never (`at: null`).
export interface TrailFile {
  // `<stepId>/cycle-<n>/<file>`, under the CR's steps folder.
  rel: string;
  content: string;
  at: number | null;
}

export const shaAt = (at: number): string => `sha${String(at)}`.padEnd(40, '0');

export function file(
  stepId: string,
  cycle: number,
  name: string,
  content: string,
  at: number | null,
): TrailFile {
  return { rel: `${stepId}/cycle-${String(cycle)}/${name}`, content, at };
}

// The files as `StepFolder`s, for `FakeGateTrails`.
export function foldersOf(files: readonly TrailFile[]): StepFolder[] {
  const byFolder = new Map<string, { stepId: string; cycle: number; files: StepFolderFile[] }>();
  for (const f of files) {
    const [stepId = '', cycleDir = '', name = ''] = f.rel.split('/');
    const cycle = Number(cycleDir.replace('cycle-', ''));
    const key = `${stepId}/${String(cycle)}`;
    const folder = byFolder.get(key) ?? { stepId, cycle, files: [] };
    folder.files.push({
      name,
      content: f.content,
      committedAt: f.at,
      ...(f.at !== null && { commitSha: shaAt(f.at) }),
    });
    byFolder.set(key, folder);
  }
  return [...byFolder.values()];
}

export const retainedByWorktree = new Map<string, RetainedGateHistory>();

// The files written into a worktree, and their commits as `lastCommits` answers them.
export async function writeTrail(
  worktree: string,
  files: readonly TrailFile[],
  steps: string = STEPS,
  crId = 'cr-7',
): Promise<Map<string, PathCommit>> {
  const retained = new RetainedGateHistory(crId, 'phase-row-1');
  retainedByWorktree.set(worktree, retained);
  const commits = new Map<string, PathCommit>();
  for (const f of files) {
    retained.put(
      `${steps}/${f.rel}`,
      f.content,
      f.at === null ? undefined : { sha: shaAt(f.at), at: f.at },
    );
    const abs = path.join(worktree, steps, f.rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, f.content);
    if (f.at !== null) commits.set(`${steps}/${f.rel}`, { sha: shaAt(f.at), at: f.at });
  }
  return commits;
}

// The git port, answering by its arguments: the step commits for the steps folder, the CR docs
// committed under a prefix, the working-tree rows against the branch head, the rows between two
// commits, a file's diff, and the CR's worktree.
export function stubGit(opts: {
  worktree: string;
  commits: ReadonlyMap<string, PathCommit>;
  committed?: ReadonlyMap<string, readonly string[]>;
  worktreeRows?: readonly ChangedFile[];
  diffRows?: (from: string) => readonly ChangedFile[];
  fileDiffs?: ReadonlyMap<string, string>;
  // The CR's steps folder, repo-relative; the fixture CR's by default.
  steps?: string;
}): Partial<IGitService> {
  const retained = retainedByWorktree.get(opts.worktree);
  retained?.documents(
    [...(opts.committed?.values() ?? [])].flat(),
    (opts.diffRows?.(shaAt(100)) ?? []).map((row) => row.path),
  );
  const steps = opts.steps ?? STEPS;
  const stub: Partial<IGitService> = {
    resolveWorktreePath: () => Promise.resolve(opts.worktree),
    lastCommits: (_wt: string, prefix: string) =>
      Promise.resolve(prefix === steps ? new Map(opts.commits) : new Map<string, PathCommit>()),
    listCommittedFiles: (_wt: string, prefix: string) =>
      Promise.resolve([...(opts.committed?.get(prefix) ?? [])]),
    headSha: () => Promise.resolve('h'.repeat(40)),
    changedFiles: (_repo: string, _cr: string, from: string, to: string | null) =>
      Promise.resolve(
        to === null ? [...(opts.worktreeRows ?? [])] : [...(opts.diffRows?.(from) ?? [])],
      ),
    fileDiff: (_repo: string, _cr: string, _from: string, _to: string | null, rel: string) =>
      Promise.resolve({ diff: opts.fileDiffs?.get(rel) ?? '', truncated: false }),
  };
  registerGitService(stub as IGitService);
  return stub;
}
