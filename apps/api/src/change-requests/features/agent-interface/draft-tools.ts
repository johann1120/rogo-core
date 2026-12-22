// The draft and preview-lease gated tools (_plans/change-request-agent-interface.md 4.6, 4.9),
// each through the service its route calls:
//
//   edit_draft             `updateDraftDetails`     PATCH  /:id            (a draft only)
//   set_areas              `updateCrAreas`          PATCH  /:id/areas      (any time in its life)
//   delete_draft           `deleteChangeRequest`    DELETE /:id            (a draft only, here)
//   start_cr               `startCr`                POST   /:id/start      (with `anyway`)
//   release_preview_lease  `releasePreviewLeaseOf`  DELETE /preview-leases/:changeRequestId
//
// Always a person's approval (`GATED_TOOL_NAMES`). The fingerprint:
//   - edit_draft, delete_draft, start_cr: the change request's status and `updatedAt` — an edit,
//     a start or anything else that moved the row since makes the approval STALE;
//   - set_areas: the areas it has now and the intake record they are written to — not its status
//     or `updatedAt`, which a running change request moves at every step, so an approval of an
//     area correction would almost never survive to its approve;
//   - release_preview_lease: the lease — its state, workflow and when it was requested, acquired
//     and last attempted; a lease re-acquired or given back since is STALE (or gone: refused).
// A call that cannot be done now is refused at once with the route's code — a non-draft for
// edit_draft, delete_draft and start_cr; a change request intake never classified for set_areas;
// no lease for release_preview_lease — so no request is filed for it. `DELETE /:id` deletes a
// change request in any state; the plan names `delete_draft` a draft tool, so it refuses a started
// one (cancel it with `cancel_cr`).

import {
  deleteDraftInputSchema,
  editDraftInputSchema,
  releasePreviewLeaseInputSchema,
  setAreasInputSchema,
  startCrInputSchema,
} from '@rogo/api-schemas';
import type { z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { AlreadyStartedError, CrNotStartableError } from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { currentFunctionalAreaList } from '../../core/domain/functional-area-list.js';
import { getActivityRecordRepository } from '../../core/ports/ActivityRecordRepository.port.js';
import type { ChangeRequestDetailsPatch } from '../../core/ports/ChangeRequestService.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { updateCrAreas } from '../cr-areas.routes.js';
import { deleteChangeRequest, startCr, updateDraftDetails } from '../cr-lifecycle.js';
import { toHttpError } from '../errors.js';
import { previewLeaseOf, releasePreviewLeaseOf } from '../preview-leases/preview-leases.routes.js';
import { type ActOutcome, type ActTool, actTool, type Gathered } from './act-tools.js';

// ── shared ──────────────────────────────────────────────────────────────────

// A service's refusal as an act's outcome: what its route would answer (4xx), nothing done. A 5xx
// is not a refusal: it is thrown, and the approval asks the tool's `effectOf` what happened.
export function refusalOf(error: unknown): ActOutcome {
  const http = toHttpError(error);
  if (http.statusCode >= 500) throw error;
  return {
    status: 'refused',
    says: http.message,
    output: {
      code: http.code,
      status: http.statusCode,
      ...(http.details !== undefined && { details: http.details }),
    },
  };
}

async function changeRequestOf(changeRequestId: string): Promise<ChangeRequest> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
  return cr;
}

const subjectOf = (changeRequestId: string) => ({
  kind: 'change_request' as const,
  id: changeRequestId,
});

// The row as a draft tool's approval is made on it.
function rowFacts(cr: ChangeRequest): Record<string, unknown> {
  return { changeRequestId: cr.id, status: cr.status, updatedAt: cr.updatedAt.toISOString() };
}

function draftOnly(cr: ChangeRequest, what: string): void {
  if (cr.status === 'draft') return;
  throw new HttpError(
    409,
    'CR_NOT_DRAFT',
    `change request ${cr.id} is in status '${cr.status}', not a draft: ${what}`,
    undefined,
    { retriable: false },
  );
}

const NO_POLICY_FACTS = { cr: null };

// ── edit_draft ──────────────────────────────────────────────────────────────

function patchOf(args: {
  title?: string | undefined;
  requirements?: string | undefined;
  assuranceLevelPin?: 1 | 2 | 3 | null | undefined;
}): ChangeRequestDetailsPatch {
  return {
    ...(args.title !== undefined && { title: args.title }),
    ...(args.requirements !== undefined && { requirements: args.requirements }),
    ...(args.assuranceLevelPin !== undefined && { assuranceLevelPin: args.assuranceLevelPin }),
  };
}

