// The high-level design's consolidate mode (_plans/design-panel.md D2/D3, _plans/mvp-rework/
// 09-design-panel.md "Contracts and consolidate modes"): what a design panel's consolidator
// accounts for, member by member, and how a member's design reads in its prompt.
//
// The items are the design's own choices: each decision (one-way → blocker, two-way → major),
// each risk (high/medium/low → major/minor/note) and each functional area a `mapProposal` adds
// (minor). Ids carry their kind (`decision:<id>`, `risk:<id>`, `area:<functionalArea>`): a
// decision and a risk may share an id, and an item id is unique within a member. Its claims about
// what exists (verified-review-cycle 11.1) are items too, keyed by what they are about
// (`claim:<kind>:<path>[#<symbol>]`, `member-claims.ts`), and shown once for the panel with the
// ones members state differently marked `disagreed` — as the detailed design's are (1.5, 9.2). The
// obligation answers are owed by nobody: the consolidator answers the list itself, under the gate.
//
// `owes: 'every'` — a design consolidator cannot let a member's choice vanish unsaid; it keeps,
// merges or drops each with a reason. `reviseBy: 'consolidator'` — reviewers comment on the
// consolidated design, which the members never saw, so the consolidator revises it alone.
//
// Pure: no I/O, no clock.

import type { Claim } from '@rogo/api-schemas';
import { SOLUTION_DESIGN_DELIVERY, schemaIssuesOf } from '@rogo/api-schemas';
import { z } from 'zod';

import type { ArchitectDelivery } from '../../doer-reviewer/contract.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import { claimsOf } from '../../review-protocol/adapter.js';

import type {
  ConsolidateMode,
  PanelItem,
  PanelMemberOutput,
} from '../../structured-contract/panel/consolidate-mode.js';
import {
  compactSection,
  itemLines,
  rankDecision,
  rankRisk,
  renderEachMember,
} from '../../structured-contract/panel/design-mode.js';
import { claimItemsOf } from '../../structured-contract/panel/member-claims.js';

import { solutionDesignProtocol } from './review-protocol.js';
import type { SubmitDesignInput } from './schema.js';
import { designRiskSchema, recordDesignDecisionSchema } from './schema.js';

// The design's file the render shows, keyed as `toOutput`'s `renderedDocuments` keys it.
const DESIGN_DOCUMENT = 'design.md';

// What the mode reads of a high-level design: only the fields its items and render need, each
// through its own schema, so a member that does not read is a fault surfaced, never an empty one.
const itemsReadSchema = z.object({
  decisions: z
    .array(
      recordDesignDecisionSchema.pick({
        id: true,
        title: true,
        decision: true,
        reversibility: true,
      }),
    )
    .default([]),
  risks: z.array(designRiskSchema.pick({ id: true, risk: true, severity: true })).default([]),
  mapProposal: z
    .array(
      z.object({
        kind: z.string(),
        functionalArea: z.string().optional(),
        reason: z.string().optional(),
      }),
    )
    .default([]),
  // The functional area list (15-functional-domain-gates): a new entry is what an `add` was.
  functionalAreas: z
    .array(
      z.object({
        status: z.string(),
        functionalAreaId: z.string(),
        reason: z.string().optional(),
      }),
    )
    .default([]),
});

// The fields a member's render falls back on when its record carries no rendered design.
const fallbackReadSchema = z.object({
  approach: z.object({ summary: z.array(z.string()).default([]) }).optional(),
  components: z.array(z.record(z.string(), z.unknown())).default([]),
  alternatives: z.array(z.record(z.string(), z.unknown())).default([]),
});

function readItems(payload: unknown): z.infer<typeof itemsReadSchema> {
  const parsed = itemsReadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `solution_design@1 consolidate mode: a design does not read (${schemaIssuesOf(parsed.error, {
        separator: '; ',
        root: '',
      })})`,
    );
  }
  return parsed.data;
}

// The claims a high-level design states (verified-review-cycle 11.1), read through its doer adapter
// as the framework reads any doer's (`claimsOf`, 1.2): none on a delivery stored before claims.
function designClaimsOf(payload: unknown): readonly Claim[] {
  return claimsOf(solutionDesignProtocol, payload as SubmitDesignInput);
}

function designItemsOf(payload: unknown): PanelItem[] {
  const design = readItems(payload);
  return [
    ...design.decisions.map(
      (decision): PanelItem => ({
        id: `decision:${decision.id}`,
        rank: rankDecision(decision.reversibility),
        text: `${decision.title} (${decision.reversibility.replace('_', '-')}): ${decision.decision}`,
      }),
    ),
    ...design.risks.map(
      (risk): PanelItem => ({
        id: `risk:${risk.id}`,
        rank: rankRisk(risk.severity),
        text: `${risk.severity} risk: ${risk.risk}`,
      }),
    ),
    ...design.functionalAreas.flatMap((entry): PanelItem[] =>
      entry.status === 'new'
        ? [
            {
              id: `area:${entry.functionalAreaId}`,
              rank: 'minor',
              text: `adds the functional area \`${entry.functionalAreaId}\`${
                entry.reason === undefined ? '' : `: ${entry.reason}`
              }`,
            },
          ]
        : [],
    ),
    ...design.mapProposal.flatMap((entry): PanelItem[] =>
      entry.kind === 'add' && entry.functionalArea !== undefined
        ? [
            {
              id: `area:${entry.functionalArea}`,
              rank: 'minor',
              text: `adds the functional area \`${entry.functionalArea}\`${
                entry.reason === undefined ? '' : `: ${entry.reason}`
              }`,
            },
          ]
        : [],
    ),
    ...claimItemsOf(designClaimsOf(payload)),
  ];
}

// The member's rendered documents by file name (its `delivered.renderedDocuments`); none for a
// record that kept none.
function renderedDocumentsOf(output: Record<string, unknown>): Map<string, unknown> {
  const delivery: Pick<ArchitectDelivery, 'delivered'> = readDoerDelivery(output, {
    extension: SOLUTION_DESIGN_DELIVERY,
    side: 'doer',
  });
  const rendered: unknown = delivery.delivered.renderedDocuments;
  return new Map<string, unknown>(
    typeof rendered === 'object' && rendered !== null ? Object.entries(rendered) : [],
  );
}

// A member's design: its items, then its rendered `design.md` — the design as a reviewer reads
// it — or, for a record with none, its approach, components and alternatives as compact lines.
function renderMember(member: PanelMemberOutput): string[] {
  const lines = [
    '**Items** (id · rank — what your `disposition` names)',
    ...itemLines(designItemsOf(member.payload)),
  ];
  const document = renderedDocumentsOf(member.output).get(DESIGN_DOCUMENT);
  if (typeof document === 'string' && document.trim() !== '') {
    return [...lines, '', `**Its design (${DESIGN_DOCUMENT})**`, '', document.trim()];
  }
  const fallback = fallbackReadSchema.safeParse(member.payload);
  if (!fallback.success) return lines;
  return [
    ...lines,
    '',
    ...compactSection('Approach', fallback.data.approach?.summary ?? []),
    ...compactSection('Components', fallback.data.components),
    ...compactSection('Alternatives', fallback.data.alternatives),
  ];
}

export const solutionDesignConsolidateMode: ConsolidateMode = {
  itemsOf: designItemsOf,
  claimsOf: designClaimsOf,
  renderMembers: (members) => renderEachMember(members, renderMember),
  reviseBy: 'consolidator',
  owes: 'every',
  leadBlock: 'panel-consolidate-design.md',
};
