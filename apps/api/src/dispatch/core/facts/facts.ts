import type { OverlapIdentity } from '../ports/OverlapScoreStore.port.js';
// What the Dispatcher's rules read (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c).
// Neutral (_plans/mvp-rework/10-cr-orchestration.md, step 1): the Dispatcher and its two features,
// `overlap/` and `design-currency/`, all read these types; neither feature imports the other.
// Every fact here was derived by the feature that owns it and is only read here (decision 3):
// where each change request is and its basis (PipelineView, through `WorkInFlight`), whether a
// draft's turn has come and what it comes after (work items), what open work touches each
// functional area (the functional area index), what landed since each basis (`BaseMoves`).

import type {
  AreaTouch,
  DispatchBasis,
  DispatchChangeRequestRef,
  DispatchWorkItemRef,
  InFlightChangeRequestItem,
  StopPointExplanation,
  StopPointSource,
  WorkFiles,
} from '@rogo/api-schemas';
import { STATION_IDS } from '@rogo/api-schemas';
import type {
  StopAfter,
  StopAfterSetting,
} from '../../../change-requests/core/domain/stop-point.js';
import type {
  BaseMovesResult,
  BaseMovesSince,
} from '../../../change-requests/core/ports/BaseMoves.port.js';
import type { AreaTree } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { OpenTargets } from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import { type DispatchPlace, placeOf } from '../place/place.js';
import type { CapabilityMapEntry } from '../ports/CapabilityMap.port.js';

import type { StoredJudgement, StoredPermission } from '../ports/DispatchStore.port.js';

export type Readiness = 'ready' | 'waits' | 'ended';

// One open change request, as the rules read it.
export interface DispatchChangeRequest {
  plannedDatabaseTargets?: import('@rogo/api-schemas').PlannedDatabaseTarget[];
  ref: DispatchChangeRequestRef;
  // A draft its start has claimed: started (`ref.started`), not running yet
  // (_plans/functional-areas/functional-area-hierarchy.md, 1.13).
  claimed: boolean;
  // Live step-in, supplied by PipelineView.
  stepped?: boolean;
  predecessorEnded?: boolean;
  place?: DispatchPlace;
  overlapSources?: import('../ports/OverlapSources.port.js').OverlapSources | null;
  overlapIdentity?: OverlapIdentity;
  codeMapVersion?: string;
  // What its code changes touch that two pieces of work must never change at once (tables,
  // migrations, the workflow version), read in process when the facts are built
  // (`IConflictResources`). Undefined: not read; `unreadable`: the read failed (said as an error).
  resources?:
    | import('../overlap-score/resources/index.js').ResourceExtraction
    | 'unreadable'
    | null;
  // Per changed path, the base-side line ranges its committed hunks replace; read with `resources`.
  changedLines?: Readonly<Record<string, readonly (readonly [number, number])[]>>;
  // Its frozen definition predates the design split (07): its design is one step, the high-level
  // design (_plans/mvp-rework/10-cr-orchestration.md, step 2).
  preDesignSplit: boolean;
  // Its definition skips the detailed design at its triage's depth (a `minimal` triage,
  // design-levels-adoption 9.4): its design is the high-level design, as `preDesignSplit`'s is.
  detailedDesignSkipped: boolean;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md), as the in-flight view reads it: the
  // stop its start was given, when its run reached it, and its release. Null: started without one.
  // A stop and no release is designing: it holds nothing and is held by nothing until released.
  stop: {
    source?: StopPointSource | undefined;
    explanation?: StopPointExplanation | undefined;
    predecessorsOverridden?: true | undefined;
    after: StopAfter;
    stoppedAt: string | null;
    releasedAt: string | null;
  } | null;
  // A draft's turn; null once started or claimed.
  readiness: Readiness | null;
  // Since when its turn has come.
  readySince: string | null;
  declared: string[];
  // Where its latest detailed design lands, as the in-flight view reads it (_plans/mvp-rework/
  // 10-cr-orchestration.md, "Designed areas"); empty until it has one. Holds like `declared`.
  designed: string[];
  // The files its work touches, as the in-flight view reads them (_plans/dispatcher-keeps-work-
  // moving.md, 6.2; `workFilesSchema`): what its detailed design names and its committed phases
  // changed, with why that may not be all. Null until it has a detailed design: unknown.
  files: WorkFiles | null;
  // `viaHubsOnly`: every file that reached it is on the hub list — report-only, it holds nothing.
  changed: { functionalAreaId: string; files: number; viaHubsOnly: boolean }[];
  // Every change request it comes after, directly or through the chain.
  predecessors: string[];
  // Every work item with no change request yet that it waits on (the chain's readiness): it is
  // held before implementation until each is built, as on `predecessors`.
  waitsOnWorkItems: string[];
  basis: InFlightChangeRequestItem['basis'];
  planMoved: { version: number; what: string }[];
  // How far along it is: its station's place on the line.
  progress: number;
}

