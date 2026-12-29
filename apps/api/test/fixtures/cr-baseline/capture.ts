// What the UI and the MCP tools serve for one seeded change request (_plans/one-cr-store.md,
// Phase 1.2), read through the routes and the services behind the tools, on the fakes:
//
//   detail       GET /api/change-requests/:id — the row the CR page opens with
//   snapshot     GET /api/change-requests/:id/snapshot — the CR page's read model (its run tree is
//                the page's timeline)
//   events       GET /api/change-requests/:id/events — the timeline's event replay
//   explain-cr   `explain_cr` (read-tools.ts, `explainCr`)
//   cr-timing    `cr_timing` (`crTiming`) over `buildTimingReport`, read from the store as
//                `PrismaCrTiming` reads its tables
//   cr-audit     `cr_audit` (`crAudit`) over the real Run Audit Service and Run Analysis Service,
//                auditing the run record below
//   facts        the Dispatcher's facts for the CR (`DispatchService.factsOf`) and the pipeline's
//                facts it is derived from (`PipelineFactsReader.byIds`)
//   run-record   the Run Recorder's record of the CR — sealed when its run ended, a snapshot
//                otherwise — its manifest and every JSON part it names
//   asks         the asks the store lists for the CR (`listForChangeRequest`) and what a run of
//                each step is told the person answered (`askPersonRunOf`'s `priorItems`)
//   folder       the CR folder in the worktree, every file with its sha256 and whether a delivery
//                committed it
//
// The stores the timing report and the run record read have no fake of their own today (their
// Postgres adapters read the tables directly), so the readers below read the same rows from the
// in-memory store, field for field as the adapters select them. Everything else is the code the
// api runs.

import { createHash } from 'node:crypto';
import pino from 'pino';
import request from 'supertest';
import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/index.js';
import {
  groupedByRun,
  runNumbersOf,
} from '../../../src/change-requests/core/domain/run-numbers.js';
import { askPersonRunOf } from '../../../src/change-requests/core/human-loop/asks/ask-person-for.js';
import { FakePipelineFacts } from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import type {
  CrNumberMatch,
  CrNumberRow,
  CrTiming,
} from '../../../src/change-requests/core/timing/CrTiming.port.js';
import {
  matchOfRows,
  registerCrTiming,
} from '../../../src/change-requests/core/timing/CrTiming.port.js';
import type { IntakeTiming } from '../../../src/change-requests/core/timing/intake-timing.js';
import {
  buildTimingReport,
  type TimingReport,
} from '../../../src/change-requests/core/timing/timing-report.js';
import type { CrTimingView } from '../../../src/change-requests/core/timing/view.js';
import {
  crAudit,
  crTiming,
  explainCr,
  type OperationsSystem,
} from '../../../src/change-requests/features/agent-interface/read-tools.js';
import { isDesigning, isWaiting } from '../../../src/dispatch/core/facts/facts.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import {
  RunAuditService,
  registerRunAuditService,
} from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { defaultAssemblers } from '../../../src/run-insights/core/run-record/assemble/index.js';
import { contentOf } from '../../../src/run-insights/core/run-record/domain/part.js';
import type {
  AttemptKey,
  AttemptRows,
  CrRows,
  JsonRow,
  ReviewRows,
  WorkflowEventRows,
} from '../../../src/run-insights/core/run-record/domain/sources.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { RunRecorder } from '../../../src/run-insights/core/run-record/RunRecorder.js';
import { fakeRunsOf } from '../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { worktreeKey } from '../../../src/shared/core/ports/__fakes__/store.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import { TEST_IDS } from '../../integration/_setup.js';
import { ANN, type BaselineWorld, NOW, type SeededCr } from './world.js';

const OPS = { kind: 'system', id: 'ops-system', customerId: null } as unknown as OperationsSystem;
const SILENT = pino({ level: 'silent' });
const now = (): Date => NOW;
const ENDED = new Set(['completed', 'failed', 'cancelled']);

