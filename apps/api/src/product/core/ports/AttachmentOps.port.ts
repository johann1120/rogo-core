import type { AttachmentOwner } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { AttachmentOperation, ProductWrite } from '../domain/types.js';

export interface AttachmentOpResult {
  status: 'done' | 'skipped' | 'failed' | 'gave_up';
  operation: AttachmentOperation;
  error?: unknown;
}
export interface AttachmentEnqueue extends ProductWrite {
  op: AttachmentOperation['op'];
  fileIds: string[];
  from: AttachmentOwner | null;
  to: AttachmentOwner | null;
}
export interface AttachmentOpCursor {
  readonly id: string;
}
export interface IAttachmentOps {
  enqueue(input: AttachmentEnqueue): Promise<AttachmentOperation>;
  get(customerId: string, id: string): Promise<AttachmentOperation | null>;
  pending(
    limit: number,
    customerId?: string,
    after?: AttachmentOpCursor,
  ): Promise<AttachmentOperation[]>;
  // Holds the product customer lock while checking the destination and calling the attachment
  // port. A later deletion cannot overtake this relink; failure is committed for the next pass.
  process(
    id: string,
    maxAttempts: number,
    apply: (operation: AttachmentOperation) => Promise<void>,
  ): Promise<AttachmentOpResult | null>;
}

let implementation: IAttachmentOps | undefined;
export function registerAttachmentOps(port: IAttachmentOps): void {
  implementation = port;
}
export function getAttachmentOps(): IAttachmentOps {
  if (!implementation) throw new Error('AttachmentOps not wired');
  return implementation;
}
export function resetAttachmentOps(): void {
  implementation = undefined;
}
