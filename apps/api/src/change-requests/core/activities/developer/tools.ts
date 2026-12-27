import { serializeBudgetDraft } from '../../structured-contract/budget-draft-mutation.js';
// The `rogo_developer` tool server: `report_step` and `submit_file_changes`.
//
// Thin by design (validate → record → persist). Everything that decides
// whether a submission is ACCEPTABLE lives in the submit gate the
// structured-contract host composes — a tool that also judged itself would
// give the model two different rejection voices for the same mistake.
//
// `report_step` is the non-terminal one, on the `record_design_decision`
// pattern: validate → `recordToolCall` → `persistDraft()` → update the file →
// publish → bump. It is a TOOL rather than a field on the submission for the
// same reason a decision is: a headless run cannot resume mid-turn, so "I am
// on S2" has to be durable the moment it is true, not at the end. The draft's
// copy is what the submit gate reads (`bindDraft`); the file is what the page
// reads. A refusal throws — both harnesses hand a thrown handler back to the
// model as `isError` text it can correct from.
//
// Since pipeline-efficiency #17 it is live progress only: the submission
// carries every step's FINAL status (`steps`), and the submit handler writes
// the ones the file does not hold yet through the same writer
// (`writeStepStates`) — one path into the file for a step's state.

import type { PlanFile, PlanFileStep, ReportStepInput, SubmittedStep } from '@rogo/api-schemas';
import {
  advertisedFileChangesSchema,
  PLAN_FILE_STEP_NOTE_MAX,
  reportStepSchema,
  submitFileChangesGateSchema,
} from '@rogo/api-schemas';
import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import { getLogger } from '../../../../logger.js';
import { getEventPublisher } from '../../../../shared/core/ports/EventPublisher.port.js';
import type { CrStepReportedData } from '../../domain/workflow.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import { getPlanFileStore } from '../../ports/PlanFileStore.port.js';
import type {
  ContractSessionConfig,
  ContractToolsInput,
  DraftStateView,
} from '../../structured-contract/index.js';
import { buildSubmitTool, cutProse, DraftState } from '../../structured-contract/index.js';

import { functionalAreaTools } from './functional-areas.js';
import type { SubmitFileChangesInput } from './schema.js';

export const DEVELOPER_SERVER = 'rogo_developer';
export const SUBMIT_FILE_CHANGES = 'submit_file_changes';
export const REPORT_STEP = 'report_step';
export const DEVELOPER_CONTRACT_ID = 'developer@1';

export function buildDeveloperTools(
  input: ContractToolsInput,
): ContractSessionConfig<SubmitFileChangesInput> {
  const state = new DraftState<SubmitFileChangesInput>(DEVELOPER_CONTRACT_ID);
  const persistDraft = async (): Promise<void> => {
    await input.persister.mergeOutputData(input.activityRecordId, state.draftPatch());
  };

  return {
    sessionTools: {
      serverName: DEVELOPER_SERVER,
      tools: [
        // Only a run working a phase has steps to report: the final review's fix, at change-request
        // scope, is not offered it (final-review-sends-fixes-to-developer 2.1).
        ...(input.phaseId === null ? [] : [reportStepTool(input, state, persistDraft)]),
        settlingSteps(
          buildSubmitTool({
            // The gate variant: the stored-shape caps are the ceiling persisted
            // payloads parse against; a NEW submission fits the tighter ones.
            contract: { schema: submitFileChangesGateSchema, submitTool: SUBMIT_FILE_CHANGES },
            description:
              "Submit your report of this phase. Make the changes with your file tools FIRST — this call reports them, it does not apply them. THIS CALL is the deliverable: chat prose is discarded, and the change summary the reviewer reads is rendered from this payload. The files you created, modified or deleted are read from the work tree — send no file list. summary: a list of facts, one sentence each, the first its summary of what the phase now does. steps: every step of this phase with its final status — 'done', or 'blocked' with the reason in note. deferredSpecs (optional): the spec files you added or changed that your sandbox cannot run — an e2e or browser spec that needs Docker or a running stack; verification runs them after you deliver, and a failure comes back to you. Never list a spec you could run here, nor one outside your diff. deviations (optional): design or plan guidance your code departs from, each with what it does instead and why — your code review sees them; never refused, never a send-back to design. unresolved (optional): work this phase leaves open that a reviewer should know about, one line each. A broken environment (missing or empty key, service down, stack cannot boot) is an ask_person `task` naming the failure and the repair a person must make, never a blocked step. Resume the checks after the answer. If the gate rejects it, fix exactly what the reason names and call again.",
            // The whole report without a revise's `fixes` (`advertisedFileChangesSchema`).
            inputSchemaShape: advertisedFileChangesSchema.shape,
            activityRecordId: input.activityRecordId,
            persister: input.persister,
            state,
          }),
          input,
          state,
        ),
        // The coder creates the change request's new functional areas, and records a forced reach
        // (15-functional-domain-gates).
        ...functionalAreaTools(input),
      ],
    },
    state,
  };
}

