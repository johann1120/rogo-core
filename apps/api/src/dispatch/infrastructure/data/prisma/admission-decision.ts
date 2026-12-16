import { withSnapshotIdentity } from '../../../core/overlap-score/snapshot.js';
// The start admission's facts, turned into its decision
// (_plans/functional-areas/functional-area-hierarchy.md, 1.13 and 5.3). The adapter
// (`PrismaStartAdmission.ts`) reads the rows inside its lock; the integration harness reads the
// same facts from its in-memory store. Both decide here, so the fake and the real adapter differ
// only in how they read and how they serialize.
//
// What a piece of started work changed is placed in functional areas with today's code map, as
// the in-flight view places it (`placeChanges`): a change reached only through hub files holds
// nothing. The hold itself is `dispatch/core/overlap/hold.ts`'s; the switch's part `admission.ts`'s.

import type { CompiledAreaIndex, InFlightState, StationId, WorkFiles } from '@rogo/api-schemas';
import { sameStopArrival } from '../../../../change-requests/core/domain/stop-arrival.js';
import {
  type DesignOutputs,
  designedAreasOf,
  NO_DESIGN,
  placeChanges,
} from '../../../../change-requests/core/pipeline/in-flight/areas.js';
import {
  type ChangeEvidence,
  workFilesOf,
} from '../../../../change-requests/core/pipeline/in-flight/work-files.js';
import {
  type AreaTree,
  areaTreeOf,
  type RepositoryAreaMap,
} from '../../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { admissionOf } from '../../../core/admission.js';
import { allowanceOf, blockingScoreOf } from '../../../core/decide/decide.js';
import type { DispatchChangeRequest, StartedWork } from '../../../core/facts/facts.js';
import type { HoldPermission } from '../../../core/overlap/hold.js';
import { codeMapVersionOf, type OverlapIdentity } from '../../../core/overlap-score/evidence.js';
import { placeOf } from '../../../core/place/place.js';
import type { CapabilityMapEntry } from '../../../core/ports/CapabilityMap.port.js';
import type {
  Admission,
  AdmitOptions,
  ReleaseAdmission,
  ReleaseOptions,
  StopArrival,
} from '../../../core/ports/StartAdmission.port.js';

// One change request as the admission reads it: as recorded, never git.
export interface AdmissionRow {
  id: string;
  number: number;
  repositoryId: string;
  status: string;
  // The claim: a draft with it set is being started (1.13).
  startedBy: string | null;
  startedAt: Date | null;
  // `metadata.areas` as recorded (`unmapped` left out); former ids resolve where the map is read.
  declaredAreas: string[];
  // The code files its phases' commits changed, `_rogo/` bookkeeping left out.
  changedFiles: string[];
  // The same phases' changes as evidence of the files its work touches
  // (_plans/dispatcher-keeps-work-moving.md, 6.2; `changeEvidenceOf`). Absent: not read, which
  // reads as incomplete — the hold then compares functional areas alone, as before.
  changes?: ChangeEvidence;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): with a stop and no release it is
  // designing, and holds nothing. Absent: none.
  stopAfter?: string | null;
  releasedAt?: Date | null;
  // Canonical stop progress plus an exact-arrival pending resource claim.
  implementing?: boolean;
  stop?: { arrival: StopArrival | null; passed: boolean; claimed: boolean };
  // Its latest design outputs, as far as its designed areas read them: where its detailed design
  // lands holds like what it declared (_plans/mvp-rework/10-cr-orchestration.md, "Designed
  // areas"). Absent: none.
  design?: DesignOutputs;
  overlapIdentity?: OverlapIdentity;
  overlapSources?: import('../../../core/ports/OverlapSources.port.js').OverlapSources | null;
  station?: StationId;
  state?: InFlightState;
  stepped?: boolean;
  predecessors?: string[];
  // Earlier work items with no change request yet that it waits on: never released past them.
  waitsOnWorkItems?: string[];
  predecessorEnded?: boolean;
}

export interface AdmissionWorld {
  currentMapVersions?: ReadonlyMap<string, string>;
  snapshotNow?: Date;
  churnFreshnessMs?: number;
  // Each repository's code map; one with none is left out.
  maps: ReadonlyMap<string, RepositoryAreaMap>;
  capabilities: readonly CapabilityMapEntry[];
  // The live permissions to run together.
  permissions: readonly HoldPermission[];
  // The Dispatcher's switch for the customer.
  acts: boolean;
  decision?: 'hold' | 'shadow' | 'degree';
  // Each change request's resources as read before the lock, with the base and head they were read
  // at (`IConflictResources`); a row whose head moved since is unreadable, never apart.
  resources?: ReadonlyMap<string, ReadResources>;
}

