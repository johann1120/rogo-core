// The built-in readers of a change request's record parts (model-step-tools 5.1), each the owner of
// its part:
//
//   record          a step's whole record, its delivered payload, carried base and decoded refusal
//                   (`recordDiagnosis`, today's `cr_record` answer)
//   delivery        a doer's delivery as the reader reads it (`readDelivery`)
//   verdict         a reviewer's verdict (`readDelivery`, the reviewer side)
//   design          the high-level design's parts, or one by id (its doer adapter)
//   detailed_design the detailed design's parts, or one by id
//   plan            the accepted plan's parts — its phases and steps, or one by id (`P1`, `P1.S2`)
//   intake          what the change request was asked to do: its title, kind and requirements
//   assessment      its assessment documents, or one by file name
//   round_diff      what changed since one delivery's tree (`cr-changes.ts`'s classes)
//   verification    the local verification's results, or one phase's
//   documents       every step's retained documents, or one file by its path (`cr-documents.ts`)
//
// Registered once by the composition root (`registerBuiltInCrParts`).

import { readDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { AcceptedPlanUnreadableError, acceptedPlanOf } from '../activities/accepted-plan.js';
import { recordDiagnosis } from '../agent-interface/record-diagnostics.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import { planAmendmentsOf } from '../pipeline/plan-amendments/plan-amendments.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import { deliveredPartsOf } from '../review-protocol/checkpoint.js';
import { exportProvenanceOf } from '../review-protocol/export-provenance.js';
import { classifyChanges } from '../scope/cr-changes.js';
import { getStructuredContract } from '../structured-contract/registry.js';
import { fileOf, stepDocumentsOf } from './cr-documents.js';
import {
  type CrPartQuery,
  CrPartRefused,
  hasCrPart,
  type PartReader,
  registerCrPart,
} from './cr-parts.js';
import { crDocsDirRel } from './layout.js';

// ── records ─────────────────────────────────────────────────────────────────

async function recordOf(query: CrPartQuery): Promise<ActivityRecordRow> {
  const id = query.id;
  if (id === undefined) throw new CrPartRefused(`${query.part} names a record: pass its \`id\`.`);
  if (query.allowance !== undefined && !query.allowance.recordIds.has(id))
    throw new CrPartRefused(
      `${id} is not one of this run's upstream deliveries or its own attempts: ${[...query.allowance.recordIds].join(', ') || 'none'}.`,
    );
  const record = await getCrStore().attempts.get(id);
  if (record?.changeRequestId !== query.changeRequestId)
    throw new CrPartRefused(`No record ${id} on this change request.`);
  return record;
}

// The accepted delivery of `activityType` the query reads: a run's upstream one, else (the
// operator) the latest successful one.
async function deliveryOf(query: CrPartQuery, activityType: string): Promise<ActivityRecordRow> {
  if (query.allowance !== undefined) {
    const id = query.allowance.deliveries.get(activityType);
    if (id === undefined)
      throw new CrPartRefused(`This run's upstream holds no ${activityType} delivery.`);
    return await recordOf({ ...query, id });
  }
  const records = await getCrStore().attempts.list(query.changeRequestId);
  const latest = records.findLast(
    (record) => record.activityType === activityType && record.status === 'success',
  );
  if (latest === undefined)
    throw new CrPartRefused(`No ${activityType} delivery on this change request yet.`);
  return latest;
}

// A doer's parts — the whole list, or one by id — through its contract's own adapter.
function partsAnswer(
  record: ActivityRecordRow,
  id: string | undefined,
  payload?: unknown,
): unknown {
  const delivery = readDelivery(record.outputData);
  const contractId = record.outputData?.['contractId'];
  const adapter =
    typeof contractId === 'string' ? getStructuredContract(contractId).reviewProtocol : undefined;
  const value = payload ?? delivery.payload;
  if (adapter?.side !== 'doer') return { recordId: record.id, payload: value };
  const parts = deliveredPartsOf(adapter, value).parts;
  if (id === undefined) return { recordId: record.id, parts: parts.map((part) => part.part) };
  const found = parts.find((part) => part.part === id);
  if (found === undefined)
    throw new CrPartRefused(
      `No part "${id}" in ${record.activityType}'s delivery: ${parts.map((part) => part.part).join(', ')}.`,
    );
  return { recordId: record.id, part: found.part, value: found.value };
}

const RECORD_READER: PartReader = {
  part: 'record',
  read: async (query) => await recordDiagnosis(await recordOf(query)),
};

const DELIVERY_READER: PartReader = {
  part: 'delivery',
  read: async (query) => {
    const record = await recordOf(query);
    const delivery = readDelivery(record.outputData);
    if (delivery.side !== 'doer')
      throw new CrPartRefused(`${record.id} is a reviewer's verdict: read part \`verdict\`.`);
    return { recordId: record.id, activityType: record.activityType, ...delivery };
  },
};

const VERDICT_READER: PartReader = {
  part: 'verdict',
  read: async (query) => {
    const record = await recordOf(query);
    const verdict = readDelivery(record.outputData);
    if (verdict.side !== 'reviewer')
      throw new CrPartRefused(`${record.id} is a doer's delivery: read part \`delivery\`.`);
    return { recordId: record.id, activityType: record.activityType, ...verdict };
  },
};

const DOER_PART_READERS: PartReader[] = (
  [
    ['design', 'solution_architect'],
    ['detailed_design', 'detailed_design'],
  ] as const
).map(([part, activityType]) => ({
  part,
  read: async (query) => partsAnswer(await deliveryOf(query, activityType), query.id),
}));

// Effective plan parts share the same accepted-plan owner as the Developer's gate. The
// immutable delivery remains separately readable; no amendment is written onto its payload.
const PLAN_READER: PartReader = {
  part: 'plan',
  read: async (query) => {
    const record = await deliveryOf(query, 'release_planner');
    const source = { recordId: record.id, output: record.outputData ?? {} };
    const upstream: UpstreamReads = query.allowance?.upstream ?? {
      levelDoers: new Set(['release_planner']),
      deliveries: new Map([['release_planner', source]]),
      // An operator sees current amendments. A run with no amendment context never acquires
      // a newer mutable one just because it asks again.
      ...(query.allowance === undefined
        ? { planAmendments: await planAmendmentsOf(query.changeRequestId) }
        : {}),
    };
    let accepted: ReturnType<typeof acceptedPlanOf>;
    try {
      accepted = acceptedPlanOf(upstream);
    } catch (error) {
      if (!(error instanceof AcceptedPlanUnreadableError)) throw error;
      throw new CrPartRefused(error.message, { cause: error });
    }
    if (accepted.recordId !== record.id)
      throw new CrPartRefused('The plan record does not match this run’s accepted delivery.');
    const payload = readDelivery(record.outputData).payload;
    if (!isRecord(payload) || !Array.isArray(payload['phases']))
      throw new CrPartRefused(`Planner record ${record.id} has no readable phase payload.`);
    // Retain the plan adapter's phase metadata, summary and claim vocabulary. Only its steps
    // come from the canonical effective view; no overlay policy is implemented by this reader.
    const phases = new Map(accepted.plan.phases.map((phase) => [phase.id, phase]));
    const effective = {
      ...payload,
      phases: payload['phases'].map((phase: unknown) => {
        if (!isRecord(phase)) return phase;
        const resolved = typeof phase['id'] === 'string' ? phases.get(phase['id']) : undefined;
        return resolved === undefined ? phase : { ...phase, steps: resolved.steps };
      }),
    };
    return partsAnswer(record, query.id, effective);
  },
};

// ── the change request ─────────────────────────────────────────────────────

async function changeRequestOf(id: string) {
  const cr = await getChangeRequestService().findById(id);
  if (cr === null) throw new CrPartRefused(`No change request ${id}.`);
  return cr;
}

const INTAKE_READER: PartReader = {
  part: 'intake',
  read: async (query) => {
    const cr = await changeRequestOf(query.changeRequestId);
    return {
      changeRequestId: cr.id,
      number: cr.crNumber,
      title: cr.title,
      requirements: cr.requirements,
      status: cr.status,
    };
  },
};

// The assessment documents as Rogo's store holds them: the CR folder is never in git
// (_plans/cr-lands-as-one-commit.md 1.3).
const ASSESSMENT_READER: PartReader = {
  part: 'assessment',
  read: async (query) => {
    const cr = await changeRequestOf(query.changeRequestId);
    const folder = `${crDocsDirRel(cr.crNumber, cr.slug)}/assessment`;
    const documents = getProducedDocumentRepository();
    if (query.id === undefined) {
      const held = await documents.underPath(cr.id, `${folder}/`);
      return {
        folder,
        files: held
          .filter((doc) => doc.content !== '')
          .map((doc) => doc.path)
          .toSorted((a, b) => a.localeCompare(b)),
      };
    }
    const name = query.id.replaceAll('\\', '/');
    if (name.includes('/') || name.startsWith('.'))
      throw new CrPartRefused(`"${query.id}" is not a file name in ${folder}.`);
    const held = await documents.latest(cr.id, `${folder}/${name}`);
    return {
      path: `${folder}/${name}`,
      content: held === null || held.content === '' ? null : held.content,
    };
  },
};

const ROUND_DIFF_READER: PartReader = {
  part: 'round_diff',
  read: async (query) => {
    const record = await recordOf(query);
    const delivery = readDelivery(record.outputData);
    const tree = delivery.side === 'doer' ? delivery.delivered.deliveredTree : null;
    if (tree === null) throw new CrPartRefused(`${record.id} delivered no tree to diff from.`);
    const cr = await changeRequestOf(query.changeRequestId);
    const rows = await getGitService().changedFiles(cr.repositoryId, cr.id, tree, null);
    const provenance = await exportProvenanceOf({
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
    });
    return { recordId: record.id, from: tree, to: null, ...classifyChanges(rows, provenance) };
  },
};

const VERIFICATION_READER: PartReader = {
  part: 'verification',
  read: async (query) => {
    const records = await getCrStore().attempts.list(query.changeRequestId);
    const runs = records.filter(
      (record) =>
        record.activityType === 'local_verification' &&
        (query.id === undefined || record.phaseId === query.id),
    );
    return {
      results: runs.map((record) => ({
        recordId: record.id,
        phaseId: record.phaseId,
        status: record.status,
        completedAt: record.completedAt?.toISOString() ?? null,
        result: isRecord(record.outputData) ? record.outputData : null,
      })),
    };
  },
};

const DOCUMENTS_READER: PartReader = {
  part: 'documents',
  read: async (query) => {
    if (query.id === undefined) {
      const index = await stepDocumentsOf(query.changeRequestId, {});
      const allowed = query.allowance?.recordIds;
      // A run lists the documents of its upstream and its own attempts only.
      return allowed === undefined
        ? index
        : {
            ...index,
            documents: index.documents.filter(
              (document) =>
                document.activityRecordId !== null && allowed.has(document.activityRecordId),
            ),
          };
    }
    const path = query.id.replaceAll('\\', '/');
    if (path.startsWith('/') || path.split('/').includes('..'))
      throw new CrPartRefused(`"${query.id}" is not a repository-relative path.`);
    return { path, ...(await fileOf(query.changeRequestId, { path })) };
  },
};

const BUILT_IN: readonly PartReader[] = [
  RECORD_READER,
  DELIVERY_READER,
  VERDICT_READER,
  ...DOER_PART_READERS,
  PLAN_READER,
  INTAKE_READER,
  ASSESSMENT_READER,
  ROUND_DIFF_READER,
  VERIFICATION_READER,
  DOCUMENTS_READER,
];

/** Every built-in part's reader, registered once (a second call adds nothing). */
export function registerBuiltInCrParts(): void {
  for (const reader of BUILT_IN) if (!hasCrPart(reader.part)) registerCrPart(reader);
}
