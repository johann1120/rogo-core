// A consolidator's disposition, and the rule it is held to (_plans/review-panels.md 3.5).
//
// A panel's consolidator merges its members' outputs of one step into the step's one output.
// Beside that payload its submit carries a `disposition`: what became of each item a member
// raised — kept as one of the consolidator's own items, merged into one, or dropped with a
// reason. The rule here is the must-fix guard: a blocker only one member raised cannot vanish
// without a recorded reason, a blocker cannot quietly become a minor point, and an approval
// cannot step over a member's rejection without saying why. Nor can the consolidator confirm a
// producer's obligation a member disputed without saying why the dispute does not stand
// (in-session-doer-validation 7.1): an `attestation` entry, keyed by member, producer and
// obligation, beside the `{member, itemId}` entries for findings.
//
// Generic: the members' items and the consolidated payload's are read through the contract's
// consolidate mode (`itemsOf`), their attestation rows the same way (`attestationsOf`), and a
// verdict the way the gate interpreter reads it (`decision === 'rejected'`), so nothing here
// names an activity type.
//
// The disposition never enters a contract's schema or its shared contract object. The submit
// gate splits it off the call before the payload is repaired and parsed (`build-config.ts`),
// validates it with `dispositionSchema`, holds it to `dispositionRefusal` after the contract's
// own gate, and keeps it on the draft beside the submission; the engine re-judges both from the
// draft (a restart included) and persists it as `outputData.panel.disposition`.
//
// Pure, like a contract's gate: no I/O, no clock.

import { andMore } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import type { $ZodIssue as ZodIssue } from 'zod/v4/core';

import type { PanelRunContext } from '../../domain/activity-panel.js';
import type { GateFinding } from '../gate-findings.js';
import { repairShape } from '../shape-repair.js';
import type { ConsolidateMode, PanelAttestation, PanelItem } from './consolidate-mode.js';
import { memberPayloadOf, memberRejected } from './member-payload.js';

// The key the disposition rides under on the consolidator's submit call.
export const DISPOSITION_FIELD = 'disposition';

const OUTCOMES = ['kept', 'merged', 'dropped'] as const;

const memberKeySchema = () =>
  z.string().min(1).describe("The member's key on the panel: `m1`, `m2`, …");

// What became of one member's item. `kind` is left out: an entry without one is about an item,
// as every entry was before the attestation kind, so a stored disposition reads as it did.
export const dispositionFindingEntrySchema = z.object({
  kind: z
    .literal('finding')
    .optional()
    .describe("Leave it out: an entry is about a member's item unless it says `attestation`."),
  member: memberKeySchema(),
  itemId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The item's id as that member's output lists it. Leave it out for a member-level entry — " +
        "the member's verdict itself, which can only be dropped, with the reason its rejection " +
        'does not stand.',
    ),
  outcome: z
    .enum(OUTCOMES)
    .describe(
      '`kept`: it stands as one of your items. `merged`: it is folded into one of your items ' +
        'with others. `dropped`: it does not stand.',
    ),
  into: z
    .string()
    .min(1)
    .optional()
    .describe(
      'For `kept` and `merged`: the id of the item in YOUR output that carries it. A blocker ' +
        'must land on a blocker.',
    ),
  reason: z.string().optional().describe('Why. Required for `dropped`.'),
});

// A member's dispute of a producer's obligation that your own row confirms: why the dispute
// does not stand. Keyed by member, producer and obligation — two producers may list the same id.
export const dispositionAttestationEntrySchema = z.object({
  kind: z
    .literal('attestation')
    .describe(
      "A member's dispute of a producer's obligation that your own upstreamConformance row " +
        'confirms.',
    ),
  member: memberKeySchema(),
  producer: z
    .string()
    .min(1)
    .describe(
      "The producer whose obligation it is: the activity type the member's row names " +
        '(`from solution_architect` → `solution_architect`).',
    ),
  obligationId: z
    .string()
    .min(1)
    .describe(
      'The obligation the member disputed, exactly as its row names it (`<documentId>#<n>`).',
    ),
  reason: z
    .string()
    .optional()
    .describe(
      'Why the dispute does not stand: what you read that shows the obligation is met. Required.',
    ),
});

