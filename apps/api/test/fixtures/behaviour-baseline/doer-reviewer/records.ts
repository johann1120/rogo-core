// The doer/reviewer baseline's real records (plan-review-on-the-shared-doer-reviewer-base, 0.4):
// the rows `scripts/capture-doer-reviewer-baseline.ts` captured from the copy of prod into
// `records/cr-<n>/`, read back as the readers are handed them. `records/index.json` lists them;
// `README.md` (one folder up) says how they were captured and scrubbed.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from this folder */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DOER_REVIEWER_DIR = path.dirname(fileURLToPath(import.meta.url));
const RECORDS_DIR = path.join(DOER_REVIEWER_DIR, 'records');

type Json = Record<string, unknown>;

/** One captured `activity_records` row, by its Prisma field names, and the file it came from. */
export interface CapturedRecord {
  // `<activityType>.[p<phase>-]c<cycle>[-<seat>][-<status>]`, the file name without `.json`.
  name: string;
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  agentId: string | null;
  status: string;
  attemptNumber: number;
  maxAttempts: number;
  inputData: Json | null;
  outputData: Json | null;
  errorMessage: string | null;
  correlationId: string | null;
  deliveredSha: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  submitAttempts: number | null;
  lastRejection: string | null;
  sessionPath: string | null;
  submitRejections: unknown[] | null;
  headAtStart: string | null;
  timing: Json | null;
  caps: Json | null;
  trigger: Json | null;
  documentsDelivered: Json | null;
  deploySha: string | null;
  taskQueue: string | null;
  captureReadyAt: string | null;
  deliveryError: string | null;
  failureClass: Json | null;
  errorDetail: Json | null;
  reviewThreads: unknown[] | null;
  roundId: string | null;
  runId: string | null;
  seatKey: string | null;
  seatKind: string | null;
}

export interface CapturedPhase {
  id: string;
  phaseNumber: number;
  phaseName: string;
  status: string;
  generation: number;
  supersededAt: string | null;
}

export interface CapturedCr {
  crNumber: number;
  why: string;
  changeRequest: {
    id: string;
    crNumber: number;
    title: string;
    status: string;
    kind: string | null;
    assuranceLevelPin: number | null;
    // The workflow definition the CR ran (`change_requests.definition_snapshot`): `cr` and `phase`.
    definitionSnapshot: { cr: Json; phase: Json } | null;
  };
  phases: CapturedPhase[];
  runs: { id: string; number: number; reason: string }[];
  // `maxBudgetUsd`: a decimal, as Postgres' JSON writes it (a number, or a string).
  agents: Record<string, { taskBudgetTokens: number | null; maxBudgetUsd: number | string | null }>;
  // In the order they were created.
  records: CapturedRecord[];
}

interface Index {
  crs: { crNumber: number; why: string; records: { file: string; id: string }[] }[];
}

function readJson(file: string): Json {
  return JSON.parse(readFileSync(file, 'utf8')) as Json;
}

let cached: CapturedCr[] | null = null;

/** Every captured CR, in the index's order, each with its records in creation order. */
export function capturedCrs(): CapturedCr[] {
  if (cached !== null) return cached;
  const index = readJson(path.join(RECORDS_DIR, 'index.json')) as unknown as Index;
  cached = index.crs.map((entry) => {
    const dir = path.join(RECORDS_DIR, `cr-${String(entry.crNumber)}`);
    const meta = readJson(path.join(dir, 'cr.json'));
    const records = entry.records.map(
      ({ file }) =>
        ({
          name: file.slice(0, -'.json'.length),
          ...readJson(path.join(dir, file)),
        }) as unknown as CapturedRecord,
    );
    return {
      crNumber: entry.crNumber,
      why: entry.why,
      changeRequest: meta['changeRequest'] as CapturedCr['changeRequest'],
      phases: meta['phases'] as CapturedPhase[],
      runs: meta['runs'] as CapturedCr['runs'],
      agents: meta['agents'] as CapturedCr['agents'],
      records,
    };
  });
  return cached;
}

/** One captured CR by its number. */
export function capturedCr(crNumber: number): CapturedCr {
  const cr = capturedCrs().find((candidate) => candidate.crNumber === crNumber);
  if (cr === undefined) throw new Error(`CR-${String(crNumber)} was not captured`);
  return cr;
}

/** One captured record by its CR and name (`design_review_l1.c1`). */
export function capturedRecord(crNumber: number, name: string): CapturedRecord {
  const record = capturedCr(crNumber).records.find((candidate) => candidate.name === name);
  if (record === undefined) throw new Error(`CR-${String(crNumber)} has no record ${name}`);
  return record;
}

/** Every captured record, `cr-<n>/<name>` beside it. */
export function everyCapturedRecord(): { key: string; cr: CapturedCr; record: CapturedRecord }[] {
  return capturedCrs().flatMap((cr) =>
    cr.records.map((record) => ({ key: `cr-${String(cr.crNumber)}/${record.name}`, cr, record })),
  );
}
