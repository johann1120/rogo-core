// `_rogo` document catalog — the wire shapes of a target repository's
// authored documents (`_docs/features/document-driven-governance.md`). One frontmatter
// schema for every kind; `kind` selects the body contract, never routing.
//
// Kept in the schemas package because three parties speak it: the compiler
// that reads documents off the worktree, the selector/profile that routes
// them into activity prompts, and the conformance rows the gates check.

import { z } from 'zod';
import { requestKindSchema } from '../change-requests/intake/assessment.js';
import { isKebabCase } from './area-map.js';

export const DOCUMENT_KINDS = [
  'rule',
  'architecture',
  'standard',
  'checklist',
  'reference',
] as const;
export const documentKindSchema = z.enum(DOCUMENT_KINDS);
export type DocumentKind = z.infer<typeof documentKindSchema>;

// ── The base set (_plans/architecture-base-documents.md) ────────────────────
//
// The fixed minimum of architecture documents every governed repo has: an explanation for people
// in its docs root (`documents.docsRoot` in `_rogo/rogo.yaml`, default `_docs/architecture`) and a
// rule set in `_rogo/` for agents. `BASE_SLOTS` is the one definition of the set: the lint reads
// it, the schema doc describes it, nothing else lists the slots. A document fills a slot by its
// `base:` field, never by its path, so an existing document keeps its id.

// The cross-cutting concerns, each a slot of its own (`base: crosscutting/<concern>`).
export const CROSSCUTTING_CONCERNS = ['data', 'errors-and-logging', 'security'] as const;
export type CrosscuttingConcern = (typeof CROSSCUTTING_CONCERNS)[number];

export const BASE_SLOT_IDS = [
  'overview',
  'structure',
  'quality-goals',
  'design-principles',
  'crosscutting',
  'constraints',
  'decisions',
  'glossary',
] as const;
export type BaseSlotId = (typeof BASE_SLOT_IDS)[number];

export interface BaseSlot {
  readonly slot: BaseSlotId;
  // The explanation's file under the docs root; null when the slot has no explanation.
  readonly docsFile: string | null;
  // What fills the slot in `_rogo/`: catalog `document`(s) claiming it by `base:`, a `store` the
  // compiler never reads (`decisions`: `_rogo/decisions/`), or `none` (explanation only).
  readonly rogoForm: 'document' | 'store' | 'none';
  // Whether a document claiming the slot names its explanation in `explainedIn`.
  readonly explainedInRequired: boolean;
  // How many documents may claim the slot (each concern, for `crosscutting`).
  readonly maxDocuments: number;
  // `crosscutting` only: its concerns, each claimed as `crosscutting/<concern>`.
  readonly concerns?: readonly CrosscuttingConcern[];
}

// A cross-cutting concern's rule often lives in a standard plus a rule or two; three documents
// may claim one concern. Every other document slot has one owner.
export const BASE_SLOTS: readonly BaseSlot[] = [
  {
    slot: 'overview',
    docsFile: 'overview.md',
    rogoForm: 'none',
    explainedInRequired: false,
    maxDocuments: 0,
  },
  {
    slot: 'structure',
    docsFile: 'structure.md',
    rogoForm: 'document',
    explainedInRequired: true,
    maxDocuments: 1,
  },
  {
    slot: 'quality-goals',
    docsFile: 'quality-goals.md',
    rogoForm: 'document',
    explainedInRequired: true,
    maxDocuments: 1,
  },
  {
    slot: 'design-principles',
    docsFile: 'principles.md',
    rogoForm: 'document',
    explainedInRequired: true,
    maxDocuments: 1,
  },
  {
    slot: 'crosscutting',
    docsFile: 'crosscutting.md',
    rogoForm: 'document',
    explainedInRequired: true,
    maxDocuments: 3,
    concerns: CROSSCUTTING_CONCERNS,
  },
  {
    slot: 'constraints',
    docsFile: null,
    rogoForm: 'document',
    explainedInRequired: false,
    maxDocuments: 1,
  },
  {
    slot: 'decisions',
    docsFile: null,
    rogoForm: 'store',
    explainedInRequired: false,
    maxDocuments: 0,
  },
  {
    slot: 'glossary',
    docsFile: 'glossary.md',
    rogoForm: 'none',
    explainedInRequired: false,
    maxDocuments: 0,
  },
];