// The settings a run that may ask runs with; only `priorItems` is read from what they make.
const ASK_SETTINGS = {
  maxPerStep: 2,
  judgeDeadlineMs: 60_000,
  judgeMaxAttempts: 2,
  judgeMaxFallbacks: 1,
  judgeSlotWaitMs: 30_000,
};
// The steps whose runs the asks golden asks about, beside each ask's own: the design steps after
// the solution design and the release plan.
const ASK_STEP_KEYS = [
  'default-cr-2--solution_architect/cycle-1',
  'default-cr-3--solution_architect/cycle-2',
  'default-cr-4--detailed_design/cycle-1',
  'default-cr-7--release_planner/cycle-1',
];

// JSON as a part keeps it: dates as ISO strings.
function jsonRow(value: unknown): JsonRow {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => item)) as JsonRow;
}

// ── the timing store ────────────────────────────────────────────────────────

// `PrismaCrTiming.report`'s reads over the in-memory rows: the CR's records grouped by run in start
// order, its runs, phases and sessions. The store keeps no agent turns or model requests, so their
// sums are empty — as for a CR whose turns were never captured.
class StoreCrTiming implements CrTiming {
  constructor(private readonly world: BaselineWorld) {}

  report(changeRequestId: string): Promise<TimingReport | null> {
    const { store } = this.world.h;
    const cr = store.changeRequests.get(changeRequestId);
    const projection = store.crProjections.get(changeRequestId);
    if (cr === undefined || projection === undefined) return Promise.resolve(null);
    const runOf = runNumbersOf(fakeRunsOf(store, changeRequestId));
    const read = [...store.activityRecords.values()]
      .filter((r) => r.changeRequestId === changeRequestId)
      .toSorted(
        (a, b) =>
          (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0) ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      );
    const records = groupedByRun(
      read.map((r) => ({
        id: r.id,
        activityType: r.activityType,
        run: runOf(r.runId ?? null),
        phaseId: r.phaseId,
        status: r.status,
        attemptNumber: r.attemptNumber,
        inputData: r.inputData,
        outputData: r.outputData,
        errorMessage: r.errorMessage,
        submitAttempts: r.submitAttempts ?? null,
        lastRejection: r.lastRejection ?? null,
        submitRejections: r.submitRejections ?? null,
        sessionPath: r.sessionPath ?? null,
        timing: r.timing ?? null,
        trigger: r.trigger ?? null,
        deploySha: r.deploySha ?? null,
        captureReadyAt: r.captureReadyAt ?? null,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
        agentId: r.agentId,
        agent: null,
      })),
      (r) => r.run,
    );
    const ids = new Set(read.map((r) => r.id));
    return Promise.resolve(
      buildTimingReport({
        cr: {
          id: cr.id,
          crNumber: cr.crNumber,
          title: cr.title,
          status:
            projection.state.lifecycle.kind === 'terminal'
              ? projection.state.lifecycle.outcome
              : cr.status,
        },
        records,
        phases: [...store.implementationPhases.values()]
          .filter((p) => p.changeRequestId === changeRequestId)
          .map((p) => ({ id: p.id, phaseNumber: p.phaseNumber })),
        turns: [],
        sessions: [...store.agentSessions.values()]
          .filter((s) => s.activityRecordId !== null && ids.has(s.activityRecordId))
          // The whole row: its cost and the route evidence the split reads (tokens-and-cost 5.5).
          .map((s) => ({ ...s, activityRecordId: s.activityRecordId ?? '' })),
        ownRequests: [],
        routeRequests: [],
        panelAgents: new Map(),
        toolStats: new Map(),
        lastRejections: new Map(),
      }),
    );
  }

  async view(changeRequestId: string): Promise<CrTimingView | null> {
    const report = await this.report(changeRequestId);
    return report === null ? null : { report, intake: null };
  }

  intake(): Promise<IntakeTiming | null> {
    return Promise.resolve(null);
  }

  async findByNumber(crNumber: number): Promise<CrNumberMatch> {
    return matchOfRows(await this.listByNumber(crNumber));
  }

