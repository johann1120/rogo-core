// The start admission's decision (_plans/functional-areas/functional-area-hierarchy.md, 1.7, 1.8,
// 1.13 and 5.3): whether a change request may start now, from its hold (`hold.ts`, the one place
// the hold is decided) and the Dispatcher's switch. Pure: the store adapter reads the facts inside
// its per-customer lock and claims when this admits (`StartAdmission.port.ts`).
//
// - Exempt (the dev start routes, cr:test): admitted; no hold is asked.
// - Not held: admitted.
// - Held, switched on: refused `OVERLAP_HELD` — a person's permission to run the two together
//   (5.4) is the way on, or waiting for what it waits for. Acknowledging changes nothing.
// - Held, switched off: refused `OVERLAP_WARNING`, unless a person said start it anyway
//   (`acknowledged`): then admitted.
// - A repository whose code map cannot be trusted (`code_map_invalid`) stops only what starts on
//   its own (1.14: "do not auto-start"): a person is warned, switched on or off, and starting it
//   anyway admits it — unless, switched on, started work it meets also holds it (`waitsFor` not
//   empty): then `OVERLAP_HELD` as for any overlap. The Dispatcher never acknowledges, so it
//   never starts one.

import { type Hold, type HoldInput, holdOf } from './overlap/hold.js';
import type { Admission } from './ports/StartAdmission.port.js';

export interface AdmissionInput extends HoldInput {
  // The Dispatcher's switch for the customer.
  acts: boolean;
  acknowledged: boolean;
  exempt: boolean;
  // A started change request's reference (`CR-12`), for the refusal.
  refOf: (changeRequestId: string) => string;
}

// Whether the switch refuses a person's start outright (`OVERLAP_HELD`): switched on, and held
// by started work it meets — not by an untrusted code map alone, which only warns.
function heldBySwitch(hold: Hold, acts: boolean): boolean {
  return acts && hold.held && (hold.reason !== 'code_map_invalid' || hold.waitsFor.length > 0);
}

// Whether a person may start it, given its hold and the switch: not held, or held in a way a
// person may start through, warned (`OVERLAP_WARNING`, then `anyway`). The one rule the report's
// Start (`rules/next.ts`) and the admission share.
export function personMayStart(hold: Hold, acts: boolean): boolean {
  return !heldBySwitch(hold, acts);
}

export function admissionOf(input: AdmissionInput): Admission {
  if (input.exempt) return { admitted: true };
  const hold = holdOf(input);
  if (!hold.held) return { admitted: true };
  const refused = !personMayStart(hold, input.acts);
  if (!refused && input.acknowledged) return { admitted: true };
  return {
    admitted: false,
    code: refused ? 'OVERLAP_HELD' : 'OVERLAP_WARNING',
    reason: hold.reason ?? 'overlap',
    waitsFor: hold.waitsFor.map((blocker) => ({
      changeRequestId: blocker.changeRequestId,
      ref: input.refOf(blocker.changeRequestId),
      functionalAreas: [...blocker.functionalAreas],
    })),
  };
}
