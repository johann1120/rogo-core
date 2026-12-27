import { setTimeout as sleep } from 'node:timers/promises';
import { type CrState, submitAssessmentSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  CATALOG_AGENT_IDS,
  globalDefaultPolicy,
  HEADLESS_ACTIVITIES,
} from '../../src/agent-execution/core/assignments/global-default-policy.js';
import type { BenchEvent } from '../../src/run-insights/core/bench/framework/protocol.js';
import { sampleAssessment } from './sample-assessment.js';
import type { Api } from './stack.js';

interface Fixture {
  url: string;
  clonePath: string;
  verify(crNumber: number): Promise<string>;
  dispose(): Promise<void>;
}

interface RecordSummary {
  activityType: string;
  status: string;
  agentId: string | null;
  session?: { model: string | null } | null;
  lastProgressAt?: string | null;
}

interface Snapshot {
  projection?: { state: Pick<CrState, 'control' | 'park'> };
  changeRequest: {
    status: string;
    repositoryId: string;
    crNumber: number;
    targetBranch: string;
    autoMerge: boolean;
  };
  crActivityRecords: RecordSummary[];
  phases: { activityRecords: RecordSummary[]; phase: { status: string } }[];
  openTickets: { id: string; status: string; activityType: string }[];
}

interface Assignment {
  activityType: string;
  effective: { agentId: string | null } | null;
}

const SHYFOX_CLIENT_ID = '00000000-0000-4000-8000-000000000101';

async function testProject(api: Api, signal: AbortSignal): Promise<string> {
  const child = async (route: string, name: string) => {
    const { data } = await api<{ data: { id: string; name: string }[] }>(route, { signal });
    const row = data.find((entry) => entry.name === name);
    if (!row) throw new Error(`Missing ${name} at ${route}`);
    return row.id;
  };
  const customerId = await child(`/clients/${SHYFOX_CLIENT_ID}/customers`, 'shyfox');
  const productId = await child(`/customers/${customerId}/products`, 'rogo-mvp-test');
  return child(`/products/${productId}/projects`, 'rogo-mvp-test');
}

async function verifyAssignments(api: Api, repositoryId: string, signal: AbortSignal) {
  const { data } = await api<{ data: Assignment[] }>(
    `/activity-assignments/effective?scopeLevel=repository&scopeId=${repositoryId}`,
    { signal },
  );
  const { defaultAgentFor } = globalDefaultPolicy('dsh');
  for (const type of HEADLESS_ACTIVITIES) {
    const actual = data.find((row) => row.activityType === type)?.effective?.agentId;
    if (!actual || actual === CATALOG_AGENT_IDS.nullAgent || actual !== defaultAgentFor(type))
      throw new Error(`Unexpected stable assignment for ${type}`);
  }
}

function completed(state: Snapshot) {
  if (state.changeRequest.status !== 'completed') return false;
  if (state.phases.length === 0 || state.phases.some((p) => p.phase.status !== 'completed'))
    throw new Error('Incomplete phases');
  return true;
}

function repositoryStop(snapshot: Snapshot) {
  const state = snapshot.projection?.state;
  const park = state?.park;
  return (
    snapshot.changeRequest.status === 'paused' &&
    state?.control.paused === false &&
    park?.kind === 'stop_point' &&
    park.cause.kind === 'system' &&
    park.cause.code === 'repository_stop_policy'
  );
}

function modelEvidence(records: RecordSummary[]) {
  const success = records.filter((row) => row.status === 'success');
  const runs = success.flatMap((row) =>
    row.session?.model ? [{ activity: row.activityType, model: row.session.model }] : [],
  );
  for (const role of [
    'solution_architect',
    'release_planner',
    'developer',
    'code_review',
    'design_review',
    'plan_review',
  ]) {
    if (!runs.some((run) => run.activity === role || run.activity.startsWith(`${role}_l`)))
      throw new Error(`Missing model evidence for ${role}`);
  }
  if (!success.some((row) => row.activityType === 'local_verification'))
    throw new Error('Missing local verification');
  if (
    !success.some(
      (row) => row.activityType === 'remote_ci' && row.agentId === CATALOG_AGENT_IDS.system,
    )
  )
    throw new Error('Missing local sample regression');
  return runs;
}

function progressOf(state: Snapshot) {
  const records = [...state.crActivityRecords, ...state.phases.flatMap((p) => p.activityRecords)];
  if (records.some((row) => row.agentId === CATALOG_AGENT_IDS.nullAgent))
    throw new Error('Sample ran with a Null agent');
  const marker = JSON.stringify([
    state.changeRequest.status,
    state.phases.map((p) => p.phase.status),
    records.map((row) => [row.activityType, row.status, row.lastProgressAt]),
  ]);
  return { records, marker };
}

