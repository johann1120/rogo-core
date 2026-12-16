// The core's guards (_docs/features/next-actions.md), asked in this order before any subject's
// own: the subject has not moved since it was offered; the kind is offered now; a person-only kind
// is never a System's. Each is one rule, pure.

import type { ActionGuard, GuardInput, Refusal } from './ports.js';

export const versionGuard =
  (current: string): ActionGuard<unknown> =>
  ({ subject }) =>
    subject.version === current
      ? null
      : { code: 'stale', reason: 'It changed since this was offered; look at what it offers now.' };

export const offeredGuard =
  (offered: readonly string[]): ActionGuard<unknown> =>
  ({ kind }) =>
    offered.includes(kind) ? null : { code: 'not_offered', reason: `${kind} is not offered now.` };

export const personOnlyGuard: ActionGuard<unknown> = ({ entry, caller, kind }) =>
  entry.personOnly === true && caller.kind === 'system'
    ? { code: 'caller', reason: `Only a person can ${kind.replaceAll('_', ' ')}.` }
    : null;

export function firstRefusal<S>(
  guards: readonly ActionGuard<S>[],
  input: GuardInput<S>,
): Refusal | null {
  for (const guard of guards) {
    const refusal = guard(input);
    if (refusal !== null) return refusal;
  }
  return null;
}