const editDraft = actTool({
  name: 'edit_draft',
  description:
    'Edit a draft’s request text: its `title`, `requirements` or `assuranceLevelPin` (1–3, null clears it). A draft only — once it starts, its text is frozen. Always asks a person first (your editor asks you before it runs); nothing changes until a person approves.',
  input: editDraftInputSchema,
  async gather(_system, { changeRequestId }): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    draftOnly(cr, 'the request text is editable while the change request is a draft');
    return { subject: subjectOf(cr.id), facts: rowFacts(cr), policyFacts: NO_POLICY_FACTS };
  },
  async act(args, { by }): Promise<ActOutcome> {
    const patch = patchOf(args);
    try {
      const updated = await updateDraftDetails(args.changeRequestId, patch, by);
      return {
        status: 'done',
        says: `The draft's ${Object.keys(patch).join(', ')} ${Object.keys(patch).length === 1 ? 'was' : 'were'} edited.`,
        output: {
          changeRequestId: updated.id,
          fields: Object.keys(patch),
          revision: updated.revision,
        },
      };
    } catch (error) {
      return refusalOf(error);
    }
  },
  async effectOf(args) {
    const cr = await getChangeRequestService().findById(args.changeRequestId);
    if (cr === null) return { status: 'not_done' };
    const patch = patchOf(args);
    const applied =
      (patch.title === undefined || cr.title === patch.title) &&
      (patch.requirements === undefined || cr.requirements === patch.requirements) &&
      (patch.assuranceLevelPin === undefined ||
        (cr.assuranceLevelPin ?? null) === patch.assuranceLevelPin);
    return applied
      ? { status: 'done', output: { changeRequestId: cr.id, fields: Object.keys(patch) } }
      : { status: 'not_done' };
  },
  describe: (args) =>
    `Edit the ${Object.keys(patchOf(args)).join(', ')} of draft ${args.changeRequestId}.`,
});

// ── set_areas ───────────────────────────────────────────────────────────────

const INTAKE_ACTIVITY_TYPE = 'request_intake';

// The newest intake record: the one `updateCrAreas` writes the areas to.
async function intakeRecordIdOf(changeRequestId: string): Promise<string | null> {
  const records = await getActivityRecordRepository().listForChangeRequest(changeRequestId);
  return (
    records
      .filter((r) => r.activityType === INTAKE_ACTIVITY_TYPE)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .at(-1)?.id ?? null
  );
}

const areasText = (areas: readonly { area: string; role: string }[]): string =>
  areas.map((a) => [a.role, a.area].join(':')).join(', ');

type AskedArea = z.infer<typeof setAreasInputSchema>['areas'][number];

// One entry of the list as `set_areas` hands it back (_plans/cr-assist-tool-limits.md, 6.1).
interface WrittenEntry {
  functionalAreaId: string;
  role: string;
  status: string;
  reason: string;
  unusedReason?: string;
}

// What `set_areas` wrote, read back as it stands: the list's revision and its entries — `unusedReason`
// included — or, for a change request without a list (from before lists, the write-through in
// `updateCrAreas`), `revision: null` and its areas as stored. The one result `act` and `effectOf`
// (so approval recovery too) return.
async function writtenAreasOf(changeRequestId: string): Promise<{
  says: string;
  output: Record<string, unknown>;
  entries: WrittenEntry[] | null;
  stored: unknown;
}> {
  const list = await currentFunctionalAreaList(changeRequestId);
  if (list !== null) {
    const entries: WrittenEntry[] = list.entries.map((entry) => ({
      functionalAreaId: entry.functionalAreaId,
      role: entry.role,
      status: entry.status,
      reason: entry.reason,
      ...(entry.unusedReason !== undefined && { unusedReason: entry.unusedReason }),
    }));
    const unused = (e: WrittenEntry): string =>
      e.unusedReason === undefined ? '' : `, listed though no file lands in it: ${e.unusedReason}`;
    const listed = entries
      .map((e) => `${e.role}:${e.functionalAreaId} (${e.status}${unused(e)})`)
      .join(', ');
    return {
      says: `Its functional area list is now revision ${String(list.revision)}: ${listed}.`,
      output: { changeRequestId, revision: list.revision, entries },
      entries,
      stored: null,
    };
  }
  const cr = await getChangeRequestService().findById(changeRequestId);
  const stored = cr?.metadata?.['areas'] ?? null;
  const shown = Array.isArray(stored)
    ? areasText(stored as { area: string; role: string }[])
    : 'none';
  return {
    says: `Its areas are now ${shown}. It has no functional area list (a change request from before lists): they were written to its intake's classification, with no revision.`,
    output: { changeRequestId, revision: null, areas: stored },
    entries: null,
    stored,
  };
}

