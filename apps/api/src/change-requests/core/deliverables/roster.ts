// Every activity's deliverable spec, in one table. The catalog is checked
// against this at startup (`assertDeliverableRoster`): an activity without a
// spec — or a contract activity whose spec disagrees with the catalog row —
// refuses to boot. Uniformity is enforced by code, not by convention.

import {
  codeReviewDecision,
  PLAN_REVIEW_VERDICTS,
  planReviewDecision,
  verdictDecision,
} from '@rogo/api-schemas';

import type { Activity } from '../../../shared/core/domain/types.js';
import { activityTypeDefinition } from '../activities/activity-types.js';

import { type DeliverableSpec, reportSpec, structuredSpec, verdictSpec } from './spec.js';

// Every REVIEW in the pipeline is a structured contract now, so the prose
// verdict file is left to the producers that still report `completed`.
const PRODUCE: readonly ('completed' | 'abandoned')[] = ['completed', 'abandoned'];

// A structured review carries `verdict` (approve | approve_with_conditions |
// revise); anything else in a structured payload just completes the step.
function reviewOutcome(payload: Record<string, unknown>): 'approved' | 'rejected' | 'completed' {
  const verdict = payload['verdict'];
  return typeof verdict === 'string'
    ? verdictDecision(verdict as Parameters<typeof verdictDecision>[0])
    : 'completed';
}

// The plan review's verdict set widens with the level (`defer`, `hold`,
// `kill`), and `verdictDecision` — the design review's — approves anything
// that is not 'revise'. Routing a `kill` through it would merge the change it
// just ended.
function planReviewOutcome(payload: Record<string, unknown>): 'approved' | 'rejected' {
  const verdict = payload['verdict'];
  return typeof verdict === 'string' && PLAN_REVIEW_VERDICTS.includes(verdict as never)
    ? planReviewDecision(verdict as Parameters<typeof planReviewDecision>[0])
    : 'rejected';
}

// The merge verdict says `decision` outright — it is the one review whose
// payload carries the gate's own vocabulary rather than a verdict word that
// has to be mapped onto it.
function crReviewOutcome(payload: Record<string, unknown>): 'approved' | 'rejected' {
  return payload['decision'] === 'approved' ? 'approved' : 'rejected';
}

// The code review's verdict set is its own: `approve` or `revise`. Anything else rejects —
// including `split_required`, which a review stored before the size limit was removed
// (cr-throughput-review-and-verification Phase 1) may carry: it rejected its batch, and
// mapping it through the design-review verdict, which approves anything that is not
// 'revise', would merge that batch.
function codeReviewOutcome(payload: Record<string, unknown>): 'approved' | 'rejected' {
  const verdict = payload['verdict'];
  return verdict === 'approve' || verdict === 'revise' ? codeReviewDecision(verdict) : 'rejected';
}

const registry = new Map<string, DeliverableSpec>();

function reg(activityTypes: readonly string[], spec: DeliverableSpec): void {
  for (const t of activityTypes) registry.set(t, spec);
}