  listByNumber(crNumber: number, repositoryIds?: readonly string[]): Promise<CrNumberRow[]> {
    return Promise.resolve(
      [...this.world.h.store.changeRequests.values()]
        .filter(
          (cr) =>
            cr.crNumber === crNumber &&
            (repositoryIds === undefined || repositoryIds.includes(cr.repositoryId)),
        )
        .map((cr) => ({
          changeRequestId: cr.id,
          repositoryId: cr.repositoryId,
          crNumber: cr.crNumber,
          title: cr.title,
          status: cr.status,
          createdAt: cr.createdAt,
        })),
    );
  }

  newestPerRepository(): Promise<Map<string, number>> {
    return Promise.resolve(new Map<string, number>());
  }
}

// ── the run record's sources ────────────────────────────────────────────────

// `PrismaRunSources` over the in-memory rows: the same fields, the same order (records by start,
// grouped by run), the same JSON. The intake, work, asked-about-runs, review-thread and functional
// area list sources hold nothing for these CRs.
class StoreRunSources {
  constructor(private readonly world: BaselineWorld) {}

  private runNumber(changeRequestId: string, runId: string | null | undefined): number {
    if (runId === null || runId === undefined) return 0;
    return (
      fakeRunsOf(this.world.h.store, changeRequestId).find((r) => r.id === runId)?.number ??
      Number.MAX_SAFE_INTEGER
    );
  }

  private recordsOf(changeRequestId: string) {
    return [...this.world.h.store.activityRecords.values()]
      .filter((r) => r.changeRequestId === changeRequestId)
      .toSorted(
        (a, b) =>
          (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0) ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      )
      .toSorted(
        (a, b) =>
          this.runNumber(changeRequestId, a.runId) - this.runNumber(changeRequestId, b.runId),
      );
  }

  attempt(activityRecordId: string): Promise<AttemptRows | null> {
    const { store } = this.world.h;
    const record = store.activityRecords.get(activityRecordId);
    if (record === undefined) return Promise.resolve(null);
    const cr = store.changeRequests.get(record.changeRequestId);
    if (cr === undefined) return Promise.resolve(null);
    const sessions = [...store.agentSessions.values()]
      .filter((s) => s.activityRecordId === activityRecordId)
      .toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    const tickets = [...store.interactiveTickets.values()]
      .filter((t) => t.activityRecordId === activityRecordId)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const kinds = new Set(tickets.map((t) => t.kind));
    let mode: AttemptRows['mode'] = sessions.length > 0 ? 'headless' : 'no_model';
    if (kinds.has('auto_session')) mode = 'auto_session';
    if (kinds.has('user_session')) mode = 'user_session';
    return Promise.resolve({
      activityRecordId: record.id,
      attemptNumber: record.attemptNumber,
      changeRequestId: record.changeRequestId,
      activityType: record.activityType,
      status: record.status,
      mode,
      captureReadyAt: record.captureReadyAt ?? null,
      headAtStart: record.headAtStart ?? null,
      deliveredSha: record.deliveredSha ?? null,
      deploySha: record.deploySha ?? null,
      correlationId: record.correlationId,
      startedAt: record.startedAt,
      repositoryId: cr.repositoryId,
      crNumber: cr.crNumber,
      crStartedAt: cr.startedAt ?? null,
      targetBranch: cr.targetBranch,
      record: jsonRow(record),
      sessions: sessions.map((session) => ({
        id: session.id,
        harness: session.harness ?? null,
        providerSessionId: null,
        transcriptFiles: null,
        row: jsonRow(session),
      })),
      modelRequests: [],
      turns: [],
      comments: [],
      tickets: tickets.map((ticket) => ({ row: jsonRow(ticket), events: [] })),
    });
  }

  attemptsOf(changeRequestId: string): Promise<AttemptKey[]> {
    return Promise.resolve(
      this.recordsOf(changeRequestId).map((row) => ({
        activityRecordId: row.id,
        attemptNumber: row.attemptNumber,
        captureReady: (row.captureReadyAt ?? null) !== null,
        createdAt: row.createdAt,
        runId: row.runId ?? null,
      })),
    );
  }

