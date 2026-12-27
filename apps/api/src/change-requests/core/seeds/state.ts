import type { CrEvidenceRef, CrProgressState } from '@rogo/api-schemas';
import type { ICrControlInputs } from '../ports/CrControlInputs.port.js';
import type { ICrEvidence } from '../ports/CrEvidence.port.js';
import { decodeDesignCorrectionBatch } from '../review-protocol/design-correction-evidence.js';
import { designCorrectionProgressJournal } from '../state/design-correction-progress.js';
import { assertCrState, clearFor, pipelineOf } from '../state/index.js';
import type { SeedRecord } from './manifest.js';

export interface SeedEvidence {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
}
const STORED_KINDS = new Set(['record_bundle', 'failed_list', 'event']);
function references(value: unknown): CrEvidenceRef[] {
  if (Array.isArray(value)) return value.flatMap((item) => references(item));
  if (value === null || typeof value !== 'object') return [];
  const row = value as Record<string, unknown>;
  const own =
    typeof row['kind'] === 'string' &&
    STORED_KINDS.has(row['kind']) &&
    typeof row['id'] === 'string'
      ? [row as unknown as CrEvidenceRef]
      : [];
  return [
    ...own,
    ...Object.entries(row).flatMap(([key, item]) =>
      OPAQUE_FIELDS.has(key) ? [] : references(item),
    ),
  ];
}

// Cut the same checkpoint at the requested boundary; future work is invalidated by the same
// clearing table as a redo. Completed gates keep their counters and exact evidence references.
export function stateAtBoundary(state: CrProgressState, boundary: number): CrProgressState {
  const active: CrProgressState = { ...structuredClone(state), lifecycle: { kind: 'active' } };
  const next = Object.entries(active.steps)
    .filter(([key, step]) => key.startsWith('cr/') && step.stepIndex > boundary)
    .toSorted((a, b) => a[1].stepIndex - b[1].stepIndex)[0];
  if (next === undefined) throw new Error('Seed boundary leaves no step to run');
  const cleared = clearFor(
    active,
    { kind: 'redo', targetStepKey: next[0] },
    pipelineOf(active),
  ).state;
  cleared.control.paused = false;
  cleared.control.pausedSince = null;
  cleared.inputs = [];
  cleared.rejected = [];
  // A seed carries completed evidence, never a live headless execution lease.
  for (const step of Object.values(cleared.steps)) delete step.activeExecutions;
  assertCrState(cleared);
  return cleared;
}

export async function seedEvidenceOf(
  state: CrProgressState,
  store: Pick<ICrEvidence, 'load'>,
): Promise<SeedEvidence[]> {
  const rows = new Map<string, SeedEvidence>();
  async function visit(ref: CrEvidenceRef): Promise<void> {
    const existing = rows.get(ref.id);
    if (existing !== undefined) {
      if (existing.kind !== ref.kind)
        throw new Error('Seed evidence identity has conflicting kinds');
      return;
    }
    const payload = await store.load(state.crId, ref.id);
    rows.set(ref.id, { id: ref.id, kind: ref.kind, payload });
    for (const nested of references(payload)) await visit(nested);
  }
  for (const ref of references(state)) await visit(ref);
  return [...rows.values()];
}

/** Capture the full live journal before the normal boundary clear retires its authority. */
export async function seedSnapshotAtBoundary(
  current: CrProgressState,
  boundary: number,
  store: Pick<ICrEvidence, 'load'>,
  controls?: Pick<ICrControlInputs, 'read'>,
): Promise<{ state: CrProgressState; evidence: SeedEvidence[] }> {
  const source = structuredClone(current);
  const evidence = await seedEvidenceOf(source, store);
  const journal = designCorrectionProgressJournal(source);
  const state = stateAtBoundary(source, boundary);
  if (journal !== null) {
    const id = `seed-boundary-correction-progress:${source.crId}:${String(source.seq)}`;
    if (evidence.some((row) => row.id === id)) throw new Error('Seed journal identity collision');
    evidence.push({ id, kind: 'record_bundle', payload: journal });
    state.designCorrectionHistoryRef = { kind: 'record_bundle', id };
  }
  const retainedControls = new Map<string, Promise<CrEvidenceRef>>();
  async function retainControl(id: string): Promise<CrEvidenceRef> {
    const control = await controls?.read(source.crId, id);
    if (control?.changeRequestId !== source.crId || control.input.id !== id)
      throw new Error(`Seed control provenance missing or foreign: ${id}`);
    const ref: CrEvidenceRef = { kind: 'event', id: `seed-control-history:${id}` };
    if (evidence.some((item) => item.id === ref.id))
      throw new Error('Seed control identity collision');
    evidence.push({
      id: ref.id,
      kind: 'event',
      payload: {
        purpose: 'seed_control_history',
        version: 1,
        sourceCR: source.crId,
        sourceInputId: id,
        sourceControl: structuredClone(control),
      },
    });
    return ref;
  }
  async function historical(value: unknown): Promise<unknown> {
    if (Array.isArray(value)) return Promise.all(value.map((item) => historical(item)));
    if (value === null || typeof value !== 'object') return value;
    const row = value as Record<string, unknown>;
    if (row['kind'] === 'control' && typeof row['id'] === 'string') {
      const existing = retainedControls.get(row['id']);
      const pending = existing ?? retainControl(row['id']);
      retainedControls.set(row['id'], pending);
      const ref = await pending;
      return { ...row, ...ref };
    }
    return Object.fromEntries(
      await Promise.all(
        Object.entries(row).map(async ([key, item]) => [
          key,
          OPAQUE_FIELDS.has(key) ? item : await historical(item),
        ]),
      ),
    );
  }
  const retainedState = (await historical(state)) as CrProgressState;
  for (const row of evidence)
    row.payload = (await historical(row.payload)) as Record<string, unknown>;
  assertCrState(retainedState);
  return { state: retainedState, evidence };
}

