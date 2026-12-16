import type {
  Activity,
  Agent,
  EffectiveAssignmentRow,
  ExecutionProfileDto,
} from '@rogo/api-schemas';

import { isPanelMember } from '@/change-requests/lib/panel';
import type { ActivityRecordRow, CrSnapshot } from '@/change-requests/lib/snapshotTypes';

import type { LockedRun } from '../../../app/(authed)/(admin)/(change-requests)/activities/StepRow';

interface ListEnvelope<T> {
  data: T[];
  nextCursor: string | null;
}
interface DataEnvelope<T> {
  data: T;
}

export interface CrExecutionData {
  repositoryId: string;
  rows: EffectiveAssignmentRow[];
  activities: Activity[];
  agents: Agent[];
  profiles: ExecutionProfileDto[];
  lockedRuns: Map<string, LockedRun>;
}

// `snapshot` is optional — the CR detail page already has one and passes it
// through rather than fetching it twice; the
// `/activities` sub-page has none yet and fetches its own.
export async function readCrExecutionData(
  read: <T>(path: string) => Promise<T>,
  crId: string,
  snapshot?: CrSnapshot,
): Promise<CrExecutionData> {
  let resolvedSnapshot = snapshot;
  if (resolvedSnapshot === undefined) {
    const res = await read<DataEnvelope<CrSnapshot>>(`/api/change-requests/${crId}/snapshot`);
    resolvedSnapshot = res.data;
  }
  const repositoryId = resolvedSnapshot.changeRequest.repositoryId;

  const [activitiesRes, agentsRes, profilesRes, effectiveRes] = await Promise.all([
    read<ListEnvelope<Activity>>('/api/activities?limit=100'),
    read<ListEnvelope<Agent>>('/api/agents?limit=100'),
    read<DataEnvelope<ExecutionProfileDto[]>>('/api/agents/execution-profiles'),
    read<DataEnvelope<EffectiveAssignmentRow[]>>(
      `/api/activity-assignments/effective?scopeLevel=change_request&scopeId=${crId}`,
    ),
  ]);

  const stageByType = new Map(activitiesRes.data.map((a) => [a.activityType, a.stage]));
  const lockedRuns = buildLockedRuns(
    resolvedSnapshot.crActivityRecords,
    agentsRes.data,
    stageByType,
  );

  return {
    repositoryId,
    rows: effectiveRes.data,
    activities: activitiesRes.data,
    agents: agentsRes.data,
    profiles: profilesRes.data,
    lockedRuns,
  };
}

// Locks a row only for a CR-level step (stage !== 'implementation') — a
// per-phase step (developer, code review, …) stays editable no matter how
// many phases already ran, because the NEXT phase is what an override
// changes (Design plan, Phase 5 notes). One record per activityType: the
// latest completed attempt — the step's own, never a panel member's: a
// panel's step is delivered by its consolidator, the row's agent
// (review-panels 5.1).
export function buildLockedRuns(
  records: readonly ActivityRecordRow[],
  agents: readonly Agent[],
  stageByType: ReadonlyMap<string, string | null>,
): Map<string, LockedRun> {
  const byType = new Map<string, ActivityRecordRow>();
  for (const record of records) {
    if (record.completedAt === null) continue;
    if (isPanelMember(record)) continue;
    if (stageByType.get(record.activityType) === 'implementation') continue;
    const existing = byType.get(record.activityType);
    if (!existing || (existing.completedAt ?? '') < record.completedAt) {
      byType.set(record.activityType, record);
    }
  }

  const lockedRuns = new Map<string, LockedRun>();
  for (const [activityType, record] of byType) {
    const agent = agents.find((a) => a.id === record.agentId);
    // `inputData.execution = { harness, model, effort }`, recorded at run
    // start; a record from before it reads blank, not a guess.
    const execution = readExecution(record.inputData);
    lockedRuns.set(activityType, {
      agentName: agent?.name ?? 'unknown agent',
      completedAt: record.completedAt,
      harness: execution?.harness ?? null,
      model: execution?.model ?? null,
      effort: execution?.effort ?? null,
    });
  }
  return lockedRuns;
}

function readExecution(
  inputData: Record<string, unknown> | null,
): { harness: string | null; model: string | null; effort: string | null } | null {
  const execution = inputData?.['execution'];
  if (typeof execution !== 'object' || execution === null) return null;
  const record = execution as Record<string, unknown>;
  return {
    harness: typeof record['harness'] === 'string' ? record['harness'] : null,
    model: typeof record['model'] === 'string' ? record['model'] : null,
    effort: typeof record['effort'] === 'string' ? record['effort'] : null,
  };
}