  changeRequest(changeRequestId: string): Promise<CrRows | null> {
    const { store } = this.world.h;
    const cr = store.changeRequests.get(changeRequestId);
    const projection = store.crProjections.get(changeRequestId);
    if (cr === undefined) return Promise.resolve(null);
    const lifecycle = projection?.state.lifecycle;
    const runEnd =
      lifecycle?.kind === 'terminal'
        ? { outcome: lifecycle.outcome, at: new Date(lifecycle.at) }
        : null;
    const repository = store.repositories.get(cr.repositoryId);
    return Promise.resolve({
      changeRequestId: cr.id,
      crNumber: cr.crNumber,
      repositoryId: cr.repositoryId,
      customerId: TEST_IDS.customerId,
      status: cr.status,
      startedAt: cr.startedAt ?? null,
      endedAt: ENDED.has(cr.status) ? (cr.completedAt ?? cr.updatedAt) : null,
      generation: projection?.generation ?? 0,
      runEnd,
      baseSha: cr.baseSha ?? null,
      prUrl: cr.prUrl,
      targetBranch: cr.targetBranch,
      requirementsPath: `${crDocsDirRel(cr.crNumber, cr.slug)}/requirements.md`,
      row: jsonRow(cr),
      org: jsonRow({ id: repository?.id, name: repository?.name }),
    });
  }

  phases(changeRequestId: string): Promise<JsonRow[]> {
    const { store } = this.world.h;
    return Promise.resolve(
      [...store.implementationPhases.values()]
        .filter((p) => p.changeRequestId === changeRequestId)
        .toSorted((a, b) => a.phaseNumber - b.phaseNumber)
        .map((phase) => jsonRow({ ...phase, changes: store.phaseChanges.get(phase.id) ?? null })),
    );
  }

  async redoRequests(changeRequestId: string): Promise<JsonRow[]> {
    return (await this.world.redos.list(changeRequestId)).map((row) => jsonRow(row));
  }

  events(changeRequestId: string): Promise<WorkflowEventRows> {
    const rows = this.world.h.store.eventLog.filter((e) => e.changeRequestId === changeRequestId);
    return Promise.resolve({
      rows: rows.map(({ occurredAt: _at, ...row }) => jsonRow(row)),
      hasTerminal: rows.some((row) =>
        ['cr.workflow.completed', 'cr.workflow.failed', 'cr.workflow.cancelled'].includes(
          row.eventType,
        ),
      ),
    });
  }

  intakeOf(): Promise<JsonRow | null> {
    return Promise.resolve(null);
  }

  workOf(): Promise<JsonRow> {
    return Promise.resolve({
      links: [],
      order: [],
      plans: [],
      judgements: [],
      actions: [],
      notifications: [],
    });
  }

  askedDuring(): Promise<JsonRow[]> {
    return Promise.resolve([]);
  }

  reviewsOf(): Promise<ReviewRows> {
    return Promise.resolve({ threads: [], followUps: [] });
  }

  functionalAreaListOf(): Promise<JsonRow[]> {
    return Promise.resolve([]);
  }