// Two values agree when either is unset or both are the same.
const agrees = (a: unknown, b: unknown): boolean => a === undefined || b === undefined || a === b;

// Whether what stands is what was asked: each id with its role, its status when asked, its reason
// and its `unusedReason` — so a correction of a reason alone is seen too (6.1).
function standsAsAsked(
  written: { entries: WrittenEntry[] | null; stored: unknown },
  areas: readonly AskedArea[],
): boolean {
  const now =
    written.entries ??
    (Array.isArray(written.stored)
      ? (written.stored as Record<string, unknown>[]).map((a) => ({
          functionalAreaId: a['area'],
          role: a['role'],
          status: a['status'],
          reason: a['reason'],
          unusedReason: a['unusedReason'],
        }))
      : null);
  if (now?.length !== areas.length) return false;
  return areas.every((asked, i) => {
    const was = now.at(i);
    return (
      was?.functionalAreaId === asked.area &&
      was.role === asked.role &&
      agrees(asked.status, was.status) &&
      agrees(was.reason, asked.reason) &&
      (was.unusedReason ?? undefined) === asked.unusedReason
    );
  });
}

const setAreas = actTool({
  name: 'set_areas',
  description:
    'Correct the change request’s functional areas (its functional area list), any time in its life: at least one `primary`; every id one the repository’s code map declares (or `unmapped`), or with `status: new` a new functional area with a `name`, a `purpose` and its `parent`. The correction is the list’s next revision and reaches every step still to run, none that ran. Always asks a person first (your editor asks you before it runs); nothing changes until a person approves.',
  input: setAreasInputSchema,
  async gather(_system, { changeRequestId }): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    const intakeRecordId = await intakeRecordIdOf(cr.id);
    if (intakeRecordId === null) {
      throw new HttpError(
        409,
        'CR_NOT_CLASSIFIED',
        `change request ${cr.id} has not run request intake, so there is no classification to correct`,
        undefined,
        { retriable: false },
      );
    }
    // The functional area list's revision the correction is made against (15-functional-domain-
    // gates): an approval asked before another revision landed is asked about a list that changed.
    const list = await currentFunctionalAreaList(cr.id);
    return {
      subject: subjectOf(cr.id),
      facts: {
        changeRequestId: cr.id,
        intakeRecordId,
        areas: cr.metadata?.['areas'] ?? null,
        listRevision: list?.revision ?? null,
      },
      policyFacts: NO_POLICY_FACTS,
    };
  },
  async act({ changeRequestId, areas }, { by }): Promise<ActOutcome> {
    try {
      const updated = await updateCrAreas(changeRequestId, { areas }, by);
      // The revision the list writer committed, read back (6.1), not the request's own words.
      const written = await writtenAreasOf(updated.id);
      return { status: 'done', says: written.says, output: written.output };
    } catch (error) {
      return refusalOf(error);
    }
  },
  // The same result as `act` when the asked areas stand — the whole outcome, so the output a
  // recovered approval saves is the one the act would have (6.1).
  async effectOf({ changeRequestId, areas }) {
    const written = await writtenAreasOf(changeRequestId);
    return standsAsAsked(written, areas)
      ? { status: 'done', output: { status: 'done', says: written.says, output: written.output } }
      : { status: 'not_done' };
  },
  describe: ({ changeRequestId, areas }) =>
    `Set the functional areas of change request ${changeRequestId} to ${areasText(areas)}.`,
});

// ── delete_draft ────────────────────────────────────────────────────────────