// Producer (contract / structured)
reg(['design_triage'], structuredSpec('design_triage@1'));
reg(['solution_architect'], structuredSpec('solution_design@1'));
reg(['detailed_design'], structuredSpec('detailed_design@1'));
reg(['planning_triage'], structuredSpec('planning_triage@1'));
reg(['test_determination'], structuredSpec('test_determination@1'));
reg(['release_planner'], structuredSpec('release_plan@1'));
// Producer (prose): the step reports `completed`
// The record a CR's intake result is written under, in the shape of the
// intake's contract (architecture-review Phase 12). No step produces it since
// stage 2's chunk 4h — a CR arrives with it — but the catalog row still names
// the contract, and a CR started before 4h has its `result.json`.
reg(['request_intake'], structuredSpec('request_intake@1'));
// Change request intake (stage 2, chunk 4e): its deliverable is the submitted
// proposal, kept in its own store rather than a CR's step folder.
reg(['cr_intake'], structuredSpec('cr_intake@1'));
// Run analysis (_plans/cr-retro/run-analysis-service.md, 6.6, 7.1): an analysis's deliverable is
// the submitted answer, kept in the Run Analysis Service's store, and a conversation's are its
// turns' answers there too. Neither writes a CR's step folder.
reg(['repository_question'], structuredSpec('repository_question@1'));
reg(['run_analysis'], structuredSpec('run_question@1'));
reg(['run_conversation'], verdictSpec(PRODUCE));
// A conversation about a target (_plans/target-chat-and-attachments.md, 3.3): it proposes, a person
// decides; nothing is delivered into a step.
reg(['target_chat'], verdictSpec(PRODUCE));
// An Ask (_plans/intake-reruns-and-ask-about-intake.md, 4.4; the CR assistant before it, `cr_assist`,
// _plans/mvp-rework/11-rogo-toolsets.md A4): it reads and asks to act; every act is a person's
// approval on a card. Nothing is delivered into a step.
reg(['assist', 'cr_assist'], verdictSpec(PRODUCE));
// A merge conflict's proposals (_plans/merge-conflict-with-main.md, 2.1): kept in the merge
// conflict's own rows; nothing is delivered into a step folder.
reg(['merge_resolution'], structuredSpec('merge_resolution@1'));
// The judge of a run's ask of the person (05-asking-the-person): it runs inside the asking run's
// tool call and delivers nothing into a step folder.
reg(['ask_judge'], verdictSpec(PRODUCE));
reg(['ask'], verdictSpec(PRODUCE));
reg(['claim_verifier'], verdictSpec(PRODUCE));
reg(['intake_needs'], verdictSpec(PRODUCE));
// The coder is a structured contract too (claude-5-prompt-alignment Phase 4.1):
// its deliverable is the submitted change report, `result.json` in the step
// folder. `development_resolver_l1` is a dead level and keeps the prose spec.
reg(['developer'], structuredSpec('developer@1'));
// `phase_planner` is a SYSTEM producer since pipeline-efficiency #3 — it
// renders `phase-plan.md` from the plan file — but its step still reports
// `completed` beside the document, exactly as the model planner's did, so a
// step folder written before the change reads the same as one written after.
reg(['phase_planner', 'development_resolver_l1'], verdictSpec(PRODUCE));
// Review / verdict — structured where a contract exists
// Every level of a review type shares its contract and therefore its spec —
// the level changes who reviews and what evidence they owe, never the shape
// of the record they leave.
reg(
  [
    'design_review_l1',
    'design_review_l2',
    'design_review_l3',
    // The design gate's retired concern lenses (obligation-list-review-and-scoped-revision 5.1):
    // no gate runs them, and their past records are design reviews the gate ledger still reads
    // as verdicts through this spec (`decide/gate-ledger/items.ts` `readEntry`).
    'design_review_security',
    'design_review_ops',
    'design_review_cost',
  ],
  structuredSpec('design_review@1', reviewOutcome),
);
// The detailed design's review (_plans/mvp-rework/07-design-split.md): the same verdict.
reg(
  ['detailed_design_review_l1', 'detailed_design_review_l2', 'detailed_design_review_l3'],
  structuredSpec('detailed_design_review@1', reviewOutcome),
);
reg(
  ['plan_review_l1', 'plan_review_l2', 'plan_review_l3'],
  structuredSpec('plan_review@1', planReviewOutcome),
);
reg(
  ['code_review_l1', 'code_review_l2', 'code_review_l3'],
  structuredSpec('code_review@1', codeReviewOutcome),
);
// The merge gate is a structured contract too (claude-5-prompt-alignment
// Phase 4.2). A person still resolves its ticket with one click — the
// contract's `humanPayload` turns that click into the same `result.json` an
// agent's submit tool would have written.
reg(['cr_reviewer'], structuredSpec('cr_review@1', crReviewOutcome));
// The first live prose reviewer since every review became a structured
// contract (preview-deploy plan, Phase 2). A one-click Approve/Reject writes
// `result.md`'s VERDICT line directly; `completed` is what the Null agent's
// `auto_approved` output renders to (resultFilesFor → verdictFile). The file
// decides nothing: the closer lands on the decision the workflow kept from the
// step's raw result (`integrationDecisionOf`), so accepting it here costs nothing.
reg(['integration_review'], verdictSpec(['approved', 'rejected', 'completed']));
// System — report file
reg(
  [
    'local_verification',
    'base_verification',
    'remote_ci',
    'preview_deploy',
    'phase_committer',
    'phase_closer',
    'cr_closer',
  ],
  reportSpec(),
);

export function getDeliverableSpec(activityType: string): DeliverableSpec {
  const spec = registry.get(activityType);
  if (!spec) throw new Error(`No DeliverableSpec registered for activity "${activityType}"`);
  return spec;
}

export function hasDeliverableSpec(activityType: string): boolean {
  return registry.has(activityType);
}

export function listDeliverableActivityTypes(): string[] {
  return [...registry.keys()].toSorted((a, b) => a.localeCompare(b));
}

// Extension point for a process that hosts activities outside the seeded
// roster (test harnesses). Production never calls this.
export function registerDeliverableSpec(activityType: string, spec: DeliverableSpec): void {
  registry.set(activityType, spec);
}

// Startup check: every active catalog activity has a spec, and a structured
// spec's contract id equals the row's `structuredContract`. A dead type
// (`live: false`) is never run, so it is not held to it: the old review flow's
// answer run and refuter keep their rows and have no spec.
export function assertDeliverableRoster(activities: readonly Activity[]): void {
  const problems: string[] = [];
  for (const a of activities) {
    if (!a.isActive) continue;
    if (activityTypeDefinition(a.activityType)?.live === false) continue;
    const spec = registry.get(a.activityType);
    if (!spec) {
      problems.push(`${a.activityType}: no DeliverableSpec`);
      continue;
    }
    if ((spec.contractId ?? null) !== a.structuredContract) {
      problems.push(
        `${a.activityType}: spec contract ${spec.contractId ?? 'none'} ≠ catalog ${a.structuredContract ?? 'none'}`,
      );
    }
  }
  if (problems.length > 0) {
    throw new Error(`DeliverableSpec roster incomplete:\n  ${problems.join('\n  ')}`);
  }
}