export const dispositionEntrySchema = z.discriminatedUnion('kind', [
  dispositionFindingEntrySchema,
  dispositionAttestationEntrySchema,
]);

export const dispositionSchema = z
  .array(dispositionEntrySchema)
  .describe(
    "What became of the members' items: one entry per item you keep, merge or drop — every " +
      "item your panel rule owes, as the panel members' section states it — plus one " +
      'member-level entry (no `itemId`, `dropped`, with a reason) for each rejecting member ' +
      'when you approve, plus one `attestation` entry, with a reason, for each obligation a ' +
      'member disputed that your own row confirms.',
  );

export type DispositionFindingEntry = z.infer<typeof dispositionFindingEntrySchema>;
export type DispositionAttestationEntry = z.infer<typeof dispositionAttestationEntrySchema>;
export type DispositionEntry = z.infer<typeof dispositionEntrySchema>;
export type Disposition = DispositionEntry[];

// The disposition, optional on the call: absent is the same as `[]`, and the rule says what is
// missing in words a model can act on, which a host's "required" refusal never does.
export const dispositionCallSchema = z.object({
  [DISPOSITION_FIELD]: dispositionSchema.optional(),
});

// ── What the rule reads ──────────────────────────────────────────────────────

// One member, as the rule reads it: its key, whether it rejected, the items it raised, the
// producer obligations it disputed, and which of its items the contract's mode owes an entry
// (`ConsolidateMode.owes`).
export interface MemberItems {
  key: string;
  rejected: boolean;
  items: readonly PanelItem[];
  disputes: readonly PanelAttestation[];
  owes: ConsolidateMode['owes'];
}

// A consolidator run's panel, bound once per run: the members' items and disputes, read from
// their sealed deliveries, and the contract's reading of the consolidated payload's own items
// and attestation rows (absent when the contract attests nothing).
export interface Consolidation {
  members: readonly MemberItems[];
  itemsOf(payload: unknown): PanelItem[];
  attestationsOf?(payload: unknown): PanelAttestation[];
}

// The consolidation for a run, or undefined when the run is not a consolidator's — or is one
// with no members to merge: a consolidator revising alone (`reviseBy: 'consolidator'`, a gate's
// revise turn, _plans/design-panel.md row 11) is a single doer on its own last output and owes
// no disposition. A consolidator with members on a contract with no consolidate mode is a
// wiring fault — a panel on such an activity is refused when it is configured — so it throws
// rather than merge nothing. A member delivery that does not read through the contract throws
// too (`itemsOf`): it passed its own gate, so an unreadable one is a fault to surface, never an
// empty member.
export function consolidationOf(
  contract: { id: string; consolidate?: ConsolidateMode },
  panel: PanelRunContext | undefined,
): Consolidation | undefined {
  if (panel?.role !== 'consolidator' || panel.members.length === 0) return undefined;
  const mode = contract.consolidate;
  if (mode === undefined) {
    throw new Error(
      `${contract.id} declares no consolidate mode: a consolidator run has no way to merge its members' outputs.`,
    );
  }
  const attestationsOf = (payload: unknown): PanelAttestation[] =>
    mode.attestationsOf?.(payload) ?? [];
  return {
    members: panel.members.map((member) => {
      const payload = memberPayloadOf(member.outputData);
      return {
        key: member.key,
        rejected: memberRejected(member.outputData),
        items: mode.itemsOf(payload),
        disputes: attestationsOf(payload).filter((row) => row.assessment === 'disputed'),
        owes: mode.owes,
      };
    }),
    itemsOf: (payload) => mode.itemsOf(payload),
    attestationsOf,
  };
}