const deleteDraft = actTool({
  name: 'delete_draft',
  description:
    'Delete a draft change request: its row, its worktree and its preview. A draft only — a started change request is cancelled (`cancel_cr`), not deleted. Always asks a person first (your editor asks you before it runs); nothing changes until a person approves.',
  input: deleteDraftInputSchema,
  async gather(_system, { changeRequestId }): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    draftOnly(cr, 'only a draft is deleted; cancel a started change request (cancel_cr)');
    return { subject: subjectOf(cr.id), facts: rowFacts(cr), policyFacts: NO_POLICY_FACTS };
  },
  async act({ changeRequestId }, { by }): Promise<ActOutcome> {
    try {
      await deleteChangeRequest(changeRequestId, by);
      return { status: 'done', says: 'The draft was deleted.', output: { changeRequestId } };
    } catch (error) {
      return refusalOf(error);
    }
  },
  async effectOf({ changeRequestId }) {
    const cr = await getChangeRequestService().findById(changeRequestId);
    return cr === null ? { status: 'done', output: { changeRequestId } } : { status: 'not_done' };
  },
  describe: ({ changeRequestId }) => `Delete draft ${changeRequestId}.`,
});

// ── start_cr ────────────────────────────────────────────────────────────────

const startCrTool = actTool({
  name: 'start_cr',
  description:
    'Start a draft change request now, as the Start button does; `anyway: true` is Start anyway — past an overlap warning, or a work item it waits on. Unlike `start_ready_draft` it does not wait for the Dispatcher’s turn. Always asks a person first (your editor asks you before it runs); nothing changes until a person approves.',
  input: startCrInputSchema,
  async gather(_system, { changeRequestId }): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    if (cr.status !== 'draft') throw new CrNotStartableError(cr.id, cr.status);
    // Started, its workflow not yet past the draft status.
    if ((cr.startedBy ?? null) !== null) throw new AlreadyStartedError(cr.id);
    return { subject: subjectOf(cr.id), facts: rowFacts(cr), policyFacts: NO_POLICY_FACTS };
  },
  async act({ changeRequestId, anyway }, { by }, viewer: Viewer): Promise<ActOutcome> {
    try {
      const started = await startCr(changeRequestId, { by, anyway }, viewer);
      return {
        status: 'done',
        says: anyway ? 'It was started anyway.' : 'It was started.',
        output: started,
      };
    } catch (error) {
      return refusalOf(error);
    }
  },
  async effectOf({ changeRequestId }) {
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null) return { status: 'not_done' };
    return cr.status !== 'draft' || (cr.startedBy ?? null) !== null
      ? { status: 'done', output: { changeRequestId, status: cr.status } }
      : { status: 'not_done' };
  },
  describe: ({ changeRequestId, anyway }) =>
    `Start draft ${changeRequestId}${anyway ? ' anyway' : ''}.`,
});

// ── release_preview_lease ───────────────────────────────────────────────────

const releasePreviewLease = actTool({
  name: 'release_preview_lease',
  description:
    'Release the change request’s preview lease — one stuck after its preview was taken down by hand, or a path that crashed before giving it back — and wake every change request waiting for one. Nothing checks the preview is gone: the approving person says so. Always asks a person first (your editor asks you before it runs); nothing changes until a person approves.',
  input: releasePreviewLeaseInputSchema,
  async gather(_system, { changeRequestId }): Promise<Gathered> {
    const lease = await previewLeaseOf(changeRequestId);
    if (lease === null) throw notFound('PreviewLease', changeRequestId);
    return {
      subject: subjectOf(changeRequestId),
      facts: {
        changeRequestId,
        lease: {
          state: lease.state,
          workflowId: lease.workflowId,
          requestedAt: lease.requestedAt.toISOString(),
          acquiredAt: lease.acquiredAt?.toISOString() ?? null,
          attemptStartedAt: lease.attemptStartedAt?.toISOString() ?? null,
        },
      },
      policyFacts: NO_POLICY_FACTS,
    };
  },
  async act({ changeRequestId }, { by }): Promise<ActOutcome> {
    try {
      const released = await releasePreviewLeaseOf(changeRequestId, by);
      const woken = released.signalled.length;
      return {
        status: 'done',
        says: `Its ${released.state} preview lease was released; ${String(woken)} waiting ${woken === 1 ? 'change request was' : 'change requests were'} woken.`,
        output: released,
      };
    } catch (error) {
      return refusalOf(error);
    }
  },
  async effectOf({ changeRequestId }) {
    return (await previewLeaseOf(changeRequestId)) === null
      ? { status: 'done', output: { changeRequestId, released: true } }
      : { status: 'not_done' };
  },
  describe: ({ changeRequestId }) =>
    `Release the preview lease of change request ${changeRequestId}.`,
});

export const DRAFT_TOOLS = {
  edit_draft: editDraft,
  set_areas: setAreas,
  delete_draft: deleteDraft,
  start_cr: startCrTool,
  release_preview_lease: releasePreviewLease,
} as const satisfies Record<string, ActTool>;