// `report_step`: live progress on the phase plan.
function reportStepTool(
  input: ContractToolsInput,
  state: DraftState<SubmitFileChangesInput>,
  persistDraft: () => Promise<void>,
): SessionToolDefinition {
  return {
    name: REPORT_STEP,
    description:
      'Optional live progress on the phase plan, shown on the page while you work: `started` before you begin a step, then `done` when its doneMeans hold, or `blocked` with the reason if it cannot be done, in the order plan.yaml gives the steps. A broken environment (missing or empty key, service down, stack cannot boot) is an ask_person `task` naming the failure and the repair a person must make, never a blocked step. Resume the checks after the answer. Not required: the final status of every step goes in submit_file_changes `steps`, and that is all the submit needs.',
    inputSchema: reportStepSchema.shape,
    handler: async (raw) =>
      serializeBudgetDraft(state, async () => {
        const parsed = reportStepSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`${REPORT_STEP} input invalid: ${parsed.error.message}`);
        }
        const report = withNoteCut(parsed.data);
        assertReportable(report, state.submitted() !== undefined);

        const { plan, phase } = await readPhase(input);
        const step = phase.steps.find((s) => s.id === report.step);
        if (!step) {
          throw new Error(
            `${REPORT_STEP}: phase ${phase.id} has no step "${report.step}". Its steps are ${phase.steps.map((s) => s.id).join(', ')} — report one of those.`,
          );
        }
        // Re-reporting a step that already holds this status changes
        // nothing, so say what to do instead of quietly accepting it.
        // A small model that gets a bare success back re-sends the same
        // call: on the ledgerly rig one finished its last step, had its
        // note rejected for length, re-sent the shortened report, and
        // then repeated that identical accepted call until it ran out of
        // turns — with the phase's work already done on disk.
        if (step.status === report.status) {
          return {
            step: report.step,
            status: report.status,
            recorded: 'already',
            remaining: remainingOf(plan, phase.id),
            next: nextAction(remainingOf(plan, phase.id)),
          };
        }
        assertOrder(report, step, phase.steps);

        // The report as kept — its note cut to what the file holds — so the
        // draft, plan.yaml and the event never disagree about what was said.
        state.recordToolCall(REPORT_STEP, { ...raw, ...report });
        // Durable before the model hears "recorded" — the crash-proof rule.
        await persistDraft();
        const next = await writeStepStates(input, plan, phase.id, [report]);
        const remaining = remainingOf(next, phase.id);
        return {
          step: report.step,
          status: report.status,
          remaining,
          next: nextAction(remaining),
        };
      }),
  };
}

// The submit tool, plus the step statuses it carries written to the file. The
// gate (composed around this whole handler) has already accepted the payload
// and the inner handler has made it durable, so the file is written only for
// an accepted submission — and a failed write costs the page its ticks, never
// the submission: the model is not told an accepted deliverable failed.
function settlingSteps(
  submit: SessionToolDefinition,
  input: ContractToolsInput,
  state: DraftStateView<SubmitFileChangesInput>,
): SessionToolDefinition {
  return {
    ...submit,
    handler: async (raw, ctx) => {
      const result = await submit.handler(raw, ctx);
      await settleSubmittedSteps(input, state.submitted()?.steps);
      return result;
    },
  };
}

