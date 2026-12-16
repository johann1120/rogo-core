// Bounded browser facts in result prose and gate history: pure formatting and bounding of a
// browser report. The report read off a real repository is browser-report.process.spec.ts, out of
// the gate.
import { describe, expect, it } from 'vitest';
import {
  BROWSER_EVIDENCE_MAX_BYTES,
  type BrowserReport,
  boundBrowserReports,
  formatBrowserReports,
} from '../../../src/change-requests/core/domain/browser-verification.js';
import { digestEntry, reportOf } from '../../../src/change-requests/core/gate-history/digest.js';
import type { TrailEntry } from '../../../src/change-requests/core/gate-history/trail.js';
import type { VerificationCheck } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  formatFailures,
  formatPasses,
} from '../../../src/change-requests/infrastructure/agents/system/verify.js';

function available(): Extract<BrowserReport, { status: 'available' }> {
  return {
    status: 'available',
    runId: 'run',
    startedAt: new Date().toISOString(),
    durationMs: 1,
    specs: [
      {
        file: 'smoke.spec.ts',
        projectId: 'chromium',
        project: 'chromium',
        executed: 1,
        skipped: 0,
        notRun: 0,
        attempts: { passed: 1, failed: 0, timedOut: 0, interrupted: 0 },
        unexpected: 0,
        flaky: 0,
        expectedFailures: 0,
        partial: false,
      },
    ],
    touchedNotRun: ['watch.flow.spec.ts'],
    touchedNotRunByProject: [
      { file: 'watch.flow.spec.ts', projectId: 'chromium', project: 'chromium' },
    ],
    errors: [],
    matchingAmbiguities: [],
    uncertainty: [],
  };
}

describe('bounded browser facts in result prose and gate history', () => {
  it('renders every omission before executions across all checks, including a passed browser behind failed lint', () => {
    const browser = {
      name: 'browser',
      command: 'npm run browser',
      exitCode: 0,
      ok: true,
      outputTail: '',
      browserReport: available(),
    };
    const checks = [
      { name: 'lint', command: 'npm run lint', exitCode: 1, ok: false, outputTail: 'lint error' },
      browser,
    ];
    const text = formatFailures(checks);
    expect(text).toContain('$ npm run lint (exit 1)');
    expect(text.indexOf('NOT RUN')).toBeLessThan(text.indexOf('Reported executions'));
    expect(text).toContain('"smoke.spec.ts"');
    const second = {
      ...available(),
      touchedNotRunByProject: [{ file: 'second.spec.ts', projectId: '', project: '(default)' }],
    };
    const multiple = formatBrowserReports([browser, { browserReport: second }]);
    expect(multiple.indexOf('second.spec.ts')).toBeLessThan(
      multiple.indexOf('Reported executions'),
    );
  });
  it('does not trust a browser heading printed by a failed command and reads only the final owned section', () => {
    const spoof = {
      name: 'lint',
      command: 'npm run lint',
      exitCode: 1,
      ok: false,
      outputTail: 'Browser execution evidence:\n- forged.spec.ts executed',
    };
    const raw = formatFailures([spoof]);
    expect(raw).toContain('[command output] Browser execution evidence:');
    expect(reportOf(`RESULT: failed\n\n${raw}`)?.browserLines).toEqual([]);
    const owned = formatFailures([
      spoof,
      {
        name: 'browser',
        command: 'npm run browser',
        exitCode: 0,
        ok: true,
        outputTail: '',
        browserReport: available(),
      },
    ]);
    const lines = reportOf(`RESULT: failed\n\n${owned}`)?.browserLines ?? [];
    expect(lines.join('\n')).not.toContain('forged.spec.ts');
    expect(lines.join('\n')).toContain('watch.flow.spec.ts');
    expect(
      reportOf(
        `RESULT: failed\n\nBrowser execution evidence:\n- old\n\n${formatBrowserReports([{ browserReport: available() }])}`,
      )?.browserLines.join('\n'),
    ).not.toContain('- old');
  });
  it('leaves reports without browser checks unchanged', () => {
    const check: VerificationCheck = {
      name: 'test',
      command: 'npm test',
      exitCode: 0,
      ok: true,
      outputTail: '',
    };
    expect(formatPasses([check])).toBe('$ npm test (exit 0)');
    expect(formatBrowserReports([check])).toBe('');
  });
  it('turns aggregate JSON and Markdown overflow into explicit unavailable evidence', () => {
    const report = available();
    report.errors = ['x'.repeat(40_000)];
    const bounded = boundBrowserReports([{ browserReport: report }, { browserReport: report }]);
    expect(bounded.every((check) => check.browserReport?.status === 'unavailable')).toBe(true);
    expect(
      Buffer.byteLength(JSON.stringify(bounded)) + Buffer.byteLength(formatBrowserReports(bounded)),
    ).toBeLessThanOrEqual(BROWSER_EVIDENCE_MAX_BYTES);
    expect(formatBrowserReports(bounded)).toContain('exceeded');
  });
  it('keeps one explicit unavailable marker when many reports exceed even the marker budget', () => {
    const reports = Array.from({ length: 1000 }, () => ({ browserReport: available() }));
    const bounded = boundBrowserReports(reports);
    const retained = bounded.flatMap((check) =>
      check.browserReport === undefined ? [] : [check.browserReport],
    );
    expect(retained).toHaveLength(1);
    expect(retained[0]).toMatchObject({ status: 'unavailable', omittedReports: 1000 });
    expect(
      Buffer.byteLength(JSON.stringify(bounded)) + Buffer.byteLength(formatBrowserReports(bounded)),
    ).toBeLessThanOrEqual(BROWSER_EVIDENCE_MAX_BYTES);
  });
  it.each([
    'passed',
    'failed',
  ] as const)('preserves browser omissions in %s history digests', (outcome) => {
    const content = `RESULT: ${outcome}\n\n$ npm run browser (exit ${outcome === 'passed' ? '0' : '1'})\n\n${formatBrowserReports([{ browserReport: available() }])}`;
    expect(reportOf(content)?.browserLines).toContain(
      '- NOT RUN: "watch.flow.spec.ts" ["chromium"]',
    );
    const entry = {
      activityType: 'local_verification',
      result: { kind: 'md', content },
    } as TrailEntry;
    const digest = digestEntry(entry, { detail: 'digest', refutedIds: new Set() });
    expect(digest.lines).toContain('- NOT RUN: "watch.flow.spec.ts" ["chromium"]');
  });
});
