// `merge_resolution@1` — Claude's proposals for a merge conflict with the target branch, as a
// feature's contract (_plans/merge-conflict-with-main.md 2.2), run as `run_analysis` and
// `cr_intake@1` are: its owner is the merge conflict, its workspace the CR worktree (read-only),
// its deliverable the submitted resolutions, which the proposer stores on the conflicts' rows.
// Registered from `wiring.ts`.
//
// The gate refuses, each with what to fix, so the model submits again: a conflict it does not
// know, one answered twice or not at all, a `merged` with no text or with a conflict-marker
// line left in it, a text for a whole-file conflict, a why over its total. Read-only: no write
// tool, `writesWorktree` unset — the model only proposes (`rule.chat-proposes-never-writes`).

import {
  MERGE_RESOLUTION_CAPS,
  type SubmitMergeResolution,
  submitMergeResolutionSchema,
} from '@rogo/api-schemas';
import { splitLines } from '@rogo/api-schemas/primitives';
import { stepOutputContract } from '../../doer-reviewer/contract.js';
import { writeStepOutput } from '../../doer-reviewer/delivery.js';
import type {
  BaseConflictItemKind,
  BaseConflictWithItems,
  FileConflictWhy,
} from '../../domain/base-conflict.js';
import { getBaseConflicts } from '../../ports/BaseConflicts.port.js';
import type {
  ContractSessionConfig,
  FeatureContract,
  FeatureGateContextInput,
  FeatureToolsInput,
  GateFinding,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  buildSubmitTool,
  DraftState,
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
} from '../../structured-contract/index.js';

export const MERGE_RESOLUTION_ACTIVITY = 'merge_resolution';
export const MERGE_RESOLUTION_CONTRACT_ID = 'merge_resolution@1';
export const MERGE_RESOLUTION_SERVER = 'rogo_merge_resolution';
export const SUBMIT_MERGE_RESOLUTION = 'submit_merge_resolution';

// What the Null agent says of every conflict it answers.
export const NULL_RESOLUTION_WHY = "The Null agent keeps this change request's side.";

// The id the model knows a conflict by: its place in the merge conflict, from c1.
export function conflictKey(ordinal: number): string {
  return `c${String(ordinal + 1)}`;
}

export interface GateConflict {
  readonly itemId: string;
  readonly path: string;
  readonly kind: BaseConflictItemKind;
  readonly why: FileConflictWhy | null;
}

export interface MergeResolutionGateContext {
  readonly baseConflictId: string;
  // By `conflictKey`, in order.
  readonly conflicts: ReadonlyMap<string, GateConflict>;
}

// A line git writes around a conflict: the payload must have none left in it.
const MARKER_LINE = /^(?:<{7}|\|{7}|={7}|>{7})(?: |$)/;

export function hasMarkerLine(text: string): boolean {
  return splitLines(text).some((line) => MARKER_LINE.test(line));
}

function whyLength(why: readonly string[]): number {
  return why.reduce((n, entry) => n + entry.length, 0);
}

// Every problem with the proposal, each under its rule's code (design-review-convergence 1.1).
function problemsOf(
  payload: SubmitMergeResolution,
  ctx: MergeResolutionGateContext,
): GateFinding[] {
  const problems: GateFinding[] = [];
  const seen = new Set<string>();
  payload.resolutions.forEach((r, i) => {
    const at = `resolutions[${String(i)}] (${r.conflictId})`;
    const conflict = ctx.conflicts.get(r.conflictId);
    if (conflict === undefined) {
      problems.push(
        problem(
          'unknown_conflict',
          `${at}: no such conflict — use the ids the first message lists`,
        ),
      );
      return;
    }
    if (seen.has(r.conflictId)) {
      problems.push(
        problem(
          'conflict_answered_twice',
          `${at}: answered more than once — give each conflict one resolution`,
        ),
      );
    }
    seen.add(r.conflictId);
    const text = r.text ?? null;
    if (conflict.kind === 'file' && (r.choice === 'merged' || text !== null)) {
      problems.push(
        problem(
          'whole_file_not_chosen',
          `${at}: ${conflict.path} is a whole-file conflict (${conflict.why ?? 'file'}) — choose left or right, with no text`,
        ),
      );
    } else if (r.choice === 'merged' && (text === null || text.trim() === '')) {
      problems.push(
        problem(
          'merged_text_missing',
          `${at}: merged needs the merged text — write the lines that replace the conflict`,
        ),
      );
    } else if (r.choice === 'merged' && text !== null && hasMarkerLine(text)) {
      problems.push(
        problem(
          'merged_text_has_marker',
          `${at}: the merged text still holds a conflict-marker line — write the resolved lines only`,
        ),
      );
    }
    if (whyLength(r.why) > MERGE_RESOLUTION_CAPS.why) {
      problems.push(
        problem(
          'why_too_long',
          `${at}: why is ${String(whyLength(r.why))} characters across its entries; the cap is ${String(MERGE_RESOLUTION_CAPS.why)}`,
        ),
      );
    }
  });
  const missing = [...ctx.conflicts.keys()].filter((key) => !seen.has(key));
  if (missing.length > 0) {
    problems.push(
      problem(
        'conflict_unanswered',
        `not answered: ${missing.join(', ')} — every conflict needs a resolution`,
      ),
    );
  }
  return problems;
}

