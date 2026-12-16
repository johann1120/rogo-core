// @vitest-environment jsdom
// `local_verification`'s `system_result` shape has no zod contract behind it,
// so these tests exercise the panel's own defensive coercion as much as its
// layout: a failing check's tail must render open, never behind a click.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { VerificationPanel } from './VerificationPanel';

function panel(outputData: Record<string, unknown> | null) {
  return <VerificationPanel record={record({ activityType: 'local_verification', outputData })} />;
}

afterEach(cleanup);

describe('VerificationPanel', () => {
  it('renders nothing for a record with no output', () => {
    const { container } = render(<VerificationPanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing for an output that is not a system_result', () => {
    const { container } = render(panel({ shape: 'assessment' }));
    expect(container.textContent).toBe('');
  });

  it('says all checks passed', () => {
    render(
      panel({
        shape: 'system_result',
        summary: 'verification passed',
        decision: 'approved',
        comments: '',
        packageManager: 'pnpm',
        checks: [
          {
            name: 'typecheck',
            command: 'pnpm typecheck',
            exitCode: 0,
            ok: true,
            outputTail: 'tsc clean',
          },
          { name: 'lint', command: 'pnpm lint', exitCode: 0, ok: true, outputTail: '' },
        ],
      }),
    );
    expect(screen.getByTestId('verification-panel')).toBeTruthy();
    expect(screen.getByTestId('verdict').textContent).toBe('All 2 checks passed');
    expect(screen.getByText('pnpm')).toBeTruthy();
    // Passing checks' output is folded, not shown open in the body.
    expect(screen.queryByTestId('verification-check-tail')).toBeNull();
    expect(screen.getByText(/passing checks. output/)).toBeTruthy();
  });

  it('names the failing command and its exit code in the verdict', () => {
    render(
      panel({
        shape: 'system_result',
        summary: 'verification failed',
        decision: 'rejected',
        comments: '$ pnpm lint (exit 1)\nsome lint error',
        packageManager: 'pnpm',
        checks: [
          {
            name: 'typecheck',
            command: 'pnpm typecheck',
            exitCode: 0,
            ok: true,
            outputTail: 'tsc clean',
          },
          {
            name: 'lint',
            command: 'pnpm lint',
            exitCode: 1,
            ok: false,
            outputTail: 'some lint error',
          },
        ],
      }),
    );
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('pnpm lint');
    expect(verdict.textContent).toContain('exit 1');
    // The failing check's tail is visible without expanding anything.
    expect(screen.getByTestId('verification-check-tail').textContent).toContain('some lint error');
  });

  it("lists the required script's deferred specs and what the run did with each", () => {
    render(
      panel({
        shape: 'system_result',
        summary: 'verification failed',
        decision: 'rejected',
        comments: '',
        packageManager: 'pnpm',
        checks: [
          {
            name: 'browser-smoke',
            command: 'bash scripts/verification-smoke.sh',
            exitCode: 0,
            ok: false,
            outputTail: 'Deferred specs (the required script must run each one):',
            specManifest: [
              { file: 'apps/api/test/e2e/a.e2e.spec.ts', status: 'passed' },
              { file: 'apps/web/test/e2e/b.flow.spec.ts', status: 'not_run' },
              { file: 42, status: 'passed' },
            ],
          },
        ],
      }),
    );
    const list = screen.getByTestId('verification-deferred-specs');
    expect(list.querySelectorAll('li')).toHaveLength(2);
    expect(list.textContent).toContain('apps/api/test/e2e/a.e2e.spec.ts');
    expect(list.textContent).toContain('passed');
    expect(list.textContent).toContain('apps/web/test/e2e/b.flow.spec.ts');
    expect(list.textContent).toContain('not run');
  });

  it('shows no deferred-spec list for a check without a manifest', () => {
    render(
      panel({
        shape: 'system_result',
        summary: 'verification passed',
        decision: 'approved',
        comments: '',
        checks: [{ name: 'lint', command: 'pnpm lint', exitCode: 0, ok: true, outputTail: '' }],
      }),
    );
    expect(screen.queryByTestId('verification-deferred-specs')).toBeNull();
  });

  it('renders a skip as a pass, with the skip reason shown', () => {
    render(
      panel({
        shape: 'system_result',
        summary: 'verification passed',
        decision: 'approved',
        comments: '',
        packageManager: null,
        checks: [],
        skipped: 'no package.json',
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toBe('All 0 checks passed');
    expect(screen.getByText('no package.json')).toBeTruthy();
    expect(screen.queryByTestId('verification-checks')).toBeNull();
  });
});
