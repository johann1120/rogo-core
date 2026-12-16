// What a change request held when one of its designs (a detailed design, or a high-level design —
// the `producer`) was delivered, read back out of the CR branch's history (the commits Rogo makes
// per accepted step: "rogo: <activity> result for CR-<n> (step <stepKey>/cycle-<n>)") — the inputs
// the producer's `buildGateContext` read from the database at the time:
//
//   priorOutputs   `request_intake`, `design_triage` and, for a detailed design,
//                  `solution_architect`: each the newest accepted result of its step before the
//                  delivery, with the fields its contract hoists beside the payload
//                  (`deriveRouting`, `proposedAreasOf` — the contracts' own)
//   incomingList   the CR's functional area list as it stood: the result of the step whose commit
//                  last re-rendered `assessment/areas.md` before the delivery (intake, high-level
//                  design or an earlier detailed design), gated when an intake revision is listed
//   revise         for a delivery that carries `fixes`: its base (the newest delivery of the same
//                  producer before it) and the failed list — every send-back review committed
//                  between the two, its entries on `detailed_design` built by the failed-list
//                  builder from the review's own payload (`reviewerFailedEntries`)
//
// What git does not hold is named in `notes`, never guessed.

import { crFunctionalAreaListSchema, type ObligationLedger } from '@rogo/api-schemas';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/index.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/index.js';
import {
  designReviewContract,
  detailedDesignReviewContract,
} from '../../../src/change-requests/core/activities/design-review/index.js';
import { deriveRouting } from '../../../src/change-requests/core/activities/design-triage/routing.js';
import type { SubmitDesignTriageInput } from '../../../src/change-requests/core/activities/design-triage/schema.js';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/index.js';
import { proposedAreasOf } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { readSubmissionFile } from '../../../src/change-requests/core/deliverables/submission-file.js';
import type { CurrentFunctionalAreaList } from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { reviewerFailedEntries } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { reviseBaseFromDelivery } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import type { DesignInput } from '../check.js';

export const DETAILED_DESIGN = 'detailed_design';
export const SOLUTION_ARCHITECT = 'solution_architect';

export interface CrAtDelivery {
  priorOutputs: Record<string, Record<string, unknown>>;
  incomingList: CurrentFunctionalAreaList | null;
  revise: ReviseBase | undefined;
  notes: string[];
}

// A step result as Rogo commits it: `<crDir>/steps/<stepKey>--<activity>[~m<n>]/cycle-<n>/result.json`
// — its activity, whether a panel member wrote it, and its cycle; null for any other path.
interface StepResultPath {
  activity: string;
  member: boolean;
  cycle: number;
}

function stepResultOf(path: string): StepResultPath | null {
  const parts = path.split('/');
  const at = parts.lastIndexOf('steps');
  const [folder, cycle, file] = parts.slice(at + 1);
  if (at < 0 || folder === undefined || file !== 'result.json' || !cycle?.startsWith('cycle-')) {
    return null;
  }
  const named = folder.slice(folder.lastIndexOf('--') + 2 || 0);
  const tilde = named.indexOf('~');
  return {
    activity: tilde === -1 ? named : named.slice(0, tilde),
    member: tilde !== -1,
    cycle: Number(cycle.slice('cycle-'.length)),
  };
}

const STEP_IN_SUBJECT = /\(step ([^)]+)\)\s*$/;

function stepSpec(crDir: string, activity: string): string {
  return `:(glob)${crDir}/steps/*--${activity}/cycle-*/result.json`;
}

/**
 * What the CR held before `input`'s delivery of `producer` (the detailed design by default);
 * `ledger` is the obligation list it answered.
 */
