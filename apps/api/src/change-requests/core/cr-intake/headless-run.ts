// A headless intake's one run (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The headless path"): the contract `cr_intake@1` run once — dsh,
// or the Null agent — with the intake as owner, its checkouts as workspace and
// its store as the document sink. It ends `submitted` or `failed`; approving
// stays an API call. The workflow activity is a line that calls this.

import type { Proposal } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { HeadlessRunCaps } from '../../../agent-execution/core/domain/agent.js';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { getLogger } from '../../../logger.js';
import { INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS } from '../../../platform/core/domain/settings/intake.js';
import { getAuditEmitter } from '../../../platform/core/ports/AuditEmitter.port.js';
import { currentRunIds, withRunContext } from '../../../run-context.js';
import { runQuestionsPort } from '../../../run-insights/core/ports/RunQuestions.port.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getFeatureExperiments } from '../ports/FeatureExperiments.port.js';
import { getFeatureHeadlessRuns } from '../ports/FeatureHeadlessRuns.port.js';
import { getStepCommentService } from '../ports/StepCommentService.port.js';
import { runToolsPorts } from '../run-tools/registry.js';
import { createEngine, type EngineOutcome } from '../structured-contract/index.js';
import { crIntakeContract } from './contract.js';
import { writesSince } from './follow-up.js';
import { withNeeds } from './needs.js';
import { getIntakeCheckouts } from './ports/IntakeCheckouts.port.js';
import { getIntakeStore } from './ports/IntakeStore.port.js';
import { changedParts } from './proposal-diff.js';
import { intakeOwner, prepareIntakeRun } from './run.js';
import { CONSUMED_REVISION_PARAMETER } from './tools.js';
import { INTAKE_STATUSES, type Intake, type IntakeStatus, isOpenIntakeStatus } from './types.js';

export interface HeadlessIntakeInput {
  intakeId: string;
  agentId: string;
  // `nullScenario` picks the Null agent's proposal: 'one_cr', 'epic_two_crs'
  // or 'needs_epic'.
  stepParameters?: Record<string, unknown>;
  // The activity's timeouts, read live from `intake.headless.*` by the launcher when the run
  // starts (_plans/settings-registry/step-execution-limits.md, 2.4). Absent on a run started
  // before they were carried here: the workflow falls back to the declarations' defaults.
  startToCloseTimeoutMs?: number;
  heartbeatTimeoutMs?: number;
  maximumAttempts?: number;
  caps?: HeadlessRunCaps;
  // What the owner wrote since the last submission, told in the first prompt
  // (_plans/intake-reruns-and-ask-about-intake.md, 1.1). Absent on a first run and on a run started
  // before it was carried: the prompt is as before.
  followUp?: string;
}

export interface HeadlessIntakeResult {
  // `skipped`: the intake was gone, over, or already submitted.
  status: 'submitted' | 'failed' | 'skipped';
  message?: string;
}

const OPEN_STATUSES: readonly IntakeStatus[] = INTAKE_STATUSES.filter(isOpenIntakeStatus);

// A write that lands while a run is live (1.5): its launch is a no-op (one workflow per intake), so
// the run itself goes again after its submit, at most this many more times, each only with at least
// `MIN_PASS_BUDGET_MS` of the activity's time left. Every pass shares one activity's
// `startToCloseTimeout` and its one attempt.
const MAX_EXTRA_PASSES = 2;
export const MIN_PASS_BUDGET_MS = 5 * 60_000;

// The words a run that could not take the owner's latest writes ends with: the page offers
// "Run the analyst again" on a failed intake (2.4).
export const WROTE_DURING_RUN =
  'The owner wrote while the analyst worked, and this run has no time or passes left to take it in: run the analyst again.';

// The run is in the intake's frame (run-logging 9.1): every line it writes carries `intakeId`, and
// with no correlation to inherit, the one its harness is given (`cr-intake:<id>`).
// `now` is the clock the passes' budget reads (a spec moves it).
export function runHeadlessIntake(
  input: HeadlessIntakeInput,
  now: () => number = Date.now,
): Promise<HeadlessIntakeResult> {
  const startedAt = now();
  return withRunContext(
    {
      intakeId: input.intakeId,
      correlationId: currentRunIds().correlationId ?? `cr-intake:${input.intakeId}`,
    },
    () => runInFrame(input, startedAt, now),
  );
}

