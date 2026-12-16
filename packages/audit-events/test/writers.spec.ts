// Who may write which fact (rogo-mvp `_plans/cr-retro/detailed-design.md` §3): every type has
// writers, and the pipeline door admits only a pipeline process writing a type it may write.

import { describe, expect, it } from 'vitest';

import {
  AUDIT_EVENT_TYPES,
  FACT_WRITERS,
  mayWrite,
  mayWriteThroughPipeline,
  PIPELINE_PROCESSES,
} from '../src/index.js';

function byName(a: string, b: string): number {
  return a.localeCompare(b);
}

describe('FACT_WRITERS', () => {
  it('names at least one writer for every event type, and nothing else', () => {
    expect(Object.keys(FACT_WRITERS).toSorted(byName)).toEqual(
      [...AUDIT_EVENT_TYPES].toSorted(byName),
    );
    for (const writers of Object.values(FACT_WRITERS)) expect(writers.length).toBeGreaterThan(0);
  });

  it('the pipeline processes are api and worker', () => {
    expect(PIPELINE_PROCESSES).toEqual(['api', 'worker']);
  });

  it('activity facts come from the worker alone', () => {
    expect(mayWrite('activity.started', 'worker')).toBe(true);
    expect(mayWrite('activity.started', 'api')).toBe(false);
  });

  it('the pipeline door refuses a type a process may not write, and an unknown type', () => {
    expect(mayWriteThroughPipeline('ticket.opened', 'api')).toBe(true);
    expect(mayWriteThroughPipeline('activity.started', 'api')).toBe(false);
    expect(mayWriteThroughPipeline('no.such.type', 'worker')).toBe(false);
  });
});