// The items of one member that must have an entry: under `every`, every item it raised; under
// `blockers`, every blocker, and — when the member rejected — every item it raised.
function owedItems(member: MemberItems): readonly PanelItem[] {
  if (member.owes === 'every' || member.rejected) return member.items;
  return member.items.filter((item) => item.rank === 'blocker');
}

// Why an owed item with no entry was owed one, in the refusal's words.
function owedBecause(member: MemberItems, item: PanelItem): string {
  if (item.rank === 'blocker') return 'every blocker must be kept, merged or dropped with a reason';
  if (member.rejected) return `${member.key} rejected, so every item it raised needs an entry`;
  return 'every item a member raised must be kept, merged or dropped with a reason';
}

// One attestation's key: the producer and the obligation together, so two producers listing the
// same obligation id stay apart.
function attestationKey(row: { producer: string; obligationId: string }): string {
  return `${row.producer}\u0000${row.obligationId}`;
}

// The keys of the rows with one assessment.
function keysAssessed(
  rows: readonly PanelAttestation[],
  assessment: PanelAttestation['assessment'],
): Set<string> {
  return new Set(
    rows.filter((row) => row.assessment === assessment).map((row) => attestationKey(row)),
  );
}

// `solution_architect's check.harness-change#9` — an obligation as the rule names it.
function obligationLabel(row: { producer: string; obligationId: string }): string {
  return `${row.producer}'s ${row.obligationId}`;
}

// ── What the consolidator is shown (model-step-tools 9.2) ────────────────────

// The run tools a consolidator with members to merge mounts beside its contract's own: its panel's
// items, and its disposition checked on its own. Mounted by the engine on such a run only — a
// member's run, or a consolidator revising alone, has no panel to read.
export const CONSOLIDATOR_RUN_TOOLS = ['panel_items', 'check_disposition'] as const;

// One member's item as `panel_items` lists it: whether the disposition owes it an entry, and why.
export interface PanelItemView extends PanelItem {
  owed: boolean;
  // Why it is owed one, in the refusal's words; absent when it is not owed.
  owedBecause?: string;
}

export interface PanelMemberView {
  key: string;
  rejected: boolean;
  owes: ConsolidateMode['owes'];
  items: PanelItemView[];
  // The producer obligations it disputed: one the consolidator's own row confirms owes an entry.
  disputes: PanelAttestation[];
  // A member-level `dropped` entry is owed when it rejected and the consolidated verdict approves.
  verdictEntryOwedOnApproval: boolean;
}

/**
 * Every member's items as the disposition rule reads them (`owedItems`, `owedBecause`): what the
 * consolidator must keep, merge or drop with a reason — `panel_items`, so it is never guessed.
 */
export function panelItemsOf(consolidation: Consolidation): { members: PanelMemberView[] } {
  return {
    members: consolidation.members.map((member) => {
      const owed = new Set(owedItems(member).map((item) => item.id));
      return {
        key: member.key,
        rejected: member.rejected,
        owes: member.owes,
        items: member.items.map((item) =>
          owed.has(item.id)
            ? { ...item, owed: true, owedBecause: owedBecause(member, item) }
            : { ...item, owed: false },
        ),
        disputes: [...member.disputes],
        verdictEntryOwedOnApproval: member.rejected,
      };
    }),
  };
}

// What a disposition sent with a consolidated payload comes to: its schema refused, or the rule's
// findings (empty when it accounts for the panel). The one judgement the submit, the dry run
// (`diagnoseSubmission`) and `check_disposition` share.
export type DispositionJudgement =
  | { kind: 'schema'; issues: ZodIssue[] }
  | { kind: 'judged'; disposition: Disposition; findings: GateFinding[] };

export function judgeDisposition(
  consolidation: Consolidation,
  consolidated: { payload: unknown; rejected: boolean },
  sent: unknown,
): DispositionJudgement {
  const parsed = parseDisposition(sent);
  if (!parsed.success) return { kind: 'schema', issues: parsed.issues };
  return {
    kind: 'judged',
    disposition: parsed.data,
    findings: dispositionFindings(consolidation, consolidated, parsed.data),
  };
}

