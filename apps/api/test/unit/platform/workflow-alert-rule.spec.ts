// The wedged-workflow alert (docker/grafana/provisioning/alerting/workflows.yaml,
// _plans/developer-loop-speed-and-judge-convergence.md 7.3) matches the line the invariant
// monitor's sweep logs while a workflow cannot replay, over a window longer than two sweeps.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { WORKFLOW_TASK_FAILING } from '../../../src/platform/features/invariants/workflowTaskSweep.js';

const RULE_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../docker/grafana/provisioning/alerting/workflows.yaml',
);

const text = readFileSync(RULE_FILE, 'utf8');

describe('the wedged-workflow alert', () => {
  it('filters on the line the sweep logs', () => {
    const match = /\|= "([^"]+)"/.exec(text);
    expect(match?.[1]).toBe(WORKFLOW_TASK_FAILING);
  });

  it('reads the api and the worker, over a window longer than two 60 s sweeps', () => {
    expect(text).toContain('service=~"api|worker.*"');
    const window = /\[(\d+)m\]\)\)/.exec(text);
    expect(Number(window?.[1])).toBeGreaterThan(2);
    expect(text).toContain('relativeTimeRange: { from: 180, to: 0 }');
  });

  it('fires at once and treats no data as OK, so it resolves when the line stops', () => {
    expect(text).toContain('for: 0s');
    expect(text).toContain('noDataState: OK');
  });
});