// The basic architecture principles every repository's design-principles document carries, by
// their fixed titles (skills/rogo-documents step 2, items 11-16 of the SOLID baseline). The lint
// warns when the document filling `design-principles` lacks one.
export const BASIC_PRINCIPLE_TITLES = [
  'Each piece of knowledge lives in one place.',
  'Each responsibility has one point of ownership.',
  'Logic is pure; side effects sit at the edges.',
  'The simplest design that works.',
  'Nothing is built before it is needed.',
  'Inputs are checked at the edge.',
] as const;

/**
 * The values a document's `base:` may take: each slot a document fills, and for `crosscutting`
 * each of its concerns as `crosscutting/<concern>` (never bare `crosscutting`).
 */
export function baseFieldValues(): string[] {
  return BASE_SLOTS.filter((slot) => slot.rogoForm === 'document').flatMap((slot) =>
    slot.concerns === undefined
      ? [slot.slot]
      : slot.concerns.map((concern) => `${slot.slot}/${concern}`),
  );
}

/** The slot a `base:` value names (`crosscutting/data` → the `crosscutting` slot). */
export function baseSlotOf(value: string): BaseSlot | undefined {
  const [slot] = value.split('/');
  return BASE_SLOTS.find((candidate) => candidate.slot === slot);
}

const baseFieldSchema = z.string().refine((value) => baseFieldValues().includes(value), {
  message: `base must be one of: ${baseFieldValues().join(', ')}`,
});

export const DOCUMENT_STATUSES = ['draft', 'active', 'deprecated', 'superseded'] as const;
export const documentStatusSchema = z.enum(DOCUMENT_STATUSES);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

export const DOCUMENT_SEVERITIES = ['blocking', 'advisory', 'info'] as const;
export const documentSeveritySchema = z.enum(DOCUMENT_SEVERITIES);
export type DocumentSeverity = z.infer<typeof documentSeveritySchema>;

export const DOCUMENT_MODALITIES = ['must', 'must_not', 'should', 'should_not'] as const;
export const documentModalitySchema = z.enum(DOCUMENT_MODALITIES);
export type DocumentModality = z.infer<typeof documentModalitySchema>;

// The obligation levels a document's frontmatter `level` may set for its untagged items
// (verified-review-cycle 4.5) — the two that severity and modality cannot say. Each is one of
// `OBLIGATION_LEVELS` (`obligations.ts`).
export const DOCUMENT_LEVELS = ['judgement', 'non-blocking'] as const;
export type DocumentLevel = (typeof DOCUMENT_LEVELS)[number];

export const DOCUMENT_EVIDENCE = ['none', 'cite_file', 'name_test', 'quote_line'] as const;
export const documentEvidenceSchema = z.enum(DOCUMENT_EVIDENCE);
export type DocumentEvidence = z.infer<typeof documentEvidenceSchema>;

export const DOCUMENT_DELIVERIES = ['inline', 'summary', 'reference'] as const;
export const documentDeliverySchema = z.enum(DOCUMENT_DELIVERIES);
export type DocumentDelivery = z.infer<typeof documentDeliverySchema>;

// 1–4 dot-joined kebab segments, ≤80 total. Declared, never path-derived —
// a moved file must not dangle every reference to it.
export function isDocumentId(value: string): boolean {
  if (value.length === 0 || value.length > 80) return false;
  const segments = value.split('.');
  if (segments.length > 4) return false;
  return segments.every((segment) => segment.length > 0 && isKebabCase(segment));
}

const documentIdSchema = z
  .string()
  .refine(isDocumentId, 'id must be 1-4 dot-joined kebab-case segments, at most 80 chars');