// One piece of started work.
export interface StartedWork {
  // Independent pause guard: a design is never a pause target, even if misclassified upstream.
  station?: DispatchChangeRequestRef['station'];
  id: string;
  repositoryId: string;
  declared: readonly string[];
  // What its committed phases changed; `viaHubsOnly` when only hub files reached it.
  changed: readonly { functionalAreaId: string; viaHubsOnly: boolean }[];
  // Where its detailed design lands (_plans/mvp-rework/10-cr-orchestration.md, "Designed areas").
  designed?: readonly string[];
  // The files its work touches (6.2); null or absent, unknown.
  files?: WorkFiles | null;
  // When its pipeline started, ISO; null when not recorded (a change request started before
  // the time was kept: it has run longest).
  startedAt: string | null;
  // A draft its start has claimed, or a start made in this pass: it starts now, the latest of all.
  claimed: boolean;
  // When its release from its stop point was claimed (10), ISO; null without one. A release made
  // in this pass is the latest of all, as a claimed start.
  releasedAt?: string | null;
}

// One open work item, as the rules read it.
export interface DispatchWorkItem {
  ref: DispatchWorkItemRef;
  target: OpenTargets;
  hasOpenChangeRequest: boolean;
  hasIntake: boolean;
}

// What landed since a change request's basis, in its own repository. Out of date is a question
// of that repository alone: a merge in another moves no basis of its, a capability
// notwithstanding.
export interface Landed {
  basis: DispatchBasis;
  result: BaseMovesResult;
}

export interface DispatchFacts {
  now: Date;
  customerId: string;
  changeRequests: DispatchChangeRequest[];
  // Completed change requests whose merge has not been seen: started work for the hold
  // (`hold.ts`) and nothing else reads them — no rule reports on a done one.
  unmerged: DispatchChangeRequest[];
  // The live permissions to run together (Phase 5, 5.4), oldest first.
  permissions: readonly StoredPermission[];
  workItems: DispatchWorkItem[];
  // `<repositoryId>:<functionalAreaId>` → every touch of that functional area.
  touches: ReadonlyMap<string, AreaTouch[]>;
  trees: ReadonlyMap<string, AreaTree>;
  landed: ReadonlyMap<string, Landed>;
  // Each change request's judgements, oldest first.
  judgements: ReadonlyMap<string, StoredJudgement[]>;
  // The finding keys a person dismissed. An overlap's key names the functional areas met as they
  // are now, so one dismissed under an id the map has since renamed or split no longer matches:
  // it lapses and the overlap shows again. It is a report preference, not a store of ids, so it is
  // never rewritten (_plans/functional-areas/functional-area-hierarchy.md, step 2.4).
  dismissed: ReadonlySet<string>;
  judged: { today: number; max: number };
  // The display number of each change request a landed commit merged ("CR-9").
  names: ReadonlyMap<string, string>;
  // The customer's capabilities (chunk 10): their members count as one functional area.
  capabilities: readonly CapabilityMapEntry[];
  // Each repository's resolved `dispatcher.stopAfter` and `dispatcher.maxImplementing`
  // (_plans/mvp-rework/10-cr-orchestration.md), read with the facts as the switch is. A repository
  // not in them reads as the defaults: no stop, one implementing at a time.
  repositorySettings: ReadonlyMap<string, RepositoryDispatchSettings>;
  ownerHeld?: ReadonlySet<string>;
}