export async function crAtDelivery(
  input: DesignInput,
  crDir: string,
  ledger: ObligationLedger | null,
  producer: string = DETAILED_DESIGN,
): Promise<CrAtDelivery> {
  const notes: string[] = [];
  const before = `${input.design.commit}^`;
  const priorOutputs: Record<string, Record<string, unknown>> = {};
  const intake = await intakeBefore(input, crDir, before);
  if (intake === null) notes.push('no request_intake result before the delivery');
  else priorOutputs['request_intake'] = { payload: intake };
  const triage = await newestResult(input, crDir, 'design_triage', before);
  if (triage === null) notes.push('no design_triage result before the delivery');
  else {
    priorOutputs['design_triage'] = {
      payload: triage.payload,
      ...deriveRouting(triage.payload as unknown as SubmitDesignTriageInput),
    };
  }
  const architect =
    producer === SOLUTION_ARCHITECT
      ? undefined
      : await newestResult(input, crDir, SOLUTION_ARCHITECT, before);
  if (architect === undefined) {
    // The high-level design's own delivery: no earlier one is its input (a revise reads its base).
  } else if (architect === null)
    notes.push('no solution_architect result before the delivery: no high-level design');
  else {
    priorOutputs['solution_architect'] = {
      payload: architect.payload,
      proposedAreas: proposedAreasOf(architect.payload as unknown as SubmitDesignInput),
    };
  }
  const incomingList = await incomingListOf(input, crDir, before, notes);
  const revise = Array.isArray(input.result['fixes'])
    ? await reviseOf(input, crDir, before, ledger, notes, producer)
    : undefined;
  return { priorOutputs, incomingList, revise, notes };
}

interface StepResult {
  sha: string;
  path: string;
  payload: Record<string, unknown>;
}

// The newest result of a step (a panel's consolidated one, never a member's) committed at or
// before `before`.
async function newestResult(
  input: DesignInput,
  crDir: string,
  activity: string,
  before: string,
): Promise<StepResult | null> {
  const spec = stepSpec(crDir, activity);
  const last = await input.history.lastTouching(before, spec);
  if (last === null) return null;
  const changed = await input.history.changedFiles(last.sha, spec);
  const [path] = changed.toSorted((a, b) => cycleOf(b) - cycleOf(a));
  if (path === undefined) return null;
  const payload = await readResult(input, last.sha, path);
  return payload === null ? null : { sha: last.sha, path, payload };
}

function cycleOf(path: string): number {
  return stepResultOf(path)?.cycle ?? 0;
}

async function readResult(
  input: DesignInput,
  sha: string,
  path: string,
): Promise<Record<string, unknown> | null> {
  const text = await input.history.readAt(sha, path);
  // The bare submission; a delivery-shaped file reads as the payload it carries.
  return text === null ? null : readSubmissionFile(text);
}

// ── the CR's functional area list ────────────────────────────────────────────

async function incomingListOf(
  input: DesignInput,
  crDir: string,
  before: string,
  notes: string[],
): Promise<CurrentFunctionalAreaList | null> {
  const areasDoc = `${crDir}/assessment/areas.md`;
  const last = await input.history.lastTouching(before, areasDoc);
  if (last === null) {
    notes.push('no assessment/areas.md before the delivery: a CR from before the area list');
    return null;
  }
  const rendered = (await input.history.readAt(last.sha, areasDoc)) ?? '';
  const revisions = rendered.match(/^- \d+\. /gm)?.length ?? 0;
  const gated = /^- \d+\. intake:/m.test(rendered);
  const step = STEP_IN_SUBJECT.exec(last.subject)?.[1];
  const path =
    step === undefined
      ? await intakeResultPath(input, crDir, last.sha)
      : `${crDir}/steps/${step}/result.json`;
  const payload = path === null ? null : await readResult(input, last.sha, path);
  const listed = crFunctionalAreaListSchema.safeParse(payload?.['functionalAreas']);
  if (!listed.success) {
    notes.push(
      `the area list's last revision (${last.sha.slice(0, 12)} "${last.subject}") holds no readable list: no incoming list`,
    );
    return null;
  }
  return { revision: revisions, entries: listed.data, gated };
}

// The intake's payload as it stood before the delivery: the newest `request-intake` result.
async function intakeBefore(
  input: DesignInput,
  crDir: string,
  before: string,
): Promise<Record<string, unknown> | null> {
  const spec = `:(glob)${crDir}/steps/request-intake/cycle-*/result.json`;
  const last = await input.history.lastTouching(before, spec);
  if (last === null) return null;
  const changed = await input.history.changedFiles(last.sha, spec);
  const path = changed.at(-1);
  return path === undefined ? null : readResult(input, last.sha, path);
}

