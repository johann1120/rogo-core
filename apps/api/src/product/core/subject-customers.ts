import type { ProductSubjectRef, SubjectKind } from '@rogo/api-schemas';
import { getOrgDirectory } from '../../organization/core/ports/OrgDirectory.port.js';
import type { Place } from '../../shared/core/domain/permission.js';
import type { Area } from './domain/types.js';
import { getAreaStore } from './ports/AreaStore.port.js';
import { getDescriptionStore } from './ports/DescriptionStore.port.js';
import { getFeatureStore } from './ports/FeatureStore.port.js';
import { getIdeaStore } from './ports/IdeaStore.port.js';
import { getNoteStore } from './ports/NoteStore.port.js';
import { getPlanCheckStore } from './ports/PlanCheckStore.port.js';

async function locate(
  owner: Pick<Area, 'customerId' | 'productId' | 'projectId'> | null,
): Promise<Place | null> {
  if (!owner) return null;
  const { customerId, productId, projectId } = owner;
  const id = projectId ?? productId;
  if (!id) return null;
  const place = await getOrgDirectory().placeOf(projectId ? 'project' : 'product', id);
  if (customerId !== place?.customerId || (productId !== null && place.productId !== productId))
    return null;
  return place;
}

const places: Record<SubjectKind, (id: string) => Promise<Place | null>> = {
  area: async (id) => locate(await getAreaStore().ownerOf(id)),
  feature: async (id) => locate(await getFeatureStore().ownerOf(id)),
  idea: async (id) => locate(await getIdeaStore().ownerOf(id)),
  product: (id) => getOrgDirectory().placeOf('product', id),
  project: (id) => getOrgDirectory().placeOf('project', id),
};
const lookup = new Map(Object.entries(places));

async function contentPlace(
  owner: { customerId: string; subject: ProductSubjectRef } | null,
): Promise<Place | null> {
  if (!owner) return null;
  const place = await lookup.get(owner.subject.kind)?.(owner.subject.id);
  return place?.customerId === owner.customerId ? place : null;
}

export async function customerOfProductSubject(
  kind: SubjectKind,
  id: string,
): Promise<string | null> {
  const owner = await lookup.get(kind)?.(id);
  return owner?.customerId ?? null;
}

const note = async (id: string) => contentPlace(await getNoteStore().ownerOf(id));

export function productSubjectResolvers() {
  return {
    productId: places.product,
    projectId: places.project,
    areaId: places.area,
    featureId: places.feature,
    ideaId: places.idea,
    toAreaId: places.area,
    toProductId: places.product,
    toProjectId: places.project,
    toFeatureId: places.feature,
    toIdeaId: places.idea,
    planCheckId: async (id: string) => {
      const check = await getPlanCheckStore().ownerOf(id);
      return check?.projectId == null
        ? null
        : locate({ customerId: check.customerId, productId: null, projectId: check.projectId });
    },
    noteId: note,
    sourceNoteIds: note,
    descriptionRevisionId: async (id: string) =>
      contentPlace(await getDescriptionStore().revisionOwner(id)),
  };
}
