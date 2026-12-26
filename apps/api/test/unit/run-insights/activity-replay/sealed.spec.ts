import { expect, it } from 'vitest';
import { enrich } from '../../../../scripts/activity-bench/sealed.js';
import type { Source } from '../../../../src/run-insights/core/activity-replay/manifest.js';
import { blobPart, jsonPart } from '../../../../src/run-insights/core/run-record/domain/part.js';

const scope = {
  cr: 'e61d7625-3c2e-467f-abc1-0eff77186d75',
  customer: '8dc99eca-03f5-41b7-921a-060b6e2015fb',
  repository: '44860858-6e9e-4f09-b695-7d11e279fc62',
  number: 8,
};
const source: Source = {
  ...scope,
  cutoff: '2026-12-24T11:22:33.234566+00:00',
  schemaVersion: 'fixture',
  clone: 'fixture',
  generation: 9,
  version: 1,
  document: {},
  request: {},
  settings: null,
  definitions: {},
  attempts: [],
};
const id = 'e4b893c3-cb8f-4142-b5fa-e0bfed843bd6';
const record = {
  id,
  changeRequestId: scope.cr,
  activityType: 'developer',
  status: 'completed',
  runNumber: 7,
};
function attempt(n: number, customerId = scope.customer) {
  const part = jsonPart('attempt', {
    record: { ...record, attemptNumber: n },
    sessions: [
      { id: 'session', customerId, model: 'test', answeredModel: 'actual', token: 'excluded' },
    ],
  });
  return { ...scope, ...part, generation: null, role: `attempts/${id}#${String(n)}`, blob: null };
}
function compressed(role: string, text: string, generation: number | null) {
  const part = blobPart(role, Buffer.from(text));
  return {
    ...scope,
    ...part,
    generation,
    role,
    blob: Buffer.from(part.blob ?? []).toString('base64'),
    json: null,
  };
}
function history(generation = 9, protoJson = false) {
  const input = {
    recordId: id,
    changeRequestId: scope.cr,
    run: 7,
    workflowGeneration: 9,
    activityType: 'developer',
    priorComments: ['exact'],
  };
  const arg = {
    metadata: { encoding: Buffer.from('json/plain').toString('base64') },
    data: Buffer.from(JSON.stringify(input)).toString('base64'),
  };
  const events = [
    {
      eventId: '101',
      activityTaskScheduledEventAttributes: {
        activityType: { name: 'executeActivityFn' },
        activityId: 'key',
        input: { payloads: [arg] },
      },
    },
    { eventId: '102', activityTaskStartedEventAttributes: { scheduledEventId: '101', attempt: 2 } },
    {
      eventId: '103',
      activityTaskCompletedEventAttributes: {
        scheduledEventId: '101',
        result: { payloads: [{ data: Buffer.from('future').toString('base64') }] },
      },
    },
  ];
  return compressed(
    'workflow_history',
    JSON.stringify(protoJson ? { events } : { format: 'protobufjs-object', history: { events } }),
    generation,
  );
}
function load(rows: unknown[], input = source) {
  return enrich('prod', input, (instance, kind, query) => {
    expect(instance).toBe('prod');
    expect(kind).toBe('sql');
    expect(query).toContain(scope.customer);
    expect(query).toContain(scope.repository);
    expect(query).toContain(scope.cr);
    expect(query).toContain(source.cutoff);
    expect(query).not.toContain(';');
    return Promise.resolve(Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n')));
  });
}
it('recovers deleted attempts, pairing scheduled input only to an observed retry', async () => {
  const result = await load([
    attempt(1),
    attempt(2),
    history(),
    compressed(`transcripts/${id}#2/session/file`, 'permitted', null),
  ]);
  expect(result.attempts.map((a) => a.attempt)).toEqual([1, 2]);
  expect(result.attempts[1]?.sessions?.[0]?.['actual']).toBe('actual');
  expect(result.sealed?.[0]?.scheduled).toBeNull();
  expect(result.sealed?.[1]?.scheduled).toMatchObject({
    recordId: id,
    attempt: 2,
    priorComments: ['exact'],
  });
  expect(JSON.stringify(result)).not.toContain('excluded');
  expect(JSON.stringify(result)).toContain('permitted');
  expect(JSON.stringify(result.sealed?.[1]?.scheduled)).not.toContain('future');
});
it('retains distinct mutable attempts and refuses ambiguous or wrong-generation history', async () => {
  const current = await load([attempt(1)]);
  const result = await load([attempt(2), history(), history()], current);
  expect(result.attempts).toHaveLength(2);
  expect(result.sealed?.[1]?.scheduled).toBeNull();
  const other = await load([attempt(2), history(8)]);
  expect(other.sealed?.[0]?.scheduled).toBeNull();
});
it('refuses foreign rows or sessions, unscoped transcripts and checksum drift', async () => {
  await expect(load([{ ...attempt(1), customer: id }])).rejects.toThrow('Foreign run record');
  await expect(load([attempt(1, id)])).rejects.toThrow('Foreign attempt evidence');
  await expect(load([{ ...attempt(1), json: { record } }])).rejects.toThrow('checksum');
  const result = await load([
    attempt(1),
    compressed(`transcripts/${id}#1/unrelated/file`, 'do not copy', null),
  ]);
  expect(JSON.stringify(result)).not.toContain('do not copy');
  expect(result.sealed?.[0]?.gaps).toContain('unverified transcript owner');
});

it('accepts proto3 histories independently of the protobufjs wrapper', async () => {
  const result = await load([attempt(2), history(9, true)]);
  expect(result.sealed?.[0]?.scheduled).toMatchObject({ recordId: id, attempt: 2 });
});