export interface ReadResources {
  baseSha: string | null;
  headSha: string | null;
  resources: NonNullable<DispatchChangeRequest['resources']> | null;
  changedLines?: DispatchChangeRequest['changedLines'];
}

function withResources(cr: DispatchChangeRequest, world: AdmissionWorld): DispatchChangeRequest {
  if (world.resources === undefined) return cr;
  const read = world.resources.get(cr.ref.id);
  const readAt = read === undefined ? null : `${String(read.baseSha)}..${String(read.headSha)}`;
  const now = `${String(cr.overlapIdentity?.baseSha ?? null)}..${String(cr.overlapIdentity?.headSha ?? null)}`;
  if (readAt !== now || read === undefined) return { ...cr, resources: 'unreadable' };
  return {
    ...cr,
    resources: read.resources,
    ...(read.changedLines === undefined ? {} : { changedLines: read.changedLines }),
  };
}

// Implementing (10): started with no stop point, or released from it. A row with a stop and no
// release designs, and holds nothing.
export function implementingRow(
  row: Pick<AdmissionRow, 'stopAfter' | 'releasedAt' | 'implementing'>,
): boolean {
  return (
    row.implementing ?? ((row.stopAfter ?? null) === null || (row.releasedAt ?? null) !== null)
  );
}

// Whether `candidate` may start beside `started` — the customer's started work: open change
// requests that started or are claimed, and completed ones whose merge is not seen yet. Only the
// implementing ones count (10): a designing one holds nothing.
export function decideAdmission(
  candidate: Pick<AdmissionRow, 'id' | 'repositoryId' | 'declaredAreas' | 'design' | 'changes'>,
  started: readonly AdmissionRow[],
  world: AdmissionWorld,
  options: Pick<AdmitOptions, 'acknowledged' | 'exempt'>,
): Admission {
  const trees = new Map<string, AreaTree>();
  for (const [repositoryId, map] of world.maps) trees.set(repositoryId, areaTreeOf(map));
  const indexOf = (repositoryId: string): CompiledAreaIndex | null =>
    world.maps.get(repositoryId)?.index ?? null;
  const work = started
    .filter((row) => row.id !== candidate.id && implementingRow(row))
    .map((row) => startedWorkOf(row, indexOf(row.repositoryId)));
  const refs = new Map(started.map((row) => [row.id, `CR-${String(row.number)}`]));
  return admissionOf({
    candidate: {
      id: candidate.id,
      repositoryId: candidate.repositoryId,
      declared: candidate.declaredAreas,
      designed: designedAreasOf(indexOf(candidate.repositoryId), candidate.design ?? NO_DESIGN),
      files: filesOf(candidate),
    },
    started: work,
    trees,
    capabilities: world.capabilities,
    permissions: world.permissions,
    acts: world.acts,
    acknowledged: options.acknowledged,
    exempt: options.exempt,
    refOf: (id) => refs.get(id) ?? id,
  });
}

// The release from the stop point into implementation (10): the candidate must wait at its stop
// with no release claimed; then the hold over implementing work, as at a start (a person's release
// goes through it, `heldBy`: it is paused for it instead); then, asked by the
// Dispatcher, the repository's implementation cap over the implementing work read under the lock
// (a completed one whose merge is not seen counts; a person's release made after the Dispatcher's
// read counts too).
export function decideRelease(
  candidate: Pick<
    AdmissionRow,
    | 'id'
    | 'repositoryId'
    | 'declaredAreas'
    | 'design'
    | 'changes'
    | 'stop'
    | 'overlapIdentity'
    | 'overlapSources'
    | 'station'
    | 'state'
    | 'stepped'
    | 'predecessors'
    | 'waitsOnWorkItems'
    | 'predecessorEnded'
  >,
  started: readonly AdmissionRow[],
  world: AdmissionWorld,
  options: Pick<
    ReleaseOptions,
    'acknowledged' | 'command' | 'maxImplementing' | 'arrival' | 'resend'
  >,
): ReleaseAdmission {
  if (candidate.stop?.passed === true) {
    return { admitted: false, code: 'ALREADY_RELEASED', reason: null, waitsFor: [] };
  }
  if (!sameStopArrival(candidate.stop?.arrival ?? null, options.arrival)) {
    return { admitted: false, code: 'NOT_AT_STOP_POINT', reason: null, waitsFor: [] };
  }
  if (candidate.stop?.claimed === true) {
    return options.resend === true
      ? { admitted: true, reused: true }
      : { admitted: false, code: 'ALREADY_RELEASED', reason: null, waitsFor: [] };
  }
  if (world.decision === 'degree') return decideDegreeRelease(candidate, started, world, options);
  const hold = decideAdmission(candidate, started, world, {
    acknowledged: options.acknowledged,
    exempt: false,
  });
  if (!hold.admitted) {
    // A person's release is a command: the hold pauses it instead (`heldBy`), never refuses it.
    if (options.command !== true) return hold;
    return hold.waitsFor.length === 0
      ? { admitted: true }
      : { admitted: true, heldBy: hold.waitsFor };
  }
  const max = options.maxImplementing;
  if (max !== undefined && max > 0) {
    const implementing = started.filter(
      (row) =>
        row.id !== candidate.id &&
        row.repositoryId === candidate.repositoryId &&
        implementingRow(row),
    );
    if (implementing.length >= max) {
      return { admitted: false, code: 'IMPLEMENTATION_CAP', reason: null, waitsFor: [] };
    }
  }
  return { admitted: true };
}

