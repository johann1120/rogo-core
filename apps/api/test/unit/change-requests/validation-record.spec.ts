// in-session-doer-validation 5.6 — the validation record: server-owned, on the draft so a restart
// finds it, every round kept whatever its outcome, the judge's call apart from the doer's reply.
// A delivery carries a summary of it (`outputData.validation`) holding only the calls made on the
// very answers delivered; a draft recorded before a restart in the middle of a judge round is
// delivered with that round `not_checked`; a failover that restores the draft keeps the rounds.

import type { Obligation } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type {
  IHeadlessAgentRunner,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  type ActivityHost,
  buildSubmitTool,
  createEngine,
  createValidationRecordStore,
  DraftState,
  type EngineRunContext,
  type ObtainInput,
  outputOf,
  parseValidationRecord,
  type StructuredContract,
  toolWireName,
  VALIDATION_OUTPUT_KEY,
  type ValidationRecord,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  answerDigest,
  closeUnfinishedRounds,
  emptyValidationRecord,
  NOT_CHECKED_REASONS,
  readJudgedAnswers,
  withExchangeDropped,
  withResults,
  withRound,
  withRoundFinished,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { getLogger } from '../../../src/logger.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const OBLIGATION: Obligation = {
  id: 'rules.no-secrets#1',
  documentId: 'rules.no-secrets',
  n: 1,
  text: 'No secret is logged.',
  level: 'must',
  evidence: 'cite_file',
  digest: '00000000',
};

const AT = '2026-10-16T10:00:00.000Z';

const asked = (locator: string) => ({
  obligationId: OBLIGATION.id,
  documentId: OBLIGATION.documentId,
  level: 'must' as const,
  locator,
  workDigest: answerDigest(OBLIGATION.id, { n: 1, status: 'holds', locator }),
});

// A round on `locator` that the judge answered `call`, or — `open` — that never finished.
function roundOn(
  record: ValidationRecord,
  round: number,
  locator: string,
  outcome: 'contradicts' | 'supports' | 'open',
): ValidationRecord {
  const started = withRound(record, {
    round,
    startedAt: AT,
    calls: 1,
    asked: [asked(locator)],
  });
  if (outcome === 'open') return started;
  return withRoundFinished(
    withResults(started, [
      {
        ...asked(locator),
        round,
        result: outcome,
        call: outcome,
        sentence: 'The line logs the raw input.',
        quote: 'console.log(line);',
        model: 'openrouter/judge-1',
        family: 'openai',
        at: AT,
      },
    ]),
    round,
    AT,
  );
}

// ── on the draft ─────────────────────────────────────────────────────────────

