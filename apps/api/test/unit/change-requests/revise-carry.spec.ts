// The carry of a revise (obligation-list-review-and-scoped-revision 3.3): answers carry over by
// merge, so the stored ledger stays whole and `owedOf` still owes every obligation; each carried
// answer records the delivery it came from (`carriedAnswers`); and the run's own validation record
// is seeded from the base's. The obligation judge that read the seeded calls is retired
// (verified-review-cycle 11.4): a base record kept with its rounds still seeds a revise, as data.

import { mkdirSync, writeFileSync } from 'node:fs';

import type { DocumentConformance, Obligation, ObligationLevel } from '@rogo/api-schemas';
import { flatLegacyView } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  createFinalizeHost,
  DraftState,
  type ValidationRecord,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { CARRIED_ANSWERS_KEY } from '../../../src/change-requests/core/structured-contract/revise-carry.js';
import { mergeAnswers } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { submissionFactsDigest } from '../../../src/change-requests/core/structured-contract/submission-facts.js';
import {
  nextJudgeRound,
  seededValidationRecord,
  seedReviseValidation,
  VALIDATION_RECORD_KEY,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type { DocumentProfileEntry } from '../../../src/governance/core/document-driven-governance/profile.js';
import type { DocumentConformanceGateContext } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import { documentConformanceFindings } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import {
  BASE,
  baseRef,
  FAILED,
  type ReviseWorld,
  RUN,
  reviseDesignContract,
  reviseEngine,
  reviseWorld,
  runContext,
} from './_revise-fixture.js';

// ── the ledger and the work ──────────────────────────────────────────────────

function obligation(id: string, level: ObligationLevel, text: string): Obligation {
  const hash = id.lastIndexOf('#');
  return {
    id,
    documentId: id.slice(0, hash),
    n: Number(id.slice(hash + 1)),
    text,
    level,
    evidence: 'cite_file',
    digest: '00000000',
  };
}

const LEDGER = [
  obligation('checklists.side-effects#1', 'must', 'Every retry is bounded by a ceiling.'),
  obligation('checklists.side-effects#2', 'must', 'The ceiling is configurable.'),
  obligation('checklists.side-effects#3', 'explain', 'A write path names its rollback.'),
  obligation('rules.no-secrets#1', 'must', 'No secret is logged.'),
];

const RUNNER = [
  'export function retry() {',
  '  const MAX_RETRIES = 3;',
  '  return MAX_RETRIES;',
  '}',
].join('\n');
const LOG = 'export function log(line: string) {\n  console.log(redact(line));\n}';
const FILES: ReadonlyMap<string, string> = new Map([
  ['src/runner.ts', RUNNER],
  ['src/log.ts', LOG],
]);

interface Item {
  n: number;
  status: string;
  locator?: string;
  reason?: string;
  judgeReply?: string;
}

function rowsOf(rows: Record<string, Item[]>): DocumentConformance[] {
  return Object.entries(rows).map(([documentId, items]) => ({
    documentId,
    status: 'holds',
    items,
  })) as DocumentConformance[];
}

// The base delivery's answers: every owed obligation answered.
const BASE_ROWS = rowsOf({
  'checklists.side-effects': [
    { n: 1, status: 'holds', locator: 'src/runner.ts:2' },
    { n: 2, status: 'holds', locator: 'src/runner.ts:3' },
    { n: 3, status: 'not_applicable', reason: 'no write path' },
  ],
  'rules.no-secrets': [{ n: 1, status: 'holds', locator: 'src/log.ts' }],
});

// The reviewer disputed `checklists.side-effects#2`: the revise sends that answer alone.
const FRESH_ANSWER = rowsOf({
  'checklists.side-effects': [{ n: 2, status: 'holds', locator: 'src/runner.ts:2' }],
});

const BASE_RECORD_ID = 'rec-base';
const RUN_RECORD_ID = 'rec-run';

const REPLY = 'MAX_RETRIES is read from the settings at boot; line 3 returns it.';
const AT = '2026-10-17T08:00:00.000Z';

// The base run's record as the retired judge left it (verified-review-cycle 11.4): round 1 called
// #2 `contradicts` and the rest `supports`, and the doer kept its answer and replied — what a
// delivery stamped under `validationRecord` before the judge went, and still reads.
function baseRun(): ValidationRecord {
  const answered = BASE_ROWS.flatMap((row) =>
    (row.items ?? [])
      .filter((item) => item.status === 'holds' && item.locator !== undefined)
      .map((item) => ({
        obligationId: `${row.documentId}#${String(item.n)}`,
        documentId: row.documentId,
        level: 'must' as const,
        locator: item.locator ?? '',
        workDigest: `w-${row.documentId}-${String(item.n)}`,
        excerptDigest: `e-${row.documentId}-${String(item.n)}`,
      })),
  );
  return {
    version: 1,
    activityRecordId: BASE_RECORD_ID,
    judge: {
      rounds: [{ round: 1, startedAt: AT, finishedAt: AT, calls: 1, asked: answered }],
      results: answered.map((entry) => ({
        ...entry,
        round: 1,
        result: callOf(entry.obligationId),
        call: callOf(entry.obligationId),
        at: AT,
      })),
      replies: answered
        .filter((entry) => entry.obligationId === 'checklists.side-effects#2')
        .map((entry) => ({
          obligationId: entry.obligationId,
          round: 1,
          workDigest: entry.workDigest,
          reply: REPLY,
          at: AT,
        })),
    },
    readyCheck: [],
    droppedFollowUps: [],
  };
}

// The retired judge's call on one obligation in the base run: #2 contradicts, the rest supports.
function callOf(id: string): 'contradicts' | 'supports' {
  return id === 'checklists.side-effects#2' ? 'contradicts' : 'supports';
}

// ── carry by merge: the ledger stays whole, owedOf unchanged ─────────────────

function profileEntry(id: string): DocumentProfileEntry {
  const statement = LEDGER.filter((entry) => entry.documentId === id)
    .map((entry) => `${entry.n}. ${entry.text}`)
    .join('\n');
  return {
    id,
    title: id,
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['architecture'],
    activities: { coder: 'Answer each item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/${id}.md`,
    body: `## Items\n\n${statement}`,
    bodySections: [{ heading: 'Items', content: statement }],
    statement,
    digest: documentDigest(id, statement, 'blocking', ''),
    matchedBy: ['developer'],
  };
}

function conformanceContext(): DocumentConformanceGateContext {
  return {
    profile: {
      schemaVersion: 1,
      profileDigest: 'abcd1234abcd1234',
      warnings: [],
      entries: [profileEntry('checklists.side-effects'), profileEntry('rules.no-secrets')],
    },
    ledger: { digest: '0000000000000000', obligations: LEDGER },
    pathExists: () => true,
    contents: FILES,
    acceptedDecisionIds: [],
  };
}

const owingRules = new Set(['doc_rows_missing', 'obligation_answer_missing']);

describe('carry by merge: the revise owes only the failed answers, the stored ledger stays whole', () => {
  it('owedOf still owes every obligation: the fresh answer alone is refused for what it leaves out', () => {
    const findings = documentConformanceFindings(FRESH_ANSWER, conformanceContext()).filter(
      (finding) => owingRules.has(finding.rule),
    );
    expect(findings).toEqual([
      {
        rule: 'doc_rows_missing',
        entries: [
          {
            id: 'rules.no-secrets',
            owed: [{ id: 'rules.no-secrets#1', level: 'must', text: 'No secret is logged.' }],
          },
        ],
      },
      {
        rule: 'obligation_answer_missing',
        owed: [
          {
            id: 'checklists.side-effects#1',
            level: 'must',
            text: 'Every retry is bounded by a ceiling.',
          },
          {
            id: 'checklists.side-effects#3',
            level: 'explain',
            text: 'A write path names its rollback.',
          },
        ],
      },
    ]);
  });

  it('merged onto the base, the fresh answer replaces its item and every other answer carries: nothing is owed', () => {
    const merged = mergeAnswers(BASE_ROWS, FRESH_ANSWER) as DocumentConformance[];
    expect(merged).toEqual(
      rowsOf({
        'checklists.side-effects': [
          { n: 1, status: 'holds', locator: 'src/runner.ts:2' },
          { n: 2, status: 'holds', locator: 'src/runner.ts:2' },
          { n: 3, status: 'not_applicable', reason: 'no write path' },
        ],
        'rules.no-secrets': [{ n: 1, status: 'holds', locator: 'src/log.ts' }],
      }),
    );
    expect(
      documentConformanceFindings(merged, conformanceContext()).filter((finding) =>
        owingRules.has(finding.rule),
      ),
    ).toEqual([]);
  });
});

// ── the seed ─────────────────────────────────────────────────────────────────

describe('the seed: the base’s standing calls, rebound to the revise run', () => {
  it("keeps each obligation's latest call as it was made, marked carriedFrom, with the replies to it", () => {
    const base = baseRun();
    const seeded = seededValidationRecord(base, {
      activityRecordId: RUN_RECORD_ID,
      from: BASE_RECORD_ID,
    });
    expect(seeded?.activityRecordId).toBe(RUN_RECORD_ID);
    // What `needsJudging` compares is kept: the answer's digest and the excerpt's.
    expect(seeded?.judge.results).toEqual(
      base.judge.results.map((entry) => ({ ...entry, carriedFrom: BASE_RECORD_ID })),
    );
    expect(seeded?.judge.results.every((entry) => entry.excerptDigest !== undefined)).toBe(true);
    expect(seeded?.judge.replies).toEqual(
      base.judge.replies.map((reply) => ({ ...reply, carriedFrom: BASE_RECORD_ID })),
    );
    // What the base's run did for itself stays there.
    expect(seeded?.judge.rounds).toEqual([]);
    expect(seeded?.readyCheck).toEqual([]);
    expect(seeded?.droppedFollowUps).toEqual([]);
    expect(seeded?.documentChecks).toBeUndefined();
  });

  it('carries the latest call only, never a not_checked; a chain keeps the run that judged', () => {
    const entry = {
      obligationId: 'rules.no-secrets#1',
      documentId: 'rules.no-secrets',
      level: 'must' as const,
      locator: 'src/log.ts',
      workDigest: 'w1',
      excerptDigest: 'e1',
      at: '2026-10-17T08:00:00.000Z',
    };
    const base: ValidationRecord = {
      version: 1,
      activityRecordId: BASE_RECORD_ID,
      judge: {
        rounds: [
          { round: 1, startedAt: entry.at, finishedAt: entry.at, calls: 1, asked: [] },
          { round: 2, startedAt: entry.at, finishedAt: entry.at, calls: 1, asked: [] },
        ],
        results: [
          { ...entry, round: 1, result: 'contradicts', call: 'contradicts' },
          { ...entry, round: 2, result: 'supports', call: 'supports', carriedFrom: 'rec-first' },
          {
            ...entry,
            obligationId: 'checklists.side-effects#1',
            round: 2,
            result: 'not_checked',
            reason: 'excerpt_unavailable',
          },
        ],
        replies: [
          {
            obligationId: 'rules.no-secrets#1',
            round: 1,
            workDigest: 'w1',
            reply: 'r',
            at: entry.at,
          },
        ],
      },
      readyCheck: [{ issuedAt: entry.at, questions: [] }],
      droppedFollowUps: [],
      documentChecks: [
        {
          documentId: 'checklists.side-effects',
          script: 'test',
          revision: 'rev',
          outcome: 'passed',
          at: entry.at,
        },
      ],
    };
    const seeded = seededValidationRecord(base, {
      activityRecordId: RUN_RECORD_ID,
      from: BASE_RECORD_ID,
    });
    expect(
      seeded?.judge.results.map((result) => [
        result.obligationId,
        result.round,
        result.result,
        result.carriedFrom,
      ]),
    ).toEqual([['rules.no-secrets#1', 2, 'supports', 'rec-first']]);
    // The reply answered round 1's call, which is not the standing one.
    expect(seeded?.judge.replies).toEqual([]);
    expect(seeded === undefined ? null : nextJudgeRound(seeded)).toBe(3);
  });

  it('nothing to seed: no base record, or one that does not parse', () => {
    const run = { activityRecordId: RUN_RECORD_ID, from: BASE_RECORD_ID };
    expect(seededValidationRecord(undefined, run)).toBeUndefined();
    expect(seededValidationRecord({ judge: 'x' }, run)).toBeUndefined();
    // The delivery's summary (`validation`) is not the record: it has no excerpt digests.
    expect(
      seededValidationRecord(
        { version: 1, judge: { rounds: 1, calls: 1, answers: [] }, readyCheck: [] },
        run,
      ),
    ).toBeUndefined();
  });

  it('a retry keeps the record its run wrote; a run that is no revise is not seeded', () => {
    const base = baseRun();
    // The run's draft as a retry hydrates it: its own record, written before the restart.
    const mine: ValidationRecord = {
      version: 1,
      activityRecordId: RUN_RECORD_ID,
      judge: { rounds: [], results: [], replies: [] },
      readyCheck: [{ issuedAt: '2026-10-17T09:00:00.000Z', questions: [] }],
      droppedFollowUps: [],
    };
    const own = new DraftState<unknown>('developer@1');
    own.hydrate({
      shape: 'structured_draft',
      contractId: 'developer@1',
      toolCalls: [],
      [VALIDATION_RECORD_KEY]: mine,
    });
    expect(
      seedReviseValidation(
        own,
        { baseRecordId: BASE_RECORD_ID, baseValidationRecord: base },
        RUN_RECORD_ID,
      ),
    ).toBe(false);
    expect(own.validationRecord()).toEqual(mine);

    const fresh = new DraftState<unknown>('developer@1');
    expect(seedReviseValidation(fresh, undefined, RUN_RECORD_ID)).toBe(false);
    expect(seedReviseValidation(fresh, { baseRecordId: BASE_RECORD_ID }, RUN_RECORD_ID)).toBe(
      false,
    );
    expect(fresh.validationRecord()).toBeUndefined();
  });
});

// ── through the engine ───────────────────────────────────────────────────────

// The review disputed `checklists.side-effects#2` in the design's goals.
const DISPUTED: FailedEntry[] = FAILED.map((entry) =>
  entry.source === 'reviewer' ? { ...entry, obligationId: 'checklists.side-effects#2' } : entry,
);
const DISPUTED_ID = 'reviewer:solution_architect:checklists.side-effects#2';

describe('the engine seeds a revise run from its base delivery', () => {
  let world: ReviseWorld;
  let baseRecord: ValidationRecord;

  // The base delivery as the engine stored it: the design with its answers, and its full
  // validation record beside the payload.
  function withBaseAnswers(): void {
    baseRecord = baseRun();
    const row = world.store.activityRecords.get(BASE);
    if (row === undefined) throw new Error('no base');
    const output = row.outputData ?? {};
    const payload = { ...(output['payload'] as object), documentConformance: BASE_ROWS };
    world.store.activityRecords.set(BASE, {
      ...row,
      // Its validation record under the record's `run` part (doer-reviewer 2.6).
      // The payload with its fingerprint, as the writer saves the two (3.3).
      outputData: {
        ...output,
        payload,
        delivered: { ...(output['delivered'] as object), payloadDigest: payloadDigest(payload) },
        run: { ...(output['run'] as object), [VALIDATION_RECORD_KEY]: baseRecord },
      },
    });
    world.base = payload;
    world.digest = payloadDigest(payload);
  }

  beforeEach(async () => {
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    world = await reviseWorld({ failedList: DISPUTED });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the fixture owns this mkdtemp worktree.
    mkdirSync(`${world.worktree}/src`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed fixture paths under its own mkdtemp worktree.
    for (const [file, content] of FILES) writeFileSync(`${world.worktree}/${file}`, content);
    withBaseAnswers();
  });

  afterEach(() => {
    world.cleanup();
    resetDecisionMemory();
    resetCoChangeIndex();
  });

  async function prepared(over: { failedList?: [] } = {}) {
    if (over.failedList !== undefined) {
      const row = world.store.activityRecords.get(RUN);
      if (row !== undefined) {
        world.store.activityRecords.set(RUN, {
          ...row,
          inputData: { ...row.inputData, failedList: [] },
        });
      }
    }
    const contract = await reviseDesignContract();
    return await reviseEngine(world).prepare(
      { contract, activityRole: 'designer' },
      createFinalizeHost(null),
      runContext(world, { documents: conformanceContext().profile }),
    );
  }

  it("a revise run's draft starts from the base's calls, rebound to the run", async () => {
    const { session } = await prepared();
    const record = session.state.validationRecord?.();
    expect(record?.activityRecordId).toBe(RUN);
    expect(record?.judge.rounds).toEqual([]);
    expect(record?.judge.results).toEqual(
      baseRecord.judge.results.map((entry) => ({ ...entry, carriedFrom: BASE })),
    );
  });

  it('a real design gate context can bind a one-use check waiver', async () => {
    const run = await prepared();
    expect(submissionFactsDigest(run.gateContext)).not.toBeNull();
  });

  it('a run that is no revise starts with no record', async () => {
    const { session } = await prepared({ failedList: [] });
    expect(session.state.validationRecord?.()).toBeUndefined();
  });

  it('the delivered revise: the whole ledger stored, the carried answers stamped with their base, the carried calls on its record', async () => {
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: 'designer' },
      createFinalizeHost({
        base: baseRef(world),
        edits: [
          {
            op: 'replace',
            part: 'goals',
            value: [...(world.base['goals'] as string[]), 'Name the entry point callers use.'],
          },
        ],
        fixes: [
          { part: 'goals', entries: [DISPUTED_ID], reason: 'The goals name the ceiling setting.' },
        ],
        documentConformance: FRESH_ANSWER,
      }),
      runContext(world, { documents: conformanceContext().profile }),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    const output = world.store.activityRecords.get(RUN)?.outputData ?? {};
    const payload = output['payload'] as { documentConformance: DocumentConformance[] };
    expect(payload.documentConformance).toEqual(mergeAnswers(BASE_ROWS, FRESH_ANSWER));
    // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6).
    const flat = flatLegacyView(output);
    const field = (key: string): unknown =>
      Object.getOwnPropertyDescriptor(flat, key)?.value as unknown;
    expect(field(CARRIED_ANSWERS_KEY)).toEqual({
      from: BASE,
      obligations: ['checklists.side-effects#1', 'checklists.side-effects#3', 'rules.no-secrets#1'],
    });
    const record = field(VALIDATION_RECORD_KEY) as ValidationRecord;
    expect(record.activityRecordId).toBe(RUN);
    expect(new Set(record.judge.results.map((entry) => entry.carriedFrom))).toEqual(
      new Set([BASE]),
    );
  });
});