// The files its work touches, as the in-flight view reads them (`workFilesOf`): null before a
// detailed design (unknown), and changes not read count as incomplete.
function filesOf(row: Pick<AdmissionRow, 'design' | 'changes'>): WorkFiles | null {
  return workFilesOf(row.design ?? NO_DESIGN, row.changes ?? UNREAD_CHANGES) ?? null;
}

const UNREAD_CHANGES: ChangeEvidence = { paths: [], incomplete: ['changes_unrecorded'] };

function startedWorkOf(row: AdmissionRow, index: CompiledAreaIndex | null): StartedWork {
  const placed = placeChanges(index, row.declaredAreas, row.changedFiles);
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    declared: placed.declared,
    designed: designedAreasOf(index, row.design ?? NO_DESIGN),
    files: filesOf(row),
    changed: placed.changed.map((c) => ({
      functionalAreaId: c.areaId,
      viaHubsOnly: c.viaHubsOnly === true,
    })),
    startedAt: row.startedAt?.toISOString() ?? null,
    claimed: row.status === 'draft' && row.startedBy !== null,
    releasedAt: row.releasedAt?.toISOString() ?? null,
  };
}

type ReleaseCandidate = Pick<
  AdmissionRow,
  | 'id'
  | 'repositoryId'
  | 'declaredAreas'
  | 'design'
  | 'changes'
  | 'stop'
  | 'overlapIdentity'
  | 'overlapSources'
  | 'station'
  | 'state'
  | 'stepped'
  | 'predecessors'
  | 'waitsOnWorkItems'
  | 'predecessorEnded'
>;

function dispatchCrOf(
  row: ReleaseCandidate & Partial<Pick<AdmissionRow, 'changedFiles' | 'releasedAt' | 'startedAt'>>,
  world: AdmissionWorld,
): DispatchChangeRequest {
  const tree = world.maps.get(row.repositoryId);
  const changedFiles = row.changedFiles ?? [];
  const placed = placeChanges(tree?.index ?? null, row.declaredAreas, changedFiles);
  const cr: DispatchChangeRequest = {
    ref: {
      kind: 'change_request',
      id: row.id,
      displayNumber: row.id,
      title: row.id,
      repositoryId: row.repositoryId,
      repositoryName: '',
      workItemId: null,
      station: row.station ?? 'plan_review',
      state: row.state ?? 'paused',
      started: true,
    },
    claimed: row.stop?.claimed === true,
    stepped: row.stepped ?? false,
    preDesignSplit: false,
    detailedDesignSkipped: false,
    stop: {
      after: 'release_planner',
      stoppedAt: row.stop?.claimed === true ? new Date(0).toISOString() : null,
      releasedAt:
        row.stop?.claimed === true || row.stop?.passed === true
          ? (row.releasedAt?.toISOString() ?? new Date(0).toISOString())
          : null,
    },
    readiness: null,
    readySince: null,
    declared: row.declaredAreas,
    designed: designedAreasOf(tree?.index ?? null, row.design ?? NO_DESIGN),
    files: filesOf(row),
    changed: placed.changed.map((area) => ({
      functionalAreaId: area.areaId,
      files: area.files,
      viaHubsOnly: area.viaHubsOnly === true,
    })),
    predecessors: row.predecessors ?? [],
    waitsOnWorkItems: row.waitsOnWorkItems ?? [],
    basis: {
      briefSha: null,
      baseSha: row.overlapIdentity?.baseSha ?? null,
      createdAt: new Date(0).toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
    },
    planMoved: [],
    progress: 0,
    ...(row.overlapSources === undefined ? {} : { overlapSources: row.overlapSources }),
    ...(row.overlapIdentity === undefined ? {} : { overlapIdentity: row.overlapIdentity }),
    codeMapVersion: codeMapVersionOf(tree === undefined ? undefined : areaTreeOf(tree)),
  };
  return world.snapshotNow === undefined
    ? cr
    : withSnapshotIdentity(cr, world.snapshotNow, world.churnFreshnessMs);
}

