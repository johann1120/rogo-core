import {
  type CrProgressState,
  type CrState,
  type CrStateGate,
  crProgressStateSchema,
  progressOfState,
} from '@rogo/api-schemas';

import {
  type DefinitionSnapshot,
  hashDefinitions,
} from '../../../../api/src/change-requests/core/domain/definition-snapshot';
import type { WorkflowStepRow } from '../../../../api/src/change-requests/core/domain/workflow';
import { l1MaxCyclesOf } from '../../../../api/src/change-requests/core/pipeline/gate-settings';
import { assertCrState } from '../../../../api/src/change-requests/core/state/assert';
import { crEvidenceId } from '../../../../api/src/change-requests/core/state/cr-store-evidence';
import {
  createCrState,
  createDraftState,
} from '../../../../api/src/change-requests/core/state/create';
import { statusOf } from '../../../../api/src/change-requests/core/state/status';
import { canonicalJson, sha256 } from '../../../../api/src/shared/core/domain/content-digest';
import { apiGet, psqlExec } from './api';

function text(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function json(value: unknown): string {
  return `${text(JSON.stringify(value))}::jsonb`;
}
function revisionOutput(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The change request's progress as its CR store document holds it (one-cr-store 8.6:
// `doc.progress`, where `cr_state` folded), with the index columns a progress write keeps. The
// fixture's record ids are not progress (8.4: the snapshot reads them from the attempts'
// placement): the document holds the progress without them.
function progressValues(fixture: CrState | CrProgressState): string {
  const state = crProgressStateSchema.parse(progressOfState(fixture));
  assertCrState(state);
  const progress = `jsonb_build_object('progress', jsonb_build_object('state', ${json(state)}, 'updatedAt', ${text(new Date().toISOString())}))`;
  const waitingOn = state.park === null ? 'NULL' : text(state.park.kind);
  return `(${text(state.crId)}::uuid, ${progress}, ${String(state.generation)}, 0, ${text(statusOf(state))}, ${waitingOn})`;
}

// Raw SQL fixtures still explicitly create the same canonical progress as a real draft.
// One statement keeps the 100-row layout fixtures cheap; no records or events infer progress.
export function seedDraftProjections(crIds: readonly string[]): void {
  if (crIds.length === 0) return;
  // Written past the store's rules, as a fixture: the document's other sections are kept.
  psqlExec(
    `INSERT INTO change_requests.cr (cr_id, doc, generation, version, status, waiting_on) VALUES ${crIds.map((crId) => progressValues(createDraftState({ crId }))).join(', ')} ON CONFLICT (cr_id) DO UPDATE SET doc = change_requests.cr.doc || jsonb_build_object('progress', EXCLUDED.doc->'progress'), generation = EXCLUDED.generation, status = EXCLUDED.status, waiting_on = EXCLUDED.waiting_on, updated_at = now()`,
  );
}

export function seedDraftProjection(crId: string): void {
  seedDraftProjections([crId]);
}

export interface CrFixture {
  state: CrState;
  definitions: DefinitionSnapshot;
  evidence: Map<string, { key: string; kind: string; payload: Record<string, unknown> }>;
}

function defineSteps(state: CrState, rows: readonly WorkflowStepRow[], phaseId?: string): void {
  for (const row of rows) {
    const key = phaseId === undefined ? `cr/${row.id}` : `phase:${phaseId}/${row.id}`;
    Reflect.set(state.steps, key, {
      stepIndex: row.stepIndex,
      kind: row.kind,
      statusOnEntry: row.config.statusOnEntry ?? 'design',
      activityType: row.kind === 'activity' ? row.activityType : null,
      status: 'pending',
      cycle: 0,
      recordIds: [],
    });
  }
}

// Definition facts come from a projected draft. Every execution fact is supplied by the test.
export async function freezeCrFixture(
  crId: string,
  configure: (fixture: CrFixture) => void,
  transformDefinitions?: (definitions: DefinitionSnapshot) => void,
): Promise<CrFixture> {
  seedDraftProjection(crId);
  const snapshot = await apiGet<{
    data: {
      workflowDefinition: DefinitionSnapshot['cr'];
      phaseWorkflowDefinition: DefinitionSnapshot['phase'];
    };
  }>(`/api/change-requests/${crId}/snapshot`);
  const definitions = {
    cr: snapshot.data.workflowDefinition,
    phase: snapshot.data.phaseWorkflowDefinition,
  };
  transformDefinitions?.(definitions);
  // The fixture's snapshot: its steps name their records, as the store derives them.
  const state = createCrState({ crId, definitionHash: hashDefinitions(definitions) }) as CrState;
  defineSteps(state, definitions.cr.steps);
  const fixture: CrFixture = { state, definitions, evidence: new Map() };
  configure(fixture);
  checkpointCrFixture(fixture);
  return fixture;
}

export function checkpointCrFixture({ state, definitions, evidence }: CrFixture): void {
  if (state.definitionHash !== hashDefinitions(definitions))
    throw new Error('fixture state does not name its frozen definition');
  state.seq += 1;
  const retained = [...evidence].map(([id, row]) => retainedEvidence(state, id, row)).join(' ');
  psqlExec(
    `BEGIN; UPDATE change_requests.change_requests SET status = ${text(statusOf(state))}, definition_snapshot = ${json(definitions)}, definition_hash = ${text(state.definitionHash)} WHERE id = ${text(state.crId)}; ${retained} INSERT INTO change_requests.cr (cr_id, doc, generation, version, status, waiting_on) VALUES ${progressValues(state)} ON CONFLICT (cr_id) DO UPDATE SET doc = change_requests.cr.doc || jsonb_build_object('progress', EXCLUDED.doc->'progress'), generation = EXCLUDED.generation, status = EXCLUDED.status, waiting_on = EXCLUDED.waiting_on, updated_at = now(); COMMIT;`,
  );
}

// A piece of evidence as the CR store keeps it (one-cr-store 6.6): its content a blob of the change
// request, its entry in the CR document. An id the document already holds with other content (or
// another kind or key) fails the fixture's transaction, as the store refuses it.
function retainedEvidence(
  state: CrState,
  id: string,
  row: { key: string; kind: string; payload: Record<string, unknown> },
): string {
  const content = canonicalJson(row.payload);
  const digest = sha256(content);
  const entry = {
    id,
    generation: state.generation,
    key: row.key,
    kind: row.kind,
    digest,
    checked: true,
    createdAt: new Date().toISOString(),
  };
  const crId = text(state.crId);
  return [
    `INSERT INTO shared.blobs (scope, digest, kind, encoding, body_json, bytes) VALUES ('change-requests', ${text(digest)}, 'evidence', 'json', ${text(content)}::jsonb, ${String(Buffer.byteLength(content))}) ON CONFLICT (scope, digest) DO NOTHING;`,
    `INSERT INTO shared.blob_refs (scope, owner_kind, owner_id, role, digest) VALUES ('change-requests', 'change_request', ${crId}, 'evidence', ${text(digest)}) ON CONFLICT DO NOTHING;`,
    `DO $fixture$ BEGIN IF EXISTS (SELECT 1 FROM change_requests.cr c, jsonb_array_elements(COALESCE(c.doc->'evidence', '[]'::jsonb)) e WHERE c.cr_id = ${crId}::uuid AND e->>'id' = ${text(id)} AND (e->>'digest' <> ${text(digest)} OR e->>'kind' <> ${text(row.kind)} OR e->>'key' <> ${text(row.key)})) THEN RAISE EXCEPTION 'fixture evidence % already holds other content', ${text(id)}; END IF; END $fixture$;`,
    `UPDATE change_requests.cr SET doc = jsonb_set(doc, '{evidence}', COALESCE((SELECT jsonb_agg(e) FROM jsonb_array_elements(COALESCE(doc->'evidence', '[]'::jsonb)) e WHERE e->>'id' <> ${text(id)}), '[]'::jsonb) || jsonb_build_array(${json(entry)}), true) WHERE cr_id = ${crId}::uuid;`,
  ].join(' ');
}

export function completeCrFixture({ state }: CrFixture): void {
  state.lifecycle = {
    kind: 'terminal',
    outcome: 'completed',
    at: new Date().toISOString(),
    evidenceRefs: [],
    retiredParkRef: null,
  };
}

export function fixtureRow(
  fixture: CrFixture,
  activityType: string,
  options: { gate?: boolean; phaseId?: string } = {},
): { key: string; row: WorkflowStepRow } {
  const rows =
    options.phaseId === undefined ? fixture.definitions.cr.steps : fixture.definitions.phase.steps;
  const matches = rows.filter((row) =>
    options.gate === true
      ? row.kind === 'gate_cycle' && row.config.producerActivityType === activityType
      : row.kind === 'activity' && row.activityType === activityType,
  );
  const row = matches[0];
  if (matches.length !== 1 || row === undefined)
    throw new Error(`fixture requires one frozen row for ${activityType}`);
  return {
    key: options.phaseId === undefined ? `cr/${row.id}` : `phase:${options.phaseId}/${row.id}`,
    row,
  };
}

export function completedFixtureStep(
  fixture: CrFixture,
  activityType: string,
  recordIds: string[],
  options: { gate?: boolean; phaseId?: string; cycle?: number } = {},
): string {
  const { key } = fixtureRow(fixture, activityType, options);
  const step = new Map(Object.entries(fixture.state.steps)).get(key);
  if (step === undefined) throw new Error(`fixture has no step ${key}`);
  step.status = 'success';
  step.cycle = options.cycle ?? 1;
  step.recordIds = recordIds;
  // Its accepted attempt, as the workflow names it (`retainResult`).
  const accepted = recordIds.at(-1);
  if (options.gate !== true && accepted !== undefined)
    step.deliveryRecordRef = { kind: 'activity_record', id: accepted };
  return key;
}

export function completedFixtureGate(
  fixture: CrFixture,
  producer: string,
  input: Pick<CrStateGate, 'cycle' | 'recordIds' | 'decisions'> & {
    reviseRecordIds?: string[];
    reviseOutputs?: Record<string, unknown>[];
    assuranceLevel?: 1 | 2 | 3;
  },
): string {
  const revisionIds = input.reviseRecordIds ?? [];
  const revisionOutputs = input.reviseOutputs ?? [];
  if (
    revisionIds.length !== revisionOutputs.length ||
    !revisionOutputs.every((output) => revisionOutput(output))
  )
    throw new Error('fixture accepted revision IDs require aligned exact output declarations');
  const key = completedFixtureStep(fixture, producer, input.recordIds, {
    gate: true,
    cycle: input.cycle,
  });
  const { row } = fixtureRow(fixture, producer, { gate: true });
  if (row.kind !== 'gate_cycle') throw new Error('fixture requires a gate');
  const step = new Map(Object.entries(fixture.state.steps)).get(key);
  if (step !== undefined && input.assuranceLevel !== undefined)
    step.assuranceLevel = input.assuranceLevel;
  const gate: CrStateGate = {
    cycle: input.cycle,
    at: 'done',
    reviewRounds: input.cycle,
    checkFailures: 0,
    roundAllowance:
      input.assuranceLevel === 1 && row.config.discountable === true
        ? l1MaxCyclesOf(row.config)
        : row.config.maxCycles,
    baseRoundAllowance:
      input.assuranceLevel === 1 && row.config.discountable === true
        ? l1MaxCyclesOf(row.config)
        : row.config.maxCycles,
    checkAllowance: row.config.maxCheckFailures ?? 5,
    decisions: input.decisions,
    recordIds: input.recordIds,
    accumulatedRecordIds: input.recordIds,
    reviseRecordIds: revisionIds,
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'passed',
    overrideRef: null,
  };
  if (revisionIds.length > 0) {
    const evidenceKey = `fixture:${key}:cycle:${String(input.cycle)}:accepted-revisions`;
    // Same owned immutable identity as the CR store's evidence; bulky outputs stay outside CrState.
    const id = crEvidenceId(fixture.state.crId, fixture.state.generation, evidenceKey);
    const payload = { recordIds: input.recordIds, memory: { reviseOutputs: revisionOutputs } };
    const existing = fixture.evidence.get(id);
    if (existing !== undefined && JSON.stringify(existing.payload) !== JSON.stringify(payload))
      throw new Error('fixture evidence identity already contains another accepted revision');
    fixture.evidence.set(id, { key: evidenceKey, kind: 'failed_list', payload });
    gate.failedListRef = { kind: 'failed_list', id };
  }
  Reflect.set(fixture.state.gates, key, gate);
  return key;
}

export function fixturePhase(fixture: CrFixture, phase: CrState['phases'][number]): void {
  fixture.state.phases.push(phase);
  defineSteps(fixture.state, fixture.definitions.phase.steps, phase.id);
}
