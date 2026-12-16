// The base of a change request started before `base_sha` was recorded
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7b): its start
// commit's parent, read once and stored; nothing asked of a draft, of a CR with
// no start commit, or of one whose base is on record.

import { describe, expect, it } from 'vitest';

import {
  type BaseReads,
  LazyBase,
  type NeedsBase,
} from '../../../src/change-requests/core/pipeline/basis.js';

const REPO = '00000000-0000-4000-8000-000000000005';
const START = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

// The clone knows `parents`: the start commit's parent unless a case says otherwise.
function reads(parents: ReadonlyMap<string, string> = new Map([[START, BASE]])) {
  const asked: string[] = [];
  const recorded: [string, string][] = [];
  const warned: string[] = [];
  let failRecord = false;
  const port: BaseReads = {
    parentOf: (_repositoryId, sha) => {
      asked.push(sha);
      return Promise.resolve(parents.get(sha) ?? null);
    },
    record: (id, sha) => {
      if (failRecord) return Promise.reject(new Error('database down'));
      recorded.push([id, sha]);
      return Promise.resolve();
    },
    warn: (message) => {
      warned.push(message);
    },
  };
  return {
    port,
    asked,
    recorded,
    warned,
    failRecord: (fail: boolean) => {
      failRecord = fail;
    },
  };
}

function cr(overrides: Partial<NeedsBase> = {}): NeedsBase {
  return {
    id: 'cr-1',
    repositoryId: REPO,
    status: 'implementation',
    baseSha: null,
    startSha: START,
    ...overrides,
  };
}

describe('LazyBase', () => {
  it('reads a started CR’s base as its start commit’s parent, stores it, and asks once', async () => {
    const r = reads();
    const lazy = new LazyBase(r.port);

    expect(await lazy.baseOf(cr())).toBe(BASE);
    expect(await lazy.baseOf(cr())).toBe(BASE);

    expect(r.asked).toEqual([START]);
    expect(r.recorded).toEqual([['cr-1', BASE]]);
  });

  it('answers the recorded base without asking', async () => {
    const r = reads();
    const recordedBase = 'c'.repeat(40);

    expect(await new LazyBase(r.port).baseOf(cr({ baseSha: recordedBase }))).toBe(recordedBase);
    expect(r.asked).toEqual([]);
  });

  it('asks nothing of a draft or of a CR with no start commit', async () => {
    const r = reads();
    const lazy = new LazyBase(r.port);

    expect(await lazy.baseOf(cr({ status: 'draft' }))).toBeNull();
    expect(await lazy.baseOf(cr({ id: 'cr-2', startSha: null }))).toBeNull();
    expect(r.asked).toEqual([]);
  });

  it('a start commit the clone cannot answer for is not asked about again', async () => {
    const r = reads(new Map());
    const lazy = new LazyBase(r.port);

    expect(await lazy.baseOf(cr())).toBeNull();
    expect(await lazy.baseOf(cr())).toBeNull();
    expect(r.asked).toEqual([START]);
    expect(r.recorded).toEqual([]);
  });

  it('a store that failed is asked again on the next read, and says so', async () => {
    const r = reads();
    const lazy = new LazyBase(r.port);
    r.failRecord(true);

    expect(await lazy.baseOf(cr())).toBeNull();
    expect(r.warned).toEqual(['change_request.base.backfill_failed']);

    r.failRecord(false);
    expect(await lazy.baseOf(cr())).toBe(BASE);
    expect(r.recorded).toEqual([['cr-1', BASE]]);
  });
});
