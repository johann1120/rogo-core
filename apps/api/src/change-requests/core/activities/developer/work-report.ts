import { DERIVED_REPORT_VERSION } from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { DEFAULT_SPEC_PATTERNS } from '../../../../shared/core/domain/spec-patterns.js';
import { isTestFile } from '../../../../shared/core/domain/test-files.js';
import type { TreeChange } from '../../../../shared/core/ports/GitService.port.js';
import { isReviewableChange } from '../../domain/worktree-path-policy.js';
import { reviseOf, reviseWorkOf } from '../../review-protocol/revise-base.js';

import type { DeveloperGateContext } from './gate.js';
import type { FileOperation, SubmittedFileChange } from './schema.js';

type WorkContext = Pick<
  DeveloperGateContext,
  'phaseWork' | 'specPatterns' | 'revise' | 'plannedStepIds'
>;

const pathOf = (raw: string): string => normalizeRepoPath(raw) ?? raw;

export function fileChangesOfTree(
  changes: readonly TreeChange[],
  specPatterns: readonly string[],
  summaries: ReadonlyMap<string, readonly string[]> = new Map(),
): SubmittedFileChange[] {
  const rows = new Map<string, FileOperation>();
  for (const change of changes) {
    if (change.status === 'renamed' && change.from !== undefined) {
      rows.set(pathOf(change.from), 'delete');
    }
    rows.set(pathOf(change.path), operationOf(change.status));
  }
  return [...rows]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([filePath, operation]) => ({
      filePath,
      operation,
      isTest: isTestFile(filePath, specPatterns),
      summary: [...(summaries.get(filePath) ?? [])],
    }));
}

function operationOf(status: TreeChange['status']): FileOperation {
  if (status === 'deleted') return 'delete';
  return status === 'modified' ? 'modify' : 'create';
}

export function withDerivedReport(
  raw: Record<string, unknown>,
  ctx: WorkContext,
): Record<string, unknown> {
  const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'revisedPaths'));
  const revised = revisedPathsOf(ctx);
  const report = { ...rest, ...(revised !== null && { revisedPaths: revised }) };
  const work = ctx.phaseWork;
  if (work === undefined || work === null)
    return revised === null && !('revisedPaths' in raw) ? raw : report;
  return {
    ...report,
    fileChanges: fileChangesOfTree(
      work.changes,
      ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS,
      summariesOf(raw['fileChanges']),
    ),
    reportVersion: DERIVED_REPORT_VERSION,
  };
}

function revisedPathsOf(ctx: WorkContext): string[] | null {
  const changes = reviseWorkOf(ctx)?.treeChanges;
  if (changes === undefined || changes === null) return null;
  return [
    ...new Set(
      changes
        .flatMap((change) =>
          change.from === undefined
            ? [pathOf(change.path)]
            : [pathOf(change.path), pathOf(change.from)],
        )
        .filter((file) => isReviewableChange(file)),
    ),
  ].toSorted((a, b) => a.localeCompare(b));
}

function summaryLines(summary: unknown): string[] {
  if (typeof summary === 'string') return [summary];
  return Array.isArray(summary)
    ? summary.filter((line): line is string => typeof line === 'string')
    : [];
}

function summariesOf(sent: unknown): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  if (!Array.isArray(sent)) return out;
  for (const entry of sent) {
    if (!isRecord(entry) || typeof entry['filePath'] !== 'string') continue;
    const lines = summaryLines(entry['summary']);
    if (lines.length > 0) out.set(pathOf(entry['filePath']), lines);
  }
  return out;
}

export function withCarriedSteps(
  raw: Record<string, unknown>,
  ctx: WorkContext,
): Record<string, unknown> {
  const base = reviseOf(ctx)?.basePayload;
  const planned = new Set<unknown>(ctx.plannedStepIds);
  const accepted = (isRecord(base) ? stepRows(base['steps']) : []).filter((row) =>
    planned.has(row['step']),
  );
  if (accepted.length === 0) return raw;
  const sent = stepRows(raw['steps']);
  const sentIds = new Set(sent.map((row) => row['step']));
  const merged = [...accepted.filter((row) => !sentIds.has(row['step'])), ...sent];
  const order = new Map(accepted.map((row, index) => [row['step'], index]));
  return {
    ...raw,
    steps: merged.toSorted(
      (a, b) => (order.get(a['step']) ?? merged.length) - (order.get(b['step']) ?? merged.length),
    ),
  };
}

function stepRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => isRecord(row))
    : [];
}
