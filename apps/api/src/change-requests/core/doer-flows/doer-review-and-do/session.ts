import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import type { IStepCommentService, StepCommentInput } from '../../ports/StepCommentService.port.js';
import {
  activityCompletionChecks,
  activityIoCompletionChecks,
} from '../../structured-contract/completion/ready-for-review.js';
import { withWorkBinding } from '../../structured-contract/completion/self-review.js';
import {
  type ContractToolsInput,
  DraftState,
  evaluateSubmission,
  type GateContextInput,
  type ObtainInput,
  priorPayload,
  type StructuredContract,
  toolWireName,
} from '../../structured-contract/index.js';
import { withReviewExperiments } from '../../structured-contract/review-experiments.js';
import {
  reviewRevisionOf,
  submittedRevisionOf,
} from '../../structured-contract/review-revision.js';
import { createValidationRecordStore } from '../../structured-contract/validation-record.js';

const REVIEW_INTRO =
  'Independently decide whether the supplied design will work. Trace the request and architecture through the actual code, including failure and recovery paths. Judge every assigned obligation from evidence and address significant defects anywhere in the design.';
const REVIEW_EVIDENCE =
  'A matched quotation confirms text. Follow the behavior it claims through the next action. Even before implementation, run_experiment can exercise existing dependencies with a temporary spec and simulated inputs. Use it where an observed result would resolve uncertainty. Look for pinned sibling repositories under _repositories/. Each run_experiment starts on a fresh copy. Leave short visible review_note observations including what you checked, what failed or could not run and what you changed.';
const REVIEW_ASK =
  'Use ask_person for material decisions blocking this design that the evidence cannot resolve. Resume with the answer. Leave later release checks to the appropriate stage.';
const REVIEW_NO_ASK =
  'You cannot ask a person in this session. Record a material decision the evidence cannot resolve as a review_note and decide on what is known. Leave later release checks to the appropriate stage.';
const REVIEW_SUBMIT =
  'Approve a sound design unchanged with your own obligation assessments. Otherwise fix it in this session, verify the changes and submit the complete revision for independent review. Omitted claims carry forward for rechecking. Supply a replacement list if they change.';

const WORK_INTRO =
  'Independently decide whether the delivered work is right. Trace the request, the design and the plan through the changed code, including failure and recovery paths and every route to the changed behavior. Judge every assigned obligation from evidence and address significant defects anywhere in the delivered work.';
const WORK_EVIDENCE =
  'A matched quotation confirms text. Follow the behavior it claims through the next action. run_experiment exercises the work on a fresh copy with a temporary spec. Use it where an observed result would resolve uncertainty. Leave short visible review_note observations including what you checked, what failed or could not run and what you changed.';
const WORK_ASK =
  'Use ask_person for material decisions blocking this work that the evidence cannot resolve. Resume with the answer. Leave later release checks to the appropriate stage.';
const WORK_SUBMIT =
  'Approve sound work unchanged with your own obligation assessments, and only when you changed no file. Otherwise fix the defect and its related behavior in the work tree in this session, run the checks with run_check until they pass, and submit a revision for independent review. A revision carries only what you change in the report: a summary of the fix and any step, answer or note the fix alters. Everything you omit carries forward from the delivery under review. Never commit.';

export function reviewAndDoPromptFor(asks: boolean, writes = false): string {
  return (
    writes
      ? [WORK_INTRO, WORK_EVIDENCE, asks ? WORK_ASK : REVIEW_NO_ASK, WORK_SUBMIT]
      : [REVIEW_INTRO, REVIEW_EVIDENCE, asks ? REVIEW_ASK : REVIEW_NO_ASK, REVIEW_SUBMIT]
  ).join('\n');
}

export const reviewAndDoPrompt = reviewAndDoPromptFor(true);

