import type {
  ProductAreaNode,
  ProductFeatureActivity,
  ProductIdea,
  ProductSubjectRef,
  ProductTree,
} from '@rogo/api-schemas';
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const CUSTOMER = id(1),
  PRODUCT = id(2),
  PROJECT = id(3),
  OTHER_PROJECT = id(4),
  IDEA = id(9),
  AREA = id(11);
export const AT = '2026-11-11T12:00:00.000Z';
export function activity(over: Partial<ProductFeatureActivity> = {}): ProductFeatureActivity {
  return {
    intakes: [],
    needsYou: 0,
    stuck: 0,
    inFlight: 0,
    upNext: 0,
    shippedThisWeek: 0,
    dots: [],
    more: 0,
    ...over,
  };
}
export function productArea(over: Partial<ProductAreaNode> = {}): ProductAreaNode {
  return {
    id: AREA,
    customerId: CUSTOMER,
    productId: PRODUCT,
    parentId: null,
    title: 'Payments',
    isGeneral: false,
    version: 1,
    archivedAt: null,
    convertedFromIdeaId: null,
    createdAt: AT,
    updatedAt: AT,
    path: ['Payments'],
    pathIds: [AREA],
    depth: 1,
    activity: activity(),
    workCount: 0,
    directWorkCount: 0,
    searchText: '',
    newNotes: 0,
    newFiles: 0,
    synchronization: {
      enforced: true,
      status: 'synced',
      mappings: [
        {
          repositoryId: id(1000),
          repositoryName: 'Main',
          functionalAreaId: 'payments',
          revision: 'head',
        },
      ],
      operationIds: [],
      error: null,
    },
    repository: { id: id(1000), name: 'Main', projectId: PROJECT },
    ...over,
  };
}
export function idea(over: Partial<ProductIdea> = {}): ProductIdea {
  return {
    id: IDEA,
    title: 'Retire a model',
    customerId: CUSTOMER,
    productId: PRODUCT,
    projectId: PROJECT,
    version: 1,
    convertedToFeatureId: null,
    convertedToAreaId: null,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  };
}
export function productTree(over: Partial<ProductTree> = {}): ProductTree {
  return {
    customerId: CUSTOMER,
    product: { id: PRODUCT, name: 'Rogo' },
    activityUnavailable: false,
    areas: [],
    workItems: [],
    uncategorized: [],
    workCount: 0,
    activity: activity(),
    shippedWork: [],
    areaOperations: [],
    projects: [
      {
        id: PROJECT,
        name: 'Pipeline',
        version: 1,
        repositories: [{ id: id(1000), name: 'Main' }],
        ideas: [idea()],
      },
      {
        id: OTHER_PROJECT,
        name: 'Nexus',
        version: 1,
        repositories: [{ id: id(1001), name: 'Nexus app' }],
        ideas: [],
      },
    ],
    ...over,
  };
}
export function subjectPage(subject: ProductSubjectRef) {
  return { subject: { ...subject, productId: PRODUCT, name: 'Rogo' } };
}