// ── The call: split, then parse ──────────────────────────────────────────────

// The submit call without its disposition, and the disposition as sent (undefined when the
// call carried none). Split BEFORE anything reads the payload: a review schema is not strict,
// so a disposition left in would be dropped silently by the contract's parse.
export function splitDisposition(sent: Record<string, unknown>): {
  rest: Record<string, unknown>;
  disposition: unknown;
} {
  const { [DISPOSITION_FIELD]: disposition, ...rest } = sent;
  return { rest, disposition };
}

// The disposition as sent, through the lossless shape repairs every payload gets (JSON in a
// string, a null optional), then its schema. Absent is `[]`. Issue paths are named from the
// call's root (`disposition.2.outcome`), as a denial names a payload's.
export function parseDisposition(
  sent: unknown,
): { success: true; data: Disposition } | { success: false; issues: ZodIssue[] } {
  const repaired = repairShape(dispositionCallSchema, { [DISPOSITION_FIELD]: sent }).payload;
  const parsed = dispositionCallSchema.safeParse(repaired);
  if (!parsed.success) return { success: false, issues: parsed.error.issues };
  return { success: true, data: parsed.data.disposition ?? [] };
}

// ── The rule ────────────────────────────────────────────────────────────────

// How many problems one refusal names before it counts the rest — a ceiling on absurdity (an
// eighty-item panel), far above a real one; the refusal says how many it did not name.
const MAX_NAMED_PROBLEMS = 40;

/**
 * Why this disposition does not account for the panel, or null when it does — the prose of
 * `dispositionFindings`, every problem at once, so the model repairs them in one turn.
 */
export function dispositionRefusal(
  consolidation: Consolidation,
  consolidated: { payload: unknown; rejected: boolean },
  disposition: readonly DispositionEntry[],
): string | null {
  return dispositionRefusalOf(dispositionFindings(consolidation, consolidated, disposition));
}

// The refusal for a disposition's findings: every one a line, under one instruction.
export function dispositionRefusalOf(findings: readonly GateFinding[]): string | null {
  if (findings.length === 0) return null;
  return [
    "The disposition does not account for the panel members' outputs. Fix every line below, then submit again:",
    // The `… and N more` line tells the model which come first.
    ...andMore(
      findings.map((finding) => `- ${finding.reason}`),
      MAX_NAMED_PROBLEMS,
    ).map((line, at) => (at < MAX_NAMED_PROBLEMS ? line : `${line} — fix these first`)),
  ].join('\n');
}

/**
 * Every way this disposition fails to account for the panel, one finding per problem, each with
 * its rule's code (design-review-convergence 1.1); none when it does:
 *
 *   - an unknown member key or item id, or an item (or a member's verdict) given two entries;
 *   - a member-level entry (no `itemId`) that is not `dropped`;
 *   - `dropped` with no reason;
 *   - `kept` / `merged` with no `into`, or an `into` that is not an item of the consolidated
 *     output, or a blocker landing on an item that is not a blocker (a downgrade is a drop);
 *   - a blocker of any member, or an item of a member that rejected, with no entry;
 *   - an approval while a member rejected, with no member-level `dropped` entry for it;
 *   - an `attestation` entry for an obligation the member did not dispute, for one the
 *     consolidator's own row disputes too (the dispute stands), with no reason, or twice;
 *   - an obligation a member disputed — any level it attests — that the consolidator's own row
 *     confirms, with no `attestation` entry. A consolidator that disputes it too, or files no
 *     row for it (the attestation rule asks for that row), owes none.
 */
