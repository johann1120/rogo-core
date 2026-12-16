// `PATCH /api/change-requests/:id/areas` — the operator corrects the
// code-map classification the intake analyst made.
//
// The edit BINDS. Read scope (`cr-read-scope.ts`), document selection
// (`documents/resolve.ts`), the design-triage rigor floor and the commit
// scope verdict all read a CR's areas off the intake activity's output
// through `areasFromPriorOutputs`, so that is what this writes — the CR row's
// `metadata.areas` alone would show the operator one classification while
// every agent ran on another.
//
// A change request created since 15-functional-domain-gates has a functional area list: there the
// edit is the list's next revision, a person's (`reviseFunctionalAreaList`), which every reader
// takes through `crFunctionalAreasOf` and which writes `metadata.areas` as its projection; it may
// name a new functional area. The write-through to the intake output below is the path of a CR
// from before 15, which has no list.
//
// What it cannot do is retroactive: read scope and the document profile are
// resolved when a step STARTS, so an edit reaches the steps that have not run
// yet and no others. The surface says so.

import {
  type CrFunctionalAreaEntry,
  crFunctionalAreaListSchema,
  UNMAPPED_AREA,
  type UpdateCrAreasBody,
} from '@rogo/api-schemas';
import type { Request, Response } from 'express';
import { getFunctionalAreaStore } from '../../governance/core/code-map-driven-governance/functional-area-store.js';
import { knownAreaIds as knownAreaIdsOf } from '../../governance/core/code-map-driven-governance/labels.js';
import { newFunctionalAreaCollisions } from '../../governance/core/code-map-driven-governance/new-functional-areas.js';
import { getLogger } from '../../logger.js';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { actorId, type RecordedActor } from '../../shared/core/domain/actor.js';
import type { ChangeRequest } from '../../shared/core/domain/types/change-request.js';
import { HttpError, notFound } from '../../shared/features/_shared/httpErrors.js';
import { serialiseChangeRequest } from '../../shared/features/_shared/serialise.js';
import { applyAreaEdit } from '../core/domain/cr-areas.js';
import {
  currentFunctionalAreaList,
  reviseFunctionalAreaList,
} from '../core/domain/functional-area-list.js';
import { getActivityRecordRepository } from '../core/ports/ActivityRecordRepository.port.js';
import { getArtifactPersister } from '../core/ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../core/ports/CrChangeNotifier.port.js';
import { getFunctionalAreaListStore } from '../core/ports/FunctionalAreaListStore.port.js';

const INTAKE_ACTIVITY_TYPE = 'request_intake';

export async function updateCrAreasHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const updated = await updateCrAreas(id, req.body as UpdateCrAreasBody, actorOf(req));
  res.json({ data: serialiseChangeRequest(updated) });
}

// The edit itself, for the route and the agent interface's `set_areas`
// (_plans/change-request-agent-interface.md 4.6). Returns the change request as it stands, with
// the revision the bump wrote. Throws the route's HttpErrors: 404 no change request; 400
// `AREAS_NO_PRIMARY` / `AREAS_UNKNOWN`; 409 `CR_NOT_CLASSIFIED`.
export async function updateCrAreas(
  id: string,
  body: UpdateCrAreasBody,
  by: RecordedActor,
): Promise<ChangeRequest> {
  const { areas } = body;

  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);

  // Rule 1, from the intake submit gate (`assessment/gate.ts` areaRule): at
  // least one primary, not exactly one — a request legitimately spans a
  // functional area and a cross-cutting concern.
  if (!areas.some((a) => a.role === 'primary')) {
    throw new HttpError(
      400,
      'AREAS_NO_PRIMARY',
      'at least one functional area must be marked primary',
      undefined,
      {
        retriable: false,
        remediation: "mark the functional area the change is really about 'primary'",
      },
    );
  }

  // Rule 2: every id known to the repo's map. Validated against the SAME
  // index the picker offered (the functional area store, `GET /functional-areas`)
  // so the operator can never pick something this then rejects.
  // A CR with a functional area list (15-functional-domain-gates) — read first: an id the list
  // holds as new is not one the map declares, whether the body repeats its status or not.
  const list = await currentFunctionalAreaList(id);
  const listedNew = new Set(
    (list?.entries ?? [])
      .filter((entry) => entry.status === 'new')
      .map((entry) => entry.functionalAreaId),
  );
  const known = await knownAreaIds(cr.repositoryId);
  if (known !== null) {
    const allowed = new Set([...known, UNMAPPED_AREA]);
    // A new functional area is by definition not declared: judged as new, below.
    const unknown = areas
      .filter((a) => a.status !== 'new' && !(a.status === undefined && listedNew.has(a.area)))
      .map((a) => a.area)
      .filter((a) => !allowed.has(a));
    if (unknown.length > 0) {
      throw new HttpError(
        400,
        'AREAS_UNKNOWN',
        `unknown functional area id(s): ${unknown.join(', ')}`,
        { known: [...known] },
        {
          retriable: false,
          remediation: "use an id the repository's code map declares, or 'unmapped'",
        },
      );
    }
  }

  // With a list, the edit is the list's next revision, a person's. A CR without one is from
  // before 15 and keeps the write-through below.
  if (list !== null) {
    return await reviseByPerson(cr, list.entries, areas, known, by);
  }

  const records = await getActivityRecordRepository().listForChangeRequest(id);
  // The newest intake record — a redone step inserts another, and the one the
  // downstream `prior_output` reader picks up is the latest.
  const intake = records
    .filter((r) => r.activityType === INTAKE_ACTIVITY_TYPE)
    .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .at(-1);
  if (intake === undefined) {
    throw new HttpError(
      409,
      'CR_NOT_CLASSIFIED',
      `change request ${id} has not run request intake, so there is no classification to correct`,
      undefined,
      {
        retriable: false,
        remediation: 'start the change request; the analyst classifies it during intake',
      },
    );
  }

  const persister = getArtifactPersister();
  const patches = applyAreaEdit({
    current: await persister.readOutputData(intake.id),
    metadata: cr.metadata ?? null,
    areas,
    editedBy: actorId(by),
    editedAt: new Date().toISOString(),
  });

  // The activity output first: it is what the agents read. If the metadata
  // write then failed, the surface would lag behind the truth — the honest
  // way round, rather than a UI that leads reality.
  if (Object.keys(patches.output).length > 0) {
    await persister.mergeOutputData(intake.id, patches.output);
  }
  const updated = await getChangeRequestService().mergeMetadata(id, patches.metadata);

  getLogger().info(
    { changeRequestId: id, areas: areas.map((a) => `${a.role}:${a.area}`) },
    'cr.areas.edited',
  );

  const revision = await getCrChangeNotifier().bump(id, 'cr.details');
  return revision === null ? updated : { ...updated, revision };
}

