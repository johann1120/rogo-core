// Baseline (_plans/cr-assist-tool-limits.md, 0.1): what the CR assistant's tools answer TODAY, on
// fixture change requests in the in-memory harness, before the plan changes them —
//
//   - `cr_documents` with and without `path` (2.1 drops the index from a `path` read and pages the
//     file instead of cutting it at 100k);
//   - `cr_transcript` by default pick, and asked by id for an agent record and for a system record
//     (3.2 answers a record whose agent row is `type: 'system'` with its own log lines; today it is
//     picked like any other and comes back `no_session`);
//   - `dispatch_check` (5.2 adds the CR's branch: local head, remote head, push-pending mark);
//   - the `set_areas` output (6.1 returns the list revision it wrote, on every path);
//   - the `describe` (the card text, and the `needs_approval` summary) of `redo_from_step`,
//     `restart_cr`, `retry_step` and `recover_cr` (6.2 names the drops of the first two from their
//     facts; 6.3 says when an approved act can end in a further request).
//
// One `describe` block per tool, titled `<tool>, today`. Each later phase changes only the
// expectations it names, by name, in its own block.

import { randomUUID } from 'node:crypto';

import {
  actToolResultSchema,
  crDocumentsResultSchema,
  crTranscriptResultSchema,
  dispatchCheckResultSchema,
} from '@rogo/api-schemas';
import { TEXT_PAGE_CHARS } from '@rogo/api-schemas/primitives';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_AGENT_IDS } from '../../src/agent-execution/core/assignments/global-default-policy.js';
import type { SessionTranscriptEntry } from '../../src/agent-execution/core/domain/session-transcript.js';
import {
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { getCrLogSource } from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import { whatARetryDrops } from '../../src/change-requests/core/agent-interface/retry-drops.js';
import { stepFileRel } from '../../src/change-requests/core/deliverables/index.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { currentFunctionalAreaList } from '../../src/change-requests/core/domain/functional-area-list.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { ACT_ALONE_TOOLS } from '../../src/change-requests/features/agent-interface/act-alone-tools.js';
import { DRAFT_TOOLS } from '../../src/change-requests/features/agent-interface/draft-tools.js';
import {
  crDocuments,
  dispatchCheck,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { RECOVERY_TOOLS } from '../../src/change-requests/features/agent-interface/recovery-tools.js';
import { TICKET_TOOLS } from '../../src/change-requests/features/agent-interface/ticket-tools.js';
import { crTranscript } from '../../src/change-requests/features/agent-interface/transcript-tool.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import type { SystemActor } from '../../src/shared/core/domain/actor.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService, pushPendingRef } from '../../src/shared/core/ports/GitService.port.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const OPS = {
  kind: 'system',
  id: 'ops-system',
  customerId: null,
} as unknown as OperationsSystem;

// The first change request a fresh harness creates, and its customer.
// One later than before early-lint-and-lint-limits Phase 4: the harness seeds one more row (the
// `base_verification` activity's global assignment).
const CR = '00000000-0000-4000-8000-000000000070';
const CUSTOMER = TEST_IDS.customerId;
const REASON = 'The operator asked me to sort this out.';
const T = '<time>';

// The tool's answer as the wire carries it, every ISO time made `<time>`.
function wire(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value).replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, T),
  ) as unknown;
}

function activityRecord(
  changeRequestId: string,
  over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id' | 'activityType'>,
): ActivityRecordRow {
  const at = over.startedAt ?? new Date('2026-11-05T10:00:00.000Z');
  return {
    changeRequestId,
    phaseId: null,
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr',
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetHeadlessRunners();
  resetAllPorts();
  vi.useRealTimers();
});

// ── cr_documents ────────────────────────────────────────────────────────────

