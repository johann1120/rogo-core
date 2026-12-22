import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import type { RequestFile, RequestNote, RequestScope } from './RequestReads.port.js';

export interface RequestNoteInput {
  opId: string;
  text: string;
}

export interface RequestUpload {
  filename: string;
  contentType: string;
  content: Buffer;
}

export type RequestWriteRefusal =
  | 'DELIVERY_STARTED'
  | 'INVALID_NOTE'
  | 'OPERATION_REUSED'
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'FILE_TYPE'
  | 'TOO_MANY_FILES'
  | 'NOT_ORDERABLE'
  | 'ORDER_LOOP';

export class RequestWriteRefused extends DomainError {
  constructor(
    readonly refusal: RequestWriteRefusal,
    options?: { cause?: unknown },
  ) {
    super(refusal, options);
    this.name = 'RequestWriteRefused';
  }
}

export function requireEditableRequest(
  customerId: string,
  item: { customerId: string; status: string; kind: string } | undefined,
  linked: boolean,
): asserts item {
  if (
    item?.customerId !== customerId ||
    item.status !== 'todo' ||
    !['request', 'bug'].includes(item.kind) ||
    linked
  )
    throw new RequestWriteRefused('DELIVERY_STARTED');
}

export interface RequestEdit {
  customerId: string;
  ids: readonly string[];
  title: string;
  text: string;
  check: (timestamps: ReadonlyMap<string, string>) => void;
}

export interface RequestWrites {
  edited(customerId: string, ids: string[]): Promise<void>;
  edit(tx: unknown, edit: RequestEdit): Promise<void>;
  addNote(
    scope: RequestScope,
    id: string,
    by: PersonActor,
    input: RequestNoteInput,
    viewer: Viewer,
  ): Promise<RequestNote | null>;
  addFile(
    scope: RequestScope,
    id: string,
    by: PersonActor,
    upload: RequestUpload,
    viewer: Viewer,
  ): Promise<RequestFile | null>;
  linkFile(scope: RequestScope, id: string, fileId: string, viewer: Viewer): Promise<boolean>;
  unlinkFile(scope: RequestScope, id: string, fileId: string, viewer: Viewer): Promise<boolean>;
  removeNote(
    scope: RequestScope,
    id: string,
    by: PersonActor,
    noteId: string,
    viewer: Viewer,
  ): Promise<{ text: string } | 'gone' | null>;
  putAfter(
    scope: RequestScope,
    id: string,
    afterId: string,
    by: PersonActor,
    viewer: Viewer,
  ): Promise<boolean>;
}

let impl: RequestWrites | undefined;

export function registerRequestWrites(port: RequestWrites): void {
  impl = port;
}

export function getRequestWrites(): RequestWrites {
  if (!impl) throw new Error('RequestWrites not wired');
  return impl;
}

export function resetRequestWrites(): void {
  impl = undefined;
}
