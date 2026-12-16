// What the base run found (_plans/early-lint-and-lint-limits.md 4.7): each check ✓ / ✗ / –, a red
// check's command, the tests it names as failing (first — the output's tail can be all noise) and
// its output, the base it ran on and how long — read from the CR's fact through
// `baseVerificationView`, the one reading the Graph node and the Steps row also use. A delivery
// error on its record (the report could not be committed or pushed) is a line of its own: it does
// not change what the checks found.

import type { CrViewBaseVerification } from '@rogo/api-schemas';

import {
  baseVerificationView,
  checkMark,
  formatBaseDuration,
} from '@/change-requests/lib/baseVerification';
import { Banner } from '@/shared/components/ui/banner';

const MARK_CLASS = {
  passed: 'text-success',
  failed: 'text-destructive',
  unavailable: 'text-muted-foreground',
} as const;

export function BaseVerificationResults({
  fact,
  deliveryError,
}: {
  readonly fact: CrViewBaseVerification | undefined;
  readonly deliveryError: string | null;
}) {
  const view = baseVerificationView(fact);
  if (view === null) return null;
  const running = view.state === 'active';
  return (
    <section className="mt-3 space-y-2 text-sm" aria-label="Base checks" data-testid="base-checks">
      <p>{view.headline}</p>
      {view.checks.length > 0 && (
        <ul className="space-y-1">
          {view.checks.map((check) => (
            <li key={check.name} data-testid={`base-check-${check.name}`}>
              <span className={MARK_CLASS[check.state]} aria-hidden="true">
                {checkMark(check.state)}
              </span>
              <span className="sr-only">{check.state}</span>{' '}
              <span className="font-medium">{check.name}</span>
              {check.reason !== null && check.state !== 'failed' && (
                <span className="text-muted-foreground"> — {check.reason}</span>
              )}
              {check.output !== undefined && (
                <div className="mt-1">
                  <p className="font-mono text-xs text-muted-foreground">{check.command}</p>
                  {check.failingTests !== undefined && check.failingTests.length > 0 && (
                    <ul
                      className="mt-1 space-y-0.5 font-mono text-xs"
                      aria-label="Failing tests"
                      data-testid={`base-check-${check.name}-failing`}
                    >
                      {check.failingTests.map((test) => (
                        <li key={test} className="text-destructive">
                          {test}
                        </li>
                      ))}
                    </ul>
                  )}
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono text-xs">
                    {check.output}
                  </pre>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Base <span className="font-mono">{view.baseSha.slice(0, 12)}</span>
        {running ? ' · running' : ` · ${formatBaseDuration(view.durationMs)}`}
      </p>
      {deliveryError !== null && (
        <Banner tone="warning" className="px-2 py-1 text-xs" data-testid="base-checks-delivery">
          The checks finished, but their report was not delivered: {deliveryError}
        </Banner>
      )}
    </section>
  );
}
