import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import {
  crRecord,
  crTrySubmit,
} from '../../src/change-requests/features/agent-interface/record-tools.js';
import type { ToolCaller } from '../../src/shared/core/domain/actor.js';
import { completionHandoffFor } from '../_helpers/completion-handoff.js';
import { installCrFixture } from '../_helpers/projected-cr-fixture.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const caller = { kind: 'system', id: 'diagnostics', customerId: null } as unknown as ToolCaller;
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
  const developer = h.store.activities.get('developer');
  if (developer === undefined) throw new Error('missing developer activity');
  h.store.activities.set('developer', { ...developer, structuredContract: 'developer@1' });
});
afterEach(() => {
  resetAllPorts();
});

async function record() {
  const cr = await seedChangeRequest(h, { title: 'Inspect a record' });
  const id = randomUUID();
  const now = new Date();
  h.store.activityRecords.set(id, {
    id,
    changeRequestId: cr.id,
    activityType: 'developer',
    phaseId: null,
    agentId: null,
    status: 'failed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: 'developer/cycle-1', parameters: {} },
    outputData: {
      shape: 'structured_draft',
      contractId: 'developer@1',
      toolCalls: [],
      rejections: [{ kind: 'gate', codes: ['duplicate_path'], issues: [] }],
    },
    lastRejection: `duplicate path ghp_${'a'.repeat(36)}`,
    submitRejections: [{ kind: 'gate', codes: ['duplicate_path'], issues: [] }],
    errorMessage: 'Refused submit',
    correlationId: 'record-test',
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: now,
  });
  // Production creates progress with the CR; legacy fake fixtures must state it explicitly.
  installCrFixture(h.store, { crId: cr.id, status: 'draft' });
  await getCrStore().read(cr.id);
  return { cr, id };
}

describe('read a whole record and try a submission without saving', () => {
  it('reads saved historical eligibility even when live diagnosis cannot be prepared', async () => {
    const { cr, id } = await record();
    const row = h.store.activityRecords.get(id);
    if (row === undefined) throw new Error('missing record');
    const assessment = completionHandoffFor(id, {}).assessment;
    row.activityType = 'retired_activity';
    row.outputData = {
      shape: 'structured',
      contractId: 'code_review@1',
      identity: { side: 'reviewer' },
      decision: 'approved',
      payload: { verdict: 'approve' },
      completion: { assessments: [assessment], current: assessment.inputDigest },
    };
    const before = structuredClone(h.store.activityRecords);
    const result = await crRecord(caller, {
      changeRequestId: cr.id,
      activityRecordId: id,
      offset: 0,
    });
    const saved = JSON.parse(result.record.text);
    expect(saved.completion).toMatchObject({
      state: 'saved',
      facts: { submission: 'accepted', review: 'approved' },
      current: { eligible: false, transition: 'finish_attempt' },
    });
    expect(saved.unavailable).toContain('no structured submit contract');
    expect(h.store.activityRecords).toEqual(before);
  });

  it('reads saved input, delivery through the reader and decoded refusal, scrubbing before paging', async () => {
    const { cr, id } = await record();
    const before = structuredClone(h.store.activityRecords);
    const result = await crRecord(caller, {
      changeRequestId: cr.id,
      activityRecordId: id,
      offset: 0,
    });
    expect(result.record.text).not.toContain(`ghp_${'a'.repeat(36)}`);
    expect(result.record.text).toContain('duplicate_path');
    expect(result.record.text).toContain('inputData');
    expect(result.record.text).toContain('lastRefusal');
    expect(h.store.activityRecords).toEqual(before);
  });

  it('refuses a foreign record identically to one that is absent', async () => {
    const { id } = await record();
    await expect(
      crRecord(caller, { changeRequestId: randomUUID(), activityRecordId: id, offset: 0 }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    await expect(
      crRecord(caller, {
        changeRequestId: randomUUID(),
        activityRecordId: randomUUID(),
        offset: 0,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('pages a large record to its end without dropping any input', async () => {
    const { cr, id } = await record();
    const row = h.store.activityRecords.get(id);
    if (row === undefined) throw new Error('missing record');
    const text = 'full recorded input '.repeat(3000);
    row.inputData = { ...row.inputData, text };
    const pages: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const result = await crRecord(caller, {
        changeRequestId: cr.id,
        activityRecordId: id,
        offset,
      });
      pages.push(result.record.text);
      offset = result.record.nextOffset;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(JSON.parse(pages.join(''))).toMatchObject({ inputData: { text } });
  });

  it('an invalid shape is refused without mutating the attempt or the CR', async () => {
    const { cr, id } = await record();
    const before = structuredClone({
      records: h.store.activityRecords,
      crs: h.store.changeRequests,
      documents: h.store.crDocuments,
    });
    const result = await crTrySubmit(caller, {
      changeRequestId: cr.id,
      activityRecordId: id,
      candidate: { fileChanges: [] },
    });
    expect(result.verdict).toMatchObject({ kind: 'schema' });
    expect(result.says).toContain('Nothing was saved');
    expect({
      records: h.store.activityRecords,
      crs: h.store.changeRequests,
      documents: h.store.crDocuments,
    }).toEqual(before);
  });
});
