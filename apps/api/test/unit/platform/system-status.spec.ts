import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getLogger } from '../../../src/logger.js';
import {
  aggregateSystemStatus,
  blockingFailureIds,
  refusesNewWork,
} from '../../../src/platform/core/domain/system-status.js';
import { PingReadinessCheck } from '../../../src/platform/core/health/PingReadinessCheck.js';
import {
  buildSystemStatusReport,
  invalidateSystemStatus,
  resetReadinessTransitions,
  systemStatus,
} from '../../../src/platform/core/health/report.js';
import {
  type IReadinessCheck,
  listReadinessChecks,
  registerReadinessCheck,
  resetReadinessChecks,
} from '../../../src/platform/core/ports/ReadinessCheck.port.js';
import { withRunContext } from '../../../src/run-context.js';

function check(
  id: string,
  blocking: boolean,
  outcome: Partial<Awaited<ReturnType<IReadinessCheck['run']>>> & { passed: boolean },
): IReadinessCheck {
  return { id, title: id, blocking, run: () => Promise.resolve(outcome) };
}

describe('aggregateSystemStatus', () => {
  it('is operational when nothing is registered', () => {
    expect(aggregateSystemStatus([])).toBe('operational');
  });

  it('is operational when every check passes', () => {
    expect(
      aggregateSystemStatus([
        { passed: true, blocking: true },
        { passed: true, blocking: false },
      ]),
    ).toBe('operational');
  });

  it('is degraded when a non-blocking check fails', () => {
    expect(
      aggregateSystemStatus([
        { passed: true, blocking: true },
        { passed: false, blocking: false },
      ]),
    ).toBe('degraded');
  });

  it('is down when one blocking check fails, however many pass', () => {
    expect(
      aggregateSystemStatus([
        { passed: true, blocking: false },
        { passed: true, blocking: false },
        { passed: false, blocking: true },
      ]),
    ).toBe('down');
  });

  it('is down when several blocking checks fail', () => {
    expect(
      aggregateSystemStatus([
        { passed: false, blocking: true },
        { passed: false, blocking: true },
      ]),
    ).toBe('down');
  });

  it('is down, not degraded, when a blocking and a non-blocking check both fail', () => {
    expect(
      aggregateSystemStatus([
        { passed: false, blocking: false },
        { passed: false, blocking: true },
      ]),
    ).toBe('down');
  });
});

describe('refusesNewWork', () => {
  it('refuses only on down', () => {
    expect(refusesNewWork('operational')).toBe(false);
    expect(refusesNewWork('degraded')).toBe(false);
    expect(refusesNewWork('down')).toBe(true);
  });
});

