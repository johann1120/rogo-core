// A design's gate context for one corpus design — a detailed design (`detailedDesignSubject`) or a
// high-level design (`solutionDesignSubject`) — built by the contract's own `buildGateContext` from
// what the change request held when the design was delivered, read back out of git
// (`cr-at-delivery.ts`) instead of the database:
//
//   documentProfile  the CR-wide `documents-profile.json` as the CR folder held it at the delivery's
//                    commit, sliced for the producer's activity by `profileForActivity` — less the
//                    CR's area facts, which the committed profile was already filtered by (null
//                    areas: the superset's reach). Absent: no profile, nothing owed (a note says so).
//   priorOutputs     the intake, the triage and (for a detailed design) the high-level design
//                    before the delivery
//   revise           a delivery with `fixes`: its base and the failed list it answered
//   the CR's area list   served to `currentFunctionalAreaList` by a bench store holding the list
//                    as it stood (the ports `buildGateContext` reads are registered here: the area
//                    list store, the decision memory and the co-change index — the adapters the
//                    api wires)
//   the draft        none: the persister answers every read with no output data
//
// The worktree is the base SHA's. Nothing here needs the database.

import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import type { DetailedDesignGateContext } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import type { IArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  type CurrentFunctionalAreaList,
  type IFunctionalAreaListStore,
  registerFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { activityDocumentFacts } from '../../../src/governance/core/document-driven-governance/activity-facts.js';
import {
  type DocumentProfile,
  parseDocumentsProfile,
  profileForActivity,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type { DocumentConformanceGateContext } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import { doerLedgerOf } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { registerCoChangeIndex } from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import { registerDecisionMemory } from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { GitLogCoChangeIndex } from '../../../src/governance/infrastructure/git/GitLogCoChangeIndex.js';
import { WorktreeDecisionMemory } from '../../../src/governance/infrastructure/git/worktree-docs/WorktreeDecisionMemory.js';
import type { DesignInput } from '../check.js';
import { crDirOf } from '../corpus.js';
import { crAtDelivery, DETAILED_DESIGN, SOLUTION_ARCHITECT } from './cr-at-delivery.js';

export { DETAILED_DESIGN, SOLUTION_ARCHITECT } from './cr-at-delivery.js';

// What a gate context needs for the bench to collect the evidence rules' notices.
export interface WithDocuments {
  documents: DocumentConformanceGateContext;
}

// One producer the bench can judge at its base: its contract and the activity it runs as.
export interface DesignSubject<TPayload, TCtx extends WithDocuments> {
  activity: string;
  contract: StructuredContract<TPayload, TCtx>;
}

export const detailedDesignSubject: DesignSubject<
  SubmitDetailedDesignInput,
  DetailedDesignGateContext
> = { activity: DETAILED_DESIGN, contract: detailedDesignContract };

export const solutionDesignSubject: DesignSubject<SubmitDesignInput, DesignGateContext> = {
  activity: SOLUTION_ARCHITECT,
  contract: solutionDesignContract,
};

export interface DesignAtBase<TPayload, TCtx> {
  payload: TPayload;
  ctx: TCtx;
  notes: string[];
  // The rules' not-checked notices (`documents.warn`), as they come.
  warnings: string[];
}

// The area list each design's change request had, by the change request id the bench gives it.
const lists = new Map<string, CurrentFunctionalAreaList | null>();

const benchListStore: IFunctionalAreaListStore = {
  current: (changeRequestId) => Promise.resolve(lists.get(changeRequestId) ?? null),
  history: () => Promise.resolve([]),
  revise: () => Promise.reject(new Error('the review bench writes no area list')),
};

// `buildGateContext` persists nothing; a write would be a bench defect. A read of the record's own
// output (the high-level design's draft) finds none: the bench judges the delivered payload alone.
function refusePersisting(): Promise<never> {
  return Promise.reject(new Error('the review bench persists nothing'));
}

const noPersister = new Proxy(
  {},
  {
    get: (_target, key) =>
      key === 'readOutputData' ? () => Promise.resolve(null) : refusePersisting,
  },
) as IArtifactPersister;

/** The detailed design's gate context at its base (`designAtBase` on `detailedDesignSubject`). */
export function detailedDesignAtBase(
  input: DesignInput,
): Promise<DesignAtBase<SubmitDetailedDesignInput, DetailedDesignGateContext>> {
  return designAtBase(detailedDesignSubject, input);
}

/** `subject`'s gate context for `input`, as its contract built it at the delivery. */
export async function designAtBase<TPayload, TCtx extends WithDocuments>(
  subject: DesignSubject<TPayload, TCtx>,
  input: DesignInput,
): Promise<DesignAtBase<TPayload, TCtx>> {
  const notes: string[] = [];
  const payload = input.result as unknown as TPayload;
  const crDir = crDirOf(input.design);
  if (crDir === null) throw new Error(`stepPath ${input.design.stepPath} names no CR folder`);
  const profile = await deliveredProfile(input, crDir, subject.activity, notes);
  const ledger =
    profile === null ? null : doerLedgerOf({ profile, pathExists: null, acceptedDecisionIds: [] });
  const held = await crAtDelivery(input, crDir, ledger, subject.activity);
  notes.push(...held.notes);
  const changeRequestId = `review-bench:${input.design.id}`;
  lists.set(changeRequestId, held.incomingList);
  registerFunctionalAreaListStore(benchListStore);
  registerDecisionMemory(new WorktreeDecisionMemory());
  registerCoChangeIndex(new GitLogCoChangeIndex());
  const built = await subject.contract.buildGateContext({
    worktreePath: input.worktree,
    crDocsDir: path.join(input.worktree, crDir),
    activityRecordId: changeRequestId,
    changeRequestId,
    phaseId: null,
    planPhaseId: null,
    persister: noPersister,
    priorOutputs: held.priorOutputs,
    stepParameters: {},
    ...(profile !== null && { documentProfile: profile }),
    ...(held.revise !== undefined && { revise: held.revise }),
  });
  const warnings: string[] = [];
  const ctx: TCtx = {
    ...built,
    documents: { ...built.documents, warn: (message) => warnings.push(message) },
  };
  return { payload, ctx, notes, warnings };
}

async function deliveredProfile(
  input: DesignInput,
  crDir: string,
  activityType: string,
  notes: string[],
): Promise<DocumentProfile | null> {
  const relPath = `${crDir}/documents-profile.json`;
  const raw = await input.readAtCommit(relPath);
  if (raw === null) {
    notes.push(
      `${relPath} is not at ${input.design.commit.slice(0, 12)}: no obligation list, nothing owed`,
    );
    return null;
  }
  let superset: DocumentProfile;
  try {
    superset = parseDocumentsProfile(raw);
  } catch (error) {
    notes.push(`${relPath} does not parse (${errorMessage(error)}): no obligation list`);
    return null;
  }
  const activity = activityTypeDefinition(activityType);
  if (activity === null) throw new Error(`no activity type ${activityType}`);
  return {
    ...profileForActivity(superset, activityDocumentFacts(activity), {
      areas: null,
      changedPaths: null,
      requestKind: null,
      rigor: null,
    }),
    rowsOwed: true,
  };
}