const RECORD_FIELDS = new Set([
  'recordId',
  'activityRecordId',
  'deliveryRecordId',
  'recordIds',
  'activityRecordIds',
  'accumulatedRecordIds',
  'reviseRecordIds',
  'memberRecordIds',
  'askedRecordIds',
  'sourceReviewRecordId',
  'hydrateFrom',
  'reviseOfRun',
]);
const OWNER_FIELDS = new Set(['crId', 'changeRequestId', 'correlationId']);
const OPAQUE_FIELDS = new Set(['outputData', 'output', 'reviseOutputs', 'sourceControl']);
const RETIRED_INPUT_FIELDS = new Set([
  'budgetContinuationOwner',
  'hydrateFrom',
  'answerTo',
  'stepInId',
  'stepIn',
  'carryOnRecordId',
]);
function recordReferences(value: unknown, field = ''): string[] {
  if (typeof value === 'string') {
    if (field === 'operationKey') return correctionOperation(value)[3];
    return RECORD_FIELDS.has(field) ? [value] : [];
  }
  if (Array.isArray(value)) return value.flatMap((item) => recordReferences(item, field));
  if (value === null || typeof value !== 'object') return [];
  const row = value as Record<string, unknown>;
  const own = row['kind'] === 'activity_record' && typeof row['id'] === 'string' ? [row['id']] : [];
  return [
    ...own,
    ...Object.entries(row).flatMap(([key, item]) =>
      OPAQUE_FIELDS.has(key) ? [] : recordReferences(item, key),
    ),
  ];
}
function replaceIds(value: unknown, ids: ReadonlyMap<string, string>, field = ''): unknown {
  if (typeof value === 'string') {
    if (field === 'operationKey') {
      const operation = correctionOperation(value);
      return JSON.stringify([
        operation[0],
        operation[1],
        operation[2],
        operation[3].map((id) => mappedRecord(ids, id)),
      ]);
    }
    return RECORD_FIELDS.has(field) || OWNER_FIELDS.has(field) || field === 'referenceId'
      ? (ids.get(value) ?? value)
      : value;
  }
  if (Array.isArray(value)) return value.map((item) => replaceIds(item, ids, field));
  if (value !== null && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    // These immutable digests include their original owner. They remain historical evidence;
    // the new CR receives neither the old execution descriptor nor handoff authorization.
    if (row['purpose'] === 'budget_partial' || row['purpose'] === 'budget_checkpoint') return row;
    const ref =
      typeof row['kind'] === 'string' &&
      (STORED_KINDS.has(row['kind']) || row['kind'] === 'activity_record');
    return Object.fromEntries(
      Object.entries(row).map(([key, item]) => {
        if (OPAQUE_FIELDS.has(key)) return [key, item];
        const field = key === 'id' && ref ? 'referenceId' : key;
        return [key, replaceIds(item, ids, field)];
      }),
    );
  }
  return value;
}

function correctionOperation(value: string): [number, string, number, string[]] {
  const decoded: unknown = JSON.parse(value);
  if (
    !Array.isArray(decoded) ||
    decoded.length !== 4 ||
    !Number.isSafeInteger(decoded[0]) ||
    (decoded[0] as number) < 0 ||
    typeof decoded[1] !== 'string' ||
    decoded[1] === '' ||
    !Number.isSafeInteger(decoded[2]) ||
    (decoded[2] as number) < 0 ||
    !Array.isArray(decoded[3]) ||
    decoded[3].length === 0 ||
    decoded[3].some((id: unknown) => typeof id !== 'string' || id === '')
  )
    throw new Error('Seed correction operation has invalid provenance');
  return decoded as [number, string, number, string[]];
}