export function dispositionFindings(
  consolidation: Consolidation,
  consolidated: { payload: unknown; rejected: boolean },
  disposition: readonly DispositionEntry[],
): GateFinding[] {
  const members = new Map(consolidation.members.map((member) => [member.key, member]));
  const output = new Map(
    consolidation.itemsOf(consolidated.payload).map((item) => [item.id, item]),
  );
  const problems: GateFinding[] = [];
  const seen = new Map<string, number>();

  findingEntries(disposition).forEach(({ entry, index }) => {
    const at = `disposition[${String(index)}]`;
    const member = members.get(entry.member);
    if (member === undefined) {
      problems.push(unknownMember(at, entry.member, members));
      return;
    }
    const slot = `${entry.member}/${entry.itemId ?? ''}`;
    const earlier = seen.get(slot);
    if (earlier !== undefined) {
      problems.push(
        problem(
          'disposition_duplicate_entry',
          entry.itemId === undefined
            ? `${at}: ${entry.member}'s verdict already has an entry (disposition[${String(earlier)}]); give it one.`
            : `${at}: ${entry.member}/${entry.itemId} already has an entry (disposition[${String(earlier)}]); give each item one.`,
        ),
      );
      return;
    }
    seen.set(slot, index);
    if (entry.itemId === undefined) {
      problems.push(...memberLevelProblems(at, entry));
      return;
    }
    const item = member.items.find((candidate) => candidate.id === entry.itemId);
    if (item === undefined) {
      const ids = member.items.map((candidate) => candidate.id);
      problems.push(
        problem(
          'disposition_unknown_item',
          `${at}: ${entry.member} raised no item '${entry.itemId}' (${
            ids.length === 0 ? 'it raised none' : `its items are ${listOf(ids)}`
          }).`,
        ),
      );
      return;
    }
    problems.push(...itemProblems(at, entry, item, output));
  });

  for (const member of consolidation.members) {
    for (const item of owedItems(member)) {
      if (seen.has(`${member.key}/${item.id}`)) continue;
      const why = owedBecause(member, item);
      problems.push(
        problem(
          'disposition_entry_missing',
          `${member.key}/${item.id} (${item.rank}): no entry — ${why}.`,
        ),
      );
    }
    if (!consolidated.rejected && member.rejected && !seen.has(`${member.key}/`)) {
      problems.push(
        problem(
          'disposition_rejection_unaccounted',
          `${member.key} rejected and your verdict approves: add a member-level entry ` +
            `{"member": "${member.key}", "outcome": "dropped", "reason": "…"} saying why its ` +
            'rejection does not stand.',
        ),
      );
    }
  }

  return [...problems, ...disputeProblems(consolidation, consolidated.payload, disposition)];
}

// The `attestation` entries, each judged against the member's disputes and the consolidator's
// own rows, then every member dispute the consolidator confirms with no entry. Kept apart from
// the finding entries: their slots never meet.
function disputeProblems(
  consolidation: Consolidation,
  payload: unknown,
  disposition: readonly DispositionEntry[],
): GateFinding[] {
  const members = new Map(consolidation.members.map((member) => [member.key, member]));
  const yourRows = consolidation.attestationsOf?.(payload) ?? [];
  const confirmedByYou = keysAssessed(yourRows, 'confirmed');
  const disputedByYou = keysAssessed(yourRows, 'disputed');
  const problems: GateFinding[] = [];
  const seen = new Map<string, number>();

  for (const { entry, index } of attestationEntries(disposition)) {
    const at = `disposition[${String(index)}]`;
    const member = members.get(entry.member);
    if (member === undefined) {
      problems.push(unknownMember(at, entry.member, members));
      continue;
    }
    const slot = `${entry.member}/${attestationKey(entry)}`;
    const earlier = seen.get(slot);
    if (earlier !== undefined) {
      problems.push(
        problem(
          'disposition_duplicate_entry',
          `${at}: ${entry.member}'s dispute of ${obligationLabel(entry)} already has an entry (disposition[${String(earlier)}]); give each dispute one.`,
        ),
      );
      continue;
    }
    seen.set(slot, index);
    problems.push(...attestationProblems(at, entry, member, disputedByYou));
  }

  for (const member of consolidation.members) {
    for (const dispute of member.disputes) {
      const key = attestationKey(dispute);
      if (!confirmedByYou.has(key) || seen.has(`${member.key}/${key}`)) continue;
      problems.push(
        problem(
          'disposition_dispute_unaccounted',
          `${member.key} disputed ${obligationLabel(dispute)} and your own row confirms it: add ` +
            `an entry {"kind": "attestation", "member": "${member.key}", "producer": ` +
            `"${dispute.producer}", "obligationId": "${dispute.obligationId}", "reason": "…"} ` +
            'saying why its dispute does not stand — or dispute it yourself.',
        ),
      );
    }
  }
  return problems;
}

