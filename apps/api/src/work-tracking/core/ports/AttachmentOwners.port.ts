// Consistency only: owner identity is compared with the request's customer, never a person's grant.
import type { AttachmentOwnerKind } from '@rogo/api-schemas';
import type { AttachmentOwner } from './Attachments.port.js';

export interface AttachmentOwners {
  customerOf(owner: AttachmentOwner): Promise<string | null>;
}
export type AttachmentOwnerResolver = (ownerId: string) => Promise<string | null>;
export class AttachmentOwnerRegistry implements AttachmentOwners {
  private readonly resolvers = new Map<AttachmentOwnerKind, AttachmentOwnerResolver>();
  register(kind: AttachmentOwnerKind, resolver: AttachmentOwnerResolver): this {
    if (this.resolvers.has(kind)) throw new Error(`Attachment owner ${kind} is already registered`);
    this.resolvers.set(kind, resolver);
    return this;
  }
  async customerOf(owner: AttachmentOwner): Promise<string | null> {
    return (await this.resolvers.get(owner.kind)?.(owner.id)) ?? null;
  }
}
let implementation: AttachmentOwners | undefined;
export function registerAttachmentOwners(port: AttachmentOwners): void {
  implementation = port;
}
export function getAttachmentOwners(): AttachmentOwners {
  if (implementation === undefined) throw new Error('AttachmentOwners not wired');
  return implementation;
}
export function resetAttachmentOwners(): void {
  implementation = undefined;
}