describe('cr_documents, today', () => {
  const STEP = 'default-cr-2--solution_architect/cycle-1';
  const REVIEW = 'default-cr-3--design_review_l1/cycle-1';
  const ARCHITECT = '00000000-0000-4000-8000-0000000000d1';
  const REVIEWER = '00000000-0000-4000-8000-0000000000d2';

  // Two steps, each with a retained document: the design (short) and the review (over 100k).
  async function seedDocuments(): Promise<{ design: string; review: string; long: string }> {
    const cr = await seedChangeRequest(h, { title: 'Documents', status: 'design' });
    expect(cr.id).toBe(CR);
    const row = h.store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('no CR');
    const design = stepFileRel(row.crNumber, row.slug, STEP, 'design.md');
    const review = stepFileRel(row.crNumber, row.slug, REVIEW, 'review.md');
    h.store.activityRecords.set(
      ARCHITECT,
      activityRecord(cr.id, {
        id: ARCHITECT,
        activityType: 'solution_architect',
        inputData: { stepKey: STEP },
        startedAt: new Date('2026-11-05T10:00:00.000Z'),
      }),
    );
    h.store.activityRecords.set(
      REVIEWER,
      activityRecord(cr.id, {
        id: REVIEWER,
        activityType: 'design_review_l1',
        inputData: { stepKey: REVIEW },
        startedAt: new Date('2026-11-05T10:05:00.000Z'),
      }),
    );
    const long = `# Review\n${'x'.repeat(120_000)}`;
    await getProducedDocumentRepository().save(cr.id, ARCHITECT, design, '# The design\n');
    await getProducedDocumentRepository().save(cr.id, REVIEWER, review, long);
    return { design, review, long };
  }

  function index(design: string, review: string): unknown[] {
    return [
      {
        stepKey: STEP,
        activityType: 'solution_architect',
        activityRecordId: ARCHITECT,
        path: design,
        run: null,
      },
      {
        stepKey: REVIEW,
        activityType: 'design_review_l1',
        activityRecordId: REVIEWER,
        path: review,
        run: null,
      },
    ];
  }

  it('without `path`: the index of every step’s retained documents, no file', async () => {
    const { design, review } = await seedDocuments();
    const result = await crDocuments(OPS, { changeRequestId: CR });
    expect(crDocumentsResultSchema.parse(result)).toEqual(result);
    expect(wire(result)).toEqual({
      says: '2 documents retained by 2 steps.',
      changeRequestId: CR,
      documents: index(design, review),
      file: null,
    });
  });

  const NO_INDEX = 'The index is not listed with `path`: call without it for the documents.';

  it('with `path`: that file alone, no index (2.1)', async () => {
    const { design } = await seedDocuments();
    const result = await crDocuments(OPS, { changeRequestId: CR, path: design });
    expect(crDocumentsResultSchema.parse(result)).toEqual(result);
    expect(wire(result)).toEqual({
      says: `${design} is read. ${NO_INDEX}`,
      changeRequestId: CR,
      documents: [],
      file: {
        path: design,
        content: '# The design\n',
        truncated: false,
        offset: 0,
        nextOffset: null,
        total: 13,
      },
    });
  });

  it('with `path` over a page: paged by `offset`, rebuilt exactly, no 100k cut (2.1)', async () => {
    const { review, long } = await seedDocuments();
    const pages: string[] = [];
    let offset: number | null = 0;
    const says: string[] = [];
    while (offset !== null) {
      const result = await crDocuments(OPS, { changeRequestId: CR, path: review, offset });
      expect(crDocumentsResultSchema.parse(result)).toEqual(result);
      expect(result.documents).toEqual([]);
      const file = result.file;
      if (file?.content == null) throw new Error('no content');
      expect(file.offset).toBe(offset);
      expect(file.total).toBe(long.length);
      expect(file.content.length).toBeLessThanOrEqual(TEXT_PAGE_CHARS);
      expect(file.truncated).toBe(file.nextOffset !== null);
      pages.push(file.content);
      says.push(result.says);
      offset = file.nextOffset ?? null;
    }
    expect(pages.join('')).toBe(long);
    expect(pages).toHaveLength(Math.ceil(long.length / TEXT_PAGE_CHARS));
    expect(says[0]).toBe(
      `${review}: characters 0–${String(TEXT_PAGE_CHARS)} of ${String(long.length)}. Read on with \`path\` and \`offset: ${String(TEXT_PAGE_CHARS)}\`. ${NO_INDEX}`,
    );
    expect(says.at(-1)).toBe(
      `${review}: characters ${String(TEXT_PAGE_CHARS * (pages.length - 1))}–${String(long.length)} of ${String(long.length)}, its end. ${NO_INDEX}`,
    );
  });

  it('with `path` and `stepKey`: no index either; a path nowhere: content null (2.1)', async () => {
    const { design } = await seedDocuments();
    const one = await crDocuments(OPS, { changeRequestId: CR, stepKey: STEP, path: design });
    expect(crDocumentsResultSchema.parse(one)).toEqual(one);
    expect(wire(one)).toEqual({
      says: `${design} is read. ${NO_INDEX}`,
      changeRequestId: CR,
      documents: [],
      file: {
        path: design,
        content: '# The design\n',
        truncated: false,
        offset: 0,
        nextOffset: null,
        total: 13,
      },
    });
    const nowhere = await crDocuments(OPS, { changeRequestId: CR, path: 'nowhere.md' });
    expect(crDocumentsResultSchema.parse(nowhere)).toEqual(nowhere);
    expect(wire(nowhere)).toEqual({
      says: `nowhere.md is not there. ${NO_INDEX}`,
      changeRequestId: CR,
      documents: [],
      file: { path: 'nowhere.md', content: null, truncated: false },
    });
  });
});

// ── cr_transcript ───────────────────────────────────────────────────────────

