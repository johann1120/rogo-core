// cr:test seeds — the on-disk manifest (`seed.json`) and record file
// (`db.json`) shapes. Validated on every read: a seed written by an older
// harness is refused, never guessed at.

import { crProgressStateSchema, crStateSchema, progressOfState } from '@rogo/api-schemas';
import { z } from 'zod';

// 2: the repository is keyed by NAME, not by its row id — a dev-DB reset
// remints every uuid, which silently orphaned every v1 seed.
// 4: the CR's own records (redos, step-ins, comments, merge conflicts, decision actions, the
// functional area list) live in the CR store document (one-cr-store 6.3, 6.4). A seed captured
// before reads as an unreadable manifest — hard-stale — and is captured again.
export const SEED_MANIFEST_VERSION = 4;

const jsonRecord = z.record(z.string(), z.unknown());

export const seedPriorResultSchema = z.object({
  stepIndex: z.number().int().nonnegative(),
  activityType: z.string().nullable(),
  outputData: jsonRecord.nullable(),
});
export type SeedPriorResult = z.infer<typeof seedPriorResultSchema>;

export const seedFingerprintsSchema = z.object({
  // hashDefinitions() of the full cr+phase definition at capture.
  definition: z.string(),
  // sha256 of the scenario file, raw (before `{stamp}` substitution).
  scenario: z.string(),
  // sha256 over the source every contract activity shares.
  shared: z.string(),
  // Per activity type the seed contains: its prompt and its contract folder.
  perActivity: z.record(z.string(), z.object({ prompt: z.string(), contract: z.string() })),
  target: z.object({
    // sha256 over `_rogo/**` of the target repo at the seed's base sha.
    codeMap: z.string(),
  }),
});
export type SeedFingerprints = z.infer<typeof seedFingerprintsSchema>;

export const seedExecutionSchema = z.record(
  z.string(),
  z.object({
    agentId: z.string().nullable(),
    harness: z.string().nullable(),
    model: z.string().nullable(),
  }),
);
export type SeedExecution = z.infer<typeof seedExecutionSchema>;

export const seedQualityCheckSchema = z.object({
  name: z.string(),
  pass: z.boolean(),
  detail: z.string(),
});
export type SeedQualityCheck = z.infer<typeof seedQualityCheckSchema>;

export const seedJudgementSchema = z.object({
  model: z.string(),
  verdict: z.enum(['accept', 'reject']),
  reasons: z.array(z.string()),
});
export type SeedJudgement = z.infer<typeof seedJudgementSchema>;

export const seedManifestSchema = z.object({
  version: z.literal(SEED_MANIFEST_VERSION),
  // The target repository the scenario belongs to (scenarios/<repo>/…).
  repo: z.string().min(1),
  scenario: z.string().min(1),
  step: z.string().min(1),
  boundaryStepIndex: z.number().int().nonnegative(),
  stamp: z.string().min(1),
  capturedAt: z.string(),
  capturedFrom: z.object({
    crId: z.string(),
    crNumber: z.number().int(),
    slug: z.string(),
    title: z.string(),
  }),
  repository: z.object({
    // The registered repository's name (`rogo-mvp-test`) — stable across a
    // dev-DB reset, and the same string the scenario folder uses.
    name: z.string(),
    repoUrl: z.string(),
    targetBranch: z.string(),
    baseSha: z.string(),
  }),
  tip: z.object({ sha: z.string(), source: z.enum(['deliveredSha', 'head']) }),
  assurance: z.object({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
    depth: z.string().nullable(),
  }),
  fingerprints: seedFingerprintsSchema,
  execution: seedExecutionSchema,
  quality: z.object({
    checks: z.array(seedQualityCheckSchema),
    judge: seedJudgementSchema,
  }),
  rogo: z.object({
    headSha: z.string().nullable(),
    dirty: z.boolean().nullable(),
    migration: z.string().nullable(),
  }),
});
export type SeedManifest = z.infer<typeof seedManifestSchema>;

// Where a record sat in its run history (_plans/activity-data-model.md 3.6): its run and round
// (ids of the seed's own `runHistory` rows) and its seat. Absent on a seed captured before run
// history, and on a record the source never placed (the intake, a record from before run history).
export const seedPlacementSchema = z.object({
  runId: z.string().min(1),
  roundId: z.string().min(1),
  seatKind: z.enum(['single', 'panel_member', 'panel_consolidator']),
  seatKey: z.string().min(1),
});
export type SeedPlacement = z.infer<typeof seedPlacementSchema>;

