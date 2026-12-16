// The Run Analysis Service core (_plans/cr-retro/run-analysis-service.md, phase 5) on a fixture
// record: rule checks stored as one analysis with its findings, the same answer twice, the
// record view a check reads, and the scope each asker may reach.

import { randomUUID } from 'node:crypto';

import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import {
  CheckRegistry,
  type RuleCheck,
} from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { findingFingerprint } from '../../../src/run-insights/core/run-analysis/domain/finding.js';
import { rulesAnswerOf } from '../../../src/run-insights/core/run-analysis/domain/rules-answer.js';
import { ScopeUnresolvedError } from '../../../src/run-insights/core/run-analysis/domain/scope.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  MANIFEST_SCHEMA_VERSION,
  type Manifest,
  manifestDigest,
} from '../../../src/run-insights/core/run-record/domain/manifest.js';
import { blobPart, jsonPart } from '../../../src/run-insights/core/run-record/domain/part.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const CR = '00000000-0000-4000-8000-0000000000c1';
const logger = pino({ level: 'silent' });

// Two checks of a set `test`: one that counts, one that finds a refused submit per attempt.
const counted: RuleCheck = {
  id: 'test.attempts-counted@1',
  title: 'Attempts are counted',
  run: (view) => ({ status: 'pass', findings: [], metrics: { attempts: view.attempts.length } }),
};

const refusals: RuleCheck = {
  id: 'test.refused-submits@1',
  title: 'No submit was refused',
  run: (view: RecordView) => {
    const refused = view.attempts.filter((a) => (a.submitRejections?.length ?? 0) > 0);
    return {
      status: refused.length === 0 ? 'pass' : 'fail',
      findings: refused.map((a) => ({
        category: 'submit_refused',
        target: 'rogo_contract' as const,
        severity: 'minor' as const,
        title: `${a.activityType} had a submit refused`,
        step: a.activityType,
        evidence: [{ role: `attempts/${a.key}`, attempt: a.key }],
      })),
    };
  },
};

async function fixtureRecord(
  store: InMemoryRunRecordStore,
  customerId: string,
  crId = CR,
): Promise<string> {
  const cr = jsonPart('cr', {
    row: { id: crId, title: 'Add a probe' },
    org: {},
    requirements: '# r',
  });
  const attempt = jsonPart('attempt', {
    record: {
      id: 'a1',
      activityType: 'developer',
      status: 'success',
      startedAt: '2026-10-02T00:00:00.000Z',
      inputData: { stepKey: 'developer/cycle-1' },
      submitRejections: [{ issues: [] }],
      timing: { contextMs: 10 },
    },
    sessions: [{ id: 's1' }],
    modelRequests: [],
    turns: [],
    comments: [],
    tickets: [],
  });
  const transcript = blobPart('transcript', Buffer.from('{}'));
  await store.putParts([cr, attempt, transcript]);
  const parts = [
    { role: 'cr', kind: 'cr', digest: cr.digest },
    { role: 'attempts/a1#1', kind: 'attempt', digest: attempt.digest },
    { role: 'transcripts/a1#1/s1/x.jsonl', kind: 'transcript', digest: transcript.digest },
  ];
  const manifest: Manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    changeRequestId: crId,
    crNumber: 12,
    customerId,
    repositoryId: null,
    kind: 'final',
    asOf: '2026-10-03T00:00:00.000Z',
    crStatus: 'completed',
    parts,
    codeRefs: { base: null, attempts: [], finalHead: null, redoHeads: [], prUrl: null },
    rogoShas: [],
    gaps: [],
  };
  const id = randomUUID();
  await store.putRecord(
    {
      id,
      changeRequestId: crId,
      crNumber: 12,
      customerId,
      repositoryId: null,
      kind: 'final',
      asOf: new Date(manifest.asOf),
      crStatus: 'completed',
      manifest,
      manifestDigest: manifestDigest(manifest),
      gaps: [],
    },
    parts,
  );
  return id;
}

