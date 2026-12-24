import { setTimeout as sleep } from 'node:timers/promises';
import type { CrState } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  CATALOG_AGENT_IDS,
  SYSTEM_ACTIVITIES,
} from '../../src/agent-execution/core/assignments/global-default-policy.js';
import type { BenchEvent } from '../../src/run-insights/core/bench/framework/protocol.js';
import type { Api } from './stack.js';

interface Fixture {
  name: string;
  url: string;
  clonePath: string;
  verify(crNumber: number): Promise<string>;
  removeIntake(id: string, customerId: string, workItemId: string): Promise<void>;
  dispose(): Promise<void>;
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
  crActivityRecords: unknown[];
  phases: { activityRecords: unknown[]; phase: { status: string } }[];
  openTickets: { status: string; activityType: string }[];
}

interface Intake {
  intake: { status: string; verdict: string | null; submittedVersion: number | null };
}

interface Activity {
  activityType: string;
  mode: string;
  isActive: boolean;
}

export function smokeAssignments(rows: Activity[]) {
  const names = new Set(
    rows.filter((row) => row.isActive && row.mode === 'agent').map((row) => row.activityType),
  );
  names.add('cr_intake');
  if (!names.has('developer')) throw new Error('Incomplete activity catalog');
  return [...names].map((activityType) => ({
    activityType,
    agentId: SYSTEM_ACTIVITIES.includes(activityType)
      ? CATALOG_AGENT_IDS.system
      : CATALOG_AGENT_IDS.nullAgent,
  }));
}

async function waitForIntake(api: Api, intakeId: string, customerId: string, signal: AbortSignal) {
  const deadline = Date.now() + 45_000;
  for (;;) {
    if (Date.now() >= deadline) throw new Error('Intake did not submit in 45 seconds');
    const {
      data: { intake },
    } = await api<{ data: Intake }>(`/cr-intake/intakes/${intakeId}?customerId=${customerId}`, {
      signal,
    });
    if (
      intake.status === 'submitted' &&
      intake.verdict === 'proceed' &&
      intake.submittedVersion !== null
    ) {
      return intake.submittedVersion;
    }
    if (['failed', 'cancelled', 'submitted', 'closed'].includes(intake.status))
      throw new Error(`Intake ended ${intake.status}`);
    await sleep(500, undefined, { signal });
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

async function waitForCr(
  snapshot: () => Promise<Snapshot>,
  signal: AbortSignal,
  release: () => Promise<unknown>,
) {
  let requested = false;
  let progress = '';
  let lastChange = Date.now();
  for (;;) {
    const state = await snapshot();
    const status = state.changeRequest.status;
    const marker = JSON.stringify([
      status,
      state.phases.map((p) => p.phase.status),
      state.crActivityRecords.length,
      state.phases.map((p) => p.activityRecords.length),
    ]);
    if (progress !== marker) {
      progress = marker;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= 45_000)
      throw new Error(`No CR progress in 45 seconds at ${status}`);
    if (completed(state)) break;
    if (repositoryStop(state)) {
      if (!requested) await release();
      requested = true;
    } else if (['blocked', 'cancelled', 'failed', 'paused'].includes(status))
      throw new Error(`CR ended ${status}`);
    const ticket = state.openTickets.find((t) => t.status === 'pending');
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
  let stage = 'fixture';
  try {
    signal.throwIfAborted();
    const { data: activities } = await api<{ data: Activity[] }>('/activities?limit=100', {
      signal,
    });
    if (activities.length >= 100) throw new Error('Activity catalog may be truncated');
    const assignments = smokeAssignments(activities);
    const name = fixture.name;
    const clientId = await create('/clients', { name });
    cleanup.push(() => remove(`/clients/${clientId}`));
    const customerId = await create('/customers', { name, clientId });
    const productId = await create('/products', { name, customerId });
    const projectId = await create('/projects', { name, productId });
    const repositoryId = await create('/repositories', {
      name: 'sample-repo',
      projectId,
      repoUrl: fixture.url,
      clonePath: fixture.clonePath,
      defaultBranch: 'develop',
    });
    stage = 'request';
    const workItemId = await create('/work-items', {
      clientId,
      customerId,
      kind: 'request',
      title: 'Exercise sample repository change',
      description: 'Add one functional area to the sample repository.',
      projectIds: [projectId],
    });
    cleanup.push(() => remove(`/work-items/${workItemId}?customerId=${customerId}`));
    stage = 'intake';
    const intakeId = await create('/dev/cr-intake/intakes', {
      customerId,
      workItemId,
      assignments,
      stepParameters: { nullScenario: 'one_cr' },
    });
    cleanup.push(() => fixture.removeIntake(intakeId, customerId, workItemId));
    emit({ event: 'intake', runId, scenario, intakeId });
    let approved = false;
    cleanup.push(async () => {
      if (!approved)
        await api(`/cr-intake/intakes/${intakeId}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ customerId }),
          signal: AbortSignal.timeout(3000),
        });
    });
    const version = await waitForIntake(api, intakeId, customerId, signal);
    stage = 'approval';
    const created = await post<{ changeRequestId: string }[]>(
      `/dev/cr-intake/intakes/${intakeId}/approve`,
      { customerId, version, autoMerge: true, targetBranch: 'develop', start: false },
    );
    approved = true;
    for (const row of created)
      cleanup.push(() => remove(`/change-requests/${row.changeRequestId}`));
    if (created.length !== 1 || !created[0]) throw new Error('Expected exactly one CR');
    crId = created[0].changeRequestId;
    const route = `/change-requests/${crId}`;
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
    await waitForCr(snapshot, signal, () => api(`${route}/release`, { method: 'POST', signal }));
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
  return { scenario, crId, landed, elapsedMs: Date.now() - started, errors };
}
