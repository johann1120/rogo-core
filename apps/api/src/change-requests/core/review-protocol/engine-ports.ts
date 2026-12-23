import { isRecord } from '@rogo/api-schemas/primitives';
// The review protocol's engine ports (design-review-convergence 8.1, 8.5), spread into
// `createEngine({...})` by every place that builds a change request's engine — the headless run,
// the hosted session, the finalizer — the way `runQuestionsPort()` is: the activity records the
// gate's history is read from, the follow-up list, and a delivery's trees (`delivered-tree.ts`).
// Empty while either is not wired (a unit test's process): the engine then judges each submission
// alone and files nothing.

import type { UpstreamRef } from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import {
  type CompletionExecutionFacts,
  completionExecutionFieldsOf,
} from '../domain/completion-input.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { CorrectionDelivery, DesignCorrectionExecution } from '../domain/design-correction.js';
import {
  collectPriorOutput,
  type PriorOutputDirective,
  priorOutputsByUpstream,
  type UpstreamReads,
} from '../domain/prior-output.js';
import { currentRunRecordsOf } from '../domain/run-history-scope.js';
import { testSelectionOwnerOf } from '../domain/test-selection.js';
import { readGateDefinition } from '../gate-history/definition.js';
import { planAmendmentsOf } from '../pipeline/plan-amendments/plan-amendments.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { findCrStore } from '../ports/CrStore.port.js';
import {
  findFunctionalAreaListStore,
  type IFunctionalAreaListStore,
} from '../ports/FunctionalAreaListStore.port.js';
import { getReviewFollowUps } from '../ports/ReviewFollowUps.port.js';
import type { ISubmissionWaivers } from '../ports/SubmissionWaivers.port.js';
import type { ContractRunFacts } from '../structured-contract/contract.js';
import type { ReviewProtocolPorts } from '../structured-contract/engine.js';
import { CrStoreSubmissionWaivers } from '../submission-checks/submission-waivers.js';
import { deliveredTreePort } from './delivered-tree.js';
import { DesignCorrectionRefusedError } from './design-correction.js';
import { exactDesignRunReferences } from './exact-design-delivery.js';
import { failedListOfRecord } from './revise-run.js';
import { priorOutputDirectivesAt } from './roster.js';
import { runUpstreamOf, toldUpstream } from './upstream-reads.js';

// The change request's functional area list (15-functional-domain-gates), spread beside the review
// protocol's: the store an accepted design's list is written to. Empty while it is not wired.
export function functionalAreaListPorts(): { functionalAreaLists?: IFunctionalAreaListStore } {
  const store = findFunctionalAreaListStore();
  return store === null ? {} : { functionalAreaLists: store };
}

// Whether the unwired warning was said: once per process, the first time an engine is built
// without the ports (a worker or api that boots without them), never once per run.
let unwiredSaid = false;

export function reviewProtocolPorts(): {
  reviewProtocol?: ReviewProtocolPorts;
  submissionWaivers?: ISubmissionWaivers;
} {
  const store = findCrStore();
  const waivers =
    store === undefined ? {} : { submissionWaivers: new CrStoreSubmissionWaivers(() => store) };
  try {
    const records = getActivityRecordRepository();
    return {
      ...waivers,
      reviewProtocol: {
        // The gate's history is the current run's (activity-data-model 5.1): an earlier run's
        // deliveries are never this gate's rounds.
        history: {
          listForChangeRequest: (changeRequestId) =>
            currentRunRecordsOf(changeRequestId, { records }),
        },
        definitionOf: readGateDefinition,
        planAmendmentsOf: (changeRequestId) => planAmendmentsOf(changeRequestId),
        followUps: getReviewFollowUps(),
        // The trees a worktree-writing doer's delivery is compared by (plan-review-on-the-shared-
        // doer-reviewer-base 4.3), over the process's git and repository services.
        deliveredTrees: deliveredTreePort(),
      },
    };
  } catch (error) {
    // A port getter throws only when its port was never wired: the engine then judges each
    // submission alone and files nothing.
    if (!unwiredSaid) {
      unwiredSaid = true;
      getLogger().warn({ err: error }, 'review_protocol.ports_unwired');
    }
    return waivers;
  }
}

/**
 * What a run is beside its frozen settings (`ContractRunFacts`, obligation-list-review-and-scoped-
 * revision 3.2), off its own record: a revise when its `inputData` carries a failed list. For a
 * caller that holds no execute input — a hosted session, the finalizer. Required persisted
 * references and current-run ownership fail closed when they cannot be read. The run's upstream
 * (plan-review-on-the-shared-doer-reviewer-base 3.2) is read back as it was persisted — its ids
 * (`upstream`, `reviewed`), or a legacy `reviewedDeliveries` — and read by id (`upstreamReads`).
 */
export interface ExactContractRunFacts extends ContractRunFacts, CompletionExecutionFacts {
  designCorrection?: DesignCorrectionExecution;
  reviewedDeliveries?: CorrectionDelivery[];
  upstream?: UpstreamRef[];
  reviewed?: UpstreamRef;
  upstreamReads?: UpstreamReads;
}