describe('the Run Analysis Service', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let snapshots: string[];
  let service: RunAnalysisService;

  beforeEach(() => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    snapshots = [];
    service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: {
        snapshot: (crId) => {
          snapshots.push(crId);
          return Promise.resolve(null);
        },
      },
      analyses,
      findings: analyses,
      checks: new CheckRegistry()
        .register(counted)
        .register(refusals)
        .defineSet('test', [counted.id, refusals.id]),
      logger,
    });
  });

  it('stores one analysis and its findings, and gives the same answer twice', async () => {
    const recordId = await fixtureRecord(records, CUSTOMER);
    const asker = { kind: 'person', sub: 'auth0|ada', customerId: CUSTOMER } as const;
    const first = await service.runChecks({ crIds: [CR], as: 'final' }, 'test', asker);
    expect(first).toMatchObject({
      analyst: 'rules',
      state: 'answered',
      recordIds: [recordId],
      customerId: CUSTOMER,
      changeRequestId: CR,
      checks: ['test'],
    });
    expect(first.answer).toEqual({
      outcomes: [
        {
          recordId,
          checkId: 'test.attempts-counted@1',
          status: 'pass',
          findings: 0,
          metrics: { attempts: 1 },
        },
        { recordId, checkId: 'test.refused-submits@1', status: 'fail', findings: 1, metrics: {} },
      ],
      records: [
        {
          recordId,
          changeRequestId: CR,
          crNumber: 12,
          customerId: CUSTOMER,
          repositoryId: null,
          kind: 'final',
          crStatus: 'completed',
          asOf: '2026-10-03T00:00:00.000Z',
          sealedAt: expect.any(String),
        },
      ],
    });
    const found = await analyses.ofAnalysis(first.id);
    expect(found).toEqual([
      expect.objectContaining({
        recordId,
        source: 'rule',
        checkOrKind: 'test.refused-submits@1',
        step: 'developer',
        category: 'submit_refused',
        fingerprint: findingFingerprint('test.refused-submits@1', {
          category: 'submit_refused',
          target: 'rogo_contract',
          severity: 'minor',
          title: '',
          step: 'developer',
          evidence: [],
        }),
      }),
    ]);

    const second = await service.runChecks({ recordIds: [recordId] }, 'test', asker);
    expect(second.id).not.toBe(first.id);
    expect(second.answer).toEqual(first.answer);
    expect((await analyses.ofAnalysis(second.id)).map((f) => f.fingerprint)).toEqual(
      found.map((f) => f.fingerprint),
    );
  });

  it("refuses a record outside the asker's customer", async () => {
    await fixtureRecord(records, OTHER);
    await expect(
      service.runChecks({ crIds: [CR], as: 'final' }, 'test', {
        kind: 'system',
        systemId: 'sys',
        customerId: CUSTOMER,
      }),
    ).rejects.toBeInstanceOf(ScopeUnresolvedError);
    expect(analyses.analyses.size).toBe(0);
  });

  it('lets a service and the operator read any customer', async () => {
    await fixtureRecord(records, OTHER);
    const audit = await service.runChecks({ crIds: [CR], as: 'final' }, 'test', {
      kind: 'service',
      name: 'audit',
    });
    expect(audit.customerId).toBe(OTHER);
  });

  // run-retrospective-service 2.2: a service carrying a customer stays inside it.
  it('keeps a service that carries a customer inside it', async () => {
    await fixtureRecord(records, OTHER);
    await expect(
      service.runChecks({ crIds: [CR], as: 'final' }, 'test', {
        kind: 'service',
        name: 'run-retrospectives',
        customerId: CUSTOMER,
      }),
    ).rejects.toBeInstanceOf(ScopeUnresolvedError);
  });

  // run-retrospective-service 2.3: the reads a service that asks needs.
  it('reads an analysis’s findings, one finding with its owner, and final records since', async () => {
    const recordId = await fixtureRecord(records, CUSTOMER);
    const asker = {
      kind: 'service',
      name: 'run-retrospectives',
      customerId: CUSTOMER,
    } as const;
    const ran = await service.runChecks({ crIds: [CR], as: 'final' }, 'test', asker);
    const [found] = await service.findingsOf(ran.id);
    expect(found).toMatchObject({ analysisId: ran.id, recordId, step: 'developer' });
    expect(await service.finding(found?.id ?? '')).toMatchObject({
      id: found?.id,
      customerId: CUSTOMER,
      changeRequestId: CR,
    });
    expect(await service.finding(randomUUID())).toBeNull();
    expect(await service.finalRecordsSince({ since: new Date(0) }, 10)).toEqual({
      records: [
        expect.objectContaining({
          recordId,
          changeRequestId: CR,
          customerId: CUSTOMER,
          kind: 'final',
          crStatus: 'completed',
        }),
      ],
      next: null,
    });
    expect(await service.finalRecordsSince({ since: new Date(Date.now() + 60_000) }, 10)).toEqual({
      records: [],
      next: null,
    });
  });

  // run-audit-service 2.0: a walk covers every final record, page by page, in seal order.
  it('walks final records in seal order across pages, snapshots left out', async () => {
    const ids: string[] = [];
    for (let n = 1; n <= 5; n += 1) {
      ids.push(await fixtureRecord(records, CUSTOMER, `00000000-0000-4000-8000-00000000000${n}`));
    }
    const walked: string[] = [];
    let pages = 0;
    let page = await service.finalRecordsSince({ since: new Date(0) }, 2);
    for (;;) {
      pages += 1;
      walked.push(...page.records.map((r) => r.recordId));
      if (page.next === null) break;
      page = await service.finalRecordsSince(page.next, 2);
    }
    expect(walked).toEqual(ids);
    expect(pages).toBe(3);
    expect(
      (await service.finalRecordsSince({ after: ids[1] ?? '' }, 500)).records.map(
        (r) => r.recordId,
      ),
    ).toEqual(ids.slice(2));
    expect(await service.finalRecordsSince({ after: randomUUID() }, 10)).toEqual({
      records: [],
      next: null,
    });
  });

  // run-audit-service 2.0: a check's rows are kept on the stored answer, read back as stored.
  it("keeps a check's rows and the record summary on the answer it stores", async () => {
    const recordId = await fixtureRecord(records, CUSTOMER);
    const tabled = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry()
        .register({
          id: 'test.rows@1',
          title: 'rows',
          run: (view) => ({
            status: 'pass',
            findings: [],
            rows: view.attempts.map((a) => ({ attempt: a.key, rejected: true, cost: null })),
          }),
        })
        .defineSet('rows', ['test.rows@1']),
      logger,
    });
    const ran = await tabled.runChecks({ recordIds: [recordId] }, 'rows', {
      kind: 'operator',
      sub: 'op',
    });
    const reloaded = await tabled.answerOf(ran.id);
    expect(reloaded === null ? null : rulesAnswerOf(reloaded)).toEqual({
      outcomes: [
        {
          recordId,
          checkId: 'test.rows@1',
          status: 'pass',
          findings: 0,
          metrics: {},
          rows: [{ attempt: 'a1#1', rejected: true, cost: null }],
        },
      ],
      records: [expect.objectContaining({ recordId, kind: 'final', sealedAt: expect.any(String) })],
    });
  });

  it('refuses an unknown check set rather than answer with no check', async () => {
    const recordId = await fixtureRecord(records, CUSTOMER);
    await expect(
      service.runChecks({ recordIds: [recordId] }, 'audit@1', { kind: 'operator', sub: 'op' }),
    ).rejects.toThrow(/no check set "audit@1"/);
    expect(analyses.analyses.size).toBe(0);
  });

  it('never takes a snapshot for a pipeline step, and takes one for a person', async () => {
    await expect(
      service.resolveScope(
        { crIds: [CR], as: 'now' },
        {
          kind: 'step',
          activityRecordId: 'a1',
          customerId: CUSTOMER,
        },
      ),
    ).rejects.toThrow(/final or the latest/);
    expect(snapshots).toEqual([]);
    await expect(
      service.resolveScope(
        { crIds: [CR], as: 'now' },
        { kind: 'person', sub: 'p', customerId: CUSTOMER },
      ),
    ).rejects.toBeInstanceOf(ScopeUnresolvedError);
    expect(snapshots).toEqual([CR]);
  });

  it('builds the view a check reads from the json parts alone', async () => {
    const recordId = await fixtureRecord(records, CUSTOMER);
    let seen: RecordView | null = null;
    const spy: RuleCheck = {
      id: 'test.view@1',
      title: 'view',
      run: (view) => {
        seen = view;
        return { status: 'pass', findings: [] };
      },
    };
    const spying = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry().register(spy).defineSet('spy', [spy.id]),
      logger,
    });
    await spying.runChecks({ recordIds: [recordId] }, 'spy', { kind: 'operator', sub: 'op' });
    expect(seen).toMatchObject({
      recordId,
      changeRequestId: CR,
      cr: { id: CR, title: 'Add a probe' },
      requirements: '# r',
      attempts: [
        {
          key: 'a1#1',
          activityType: 'developer',
          stepKey: 'developer/cycle-1',
          timing: { contextMs: 10 },
          transcriptRoles: ['transcripts/a1#1/s1/x.jsonl'],
          codeRole: null,
        },
      ],
    });
  });

  it('reports a check that throws as an error, never a failed analysis', async () => {
    const recordId = await fixtureRecord(records, CUSTOMER);
    const broken = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry()
        .register({
          id: 'test.broken@1',
          title: 'broken',
          run: () => {
            throw new Error('bug');
          },
        })
        .defineSet('broken', ['test.broken@1']),
      logger,
    });
    const analysis = await broken.runChecks({ recordIds: [recordId] }, 'broken', {
      kind: 'operator',
      sub: 'op',
    });
    expect(analysis.state).toBe('answered');
    expect(analysis.answer).toEqual({
      outcomes: [
        {
          recordId,
          checkId: 'test.broken@1',
          status: 'error',
          findings: 0,
          metrics: {},
          error: 'bug',
        },
      ],
      records: [expect.objectContaining({ recordId, crNumber: 12 })],
    });
  });
});