// Each kind's entries, with their place in the disposition (`disposition[3]`).
function findingEntries(
  disposition: readonly DispositionEntry[],
): { entry: DispositionFindingEntry; index: number }[] {
  return disposition.flatMap((entry, index) =>
    entry.kind === 'attestation' ? [] : [{ entry, index }],
  );
}

function attestationEntries(
  disposition: readonly DispositionEntry[],
): { entry: DispositionAttestationEntry; index: number }[] {
  return disposition.flatMap((entry, index) =>
    entry.kind === 'attestation' ? [{ entry, index }] : [],
  );
}

function problem(code: string, reason: string): GateFinding {
  return { code, reason };
}

function unknownMember(
  at: string,
  key: string,
  members: ReadonlyMap<string, MemberItems>,
): GateFinding {
  return problem(
    'disposition_unknown_member',
    `${at}: there is no member '${key}' (the members are ${listOf([...members.keys()])}).`,
  );
}

function attestationProblems(
  at: string,
  entry: DispositionAttestationEntry,
  member: MemberItems,
  disputedByYou: ReadonlySet<string>,
): GateFinding[] {
  const label = obligationLabel(entry);
  if (!member.disputes.some((row) => attestationKey(row) === attestationKey(entry))) {
    const disputes = member.disputes.map((row) => obligationLabel(row));
    return [
      problem(
        'disposition_unknown_dispute',
        `${at}: ${entry.member} did not dispute ${label} (${
          disputes.length === 0 ? 'it disputed nothing' : `its disputes are ${listOf(disputes)}`
        }).`,
      ),
    ];
  }
  if (disputedByYou.has(attestationKey(entry))) {
    return [
      problem(
        'disposition_dispute_upheld',
        `${at}: your own row disputes ${label} too, so ${entry.member}'s dispute stands and ` +
          'owes no entry — remove this one.',
      ),
    ];
  }
  return hasReason(entry)
    ? []
    : [
        problem(
          'disposition_reason_missing',
          `${at}: ${entry.member}'s dispute of ${label} is overruled with no reason — say why it does not stand.`,
        ),
      ];
}

function memberLevelProblems(at: string, entry: DispositionFindingEntry): GateFinding[] {
  if (entry.outcome !== 'dropped') {
    return [
      problem(
        'disposition_member_entry_not_dropped',
        `${at}: an entry with no itemId is about ${entry.member}'s verdict itself and can only be ` +
          `'dropped', with the reason it does not stand; to ${entry.outcome === 'kept' ? 'keep' : 'merge'} ` +
          'an item, name its itemId.',
      ),
    ];
  }
  return hasReason(entry)
    ? []
    : [
        problem(
          'disposition_reason_missing',
          `${at}: ${entry.member}'s verdict is dropped with no reason — say why it does not stand.`,
        ),
      ];
}

