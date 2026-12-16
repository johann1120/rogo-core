// The 429 alert (docker/grafana/provisioning/alerting/harness.yaml) matches a
// rate limit by its class, and by a bare 429 while lines from before the class
// can still be in its window (llm-provider-design D10). Its line filter, run
// over sample lines as Loki would — RE2 and JavaScript agree on this pattern.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const RULE_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../docker/grafana/provisioning/alerting/harness.yaml',
);

function lineFilter(): RegExp {
  const text = readFileSync(RULE_FILE, 'utf8');
  const match = /\|~ `([^`]+)`/.exec(text);
  if (match?.[1] === undefined) throw new Error('the rule has no backtick line filter');
  // eslint-disable-next-line security/detect-non-literal-regexp -- the rule's own filter, read from the repo
  return new RegExp(match[1]);
}

const line = (fields: Record<string, unknown>) =>
  JSON.stringify({ level: 'error', msg: 'harness.run.error', harness: 'dsh', ...fields });

describe('the harness rate-limit alert', () => {
  const filter = lineFilter();

  it('fires on the class, whatever the provider said', () => {
    expect(
      filter.test(line({ errorClass: 'rate_limited', reason: 'turn failed: Too Many Requests' })),
    ).toBe(true);
  });

  it('fires on a line from before the class that names a 429', () => {
    expect(
      filter.test(line({ reason: 'Internal error: turn failed: 429 Rate limit exceeded' })),
    ).toBe(true);
  });

  // subscription-fallback D11: a plan that ran out, on any subscription harness.
  it('fires on a subscription that ran out', () => {
    expect(
      filter.test(
        line({ harness: 'claude_code', errorClass: 'exhausted', reason: 'usage limit reached' }),
      ),
    ).toBe(true);
  });

  it('does not fire on another class', () => {
    expect(
      filter.test(line({ errorClass: 'unreachable', reason: 'turn failed: Connection error.' })),
    ).toBe(false);
  });
});
