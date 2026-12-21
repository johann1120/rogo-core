import type { AttachmentOwnerKind } from '@rogo/api-schemas';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type { AttachmentOwner } from './Attachments.port.js';

export interface AttachmentOwners {
  customerOf(owner: AttachmentOwner, reader?: PersonActor): Promise<string | null>;
}
export type AttachmentOwnerResolver = (
  ownerId: string,
  reader?: PersonActor,
) => Promise<string | null>;
export class AttachmentOwnerRegistry implements AttachmentOwners {
  private readonly resolvers = new Map<AttachmentOwnerKind, AttachmentOwnerResolver>();
  register(kind: AttachmentOwnerKind, resolver: AttachmentOwnerResolver): this {
    if (this.resolvers.has(kind)) throw new Error(`Attachment owner ${kind} is already registered`);
    this.resolvers.set(kind, resolver);
    return this;
  }
  async customerOf(owner: AttachmentOwner, reader?: PersonActor): Promise<string | null> {
    return (await this.resolvers.get(owner.kind)?.(owner.id, reader)) ?? null;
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