describe('the record on the draft', () => {
  it('survives hydrate: what the draft persists is what a restart reads back', () => {
    const state = new DraftState<unknown>('developer@1');
    const record = roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'contradicts');
    state.recordValidationRecord(record);
    const patch = state.draftPatch();
    expect(patch['validationRecord']).toStrictEqual(record);

    const restarted = new DraftState<unknown>('developer@1');
    restarted.hydrate(structuredClone(patch));
    expect(restarted.validationRecord()).toStrictEqual(record);
    // Replacing, like the rest of the draft: a hydrate with none empties it.
    restarted.hydrate(null);
    expect(restarted.validationRecord()).toBeUndefined();
  });

  it('a record that does not parse is dropped; the rest of the draft hydrates', () => {
    const state = new DraftState<unknown>('developer@1');
    state.hydrate({
      shape: 'structured_draft',
      contractId: 'developer@1',
      toolCalls: [{ tool: 'report_step', input: {} }],
      validationRecord: { version: 9 },
    });
    expect(state.toolCalls()).toHaveLength(1);
    expect(state.validationRecord()).toBeUndefined();
    expect(parseValidationRecord({ version: 9 })).toBeUndefined();
  });

  it('the store changes the state at once, and writes its key in order', async () => {
    const state = new DraftState<unknown>('developer@1');
    const writes: unknown[] = [];
    const store = createValidationRecordStore({
      activityRecordId: 'rec-1',
      state,
      persist: (patch) => {
        writes.push(patch['validationRecord']);
        return Promise.resolve();
      },
    });
    const first = store.update((record) => roundOn(record, 1, 'src/log.ts', 'open'));
    // Seen before the write lands.
    expect(state.validationRecord()?.judge.rounds).toHaveLength(1);
    await first;
    await store.update((record) => withRoundFinished(record, 1, AT));
    expect(writes).toHaveLength(2);
    expect(writes.at(-1)).toStrictEqual(state.validationRecord());
  });

  it('a write that fails is reported, never thrown', async () => {
    const failed: unknown[] = [];
    const store = createValidationRecordStore({
      activityRecordId: 'rec-1',
      state: {},
      persist: () => Promise.reject(new Error('db down')),
      onPersistFailed: (error) => failed.push(error),
    });
    await store.update((record) => roundOn(record, 1, 'src/log.ts', 'open'));
    expect(failed).toHaveLength(1);
    expect(store.read().judge.rounds).toHaveLength(1);
  });

  it('a write that fails is logged whatever the host passes — with no onPersistFailed too (run-logging 6.4)', async () => {
    const warn = vi.spyOn(getLogger(), 'warn').mockImplementation(() => {
      // Silenced: the spec reads the call.
    });
    try {
      const failure = new Error('db down');
      const store = createValidationRecordStore({
        activityRecordId: 'rec-1',
        state: {},
        persist: () => Promise.reject(failure),
      });
      await expect(
        store.update((record) => roundOn(record, 1, 'src/log.ts', 'open')),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith({ err: failure }, 'validation_record.persist_failed');
      expect(store.read().judge.rounds).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

// ── closing and dropping ─────────────────────────────────────────────────────

describe('rounds that never finished, and findings a bound dropped', () => {
  it('an unfinished round is closed not_checked (interrupted); a finished one is left as it was', () => {
    const record = roundOn(
      roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'contradicts'),
      2,
      'src/log.ts:2',
      'open',
    );
    const closed = closeUnfinishedRounds(record, AT);
    expect(closed.changed).toBe(true);
    expect(
      closed.record.judge.results.map((entry) => [entry.round, entry.result, entry.reason ?? null]),
    ).toStrictEqual([
      [1, 'contradicts', null],
      [2, 'not_checked', 'interrupted'],
    ]);
    expect(closed.record.judge.rounds.every((round) => round.finishedAt !== undefined)).toBe(true);
    expect(closeUnfinishedRounds(closed.record, AT).changed).toBe(false);
  });

  it('a dropped round keeps the judge’s call beside the bound that dropped it', () => {
    const record = withExchangeDropped(
      roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'contradicts'),
      1,
      'runner',
    );
    expect(record.judge.results[0]).toMatchObject({
      result: 'dropped',
      call: 'contradicts',
      reason: 'runner',
    });
    expect(record.judge.rounds[0]?.exchange).toBe('dropped');
  });
});

// ── the delivery ─────────────────────────────────────────────────────────────

const conformanceSchema = z.object({
  documentConformance: z.array(
    z.object({
      documentId: z.string(),
      status: z.enum(['holds', 'not_applicable', 'waived']),
      items: z
        .array(
          z.object({
            n: z.number(),
            status: z.enum(['holds', 'not_applicable', 'not_followed']),
            locator: z.string().optional(),
            reason: z.string().optional(),
            judgeReply: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
});
type Payload = z.infer<typeof conformanceSchema>;
interface GateCtx {
  documents: {
    profile: null;
    pathExists: null;
    acceptedDecisionIds: string[];
    ledger: { digest: string; obligations: Obligation[] };
  };
}

const GATE: GateCtx = {
  documents: {
    profile: null,
    pathExists: null,
    acceptedDecisionIds: [],
    ledger: { digest: '0000000000000000', obligations: [OBLIGATION] },
  },
};

function payloadAt(locator: string, judgeReply?: string): Payload {
  return {
    documentConformance: [
      {
        documentId: OBLIGATION.documentId,
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator, ...(judgeReply !== undefined && { judgeReply }) },
        ],
      },
    ],
  };
}

const SERVER = 'rogo_validation_test';
const SUBMIT = 'submit_validation_test';
const CONTRACT_ID = 'validation_test@1';

function contract(over: Partial<StructuredContract<Payload, GateCtx>> = {}) {
  const base: StructuredContract<Payload, GateCtx> = {
    id: CONTRACT_ID,
    activityType: 'validation_test',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema: conformanceSchema,
    buildTools: (input) => {
      const state = new DraftState<Payload>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema: conformanceSchema, submitTool: SUBMIT },
              description: 'Submit.',
              inputSchemaShape: conformanceSchema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve(GATE),
    gate: () => null,
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => payloadAt('src/log.ts'),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: 'validated',
      contractId: CONTRACT_ID,
      payload,
      documents: [],
    }),
    answersObligations: {
      answersOf: (payload) => payload.documentConformance,
      contextOf: (ctx) => ({ answers: ctx.documents }) as never,
    },
    allowedTools: [toolWireName(SERVER, SUBMIT)],
    disallowedTools: [],
  };
  return { ...base, ...over };
}

describe('the summary a delivery carries', () => {
  it('holds the judge’s latest call on the delivered answer, the reply beside it', () => {
    const record = roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'contradicts');
    const output = outputOf(
      contract(),
      payloadAt('src/log.ts', 'The caller redacts first.'),
      GATE,
      record,
    );
    expect(output['validation']).toMatchObject({
      version: 1,
      judge: {
        rounds: 1,
        calls: 1,
        answers: [
          {
            obligationId: OBLIGATION.id,
            result: 'contradicts',
            sentence: 'The line logs the raw input.',
            quote: 'console.log(line);',
            model: 'openrouter/judge-1',
            family: 'openai',
            round: 1,
            reply: 'The caller redacts first.',
          },
        ],
      },
    });
  });

  it('a call made on an earlier answer is not trusted for the delivered one', () => {
    const record = roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'supports');
    const output = outputOf(contract(), payloadAt('src/redact.ts'), GATE, record);
    expect(output['validation']).toMatchObject({
      judge: {
        answers: [{ locator: 'src/redact.ts', result: 'not_checked', reason: 'not_judged' }],
      },
    });
  });

  // one-citation-reader-and-shared-helpers 4.3 (D2i): evidence `none` names no place — the gate
  // never checks a locator on it, and the judge reads none, so the delivery reports no call on it.
  it('a `must` whose evidence is `none` is no answer the judge reads, stray locator or not', () => {
    const none = { ...OBLIGATION, evidence: 'none' as const };
    const gate: GateCtx = {
      documents: { ...GATE.documents, ledger: { ...GATE.documents.ledger, obligations: [none] } },
    };
    const answering = contract().answersObligations;
    if (answering === undefined) throw new Error('no answering');
    expect(readJudgedAnswers(answering, payloadAt('src/log.ts'), gate)).toStrictEqual([]);
    expect(readJudgedAnswers(answering, payloadAt('src/log.ts'), GATE)).toHaveLength(1);
    // A record from before the retired judge's last round (11.4): its summary reports the judge.
    const judged = roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'supports');
    expect(outputOf(contract(), payloadAt('src/log.ts'), gate, judged)).toMatchObject({
      validation: { judge: { answers: [] } },
    });
  });

  it('records the citation reader’s reasons for an answer it could not check (4.3)', () => {
    expect(NOT_CHECKED_REASONS).toEqual(
      expect.arrayContaining([
        'excerpt_unavailable',
        'oversized',
        'outside_worktree',
        'unreadable',
        'over_file_cap',
        'not_read',
        'no_snapshot',
        'title_generated',
        'no_test_files',
        'test_not_written',
      ]),
    );
  });

  // The obligation judge is retired (verified-review-cycle 11.4): a record without its rounds
  // reports no judge, whatever the contract.
  it('no record, no summary; a record holding no judge round reports no judge', () => {
    expect(outputOf(contract(), payloadAt('src/log.ts'), GATE)).not.toHaveProperty(
      VALIDATION_OUTPUT_KEY,
    );
    const output = outputOf(
      contract(),
      payloadAt('src/log.ts'),
      GATE,
      emptyValidationRecord('rec-1'),
    );
    expect(output['validation']).toStrictEqual({
      version: 1,
      readyCheck: [],
      droppedFollowUps: [],
    });
  });
});

// ── a restart ────────────────────────────────────────────────────────────────

const RECORD = 'record-1';

function context(): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'validation_test',
    crNumber: 7,
    crSlug: 'validation',
    crTitle: 'Validation',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-validation',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-16',
    agentId: 'agent-1',
  };
}