// A submission's final statuses into the file: each step whose status the
// file does not already hold, through the one writer `report_step` uses — so a
// step settled only in the submission reads exactly as if it had been
// reported, and a step already reported `done` is not written again. No
// order check: these are final (the gate has checked the ids and the
// reasons). Nothing to write without a plan phase or a readable file.
//
// Best-effort: the submission is durable before this runs, so a failed write
// costs the page its ticks and is logged — it never fails an accepted submit,
// nor the retry that finds one (`resetStepsForNewRun`).
export async function settleSubmittedSteps(
  input: ContractToolsInput,
  submitted: readonly SubmittedStep[] | undefined,
): Promise<void> {
  if (submitted === undefined || submitted.length === 0 || input.planPhaseId === null) return;
  try {
    const plan = await getPlanFileStore().read(
      input.worktreePath,
      input.crDocsDir,
      input.changeRequestId,
    );
    const phase = plan?.phases.find((p) => p.id === input.planPhaseId);
    if (plan === null || phase === undefined) return;
    const unsettled = submitted.filter((s) => {
      const step = phase.steps.find((candidate) => candidate.id === s.step);
      return step !== undefined && step.status !== s.status;
    });
    if (unsettled.length === 0) return;
    await writeStepStates(
      input,
      plan,
      phase.id,
      unsettled.map((s) => withNoteCut(s)),
    );
  } catch (error) {
    getLogger().warn(
      { activityRecordId: input.activityRecordId, planPhaseId: input.planPhaseId, error },
      'developer.submitted_steps_not_written',
    );
  }
}

// The contract's `normalise`: each submitted step's note cut to what the plan
// keeps, before the gate parses — so the stored submission, the file and the
// event carry the same note, as `report_step`'s recorded copy does. Anything
// that is not a list of objects with a string note passes through untouched
// for the schema to judge.
export function cutSubmittedStepNotes(raw: Record<string, unknown>): Record<string, unknown> {
  const steps = raw['steps'];
  if (!Array.isArray(steps)) return raw;
  return {
    ...raw,
    steps: steps.map((entry: unknown) =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { note?: unknown }).note === 'string'
        ? withNoteCut(entry as { note: string })
        : entry,
    ),
  };
}

// The ONE writer of a step's state into the file, for a live `report_step`
// and a submission's final statuses alike: apply → write → publish (and
// bump). Returns the plan as written.
async function writeStepStates(
  input: ContractToolsInput,
  plan: PlanFile,
  planPhaseId: string,
  reports: readonly ReportStepInput[],
): Promise<PlanFile> {
  const at = new Date().toISOString();
  const next = reports.reduce(
    (current, report) => applyReport(current, planPhaseId, report, at),
    plan,
  );
  await getPlanFileStore().update(
    input.worktreePath,
    input.crDocsDir,
    () => next,
    input.changeRequestId,
  );
  for (const report of reports) await publishReported(input, planPhaseId, report, at);
  return next;
}

// Reset at the start of a NEW run (`plan-phases-and-steps.md` invariant 7): a
// tick means THIS run reported it, so a fresh execution puts its phase's steps
// back to `pending` and says so once per step. A Temporal RETRY of the same
// execution is not a new run — its draft already carries `report_step` calls
// or the submission, and the file's state stands. A retry of a run that had
// already submitted (the engine then runs nothing) writes the submission's
// final statuses again, in case the run died between the submit and the file
// write; a step the file already holds is not rewritten.
export async function resetStepsForNewRun(
  input: ContractToolsInput,
  state: DraftStateView<SubmitFileChangesInput>,
): Promise<void> {
  const submitted = state.submitted();
  if (submitted !== undefined) {
    await settleSubmittedSteps(input, submitted.steps);
    return;
  }
  if (state.toolCalls().some((call) => call.tool === REPORT_STEP)) return;
  if (input.planPhaseId === null) return;
  const store = getPlanFileStore();
  const plan = await store.read(input.worktreePath, input.crDocsDir, input.changeRequestId);
  if (plan === null) return;
  const phase = plan.phases.find((p) => p.id === input.planPhaseId);
  if (!phase || phase.steps.every((s) => s.status === 'pending')) return;

  const at = new Date().toISOString();
  await store.update(
    input.worktreePath,
    input.crDocsDir,
    (current) => ({
      ...current,
      phases: current.phases.map((p) =>
        p.id === input.planPhaseId
          ? { ...p, steps: p.steps.map((s) => ({ id: s.id, ...pendingOf(s) })) }
          : p,
      ),
    }),
    input.changeRequestId,
  );
  for (const step of phase.steps) {
    await publishReported(input, phase.id, { step: step.id, status: 'started' }, at, 'pending');
  }
}