// The run's own record among the current run's records (activity-data-model 5.1): a record of an
// earlier run is not this run's, and refuses like a missing one. Its persisted references are read
// back and its upstream read by id, every reference held to the run's ownership.
async function storedRunOf(changeRequestId: string, activityRecordId: string) {
  const records = await currentRunRecordsOf(changeRequestId);
  const matches = records.filter((record) => record.id === activityRecordId);
  const record = matches.length === 1 ? matches[0] : undefined;
  if (record?.changeRequestId !== changeRequestId)
    throw new DesignCorrectionRefusedError('current run ownership is missing or ambiguous');
  const stepKey = record.inputData?.['stepKey'];
  const references = exactDesignRunReferences(
    {
      activityRecordId,
      changeRequestId,
      phaseId: record.phaseId,
      activityType: record.activityType,
      stepKey: typeof stepKey === 'string' ? stepKey : '',
    },
    records,
  );
  const upstream = toldUpstream(references)
    ? runUpstreamOf(references, {
        changeRequestId,
        planAmendments: await planAmendmentsOf(changeRequestId),
        records,
        // Only the legacy references are held to the frozen owner of each producer.
        definition:
          (references.upstream === undefined && references.reviewed === undefined) ||
          references.aggregateLevel !== undefined ||
          references.phaseDeliveries !== undefined
            ? await readGateDefinition(changeRequestId)
            : null,
        activityType: record.activityType,
      })
    : undefined;
  return { records, record, references, upstream };
}

export async function runFactsOf(
  changeRequestId: string,
  activityRecordId: string,
): Promise<ExactContractRunFacts> {
  const { records, record, references, upstream } = await storedRunOf(
    changeRequestId,
    activityRecordId,
  );
  const { designCorrection, reviewedDeliveries } = references;
  const parameters = record.inputData?.['parameters'];
  const panel = record.inputData?.['panel'];
  const member =
    panel !== null &&
    typeof panel === 'object' &&
    !Array.isArray(panel) &&
    (panel as Record<string, unknown>)['role'] === 'member';
  const recordedDefinition = await recordedDefinitionOf(changeRequestId);
  const testSelection = testSelectionOwnerOf(recordedDefinition?.cr.steps);
  return {
    ...completionExecutionFieldsOf(references),
    ...(testSelection !== null && { testSelection }),
    ...(isRecord(parameters) &&
      parameters['findingProtocol'] === 2 && { findingProtocol: 2 as const }),
    revise:
      !(designCorrection !== undefined && member) &&
      failedListOfRecord(records, activityRecordId).length > 0,
    ...(designCorrection === undefined ? {} : { designCorrection }),
    ...(reviewedDeliveries === undefined ? {} : { reviewedDeliveries }),
    ...(references.upstream === undefined ? {} : { upstream: references.upstream }),
    ...(references.reviewed === undefined ? {} : { reviewed: references.reviewed }),
    ...(upstream === undefined ? {} : { upstreamReads: upstream.reads }),
  };
}

/**
 * Hosted prompt/profile and committed finalizer read the run's upstream by the ids it persisted:
 * every level doer's entry of `priorOutputs` replaced by the accepted delivery (or dropped where
 * the upstream names none). A run told nothing keeps what it was handed.
 */
export async function priorOutputsOfRun(
  changeRequestId: string,
  activityRecordId: string,
  priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
): Promise<Record<string, Record<string, unknown>>> {
  const { upstream } = await storedRunOf(changeRequestId, activityRecordId);
  if (upstream === undefined) return { ...priorOutputs };
  return priorOutputsByUpstream(priorOutputs, upstream.reads);
}

/**
 * One `prior_output` directive of a run: a level doer's read by id when the run's upstream is
 * known (`upstreamReads`, from `runFactsOf` or the gatherer), by recency otherwise. A directive that
 * names a side of the run's gate (`of`, plan-review-on-the-shared-doer-reviewer-base 5.2) reads the
 * activity types the CR's frozen gate row puts there (`gateDoersOf`) — `definition` when the caller
 * holds it (null: none), else the CR's recorded definition; the default tables without one.
 */
export async function collectPriorOutputForRun(
  into: Record<string, Record<string, unknown>>,
  directive: PriorOutputDirective,
  declaringActivityType: string,
  changeRequestId: string,
  upstreamReads?: UpstreamReads,
  definition?: DefinitionSnapshot | null,
): Promise<void> {
  const frozen =
    directive.of === undefined || definition !== undefined
      ? definition
      : await recordedDefinitionOf(changeRequestId);
  for (const named of priorOutputDirectivesAt(
    directive,
    declaringActivityType,
    frozen ?? undefined,
  ))
    await collectPriorOutput(into, named, declaringActivityType, changeRequestId, upstreamReads);
}

// The CR's recorded definition for a gate lookup; null — the default tables — when it has none or
// it does not match its hash (logged), as the gatherer reads it (`gateDefinitionOf`).
async function recordedDefinitionOf(changeRequestId: string): Promise<DefinitionSnapshot | null> {
  try {
    return await readGateDefinition(changeRequestId);
  } catch (error) {
    getLogger().warn({ err: error, changeRequestId }, 'review_protocol.definition_unavailable');
    return null;
  }
}
