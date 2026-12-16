// The next-actions registry (_docs/features/next-actions.md): every subject type, registered once at
// boot from the composition root (`infrastructure/wiring.ts`), never imported by the core. It
// refuses, at construction, a subject whose static `kinds` name one with no catalog entry or no
// executor, a catalog entry or executor for a kind it does not declare, and a type registered
// twice — so an offer can never name something nothing can send.

import { kindOf, type SubjectRegistration } from './ports.js';

export class NextActionsRegistryError extends Error {
  override readonly name = 'NextActionsRegistryError';
}

// A registration of any state type, for the registry's list. Each subject keeps its own `S`.
export type AnySubjectRegistration = SubjectRegistration<never>;

// Types a subject's registration once, then erases its state type for the list.
export function defineSubject<S>(registration: SubjectRegistration<S>): AnySubjectRegistration {
  return registration as unknown as AnySubjectRegistration;
}

export class NextActionsRegistry {
  private readonly byType = new Map<string, AnySubjectRegistration>();

  constructor(registrations: readonly AnySubjectRegistration[]) {
    for (const registration of registrations) {
      if (this.byType.has(registration.type))
        throw new NextActionsRegistryError(`subject ${registration.type} is registered twice`);
      check(registration);
      this.byType.set(registration.type, registration);
    }
  }

  get(type: string): AnySubjectRegistration | null {
    return this.byType.get(type) ?? null;
  }

  types(): string[] {
    return [...this.byType.keys()];
  }
}

function check(registration: AnySubjectRegistration): void {
  const { type, kinds, catalog, executors } = registration;
  const declared = new Set(kinds);
  if (declared.size !== kinds.length)
    throw new NextActionsRegistryError(`subject ${type} declares a kind twice`);
  for (const kind of kinds) {
    if (kindOf(catalog, kind) === undefined)
      throw new NextActionsRegistryError(`subject ${type}: kind ${kind} has no catalog entry`);
    if (kindOf(executors, kind) === undefined)
      throw new NextActionsRegistryError(`subject ${type}: kind ${kind} has no executor`);
  }
  for (const kind of [...Object.keys(catalog), ...Object.keys(executors)])
    if (!declared.has(kind))
      throw new NextActionsRegistryError(`subject ${type}: ${kind} is not one of its kinds`);
}