describe('cr_transcript, today', () => {
  const NOW = new Date('2026-11-05T12:00:00.000Z');
  const AGENT_RECORD = '00000000-0000-4000-8000-0000000000a1';
  const SYSTEM_RECORD = '00000000-0000-4000-8000-0000000000a2';
  const ENTRIES: SessionTranscriptEntry[] = [
    {
      at: '2026-11-05T11:40:00.000Z',
      role: 'assistant',
      text: 'Writing the change.',
      toolCalls: [{ name: 'Edit', input: 'src/a.ts' }],
      toolResults: [],
    },
    {
      at: '2026-11-05T11:50:00.000Z',
      role: 'user',
      text: null,
      toolCalls: [],
      toolResults: [{ isError: false, text: 'ok' }],
    },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    // The System agent, as `seed-agents.ts` seeds it: the agent every system step runs on.
    const now = new Date();
    h.store.agents.set(CATALOG_AGENT_IDS.system, {
      id: CATALOG_AGENT_IDS.system,
      name: 'system',
      description: 'Deterministic system activities — verify, commit, close, merge.',
      type: 'system',
      family: null,
      harness: 'none',
      model: null,
      mode: null,
      effort: null,
      maxBudgetUsd: null,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: null,
      contextWindow: null,
      configuration: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  // A developer step that finished, its session recorded; with `verifying`, a `local_verification`
  // attempt after it on the System agent (`activity-executor.ts` writes its `agentId`), running.
  async function seedAttempts(verifying: boolean): Promise<{ asked: unknown[] }> {
    const cr = await seedChangeRequest(h, { title: 'Transcript', status: 'implementation' });
    expect(cr.id).toBe(CR);
    h.store.activityRecords.set(
      AGENT_RECORD,
      activityRecord(cr.id, {
        id: AGENT_RECORD,
        activityType: 'developer',
        agentId: CATALOG_AGENT_IDS.claudeChain,
        startedAt: new Date('2026-11-05T11:30:00.000Z'),
        completedAt: new Date('2026-11-05T11:55:00.000Z'),
      }),
    );
    h.agentTraces.sessions.set(AGENT_RECORD, {
      id: '00000000-0000-4000-8000-0000000005e1',
      harness: 'claude_code',
      providerSessionId: 'sess-dev',
      transcriptFiles: [],
    });
    if (verifying) {
      h.store.activityRecords.set(
        SYSTEM_RECORD,
        activityRecord(cr.id, {
          id: SYSTEM_RECORD,
          activityType: 'local_verification',
          agentId: CATALOG_AGENT_IDS.system,
          status: 'in_progress',
          startedAt: new Date('2026-11-05T11:56:00.000Z'),
          completedAt: null,
        }),
      );
    }
    const asked: unknown[] = [];
    registerHeadlessRunner('claude_code', {
      run: () => Promise.reject(new Error('not run here')),
      readTranscript: (run) => {
        asked.push(run);
        return Promise.resolve(ENTRIES);
      },
    });
    return { asked };
  }

  const AGENT_READ = {
    says: 'developer: 2 transcript entries, 1 tool calls, 0 errored; it last wrote 10 min ago (2026-11-05T11:50:00.000Z).',
    changeRequestId: CR,
    activityRecordId: AGENT_RECORD,
    activityType: 'developer',
    running: false,
    harness: 'claude_code',
    sessionId: 'sess-dev',
    unreadable: null,
    startedAt: '2026-11-05T11:30:00.000Z',
    lastAt: '2026-11-05T11:50:00.000Z',
    idleMs: 600_000,
    total: 2,
    toolCalls: 1,
    toolErrors: 0,
    entries: ENTRIES,
    // 3.2: an agent step is no system step.
    system: null,
  };

  // 3.2 (was `no_session`): a record whose agent row is `type: 'system'` answers with its status
  // and its own log lines at info so far — each check `local_verification` has started.
  const STARTED = [
    '{"level":30,"time":1762343770000,"msg":"verification.command.started","name":"lint","command":"pnpm run lint"}',
    '{"level":30,"time":1762343790000,"msg":"verification.command","name":"lint","exitCode":0}',
    '{"level":30,"time":1762343791000,"msg":"verification.command.started","name":"typecheck","command":"pnpm run typecheck"}',
  ];
  function seedSystemLogs(): void {
    (getCrLogSource() as FakeCrLogSource).addBelowWarn(SYSTEM_RECORD, ...STARTED);
  }
  const SYSTEM_READ = {
    says: 'local_verification (running) is a system step: it runs no model and has no session. Status in_progress since 2026-11-05T11:56:00.000Z; 3 log lines of its own at info so far, oldest first.',
    changeRequestId: CR,
    activityRecordId: SYSTEM_RECORD,
    activityType: 'local_verification',
    running: true,
    harness: null,
    sessionId: null,
    unreadable: null,
    startedAt: '2026-11-05T11:56:00.000Z',
    lastAt: null,
    idleMs: null,
    total: 0,
    toolCalls: 0,
    toolErrors: 0,
    entries: [],
    system: {
      status: 'in_progress',
      completedAt: null,
      errorMessage: null,
      logLines: STARTED,
      logsUnavailable: null,
      next: null,
    },
  };

  it('default pick, no step running: the latest attempt with an agent, its session read', async () => {
    const { asked } = await seedAttempts(false);
    const result = await crTranscript(OPS, { changeRequestId: CR, limit: 40 });
    expect(crTranscriptResultSchema.parse(result)).toEqual(result);
    expect(result).toEqual(AGENT_READ);
    expect(asked).toEqual([{ sessionId: 'sess-dev', cwd: '', harness: 'claude_code' }]);
  });

  it('default pick, a system step running: that system record is picked, its own lines read (3.2)', async () => {
    const { asked } = await seedAttempts(true);
    seedSystemLogs();
    const result = await crTranscript(OPS, { changeRequestId: CR, limit: 40 });
    expect(crTranscriptResultSchema.parse(result)).toEqual(result);
    expect(result).toEqual(SYSTEM_READ);
    expect(asked).toEqual([]);
  });

  it('asked by id, an agent record: its session read', async () => {
    const { asked } = await seedAttempts(true);
    const result = await crTranscript(OPS, {
      changeRequestId: CR,
      activityRecordId: AGENT_RECORD,
      limit: 40,
    });
    expect(crTranscriptResultSchema.parse(result)).toEqual(result);
    expect(result).toEqual(AGENT_READ);
    expect(asked).toHaveLength(1);
  });

  it('asked by id, a system record (agent `type: system`): its own lines, through the attempt read (3.2)', async () => {
    const { asked } = await seedAttempts(true);
    seedSystemLogs();
    expect(h.store.agents.get(CATALOG_AGENT_IDS.system)?.type).toBe('system');
    const result = await crTranscript(OPS, {
      changeRequestId: CR,
      activityRecordId: SYSTEM_RECORD,
      limit: 40,
    });
    expect(crTranscriptResultSchema.parse(result)).toEqual(result);
    expect(result).toEqual(SYSTEM_READ);
    expect(asked).toEqual([]);
  });

  it('an agent record with no session row stays an agent step: `no_session`, no `system` (3.2)', async () => {
    await seedAttempts(false);
    h.agentTraces.sessions.delete(AGENT_RECORD);
    const result = await crTranscript(OPS, { changeRequestId: CR, limit: 40 });
    expect(result).toMatchObject({ unreadable: 'no_session', system: null, harness: null });
  });

  it('asked by an id it does not have: 404', async () => {
    await seedAttempts(false);
    await expect(
      crTranscript(OPS, { changeRequestId: CR, activityRecordId: randomUUID(), limit: 40 }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });
});

// ── dispatch_check ──────────────────────────────────────────────────────────

describe('dispatch_check, today', () => {
  const auth = { 'x-test-user': 'auth0|ops' };

  beforeEach(async () => {
    // The test repository's code map, as `dispatch.int.spec.ts` sets it.
    h.store.branchFiles.set(`${TEST_IDS.repositoryId}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(TEST_IDS.repositoryId);
    if (map === null) throw new Error('no code map');
    h.baseMoves.addRepository(TEST_IDS.repositoryId, {
      index: map.index,
      at: new Date('2026-01-01T00:00:00.000Z'),
    });
  });

  // The bug the running change request is linked to.
  let bugId: string;

  // A running change request declaring `payments`, linked to a bug.
  async function running(): Promise<string> {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(auth)
      .send({
        clientId: TEST_IDS.clientId,
        customerId: CUSTOMER,
        kind: 'bug',
        title: 'A bug',
        description: 'Something',
        projectIds: [TEST_IDS.projectId],
        expected: 'It works',
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    bugId = (res.body.data as { id: string }).id;
    const cr = await seedChangeRequest(h, { title: 'Declares payments', status: 'design' });
    expect(cr.id).toBe(CR);
    const row = h.store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(cr.id, {
      ...row,
      metadata: { ...row.metadata, areas: [{ area: 'payments', role: 'primary' }] },
    });
    await getWorkItemChangeRequests().link(
      bugId,
      {
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        covers: [],
        after: [],
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
    return cr.id;
  }

  it('nothing landed: no finding, never fetched; no branch yet, said (5.2)', async () => {
    const id = await running();
    const result = await dispatchCheck(OPS, { changeRequestId: id, fresh: false }, EVERYONE);
    expect(dispatchCheckResultSchema.parse(result)).toEqual(result);
    expect(result).toEqual({
      says: 'Nothing it was written against has moved: it is not out of date. It has no branch yet.',
      check: { changeRequestId: CR, customerId: CUSTOMER, fetchedAt: null, finding: null },
      branch: null,
    });
  });

  // 5.2: its own branch beside the base — here, on the remote, and a step's commit not pushed.
  describe('its own branch (5.2)', () => {
    const BRANCH = 'rogo/cr-1-declares-payments';
    const LOCAL = 'a'.repeat(40);
    const REMOTE = 'b'.repeat(40);

    async function withBranch(): Promise<{ id: string; git: FakeGitService }> {
      const id = await running();
      const row = h.store.changeRequests.get(id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(id, { ...row, featureBranchName: BRANCH });
      const git = getGitService() as FakeGitService;
      git.refs.set(BRANCH, LOCAL);
      return { id, git };
    }

    it('in step: the same head here and on the remote', async () => {
      const { id, git } = await withBranch();
      git.remoteHeads.set(`${TEST_IDS.repositoryId}:${BRANCH}`, LOCAL);
      const result = await dispatchCheck(OPS, { changeRequestId: id, fresh: false }, EVERYONE);
      expect(dispatchCheckResultSchema.parse(result)).toEqual(result);
      expect(result.branch).toEqual({
        name: BRANCH,
        local: LOCAL,
        remote: LOCAL,
        pushPending: null,
        remoteRead: 'read',
        remoteReason: null,
      });
      expect(result.says).toBe(
        `Nothing it was written against has moved: it is not out of date. Its branch ${BRANCH} is at aaaaaaa, here and on the remote.`,
      );
    });

    it('a mismatch and a push pending: both said', async () => {
      const { id, git } = await withBranch();
      git.remoteHeads.set(`${TEST_IDS.repositoryId}:${BRANCH}`, REMOTE);
      git.refs.set(pushPendingRef(BRANCH), LOCAL);
      const result = await dispatchCheck(OPS, { changeRequestId: id, fresh: false }, EVERYONE);
      expect(result.branch).toMatchObject({ local: LOCAL, remote: REMOTE, pushPending: LOCAL });
      expect(result.says).toBe(
        `Nothing it was written against has moved: it is not out of date. Its branch ${BRANCH} differs: aaaaaaa here, bbbbbbb on the remote. A step's commit aaaaaaa is not pushed yet (push pending): the next step pushes it first.`,
      );
    });

    it('not on the remote, and a remote that cannot be read', async () => {
      const { id, git } = await withBranch();
      git.remoteHeads.set(`${TEST_IDS.repositoryId}:${BRANCH}`, null);
      const absent = await dispatchCheck(OPS, { changeRequestId: id, fresh: false }, EVERYONE);
      expect(absent.branch).toMatchObject({ remote: null, remoteRead: 'read' });
      expect(absent.says).toContain(
        `Its branch ${BRANCH} is at aaaaaaa here and is not on the remote.`,
      );
      git.remoteHeadFails = new Error('Could not resolve host: github.com');
      const unread = await dispatchCheck(OPS, { changeRequestId: id, fresh: false }, EVERYONE);
      expect(unread.branch).toMatchObject({
        remote: null,
        remoteRead: 'unreadable',
        remoteReason: 'Could not resolve host: github.com',
      });
      expect(unread.says).toContain(
        'the remote could not be read (Could not resolve host: github.com).',
      );
    });
  });

  it('something landed in its areas, read fresh: the landed finding, said by its kind', async () => {
    const id = await running();
    const pushed = h.baseMoves.land(
      TEST_IDS.repositoryId,
      ['payments/refunds/partial.ts'],
      new Date(Date.now() + 60_000),
    );
    const result = await dispatchCheck(OPS, { changeRequestId: id, fresh: true }, EVERYONE);
    expect(dispatchCheckResultSchema.parse(result)).toEqual(result);
    // The finding is about its base alone: what landed there since its basis. Its own branch —
    // local head, remote head, a push still pending — is beside it (5.2).
    expect(wire(result)).toEqual({
      says: 'It is out of date (landed). It has no branch yet.',
      // 5.2: its own branch beside the base; it has none yet.
      branch: null,
      check: {
        changeRequestId: CR,
        customerId: CUSTOMER,
        fetchedAt: T,
        finding: {
          kind: 'landed',
          key: `landed:${CR}:${pushed}`,
          changeRequest: {
            kind: 'change_request',
            id: CR,
            displayNumber: 'CR-1',
            title: 'Declares payments',
            repositoryId: TEST_IDS.repositoryId,
            repositoryName: 'Test Repository',
            workItemId: bugId,
            station: 'design',
            state: 'moving',
            started: true,
          },
          basis: { kind: 'time', sha: null, at: T },
          landed: [
            {
              repositoryId: TEST_IDS.repositoryId,
              sha: pushed,
              at: T,
              subject: 'change payments/refunds/partial.ts',
              changeRequest: null,
              functionalAreas: [{ functionalAreaId: 'refunds', files: 1 }],
            },
          ],
          judgement: {
            id: null,
            reason: null,
            redo: null,
            note: null,
            at: null,
            status: 'pending',
          },
          // What the Dispatcher proposes, as the finding's own facts (_plans/next-actions.md 8.1).
          proposes: {
            kind: 'redo',
            changeRequestId: CR,
            step: 'detailed_design',
            from: pushed,
            note: null,
          },
        },
      },
    });
  });

  it('a change request it does not know: 404', async () => {
    await expect(
      dispatchCheck(OPS, { changeRequestId: randomUUID(), fresh: false }, EVERYONE),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });
});

// ── set_areas ───────────────────────────────────────────────────────────────

describe('set_areas, today', () => {
  const PERSON = 'ada@example.com';
  const AREAS = [{ area: 'unmapped', role: 'primary', reason: 'the operator read the request' }];
  let system: SystemActor;

  beforeEach(async () => {
    const added = await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    system = { kind: 'system', systemId: added.id, name: added.name, customerId: null };
  });

  // Asked by the System, approved by a person: the request, its outcome and what recovery reads.
  async function setThrough(changeRequestId: string) {
    const tool = DRAFT_TOOLS.set_areas;
    const asked = await tool.run(
      system,
      {
        changeRequestId,
        areas: AREAS,
        reason: REASON,
      } as never,
      EVERYONE,
    );
    expect(actToolResultSchema.parse(asked)).toBeTruthy();
    if (asked.status !== 'needs_approval') throw new Error(`not filed: ${asked.status}`);
    const { request: approved } = await getApprovalService().approve(
      asked.requestId,
      PERSON,
      EVERYONE,
    );
    if (approved.executionId === null) throw new Error('no execution');
    const recovered = await tool.executor.effectOf({
      request: approved,
      executionId: approved.executionId,
      approvedBy: PERSON,
    });
    return { asked, approved, recovered };
  }

  // 6.1 (was `metadata.areas`, no revision): the revision the list writer committed, each entry
  // with its role, status, reason and `unusedReason` — the same from `act` and from `effectOf`, so
  // a recovered approval saves what the act would have.
  it('a change request with a functional area list: the revision written, its entries (6.1)', async () => {
    const cr = await seedChangeRequest(h, { title: 'Classified', status: 'implementation' });
    expect(cr.id).toBe(CR);
    const { asked, approved, recovered } = await setThrough(cr.id);
    expect(wire(asked)).toEqual({
      status: 'needs_approval',
      requestId: asked.requestId,
      summary: `Set the functional areas of change request ${CR} to primary:unmapped.`,
      approveUrl: expect.stringContaining('/approvals/') as unknown,
      policy: "set_areas always needs a person's approval.",
    });
    expect(approved.status).toBe('approved');
    const list = await currentFunctionalAreaList(CR);
    if (list === null) throw new Error('no list');
    const outcome = {
      status: 'done',
      says: `Its functional area list is now revision ${String(list.revision)}: primary:unmapped (existing).`,
      output: {
        changeRequestId: CR,
        revision: list.revision,
        entries: [
          {
            functionalAreaId: 'unmapped',
            role: 'primary',
            status: 'existing',
            reason: 'the operator read the request',
          },
        ],
      },
    };
    expect(wire(approved.result)).toEqual({
      code: 'done',
      message: `Done: Set the functional areas of change request ${CR} to primary:unmapped.`,
      output: outcome,
    });
    // A recovered approval (`effectOf`): the act's own outcome.
    expect(recovered).toEqual({ status: 'done', output: outcome });
    expect(recovered).toEqual({
      status: 'done',
      output: (approved.result as { output: unknown }).output,
    });
  });

  it('an `unusedReason` comes back; a reason-only correction is seen by `effectOf` (6.1)', async () => {
    const cr = await seedChangeRequest(h, { title: 'Classified', status: 'implementation' });
    const tool = DRAFT_TOOLS.set_areas;
    const padded = [{ ...AREAS[0], unusedReason: 'kept for the reviewers' }];
    const asked = await tool.run(
      system,
      {
        changeRequestId: cr.id,
        areas: padded,
        reason: REASON,
      } as never,
      EVERYONE,
    );
    if (asked.status !== 'needs_approval') throw new Error(`not filed: ${asked.status}`);
    // Before the approval: the reason asked does not stand yet.
    const before = await tool.executor.effectOf({
      // `effectOf` reads only the request's args.
      request: { args: { changeRequestId: cr.id, areas: padded, reason: REASON } } as never,
      executionId: 'x',
      approvedBy: PERSON,
    });
    expect(before).toEqual({ status: 'not_done' });
    const { request: approved } = await getApprovalService().approve(
      asked.requestId,
      PERSON,
      EVERYONE,
    );
    const output = (approved.result as { output: { says: string; output: { entries: unknown[] } } })
      .output;
    expect(output.output.entries).toEqual([
      {
        functionalAreaId: 'unmapped',
        role: 'primary',
        status: 'existing',
        reason: 'the operator read the request',
        unusedReason: 'kept for the reviewers',
      },
    ]);
    expect(output.says).toContain(
      'primary:unmapped (existing, listed though no file lands in it: kept for the reviewers)',
    );
    // The same ids and roles, another reason: not what stands.
    const reworded = await tool.executor.effectOf({
      request: {
        ...approved,
        args: {
          changeRequestId: cr.id,
          areas: [{ ...padded[0], reason: 'another reading' }],
          reason: REASON,
        },
      },
      executionId: 'y',
      approvedBy: PERSON,
    });
    expect(reworded).toEqual({ status: 'not_done' });
  });

  it('a change request without a list (from before 15): `revision: null`, its areas, said (6.1)', async () => {
    const created = await getChangeRequestService().create(
      { repositoryId: TEST_IDS.repositoryId, title: 'Legacy', requirements: 'r' },
      'tester',
    );
    const intake = activityRecord(created.id, {
      id: randomUUID(),
      activityType: 'request_intake',
      outputData: { areas: [{ area: 'unmapped', role: 'primary', reason: 'the analyst' }] },
    });
    h.store.activityRecords.set(intake.id, intake);
    const { approved, recovered } = await setThrough(created.id);
    expect(approved.status).toBe('approved');
    const outcome = {
      status: 'done',
      says: "Its areas are now primary:unmapped. It has no functional area list (a change request from before lists): they were written to its intake's classification, with no revision.",
      output: { changeRequestId: created.id, revision: null, areas: AREAS },
    };
    expect(wire(approved.result)).toEqual({
      code: 'done',
      message: `Done: Set the functional areas of change request ${created.id} to primary:unmapped.`,
      output: outcome,
    });
    expect(recovered).toEqual({ status: 'done', output: outcome });
  });
});

// ── the act cards' `describe` ───────────────────────────────────────────────

// The card text an approval request shows (and the `needs_approval` summary): the tool's executor
// `describe`, on the args and the fingerprint the request was made on.
function cardOf(
  tool: { executor: { describe: (request: never) => string } },
  name: string,
  args: Record<string, unknown>,
  facts: Record<string, unknown> = {},
): string {
  return tool.executor.describe({
    tool: name,
    subject: { kind: 'change_request', id: CR },
    args: { reason: REASON, ...args },
    facts,
  } as never);
}

// What a gate rewind drops, as `retry_step` gathers it into its facts (`whatARetryDrops`). The CR
// branch holds code commits only (_plans/cr-lands-as-one-commit.md 1.4): a phase's own work, never
// a step's result.
const DROPS = whatARetryDrops({
  target: { scope: 'phase', stepIndex: 2, phaseId: 'p2', label: 'Phase 2: Code review' },
  branch: {
    head: 'h',
    startsOver: false,
    resetTo: 'r',
    notReset: null,
    dropped: {
      count: 2,
      commits: [
        { sha: 'a38730fb5944', subject: 'Retry the refund once before failing it' },
        { sha: 'c639b8bf427b', subject: 'Phase 2: Code review fixes' },
      ],
    },
    base: { branch: 'develop', sha: null, ahead: 0, clean: null, conflicts: [] },
  },
  verdicts: [
    { step: 'Phase 2: Code review', activityType: 'local_verification', verdict: 'rejected' },
  ],
} as never);

describe('redo_from_step, today', () => {
  const tool = TICKET_TOOLS.redo_from_step;

  it('names the step and its options, then what it drops, from its facts (6.2)', () => {
    // 6.3: approved, it files a redo request, which its workflow runs.
    expect(cardOf(tool, 'redo_from_step', { changeRequestId: CR, activityType: 'developer' })).toBe(
      `Redo change request ${CR} from developer. Approved, it files a redo request, which its workflow runs.`,
    );
    expect(
      cardOf(
        tool,
        'redo_from_step',
        {
          changeRequestId: CR,
          activityType: 'code_review_l1',
          phaseId: 'p2',
          updateBase: true,
          currentDefinition: true,
          instructions: 'Keep the fix.',
          previewToken: 'tok',
        },
        {
          changeRequestId: CR,
          runId: 'run-1',
          activityType: 'code_review_l1',
          phaseId: 'p2',
          redoTarget: { scope: 'phase', stepIndex: 2, phaseId: 'p2', label: 'Phase 2' },
          previewToken: 'tok',
          drops: DROPS,
        },
      ),
    ).toBe(
      `Redo change request ${CR} from code_review_l1 in phase p2, updated from its base, on today’s definition. ${String(DROPS)} Approved, it files a redo request, which its workflow runs.`,
    );
  });
});

describe('restart_cr, today', () => {
  const tool = TICKET_TOOLS.restart_cr;

  it('one sentence, then what it drops when its facts name it (6.2)', () => {
    const card = `Restart change request ${CR}: redo it from its first step.`;
    // 6.3: approved, a restart files a redo request, which its workflow runs.
    const filed = ' Approved, it files a redo request, which its workflow runs.';
    expect(cardOf(tool, 'restart_cr', { changeRequestId: CR })).toBe(`${card}${filed}`);
    expect(
      cardOf(
        tool,
        'restart_cr',
        { changeRequestId: CR, instructions: 'Start over.' },
        {
          changeRequestId: CR,
          runId: 'run-1',
          activityType: 'design_triage',
          redoTarget: null,
          previewToken: null,
          drops: DROPS,
        },
      ),
    ).toBe(`${card} ${String(DROPS)}${filed}`);
    // One stranded on an older workflow version goes back to a draft instead: no redo is filed.
    expect(
      cardOf(tool, 'restart_cr', { changeRequestId: CR }, { stranded: true, runId: null }),
    ).toBe(card);
  });
});

describe('retry_step, today', () => {
  const tool = ACT_ALONE_TOOLS.retry_step;

  // 6.3: approved, a retry files a redo request, which the workflow runs — said on the card.
  const NEXT = ' Approved, it files a redo request, which its workflow runs.';

  it('names what it drops from its facts, and that approved it files a redo request (6.3)', () => {
    expect(DROPS).toEqual(expect.any(String));
    expect(cardOf(tool, 'retry_step', { changeRequestId: CR }, { drops: null })).toBe(
      `Retry the failed step of change request ${CR}: redo that step alone.${NEXT}`,
    );
    expect(
      cardOf(tool, 'retry_step', { changeRequestId: CR, failedRecordId: 'ar-1' }, { drops: null }),
    ).toBe(
      `Retry the failed step of change request ${CR} (failed record ar-1): redo that step alone.${NEXT}`,
    );
    expect(
      cardOf(tool, 'retry_step', { changeRequestId: CR, failedRecordId: 'ar-1' }, { drops: DROPS }),
    ).toBe(
      `Retry the failed step of change request ${CR} (failed record ar-1). ${String(DROPS)}${NEXT}`,
    );
  });

  it('the drops sentence its facts carry', () => {
    expect(DROPS).toBe(
      'It redoes from Phase 2: Code review and drops 2 commits (a38730f Retry the refund once before failing it; c639b8b Phase 2: Code review fixes) and 1 review verdict.',
    );
  });
});

// 6.3: the other card acts whose approved outcome hands on to someone else say who.
describe('reconcile_cr, resume_cr, start_ready_draft: who acts next (6.3)', () => {
  it('each card says what it does once approved, and who acts then', () => {
    expect(cardOf(ACT_ALONE_TOOLS.reconcile_cr, 'reconcile_cr', { changeRequestId: CR })).toBe(
      `Reconcile the pending tickets of change request ${CR} from the results Rogo holds for them. Approved, it delivers them to its workflow, which then carries each step on.`,
    );
    expect(cardOf(ACT_ALONE_TOOLS.resume_cr, 'resume_cr', { changeRequestId: CR })).toBe(
      // `resume_cr` unpauses, and only that (_plans/next-actions.md 4.6).
      `Unpause change request ${CR}. Approved, it sends the resume to its workflow (through the Dispatcher, or the control route where the Dispatcher would not), which then carries on.`,
    );
    expect(
      cardOf(ACT_ALONE_TOOLS.start_ready_draft, 'start_ready_draft', { changeRequestId: CR }),
    ).toBe(
      `Start draft ${CR}, whose turn has come. Approved, the Dispatcher starts it; its workflow then runs from the first step.`,
    );
  });
});

describe('recover_cr, today', () => {
  const tool = RECOVERY_TOOLS.recover_cr;

  it('names the cause by its action, and that `not_picked_up` files a worker restart request the worker acts on (6.3)', () => {
    expect(cardOf(tool, 'recover_cr', { changeRequestId: CR })).toBe(
      `Recover change request ${CR}'s stranded workflow (not_picked_up: restart the worker). Approved, it files a worker restart request: the worker acts on it — it exits, its restart policy brings it back, and the step is picked up then.`,
    );
    expect(cardOf(tool, 'recover_cr', { changeRequestId: CR, action: 'restart' })).toBe(
      `Recover change request ${CR}'s stranded workflow (cannot_replay: terminate its run, then restart it). Approved, a new run then starts at its first step.`,
    );
    expect(cardOf(tool, 'recover_cr', { changeRequestId: CR, action: 'cancel' })).toBe(
      `Recover change request ${CR}'s stranded workflow (cannot_replay: terminate its run, then cancel it).`,
    );
  });
});