// The frontmatter every authored `_rogo/**/*.md` document carries.
export const documentFrontmatterSchema = z.object({
  // ── identity ──
  id: documentIdSchema,
  title: z.string().min(1).max(120),
  // With `title`, all a `reference`-tier consumer sees. Capped so it stays a
  // routing key, not a summary.
  description: z.string().min(1).max(200),
  kind: documentKindSchema,
  // `draft` delivers but is forced to `info` severity — the safe bootstrap.
  status: documentStatusSchema.default('draft'),

  // ── subject ──
  // What it is ABOUT — closed vocabulary (platform baseline + rogo.yaml).
  concerns: z.array(z.string().min(1).max(64)).min(1),

  // ── routing ──
  // WHO reads it and what they must do with it: activity type or role →
  // prose instruction, rendered verbatim into that activity's prompt.
  activities: z
    .record(z.string().min(1).max(64), z.string().min(1).max(500))
    .refine((map) => Object.keys(map).length > 0, 'activities needs at least one key'),
  // Evaluated last, always wins.
  excludeActivities: z.array(z.string().min(1).max(64)).default([]),
  // Ids from the compiled area index; ancestors expand. [] = repo-wide.
  functionalAreas: z.array(z.string().min(1).max(64)).default([]),
  // Literal directory prefixes for v1 (no glob matcher exists in the repo;
  // `read_scope` set the idiom). Exclude always wins.
  paths: z.array(z.string().min(1).max(300)).default([]),
  excludePaths: z.array(z.string().min(1).max(300)).default([]),
  requestKinds: z.array(requestKindSchema).default([]),
  // Binds only where the area map declares that process floor.
  minRigor: z.enum(['minimal', 'full']).optional(),

  // ── force ──
  // Default advisory, so a fresh catalog cannot wedge a repo.
  severity: documentSeveritySchema.default('advisory'),
  // RFC 2119 strength — `kind: rule` only; modality is a field, not prose.
  modality: documentModalitySchema.optional(),
  // What a conformance row must produce; meaningful only when blocking.
  evidence: documentEvidenceSchema.default('cite_file'),
  // Every item is answered in the work itself, not by code that already exists
  // (in-session-doer-validation Q1): a design or a plan says the answer, so its
  // `holds` cites its own rendered document — a design section, a plan step. An
  // item tagged `[in-code]` is answered by existing code, as without the field.
  // Read for the designer and the planner only (`activities` keys `designer`,
  // `planner`); a coder's changed file cannot show "nothing". Absent = false.
  answeredInWork: z.boolean().optional(),
  // The obligation level of every item that carries no level tag of its own — a rule's
  // statement, an empty list's `#1` — in place of the one severity and modality give
  // (verified-review-cycle 4.5): `judgement` (blocks only through a finding with a checkable
  // `toHold`; each obligation states its `To hold:` condition) or `non-blocking` (answered,
  // never blocks). A draft's items stay guidelines. Absent: severity and modality decide.
  level: z.enum(DOCUMENT_LEVELS).optional(),

  // ── delivery ──
  delivery: documentDeliverySchema.default('inline'),

  // ── reviewer aid ──
  remedy: z.string().max(300).optional(),
  // The exact sentence the gate emits when this document denies.
  denyHint: z.string().max(300).optional(),
  examples: z
    .object({
      good: z.array(z.string().max(300)).max(5).default([]),
      bad: z.array(z.string().max(300)).max(5).default([]),
    })
    .optional(),
  check: z
    .object({
      runner: z.enum(['allowlisted_script', 'path_exists', 'glob_absent']),
      // Must name an operator-allowlisted key in
      // `repository.settings.verification.scripts` (`{ <key>: { command, timeoutMs?, install? } }`)
      // — never resolved from the repo. Run inside the developer's session; a key that is not
      // allowlisted is not checked (in-session-doer-validation 3.2).
      script: z.string().max(120).optional(),
      // `path_exists` / `glob_absent`: one `.gitignore`-style line matched against the work's
      // files at submit (in-session-doer-validation 3.1).
      pattern: z.string().max(300).optional(),
    })
    .optional(),

  // ── base set ──
  // The base slot this document fills (`BASE_SLOTS`): `structure`, `quality-goals`,
  // `design-principles`, `constraints`, or `crosscutting/<concern>`. Absent: none.
  base: baseFieldSchema.optional(),
  // The repo path of the explanation this document's rules are extracted from (a `_docs` file),
  // existence-checked by the lint. Required on a base document whose slot has an explanation; on a
  // `deprecated` reference retired in favour of a `_docs` file, where its content went.
  explainedIn: z.string().min(1).max(300).optional(),

  // ── lineage ──
  replaces: z.array(documentIdSchema).default([]),
  supersededBy: documentIdSchema.nullable().default(null),
  owner: z.string().max(120).optional(),
  authority: z.string().max(200).optional(),
});
export type DocumentFrontmatter = z.infer<typeof documentFrontmatterSchema>;

