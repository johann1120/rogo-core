import type { ProductSubjectRef, SubjectKind } from '@rogo/api-schemas';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IIdeaStore } from '../ports/IdeaStore.port.js';

export interface ProductSubject extends ProductSubjectRef {
  customerId: string;
  name: string;
  productId: string;
  projectId: string | null;
  version?: number;
}
export interface SubjectKindRules {
  attachmentOwnerKind: SubjectKind;
  askStart: SubjectKind;
  owned: boolean;
  resolve(customerId: string, id: string, viewer: Viewer): Promise<ProductSubject | null>;
}
export function subjectKinds(deps: {
  org: IOrgDirectory;
  areas: IAreaStore;
  ideas: IIdeaStore;
}): Record<SubjectKind, SubjectKindRules> {
  const registry = {
    product: {
      attachmentOwnerKind: 'product',
      askStart: 'product',
      owned: false,
      resolve: async (customerId, id, viewer: Viewer) => {
        const products = await deps.org.products(customerId, viewer.restrictedTo());
        const product = products.find((p) => p.id === id);
        return product === undefined
          ? null
          : {
              kind: 'product' as const,
              id,
              customerId,
              name: product.name,
              productId: id,
              projectId: null,
            };
      },
    },
    project: {
      attachmentOwnerKind: 'project',
      askStart: 'project',
      owned: false,
      resolve: async (customerId, id, viewer: Viewer) => {
        for (const product of await deps.org.products(customerId, viewer.restrictedTo())) {
          const project = product.projects.find((p) => p.id === id);
          if (project !== undefined)
            return {
              kind: 'project' as const,
              id,
              customerId,
              name: project.name,
              productId: product.id,
              projectId: id,
              version: project.version ?? 1,
            };
        }
        return null;
      },
    },
    area: {
      attachmentOwnerKind: 'area',
      askStart: 'area',
      owned: true,
      resolve: async (customerId, id) => {
        const area = await deps.areas.get(customerId, id);
        return area?.productId == null
          ? null
          : {
              kind: 'area' as const,
              id,
              customerId,
              name: area.title,
              productId: area.productId,
              projectId: null,
              version: area.version,
            };
      },
    },
    feature: {
      attachmentOwnerKind: 'feature',
      askStart: 'feature',
      owned: true,
      // Retained in history schemas only. New commands cannot write legacy feature content.
      resolve: () => Promise.resolve(null),
    },
    idea: {
      attachmentOwnerKind: 'idea',
      askStart: 'idea',
      owned: true,
      resolve: async (customerId, id) => {
        const idea = await deps.ideas.get(customerId, id);
        return idea === null
          ? null
          : {
              kind: 'idea' as const,
              id,
              customerId,
              name: idea.title,
              productId: idea.productId,
              projectId: idea.projectId,
            };
      },
    },
  } satisfies Record<SubjectKind, SubjectKindRules>;
  return registry;
}
// The list comes from the one wire registry, not another closed list here.

export { SUBJECT_KINDS } from '@rogo/api-schemas';
