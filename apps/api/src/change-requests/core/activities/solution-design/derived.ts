// The design's decision set and its derived-requirement registry, as code
// computes them from what the architect recorded (pipeline-efficiency #1d).
//
// A decision that creates an obligation says so on itself
// (`derivedRequirements` on `record_design_decision`); the payload's registry
// is, by definition (req §33), the union of those, each pointing back at its
// decision. Asking the model to retype that union cost refusals on every run
// that forgot one — "declared on a decision but missing from
// derivedRequirements", "resolves a red cell as derived_requirement D2, which
// is not in derivedRequirements (none recorded)" — for a list Rogo already
// held. So the registry is derived here, and one function serves the three
// places that need it: the contract's `normalise` (what the draft stores), and
// the gate's `withRecordedDecisions` (what the gate judges, the documents
// render and the output persists).

import type { RecordDesignDecisionInput, SubmitDesignInput } from './schema.js';

export type RegistryEntry = SubmitDesignInput['derivedRequirements'][number];

// Every recorded decision is present whether or not the submit repeated it; a
// decision the submit DOES repeat wins over the recorded copy (it is the later
// word). Order: the submitted ones, then the recorded ones it left out.
export function mergeDecisions(
  submitted: readonly RecordDesignDecisionInput[],
  recorded: readonly RecordDesignDecisionInput[],
): RecordDesignDecisionInput[] {
  const named = new Set(submitted.map((decision) => decision.id));
  return [...submitted, ...recorded.filter((decision) => !named.has(decision.id))];
}

// The registry the decisions declare, in decision order.
export function registryFromDecisions(
  decisions: readonly RecordDesignDecisionInput[],
): RegistryEntry[] {
  return decisions.flatMap((decision) =>
    decision.derivedRequirements.map((derived) => ({
      id: derived.id,
      statement: derived.statement,
      rationale: derived.rationale,
      fromDecisionId: decision.id,
    })),
  );
}

// The declared registry, plus whatever a supplied registry carries that no
// decision declares.
//
// MERGED, not overwritten, because a supplied entry can carry something the
// decisions do not: an obligation registered only here, attached to its
// decision by `fromDecisionId` alone. The gate has always accepted that, so it
// is kept, and the orphan rule still checks the decision it names. A supplied
// entry for a D-id some decision DOES declare is dropped for the decision's own
// copy: the schema gives the two the same fields, so the only thing the
// supplied copy could add is a different `fromDecisionId` or wording — and the
// decision is the durable record, persisted the moment it was made.
//
// Generic over the supplied entries so the same merge serves a parsed payload
// (the gate) and a raw one (`normalise`), where an entry the schema will refuse
// is kept for it to refuse.
export function withDeclaredRegistry<T>(
  declared: readonly RegistryEntry[],
  supplied: readonly T[],
): (RegistryEntry | T)[] {
  const ids = new Set(declared.map((entry) => entry.id));
  const extra = supplied.filter((entry) => {
    const id = idOf(entry);
    return id === undefined || !ids.has(id);
  });
  return [...declared, ...extra];
}

function idOf(entry: unknown): string | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const id = (entry as Record<string, unknown>)['id'];
  return typeof id === 'string' ? id : undefined;
}