// One `## `-headed body section, in authored order. Read by heading, not
// position — a writer may reorder sections or add their own.
export const documentSectionSchema = z.object({
  heading: z.string(),
  content: z.string(),
});
export type DocumentSection = z.infer<typeof documentSectionSchema>;

// A compiled document: frontmatter plus what the compiler adds. Never
// authored.
export const compiledDocumentSchema = documentFrontmatterSchema.extend({
  // Repo-root-relative path of the file this document was read from.
  sourceFile: z.string(),
  // Full body below the frontmatter fence, trimmed — what `inline` delivers.
  body: z.string(),
  bodySections: z.array(documentSectionSchema),
  // The binding text per `kind` (rule: Statement; architecture: Summary +
  // Constraints; standard: Summary + Conventions; checklist: Items;
  // reference: never binding, empty).
  statement: z.string(),
  // sha256(`id|statement|severity|modality`).slice(0, 8) — the bytes author
  // and reviewer are scored against. Never rendered into a prompt.
  digest: z.string().length(8),
});
export type CompiledDocument = z.infer<typeof compiledDocumentSchema>;

// Bad YAML, schema violations and duplicate ids become warnings, never
// throws — one malformed document must not take an activity down. Vocabulary
// and cross-reference violations are the LINT's errors, not the compiler's.
export const documentIndexSchema = z.object({
  documents: z.array(compiledDocumentSchema),
  warnings: z.array(z.string()),
});
export type DocumentIndex = z.infer<typeof documentIndexSchema>;

// How a doer answers one obligation (design-review-convergence 7.3, 7.11).
export const OBLIGATION_ANSWER_STATUSES = ['holds', 'not_applicable', 'not_followed'] as const;

// The most a doer's `judgeReply` said (developer-loop-speed-and-judge-convergence 1.3), the
// retired obligation judge's (verified-review-cycle 11.4): the ceiling a stored reply is read and
// shown to.
export const JUDGE_REPLY_MAX_CHARS = 2000;

// The most further citations one answer may give beside its `locator`
// (developer-loop-speed-and-judge-convergence 3.3).
export const OBLIGATION_ANSWER_MAX_LOCATORS = 4;

/**
 * Every citation of one answer, in order: its `locator`, then each of its `locators` — trimmed,
 * empty ones and repeats left out. `[]` when it cites nothing. An answer with `locator` alone
 * reads `[locator]`, as before `locators` existed.
 */
export function answerLocatorsOf(answer: {
  readonly locator?: string | null | undefined;
  readonly locators?: readonly string[] | null | undefined;
}): string[] {
  const all: string[] = [];
  for (const raw of [answer.locator, ...(answer.locators ?? [])]) {
    const locator = typeof raw === 'string' ? raw.trim() : '';
    if (locator !== '' && !all.includes(locator)) all.push(locator);
  }
  return all;
}

/**
 * The citations an answer gives beyond its `locator`: `answerLocatorsOf` less the locator itself.
 * `[]` for an answer with `locator` alone.
 */
export function furtherLocatorsOf(answer: {
  readonly locator?: string | null | undefined;
  readonly locators?: readonly string[] | null | undefined;
}): string[] {
  const first = typeof answer.locator === 'string' ? answer.locator.trim() : '';
  return answerLocatorsOf(answer).filter((locator) => locator !== first);
}

