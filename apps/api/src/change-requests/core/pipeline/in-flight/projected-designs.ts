import { createHash } from 'node:crypto';
import type { CrEvidenceRef, CrState, CrStateStep } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { type DefinitionSnapshot, hashDefinitions } from '../../domain/definition-snapshot.js';
import type { WorkflowDefinitionRow } from '../../domain/workflow.js';
import { type DesignOutputs, NO_DESIGN } from './areas.js';

export interface ProjectedDesignRecord {
  id: string;
  changeRequestId: string;
  activityType: string;
  status: string;
  inputData?: unknown;
  outputData: Record<string, unknown> | null;
}
export interface ProjectedDesignEvidence {
  id: string;
  changeRequestId: string;
  payload: unknown;
}
type Evidence = ReadonlyMap<string, ProjectedDesignEvidence>;
export type ProjectedProducer = 'solution_architect' | 'detailed_design' | 'release_planner';
const DESIGN_TYPES: readonly ProjectedProducer[] = ['solution_architect', 'detailed_design'];
interface DesignStep {
  key: string;
  activityType: ProjectedProducer;
  step: CrStateStep;
  gates: { key: string; stepIndex: number }[];
}

function object(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
export class ProjectedDesignAuthorityError extends Error {
  constructor(message: string) {
    super(`Invalid projected design authority: ${message}`);
  }
}
// Evidence consumers preserve unknown authority as unavailable; existing design readers stay strict.
export function projectedAuthorityOrNull<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof ProjectedDesignAuthorityError) return null;
    throw error;
  }
}
function fail(message: string): never {
  throw new ProjectedDesignAuthorityError(message);
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((id): id is string => typeof id === 'string'))
    return fail('record bundle has no ordered record identities');
  return value;
}
function frozenTable(value: unknown, kind: 'cr' | 'phase'): value is WorkflowDefinitionRow {
  const table = object(value);
  if (
    table?.['kind'] !== kind ||
    typeof table['id'] !== 'string' ||
    typeof table['name'] !== 'string' ||
    !Number.isInteger(table['version']) ||
    !['global', 'client', 'customer', 'repository', 'change_request'].includes(
      String(table['scopeLevel']),
    ) ||
    (table['scopeId'] !== null && typeof table['scopeId'] !== 'string') ||
    !Array.isArray(table['steps'])
  )
    return false;
  const seen = new Set<string>();
  return table['steps'].every((value: unknown) => {
    const row = object(value);
    if (
      row === null ||
      typeof row['id'] !== 'string' ||
      seen.has(row['id']) ||
      !Number.isInteger(row['stepIndex']) ||
      (row['nextStepIndex'] !== null && !Number.isInteger(row['nextStepIndex'])) ||
      object(row['config']) === null
    )
      return false;
    seen.add(row['id']);
    return row['kind'] === 'activity'
      ? typeof row['activityType'] === 'string'
      : (row['kind'] === 'gate_cycle' || row['kind'] === 'child_workflow') &&
          row['activityType'] === null;
  });
}
function frozenSnapshot(value: unknown): value is DefinitionSnapshot {
  const snapshot = object(value);
  return (
    snapshot !== null &&
    frozenTable(snapshot['cr'], 'cr') &&
    frozenTable(snapshot['phase'], 'phase')
  );
}
function archiveEvidenceId(crId: string): string {
  // eslint-disable-next-line sonarjs/hashing -- Exact migration row identity, never authentication or secrecy.
  return `legacy-${createHash('md5').update(crId).digest('hex')}`;
}
function emptyProgress(state: CrState): boolean {
  return (
    Object.keys(state.steps).length === 0 &&
    Object.keys(state.gates).length === 0 &&
    state.phases.length === 0 &&
    Object.keys(state.panels).length === 0 &&
    Object.keys(state.counters).length === 0 &&
    state.park === null &&
    state.inputs.length === 0 &&
    state.rejected.length === 0 &&
    state.position.crStepKey === null &&
    state.position.crStepIndex === -1 &&
    state.position.phaseId === null &&
    state.position.phaseIndex === -1 &&
    state.position.phaseStepKey === null &&
    state.position.phaseStepIndex === -1 &&
    state.position.activityType === null &&
    state.position.cycle === 0 &&
    state.position.gateAt === null &&
    !state.control.paused &&
    state.control.pausedSince === null &&
    state.control.stop.at === null &&
    !state.control.stop.passed &&
    state.control.stop.epoch === 0 &&
    state.control.stop.releaseRef === null &&
    state.delivery.closeRecordRef === null &&
    state.delivery.mergeRecordRef === null
  );
}
function cancelledDraft(state: CrState, definition: unknown): boolean {
  return (
    state.lifecycle.kind === 'terminal' &&
    state.lifecycle.outcome === 'cancelled' &&
    state.generation === 0 &&
    state.executionEpoch === 0 &&
    state.seq > 0 &&
    state.definitionHash === null &&
    definition == null &&
    emptyProgress(state) &&
    state.delivery.pr === null &&
    state.lifecycle.retiredParkRef === null &&
    state.lifecycle.evidenceRefs.length === 0
  );
}
function archivedTerminal(state: CrState): boolean {
  return (
    state.lifecycle.kind === 'terminal' &&
    state.generation === 0 &&
    state.seq === 0 &&
    state.executionEpoch === 0 &&
    emptyProgress(state) &&
    state.lifecycle.retiredParkRef === null &&
    state.lifecycle.evidenceRefs.length === 1 &&
    state.lifecycle.evidenceRefs[0]?.kind === 'event' &&
    state.lifecycle.evidenceRefs[0].id === archiveEvidenceId(state.crId)
  );
}

