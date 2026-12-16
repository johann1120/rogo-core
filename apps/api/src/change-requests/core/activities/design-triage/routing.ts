// The routing verdict the WORKFLOW branches on, derived in code from the
// validated payload (design-stage machinery §4.1).
//
// Derived, never model-asserted. `depth` scales the design and its review;
// there is no route, because a design always runs.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import {
  coveringFolders,
  resolveIds,
} from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import type { AssuranceLevel } from '../../domain/assurance-level.js';

import type { RigorClass } from './gate.js';
import { rigorRank } from './gate.js';
import type { DesignTriageRouting, SubmitDesignTriageInput } from './schema.js';

export function deriveRouting(payload: SubmitDesignTriageInput): DesignTriageRouting {
  return {
    depth: payload.verdict.depth,
    rigorFloor: floorFromReadings(payload),
  };
}

// Payload-only on purpose. The floor could be recomputed from the compiled
// area index, but the submit path fills `rigor.readings` from that index
// (`server-filled.ts`) and gate rule G4 proves them equal to it
// value-for-value — so the readings ARE the index, and deriving
// from them lets the renderer report the same floor the gate enforced without
// being handed ports it has no business seeing.
//
// A migration counts as a `full` floor in its own right (gate rule G3b): the
// declared area classes are not the only thing that can raise rigor, and a
// repo that declared none would otherwise have the doc report "no floor" while
// the gate had just enforced one.
function floorFromReadings(payload: SubmitDesignTriageInput): RigorClass | null {
  let best: RigorClass | null = touchesMigration(payload) ? 'full' : null;
  for (const reading of payload.rigor.readings) {
    if (reading.rigor === null) continue;
    if (best === null || rigorRank(reading.rigor) > rigorRank(best)) best = reading.rigor;
  }
  return best;
}

// ── the assurance level (review-levels Phase 2) ─────────────────────────────
//
// Derived in code from the validated payload plus the compiled area index —
// never asserted by the model, exactly like `rigorFloor`. The rule is a max
// over booleans with no judgment in it:
//
//   L3  a migration · a one-way door
//   L1  every discount condition holds at once
//   L2  otherwise — including everything unlabelled
//
// An area declaring `rigor: full` no longer escalates here. It used to — the
// L3 rule read "one-way door · an area declaring `rigor: full` · a migration"
// (`_plans/_archive/functional-areas/functional-area-hierarchy.md`) — and that
// is reversed by `_plans/cr-throughput-review-and-verification.md` Phase 5:
// an area's reading is the strictest over EVERY folder it covers, so a change
// in an area's web folders went to L3 for a backend folder it never touched
// (CR-4). At triage no code exists to say which folders a change lands in.
// Once it does, the developer's diff resolves each changed file to its own
// folder (`touchedAreasOf`, inherited floors included), hoists L3 when one is
// `full`, and the phase's code review raises from it — the real diff decides
// L3. The area reading still floors the DESIGN DEPTH (gate rule G3,
// `floorFromReadings`): a `full` area still gets a full design.
//
// A one-way door known at triage raises the whole CR to L3 (same plan, 5.1).
// Before, it only refused the L1 discount while this comment listed it under
// L3: the design review raised itself on it (`oneWayDoorSeen`), and the
// phase's code review stayed at L2. The design review still raises when the
// design hoists a door the triage did not know about.
//
// So a triage L1 or L2 is provisional in exactly the direction that is safe:
// the gates only ever raise the level from here (only an operator's pin can
// lower it).

export function deriveAssuranceLevel(
  payload: SubmitDesignTriageInput,
  areaIndex: CompiledAreaIndex,
): AssuranceLevel {
  if (escalates(payload)) return 3;
  return discountEarned(payload, areaIndex) ? 1 : 2;
}

// What raises the whole CR to L3 at triage — the triage's own signals, never
// an area's rigor class (see above).
function escalates(payload: SubmitDesignTriageInput): boolean {
  return touchesMigration(payload) || touchesOneWayDoor(payload);
}

// The triage's own risk vocabulary is the migration signal — a schema change
// against existing data is registered as a location-tied `migration` risk.
function touchesMigration(payload: SubmitDesignTriageInput): boolean {
  return payload.risks.some((risk) => risk.kind === 'migration');
}

// The reversibility signal, read where the triage already records it: a
// decision whose door only opens one way (req §31). The solution design hoists
// the same fact later and the gate escalates on it then; reading it here means
// a triage that already knew does not have to wait for the design to say it
// again.
function touchesOneWayDoor(payload: SubmitDesignTriageInput): boolean {
  return payload.decisions.some((decision) => decision.reversibility === 'one_way');
}

// Every condition, all at once. Any one missing lands on L2 — which is what
// "L1 is an earned discount" means in code.
//
// It no longer asks the DEPTH (five-signal-design-triage Phase 2). Depth was
// answering four unrelated questions, and "how much design does this need"
// is not the same question as "how independent must its reviewer be": a
// thoroughly designed change in one mature, low-risk, non-contract area is
// exactly the case the discount exists for, and reading `depth` denied it for
// no reason anyone could state. What bears on the review is what the change
// MOVES — a contract, a one-way door — and WHERE it lands.
function discountEarned(payload: SubmitDesignTriageInput, areaIndex: CompiledAreaIndex): boolean {
  if (touchesMigration(payload)) return false;
  if (touchesOneWayDoor(payload)) return false;
  const readings = payload.rigor.readings;
  if (readings.length !== 1) return false;
  const only = readings[0];
  if (only === undefined) return false;
  // A `full` area no longer escalates at triage (the diff decides L3), but it
  // never earns the discount: L2 is its floor until the diff says more
  // (cr-throughput-review-and-verification Phase 5, "Accepted risk").
  if (only.rigor === 'full') return false;
  // Every folder the functional area covers — its descendants' too, or its
  // nearest ancestor's when it has none; a former id's, every area it became
  // (functional-area-hierarchy 2.2, 2.4). Conservative: the discount holds
  // only when EVERY one of them earns it, so a child that is legacy, risky or
  // a contract surface denies it to its parent.
  const folders = resolveIds(areaIndex, [only.area]).flatMap((id) =>
    coveringFolders(areaIndex, id),
  );
  // Unlabelled: the area is not in the compiled map at all, or covers nothing.
  if (folders.length === 0) return false;
  return folders.every(
    (folder) => folder.maturity === 'mature' && folder.risk === 'low' && !folder.contractSurface,
  );
}