// A step back to square one: everything the planner declared, none of the
// run state. Written as an explicit rebuild rather than a `delete` so the
// shape stays exactly `planFileStepSchema`.
function pendingOf(step: PlanFileStep): Omit<PlanFileStep, 'id'> {
  return {
    title: step.title,
    does: step.does,
    files: step.files,
    doneMeans: step.doneMeans,
    after: step.after,
    ...(step.verifiedBy !== undefined && { verifiedBy: step.verifiedBy }),
    ...(step.verifies !== undefined && { verifies: step.verifies }),
    status: 'pending',
  };
}

// The note is prose a person reads on the plan, never data a step acts on, so
// a long one is cut at a sentence with a marker instead of refused: refusing
// it was the host's -32602, 8 times on CR-3 (pipeline-efficiency #1c).
function withNoteCut<T extends { note?: string | undefined }>(report: T): T {
  if (report.note === undefined) return report;
  return { ...report, note: cutProse(report.note, PLAN_FILE_STEP_NOTE_MAX) };
}

function assertReportable(report: ReportStepInput, submitted: boolean): void {
  if (submitted) {
    throw new Error(
      `${REPORT_STEP}: this phase was already submitted — the report comes BEFORE ${SUBMIT_FILE_CHANGES}, not after.`,
    );
  }
  if (report.status === 'blocked' && (report.note ?? '').trim() === '') {
    throw new Error(
      `${REPORT_STEP}: a blocked step needs its reason in \`note\` — say what stopped it, then call again.`,
    );
  }
}

// Order is the plan's, not the model's preference: a step waits on the steps
// its `after` names, and on the previous step when `after` is empty (the
// documented default). `done` additionally requires the step to have been
// `started` — the report is a running commentary, not a summary at the end.
function assertOrder(
  report: ReportStepInput,
  step: PlanFileStep,
  steps: readonly PlanFileStep[],
): void {
  if (report.status === 'done' && step.status !== 'in_progress') {
    throw new Error(
      `${REPORT_STEP}: ${step.id} was never started. Report it \`started\` first, then \`done\` when its doneMeans hold.`,
    );
  }
  if (report.status !== 'started') return;
  const index = steps.findIndex((s) => s.id === step.id);
  const waitsOn = predecessorsOf(step, steps, index);
  const unfinished = waitsOn.filter((id) => {
    const prior = steps.find((s) => s.id === id);
    return prior !== undefined && prior.status !== 'done' && prior.status !== 'blocked';
  });
  if (unfinished.length > 0) {
    throw new Error(
      `${REPORT_STEP}: ${step.id} comes after ${unfinished.join(', ')}, which ${unfinished.length === 1 ? 'is' : 'are'} not done or blocked yet. Finish ${unfinished.length === 1 ? 'that step' : 'those steps'} first, or report ${unfinished.length === 1 ? 'it' : 'them'} blocked with the reason.`,
    );
  }
}

// `after` when the planner named one, else the previous step — the documented
// default. The first step of a phase waits on nothing.
function predecessorsOf(
  step: PlanFileStep,
  steps: readonly PlanFileStep[],
  index: number,
): string[] {
  if (step.after.length > 0) return step.after;
  if (index <= 0) return [];
  const previous = steps[index - 1]?.id;
  return previous === undefined ? [] : [previous];
}

function applyReport(
  plan: PlanFile,
  planPhaseId: string,
  report: ReportStepInput,
  at: string,
): PlanFile {
  return {
    ...plan,
    phases: plan.phases.map((phase) =>
      phase.id === planPhaseId
        ? {
            ...phase,
            steps: phase.steps.map((step) =>
              step.id === report.step ? nextStep(step, report, at) : step,
            ),
          }
        : phase,
    ),
  };
}