// Only frozen CR rows can name a design. Defaults and similarly named phase records
// cannot introduce a design into a definition that did not declare one.
function designSteps(
  state: CrState,
  definition: unknown,
  producers: readonly ProjectedProducer[] = DESIGN_TYPES,
): DesignStep[] {
  if (
    state.lifecycle.kind === 'draft' ||
    archivedTerminal(state) ||
    cancelledDraft(state, definition)
  )
    return [];
  if (!frozenSnapshot(definition))
    return fail('started change request has no valid frozen definition');
  const frozen = { cr: definition.cr, phase: definition.phase };
  if (state.definitionHash === null || hashDefinitions(frozen) !== state.definitionHash)
    return fail('frozen definition does not match the canonical definition hash');
  const declared = definition.cr.steps.map((row) => object(row) ?? fail('malformed frozen step'));
  const out: DesignStep[] = [];
  for (const row of declared) {
    const activityType = row['activityType'];
    if (row['kind'] !== 'activity' || !producers.includes(activityType as ProjectedProducer))
      continue;
    const id = row['id'];
    const index = row['stepIndex'];
    if (typeof id !== 'string' || id === '' || typeof index !== 'number')
      return fail('design row has no frozen identity');
    const key = `cr/${id}`;
    const step = new Map(Object.entries(state.steps)).get(key);
    if (step === undefined) continue;
    if (step.kind !== 'activity' || step.activityType !== activityType || step.stepIndex !== index)
      return fail('design step does not match its frozen row');
    // Not accepted yet — or `skipped` at the triage's depth (a `minimal` triage's detailed design,
    // design-levels-adoption 9.4): no delivery, so the design is the high-level one, as on a
    // definition frozen before the split.
    if (step.status !== 'success') continue;
    const nextProducerIndex = Math.min(
      ...declared.flatMap((candidate) =>
        candidate['kind'] === 'activity' &&
        candidate['activityType'] === activityType &&
        typeof candidate['stepIndex'] === 'number' &&
        candidate['stepIndex'] > index
          ? [candidate['stepIndex']]
          : [],
      ),
    );
    const gates = declared.flatMap((gate) => {
      if (
        gate['kind'] !== 'gate_cycle' ||
        object(gate['config'])?.['producerActivityType'] !== activityType
      )
        return [];
      const gateId = gate['id'];
      const stepIndex = gate['stepIndex'];
      if (typeof gateId !== 'string' || typeof stepIndex !== 'number')
        return fail('producer gate has no frozen identity');
      if (stepIndex <= index || stepIndex >= nextProducerIndex) return [];
      const gateKey = `cr/${gateId}`;
      const projected = new Map(Object.entries(state.steps)).get(gateKey);
      if (
        projected !== undefined &&
        (projected.kind !== 'gate_cycle' || projected.stepIndex !== stepIndex)
      )
        return fail('producer gate does not match its frozen row');
      return [{ key: gateKey, stepIndex }];
    });
    out.push({ key, activityType: activityType as ProjectedProducer, step, gates });
  }
  return out.toSorted((a, b) => a.step.stepIndex - b.step.stepIndex);
}

