// What makes an activity panel-capable (_plans/review-panels.md, "Design in brief"): its
// contract declares a consolidate mode. A panel runs the step with several members, and a
// consolidator merges what they delivered into the one output the pipeline reads. The mode is
// what the contract tells the consolidator about its own payload — the items each member raised,
// which the disposition rule holds the consolidator to, the producer obligations each member
// attested (a dispute the consolidator overrules needs a reason too), and each member's delivery
// as the consolidator's prompt shows it (every field it merges, compact). Output schemas stay per
// contract: nothing here rewrites one.
//
// Pure, like the rest of a contract: no I/O, no clock.

import type { Claim } from '@rogo/api-schemas';

// One scale across every review (`_docs/prompts/_blocks/severity.md`): each contract maps its
// own word onto it — a design review's `must_fix` is a blocker, a code review's `nit` a note.
export type PanelItemRank = 'blocker' | 'major' | 'minor' | 'note';

// One thing a member raised that the consolidator must dispose of. `id` is the member's own —
// unique within that member only, so a disposition names the pair `{member, itemId}`.
export interface PanelItem {
  id: string;
  rank: PanelItemRank;
  // What it asks, as one line of text.
  text: string;
}

// One row of a payload's attestation of a producer's obligation list (`upstreamConformance`), as
// the disposition rule reads it (in-session-doer-validation 7.1). `producer` is the activity type
// the producer's output was shown under (`solution_architect`, `developer@phase-2`, …), and
// `obligationId` the obligation the row attests — its document id on a row stored before the
// ledger. Two producers may list the same obligation id: the pair is the key, never the id alone.
export interface PanelAttestation {
  producer: string;
  obligationId: string;
  assessment: 'confirmed' | 'disputed';
}

// One member's delivery, as the consolidator is handed it.
export interface PanelMemberOutput {
  // Its key on the panel row: `m1`, `m2`, … (`panelMemberKey`).
  key: string;
  // The model family of its agent row; null when the row names none.
  family: string | null;
  // The agent row's name, when the caller has it.
  agentName?: string;
  // The member's stored payload, as its record holds it (`memberPayloadOf`): a reviewer's
  // verdict, a doer's `payload`.
  payload: unknown;
  // The member's whole recorded output, for what rides beside the payload — a doer's
  // `renderedDocuments` and `documents`.
  output: Record<string, unknown>;
}

export interface ConsolidateMode {
  // The items in one member's payload the consolidator must dispose of, each with its id and
  // rank. An ask with no id or no rank is not one.
  itemsOf(payload: unknown): PanelItem[];
  // The payload's attestation rows, one per producer obligation it attests. Absent for a
  // contract whose payload attests nothing: then no member disputes anything.
  attestationsOf?(payload: unknown): PanelAttestation[];
  // The claims a payload states about what exists (verified-review-cycle 1.5): shown once across
  // the panel under the members' sections, the ones members state differently marked
  // `disagreed` (`member-claims.ts`). Absent for a contract whose payload states none. A mode
  // that has it lists the claims among its `itemsOf` too (`claimItemsOf`), so the disposition
  // owes them like any other item.
  claimsOf?(payload: unknown): readonly Claim[];
  // Every member's payload, verdict first, labelled by its key and family — every field the
  // consolidator merges, as compact lines (design-review-convergence 6.3): what the
  // consolidator's prompt shows.
  renderMembers(members: readonly PanelMemberOutput[]): string;
  // Who runs a gate's revise turn when the activity is a producer: `panel` — every member
  // revises and the consolidator merges again — or the `consolidator` alone.
  reviseBy: 'panel' | 'consolidator';
  // Which of a member's items the disposition must name (`owedItems`, `disposition.ts`):
  // `blockers` — every blocker, and every item of a member that rejected (a review's rule);
  // `every` — every item each member raised (a doer's: a design consolidator accounts for
  // every decision, risk and proposal, _plans/design-panel.md D3).
  owes: 'blockers' | 'every';
  // The block under `_docs/prompts/_blocks/` a consolidator reads before anything else, when
  // it has members to merge (`prompt-resolver.ts`): what consolidating this payload means.
  leadBlock: string;
}