function decideDegreeRelease(
  candidate: ReleaseCandidate,
  started: readonly AdmissionRow[],
  world: AdmissionWorld,
  options: Pick<ReleaseOptions, 'acknowledged' | 'command' | 'maxImplementing'>,
): ReleaseAdmission {
  if (candidate.stepped === true)
    return { admitted: false, code: 'STEPPED_IN', reason: null, waitsFor: [] };
  const override = options.command === true || options.acknowledged;
  const predecessorHold = predecessorHoldOf(candidate, started, override);
  if (predecessorHold !== null) return predecessorHold;
  const tree = world.maps.get(candidate.repositoryId);
  if (!trustedMap(tree))
    return { admitted: false, code: 'OVERLAP_WARNING', reason: 'code_map_invalid', waitsFor: [] };
  const cr = withResources(dispatchCrOf(candidate, world), world);
  const window = started
    .filter((row) => row.id !== candidate.id && implementingRow(row))
    .map((row) => {
      const cr = withResources(dispatchCrOf(row, world), world);
      return { ...cr, ref: { ...cr.ref, displayNumber: `CR-${String(row.number)}` } };
    });
  const running = window.filter(
    (row) =>
      row.ref.repositoryId === candidate.repositoryId &&
      ['running', 'claimed'].includes(placeOf(row)),
  ).length;
  const max = options.maxImplementing;
  if (max !== undefined && max > 0 && running >= max)
    return { admitted: false, code: 'IMPLEMENTATION_CAP', reason: null, waitsFor: [] };
  const allowance = allowanceOf(running);
  // Its conflict with the work in flight, worked out here and now: never a score to wait for.
  const blocker = blockingScoreOf(
    cr,
    window,
    allowance,
    {
      trees: new Map([...world.maps].map(([id, map]) => [id, areaTreeOf(map)])),
      capabilities: world.capabilities,
      permissions: world.permissions,
    },
    override,
  );
  if (blocker !== null) {
    const otherId =
      blocker.leftChangeRequestId === candidate.id
        ? blocker.rightChangeRequestId
        : blocker.leftChangeRequestId;
    const other = started.find((row) => row.id === otherId);
    return {
      admitted: false,
      code: blocker.degree === 5 ? 'OVERLAP_COLLISION' : 'OVERLAP_DEGREE',
      reason: 'overlap',
      waitsFor:
        other === undefined
          ? []
          : [{ changeRequestId: other.id, ref: `CR-${String(other.number)}`, functionalAreas: [] }],
      detail: {
        degree: blocker.degree,
        allowance,
        pairKey: blocker.pairKey,
        reason: blocker.reason,
      },
    };
  }
  return { admitted: true };
}

function trustedMap(map: RepositoryAreaMap | undefined): map is RepositoryAreaMap {
  if (map === undefined) return false;
  const tree = areaTreeOf(map);
  return tree.hasCodeMap && !tree.invalid;
}

function predecessorHoldOf(
  candidate: ReleaseCandidate,
  started: readonly AdmissionRow[],
  override: boolean,
): ReleaseAdmission | null {
  if (candidate.predecessorEnded === true && !override)
    return { admitted: false, code: 'PREDECESSOR_ENDED', reason: null, waitsFor: [] };
  // An earlier work item not built yet holds it whoever releases it, as a predecessor's CR does.
  if ((candidate.waitsOnWorkItems ?? []).length > 0)
    return { admitted: false, code: 'PREDECESSOR_WAIT', reason: null, waitsFor: [] };
  const predecessorIds = new Set(candidate.predecessors);
  const waitingOn = started.filter((row) => predecessorIds.has(row.id));
  if (waitingOn.length > 0)
    return {
      admitted: false,
      code: 'PREDECESSOR_WAIT',
      reason: null,
      waitsFor: waitingOn.map((row) => ({
        changeRequestId: row.id,
        ref: `CR-${String(row.number)}`,
        functionalAreas: [],
      })),
    };
  return null;
}