// One answer to one obligation of a document (design-review-convergence 7.3): by its number on
// the ledger, its status, its locator(s) or reason. The doer's reply to the independent judge's
// call on it (`judgeReply`) went with the judge (verified-review-cycle 11.4): no tool offers it,
// and an answer stored with one parses — the key is dropped on read, as any key the schema does
// not name — while a reader of stored payloads that shows it reads it with
// `storedObligationAnswerSchema`.
export const obligationAnswerSchema = z.object({
  n: z.number().int().min(1),
  status: z
    .enum(OBLIGATION_ANSWER_STATUSES)
    .describe(
      "holds: the obligation is met — give the locator the document's evidence kind asks " +
        'for. not_applicable: it does not apply to this change — say why in reason. ' +
        'not_followed: a `judgement`, `explain` or `non-blocking` obligation deliberately not ' +
        'followed — say why in reason; never allowed on a `must` obligation (waive the ' +
        'document instead).',
    ),
  locator: z.string().max(500).optional(),
  // Further citations of the same answer (developer-loop-speed-and-judge-convergence 3.3):
  // each is checked like `locator`, and the independent check reads them all together.
  // `locator` stays the one the gate requires; an item without `locators` reads as before.
  locators: z
    .array(z.string().max(500))
    .max(OBLIGATION_ANSWER_MAX_LOCATORS)
    .optional()
    .describe(
      'Optional: up to 4 further locators for this same answer, each of the evidence kind ' +
        '`locator` takes, when the proof spans places — e.g. the function and the call ' +
        'that wires it, or the code and its test. Each is checked like `locator`, and the ' +
        'independent check reads them together with it. `locator` is still required.',
    ),
  reason: z.string().max(500).optional(),
});

// An answer as STORED: with the reply a doer gave the retired judge (in-session-doer-validation
// 5.4), kept so a payload written before 11.4 reads back whole. Never in a tool's schema.
export const storedObligationAnswerSchema = obligationAnswerSchema.extend({
  judgeReply: z.string().max(JUDGE_REPLY_MAX_CHARS).optional(),
});
export type StoredObligationAnswer = z.infer<typeof storedObligationAnswerSchema>;

const ITEMS_DESCRIPTION =
  'One answer per `must` and `explain` obligation of this document, by its number n ' +
  '(the `#n` of its id). Owed when status is holds; waived and not_applicable cover them.';

// One conformance row — the submitter's disposition on one delivered
// document (doc-catalog Phase 5). The gate demands a row per BLOCKING
// document; the schema stays permissive so stored payloads from CRs that
// predate the catalog still parse.
export const documentConformanceSchema = z.object({
  documentId: z.string().min(1).max(80),
  status: z.enum(['holds', 'not_applicable', 'waived']),
  // Where the proof lives, per the document's `evidence` field: a repo path
  // (`cite_file`), `path — test name` (`name_test`), or `path:line — quoted text`
  // (`quote_line`). Required by the GATE when status is `holds` and the
  // document demands evidence.
  locator: z
    .string()
    .max(500)
    .optional()
    .describe(
      "Exactly ONE locator, per the document's evidence kind: a single repo-root-relative " +
        'path, `path:line` or `path#Heading` for one section of a document (`cite_file`), one ' +
        '`path — test name`: the test file and the exact title of its `it` / `test` ' +
        '(`name_test`), or one `path:line — quoted text` (`quote_line`). Never two paths, never ' +
        'a path plus a remark.',
    ),
  // Why it does not apply / context for a waiver.
  reason: z.string().max(500).optional(),
  // For `waived`: the ACCEPTED decision in `_rogo/decisions/` permitting the
  // deviation. The gate validates it against the store.
  decisionId: z.string().max(200).optional(),
  // The answer per obligation (design-review-convergence 7.3): one entry per `must` / `explain`
  // obligation of this document on the ledger, by its number (`<documentId>#<n>`). Owed when the
  // row says `holds`; a `waived` or `not_applicable` row covers its items. Optional so payloads
  // stored before the ledger still parse; the gate demands it.
  items: z.array(obligationAnswerSchema).optional().describe(ITEMS_DESCRIPTION),
});
export type DocumentConformance = z.infer<typeof documentConformanceSchema>;
export type ObligationAnswer = NonNullable<DocumentConformance['items']>[number];

