// The doer/reviewer baseline's real records, for the web readers' specs
// (plan-review-on-the-shared-doer-reviewer-base 0.4). The records were captured from the copy of
// prod into the api's fixtures (`apps/api/test/fixtures/behaviour-baseline/doer-reviewer/records/`,
// its README); they are read from disk here, never imported across apps. Each record as the CR
// page's snapshot carries it, each CR as a snapshot of its captured records under the workflow
// definition it ran, and the compare-or-record helper that pins a web reader's answer beside the
// api's pins (`doer-reviewer/pinned/web/`) — re-recorded with UPDATE_BEHAVIOUR_BASELINE=1, as the
// api's are.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect } from 'vitest';

import { changeRequest, definition, phase, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import type {
  ActivityRecordRow,
  ChangeRequestRow,
  CrSnapshot,
  PhaseRow,
  WorkflowStepRow,
} from '../../../lib/snapshotTypes';

const DOER_REVIEWER = path.resolve(
  import.meta.dirname,
  '../../../../../../api/test/fixtures/behaviour-baseline/doer-reviewer',
);
const RECORDS = path.join(DOER_REVIEWER, 'records');
const UPDATE = process.env['UPDATE_BEHAVIOUR_BASELINE'] === '1';

type Json = Record<string, unknown>;

function readJson(file: string): Json {
  return JSON.parse(readFileSync(file, 'utf8')) as Json;
}

export interface CapturedWebCr {
  crNumber: number;
  snapshot: CrSnapshot;
  // Every record, by its captured name (`design_review_l1.c1`), in creation order.
  records: { name: string; record: ActivityRecordRow }[];
}

function recordRow(raw: Json): ActivityRecordRow {
  return {
    id: raw['id'] as string,
    changeRequestId: raw['changeRequestId'] as string,
    phaseId: (raw['phaseId'] as string | null) ?? null,
    activityType: raw['activityType'] as string,
    agentId: (raw['agentId'] as string | null) ?? null,
    status: raw['status'] as string,
    attemptNumber: raw['attemptNumber'] as number,
    inputData: (raw['inputData'] as Json | null) ?? null,
    outputData: (raw['outputData'] as Json | null) ?? null,
    errorMessage: (raw['errorMessage'] as string | null) ?? null,
    deliveryError: (raw['deliveryError'] as string | null) ?? null,
    deliveredSha: (raw['deliveredSha'] as string | null) ?? null,
    submitRejections:
      (raw['submitRejections'] as ActivityRecordRow['submitRejections'] | undefined) ?? null,
    lastRejection: (raw['lastRejection'] as string | null) ?? null,
    submitAttempts: (raw['submitAttempts'] as number | null) ?? null,
    startedAt: (raw['startedAt'] as string | null) ?? null,
    completedAt: (raw['completedAt'] as string | null) ?? null,
  };
}

function stepsOf(definitionRow: unknown): WorkflowStepRow[] {
  const steps = (definitionRow as { steps?: unknown } | null)?.steps;
  return Array.isArray(steps) ? (steps as WorkflowStepRow[]) : [];
}

let cached: CapturedWebCr[] | null = null;

/** Every captured CR as the CR page's snapshot of it. */
export function capturedWebCrs(): CapturedWebCr[] {
  if (cached !== null) return cached;
  const index = readJson(path.join(RECORDS, 'index.json')) as {
    crs: { crNumber: number; records: { file: string }[] }[];
  };
  cached = index.crs.map((entry) => {
    const dir = path.join(RECORDS, `cr-${String(entry.crNumber)}`);
    const meta = readJson(path.join(dir, 'cr.json'));
    const cr = meta['changeRequest'] as Json;
    const records = entry.records.map(({ file }) => ({
      name: file.slice(0, -'.json'.length),
      record: recordRow(readJson(path.join(dir, file))),
    }));
    const crId = cr['id'] as string;
    const rows = records.map(({ record }) => record);
    const defined = cr['definitionSnapshot'] as { cr?: unknown; phase?: unknown } | null;
    const phases = (meta['phases'] as Json[]).map((row) => ({
      phase: phase({
        id: row['id'] as string,
        changeRequestId: crId,
        phaseNumber: row['phaseNumber'] as number,
        phaseName: row['phaseName'] as string,
        status: row['status'] as PhaseRow['status'],
      }),
      activityRecords: rows.filter((record) => record.phaseId === row['id']),
    }));
    const phaseDefinition = definition(stepsOf(defined?.phase));
    return {
      crNumber: entry.crNumber,
      records,
      snapshot: snapshot({
        changeRequest: changeRequest({
          id: crId,
          crNumber: entry.crNumber,
          title: cr['title'] as string,
          status: cr['status'] as ChangeRequestRow['status'],
          kind: (cr['kind'] as string | null) ?? null,
        }),
        workflowDefinition: definition(stepsOf(defined?.cr)),
        phaseWorkflowDefinition: { ...phaseDefinition, kind: 'phase' },
        phases,
        crActivityRecords: rows.filter((record) => record.phaseId === null),
      }),
    };
  });
  return cached;
}

/**
 * A web reader's answer against the committed file under `doer-reviewer/pinned/web/`, or recorded
 * over it under UPDATE_BEHAVIOUR_BASELINE=1. Compared by value, as the api's `pinned.ts` compares.
 */
export function pinnedWebJson(relPath: string, value: unknown): void {
  const file = path.join(DOER_REVIEWER, 'pinned', 'web', relPath);
  const actual = `${JSON.stringify(value, null, 2)}\n`;
  if (UPDATE) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  expect(
    existsSync(file),
    `${relPath} is not recorded — UPDATE_BEHAVIOUR_BASELINE=1 records it (behaviour-baseline/README.md)`,
  ).toBe(true);
  expect(JSON.parse(actual), relPath).toEqual(JSON.parse(readFileSync(file, 'utf8')));
}

/**
 * A reader's answer as a pinned file holds it: a Map as its entries' object (string keys) or
 * pairs, a Set as its values, `undefined` left out.
 */
export function plain(value: unknown): unknown {
  if (value instanceof Map) {
    const entries = [...value.entries()];
    return entries.every(([key]) => typeof key === 'string')
      ? Object.fromEntries(entries.map(([key, item]) => [key, plain(item)]))
      : entries.map(([key, item]) => [plain(key), plain(item)]);
  }
  if (value instanceof Set) return [...value].map((item) => plain(item));
  if (Array.isArray(value)) return value.map((item) => plain(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) =>
        item === undefined ? [] : [[key, plain(item)]],
      ),
    );
  }
  return value;
}
