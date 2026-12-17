import type { ProductSubjectRef } from '@rogo/api-schemas';

export interface ProductWrite {
  customerId: string;
  opId: string;
  by: string;
}
export interface Area {
  id: string;
  customerId: string;
  productId: string | null;
  // Retained only while legacy project/feature callers migrate to product areas.
  projectId: string | null;
  parentId: string | null;
  title: string;
  isGeneral: boolean;
  archivedAt: string | null;
  convertedFromIdeaId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface Feature {
  areaId: string;
  id: string;
  customerId: string;
  productId: string;
  projectId: string;
  title: string;
  archivedAt: string | null;
  convertedFromIdeaId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface Idea {
  id: string;
  customerId: string;
  productId: string;
  projectId: string;
  title: string;
  convertedToFeatureId: string | null;
  convertedToAreaId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface Description {
  customerId: string;
  subject: ProductSubjectRef;
  body: string;
  revision: number;
  updatedAt: string;
}
export interface DescriptionRevision extends Description {
  id: string;
  digest: string;
  by: string;
  source: 'person' | 'ask';
  sourceNoteIds: string[];
  opId: string;
}
export interface Note {
  id: string;
  customerId: string;
  subject: ProductSubjectRef;
  body: string;
  by: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface FeatureLink {
  workItemId: string;
  featureId: string | null;
  customerId: string;
  linkedAt: string;
  by: string;
  version: number;
}
export interface ProductReceipt {
  customerId: string;
  opId: string;
  command: string;
  payloadDigest: string;
  answer: unknown;
  createdAt: string;
}
export interface AttachmentOperation {
  id: string;
  customerId: string;
  op: 'link' | 'unlink' | 'relink';
  fileIds: string[];
  fromKind: string | null;
  fromId: string | null;
  toKind: string | null;
  toId: string | null;
  opId: string;
  doneAt: string | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}
export const subjectKey = (subject: ProductSubjectRef): string => `${subject.kind}:${subject.id}`;

// The product/execution context remains even when no direct areas are selected.
export interface ProductWorkLink {
  requestId: string;
  requestTitle?: string | null;
  requestText?: string | null;
  workItemId: string;
  customerId: string;
  productId: string;
  projectId: string;
  areaIds: string[];
  linkedAt: string;
  by: string;
  version: number;
}