// ── Table answers, as stored (verified-review-cycle 4.2, retired by design-levels-adoption 6.2) ──
//
// A document item once asked for its answer as a table (`Answer: table — <columns>`), and the
// detailed design answered such an item `holds` with `rows`, one per case, each row one cell per
// declared column. No item asks for one now — an obligation is one fact a check decides or one
// yes/no question, and the document lint refuses a table item — so no doer's tool takes `rows`. A
// detail stored before still carries them: what follows reads them back, and `answerRowsOf` keeps
// them in its answers' digests, so a confirm made on one does not lapse for being read again.

// The most rows one table answer gave, the most cells a row held, the most a cell said.
export const TABLE_ROWS_MAX = 40;
export const TABLE_CELLS_MAX = 12;
export const TABLE_CELL_MAX_CHARS = 500;

// One cell: the column it filled, by the name the item declared it under, and what it said.
export const tableCellSchema = z.object({
  column: z.string().min(1).max(64),
  value: z.string().max(TABLE_CELL_MAX_CHARS),
});
export type TableCell = z.infer<typeof tableCellSchema>;

// One row: a cell per column the item declared.
export const tableRowSchema = z.array(tableCellSchema).min(1).max(TABLE_CELLS_MAX);
export type TableRow = z.infer<typeof tableRowSchema>;

// A table item's rows on an answer, never asked for: what a detailed design delivered before 6.2
// carries, and what a revise of it carries from its base through the merge.
const tableRowsShape = {
  rows: z.array(tableRowSchema).max(TABLE_ROWS_MAX).optional(),
};

// A conformance row as a detailed design's submit is read (design-levels-adoption 6.6): plain
// answers, each still taking the `rows` a revise of a detail delivered before carries from its
// base — so the revise is accepted with them, not stripped of them. No tool advertises them.
export const carriedTableDocumentConformanceSchema = documentConformanceSchema.extend({
  items: z
    .array(obligationAnswerSchema.extend(tableRowsShape))
    .optional()
    .describe(ITEMS_DESCRIPTION),
});

// A conformance row as a detailed design stored it (verified-review-cycle 3.6, 4.2): a reply to the
// retired judge and a table item's rows on its answers, so a detail stored before reads back whole.
// Never in a tool's schema.
export const storedTableDocumentConformanceSchema = documentConformanceSchema.extend({
  items: z
    .array(storedObligationAnswerSchema.extend(tableRowsShape))
    .optional()
    .describe(ITEMS_DESCRIPTION),
});

/**
 * The table rows a stored answer gives (`rows`, on an answer a detailed design stored before 6.2),
 * each row's cells as given; undefined when it gives none — every answer since, and every other
 * doer's. Read loosely: a cell that is not `{ column, value }` strings is left out.
 */