describe('the readiness registry', () => {
  afterEach(() => {
    resetReadinessChecks();
  });

  it('starts empty and collects in registration order', () => {
    expect(listReadinessChecks()).toEqual([]);
    registerReadinessCheck(check('a', false, { passed: true }));
    registerReadinessCheck(check('b', true, { passed: true }));
    expect(listReadinessChecks().map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('refuses a duplicate id', () => {
    registerReadinessCheck(check('a', false, { passed: true }));
    expect(() => {
      registerReadinessCheck(check('a', true, { passed: false }));
    }).toThrow(/already registered/);
  });

  it('is idempotent for the same instance', () => {
    const one = check('a', false, { passed: true });
    registerReadinessCheck(one);
    registerReadinessCheck(one);
    expect(listReadinessChecks()).toHaveLength(1);
  });
});

describe('buildSystemStatusReport', () => {
  afterEach(() => {
    resetReadinessChecks();
  });

  it('is operational with an empty registry — what every fake-backed test sees', async () => {
    const report = await buildSystemStatusReport('test');
    expect(report.status).toBe('operational');
    expect(report.checks).toEqual([]);
    expect(blockingFailureIds(report)).toEqual([]);
  });

  it('carries each check detail and fix, and names the blocking failures', async () => {
    registerReadinessCheck(check('probe.redis', false, { passed: false, detail: 'unreachable' }));
    registerReadinessCheck(
      check('assignments.global', true, {
        passed: false,
        detail: '2 activities unassigned',
        fix: { label: 'Execution', href: '/activities' },
      }),
    );

    const report = await buildSystemStatusReport('test');

    expect(report.status).toBe('down');
    expect(blockingFailureIds(report)).toEqual(['assignments.global']);
    const assignments = report.checks.find((c) => c.id === 'assignments.global');
    expect(assignments?.detail).toBe('2 activities unassigned');
    expect(assignments?.fix?.href).toBe('/activities');
  });

  it('reports a throwing check as a failure instead of blowing up the report', async () => {
    registerReadinessCheck({
      id: 'boom',
      title: 'boom',
      blocking: false,
      run: () => Promise.reject(new Error('kaboom')),
    });

    const report = await buildSystemStatusReport('test');

    expect(report.status).toBe('degraded');
    expect(report.checks[0]?.passed).toBe(false);
    expect(report.checks[0]?.detail).toBe('kaboom');
  });
});

describe('systemStatus — freshness', () => {
  afterEach(() => {
    resetReadinessChecks();
    invalidateSystemStatus();
  });

  it('serves the cached report inside the TTL, so a per-page banner is not a query per page', async () => {
    let runs = 0;
    registerReadinessCheck({
      id: 'counted',
      title: 'counted',
      blocking: false,
      run: () => {
        runs += 1;
        return Promise.resolve({ passed: true });
      },
    });

    await systemStatus('test');
    await systemStatus('test');
    await systemStatus('test');
    expect(runs).toBe(1);
  });

  it('re-probes once the TTL has passed', async () => {
    let runs = 0;
    registerReadinessCheck({
      id: 'counted',
      title: 'counted',
      blocking: false,
      run: () => {
        runs += 1;
        return Promise.resolve({ passed: true });
      },
    });

    await systemStatus('test');
    await systemStatus('test', Date.now() + 60_000);
    expect(runs).toBe(2);
  });

  // An assignment write calls this (PrismaActivityAssignmentService): the
  // operator fixes what the banner named and the banner has to go, now.
  it('re-probes immediately after an invalidation', async () => {
    let runs = 0;
    registerReadinessCheck({
      id: 'counted',
      title: 'counted',
      blocking: false,
      run: () => {
        runs += 1;
        return Promise.resolve({ passed: true });
      },
    });

    await systemStatus('test');
    invalidateSystemStatus();
    await systemStatus('test');
    expect(runs).toBe(2);
  });

  it('collapses a burst into one probe round', async () => {
    let runs = 0;
    registerReadinessCheck({
      id: 'counted',
      title: 'counted',
      blocking: false,
      run: () => {
        runs += 1;
        return Promise.resolve({ passed: true });
      },
    });

    await Promise.all([systemStatus('test'), systemStatus('test'), systemStatus('test')]);
    expect(runs).toBe(1);
  });
});

describe('PingReadinessCheck', () => {
  afterEach(() => {
    resetReadinessChecks();
    invalidateSystemStatus();
  });

  it('passes when the service answers', async () => {
    const check = new PingReadinessCheck('probe.x', 'X reachable', () =>
      Promise.resolve({ ok: true as const, latencyMs: 1 }),
    );
    expect(await check.run()).toEqual({ passed: true });
  });

  it('reports the error and stays non-blocking — a blip never refuses work', async () => {
    const check = new PingReadinessCheck('probe.x', 'X reachable', () =>
      Promise.reject(new Error('connection refused')),
    );
    expect(check.blocking).toBe(false);
    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe('connection refused');
  });

  it('degrades the system rather than taking it down', async () => {
    registerReadinessCheck(
      new PingReadinessCheck('probe.x', 'X reachable', () => Promise.reject(new Error('nope'))),
    );
    const report = await buildSystemStatusReport('test');
    expect(report.status).toBe('degraded');
  });
});

// The race the epoch exists for: a probe that started before an assignment
// write read the old rows, so caching its answer afterwards would put the
// stale banner straight back for another TTL — "the fix looks ignored", which
// is the whole reason the invalidation is there.
describe('systemStatus — an invalidation mid-probe', () => {
  afterEach(() => {
    resetReadinessChecks();
    invalidateSystemStatus();
  });

  it('does not cache a report that started before the write', async () => {
    let runs = 0;
    let passing = false;
    registerReadinessCheck({
      id: 'assignments.global',
      title: 'assignments',
      blocking: true,
      run: () => {
        runs += 1;
        return Promise.resolve({ passed: passing });
      },
    });

    const inFlight = systemStatus('test');
    // The operator's fix lands while that probe is still out.
    passing = true;
    invalidateSystemStatus();
    expect((await inFlight).status).toBe('down');

    // The next read must re-probe rather than serve the pre-fix answer.
    const after = await systemStatus('test');
    expect(after.status).toBe('operational');
    expect(runs).toBe(2);
  });
});

// A check's transitions are logged once each, never per probe (run-logging 14.2).
describe('buildSystemStatusReport — transitions', () => {
  type Line = Record<string, unknown>;
  const base = getLogger() as unknown as Record<symbol, unknown>;
  let original: unknown;
  let level: string;
  let lines: Line[];

  beforeEach(() => {
    lines = [];
    level = getLogger().level;
    getLogger().level = 'debug';
    original = base[pino.symbols.streamSym];
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => lines.push(JSON.parse(chunk) as Line),
    };
    resetReadinessTransitions();
  });

  afterEach(() => {
    base[pino.symbols.streamSym] = original;
    getLogger().level = level;
    resetReadinessChecks();
    resetReadinessTransitions();
  });

  const byMsg = (msg: string) => lines.filter((line) => line['msg'] === msg);

  it('logs pass→fail once, however many reports fail, and fail→pass once with the count', async () => {
    let passed = true;
    registerReadinessCheck({
      id: 'probe.redis',
      title: 'Redis answers',
      blocking: false,
      run: () => Promise.resolve(passed ? { passed } : { passed, detail: 'unreachable' }),
    });

    await buildSystemStatusReport('test');
    expect(byMsg('readiness.check.failing')).toEqual([]);

    passed = false;
    await buildSystemStatusReport('test');
    await buildSystemStatusReport('test');
    await buildSystemStatusReport('test');
    expect(byMsg('readiness.check.failing')).toEqual([
      expect.objectContaining({
        level: 'warn',
        id: 'probe.redis',
        blocking: false,
        detail: 'unreachable',
      }),
    ]);

    passed = true;
    await buildSystemStatusReport('test');
    await buildSystemStatusReport('test');
    expect(byMsg('readiness.check.recovered')).toEqual([
      expect.objectContaining({ level: 'info', id: 'probe.redis', failedReports: 3 }),
    ]);
    expect(byMsg('readiness.check.failing')).toHaveLength(1);
  });

  it('keeps a throwing check’s error under err', async () => {
    registerReadinessCheck({
      id: 'boom',
      title: 'boom',
      blocking: true,
      run: () => Promise.reject(new Error('kaboom')),
    });
    await buildSystemStatusReport('test');
    expect(byMsg('readiness.check.failing')).toEqual([
      expect.objectContaining({
        id: 'boom',
        blocking: true,
        err: expect.objectContaining({ message: 'kaboom', stack: expect.any(String) }),
      }),
    ]);
  });

  it('logs the cause a check kept, and never serves it', async () => {
    registerReadinessCheck({
      id: 'repos.env',
      title: 'repos',
      blocking: false,
      run: () =>
        Promise.resolve({ passed: false, detail: 'unavailable', cause: new Error('EACCES') }),
    });
    const report = await buildSystemStatusReport('test');
    expect(report.checks[0]).not.toHaveProperty('cause');
    expect(byMsg('readiness.check.failing')[0]).toMatchObject({
      err: expect.objectContaining({ message: 'EACCES' }),
    });
  });

  it('is not claimed by the change request whose request probed it', async () => {
    registerReadinessCheck(check('providers', false, { passed: false, detail: 'none' }));
    await withRunContext({ changeRequestId: 'cr-9' }, () => buildSystemStatusReport('test'));
    expect(byMsg('readiness.check.failing')[0]).not.toHaveProperty('changeRequestId');
  });
});
