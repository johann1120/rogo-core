// What the design bench reads from the stack it runs on (post-deploy-bench 1.2): the api's
// routes (`ROGO_API_URL`, the container-internal base with `/api`), the seed library behind
// `/dev/seeds`, the deployed identity behind `GET /api/deployment`, the config beside the CLI and a
// CR's timing report and records from the database. Script-side adapters of the framework's ports;
// the CLI is stack-agnostic — `scripts/design-bench.sh` points it at local or develop.

import { readFile } from 'node:fs/promises';
import type { PrismaClient } from '@prisma/client';
import { isRecord } from '@rogo/api-schemas/primitives';
import { computeAgentName } from '../../src/agent-execution/core/domain/agent-name.js';
import {
  AGENT_ENTRY_SELECT,
  nameAttributes,
} from '../../src/agent-execution/infrastructure/data/prisma/agent-entry-label.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import {
  parseSuiteConfig,
  type SuiteConfig,
} from '../../src/run-insights/core/bench/framework/config.js';
import type {
  BenchRecord,
  ObservedIdentity,
  RecordExecution,
  RecordFailure,
} from '../../src/run-insights/core/bench/framework/domain.js';
import type {
  BenchEvidence,
  ScenarioSource,
  StackIdentity,
} from '../../src/run-insights/core/bench/framework/ports.js';
import { timingReport } from '../cr-timing.js';
import type { CrWatch, SeedLibrary, SeedListing } from './drivers.js';

// docker-compose interpolates an unset host var to the EMPTY STRING, which `??` does not catch.
export function apiBaseOf(env: NodeJS.ProcessEnv): string {
  const base = env['ROGO_API_URL'];
  return base === undefined || base === '' ? 'http://localhost:4500/api' : base;
}

export type Api = <T>(route: string, init?: RequestInit) => Promise<T>;