export function designEvidenceRefs(
  state: CrState,
  definition: unknown,
  producers: readonly ProjectedProducer[] = DESIGN_TYPES,
): CrEvidenceRef[] {
  const refs: CrEvidenceRef[] = [];
  for (const design of designSteps(state, definition, producers)) {
    if (design.step.recordBundleRef != null) refs.push(design.step.recordBundleRef);
    if (design.step.resultRef !== undefined) refs.push(design.step.resultRef);
    for (const gate of design.gates) {
      const projected = new Map(Object.entries(state.gates)).get(gate.key);
      if (projected !== undefined && projected.reviseRecordIds.length > 0) {
        if (projected.failedListRef === null) return fail('accepted revise has no evidence');
        refs.push(projected.failedListRef);
      }
    }
  }
  return [
    ...new Map(refs.map((ref) => [JSON.stringify([ref.id, ref.field ?? null]), ref])).values(),
  ];
}

function evidence(state: CrState, ref: CrEvidenceRef, values: Evidence): Record<string, unknown> {
  const row = values.get(ref.id);
  if (row?.id !== ref.id || row.changeRequestId !== state.crId)
    return fail(`missing or foreign evidence ${ref.id}`);
  const payload = object(row.payload);
  if (payload === null) return fail(`malformed evidence ${ref.id}`);
  if (ref.field === undefined) return payload;
  return (
    object(new Map(Object.entries(payload)).get(ref.field)) ??
    fail(`missing evidence field ${ref.field}`)
  );
}
// The design's delivery: its accepted attempt (`deliveryRecordRef`, moved to the last revise by the
// gate's hoist), else the last record its step names.
function recordId(state: CrState, design: DesignStep, values: Evidence): string {
  const accepted = design.step.deliveryRecordRef?.id;
  if (accepted !== undefined) return accepted;
  return (
    orderedRecordIds(state, design, values).at(-1) ??
    fail(`completed design ${design.key} has no delivery record`)
  );
}
// The design step's own records in order: its compacted bundle, then its inline ids.
function orderedRecordIds(state: CrState, design: DesignStep, values: Evidence): string[] {
  const bundled =
    design.step.recordBundleRef == null
      ? []
      : ids(evidence(state, design.step.recordBundleRef, values)['recordIds']);
  return [...new Set([...bundled, ...design.step.recordIds])];
}
// A producer run the step recorded after every gate's last hoisted revision (a gate that re-ran
// the whole panel instead of hoisting a revise) is the delivery; the revisions it follows are
// superseded, not unaccounted for. Its own record carries the output.
function supersedesRevisions(
  ordered: readonly string[],
  selected: string,
  revisedGates: readonly { reviseRecordIds: readonly string[] }[],
): boolean {
  const at = ordered.indexOf(selected);
  return (
    at !== -1 &&
    revisedGates.every((gate) => {
      const last = gate.reviseRecordIds.at(-1);
      const lastAt = last === undefined ? -1 : ordered.indexOf(last);
      return lastAt >= 0 && lastAt < at;
    })
  );
}

// A separate selection stage lets adapters batch exactly these records after expanding bundles.
export function designRecordIds(
  state: CrState,
  definition: unknown,
  evidenceById: Evidence,
  producers: readonly ProjectedProducer[] = DESIGN_TYPES,
): string[] {
  return [
    ...new Set(
      designSteps(state, definition, producers).map((design) =>
        recordId(state, design, evidenceById),
      ),
    ),
  ];
}

