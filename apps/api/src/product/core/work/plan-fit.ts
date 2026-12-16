// Cohesion and deliverability are judged for the complete work item. Several product-area links
// or functional areas alone never imply a split. New-area duplication is checked with hierarchy
// context; malformed or incomplete answers are refused, never silently treated as clean.

import type { PlanFitAnswer, PlanFitResult, PlanGrid, PlanProblem } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import type { PlanFitJudge, PlanFitQuestion, PlanFitReply } from '../ports/PlanFitJudge.port.js';

// Tries of one judgement: the first, and one more told why the first was refused.
export const PLAN_FIT_TRIES = 2;

// What the judge reads: the scope and native area hierarchy.
export interface PlanFitContext {
  readonly scope: PlanFitQuestion['scope'];
  readonly existing: PlanFitQuestion['existing'];
}

export interface PlanFitOutcome {
  readonly fit: PlanFitResult;
  readonly errors: PlanProblem[];
  readonly warnings: PlanProblem[];
}

const CAUSES = {
  timeout: 'timed out',
  failed: 'failed',
  no_model: 'has no model configured (`ask.plan_fit_judge`)',
} as const;

const uniquePhases = (grid: PlanGrid) => [...new Map(grid.phases.map((p) => [p.id, p])).values()];

export function questionOf(
  grid: PlanGrid,
  context: PlanFitContext,
  refused?: string,
): PlanFitQuestion {
  return {
    scope: context.scope,
    planTitle: grid.plan.title,
    formatVersion: 2,
    phases: uniquePhases(grid).map(({ id, title, summary, workItemRef }) => ({
      id,
      title,
      summary,
      workItemRef,
    })),
    areas: grid.areas.map(({ ref, title, areaId, parentRef, description }) => ({
      ref,
      title,
      areaId,
      parentRef,
      description,
    })),
    workItems: grid.workItems.map(
      ({ ref, productAreaRefs, kind, title, description, guidance, phaseIds }) => ({
        ref,
        productAreaRefs,
        kind,
        title,
        description,
        guidance,
        phaseIds,
      }),
    ),
    existing: context.existing,
    ...(refused !== undefined && { refused }),
  };
}

// ── coverage ──────────────────────────────────────────────────────────────────

// Each of `expected` once, and nothing else; the issues in words.
function coverage(kind: string, expected: readonly string[], given: readonly string[]): string[] {
  const issues: string[] = [];
  const known = new Set(expected);
  const seen = new Set<string>();
  for (const ref of given) {
    if (!known.has(ref)) issues.push(`${kind} ${ref} is not in the plan`);
    else if (seen.has(ref)) issues.push(`${kind} ${ref} has two verdicts`);
    seen.add(ref);
  }
  const missing = expected.filter((ref) => !seen.has(ref));
  if (missing.length > 0) issues.push(`no verdict for ${kind} ${missing.join(', ')}`);
  return issues;
}

function areaIssues(context: PlanFitContext, answer: PlanFitAnswer): string[] {
  const existing = new Set(context.existing.map((area) => area.id));
  return answer.newAreas
    .filter(
      (verdict) =>
        verdict.verdict === 'duplicate_of' &&
        (verdict.of === undefined || !existing.has(verdict.of)),
    )
    .map((verdict) => `${verdict.area} duplicate_of names no area of the product`);
}

function itemIssues(grid: PlanGrid, answer: PlanFitAnswer): string[] {
  const items = new Map(grid.workItems.map((i) => [i.ref, i]));
  const issues: string[] = [];
  for (const verdict of answer.workItems) {
    const other = verdict.with;
    if (
      verdict.verdict === 'merge_with' &&
      (other === undefined || other === verdict.workItem || !items.has(other))
    ) {
      issues.push(`${verdict.workItem} merge_with names no other work item of the plan`);
    }
    const phaseIds = items.get(verdict.workItem)?.phaseIds ?? [];
    if (
      verdict.verdict === 'split' &&
      verdict.atPhase !== undefined &&
      phaseIds.indexOf(verdict.atPhase) < 1
    ) {
      issues.push(
        `${verdict.workItem} split at ${verdict.atPhase}: not one of its phases after the first`,
      );
    }
  }
  return issues;
}

// Why an answer that fits the schema is refused; null when it covers the plan.
export function coverageRefusal(
  grid: PlanGrid,
  context: PlanFitContext,
  answer: PlanFitAnswer,
): string | null {
  const issues = [
    ...coverage(
      'new area',
      grid.areas.filter((area) => area.areaId === null).map((area) => area.ref),
      answer.newAreas.map((verdict) => verdict.area),
    ),
    ...coverage(
      'work item',
      grid.workItems.map((i) => i.ref),
      answer.workItems.map((a) => a.workItem),
    ),
    ...areaIssues(context, answer),
    ...itemIssues(grid, answer),
  ];
  return issues.length === 0 ? null : issues.join('; ');
}