  stepInsOf(changeRequestId: string): Promise<JsonRow[]> {
    const { store } = this.world.h;
    return Promise.resolve(
      [...this.world.stepIns.rows.values()]
        .filter((row) => row.changeRequestId === changeRequestId)
        .toSorted((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime())
        .map((row) =>
          jsonRow({
            ...row,
            runId: store.activityRecords.get(row.activityRecordId)?.runId ?? null,
          }),
        ),
    );
  }
}

// The code archive, harness transcripts, workflow history and logs a record also reads: a bundle
// named by its range, no redo heads, files from the CR's worktree; no transcript on disk; a closed
// empty history; no Loki in the gate.
function recordingSources(world: BaselineWorld) {
  return {
    transcripts: { read: () => Promise.resolve({ found: false as const }) },
    code: {
      bundle: (_repo: string, range: { from: string | null; to: string }) =>
        Promise.resolve(Buffer.from(`bundle ${range.from ?? ''}..${range.to}`)),
      redoHeads: () => Promise.resolve([]),
      readFile: (_repo: string, _sha: string, relPath: string) => {
        for (const worktree of world.h.store.worktrees.values()) {
          const file = worktree.files.get(relPath);
          if (file !== undefined) return Promise.resolve(file);
        }
        return Promise.resolve(null);
      },
    },
    history: {
      history: () =>
        Promise.resolve({ state: 'closed' as const, json: Buffer.from('{"events":[]}') }),
    },
    logs: {
      warnAndErrorLines: () =>
        Promise.resolve({ available: false as const, reason: 'no log store in the gate' }),
    },
  };
}

// ── the readers' wiring ─────────────────────────────────────────────────────

export interface BaselineReaders {
  records: InMemoryRunRecordStore;
  recorder: RunRecorder;
  audit: RunAuditService;
}

// The timing store, the run recorder over the run sources and the run audit over the real
// analysis, registered where the tools find them. Ids the recorder and the audit mint are counted.
export function wireReaders(world: BaselineWorld): BaselineReaders {
  registerCrTiming(new StoreCrTiming(world));

  let n = 0;
  const newId = (): string => {
    n += 1;
    return `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
  };
  const records = new InMemoryRunRecordStore(new Date(0), now);
  const sources = new StoreRunSources(world);
  const io = recordingSources(world);
  const recorder = new RunRecorder({
    writer: records,
    ledger: records,
    attempts: sources,
    changeRequests: sources,
    assemblers: defaultAssemblers({
      ...io,
      changeRequests: sources,
      events: sources,
      intake: sources,
      work: sources,
      asked: sources,
      reviews: sources,
      stepIns: sources,
      functionalAreaList: sources,
      logRetentionMs: () => Promise.resolve(72 * 3_600_000),
      now,
    }),
    logger: SILENT,
    now,
    newId,
  });
  const analyses = new InMemoryAnalysisStore(now);
  const analysis = new RunAnalysisService({
    reader: records,
    catalog: records,
    snapshots: { snapshot: () => Promise.resolve(null) },
    analyses,
    findings: analyses,
    checks: registerAuditChecks(new CheckRegistry()),
    logger: SILENT,
    newId,
  });
  const audit = new RunAuditService({
    checks: analysis,
    store: new InMemoryRunAuditStore({ now }),
    logger: SILENT,
    holder: 'cr-baseline',
    now,
    newId,
  });
  registerRunAuditService(audit);
  return { records, recorder, audit };
}

// ── one CR's read models ────────────────────────────────────────────────────

// Each read model's golden: `<scenario>/<name>.json`.
export const READ_MODELS = [
  'detail',
  'snapshot',
  'events',
  'explain-cr',
  'cr-timing',
  'cr-audit',
  'facts',
  'run-record',
  'asks',
  'folder',
] as const;
export type ReadModels = Record<(typeof READ_MODELS)[number], unknown>;

function body(response: request.Response): unknown {
  return { status: response.status, body: response.body as unknown };
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// The run record: sealed when the CR's run ended, else a snapshot; its manifest and the content of
// every JSON part it names (a blob part by its digest alone).
async function runRecordOf(readers: BaselineReaders, crId: string, ended: boolean) {
  let recordId: string | null = null;
  let outcome: unknown;
  if (ended) {
    const sealed = await readers.recorder.seal(crId);
    outcome = sealed.status;
    if (sealed.status === 'sealed' || sealed.status === 'already') recordId = sealed.recordId;
    if (recordId !== null) await readers.audit.auditRecord(recordId);
  } else {
    const snapshot = await readers.recorder.snapshot(crId);
    outcome = snapshot === null ? 'none' : 'snapshot';
    recordId = snapshot?.recordId ?? null;
  }
  const record = recordId === null ? undefined : readers.records.records.get(recordId);
  if (record === undefined) return { outcome, manifest: null, parts: {} };
  const parts: Record<string, unknown> = {};
  for (const ref of record.manifest.parts) {
    const stored = readers.records.storedParts.get(ref.digest);
    if (stored === undefined) {
      parts[ref.role] = { missing: ref.digest };
      continue;
    }
    parts[ref.role] =
      stored.encoding === 'json'
        ? stored.json
        : { blob: ref.digest, text: contentOf(stored)?.toString('utf8') ?? null };
  }
  return { outcome, manifest: record.manifest, parts };
}

export async function readModels(
  world: BaselineWorld,
  readers: BaselineReaders,
  cr: SeededCr,
): Promise<ReadModels> {
  const { h } = world;
  const api = (path: string) =>
    request(h.app).get(`/api/change-requests/${cr.id}${path}`).set('x-test-user', ANN);
  const detail = body(await api(''));
  const snapshot = body(await api('/snapshot'));
  const events = body(await api(`/events?since=${encodeURIComponent('2026-10-01T00:00:00.000Z')}`));
  const explain = await explainCr(OPS, { changeRequestId: cr.id }, EVERYONE);
  const timing = await crTiming(OPS, { changeRequestId: cr.id });
  const projection = h.store.crProjections.get(cr.id);
  const ended = projection?.state.lifecycle.kind === 'terminal';
  const runRecord = await runRecordOf(readers, cr.id, ended);
  const audit = await crAudit(OPS, { changeRequestId: cr.id });
  const { facts } = await h.dispatch.factsOf(TEST_IDS.customerId, EVERYONE);
  const dispatched = facts.changeRequests.find((c) => c.ref.id === cr.id) ?? null;
  const unmerged = facts.unmerged.find((c) => c.ref.id === cr.id) ?? null;
  const [pipeline] = await new FakePipelineFacts(h.store).byIds([cr.id], 'overlap');
  const asks = await world.asks.listForChangeRequest(cr.id);
  const stepKeys = [...new Set([...asks.map((a) => a.stepKey), ...ASK_STEP_KEYS])];
  const worktree = h.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, cr.id));
  const directory = `${crDocsDirRel(cr.number, cr.slug)}/`;
  const folder = Object.fromEntries(
    [...(worktree?.files ?? new Map<string, string>())]
      .filter(([path]) => path.startsWith(directory))
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([path, content]) => [
        path.slice(directory.length),
        {
          sha256: sha256(content),
          bytes: Buffer.byteLength(content, 'utf8'),
          committed:
            worktree?.committedPaths.has(path) === true &&
            worktree.committedContent.get(path) === content,
        },
      ]),
  );
  return {
    detail,
    snapshot,
    events,
    'explain-cr': explain,
    'cr-timing': timing,
    'cr-audit': audit,
    facts: {
      dispatch:
        dispatched === null
          ? null
          : {
              changeRequest: dispatched,
              designing: isDesigning(dispatched),
              waiting: isWaiting(dispatched),
            },
      unmerged,
      pipeline: pipeline ?? null,
    },
    'run-record': runRecord,
    asks: {
      listed: asks,
      runs: Object.fromEntries(
        stepKeys.map((key) => [key, askPersonRunOf(ASK_SETTINGS, asks, key) ?? null]),
      ),
    },
    folder,
  };
}

// ── normalising ─────────────────────────────────────────────────────────────

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
// Ids this baseline makes deterministic: the seeds' (`cb…`), the fakes' counter (`00000000-…-8000-`)
// and the recorder's and audit's (`00000000-…-9000-`).
const DETERMINISTIC = /^(?:cb\d{6}-0000-4000-8000-\d{12}|00000000-0000-4000-[89]000-\d{12})$/;

// The value as a golden holds it: JSON, every id a fake mints with `randomUUID` replaced by
// `<random-n>` in the order it first appears. Nothing else is touched: the clock is fixed, so no
// time needs rewriting.
export function normalised(value: unknown): unknown {
  const names = new Map<string, string>();
  const text = JSON.stringify(value, null, 2).replaceAll(UUID, (id) => {
    if (DETERMINISTIC.test(id)) return id;
    let name = names.get(id);
    if (name === undefined) {
      name = `<random-${String(names.size + 1)}>`;
      names.set(id, name);
    }
    return name;
  });
  return JSON.parse(text) as unknown;
}