const placementSourceSchema = z.enum(['workflow', 'inferred', 'backfill']);

// The source CR's runs, run steps and step rounds the seed's records sit in — and the ancestors of
// those rounds — with the source's ids, numbers, nesting and round facts. Instantiation recreates
// them under new ids for the new CR. Timestamps are ISO strings.
export const seedRunHistorySchema = z.object({
  // The source's current run at capture; the new CR's current run.
  currentRunId: z.string().nullable(),
  runs: z.array(
    z.object({
      id: z.string().min(1),
      number: z.number().int().positive(),
      reason: z.enum(['start', 'restart']),
      startedAt: z.string(),
      startedBy: z.string().nullable(),
      endedAt: z.string().nullable(),
      endReason: z.enum(['restarted', 'stranded_reset']).nullable(),
      source: placementSourceSchema,
    }),
  ),
  steps: z.array(
    z.object({
      id: z.string().min(1),
      runId: z.string().min(1),
      parentRoundId: z.string().nullable(),
      stepKey: z.string().min(1),
      phaseNumber: z.number().int().positive().nullable(),
      stepIndex: z.number().int(),
      kind: z.enum(['activity', 'gate_cycle', 'child_workflow', 'phase']),
    }),
  ),
  rounds: z.array(
    z.object({
      id: z.string().min(1),
      runStepId: z.string().min(1),
      runId: z.string().min(1),
      number: z.number().int().positive(),
      openedBy: z.enum(['first', 'send_back', 'redo']),
      // The source CR's redo request: kept for the record, never restored (it is the source's).
      redoRequestId: z.string().nullable(),
      gateCycle: z.number().int().nullable(),
      // The source CR's phase row: kept for the record; restored as null, like a record's phase.
      phaseId: z.string().nullable(),
      openedAt: z.string(),
      source: placementSourceSchema,
    }),
  ),
});
export type SeedRunHistory = z.infer<typeof seedRunHistorySchema>;

// One activity record as the seed carries it. Timestamps are ISO strings.
export const seedRecordSchema = z.object({
  id: z.string().min(1),
  stepIndex: z.number().int().nonnegative(),
  activityType: z.string(),
  status: z.string(),
  attemptNumber: z.number().int(),
  inputData: jsonRecord.nullable(),
  outputData: jsonRecord.nullable(),
  errorMessage: z.string().nullable(),
  deliveredSha: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  // Optional: a seed captured before run history carries none (its records are placed by
  // inference at instantiation).
  placement: seedPlacementSchema.optional(),
});
export type SeedRecord = z.infer<typeof seedRecordSchema>;

// A document under the CR docs folder at the tip, path relative to that
// folder (`design/design.md`, `requirements.md`). Never the `steps/` trail —
// that stays in the branch bundle.
export const seedDocumentSchema = z.object({ path: z.string(), content: z.string() });
export type SeedDocument = z.infer<typeof seedDocumentSchema>;

export const seedDbSchema = z.object({
  // The progress at the boundary (one-cr-store 8.4: no record ids — the seeded CR's are read from
  // its placed records). A seed captured before held the snapshot: read as its progress.
  state: z.union([crProgressStateSchema, crStateSchema.transform(progressOfState)]),
  evidence: z.array(z.object({ id: z.string(), kind: z.string(), payload: jsonRecord })),
  records: z.array(seedRecordSchema),
  documents: z.array(seedDocumentSchema),
  documentRevisions: z.array(
    seedDocumentSchema.extend({
      activityRecordId: z.string().nullable(),
      writeIntentId: z.string().nullable().default(null),
    }),
  ),
  // Optional, like each record's `placement`: absent on a seed captured before run history.
  runHistory: seedRunHistorySchema.optional(),
});
export type SeedDb = z.infer<typeof seedDbSchema>;

export interface SeedRef {
  scenario: string;
  step: string;
}

// Where a seed lives: by target repository first. The repository is the
// scenario's `targetRepo`, so a command line only ever says `scenario@step`.
export interface SeedLocation extends SeedRef {
  repo: string;
}

// `scenario@step` — the one way a seed is named on a command line.
export function parseSeedRef(raw: string): SeedRef {
  const m = /^([a-z0-9][a-z0-9-]*)@([a-z0-9_]+)$/i.exec(raw.trim());
  if (!m?.[1] || !m[2]) {
    throw new Error(`"${raw}" is not a seed reference — expected <scenario>@<step>`);
  }
  return { scenario: m[1], step: m[2] };
}

export function seedRefString(ref: SeedRef): string {
  return `${ref.scenario}@${ref.step}`;
}