// The intake's result, for the commit that starts a CR (it names no step).
async function intakeResultPath(
  input: DesignInput,
  crDir: string,
  sha: string,
): Promise<string | null> {
  const files = await input.history.changedFiles(
    sha,
    `:(glob)${crDir}/steps/request-intake/cycle-*/result.json`,
  );
  return files.at(-1) ?? null;
}

// ── a revise: its base and its failed list ────────────────────────────────────

// The reviewers whose send-back can fail a detailed design, by the activity types they serve.
const REVIEWERS: readonly StructuredContract<never, never>[] = [
  detailedDesignReviewContract,
  planReviewContract,
  designReviewContract,
  codeReviewContract,
  crReviewContract,
] as unknown as readonly StructuredContract<never, never>[];

function reviewerFor(activity: string): StructuredContract<never, never> | undefined {
  return REVIEWERS.find((contract) =>
    [contract.activityType, ...(contract.alsoServes ?? [])].includes(activity),
  );
}

async function reviseOf(
  input: DesignInput,
  crDir: string,
  before: string,
  ledger: ObligationLedger | null,
  notes: string[],
  producer: string,
): Promise<ReviseBase | undefined> {
  const base = await newestResult(input, crDir, producer, before);
  if (base === null) {
    notes.push(`a revise with no earlier ${producer} delivered: judged whole`);
    return undefined;
  }
  const failedList = await failedListBetween(input, crDir, base.sha, before, ledger, producer);
  if (failedList.length === 0) {
    notes.push(
      `a revise on ${base.path.split('/steps/')[1] ?? base.path}, but no send-back review on ${producer} between them: judged whole`,
    );
    return undefined;
  }
  notes.push(
    `a revise on ${base.path.split('/steps/')[1] ?? base.path}, failed list of ${String(failedList.length)} rebuilt from the reviews between; its run's judge calls (exempt from the scope rule) are not in git`,
  );
  return reviseBaseFromDelivery(
    {
      id: `review-bench:${base.sha.slice(0, 12)}`,
      activityType: producer,
      status: 'completed',
      inputData: null,
      outputData: null,
      completedAt: null,
      createdAt: new Date(0),
    },
    base.payload,
    failedList,
  );
}

// Every send-back review committed after the base and up to the delivery, its failed entries on
// the producer — as the round's failed list joins them (`failedListOfRound`).
async function failedListBetween(
  input: DesignInput,
  crDir: string,
  from: string,
  to: string,
  ledger: ObligationLedger | null,
  producer: string,
): Promise<FailedEntry[]> {
  const spec = `:(glob)${crDir}/steps/*/cycle-*/result.json`;
  const entries: FailedEntry[] = [];
  for (const sha of await input.history.commitsBetween(from, to, spec)) {
    for (const path of await input.history.changedFiles(sha, spec)) {
      const step = stepResultOf(path);
      if (step === null || step.member) continue;
      const activity = step.activity;
      const reviewer = reviewerFor(activity)?.attestsObligations;
      if (reviewer === undefined) continue;
      const read = await readResult(input, sha, path);
      if (read === null) continue;
      // The reviewer's stored payload, read by its own contract's adapters.
      const payload = read as never;
      if (!reviewer.verdictPolicy.sendBack.includes(reviewer.verdictOf(payload))) continue;
      entries.push(
        ...reviewerFailedEntries({
          reviewer: activity,
          attestations: reviewer.attestationsOf(payload),
          findings: reviewer.findingsOf(payload),
          producers: [
            {
              producer,
              digest: ledger?.digest ?? null,
              obligationIds: (ledger?.obligations ?? []).map((obligation) => obligation.id),
            },
          ],
        }).filter((entry) => entry.source === 'reviewer' && entry.producer === producer),
      );
    }
  }
  return entries;
}