async function releaseIfStopped(
  state: Snapshot,
  requested: boolean,
  release: () => Promise<unknown>,
) {
  if (repositoryStop(state)) {
    if (!requested) await release();
    return true;
  }
  const status = state.changeRequest.status;
  if (['blocked', 'cancelled', 'failed', 'paused'].includes(status))
    throw new Error(`CR ended ${status}`);
  return requested;
}

async function waitForCr(
  snapshot: () => Promise<Snapshot>,
  signal: AbortSignal,
  release: () => Promise<unknown>,
  approve: (ticketId: string) => Promise<unknown>,
) {
  const approved = new Set<string>();
  let requested = false;
  let progress = '';
  let lastChange = Date.now();
  for (;;) {
    const state = await snapshot();
    const status = state.changeRequest.status;
    const { records, marker } = progressOf(state);
    if (progress !== marker) {
      progress = marker;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= 15 * 60_000)
      throw new Error(`No CR progress in 15 minutes at ${status}`);
    if (completed(state)) return modelEvidence(records);
    const ticket = state.openTickets.find((t) => t.status === 'pending');
    if (ticket?.activityType === 'integration_review') {
      if (!approved.has(ticket.id)) {
        modelEvidence(records);
        await approve(ticket.id);
        approved.add(ticket.id);
      }
      await sleep(1000, undefined, { signal });
      continue;
    }
    requested = await releaseIfStopped(state, requested, release);
    if (ticket) throw new Error(`Unexpected ticket for ${ticket.activityType}`);
    await sleep(1000, undefined, { signal });
  }
}

export async function runCrSmoke(
  api: Api,
  fixture: Fixture,
  runId: string,
  emit: (event: BenchEvent) => void,
  signal: AbortSignal,
) {
  const scenario = 'sample-repo/cr-smoke';
  const cleanup: (() => Promise<unknown>)[] = [() => fixture.dispose()];
  const errors: string[] = [];
  const started = Date.now();
  const post = async <T>(route: string, body: object) => {
    const { data } = await api<{ data: T }>(route, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
    return data;
  };
  const create = async (route: string, body: object) => {
    const { id } = await post<{ id: string }>(route, body);
    return id;
  };
  const remove = (route: string) =>
    api(route, { method: 'DELETE', signal: AbortSignal.timeout(3000) });
  let crId: string | undefined;
  let landed: string | undefined;
  let runs: { activity: string; model: string }[] = [];
  let stage = 'fixture';
  try {
    signal.throwIfAborted();
    const projectId = await testProject(api, signal);
    const repositoryId = await create('/repositories', {
      name: 'sample-repo',
      projectId,
      repoUrl: fixture.url,
      clonePath: fixture.clonePath,
      defaultBranch: 'develop',
    });
    cleanup.push(() => remove(`/repositories/${repositoryId}`));
    await verifyAssignments(api, repositoryId, signal);
    stage = 'create';
    const assessment = submitAssessmentSchema.parse(sampleAssessment);
    crId = await create('/dev/change-requests', {
      repositoryId,
      title: 'Report NaN as "not a number" in checkNumber, with node:test coverage',
      requirements: assessment.request.restated.join('\n'),
      intakeResult: assessment,
      assignments: [{ activityType: 'remote_ci', agentId: CATALOG_AGENT_IDS.system }],
      kind: assessment.request.kind,
      targetBranch: 'develop',
      autoMerge: true,
      start: false,
    });
    const route = `/change-requests/${crId}`;
    cleanup.push(() => remove(route));
    const snapshot = async () => {
      const { data } = await api<{ data: Snapshot }>(`${route}/snapshot`, { signal });
      return data;
    };
    const { changeRequest: cr } = await snapshot();
    if (
      cr.repositoryId !== repositoryId ||
      cr.targetBranch !== 'develop' ||
      !cr.autoMerge ||
      cr.status !== 'draft'
    )
      throw new Error('Unexpected CR target or state');
    emit({ event: 'cr', runId, scenario, crId, crNumber: cr.crNumber });
    stage = 'workflow';
    signal.throwIfAborted();
    await api(`${route}/start`, { method: 'POST', signal });
    runs = await waitForCr(
      snapshot,
      signal,
      () => api(`${route}/release`, { method: 'POST', signal }),
      (ticketId) =>
        post(`${route}/tickets/${ticketId}/resolve`, {
          outcome: 'approved',
          comments: 'Approved by the post-deploy sample run',
        }),
    );
    stage = 'merge';
    landed = await fixture.verify(cr.crNumber);
  } catch (error) {
    errors.push(`${stage} — ${errorMessage(error)}`);
  } finally {
    for (const dispose of cleanup.toReversed()) {
      try {
        await dispose();
      } catch (error) {
        errors.push(`cleanup — ${errorMessage(error)}`);
      }
    }
  }
  return { scenario, crId, landed, runs, elapsedMs: Date.now() - started, errors };
}
