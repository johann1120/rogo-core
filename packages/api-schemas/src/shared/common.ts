import { z } from 'zod';

// ── Shared list/pagination ───────────────────────────────────────────────────

export const listQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export const idParamSchema = z.object({
  id: z.uuid(),
});
export type IdParam = z.infer<typeof idParamSchema>;

// Page envelope returned by every paginated list().
export function pageSchema<T extends z.ZodType>(
  item: T,
): z.ZodObject<{
  data: z.ZodArray<T>;
  nextCursor: z.ZodNullable<z.ZodString>;
}> {
  return z.object({
    data: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

// Standard error envelope (matches apps/api middleware/errors.ts).
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    correlationId: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

// Single-entity response wrapper.
export function dataSchema<T extends z.ZodType>(item: T): z.ZodObject<{ data: T }> {
  return z.object({ data: item });
}

// Cascade-counts: every key optional; each previewDelete fills only the keys
// relevant to its subtree.
export const cascadeCountsSchema = z.object({
  customers: z.number().int().nonnegative().optional(),
  products: z.number().int().nonnegative().optional(),
  projects: z.number().int().nonnegative().optional(),
  repositories: z.number().int().nonnegative().optional(),
  changeRequests: z.number().int().nonnegative().optional(),
  implementationPhases: z.number().int().nonnegative().optional(),
  activityRecords: z.number().int().nonnegative().optional(),
  stepComments: z.number().int().nonnegative().optional(),
  agentSessions: z.number().int().nonnegative().optional(),
  codeChanges: z.number().int().nonnegative().optional(),
  activityAgents: z.number().int().nonnegative().optional(),
  notifications: z.number().int().nonnegative().optional(),
  eventLogs: z.number().int().nonnegative().optional(),
  workflowDefinitions: z.number().int().nonnegative().optional(),
});
export type CascadeCounts = z.infer<typeof cascadeCountsSchema>;

// ── Lists, not paragraphs ────────────────────────────────────────────────────
// A field the model writes to DESCRIBE something is a list of facts, never a
// paragraph: a reader scanning fast reads a run-on sentence as one claim when
// it was really four. The `.describe()` text is the model's only instruction
// for these fields (every harness converts the zod schema to JSON schema and
// hands it to the model), so it lives here once. Caller-set `describe` says
// what a field named `reason` or `why` is a reason FOR; `entry` keeps a
// per-entry cap that already shipped — caps are never lowered.
const FACTS =
  'A list of facts, one per entry — one sentence each, unambiguous. One entry is ' +
  'fine when there is one fact. Never join facts with semicolons into one entry.';

// Every list opens with its summary (_plans/reason-lists-headline-first.md):
// the page shows the first entry as the line and folds the rest under it, so
// the first entry is what most readers read. Appended by `facts()` to
// whatever description a field has — most pass their own `describe`, which
// replaces `FACTS` — so no field can drop it. The agent decides what the
// sentence is; nothing here prescribes it. The good and bad examples live in
// `_docs/prompts/_blocks/lists-not-paragraphs.md`, where they are said once
// rather than in every field of every prompt.
export const SUMMARY =
  'The first entry is the summary: the one sentence a reader who reads nothing else must ' +
  'take away. Before writing it, weigh every fact you are about to list and decide which ' +
  'matters most to that reader — what happened and, if it stops the work, what they must ' +
  'do or decide. Make it as short as it can be while still saying that. It is not the ' +
  "first fact, a label, or the field's name restated. When there is only one fact, that " +
  'fact is the summary. The entries after it are the facts behind it.';

export interface FactsOptions {
  readonly max?: number;
  readonly entry?: number;
  // The cap on ALL entries together, where a gate schema enforces one (a
  // `superRefine` beside the schema, `factsLength`). JSON schema has no keyword
  // for a total, so without this the model never sees it: it is appended to the
  // description, which every harness hands the model (pipeline-efficiency #1c).
  // Declares the cap; the gate schema still enforces it.
  readonly total?: number;
  readonly describe?: string;
}

// How a `total` reads in the description.
export function factsTotalNote(total: number): string {
  return `At most ${String(total)} characters across all entries together.`;
}

// Every schema `facts()` has built — what `summary-rule.spec.ts` walks each
// exported schema's JSON schema for, so a facts list that lost the rule (one
// re-described after `facts()`, say) is found by identity, not by its shape.
const FACTS_SCHEMAS = new WeakSet<object>();

export function isFactsSchema(schema: unknown): boolean {
  return typeof schema === 'object' && schema !== null && FACTS_SCHEMAS.has(schema);
}

// `entry` was 200 and the models did not comply — `verdict.reason` and
// `request.restated` overran it in essentially every design run observed
// (contract-submit-retry-loops Phase 2). A numeric cap on prose that a model
// misses that reliably is a cap that is wrong, and enforcing it by REFUSING the
// submission spends a full model round-trip to save a card truncation. 600 is a
// long single sentence, still visibly not a paragraph budget — the
// "one sentence each" instruction above is what asks for brevity; the cap is
// only there to stop something absurd.
//
// `max` counts the summary: the default 7 is the six facts it was before plus
// the summary in front of them, and every caller's own `max` went up by one
// for the same reason (_plans/reason-lists-headline-first.md) — caps are never
// lowered, and the summary must not cost a fact.
//
// The description is `<the field's words> <SUMMARY> <the total, if any>`.
export const facts = ({ max = 7, entry = 600, total, describe = FACTS }: FactsOptions = {}) => {
  const schema = z
    .array(z.string().min(1).max(entry))
    .min(1)
    .max(max)
    .describe(
      total === undefined
        ? `${describe} ${SUMMARY}`
        : `${describe} ${SUMMARY} ${factsTotalNote(total)}`,
    );
  // The instance returned, not one built on the way: `.describe()` makes a
  // new one.
  FACTS_SCHEMAS.add(schema);
  return schema;
};

export const optionalFacts = (options: FactsOptions = {}) => facts(options).optional();

// A `facts()` field that was a single string before it became a list. The
// SUBMIT schema stays list-only — a model is never let off writing the
// paragraph — but a payload stored before the change still holds the string,
// and a reader of stored payloads must not stop parsing it: `synthesize-phases`
// re-reads the release plan when a CR already in flight reaches its phases.
// The `stored*Schema`s beside each contract run this before the real schema.
export function legacyFacts(value: unknown): unknown {
  return typeof value === 'string' ? [value] : value;
}

// `legacyFacts` on the named fields of a stored object; anything that is not
// an object passes through for the real schema to refuse.
export function legacyFactsIn(raw: unknown, fields: readonly string[]): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [
      key,
      fields.includes(key) ? legacyFacts(value) : value,
    ]),
  );
}