// ── what the answer means ─────────────────────────────────────────────────────

interface Found {
  errors: PlanProblem[];
  warnings: PlanProblem[];
}

function titleOf(context: PlanFitContext, id: string | undefined): string {
  const area = context.existing.find((row) => row.id === id);
  return area === undefined ? (id ?? '') : `"${area.title}" (${area.id})`;
}

function areaFindings(
  grid: PlanGrid,
  context: PlanFitContext,
  answer: PlanFitAnswer,
  found: Found,
) {
  for (const verdict of answer.newAreas) {
    if (verdict.verdict !== 'duplicate_of') continue;
    const area = grid.areas.find((area) => area.ref === verdict.area);
    found.errors.push({
      code: 'fit_duplicate_of',
      message: `${verdict.area} "${area?.title ?? ''}" duplicates product area ${titleOf(context, verdict.of)}: ${verdict.reason}`,
      at: verdict.area,
    });
  }
}

function itemFindings(answer: PlanFitAnswer, found: Found) {
  for (const verdict of answer.workItems) {
    const at = verdict.atPhase === undefined ? '' : ` at ${verdict.atPhase}`;
    if (verdict.verdict === 'split' && verdict.needsMoreThanOnePr === true) {
      found.errors.push({
        code: 'fit_split',
        message: `${verdict.workItem} needs more than one pull request: split it${at} into more work items — ${verdict.reason}`,
        at: verdict.workItem,
      });
    } else if (verdict.verdict === 'split') {
      found.warnings.push({
        code: 'fit_split',
        message: `${verdict.workItem} could be split${at}: ${verdict.reason}`,
        at: verdict.workItem,
      });
    } else if (verdict.verdict === 'merge_with') {
      found.warnings.push({
        code: 'fit_merge_with',
        message: `${verdict.workItem} could be one work item with ${verdict.with ?? ''}: ${verdict.reason}`,
        at: verdict.workItem,
      });
    }
  }
}

// The answer's errors and warnings, each error an override names moved to the warnings with the
// person's reason.
export function fitProblems(
  grid: PlanGrid,
  context: PlanFitContext,
  answer: PlanFitAnswer,
): { errors: PlanProblem[]; warnings: PlanProblem[] } {
  const found: Found = { errors: [], warnings: [] };
  areaFindings(grid, context, answer, found);
  itemFindings(answer, found);
  const errors: PlanProblem[] = [];
  const warnings = [...found.warnings];
  for (const problem of found.errors) {
    const override = grid.overrides.find(
      (o) => o.on.ref === problem.at && o.finding === problem.code && o.reason.trim() !== '',
    );
    if (override === undefined) errors.push(problem);
    else warnings.push({ ...problem, overriddenBy: override.reason.trim() });
  }
  return { errors, warnings };
}

function notChecked(cause: string): PlanFitOutcome {
  return { fit: { status: 'not_checked', cause }, errors: [], warnings: [] };
}

// The coverage check handed to the judge, remembering why it last refused.
function trackedCoverage(grid: PlanGrid, context: PlanFitContext) {
  let last: string | null = null;
  return {
    accept: (answer: PlanFitAnswer): string | null => {
      last = coverageRefusal(grid, context, answer);
      return last;
    },
    last: (): string | null => last,
  };
}

export async function judgePlanFit(
  grid: PlanGrid,
  context: PlanFitContext,
  judge?: PlanFitJudge,
  signal?: AbortSignal,
): Promise<PlanFitOutcome> {
  if (judge === undefined) return notChecked('no fit judge is wired');
  let refused = 'the answer did not have the shape asked for';
  for (let attempt = 1; attempt <= PLAN_FIT_TRIES; attempt += 1) {
    const tracked = trackedCoverage(grid, context);
    const question = questionOf(grid, context, attempt === 1 ? undefined : refused);
    let reply: PlanFitReply;
    try {
      reply = await judge.judge(question, tracked.accept, signal);
    } catch (error) {
      // Never thrown on: the cause is the fit's, named.
      return notChecked(`the judge failed: ${errorMessage(error)}`);
    }
    if (reply.ok) {
      return {
        fit: { status: 'checked', answer: reply.answer },
        ...fitProblems(grid, context, reply.answer),
      };
    }
    if (reply.cause !== 'invalid') return notChecked(`the judge ${CAUSES[reply.cause]}`);
    refused = tracked.last() ?? 'the answer did not have the shape asked for';
  }
  return notChecked(`the judge's answer was refused ${String(PLAN_FIT_TRIES)} times: ${refused}`);
}