// The run, pass after pass while the owner wrote during the one before (1.5).
async function runInFrame(
  input: HeadlessIntakeInput,
  startedAt: number,
  now: () => number,
): Promise<HeadlessIntakeResult> {
  const store = getIntakeStore();
  const deadline =
    startedAt + (input.startToCloseTimeoutMs ?? INTAKE_HEADLESS_START_TO_CLOSE_TIMEOUT_MS.default);
  let followUp = input.followUp ?? null;
  for (let pass = 0; ; pass += 1) {
    // Taken before the read, so a write between the two is in the next pass's follow-up.
    const passStartedAt = new Date(now());
    // The lifecycle read again before every pass: a cancel, a close or an approve stops it.
    const intake = await store.get(input.intakeId);
    if (intake === null) return { status: 'skipped', message: 'intake not found' };
    if (!isOpenIntakeStatus(intake.status) || intake.status === 'submitted') {
      return { status: 'skipped', message: `intake is ${intake.status}` };
    }
    const result = await runPass(intake, input, followUp);
    if (result.status !== 'submitted') return result;

    const after = await store.get(input.intakeId);
    if (after === null || after.ownerRevision <= intake.ownerRevision) return result;
    if (!isOpenIntakeStatus(after.status)) return result;
    // The owner wrote during this pass: what they wrote goes to the next one.
    const extra = pass + 1;
    if (extra > MAX_EXTRA_PASSES || deadline - now() < MIN_PASS_BUDGET_MS) {
      getLogger().warn(
        { agentId: input.agentId, pass, remainingMs: deadline - now() },
        'cr_intake.run.wrote_during_run.out_of_budget',
      );
      await store.setStatus(after.id, 'failed', {
        from: OPEN_STATUSES,
        failureReason: WROTE_DURING_RUN,
      });
      return { status: 'failed', message: WROTE_DURING_RUN };
    }
    await store.setStatus(after.id, 'drafting', { from: ['submitted'] });
    followUp = await writesSince(after.id, passStartedAt);
    getLogger().info({ agentId: input.agentId, pass: extra }, 'cr_intake.run.again');
  }
}

// One pass: the contract run once, with the owner revision it read in.
async function runPass(
  intake: Intake,
  input: HeadlessIntakeInput,
  followUp: string | null,
): Promise<HeadlessIntakeResult> {
  const store = getIntakeStore();
  let outcome: EngineOutcome;
  try {
    outcome = await runOnce(intake, input, followUp);
  } catch (error) {
    // A failed model run ends the intake with why rather than leaving it open. The workflow's
    // captured retry allowance covers failures that escape this activity, not a handled result.
    const message = errorMessage(error);
    getLogger().error({ agentId: input.agentId, err: error }, 'cr_intake.run.failed');
    await store.setStatus(intake.id, 'failed', { from: OPEN_STATUSES, failureReason: message });
    return { status: 'failed', message };
  }

  if (!outcome.delivered) {
    // Why the run delivered nothing — the run's own words, not a caught error.
    const notDelivered = outcome.message;
    getLogger().warn(
      { agentId: input.agentId, reason: notDelivered },
      'cr_intake.run.not_delivered',
    );
    await store.setStatus(intake.id, 'failed', {
      from: OPEN_STATUSES,
      failureReason: outcome.message,
    });
    return { status: 'failed', message: outcome.message };
  }
  // A model's submit tool stored the version as it was accepted; the Null
  // agent's payload reaches here without one. A submitted version newer than the one the pass
  // started on is the tool's — even when an owner write kept the intake from `submitted` (1.7).
  const previous = await store.latestProposal(intake.id);
  const stored =
    previous?.submitted === true &&
    previous.version > (intake.submittedVersion ?? 0) &&
    previous.consumedRevision === intake.ownerRevision;
  if (!stored) {
    const agent = await getAgentService().findById(input.agentId);
    let proposal: Proposal;
    try {
      proposal = await withNeeds(intake.id, outcome.output.payload as Proposal, {
        canned: agent?.type !== 'model',
      });
    } catch (error) {
      const message = errorMessage(error);
      getLogger().error({ agentId: input.agentId, err: error }, 'cr_intake.needs.failed');
      await store.setStatus(intake.id, 'failed', { from: OPEN_STATUSES, failureReason: message });
      return { status: 'failed', message };
    }
    await store.addProposal(intake.id, {
      proposal,
      changed: changedParts(previous?.proposal, proposal),
      submitted: true,
      verdict: proposal.verdict.outcome,
      consumedRevision: intake.ownerRevision,
    });
  }
  getLogger().info({ agentId: input.agentId }, 'cr_intake.run.submitted');
  return { status: 'submitted' };
}

async function runOnce(
  intake: Intake,
  input: HeadlessIntakeInput,
  followUp: string | null,
): Promise<EngineOutcome> {
  try {
    const run = await prepareIntakeRun(
      intake,
      'headless',
      input.agentId,
      new Date().toISOString().slice(0, 10),
      { ...input.stepParameters, [CONSUMED_REVISION_PARAMETER]: intake.ownerRevision },
      followUp,
    );
    const headless = await getFeatureHeadlessRuns().open({
      owner: intakeOwner(intake),
      ...(input.caps !== undefined && { caps: input.caps }),
      agentId: input.agentId,
      workspace: run.context.workspace,
      systemPrompt: run.prompt.system,
      prompt: run.prompt.first,
      correlationId: `cr-intake:${intake.id}`,
      // People's work: on ANTHROPIC_API_KEY when `apiKeyFor` lists it (claude-api-key-per-use).
      apiKeyUse: 'intake',
    });
    const engine = createEngine({
      persister: getArtifactPersister(),
      comments: getStepCommentService(),
      audit: getAuditEmitter(),
      ...runToolsPorts(),
      ...runQuestionsPort(),
    });
    const outcome = await engine.runActivity(
      { contract: crIntakeContract, activityRole: 'analyst' },
      headless.host,
      run.context,
    );
    await headless.finish(
      outcome.delivered ? { delivered: true } : { delivered: false, message: outcome.message },
    );
    return outcome;
  } finally {
    getFeatureExperiments().stop(intake.id);
    await getIntakeCheckouts().release(intake.id);
  }
}
