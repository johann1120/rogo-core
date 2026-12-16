// The heavy reads page (_plans/cr-assist-tool-limits.md, Phase 2), through the read tools in the
// in-memory harness: one event's large data read in pages by `offset` (2.2), and a log read
// continued by `after` (2.3). `cr_documents` with `path` (2.1) is pinned in
// cr-assist-limits.baseline.spec.ts.

import { crEventsResultSchema, crLogsResultSchema } from '@rogo/api-schemas';
import { TEXT_PAGE_CHARS } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { getCrLogSource } from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import {
  crEvents,
  crLogs,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { HttpError } from '../../src/shared/features/_shared/httpErrors.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const OPS = { kind: 'system', id: 'ops-system', customerId: null } as unknown as OperationsSystem;

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});

// Data whose serialization is well over two pages.
const HUGE = { output: 'y'.repeat(TEXT_PAGE_CHARS * 2 + 5000), nested: { deep: [1, 2, 3] } };

async function seedHugeEvent(): Promise<string> {
  const cr = await seedChangeRequest(h, { title: 'Huge event' });
  const at = new Date(Date.now() - 1000);
  h.store.eventLog.push({
    id: 'ev-huge',
    eventType: 'cr.activity.blocked',
    changeRequestId: cr.id,
    correlationId: 'corr-ev-huge',
    occurredAt: at,
    entityType: 'change_request',
    entityId: cr.id,
    eventData: HUGE,
    createdAt: at,
  });
  return cr.id;
}

describe('cr_events: one event read in pages (2.2)', () => {
  it('`full` over a page: the data as its size and preview, the page in `dataPage`, rebuilt exactly', async () => {
    const crId = await seedHugeEvent();
    const serialized = JSON.stringify(HUGE);
    const pages: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const result = await crEvents(OPS, {
        changeRequestId: crId,
        eventId: 'ev-huge',
        full: true,
        offset,
        limit: 100,
        turns: false,
      });
      expect(crEventsResultSchema.parse(result)).toEqual(result);
      const page = result.dataPage;
      if (page === undefined) throw new Error('no dataPage');
      expect(page.offset).toBe(offset);
      expect(page.total).toBe(serialized.length);
      expect(page.text.length).toBeLessThanOrEqual(TEXT_PAGE_CHARS);
      expect(result.events[0]?.data).toEqual({
        truncated: Buffer.byteLength(serialized, 'utf8'),
        preview: serialized.slice(0, 1000),
      });
      expect(result.says).toContain(
        page.nextOffset === null
          ? 'its end.'
          : `read on with \`eventId: "ev-huge"\`, \`full: true\` and \`offset: ${String(page.nextOffset)}\`.`,
      );
      pages.push(page.text);
      offset = page.nextOffset;
    }
    expect(pages).toHaveLength(3);
    expect(JSON.parse(pages.join(''))).toEqual(HUGE);
  });

  it('`full` on data that fits a page: the event whole, no `dataPage`', async () => {
    const cr = await seedChangeRequest(h, { title: 'Small event' });
    const at = new Date(Date.now() - 1000);
    h.store.eventLog.push({
      id: 'ev-small',
      eventType: 'cr.state.changed',
      changeRequestId: cr.id,
      correlationId: 'corr-ev-small',
      occurredAt: at,
      entityType: 'change_request',
      entityId: cr.id,
      eventData: { output: 'z'.repeat(10_000) },
      createdAt: at,
    });
    const result = await crEvents(OPS, {
      changeRequestId: cr.id,
      eventId: 'ev-small',
      full: true,
      limit: 100,
      turns: false,
    });
    expect(result.events[0]?.data).toEqual({ output: 'z'.repeat(10_000) });
    expect(result).not.toHaveProperty('dataPage');
  });

  it('`offset` without `eventId` and `full` is refused', async () => {
    const crId = await seedHugeEvent();
    for (const args of [{ offset: 10 }, { offset: 10, eventId: 'ev-huge' }]) {
      const refused = await crEvents(OPS, {
        changeRequestId: crId,
        limit: 100,
        turns: false,
        ...args,
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(HttpError);
      expect(refused).toMatchObject({ statusCode: 400, code: 'EVENT_ID_REQUIRED' });
    }
  });
});

describe('cr_logs: a read continued by `after` (2.3)', () => {
  it('pages in time order; `next` passed as `after` reads on; the pages lose and repeat nothing', async () => {
    const cr = await seedChangeRequest(h, { title: 'Logged' });
    const logs = getCrLogSource() as FakeCrLogSource;
    const lines = Array.from({ length: 7 }, (_, n) =>
      JSON.stringify({ level: 'info', changeRequestId: cr.id, msg: `line ${String(n)}` }),
    );
    logs.addBelowWarn(cr.id, ...lines);
    const read: string[] = [];
    let after: string | undefined = '0:0';
    const says: string[] = [];
    while (after !== undefined) {
      const result = await crLogs(OPS, {
        changeRequestId: cr.id,
        limit: 3,
        level: 'info',
        narrative: false,
        after,
      });
      expect(crLogsResultSchema.parse(result)).toEqual(result);
      read.push(...result.lines);
      says.push(result.says);
      after = result.next ?? undefined;
    }
    expect(read).toEqual(lines);
    expect(says[0]).toContain('in time order from 0:0');
    expect(says[0]).toContain('More follows: read on with `after: "3:1"` and the same arguments.');
    expect(says.at(-1)).toContain('Nothing more follows in the window.');
  });

  it('`after` that is not a cursor is refused; an attempt not on the change request is not found', async () => {
    const cr = await seedChangeRequest(h, { title: 'Logged' });
    const bad = await crLogs(OPS, { changeRequestId: cr.id, limit: 3, after: 'yesterday' }).catch(
      (error: unknown) => error,
    );
    expect(bad).toMatchObject({ statusCode: 400, code: 'INVALID_CURSOR' });
    const missing = await crLogs(OPS, {
      changeRequestId: cr.id,
      limit: 3,
      activityRecordId: '00000000-0000-4000-8000-0000000000ff',
    }).catch((error: unknown) => error);
    expect(missing).toMatchObject({ statusCode: 404 });
  });
});