function output(value: unknown): Record<string, unknown> | null {
  return value === null ? null : (object(value) ?? fail('accepted output is malformed'));
}
function acceptedOutput(
  state: CrState,
  design: DesignStep,
  selected: string,
  values: Evidence,
): { present: boolean; output: Record<string, unknown> | null } {
  let accepted: { present: boolean; output: Record<string, unknown> | null } = {
    present: false,
    output: null,
  };
  if (design.step.resultRef !== undefined) {
    const result =
      object(evidence(state, design.step.resultRef, values)['result']) ??
      fail('missing accepted step result');
    if (ids(result['activityRecordIds']).at(-1) === selected) {
      if (result['status'] !== 'success') return fail('design result was not accepted');
      accepted = { present: true, output: output(result['outputData']) };
    }
  }
  const revisedGates = design.gates
    .toSorted((a, b) => a.stepIndex - b.stepIndex)
    .flatMap((gate) => {
      const projected = new Map(Object.entries(state.gates)).get(gate.key);
      return projected === undefined || projected.reviseRecordIds.length === 0 ? [] : [projected];
    });
  const owners = revisedGates.filter((gate) => gate.reviseRecordIds.at(-1) === selected);
  if (owners.length > 1) return fail('accepted revision has ambiguous gate owners');
  if (
    revisedGates.length > 0 &&
    owners.length === 0 &&
    !supersedesRevisions(orderedRecordIds(state, design, values), selected, revisedGates)
  )
    return fail('producer delivery is not the explicitly hoisted accepted revision');
  const projected = owners.at(0);
  if (projected !== undefined) {
    // hoistGate appends the accepted producer delivery to the original design step.
    // The gate's reviewers and panel members never stand for that delivery.
    if (projected.failedListRef === null) return fail('accepted revise has no evidence');
    const memory = object(evidence(state, projected.failedListRef, values)['memory']);
    const revised = memory?.['reviseOutputs'];
    if (!Array.isArray(revised) || revised.length !== projected.reviseRecordIds.length)
      return fail('accepted revision output does not match its record identities');
    accepted = { present: true, output: output(revised.at(-1)) };
  }
  return accepted;
}

function deliveryRecord(
  state: CrState,
  design: DesignStep,
  id: string,
  records: ReadonlyMap<string, ProjectedDesignRecord>,
): ProjectedDesignRecord {
  const record = records.get(id);
  if (
    record?.id !== id ||
    record.changeRequestId !== state.crId ||
    record.activityType !== design.activityType
  )
    return fail(`missing or foreign delivery record ${id}`);
  if (object(object(record.inputData)?.['panel'])?.['role'] === 'member')
    return fail('panel member cannot be the accepted design delivery');
  return record;
}

export interface ProjectedProducerDelivery {
  readonly recordId: string;
  readonly activityType: ProjectedProducer;
  readonly output: Record<string, unknown>;
}

// One accepted-output authority, also used by evidence source selection. Callers never infer
// acceptance from a newest successful record or a path's latest contents.
export function projectedProducerDeliveries(
  input: {
    state: CrState;
    definition: unknown;
    recordsById: ReadonlyMap<string, ProjectedDesignRecord>;
    evidenceById: Evidence;
  },
  producers: readonly ProjectedProducer[] = DESIGN_TYPES,
): ProjectedProducerDelivery[] {
  return designSteps(input.state, input.definition, producers).map((design) => {
    const id = recordId(input.state, design, input.evidenceById);
    const record = deliveryRecord(input.state, design, id, input.recordsById);
    const accepted = acceptedOutput(input.state, design, id, input.evidenceById);
    if (record.status !== 'success' && !(accepted.present && record.status === 'waiting'))
      return fail('delivery record was not accepted');
    const data = accepted.present ? accepted.output : record.outputData;
    if (data === null) return fail('accepted design delivery has no output');
    return { recordId: id, activityType: design.activityType, output: data };
  });
}

export function projectedDesignOutputs(
  input: Parameters<typeof projectedProducerDeliveries>[0],
): DesignOutputs {
  const result: DesignOutputs = { ...NO_DESIGN };
  for (const delivery of projectedProducerDeliveries(input)) {
    if (delivery.activityType === 'detailed_design') result.detailed = delivery.output;
    else result.architect = delivery.output;
  }
  return result;
}