describe('a restart with an unfinished judge exchange', () => {
  let store: InMemoryStore;
  let persister: FakeArtifactPersister;

  beforeEach(() => {
    store = createInMemoryStore();
    persister = new FakeArtifactPersister(store);
  });

  function seedRecord(outputData: Record<string, unknown>): void {
    const now = new Date();
    store.activityRecords.set(RECORD, {
      id: RECORD,
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'validation_test',
      agentId: null,
      status: 'running',
      attemptNumber: 2,
      maxAttempts: 3,
      inputData: null,
      outputData,
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  it('is delivered with that round not_checked — the host never asked again', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(payloadAt('src/log.ts:2'));
    draft.recordValidationRecord(
      roundOn(
        roundOn(emptyValidationRecord(RECORD), 1, 'src/log.ts', 'contradicts'),
        2,
        'src/log.ts:2',
        'open',
      ),
    );
    seedRecord(draft.draftPatch());
    let asked = 0;
    const host: ActivityHost = {
      obtainSubmission: () => {
        asked += 1;
        return Promise.resolve({ payload: undefined, degraded: false });
      },
    };

    const outcome = await createEngine({
      persister,
      comments: new TestStepComments(store),
      audit: new FakeAuditEmitter(),
    }).runActivity({ contract: contract(), activityRole: 'coder' }, host, context());

    expect(asked).toBe(0);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output['validation']).toMatchObject({
      judge: {
        answers: [
          { locator: 'src/log.ts:2', result: 'not_checked', reason: 'interrupted', round: 2 },
        ],
      },
    });
    // The record on the activity is closed too — every round of it kept.
    const persisted = parseValidationRecord(
      store.activityRecords.get(RECORD)?.outputData?.['validationRecord'],
    );
    expect(persisted?.judge.results.map((entry) => [entry.round, entry.result])).toStrictEqual([
      [1, 'contradicts'],
      [2, 'not_checked'],
    ]);
    expect(persisted?.judge.rounds.every((round) => round.finishedAt !== undefined)).toBe(true);
  });

  it('a record whose rounds all finished is delivered too — the output replaces the draft', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission(payloadAt('src/log.ts:2'));
    draft.recordValidationRecord(
      roundOn(emptyValidationRecord(RECORD), 1, 'src/log.ts:2', 'contradicts'),
    );
    seedRecord(draft.draftPatch());
    const host: ActivityHost = {
      obtainSubmission: () => Promise.resolve({ payload: undefined, degraded: false }),
    };

    const outcome = await createEngine({
      persister,
      comments: new TestStepComments(store),
      audit: new FakeAuditEmitter(),
    }).runActivity({ contract: contract(), activityRole: 'coder' }, host, context());

    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    const delivered = parseValidationRecord(outcome.output['validationRecord']);
    expect(delivered?.judge.results.map((entry) => [entry.round, entry.result])).toStrictEqual([
      [1, 'contradicts'],
    ]);
  });
});

