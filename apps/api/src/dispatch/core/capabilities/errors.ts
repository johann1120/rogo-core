// What the capabilities feature refuses (_plans/initiatives-and-epics/detailed-design-stage4.md, 10).

import { DomainError } from '../../../shared/core/domain/errors.js';

export type CapabilityRefusal =
  // A member's repository is not the capability's customer's.
  | 'OUTSIDE_CUSTOMER'
  // A member, or one of its ancestors or descendants in its repository's code map, is a member
  // of another capability: it would count twice.
  | 'IN_ANOTHER_CAPABILITY'
  // The customer has a capability of that name.
  | 'NAME_TAKEN'
  | 'NOT_FOUND';

export class CapabilityRefusedError extends DomainError {
  constructor(
    readonly refusal: CapabilityRefusal,
    message: string,
    readonly detail: { members?: { repositoryId: string; functionalAreaId: string }[] } = {},
  ) {
    super(message);
    this.name = 'CapabilityRefusedError';
  }
}