function problem(code: string, reason: string): GateFinding {
  return { code, reason };
}

function idOf(input: FeatureToolsInput): string {
  const named = input.stepParameters['baseConflictId'];
  return typeof named === 'string' ? named : input.owner.id;
}

async function buildGateContext(
  input: FeatureGateContextInput,
): Promise<MergeResolutionGateContext> {
  const id = idOf(input);
  const merge = await getBaseConflicts().get(id);
  if (merge === null) throw new Error(`merge conflict ${id} not found`);
  return mergeResolutionGateContextOf(merge);
}

// What the gate judges a proposal against: the merge conflict's conflicts by id. Also what a
// proposal's preview is judged with (`resolution.ts`), so the two never disagree.
export function mergeResolutionGateContextOf(
  merge: Pick<BaseConflictWithItems, 'id' | 'items'>,
): MergeResolutionGateContext {
  return {
    baseConflictId: merge.id,
    conflicts: new Map(
      merge.items.map((item) => [
        conflictKey(item.ordinal),
        { itemId: item.id, path: item.path, kind: item.kind, why: item.why },
      ]),
    ),
  };
}

// Every problem a proposal has, as the gate finds them (`problemsOf`).
export function mergeResolutionProblems(
  payload: SubmitMergeResolution,
  ctx: MergeResolutionGateContext,
): GateFinding[] {
  return problemsOf(payload, ctx);
}

function buildTools(input: FeatureToolsInput): ContractSessionConfig<SubmitMergeResolution> {
  const state = new DraftState<SubmitMergeResolution>(MERGE_RESOLUTION_CONTRACT_ID);
  const submit = buildSubmitTool<SubmitMergeResolution>({
    contract: { schema: submitMergeResolutionSchema, submitTool: SUBMIT_MERGE_RESOLUTION },
    description:
      'Submit one resolution per conflict, each with why. The gate returns every problem at once; fix them and submit again.',
    inputSchemaShape: submitMergeResolutionSchema.shape,
    state,
    mergeDraft: input.mergeDraft,
  });
  return {
    sessionTools: { serverName: MERGE_RESOLUTION_SERVER, tools: [submit] },
    state,
  };
}

function toOutput(payload: SubmitMergeResolution): StructuredOutput {
  const merged = payload.resolutions.filter((r) => r.choice === 'merged').length;
  return writeStepOutput(STEP_OUTPUT, {
    shape: 'structured',
    summary: `${String(payload.resolutions.length)} conflicts proposed, ${String(merged)} merged`,
    contractId: MERGE_RESOLUTION_CONTRACT_ID,
    payload,
    documents: [],
  });
}

// Its step output, as its declaration types it (plan-review-on-the-shared-doer-reviewer-base 2.6):
// no level's doer or reviewer, so the flat shape, every hoisted field declared once in
// `@rogo/api-schemas`.
const STEP_OUTPUT = stepOutputContract({
  contractId: MERGE_RESOLUTION_CONTRACT_ID,
  payloadSchema: submitMergeResolutionSchema,
});

export const mergeResolutionContract: FeatureContract<
  SubmitMergeResolution,
  MergeResolutionGateContext
> = {
  runs: 'feature',
  id: MERGE_RESOLUTION_CONTRACT_ID,
  activityType: MERGE_RESOLUTION_ACTIVITY,
  serverName: MERGE_RESOLUTION_SERVER,
  submitTool: SUBMIT_MERGE_RESOLUTION,
  schema: submitMergeResolutionSchema,
  buildTools,
  buildGateContext,
  gate(payload, ctx) {
    const problems = problemsOf(payload, ctx);
    return problems.length === 0 ? null : problems.map((p) => p.reason).join('\n');
  },
  gateFindings: problemsOf,
  // The proposals are kept on the merge conflict's rows by the proposer; nothing is a document.
  render: () => [],
  scenarios: ['minimal', 'full'],
  nullPayload: (_scenario, ctx) => ({
    resolutions: [...ctx.conflicts.keys()].map((conflictId) => ({
      conflictId,
      choice: 'right' as const,
      why: [NULL_RESOLUTION_WHY],
    })),
  }),
  toOutput,
  allowedTools: [
    toolWireName(MERGE_RESOLUTION_SERVER, SUBMIT_MERGE_RESOLUTION),
    'Read',
    'Grep',
    'Glob',
  ],
  // It reads and proposes; nothing can write.
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1): its dry run (3.1); its conflicts, a
  // proposal composed and typechecked, the change request's git and checks (9.1) — a whole file on
  // either side and a commit's diff through git's own `file_at` and `history` (the review's one
  // name per tool), bound by its owner (`run-facts.ts`).
  stepTools: [
    'check_submission',
    'obligations',
    'conflict',
    'file_at',
    'history',
    'diff',
    'changes',
    'preview_resolution',
    'check_resolution',
    'run_check',
    'check_status',
    'check_results',
  ],
};