function nextStep(step: PlanFileStep, report: ReportStepInput, at: string): PlanFileStep {
  const base: PlanFileStep = {
    ...step,
    ...(report.files !== undefined && { files: report.files }),
    ...(report.note !== undefined && { note: report.note }),
  };
  if (report.status === 'started') {
    return { ...base, status: 'in_progress', startedAt: at };
  }
  if (report.status === 'done') {
    return { ...base, status: 'done', doneAt: at };
  }
  return { ...base, status: 'blocked', doneAt: at };
}

// What the model should do after a report. `remaining` alone is a fact a
// capable model draws the conclusion from and a small one does not: spelling
// out the single next call is what stops a finished run from reporting its
// last step over and over instead of submitting.
function nextAction(remaining: readonly string[]): string {
  return remaining.length === 0
    ? `every step is done or blocked — call ${SUBMIT_FILE_CHANGES} now with the files you changed and every step's final status. Do not call ${REPORT_STEP} again.`
    : `report the next step: ${remaining.join(', ')}.`;
}

function remainingOf(plan: PlanFile, planPhaseId: string): string[] {
  const phase = plan.phases.find((p) => p.id === planPhaseId);
  return (phase?.steps ?? [])
    .filter((s) => s.status === 'pending' || s.status === 'in_progress')
    .map((s) => s.id);
}

// The phase this run is working, out of the file. A run with no resolved
// plan phase (a CR-level activity, or a plan file that could not be read)
// cannot report a step at all, and says so rather than guessing.
async function readPhase(
  input: ContractToolsInput,
): Promise<{ plan: PlanFile; phase: PlanFile['phases'][number] }> {
  if (input.planPhaseId === null) {
    throw new Error(
      `${REPORT_STEP}: this run is not working a planned phase, so there is no step to report.`,
    );
  }
  const plan = await getPlanFileStore().read(
    input.worktreePath,
    input.crDocsDir,
    input.changeRequestId,
  );
  if (plan === null) {
    throw new Error(
      `${REPORT_STEP}: this CR has no readable plan.yaml, so there is nothing to report against.`,
    );
  }
  const phase = plan.phases.find((p) => p.id === input.planPhaseId);
  if (!phase) {
    throw new Error(
      `${REPORT_STEP}: plan.yaml has no phase "${input.planPhaseId}". Its phases are ${plan.phases.map((p) => p.id).join(', ')}.`,
    );
  }
  return { plan, phase };
}

async function publishReported(
  input: ContractToolsInput,
  planPhaseId: string,
  report: Pick<ReportStepInput, 'step' | 'status' | 'note' | 'files'>,
  at: string,
  override?: 'pending',
): Promise<void> {
  if (input.phaseId === null) return;
  // `started` and a reset both read as `in_progress` on the wire: the event's
  // vocabulary is the FILE's (`planStepStatusSchema`), not the tool's.
  const settled =
    override === undefined && (report.status === 'done' || report.status === 'blocked');
  const status: CrStepReportedData['status'] = settled
    ? (report.status as 'done' | 'blocked')
    : 'in_progress';
  const data: CrStepReportedData = {
    phaseId: input.phaseId,
    planPhaseId,
    stepId: report.step,
    status,
    ...(report.note !== undefined && { note: report.note }),
    ...(report.files !== undefined && { files: report.files }),
    ...(status === 'in_progress' && { startedAt: at }),
    ...(status !== 'in_progress' && { doneAt: at }),
    activityRecordId: input.activityRecordId,
    occurredAt: at,
  };
  await getEventPublisher().publish({
    type: 'cr.step.reported',
    correlationId: '',
    changeRequestId: input.changeRequestId,
    phaseId: input.phaseId,
    occurredAt: at,
    data: data as unknown as Record<string, unknown>,
  });
  // The join-ack compare and the 20 s poll only refetch when `revision` moves
  // (`_docs/mvp_design_events_realtime.md`) — without this, a step reported
  // while the tab was hidden stays unticked until the next activity bump.
  await getCrChangeNotifier().bump(input.changeRequestId, 'step.reported', input.phaseId);
}
