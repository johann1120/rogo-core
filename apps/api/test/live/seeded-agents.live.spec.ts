// The live baseline (llm-provider-design D16, implementation plan 0.3): every
// seeded agent that reaches a real provider works on today's code. Today's
// other gates run the Null and fake agents only, so this is the one that would
// notice a provider change breaking a real agent.
//
// Nothing here is faked. Each agent runs one real harness turn and one real
// pipeline step, so a run spends a little OpenRouter money and needs Splash on
// mac01 up. A host that is down FAILS, naming the provider and its URL; it
// never skips, because a skipped baseline proves nothing.
//
// It runs inside the LOCAL api container (`pnpm test:live` from the repo
// root): the turn needs the container's harness runtimes and provider routes,
// the step its api, worker and database. The step runs on `sample-repo`, the
// local fixture, never on the manual rig's GitHub repository. Local does not
// seed it, so the run builds and registers it and removes both when it ends.

import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runPongTurn } from '../../scripts/harness-turn.js';
import {
  ensureSampleRepository,
  type ListedRepository,
  removeSampleRepository,
} from '../../scripts/sample-repo.js';
import {
  CATALOG_AGENT_IDS,
  HEADLESS_ACTIVITIES,
} from '../../src/agent-execution/core/assignments/global-default-policy.js';
import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import type { ProfilePermissionMode } from '../../src/agent-execution/core/domain/execution-profile.js';
import { mapAgentToConfig } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { CR_STEPS } from '../../src/change-requests/core/pipeline/step-tables.js';
import { type SharedHandles, wireSharedPorts } from '../../src/infrastructure/wiring.js';
import { getProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';

interface LiveAgent {
  readonly label: string;
  // The agent's id: a seeded row's fixed one, or a live row's, found or made
  // in `beforeAll` (plan 6.0).
  readonly id: () => string;
  // What the step's recorded cost must be. `priced`: a USD figure, charged or
  // estimated by the route. `free`: zero, a route with no key that nobody bills.
  readonly cost: 'priced' | 'free';
  // Whether its model entry is a preset (D8): its session and every request
  // then record the preset version the run started under (plan 3.3).
  readonly preset: boolean;
}

const LIVE_AGENTS: readonly LiveAgent[] = [
  {
    label: 'Splash producer',
    id: () => CATALOG_AGENT_IDS.headlessProducer,
    cost: 'free',
    preset: false,
  },
  // The OpenRouter producing row has no name in CATALOG_AGENT_IDS; this is the
  // fixed id the seed gives it.
  {
    label: 'OpenRouter producer',
    id: () => '00000000-0000-4000-8000-000000000043',
    cost: 'priced',
    preset: true,
  },
  {
    label: 'OpenRouter reviewer',
    id: () => CATALOG_AGENT_IDS.headlessReviewer,
    cost: 'priced',
    preset: true,
  },
  // Splash on its other two request formats (plan 6.0–6.2), each its own
  // provider row on Splash's URL — an entry's wire is fixed at create and a
  // served name is unique per provider.
  {
    label: 'Splash over Responses',
    id: () => wireAgentId('splash_responses'),
    cost: 'free',
    preset: false,
  },
  {
    label: 'Splash over Anthropic Messages',
    id: () => wireAgentId('splash_messages'),
    cost: 'free',
    preset: false,
  },
];

// The live rows (plan 6.0): Splash's served model on another format, under a
// provider of its own. Found or made through the api, so every save check
// runs; enabled while the spec runs and disabled after, never deleted — rows
// that have run are kept (D15), and a disabled provider leaves the readiness
// listing. An Anthropic Messages URL is the host root: the convention appends
// `/v1/messages`.
interface WireRow {
  readonly providerId: string;
  readonly wire: 'responses' | 'anthropic_messages';
  readonly label: string;
  // The efforts the format can say: `output_config.effort` has no `minimal`.
  readonly levels: readonly string[];
}

const WIRE_ROWS: readonly WireRow[] = [
  {
    providerId: 'splash_responses',
    wire: 'responses',
    label: 'Qwen3.8 27B Splash Responses',
    levels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    providerId: 'splash_messages',
    wire: 'anthropic_messages',
    label: 'Qwen3.8 27B Splash Messages',
    levels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  },
];
// The seeded Splash template: the live agents differ from its own agent only
// by their entry.
const SPLASH_TEMPLATE = 'headless-dsh-splash-qwen3-8';
// The seeded Splash entry's fixed id (`prisma/seed-agents.ts`).
const SPLASH_ENTRY_ID = '00000000-0000-4000-8000-000000000060';
const wireAgents = new Map<string, string>();

function wireAgentId(providerId: string): string {
  const id = wireAgents.get(providerId);
  if (id === undefined) throw new Error(`the live row '${providerId}' was not set up`);
  return id;
}

interface ProviderJson {
  readonly id: string;
  readonly disabled: boolean;
  readonly entries: readonly { id: string; servedName: string }[];
}

// The provider, its one entry and one agent on it, found or made; the agent's id.
async function ensureWireRow(row: WireRow): Promise<string> {
  const seeded = await getProviderRegistry().entryById(SPLASH_ENTRY_ID);
  if (seeded?.provider.baseURL == null) {
    throw new Error('the seeded Splash entry, or its URL on this box, is not in the database');
  }
  const splashEntry = seeded.entry;
  let base = seeded.provider.baseURL;
  while (base.endsWith('/')) base = base.slice(0, -1);
  if (row.wire === 'anthropic_messages' && base.endsWith('/v1')) base = base.slice(0, -3);

  const { data: providers } = await api<{ data: ProviderJson[] }>('GET', '/providers');
  let provider = providers.find((p) => p.id === row.providerId);
  if (provider === undefined) {
    const made = await api<{ data: ProviderJson }>('POST', '/providers', {
      id: row.providerId,
      kind: 'openai_compatible',
      baseUrl: base,
      wire: row.wire,
      keyed: false,
    });
    provider = made.data;
  }
  if (provider.disabled) {
    await api('PATCH', `/providers/${row.providerId}`, { disabled: false });
  }
  let entryId = provider.entries.find((e) => e.servedName === splashEntry.servedName)?.id;
  if (entryId === undefined) {
    const made = await api<{ data: { id: string } }>(
      'POST',
      `/providers/${row.providerId}/entries`,
      {
        servedName: splashEntry.servedName,
        label: row.label,
        family: splashEntry.family,
        contextWindow: splashEntry.contextWindow,
        levels: row.levels,
        // Qwen's sampling, as the Chat Completions entry has it.
        settings: { body: { ...splashEntry.settings.body } },
      },
    );
    entryId = made.data.id;
  }
  const found = await db().agent.findFirst({
    where: { modelEntryId: entryId },
    select: { id: true },
  });
  if (found !== null) return found.id;
  const made = await api<{ data: { id: string } }>('POST', '/agents', {
    type: 'model',
    description: `Live row (plan 6.0): ${row.label}, headless.`,
    configuration: { profile: SPLASH_TEMPLATE, modelEntryId: entryId },
  });
  return made.data.id;
}

// The first step of today's CR pipeline that a model runs headless, and the
// step right after it, read off the pipeline's own table so the spec follows
// it. The step after is parked on a person for these CRs: "delivered" means
// the workflow moved past the first step, and a second real model run would
// only be cancelled.
function firstAgentSteps(): { first: string; next: string } {
  const index = CR_STEPS.findIndex(
    (s) => s.kind === 'activity' && HEADLESS_ACTIVITIES.has(s.activityType),
  );
  const first = CR_STEPS.at(index);
  const next = CR_STEPS.at(index + 1);
  if (index < 0 || first?.kind !== 'activity' || next?.kind !== 'activity') {
    throw new Error(
      'the CR pipeline no longer starts with a headless step followed by another activity — update this spec',
    );
  }
  return { first: first.activityType, next: next.activityType };
}

const { first: FIRST_STEP, next: NEXT_STEP } = firstAgentSteps();

// The request says what the Null intake's canned assessment says, which is the
// intake result `/dev/change-requests` gives a CR that brings none. A request
// that disagrees with its own assessment is a contradiction the step argues
// with itself about: on 2026-09-30 Splash spent its whole output budget on one
// and never submitted.
const REQUIREMENTS = [
  '# README Status section',
  '',
  "Add a Status section to README.md that states the repository's purpose.",
  'No other file changes.',
].join('\n');

// A step on a local model takes minutes; its activity may run for 30.
const STEP_DEADLINE_MS = 30 * 60_000;
const CANCEL_DEADLINE_MS = 3 * 60_000;
const POLL_MS = 5000;

// docker-compose interpolates an unset host variable to the EMPTY string, so
// empty means unset here, as in `cr-test.ts`.
const envApiBase = process.env['ROGO_API_URL'];
const API_BASE =
  envApiBase === undefined || envApiBase === '' ? 'http://127.0.0.1:4500/api' : envApiBase;

async function api<T>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} → ${String(res.status)}: ${text}`);
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // fetch reports the socket's own error (ECONNREFUSED, ENOTFOUND) as the cause.
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : '';
  return `${error.message}${cause}`;
}

// The route an agent's model id names, probed before anything runs on it, so a
// host that is down fails here, by name, instead of deep inside a harness.
// The route comes from the provider rows, as a run's does; a provider with no
// row or no URL fails here, named by the registry.
async function probeRoute(model: string): Promise<string> {
  const route = await getProviderRegistry().route(model);
  const id = route.providerId;
  const key = new Map(Object.entries(process.env)).get(route.keyEnv);
  let res: Response;
  try {
    // An Anthropic Messages URL is the host root (plan 6.2).
    const list = route.wire === 'anthropic_messages' ? '/v1/models' : '/models';
    res = await fetch(`${route.baseURL}${list}`, {
      headers: key === undefined || key === '' ? {} : { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(`provider '${id}' at ${route.baseURL} is unreachable: ${reasonOf(error)}`);
  }
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(
      `provider '${id}' at ${route.baseURL} answered GET /models with ${String(res.status)}: ${body}`,
    );
  }
  return route.baseURL;
}

// The agent row as the executor reads it: the domain row, mapped the same way.
type RunnableConfig = AgentConfig & {
  model: string;
  authMode: NonNullable<AgentConfig['authMode']>;
};

async function headlessConfigOf(agent: LiveAgent): Promise<RunnableConfig> {
  const row = await getAgentService().findById(agent.id());
  if (row === null) throw new Error(`${agent.label} (${agent.id()}) is not in the database`);
  const config = mapAgentToConfig(row);
  if (config.mode !== 'headless' || config.model === null || config.authMode === null) {
    throw new Error(
      `${agent.label} (${row.name}) is not a runnable headless agent: mode ${String(config.mode)}, model ${String(config.model)}, authMode ${String(config.authMode)}`,
    );
  }
  return { ...config, model: config.model, authMode: config.authMode };
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

let handles: SharedHandles | undefined;
let sampleRepoId = '';
// Whether this run registered `sample-repo` itself, and so takes it away again.
let sampleRepoOwned = false;
// In every title this run gives a change request, so the safety net finds one
// whose create failed halfway, before the test learnt its id.
const RUN_STAMP = `test:live ${new Date().toISOString()}`;
// Change requests this run made and has not yet closed, for the safety net.
const open = new Set<string>();

function db(): SharedHandles['prisma'] {
  if (handles === undefined) throw new Error('ports not wired');
  return handles.prisma;
}

async function crRow(crId: string) {
  return db().changeRequest.findUniqueOrThrow({
    where: { id: crId },
    select: { status: true, crNumber: true, worktreePath: true },
  });
}

// Until the first step succeeded AND the workflow moved on to the next: that
// is the step delivered, past its commit. A failed or parked step fails here
// with what the record says, before the CR is cleaned up.
async function waitForDelivery(crId: string) {
  const deadline = Date.now() + STEP_DEADLINE_MS;
  for (;;) {
    const records = await db().activityRecord.findMany({
      where: { changeRequestId: crId },
      orderBy: { createdAt: 'asc' },
    });
    const step = records.findLast((r) => r.activityType === FIRST_STEP);
    if (step?.status === 'failed' || step?.status === 'blocked') {
      throw new Error(
        `${FIRST_STEP} ended ${step.status}: ${String(step.errorMessage)} (submits ${String(step.submitAttempts)}, last rejection: ${String(step.lastRejection)})`,
      );
    }
    const movedOn = records.some((r) => r.activityType === NEXT_STEP);
    if (step?.status === 'success' && movedOn) return step;
    const { status } = await crRow(crId);
    if (status === 'blocked' || status === 'failed' || status === 'cancelled') {
      throw new Error(`the change request went ${status} before ${FIRST_STEP} delivered`);
    }
    if (Date.now() > deadline) {
      throw new Error(
        `${FIRST_STEP} still ${step?.status ?? 'not started'} after ${String(STEP_DEADLINE_MS / 60_000)} min (CR ${status})`,
      );
    }
    await sleep(POLL_MS);
  }
}

async function waitForStatus(crId: string, wanted: string): Promise<string> {
  const deadline = Date.now() + CANCEL_DEADLINE_MS;
  for (;;) {
    const { status } = await crRow(crId);
    if (status === wanted || Date.now() > deadline) return status;
    await sleep(2000);
  }
}

// The cancel's cleanup is the workflow's and comes after the row says
// `cancelled`: on 2026-10-02 the api set the status at 18:05:57.2 and the
// workflow cancelled the open ticket at 18:05:59.3. Until the worktree is gone
// and no ticket is pending, or the cancel deadline; what is left is returned.
async function waitForCleanup(crId: string) {
  const deadline = Date.now() + CANCEL_DEADLINE_MS;
  for (;;) {
    const { worktreePath } = await crRow(crId);
    const pending = await db().interactiveTicket.findMany({
      where: { changeRequestId: crId, status: 'pending' },
    });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the CR row's own path
    const left = (worktreePath !== null && existsSync(worktreePath)) || pending.length > 0;
    if (!left || Date.now() > deadline) return { worktreePath, pending };
    await sleep(1000);
  }
}

// Best effort, for a CR a failed test left open: cancel it the way the UI
// does, give the workflow time to close, then delete it — which also stops a
// workflow still running and removes the worktree.
async function discard(crId: string): Promise<void> {
  try {
    await api('POST', `/change-requests/${crId}/cancel`);
    await waitForStatus(crId, 'cancelled');
  } catch {
    // Already closed, or never started: the delete below still removes it.
  }
  await api('DELETE', `/change-requests/${crId}`);
  open.delete(crId);
}

beforeAll(async () => {
  handles = await wireSharedPorts();
  const sample = await ensureSampleRepository(async () => {
    const { data } = await api<{ data: ListedRepository[] }>('GET', '/repositories');
    return data;
  });
  sampleRepoId = sample.id;
  sampleRepoOwned = sample.owned;
  for (const row of WIRE_ROWS) wireAgents.set(row.providerId, await ensureWireRow(row));
  // The rows were made through the api; this process's registry read them
  // before, and keeps what it read for 30 s.
  getProviderRegistry().invalidate?.();
});

afterAll(async () => {
  if (handles === undefined) return;
  for (const row of WIRE_ROWS) {
    try {
      await api('PATCH', `/providers/${row.providerId}`, { disabled: true });
    } catch {
      // Never made (its setup failed first): nothing to disable.
    }
  }
  const stamped = await db().changeRequest.findMany({
    where: { title: { contains: RUN_STAMP } },
    select: { id: true },
  });
  for (const { id } of stamped) open.add(id);
  for (const crId of open) await discard(crId);
  if (sampleRepoOwned) await removeSampleRepository();
  await handles.stopEventDelivery();
  await handles.database.close();
  handles.redisClient.disconnect();
  await handles.temporalConnection.close();
  // The tool host's listener keeps the process alive otherwise.
  await handles.sessionToolHost.close();
});

for (const agent of LIVE_AGENTS) {
  describe(agent.label, () => {
    it('answers one real harness turn on its own settings', async ({ annotate }) => {
      const config = await headlessConfigOf(agent);
      const url = await probeRoute(config.model);
      const { result, durationMs } = await runPongTurn({
        harness: config.harness,
        model: config.model,
        authMode: config.authMode,
        ...(config.permissionMode !== null && {
          permissionMode: config.permissionMode as ProfilePermissionMode,
        }),
        ...(config.effort !== null && { effort: config.effort }),
        contextWindow: config.contextWindow,
      });
      await annotate(
        JSON.stringify({
          agent: config.name,
          route: url,
          model: result.model,
          answeredModel: result.answeredModel ?? null,
          finalText: result.finalText,
          usage: result.usage,
          totalCostUsd: result.totalCostUsd,
          durationMs,
        }),
        'harness turn',
      );
      expect(result.finalText).toContain('PONG');
      expect(result.usage.inputTokens).toBeGreaterThan(0);
      expect(result.usage.outputTokens).toBeGreaterThan(0);
    });

    it(`delivers ${FIRST_STEP}, the first agent step, on sample-repo`, async ({ annotate }) => {
      const config = await headlessConfigOf(agent);
      const url = await probeRoute(config.model);

      // Made the way the harnesses make theirs: with an intake result, and the
      // pins carried in, written at the CR's own scope. Started apart, so a
      // start that fails leaves a CR the safety net knows about.
      const { data: cr } = await api<{ data: { id: string; crNumber: number } }>(
        'POST',
        '/dev/change-requests',
        {
          repositoryId: sampleRepoId,
          title: `${RUN_STAMP} ${agent.label}`,
          requirements: REQUIREMENTS,
          autoMerge: false,
          assignments: [
            { activityType: FIRST_STEP, agentId: agent.id() },
            { activityType: NEXT_STEP, agentId: CATALOG_AGENT_IDS.human },
          ],
        },
      );
      open.add(cr.id);
      await api('POST', `/change-requests/${cr.id}/start`);

      const step = await waitForDelivery(cr.id);
      const sessions = await db().agentSession.findMany({ where: { activityRecordId: step.id } });
      const requests = await db().modelRequest.findMany({ where: { activityRecordId: step.id } });
      const costs = sessions.map((s) => (s.apiCostUsd === null ? null : s.apiCostUsd.toNumber()));
      await annotate(
        JSON.stringify({
          agent: config.name,
          route: url,
          cr: cr.crNumber,
          step: FIRST_STEP,
          durationMs:
            step.startedAt !== null && step.completedAt !== null
              ? step.completedAt.getTime() - step.startedAt.getTime()
              : null,
          sessions: sessions.map((s) => ({
            model: s.model,
            answeredModel: s.answeredModel,
            tokensInput: s.tokensInput,
            tokensOutput: s.tokensOutput,
            apiCostUsd: s.apiCostUsd?.toString() ?? null,
            presetVersion: s.presetVersion,
          })),
          requestPresetVersions: [...new Set(requests.map((r) => r.presetVersion))],
          requests: requests.length,
          requestTokens: sum(
            requests.map((r) => r.tokensUncachedInput + r.tokensCachedInput + r.tokensOutput),
          ),
          requestCostSources: [...new Set(requests.map((r) => r.costSource))],
        }),
        'pipeline step',
      );

      // Delivered, by the agent it was pinned to.
      expect(step.status).toBe('success');
      expect(step.agentId).toBe(agent.id());
      // Usage recorded, on the session and per request.
      expect(sessions.length).toBeGreaterThan(0);
      expect(sum(sessions.map((s) => s.tokensInput))).toBeGreaterThan(0);
      expect(sum(sessions.map((s) => s.tokensOutput))).toBeGreaterThan(0);
      expect(requests.length).toBeGreaterThan(0);
      expect(sum(requests.map((r) => r.tokensOutput))).toBeGreaterThan(0);
      // Cost: priced on a billed route, zero on a free one.
      if (agent.cost === 'priced') {
        for (const cost of costs) expect(cost).toBeGreaterThan(0);
      } else {
        for (const cost of costs) expect(cost).toBe(0);
      }

      // The preset version each run started under (D8): on a preset, on the
      // session and every request; on a plain model, nowhere.
      for (const version of [
        ...sessions.map((s) => s.presetVersion),
        ...requests.map((r) => r.presetVersion),
      ]) {
        if (agent.preset) expect(version).toMatch(/\S/);
        else expect(version).toBeNull();
      }

      // Cancelled the way the UI cancels, and the cancel cleaned up after itself.
      await api('POST', `/change-requests/${cr.id}/cancel`);
      expect(await waitForStatus(cr.id, 'cancelled')).toBe('cancelled');
      const { worktreePath, pending } = await waitForCleanup(cr.id);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the CR row's own path
      if (worktreePath !== null) expect(existsSync(worktreePath)).toBe(false);
      expect(pending).toEqual([]);
      await api('DELETE', `/change-requests/${cr.id}`);
      open.delete(cr.id);
    });
  });
}
