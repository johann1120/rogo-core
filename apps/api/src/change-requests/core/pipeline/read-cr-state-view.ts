import type {
  CrEvidenceRef,
  CrView,
  CrViewProgress,
  UnreadableChangeRequest,
} from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrControlInputs } from '../ports/CrControlInputs.port.js';
import { getCrEvidence } from '../ports/CrEvidence.port.js';
import type { CrProgressProjection, CrStateProjection } from '../ports/CrStateReader.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { getPersonAskStore } from '../ports/PersonAsks.port.js';
import { deriveCrState, type ProgressRecordsInput } from '../state/progress-records.js';
import { type CrStateView, projectionStatus } from '../state/view.js';

// In the api it answers 409 (the global error middleware reads these fields): one
// CR that cannot be read, never a 500 for the page around it.
export class CrProjectionUnavailableError extends Error {
  readonly statusCode = 409;
  readonly code = 'NO_STATE_PROJECTION';
  readonly retriable = false;
  readonly remediation =
    'It was started on an older workflow version that no longer runs here: restart it (POST …/restart), its intake kept.';

  constructor(readonly crId: string) {
    super(`Change request ${crId} has no durable state projection`);
    this.name = 'CrProjectionUnavailableError';
  }
}

// What a page says of a CR it cannot read.
export const UNREADABLE_REASON =
  'No state record: it was started on an older workflow version that no longer runs here. Restart it to run it again from the beginning, its intake kept.';

export function unreadableOf(cr: {
  id: string;
  crNumber: number;
  title: string;
  repositoryId: string;
  repositoryName: string;
}): UnreadableChangeRequest {
  return {
    id: cr.id,
    number: cr.crNumber,
    displayNumber: `CR-${String(cr.crNumber)}`,
    title: cr.title,
    repositoryId: cr.repositoryId,
    repositoryName: cr.repositoryName,
    reason: UNREADABLE_REASON,
  };
}

/**
 * A list's rows that have a projection. One CR without one (a CR stranded on an
 * older workflow version) is left out and logged, never allowed to fail the whole
 * list; reading that CR alone still throws `CrProjectionUnavailableError`, and the
 * invariant monitor reports it every pass.
 */
export function withProjection<T>(
  rows: readonly T[],
  idOf: (row: T) => string,
  has: (id: string) => boolean,
  where: string,
): T[] {
  const kept: T[] = [];
  const missing: string[] = [];
  for (const row of rows) {
    if (has(idOf(row))) kept.push(row);
    else missing.push(idOf(row));
  }
  if (missing.length > 0) {
    getLogger().warn({ where, changeRequestIds: missing }, 'cr.projection.missing.skipped');
  }
  return kept;
}
// The API's view of a change request's progress (one-cr-store 8.5), split from the workflow's
// cursor: its CR store document's `progress` mapped into today's `CrState` snapshot shape — its
// record ids derived from the attempts' placement (8.4, `progress-records.ts`) — so every reader of
// the snapshot — the api, the MCP read tools, the web (`snapshotTypes/change-request.ts`,
// `projectedState.ts`) — reads what it always read. Null for a document with no progress (a change
// request on an older workflow version, whose `cr_state` never existed).
export function crStateSnapshotOf(
  view: Pick<CrView, 'progress' | 'runs'>,
  records: Pick<ProgressRecordsInput, 'attempts' | 'definition'>,
): CrStateProjection | null {
  const progress = view.progress;
  if (progress === undefined) return null;
  return {
    ...progressProjectionOf(progress),
    state: deriveCrState({ progress: progress.state, runs: view.runs ?? [], ...records }),
  };
}

// The progress as the document holds it (no record ids): what a write returns and what a reader of
// its position, park or budgets alone takes.
export function progressProjectionOf(progress: CrViewProgress): CrProgressProjection {
  return {
    state: progress.state,
    generation: progress.state.generation,
    seq: progress.state.seq,
    updatedAt: progress.updatedAt,
  };
}

export async function readCrStateView(crId: string): Promise<CrStateView | null> {
  const projection = await getCrStateReader().read(crId);
  if (projection === null) {
    if ((await getChangeRequestService().findById(crId)) === null) return null;
    throw new CrProjectionUnavailableError(crId);
  }
  const definition: DefinitionSnapshot | null =
    await getChangeRequestService().readDefinition(crId);
  return loadCrStateView(projection, definition);
}
export async function loadCrStateView(
  projection: CrStateProjection,
  definition: DefinitionSnapshot | null,
): Promise<CrStateView> {
  const crId = projection.state.crId;
  const state = projection.state;
  const refs = state.lifecycle.kind === 'terminal' ? state.lifecycle.evidenceRefs : [];
  const [reason, terminalRows, release] = await Promise.all([
    evidenceOf(crId, state.park?.reasonRef ?? null),
    Promise.all(refs.map((ref) => evidenceOf(crId, ref))),
    evidenceOf(crId, state.control.stop.releaseRef),
  ]);
  const terminal = terminalRows.find((row) => typeof row?.['reason'] === 'string');
  const askRef = state.park?.sourceRef;
  const ask = askRef?.kind === 'ask' ? await getPersonAskStore().get(askRef.id) : null;
  if (ask !== null && ask.changeRequestId !== crId)
    throw new Error('Projected ask belongs to another CR');
  const ticketIds = ask?.ticketId === null || ask?.ticketId === undefined ? [] : [ask.ticketId];
  return projectionStatus(projection, definition, {
    reason,
    terminal,
    release,
    ticketIds,
  });
}
async function evidenceOf(
  crId: string,
  ref: CrEvidenceRef | null,
): Promise<Record<string, unknown> | undefined> {
  if (
    ref === null ||
    ['ticket', 'ask', 'step_in', 'redo_request', 'produced_document', 'base_conflict'].includes(
      ref.kind,
    )
  )
    return undefined;
  if (ref.kind === 'control') {
    const input = await getCrControlInputs().read(crId, ref.id);
    if (input === null) throw new Error(`Referenced control ${ref.id} is missing`);
    return { ...input.data, releasedAt: input.createdAt };
  }
  let value: Record<string, unknown>;
  if (ref.kind === 'activity_record') {
    const records = await getActivityRecordRepository().listForChangeRequest(crId);
    const record = records.find((candidate) => candidate.id === ref.id);
    if (record === undefined) throw new Error(`Referenced activity ${ref.id} is missing`);
    value = { ...record, reason: record.errorMessage, ...record.outputData };
  } else value = await getCrEvidence().load(crId, ref.id);
  if (ref.field === undefined) return value;
  const field = value[ref.field];
  return field !== null && typeof field === 'object' && !Array.isArray(field)
    ? (field as Record<string, unknown>)
    : { reason: typeof field === 'string' ? field : null };
}