// ── a failover ───────────────────────────────────────────────────────────────

describe('a writing run that fails over', () => {
  afterEach(() => {
    resetArtifactPersister();
  });

  it('restores the draft as the attempt found it — and keeps the judge rounds it paid for', async () => {
    const store = createInMemoryStore();
    const persister = new FakeArtifactPersister(store);
    registerArtifactPersister(persister);
    const now = new Date();
    store.activityRecords.set('rec-1', {
      id: 'rec-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'developer',
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {},
      outputData: null,
      errorMessage: null,
      correlationId: 'c',
      deliveredSha: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const state = new DraftState<unknown>('developer@1');
    const round = roundOn(emptyValidationRecord('rec-1'), 1, 'src/log.ts', 'contradicts');
    const runner: IHeadlessAgentRunner = {
      async run(params): Promise<RunResult> {
        state.recordSubmission(payloadAt('src/log.ts'));
        state.recordValidationRecord(round);
        await persister.mergeOutputData('rec-1', state.draftPatch());
        await params.subscription?.restoreWorkspace?.();
        return noRun();
      },
    };
    const host = createHeadlessHost(runner, {
      prompt: 'go',
      cwd: '/w',
      model: 'm',
      authMode: 'subscription',
      subscription: { holder: 'rec-1', restoreWorkspace: () => Promise.resolve() },
    });
    await host.obtainSubmission({
      spec: {
        contract: { serverName: 'developer', submitTool: 'submit_file_changes' },
        activityRole: 'coder',
      },
      context: { activityType: 'developer', activityRecordId: 'rec-1' },
      gateContext: {},
      outputSchema: '',
      session: {
        sessionTools: { serverName: 'developer', tools: [] },
        tools: [],
        allowedTools: [],
        disallowedTools: [],
        state,
      },
    } as unknown as ObtainInput);

    // The submission is rolled back with the files; the rounds are not.
    expect(state.submitted()).toBeUndefined();
    expect(state.validationRecord()).toStrictEqual(round);
    expect(store.activityRecords.get('rec-1')?.outputData?.['validationRecord']).toStrictEqual(
      round,
    );
  });
});