export function apiClient(base: string): Api {
  return async <T>(route: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${base}${route}`, {
      headers: { 'content-type': 'application/json' },
      ...init,
    });
    if (!res.ok) {
      throw new Error(
        `${init?.method ?? 'GET'} ${route} → ${String(res.status)}: ${await res.text()}`,
      );
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  };
}

export function apiSeedLibrary(api: Api): SeedLibrary {
  return {
    async list() {
      const { data } = await api<{ data: SeedListing[] }>('/dev/seeds');
      return data;
    },
    async remove(repo, scenario, step) {
      await api(`/dev/seeds/${repo}/${scenario}/${step}`, { method: 'DELETE' });
    },
  };
}

/** The slice of `GET /api/deployment`'s `data` the bench reads. */
interface DeploymentSlice {
  workingTree: boolean;
  running: { apiSha: string | null };
  images: { buildId: string | null; runningHere: boolean }[];
  runningOffPage: { buildId: string | null; runningHere: boolean }[];
}

/** The api's deployed identity, and this process's own DEPLOY_SHA (the image the worker runs). */
export function apiStackIdentity(api: Api, ownSha: string | null): StackIdentity {
  return {
    async observe(): Promise<ObservedIdentity> {
      const { data } = await api<{ data: DeploymentSlice }>('/deployment?tracks=all&size=50');
      const running = [...data.images, ...data.runningOffPage].find((row) => row.runningHere);
      return {
        at: new Date().toISOString(),
        apiSha: data.running.apiSha,
        buildId: running?.buildId ?? null,
        ownSha,
        workingTree: data.workingTree,
      };
    },
  };
}

// A commit SHA, short or full. Anything else names no commit: `unknown` (env.ts's default), and the
// local stack's `dev` (docker-compose.yml's `${DEPLOY_SHA:-dev}`) — a working tree, as
// `DeploymentInfoService` reads it, which a `--sha HEAD` must not be held against.
const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

/** `DEPLOY_SHA`, or null where it names no commit (`unknown`, `dev`, unset). */
export function ownShaOf(env: NodeJS.ProcessEnv): string | null {
  const sha = env['DEPLOY_SHA'];
  return sha !== undefined && COMMIT_SHA.test(sha) ? sha : null;
}

export function jsonScenarioSource(file: string): ScenarioSource {
  return {
    async load(): Promise<SuiteConfig> {
      // The bench's own config, beside the CLI (or `--config`).
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      return parseSuiteConfig(JSON.parse(await readFile(file, 'utf8')));
    },
  };
}

function executionOf(inputData: unknown): Omit<RecordExecution, 'agentName'> | null {
  const execution = isRecord(inputData) ? inputData['execution'] : undefined;
  if (!isRecord(execution)) return null;
  const fields = new Map(Object.entries(execution));
  const text = (key: string): string | null => {
    const value = fields.get(key);
    return typeof value === 'string' ? value : null;
  };
  return {
    agentId: text('agentId'),
    harness: text('harness'),
    model: text('model'),
    effort: text('effort'),
  };
}

/**
 * A record's failure as its row keeps it (0.6): null when it carries none — no class, no message,
 * no cause chain. The class and the chain's names are the typed part; the message is for reading.
 */
export function failureOf(row: {
  errorMessage: string | null;
  failureClass: unknown;
  errorDetail: unknown;
}): RecordFailure | null {
  const typed = isRecord(row.failureClass) ? row.failureClass : null;
  const text = (key: string): string | null => {
    const value = typed === null ? undefined : new Map(Object.entries(typed)).get(key);
    return typeof value === 'string' ? value : null;
  };
  const kind = text('kind');
  const source = text('source');
  const detail = text('detail');
  const failureClass =
    kind === null || source === null || detail === null ? null : { kind, source, detail };
  const errorNames = Array.isArray(row.errorDetail)
    ? row.errorDetail.flatMap((link: unknown) =>
        isRecord(link) && typeof link['name'] === 'string' ? [link['name']] : [],
      )
    : [];
  if (failureClass === null && row.errorMessage === null && errorNames.length === 0) return null;
  return { failureClass, errorMessage: row.errorMessage, errorNames };
}

/** A CR's timing report (`PrismaCrTiming`, as `cr:timing`), records and base SHA. */
export function prismaBenchEvidence(prisma: PrismaClient): BenchEvidence {
  return {
    async read(crId) {
      const timing = await timingReport(prisma, crId);
      const rows = await prisma.activityRecord.findMany({
        where: { changeRequestId: crId },
        select: {
          activityType: true,
          status: true,
          createdAt: true,
          outputData: true,
          inputData: true,
          errorMessage: true,
          failureClass: true,
          errorDetail: true,
        },
      });
      const executions = rows.map((row) => executionOf(row.inputData));
      const agentIds = [
        ...new Set(executions.flatMap((e) => (e?.agentId == null ? [] : [e.agentId]))),
      ];
      const agents = await prisma.agent.findMany({
        where: { id: { in: agentIds } },
        include: { modelEntry: AGENT_ENTRY_SELECT },
      });
      const names = new Map(
        agents.map((agent) => [agent.id, computeAgentName({ ...agent, ...nameAttributes(agent) })]),
      );
      const records: BenchRecord[] = rows.map((row, at) => {
        const execution = executions.at(at) ?? null;
        return {
          activityType: row.activityType,
          status: row.status,
          createdAt: row.createdAt.toISOString(),
          outputData: row.outputData,
          failure: failureOf(row),
          execution:
            execution === null
              ? null
              : {
                  ...execution,
                  agentName:
                    execution.agentId === null ? null : (names.get(execution.agentId) ?? null),
                },
        };
      });
      const cr = await prisma.changeRequest.findUnique({
        where: { id: crId },
        select: { baseSha: true },
      });
      return { timing, records, baseSha: cr?.baseSha ?? null };
    },
  };
}

/** The slice of `GET /change-requests/:id/snapshot`'s `data` the driver follows. */
interface SnapshotSlice {
  changeRequest: { status: string };
  workflowDefinition?: { steps?: WorkflowStepRow[] } | null;
  crActivityRecords?: { activityType: string }[];
}

/** A run's CR followed through the api: its snapshot as progress, and its cancel. */
export function apiCrWatch(api: Api): CrWatch {
  return {
    async progress(crId) {
      const { data } = await api<{ data: SnapshotSlice }>(`/change-requests/${crId}/snapshot`);
      return {
        status: data.changeRequest.status,
        steps: data.workflowDefinition?.steps ?? [],
        recordTypes: (data.crActivityRecords ?? []).map((record) => record.activityType),
      };
    },
    async cancel(crId) {
      await api(`/change-requests/${crId}/cancel`, { method: 'POST' });
    },
  };
}