// The same on every row of a stored object's list field (`findings[]`,
// `issues[]`, `verdicts[]`).
export function legacyFactsInRows(raw: unknown, rows: string, fields: readonly string[]): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [
      key,
      key === rows && Array.isArray(value)
        ? value.map((row: unknown) => legacyFactsIn(row, fields))
        : value,
    ]),
  );
}

// The characters a facts list spends, all entries together. A gate caps this
// as well as each entry, so a field that became a list never buys more room
// than the string it replaced had.
export function factsLength(items: readonly string[]): number {
  return items.reduce((sum, item) => sum + item.length, 0);
}

// The same upgrade for a reader holding raw JSON with no schema in hand.
export function asFacts(value: unknown): string[] {
  if (typeof value === 'string') return value === '' ? [] : [value];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

// A heading for a row — a label to scan, not the first sentence of the thing.
export const label = (max = 80) =>
  z
    .string()
    .min(1)
    .max(max)
    .describe('A short label for listing — 3 to 8 words, no trailing period, no semicolons.');

// ── A rejected submission ────────────────────────────────────────────────────
// One denied `submit_*` call, recorded on the crash-proof draft
// (contract-submit-retry-loops Phase 1). The model repairs and resubmits, so
// the activity ends `success` and nothing anywhere reports that a full model
// round-trip was spent rewriting a payload — this is where that stops being
// invisible.
//
// `kind` is the load-bearing field: `schema` is the model and a zod constraint
// disagreeing, `gate` is the contract's own coherence rule saying the work was
// not done. Reading a retry loop without that distinction is guessing.
//
// `issues` carries EVERY zod violation, not only the ones the deny message
// reports back to the model. `code` is the zod issue code (`too_big`,
// `invalid_type`, …) — it is what makes "was this rejection WHOLLY cosmetic?"
// answerable at all; a field path on its own cannot say.
//
// `codes` are the rules the refusal names, each once (design-review-convergence
// 1.1): a gate refusal's are its contract's rule codes (`unknown_section`,
// `disposition_entry_missing`, …), a schema refusal's the zod issue codes. They
// are labels, never prose, so they are recorded whatever the content-capture
// setting. Optional: a draft recorded before they existed still hydrates.
//
// Lives here rather than beside either draft because both the generic
// structured draft and the assessment draft record it, and one shape read by
// one analysis is the whole point.
export const submitRejectionSchema = z.object({
  checks: z.array(z.object({ checkId: z.string().min(1), codes: z.array(z.string()) })).optional(),
  kind: z.enum(['schema', 'gate']),
  issues: z.array(z.object({ path: z.string(), code: z.string() })).default([]),
  codes: z.array(z.string().min(1)).optional(),
  // The obligations the refusal's findings name, each once, by `<documentId>#<n>`
  // (in-session-doer-validation 1.6, 10.1): a doer's answer or a reviewer's
  // attestation the gate caught — what tells "caught by the gate" apart from
  // the ready turn and the judge, per obligation. Ids, never content. Absent:
  // the refusal named none, or it was recorded before they existed.
  obligationIds: z.array(z.string().min(1)).optional(),
  // A gate's exact rule/item pairs which the candidate carried unchanged from its revise base.
  // Persisted on the draft so a resumed session keeps the same three-refusal boundary.
  acceptedSubmitsBefore: z.number().int().nonnegative().optional(),
  carriedItems: z
    .array(
      z.object({
        code: z.string().min(1),
        field: z.string().min(1),
        key: z.string().min(1).optional(),
        id: z.string().min(1),
      }),
    )
    .optional(),
});
export type SubmitRejection = z.infer<typeof submitRejectionSchema>;
export type CarriedRefusalItem = NonNullable<SubmitRejection['carriedItems']>[number];
