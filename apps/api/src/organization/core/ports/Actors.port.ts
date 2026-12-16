// Who a verified token names (_plans/initiatives-and-epics/detailed-design-stage4.md, 11):
// published by identity, read by the actor middleware and by whatever names a system.
// Implemented by `core/identity/actor-resolver.ts` over the systems store.
//
// A token whose subject ends `@clients` is an Auth0 machine token: it names the active system
// registered with that client id, or it is refused. Any other subject is a person.

import type { Actor } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';

// Auth0 writes a machine token's subject as `<client id>@clients`.
const MACHINE_SUBJECT_SUFFIX = '@clients';

export function isMachineSubject(sub: string): boolean {
  return sub.endsWith(MACHINE_SUBJECT_SUFFIX);
}

// The client id a machine token's subject names.
export function clientIdOf(sub: string): string {
  return sub.slice(0, -MACHINE_SUBJECT_SUFFIX.length);
}

// A machine token no active system is registered for: unknown, or deactivated. 403
// UNKNOWN_SYSTEM.
export class UnknownSystemError extends DomainError {
  constructor(
    readonly clientId: string,
    readonly inactive: boolean,
  ) {
    super(
      inactive
        ? `The system of client ${clientId} is deactivated`
        : `No system is registered for client ${clientId}`,
    );
    this.name = 'UnknownSystemError';
  }
}

export interface Actors {
  // The actor a verified token's subject names. `UnknownSystemError` for a machine token no
  // active system is registered for.
  resolve(sub: string): Promise<Actor>;
  // The names of these systems, active or not, by id; an id it does not know is left out.
  names(systemIds: readonly string[]): Promise<Map<string, string>>;
}

let _impl: Actors | undefined;

export function registerActors(impl: Actors): void {
  _impl = impl;
}

export function getActors(): Actors {
  if (!_impl) {
    throw new Error('Actors not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetActors(): void {
  _impl = undefined;
}