function itemProblems(
  at: string,
  entry: DispositionFindingEntry,
  item: PanelItem,
  output: ReadonlyMap<string, PanelItem>,
): GateFinding[] {
  const label = `${entry.member}/${item.id}`;
  if (entry.outcome === 'dropped') {
    return hasReason(entry)
      ? []
      : [
          problem(
            'disposition_reason_missing',
            `${at}: ${label} is dropped with no reason — say why it does not stand.`,
          ),
        ];
  }
  if (entry.into === undefined) {
    return [
      problem(
        'disposition_into_missing',
        `${at}: ${label} is ${entry.outcome} but names no 'into' — the id of the item in your output that carries it.`,
      ),
    ];
  }
  const target = output.get(entry.into);
  if (target === undefined) {
    const ids = [...output.keys()];
    return [
      problem(
        'disposition_into_unknown',
        `${at}: ${label} is ${entry.outcome} into '${entry.into}', which is not an item of your output (${
          ids.length === 0 ? 'your output has none' : `your items are ${listOf(ids)}`
        }).`,
      ),
    ];
  }
  if (item.rank === 'blocker' && target.rank !== 'blocker') {
    return [
      problem(
        'disposition_blocker_downgraded',
        `${at}: ${label} is a blocker and your '${target.id}' is ${target.rank}: a blocker kept or ` +
          "merged must land on a blocker. Lowering it is a 'dropped' with a reason.",
      ),
    ];
  }
  return [];
}

function hasReason(entry: { reason?: string | undefined }): boolean {
  return entry.reason !== undefined && entry.reason.trim() !== '';
}

function listOf(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

// ── A canned consolidator ────────────────────────────────────────────────────

const CANNED_REASON =
  'A canned consolidator (no model ran) merges nothing: its canned output stands in for the step.';

// What a canned consolidator (the Null agent's run) disposes of: it read nothing, so every item
// the rule asks about is dropped with a reason that says so, and — when its canned verdict
// approves — so is every member's rejection; every member's dispute is overruled with that
// reason, since a canned attestation confirms every row (`cannedAttestations`). It meets the
// rule by construction, as a canned payload meets its contract's gate.
export function cannedDisposition(
  consolidation: Consolidation,
  consolidatedRejected: boolean,
): Disposition {
  return consolidation.members.flatMap((member) => [
    ...owedItems(member).map(
      (item): DispositionEntry => ({
        member: member.key,
        itemId: item.id,
        outcome: 'dropped',
        reason: CANNED_REASON,
      }),
    ),
    ...(member.rejected && !consolidatedRejected
      ? [{ member: member.key, outcome: 'dropped' as const, reason: CANNED_REASON }]
      : []),
    ...member.disputes.map(
      (dispute): DispositionEntry => ({
        kind: 'attestation',
        member: member.key,
        producer: dispute.producer,
        obligationId: dispute.obligationId,
        reason: CANNED_REASON,
      }),
    ),
  ]);
}

// ── Advertising it ───────────────────────────────────────────────────────────

// The disposition's JSON schema, as the consolidator's prompt shows it beside the payload's:
// the payload's document with one more property. Optional, as on the submit tool.
export function withDispositionProperty(
  jsonSchema: Record<string, unknown>,
): Record<string, unknown> {
  // The array's own document, less the `$schema` header only a document root carries.
  const property = Object.fromEntries(
    Object.entries(
      z.toJSONSchema(dispositionSchema, { io: 'input', unrepresentable: 'any' }) as Record<
        string,
        unknown
      >,
    ).filter(([key]) => key !== '$schema'),
  );
  const properties = jsonSchema['properties'];
  return {
    ...jsonSchema,
    properties: {
      ...(typeof properties === 'object' && properties !== null ? properties : {}),
      [DISPOSITION_FIELD]: property,
    },
  };
}

// The schema a denial's shape hint reads for a consolidator's call: the payload's fields and
// the disposition. Only an object schema can carry one more field; anything else hints as it
// always did.
export function withDispositionHint(schema: z.ZodType): z.ZodType {
  if (!(schema instanceof z.ZodObject)) return schema;
  return z.object({ ...schema.shape, [DISPOSITION_FIELD]: dispositionSchema.optional() });
}