export function ownerHeld(facts: DispatchFacts, cr: DispatchChangeRequest): boolean {
  return cr.ref.workItemId !== null && facts.ownerHeld?.has(cr.ref.workItemId) === true;
}

export interface RepositoryDispatchSettings {
  decision?: 'hold' | 'shadow' | 'degree';
  stopAfter: StopAfterSetting;
  // 0: no cap beyond the overlap hold.
  maxImplementing: number;
}

export const DEFAULT_REPOSITORY_SETTINGS: RepositoryDispatchSettings = {
  decision: 'degree',
  stopAfter: 'solution_architect',
  maxImplementing: 3,
};

export function repositorySettingsOf(
  facts: Pick<DispatchFacts, 'repositorySettings'>,
  repositoryId: string,
): RepositoryDispatchSettings {
  return facts.repositorySettings.get(repositoryId) ?? DEFAULT_REPOSITORY_SETTINGS;
}

// ── the stop point (_plans/mvp-rework/10-cr-orchestration.md) ──────────────────

// Started with a stop point and not released: it designs, beside anything.
export function isDesigning(cr: Pick<DispatchChangeRequest, 'ref' | 'stop'>): boolean {
  return cr.ref.started && placeOf(cr) === 'designing';
}

// Waiting at its stop point: arrived, its run not gone on. Its release may be claimed already (a
// signal whose outcome was not known): `releaseClaimed`.
export function isWaiting(cr: Pick<DispatchChangeRequest, 'ref' | 'stop'>): boolean {
  return cr.ref.started && cr.stop !== null && cr.stop.stoppedAt !== null;
}

export function releaseClaimed(cr: Pick<DispatchChangeRequest, 'stop'>): boolean {
  return cr.stop?.stoppedAt != null && cr.stop.releasedAt !== null;
}

// ── the basis ───────────────────────────────────────────────────────────────

// In its own repository (7c, "The basis in each repository"): `base_sha` once started, else
// `brief_sha`, else its creation time.
export function basisOf(cr: Pick<DispatchChangeRequest, 'basis'>): DispatchBasis {
  if (cr.basis.baseSha !== null) return { kind: 'base', sha: cr.basis.baseSha, at: null };
  if (cr.basis.briefSha !== null) return { kind: 'brief', sha: cr.basis.briefSha, at: null };
  return { kind: 'time', sha: null, at: cr.basis.createdAt };
}

export function sinceOf(basis: DispatchBasis): BaseMovesSince {
  return basis.sha === null ? { at: basis.at ?? new Date(0).toISOString() } : { sha: basis.sha };
}

// The key a judgement is stored under for a basis: its sha, or `at:<iso>`.
export function sinceKeyOf(basis: DispatchBasis): string {
  return basis.sha ?? `at:${basis.at ?? ''}`;
}

// Its station's place on the line, for "less far along".
export function progressOf(station: string): number {
  const index = (STATION_IDS as readonly string[]).indexOf(station);
  return index === -1 ? 0 : index;
}

/**
 * Whether a change request's design is its high-level design alone (design-levels-adoption 9.4):
 * frozen before the design split, or its triage's depth skips the detailed design.
 */
export function highLevelDesignOnly(
  cr: Pick<DispatchChangeRequest, 'preDesignSplit' | 'detailedDesignSkipped'>,
): boolean {
  return cr.preDesignSplit || cr.detailedDesignSkipped;
}