function mappedRecord(ids: ReadonlyMap<string, string>, id: string): string {
  const mapped = ids.get(id);
  if (mapped === undefined) throw new Error(`Seed activity record mapping missing: ${id}`);
  return mapped;
}

function assertCorrectionProvenance(payload: Record<string, unknown>): void {
  if (payload['batch'] === undefined) return;
  const batch = decodeDesignCorrectionBatch(payload['batch']);
  const operation = correctionOperation(batch.operationKey);
  if (
    operation[0] !== batch.origin.generation ||
    operation[1] !== batch.origin.gateStepKey ||
    operation[2] !== batch.origin.cycle ||
    batch.entries.some((entry) => !operation[3].includes(entry.sourceReviewRecordId))
  )
    throw new Error('Seed correction operation differs from its historical provenance');
}

/** Historical input references stay exact after every record ID has been allocated. */
export function remapSeedInput(input: {
  inputData: Record<string, unknown> | null;
  oldCrId: string;
  newCrId: string;
  recordIds: ReadonlyMap<string, string>;
  evidenceIds?: ReadonlyMap<string, string>;
}): Record<string, unknown> | null {
  if (input.inputData === null) return null;
  assertSeedInputOwner(input.inputData, input.oldCrId);
  for (const id of recordReferences(input.inputData)) mappedRecord(input.recordIds, id);
  const ids = new Map(input.recordIds);
  for (const [before, after] of input.evidenceIds ?? []) ids.set(before, after);
  ids.set(input.oldCrId, input.newCrId);
  const historicalInput = Object.fromEntries(
    Object.entries(input.inputData).filter(([key]) => !RETIRED_INPUT_FIELDS.has(key)),
  );
  return replaceIds(historicalInput, ids) as Record<string, unknown>;
}

export function remapSeedOutput(
  outputData: Record<string, unknown> | null,
  recordIds: ReadonlyMap<string, string>,
): Record<string, unknown> | null {
  const upstream = outputData?.['upstream'];
  if (outputData === null || !Array.isArray(upstream)) return outputData;
  return {
    ...outputData,
    upstream: upstream.map((ref: unknown) => {
      if (ref === null || typeof ref !== 'object') return ref;
      const row = ref as Record<string, unknown>;
      const id = row['recordId'];
      return typeof id === 'string' ? { ...row, recordId: recordIds.get(id) ?? id } : row;
    }),
  };
}

function assertSeedInputOwner(inputData: Record<string, unknown> | null, crId: string): void {
  const input = new Map(Object.entries(inputData ?? {}));
  for (const field of ['changeRequestId', 'crId']) {
    const owner = input.get(field);
    if (typeof owner === 'string' && owner !== crId)
      throw new Error('Seed record input has foreign change-request ownership');
  }
}

function assertHistoricalControls(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertHistoricalControls(item);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const row = value as Record<string, unknown>;
  if (row['kind'] === 'control')
    throw new Error('Seed has an unretained historical control reference');
  for (const [key, item] of Object.entries(row))
    if (!OPAQUE_FIELDS.has(key)) assertHistoricalControls(item);
}

/** Close over exact historical provenance, including records beyond the executable boundary.
 * Those rows are evidence only: they do not select a later branch tip or completed step. */
export async function seedCaptureClosure(input: {
  state: CrProgressState;
  selected: readonly SeedRecord[];
  candidates: readonly (SeedRecord & { changeRequestId: string })[];
  store: Pick<ICrEvidence, 'load'>;
}): Promise<{ records: SeedRecord[]; evidence: SeedEvidence[] }> {
  assertHistoricalControls(input.state);
  const candidates = new Map(input.candidates.map((row) => [row.id, row]));
  if (candidates.size !== input.candidates.length)
    throw new Error('Seed has duplicate activity record identities');
  if (input.candidates.some((row) => row.changeRequestId !== input.state.crId))
    throw new Error('Seed has foreign activity record ownership');
  const records = new Map<string, SeedRecord>();
  const evidence = new Map<string, SeedEvidence>();
  const visiting = new Set<string>();
  const pending = [...input.selected.map((row) => row.id), ...recordReferences(input.state)];
  async function visit(ref: CrEvidenceRef): Promise<void> {
    if (visiting.has(ref.id)) throw new Error('Seed evidence contains a reference cycle');
    const existing = evidence.get(ref.id);
    if (existing !== undefined) {
      if (existing.kind !== ref.kind)
        throw new Error('Seed evidence identity has conflicting kinds');
      return;
    }
    const payload = await input.store.load(input.state.crId, ref.id);
    assertHistoricalControls(payload);
    assertCorrectionProvenance(payload);
    visiting.add(ref.id);
    evidence.set(ref.id, { id: ref.id, kind: ref.kind, payload });
    pending.push(...recordReferences(payload));
    for (const nested of references(payload)) await visit(nested);
    visiting.delete(ref.id);
  }
  for (const ref of references(input.state)) await visit(ref);
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || records.has(id)) continue;
    const row = candidates.get(id);
    if (row === undefined) throw new Error(`Seed activity record closure missing: ${id}`);
    assertSeedInputOwner(row.inputData, input.state.crId);
    assertHistoricalControls(row.inputData);
    const record = structuredClone(row);
    Reflect.deleteProperty(record, 'changeRequestId');
    records.set(id, record);
    pending.push(...recordReferences(row.inputData));
    for (const ref of references(row.inputData)) await visit(ref);
  }
  return { records: [...records.values()], evidence: [...evidence.values()] };
}