/**
 * The area ids the repository's code map declares on its default branch, from
 * the functional area store the picker reads, former ids included — an old
 * id the operator keeps still names what it became
 * (_plans/functional-areas/functional-area-hierarchy.md, step 2.4). `null`
 * only when the repository has no map at all (or is not registered): no map
 * means no known-id check, exactly as the intake gate behaves. A map that
 * declares nothing, or is broken, or whose branch could not be read, knows no
 * id: only `unmapped` passes (step 2.2).
 */
async function knownAreaIds(repositoryId: string): Promise<string[] | null> {
  const map = await getFunctionalAreaStore().get(repositoryId);
  if (map === null) return null;
  return knownAreaIdsOf(map.index) ?? null;
}

// ── a person's revision of the list (15-functional-domain-gates) ────────────

type EditedArea = UpdateCrAreasBody['areas'][number];

// The edit as the list's next revision. An entry the body sends with no `status` keeps what the
// list says of that id — the editor shows ids and roles, so a person's edit must not turn the
// design's new functional area back into an existing one — with the role and reason given. A
// `new` one is validated as new: defined, and colliding with nothing the map declares.
async function reviseByPerson(
  cr: ChangeRequest,
  current: readonly CrFunctionalAreaEntry[],
  areas: readonly EditedArea[],
  known: string[] | null,
  by: RecordedActor,
): Promise<ChangeRequest> {
  const byId = new Map(current.map((entry) => [entry.functionalAreaId, entry]));
  const entries = areas.map((area) => editedEntry(area, byId.get(area.area)));
  const collides = newFunctionalAreaCollisions(
    entries.filter((entry) => entry.status === 'new').map((entry) => entry.functionalAreaId),
    known ?? undefined,
  );
  if (collides.length > 0) {
    throw new HttpError(
      400,
      'AREAS_NEW_COLLIDES',
      `new functional area id(s) the code map already declares, or listed twice: ${collides.join(', ')}`,
      undefined,
      {
        retriable: false,
        remediation: 'mark a declared functional area existing, or pick a new id',
      },
    );
  }
  const parsed = crFunctionalAreaListSchema.safeParse(entries);
  if (!parsed.success) {
    throw new HttpError(400, 'AREAS_INVALID', parsed.error.issues.map((i) => i.message).join('; '));
  }
  await reviseFunctionalAreaList(getFunctionalAreaListStore(), {
    changeRequestId: cr.id,
    entries: parsed.data,
    revisedBy: 'person',
    actor: actorId(by),
  });
  getLogger().info(
    {
      changeRequestId: cr.id,
      areas: parsed.data.map((e) => `${e.role}:${e.functionalAreaId}:${e.status}`),
    },
    'cr.areas.edited',
  );
  const updated = (await getChangeRequestService().findById(cr.id)) ?? cr;
  const revision = await getCrChangeNotifier().bump(cr.id, 'cr.details');
  return revision === null ? updated : { ...updated, revision };
}

function editedEntry(
  area: EditedArea,
  listed: CrFunctionalAreaEntry | undefined,
): CrFunctionalAreaEntry {
  const common = {
    role: area.role,
    reason: area.reason,
    ...(area.unusedReason !== undefined && { unusedReason: area.unusedReason }),
  };
  if (area.status === 'new') {
    if (area.name === undefined || area.purpose === undefined) {
      throw new HttpError(
        400,
        'AREAS_NEW_UNDEFINED',
        `new functional area ${area.area} needs a name and a purpose`,
        undefined,
        { retriable: false, remediation: 'give the new functional area a name and a purpose' },
      );
    }
    const kept = listed?.status === 'new' ? listed : null;
    return {
      ...kept,
      status: 'new',
      functionalAreaId: area.area,
      name: area.name,
      purpose: area.purpose,
      crossCutting: kept?.crossCutting ?? false,
      ...(area.parent !== undefined && { parent: area.parent }),
      ...common,
    };
  }
  // What the list says of it — its status, definition and why it may go unused — with the role
  // and reason the edit gives.
  if (area.status === undefined && listed !== undefined) return { ...listed, ...common };
  return { status: 'existing', functionalAreaId: area.area, ...common };
}