function withoutRevisionFindings(protocol: StructuredContract['reviewProtocol']) {
  if (protocol?.side !== 'reviewer') return {};
  if (protocol.findingClaimsOf === undefined) return {};
  return {
    reviewProtocol: {
      ...protocol,
      findingClaimsOf: (payload: unknown) =>
        reviewRevisionOf(payload) === undefined ? (protocol.findingClaimsOf?.(payload) ?? []) : [],
    },
  };
}

export function reviewSession(
  review: StructuredContract,
  producer: StructuredContract,
  comments: IStepCommentService,
  owner: Omit<StepCommentInput, 'commentText' | 'disposition'>,
  deliveryId?: string,
  treeOf?: () => Promise<string | null>,
) {
  let source: GateContextInput | undefined;
  let gateOfRevision: unknown;
  const writes = producer.writesWorktree === true;
  const experiments = withReviewExperiments(review);
  const contract: StructuredContract = {
    ...experiments,
    ...withoutRevisionFindings(experiments.reviewProtocol),
    ...(writes && {
      allowedTools: [
        ...new Set([
          ...review.allowedTools,
          ...producer.allowedTools.filter((name) => !name.startsWith('mcp__')),
        ]),
      ],
      disallowedTools: producer.disallowedTools,
      stepTools: [...new Set([...(experiments.stepTools ?? []), ...(producer.stepTools ?? [])])],
      writesWorktree: true,
      revises: {
        completionChecks: activityCompletionChecks(producer),
        ioCompletionChecks: (run) => activityIoCompletionChecks(producer, run),
        workOf(submitted: unknown) {
          const payload = reviewRevisionOf(submitted);
          return payload === undefined || gateOfRevision === undefined
            ? undefined
            : { payload, gateContext: gateOfRevision };
        },
      },
    }),
    async buildGateContext(input) {
      source = input;
      return review.buildGateContext(input);
    },
  };
  async function attach(
    input: ObtainInput,
    revisionDocuments: NonNullable<GateContextInput['documentProfile']> | null,
  ) {
    if (!source) throw new Error('Missing review context');
    const { session } = input;
    if (!(session.state instanceof DraftState)) throw new Error('Missing review draft');
    const state = session.state;
    const toolsInput = session.toolsInput as ContractToolsInput;
    const submit = producer
      .buildTools(toolsInput)
      .sessionTools.tools.find((t) => t.name === producer.submitTool);
    if (!submit) throw new Error('Missing producer submission tool');
    const base = { ...source };
    delete base.reviewProtocol;
    if (revisionDocuments) base.documentProfile = revisionDocuments;
    else delete base.documentProfile;
    if (writes && reviewRevisionOf(state.submitted()) !== undefined)
      gateOfRevision = await producer.buildGateContext(base);
    const tools = session.sessionTools.tools;
    const approve = tools.find((t) => t.name === review.submitTool);
    if (!approve) throw new Error('Missing reviewer submission tool');
    input.outputSchema =
      'Use ' +
      review.submitTool +
      (writes
        ? ' with exactly one of approval (no file changed) or revision (what the fix changes in the report; the fixed work tree is the work). Use the same shape as candidate in check_submission.'
        : ' with exactly one of approval (unchanged) or revision (the complete corrected design). Use the same shape as candidate in check_submission.');
    const check = tools.find((tool) => tool.name === 'check_submission');
    const preview = check?.handler;
    const handle = approve.handler;
    const approval = Object.fromEntries(
      Object.entries(approve.inputSchema).filter(
        ([key]) => !['verdict', 'comments', 'conditions', 'claimChallenges'].includes(key),
      ),
    );
    approve.description = input.outputSchema;
    approve.inputSchema = {
      approval: z.object(approval).optional(),
      revision: (writes
        ? z.object(submit.inputSchema).partial()
        : z.object(submit.inputSchema)
      ).optional(),
    };
    function withPreviousClaims(revision: Record<string, unknown>) {
      const claims = priorPayload(base.priorOutputs, producer.activityType)['claims'];
      return revision['claims'] === undefined && Array.isArray(claims) && claims.length > 0
        ? { ...revision, claims }
        : revision;
    }
    async function submitRevision(revision: Record<string, unknown>, dryRun: boolean) {
      const design = writes
        ? { ...priorPayload(base.priorOutputs, producer.activityType), ...revision }
        : withPreviousClaims(revision);
      const gate = await producer.buildGateContext(base);
      const result = await evaluateSubmission(producer, gate, design, {
        worktreeRoot: base.worktreePath,
        changeRequestId: base.changeRequestId,
        ...(dryRun && { mode: 'dry_run' as const }),
      });
      if (result.kind !== 'accepted') {
        const reason = result.kind === 'gate' ? result.refusal : result;
        if (dryRun) return reason;
        throw new Error(JSON.stringify(reason));
      }
      if (dryRun) return { kind: 'accepted', notRun: ['Completion checks and independent review'] };
      if (!isRecord(result.payload)) throw new Error('Missing revised work');
      refuseSecondSubmission();
      const previous = state.draftPatch();
      state.recordSubmission(submittedRevisionOf(result.payload));
      try {
        await toolsInput.persister.mergeOutputData(owner.activityRecordId, state.draftPatch());
      } catch (error) {
        state.hydrate(previous);
        throw error;
      }
      state.submissionPersisted();
      if (writes) await bindRevision(gate, result.payload);
      return { submitted: true };
    }
    async function bindRevision(gate: unknown, payload: Record<string, unknown>) {
      gateOfRevision = gate;
      const binding = { digest: payloadDigest(payload), tree: (await treeOf?.()) ?? null };
      await createValidationRecordStore({
        activityRecordId: owner.activityRecordId,
        state,
        persist: (patch) => toolsInput.persister.mergeOutputData(owner.activityRecordId, patch),
      }).update((record) => withWorkBinding(record, binding, new Date().toISOString()));
    }
    function refuseSecondSubmission() {
      if (!writes && state.submitted() !== undefined) throw new Error('Work already submitted');
    }
    function dispatch(dryRun: boolean): SessionToolDefinition['handler'] {
      return async (raw, ctx) => {
        const candidate = dryRun ? raw['candidate'] : raw;
        if (
          !isRecord(candidate) ||
          isRecord(candidate['approval']) === isRecord(candidate['revision'])
        )
          throw new Error('Send exactly one of approval or revision.');
        refuseSecondSubmission();
        const revision = candidate['revision'];
        if (!isRecord(revision)) {
          const normalized = {
            ...(candidate['approval'] as Record<string, unknown>),
            verdict: 'approve',
            comments: [],
            conditions: [],
            claimChallenges: [],
          };
          if (dryRun && preview) return preview({ candidate: normalized }, ctx);
          return handle(normalized, ctx);
        }
        return submitRevision(revision, dryRun);
      };
    }
    approve.handler = dispatch(false);
    if (check) check.handler = dispatch(true);
    const extra: SessionToolDefinition[] = [
      {
        name: 'review_note',
        description:
          'Leave a visible note on this step. Set deferred for an issue you knowingly leave open for a later stage.',
        inputSchema: { text: z.string(), deferred: z.boolean().optional() },
        handler: async (raw) => {
          const commentText = z.string().trim().min(1).parse(raw['text']);
          if (raw['deferred'] === true && deliveryId === undefined)
            throw new Error('No delivery is under review to defer an issue on.');
          await comments.create({
            ...owner,
            commentText,
            ...(raw['deferred'] === true &&
              deliveryId !== undefined && { disposition: { kind: 'deferred', deliveryId } }),
          });
          return { saved: true };
        },
      },
    ];
    tools.push(...extra);
    session.allowedTools.push(
      ...extra.map((t) => toolWireName(session.sessionTools.serverName, t.name)),
    );
  }
  return { contract, attach };
}
