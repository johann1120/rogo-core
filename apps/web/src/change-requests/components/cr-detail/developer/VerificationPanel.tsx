'use client';

// `local_verification` — the developer gate's own repo checks, run before a
// human reviewer ever sees the diff. A system handler, not a contract: no
// `@rogo/api-schemas` schema behind it, only the `system_result` shape
// `verifyHandler` writes by hand — read defensively with `typeof`/array
// checks, the same style `ScopePanel` uses for untyped JSON.
//
// A failing check's output renders open, right under the check that produced
// it — a reader should never have to click to find out why verification
// failed. Passing checks' output is real too, just not urgent, so it folds.
//
// A required script given a spec manifest (the deferred specs the developer's
// sandbox could not run) lists each file and what the run did with it under
// its check, failed or not: which deferred specs ran is the point of that run.

import { Pill } from '@/shared/components/ui/pill';

import { Verdict } from '../kit/Verdict';
import type { PanelFileProps } from '../panelFileProps';
import { Fold, Section, str } from '../stepPanelKit';

interface DeferredSpec {
  file: string;
  status: string;
}

interface VerificationCheck {
  name: string;
  command: string;
  exitCode: number;
  ok: boolean;
  outputTail: string;
  specManifest: DeferredSpec[];
}

const DEFERRED_STATUS: Record<string, { label: string; tone: string }> = {
  passed: { label: 'passed', tone: 'bg-success/10 text-success' },
  failed: { label: 'failed', tone: 'bg-destructive/10 text-destructive' },
  not_run: { label: 'not run', tone: 'bg-destructive/10 text-destructive' },
  missing: { label: 'not in the tree', tone: 'bg-destructive/10 text-destructive' },
  invalid: { label: 'invalid path', tone: 'bg-destructive/10 text-destructive' },
};

function specManifestOf(value: unknown): DeferredSpec[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const row = entry as Record<string, unknown>;
    const file = str(row['file']);
    const status = str(row['status']);
    return file === '' || status === '' ? [] : [{ file, status }];
  });
}

function checksOf(value: unknown): VerificationCheck[] {
  if (!Array.isArray(value)) return [];
  const checks: VerificationCheck[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as Record<string, unknown>;
    const name = str(row['name']);
    const exitCode = typeof row['exitCode'] === 'number' ? row['exitCode'] : null;
    const ok = typeof row['ok'] === 'boolean' ? row['ok'] : null;
    if (name === '' || exitCode === null || ok === null) continue;
    checks.push({
      name,
      command: str(row['command']),
      exitCode,
      ok,
      outputTail: str(row['outputTail']),
      specManifest: specManifestOf(row['specManifest']),
    });
  }
  return checks;
}

// "All 3 checks passed" / "`pnpm test` failed with exit 1" — the first
// failing check names the sentence; there is only ever one reason a gate
// stops someone, so naming the second failure too would bury it.
function verdictSentence(
  decision: string,
  checks: readonly VerificationCheck[],
): { verdict: string; qualifier?: string } {
  if (decision !== 'rejected') {
    return {
      verdict: `All ${String(checks.length)} check${checks.length === 1 ? '' : 's'} passed`,
    };
  }
  const failed = checks.find((c) => !c.ok);
  if (failed === undefined) return { verdict: 'Verification failed' };
  return {
    verdict: `\`${failed.command}\` failed`,
    qualifier: ` with exit ${String(failed.exitCode)}`,
  };
}

export function VerificationPanel({ record }: PanelFileProps) {
  const output = record?.outputData;
  if (output?.['shape'] !== 'system_result') return null;

  const decision = str(output['decision']);
  const summary = str(output['summary']);
  if (decision === '' || summary === '') return null;

  const checks = checksOf(output['checks']);
  const packageManager =
    typeof output['packageManager'] === 'string' ? output['packageManager'] : null;
  const skipped = typeof output['skipped'] === 'string' ? output['skipped'] : null;
  const passing = checks.filter((c) => c.ok);
  const { verdict, qualifier } = verdictSentence(decision, checks);

  return (
    <div className="space-y-4" data-testid="verification-panel">
      <Verdict
        tone={decision === 'rejected' ? 'destructive' : 'success'}
        verdict={verdict}
        qualifier={qualifier}
      />
      {(packageManager !== null || skipped !== null) && (
        <p className="text-xs text-muted-foreground">
          {packageManager !== null && <span>{packageManager}</span>}
          {packageManager !== null && skipped !== null && ' · '}
          {skipped !== null && <span>{skipped}</span>}
        </p>
      )}

      {checks.length > 0 && (
        <Section title="Checks">
          <ul className="space-y-1.5" data-testid="verification-checks">
            {checks.map((check) => (
              <li key={check.name} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span
                    aria-hidden="true"
                    className={check.ok ? 'text-success' : 'text-destructive'}
                  >
                    {check.ok ? '✓' : '✕'}
                  </span>
                  <span className="font-medium">{check.name}</span>
                  <code className="rounded bg-muted px-1 font-mono text-xs text-muted-foreground">
                    {check.command}
                  </code>
                  <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                    exit {check.exitCode}
                  </span>
                </div>
                {check.specManifest.length > 0 && (
                  <ul className="space-y-1 pl-5" data-testid="verification-deferred-specs">
                    {check.specManifest.map((spec) => {
                      const shown = DEFERRED_STATUS[spec.status] ?? {
                        label: spec.status,
                        tone: 'bg-muted text-muted-foreground',
                      };
                      return (
                        <li key={spec.file} className="flex flex-wrap items-center gap-2 text-xs">
                          <code className="font-mono text-muted-foreground">{spec.file}</code>
                          <Pill className={shown.tone}>{shown.label}</Pill>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!check.ok && check.outputTail !== '' && (
                  <pre
                    className="overflow-x-auto whitespace-pre-wrap rounded border border-destructive/30 bg-destructive/10 p-2 font-mono text-xs text-destructive"
                    data-testid="verification-check-tail"
                  >
                    {check.outputTail}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {passing.length > 0 && (
        <Fold
          title={`${String(passing.length)} passing ${passing.length === 1 ? "check's" : "checks'"} output`}
          hint="Not urgent — every one of these already passed."
        >
          <ul className="space-y-2">
            {passing.map((check) => (
              <li key={check.name}>
                <div className="text-xs font-medium text-muted-foreground">{check.name}</div>
                <pre className="overflow-x-auto whitespace-pre-wrap rounded border p-2 font-mono text-xs text-muted-foreground">
                  {check.outputTail === '' ? '(no output)' : check.outputTail}
                </pre>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </div>
  );
}
