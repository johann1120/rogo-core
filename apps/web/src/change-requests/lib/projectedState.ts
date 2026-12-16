// Current progress comes from one checkpoint. Records remain evidence for selected runs.
import type { CrState, CrStateStep } from '@rogo/api-schemas';
import type { NodeState } from '../components/WorkflowDiagram/deriveStepStatus';
import type { CrSnapshot, WorkflowStepRow } from './snapshotTypes';

export type Projection = CrSnapshot['projection'];

export function stateStep(state: CrState, key: string): CrStateStep | undefined {
  return Object.entries(state.steps).find(([candidate]) => candidate === key)?.[1];
}
export function stepKey(step: WorkflowStepRow, phaseId: string | null = null): string {
  return phaseId === null ? `cr/${step.id}` : `phase:${phaseId}/${step.id}`;
}
export function gateState(state: CrState, key: string) {
  return Object.entries(state.gates).find(([candidate]) => candidate === key)?.[1];
}
export function projectedStepState(
  step: WorkflowStepRow,
  projection: Projection,
  phaseId: string | null = null,
): NodeState {
  const state = projection.state;
  const key = stepKey(step, phaseId);
  const saved = stateStep(state, key);
  if (state.park?.stepKey === key) {
    switch (state.park.kind) {
      case 'preview_wait': {
        return 'queued';
      }
      case 'verdict_wait':
      case 'ask_wait': {
        return 'waiting';
      }
      case 'stepped_in': {
        return 'stepped_in';
      }
      case 'stop_point': {
        return 'waiting';
      }
      case 'error':
      case 'no_verdict':
      case 'session_cap':
      case 'environment':
      case 'exhausted':
      case 'gate_blocked':
      case 'closer': {
        return 'blocked';
      }
    }
  }
  const status = saved?.status ?? 'pending';
  if (status === 'running') return state.control.paused ? 'waiting' : 'active';
  if (status === 'cancelled') return 'failed';
  return status;
}
export function projectedCycle(
  snapshot: Pick<CrSnapshot, 'projection'>,
  step: WorkflowStepRow,
  phaseId: string | null = null,
): number | null {
  const key = stepKey(step, phaseId);
  const cycle =
    gateState(snapshot.projection.state, key)?.cycle ??
    stateStep(snapshot.projection.state, key)?.cycle ??
    0;
  return cycle > 0 ? cycle : null;
}
export function projectedPhaseStatus(projection: Projection, phaseId: string) {
  return projection.state.phases.find((phase) => phase.id === phaseId)?.status ?? 'pending';
}

export function checkpointAtLeast(
  candidate: Pick<Projection, 'generation' | 'seq'>,
  current: Pick<Projection, 'generation' | 'seq'>,
): boolean {
  return (
    candidate.generation > current.generation ||
    (candidate.generation === current.generation && candidate.seq >= current.seq)
  );
}

export function projectedPhases(
  snapshot: Pick<CrSnapshot, 'projection' | 'phases'>,
): CrSnapshot['phases'] {
  return snapshot.projection.state.phases.map((saved) => {
    const row = snapshot.phases.find(({ phase }) => phase.id === saved.id);
    return {
      phase: {
        id: saved.id,
        changeRequestId: snapshot.projection.state.crId,
        phaseNumber: saved.number,
        phaseName: saved.name,
        description: saved.description,
        status: saved.status,
        commitSha: row?.phase.commitSha ?? null,
      },
      activityRecords: row?.activityRecords ?? [],
    };
  });
}

export function projectedTickets(
  snapshot: Pick<CrSnapshot, 'projection' | 'openTickets'>,
): CrSnapshot['openTickets'] {
  const park = snapshot.projection.state.park;
  if (park === null) return [];
  const ids = new Set(
    [park.sourceRef, ...(park.sourceRefs ?? [])]
      .filter((ref) => ref?.kind === 'ticket' || ref?.kind === 'ask')
      .map((ref) => ref?.id),
  );
  return snapshot.openTickets.filter((ticket) => ids.has(ticket.id));
}
