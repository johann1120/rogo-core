import type { Severity, WorkItemStatus } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { RecordedAuthor } from './RecordedAuthors.port.js';

export type RequestKind = 'request' | 'bug';

export interface RequestRow {
  id: string;
  kind: RequestKind;
  number: string;
  title: string;
  expected?: string;
  severity?: Severity;
  text: string;
  createdBy: RecordedAuthor;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  state: WorkItemStatus;
  projectIds: string[];
  changeRequestIds: string[];
}

export interface RequestNote {
  id: string;
  text: string;
  createdBy: RecordedAuthor;
  createdAt: string;
}

export interface RequestFile {
  id: string;
  name: string;
  contentType: string;
  bytes: number;
  createdAt: string;
}

export interface RequestDetail extends RequestRow {
  notes: RequestNote[];
  files: RequestFile[];
}

export interface RequestCursor {
  completedAt: string;
  id: string;
}

export interface RequestScope {
  customerId: string;
  projectIds: readonly string[];
  me: string | null;
}

export interface RequestReads {
  current(scope: RequestScope, completedSince: Date, viewer: Viewer): Promise<RequestRow[]>;
  completedBefore(
    scope: RequestScope,
    before: RequestCursor,
    limit: number,
    viewer: Viewer,
  ): Promise<RequestRow[]>;
  one(scope: RequestScope, id: string, viewer: Viewer): Promise<RequestDetail | null>;
}

let impl: RequestReads | undefined;

export function registerRequestReads(port: RequestReads): void {
  impl = port;
}

export function getRequestReads(): RequestReads {
  if (!impl) throw new Error('RequestReads not wired');
  return impl;
}

export function resetRequestReads(): void {
  impl = undefined;
}