export function answerRowsOf(answer: object): TableRow[] | undefined {
  const rows: unknown = (answer as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return undefined;
  return rows.map((row: unknown) =>
    Array.isArray(row)
      ? row.flatMap((cell: unknown) => {
          const parsed = tableCellSchema.safeParse(cell);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
  );
}

// How long an attestation's reason may be — a confirm's and a dispute's alike: a sentence or two
// saying what the reviewer checked, not an essay (in-session-doer-validation 6.1).
export const ATTESTATION_REASON_MAX_CHARS = 500;

// A reviewer's attestation of ONE producer conformance row (audit-pipeline
// Phase 7) — the fourth ledger column. The producer claimed; the reviewer,
// who was shown that claim under the prior outputs, says whether it holds.
// The gate is exhaustive over the producer's BLOCKING rows and re-checks a
// `holds` locator against the review-time worktree, so a stale citation is
// a corrective deny, never a silent pass. An agent's `confirmed` carries its own evidence
// (in-session-doer-validation 6.1): always a reason, and on a producer's `holds` a locator of
// where the reviewer looked, checked like a doer's. The GATE demands both
// (`attestation-rule.ts`); the fields stay optional so attestations stored before still parse.
export const upstreamConformanceSchema = z.object({
  documentId: z.string().min(1).max(80),
  // The obligation this row attests (design-review-convergence 7.4): `<documentId>#<n>`, copied
  // from the producer's list. A producer that stamped a ledger is attested per obligation, never
  // per document. Optional so attestations stored before the ledger still parse.
  obligationId: z
    .string()
    .min(3)
    .max(90)
    .optional()
    .describe(
      "The obligation id from the producer's list (`<documentId>#<n>`), exactly as listed. " +
        'documentId is the part before `#`.',
    ),
  // The producer activity whose row this attests (`solution_architect`,
  // `release_planner`, …) — the key under which its output was shown to you; one phase of a
  // phase-scoped producer is keyed `developer@phase-<n>` (design-review-convergence 7.6).
  activityType: z.string().min(1).max(64),
  assessment: z
    .enum(['confirmed', 'disputed'])
    .describe(
      "confirmed: you checked the producer's answer to this obligation and it holds as " +
        'stated — give your reason, and on a `holds` your locator. disputed: it does not; say ' +
        'why in `reason`. A disputed `must` sends the work back; a disputed `explain` needs ' +
        'your conditional verdict (or a send-back where there is none); with nothing disputed ' +
        'the verdict approves.',
    ),
  reason: z
    .string()
    .max(ATTESTATION_REASON_MAX_CHARS)
    .optional()
    .describe(
      'Always given. On a confirmed: what you checked — on a producer `holds`, what the ' +
        'location shows that meets the obligation; on a `not_applicable`, why the obligation ' +
        'does not apply to this change; on a `waived`, the accepted decision it rests on and ' +
        'that it covers this. On a disputed: what does not hold. One or two sentences, at ' +
        `most ${String(ATTESTATION_REASON_MAX_CHARS)} characters.`,
    ),
  // Where the reviewer looked (in-session-doer-validation 6.1): owed on a confirmed `holds`,
  // checked like the doer's locator — the path exists, the line is in range, the quote is there.
  locator: z
    .string()
    .max(500)
    .optional()
    .describe(
      'On a confirmed answer the producer gave as `holds`: where you looked, ONE locator of ' +
        "the obligation's evidence kind — `path`, `path:line` or `path#Heading` (`cite_file`), " +
        '`path — test name` (`name_test`), or `path:line — quoted text` (`quote_line`). The ' +
        "producer's own locator is fine when that is where you checked; it is re-checked " +
        'against the worktree now. Omit it on a `not_applicable` or `waived` answer.',
    ),
});
export type UpstreamConformance = z.infer<typeof upstreamConformanceSchema>;

export const UPSTREAM_CONFORMANCE_DESCRIPTION =
  "One row per `must` and `explain` obligation on each producer's list (shown under " +
  '"Obligations you attest", keyed by the producer\'s activity type): obligationId, its ' +
  'documentId, the producer activityType, confirmed or disputed, and always a reason. A ' +
  "confirm says what you checked, and on the producer's `holds` gives your locator — where " +
  'you looked; a dispute says what does not hold. No more, no fewer. A producer with no list ' +
  'is attested per BLOCKING `documentConformance` row instead (documentId, no obligationId).';

// How strictly the lint holds a repo to the base set: `warn` reports a missing slot or `_docs`
// file and passes (a repo onboarding gradually is told, not blocked); `required` fails on one.
export const BASE_SET_LEVELS = ['warn', 'required'] as const;
export type BaseSetLevel = (typeof BASE_SET_LEVELS)[number];

export const DEFAULT_DOCS_ROOT = '_docs/architecture';

export const documentsConfigSchema = z.object({
  // Where the base set's explanations live, repo-root-relative.
  docsRoot: z.string().min(1).max(300).default(DEFAULT_DOCS_ROOT),
  baseSet: z.enum(BASE_SET_LEVELS).default('warn'),
});
export type DocumentsConfig = z.infer<typeof documentsConfigSchema>;

export const DEFAULT_DOCUMENTS_CONFIG: DocumentsConfig = documentsConfigSchema.parse({});

// `_rogo/rogo.yaml` — repo-level additions to the closed vocabularies, and the base-set settings.
export const rogoConfigSchema = z.object({
  schemaVersion: z.literal(1),
  concerns: z
    .array(z.string().min(1).max(64).refine(isKebabCase, 'concerns must be kebab-case'))
    .default([]),
  documents: documentsConfigSchema.prefault({}),
});
export type RogoConfig = z.infer<typeof rogoConfigSchema>;