interface SeedRemapInput {
  state: CrProgressState;
  evidence: readonly SeedEvidence[];
  newCrId: string;
  recordIds: ReadonlyMap<string, string>;
  store: Pick<ICrEvidence, 'save'>;
}

export async function remapSeedState(input: SeedRemapInput): Promise<CrProgressState> {
  const bundle = await remapSeedBundle(input);
  return bundle.state;
}

export async function remapSeedBundle(
  input: SeedRemapInput,
): Promise<{ state: CrProgressState; evidenceIds: ReadonlyMap<string, string> }> {
  assertHistoricalControls(input.state);
  for (const row of input.evidence) assertHistoricalControls(row.payload);
  assertCrState(input.state);
  if (input.state.designCorrection !== undefined)
    throw new Error('Seed must retire its active correction at the executable boundary');
  if (
    input.state.inputs.length > 0 ||
    Object.values(input.state.steps).some(
      (step) => Object.keys(step.activeExecutions ?? {}).length > 0,
    )
  )
    throw new Error('Seed cannot restore active control or execution authority');
  if (new Set(input.recordIds.values()).size !== input.recordIds.size)
    throw new Error('Seed has duplicate remapped activity identities');
  if (new Set(input.evidence.map((row) => row.id)).size !== input.evidence.length)
    throw new Error('Seed has duplicate evidence identities');
  const missing = [
    ...new Set([
      ...recordReferences(input.state),
      ...input.evidence.flatMap((row) => recordReferences(row.payload)),
    ]),
  ].filter((id) => !input.recordIds.has(id));
  if (missing.length > 0)
    throw new Error(`Seed activity record mapping missing: ${missing.join(', ')}`);
  const ids = new Map(input.recordIds);
  ids.set(input.state.crId, input.newCrId);
  const evidence = new Map(input.evidence.map((row) => [row.id, row]));
  // Complete validation before any immutable row is saved; a missing/cyclic historical
  // dependency must not leave a partially copied journal behind.
  const checked = new Set<string>();
  const checking = new Set<string>();
  function check(ref: CrEvidenceRef): void {
    const row = evidence.get(ref.id);
    if (row === undefined) throw new Error(`Seed evidence ${ref.id} is missing`);
    if (row.kind !== ref.kind) throw new Error('Seed evidence identity has conflicting kinds');
    assertCorrectionProvenance(row.payload);
    if (checked.has(ref.id)) return;
    if (checking.has(ref.id)) throw new Error('Seed evidence contains a reference cycle');
    checking.add(ref.id);
    for (const nested of references(row.payload)) check(nested);
    checking.delete(ref.id);
    checked.add(ref.id);
  }
  for (const ref of references(input.state)) check(ref);
  for (const row of input.evidence) check({ kind: row.kind, id: row.id } as CrEvidenceRef);
  const visiting = new Set<string>();
  async function remap(id: string): Promise<void> {
    if (ids.has(id)) return;
    if (visiting.has(id)) throw new Error('Seed evidence contains a reference cycle');
    const row = evidence.get(id);
    if (row === undefined) throw new Error(`Seed evidence ${id} is missing`);
    visiting.add(id);
    for (const ref of references(row.payload)) await remap(ref.id);
    const saved = await input.store.save({
      changeRequestId: input.newCrId,
      generation: 0,
      key: `seed:${id}`,
      kind: row.kind,
      payload: replaceIds(row.payload, ids) as Record<string, unknown>,
    });
    ids.set(id, saved.id);
    visiting.delete(id);
  }
  for (const row of input.evidence) await remap(row.id);
  const state = replaceIds(input.state, ids) as CrProgressState;
  state.generation = 0;
  state.executionEpoch = 0;
  state.seq = 1;
  state.correlationId = input.newCrId;
  assertCrState(state);
  return { state, evidenceIds: ids };
}
