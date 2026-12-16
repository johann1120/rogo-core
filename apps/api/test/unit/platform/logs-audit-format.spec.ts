// `pnpm logs audit <id>`'s renderer (`scripts/logs-audit-format.py`, run by `scripts/logs.sh
// audit`), fed fixed Loki query_range pages on stdin — no Loki, no stack. The e2e
// design-in-session-validation spec read these lines off a live stack's Loki; the events themselves
// are asserted on the fake audit sink (test/integration/audit-emission.spec.ts).

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(
  new URL('../../../../../scripts/logs-audit-format.py', import.meta.url),
);

// The renderer runs on python3 from PATH, as `scripts/logs.sh` runs it. A box without it cannot
// run `pnpm logs audit` at all, so there is nothing here to check: the cases skip, saying why.
const hasPython3 = spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0;

const A = 'check.e2e-validation#1';
const B = 'check.e2e-validation#2';

// 2026-01-01T10:00:0<s>Z in Loki's nanoseconds.
const at = (seconds: number) => (Date.UTC(2026, 0, 1, 10, 0, seconds) * 1e6).toFixed(0);

interface AuditLine {
  type: string;
  subject: Record<string, unknown>;
  payload: Record<string, unknown>;
}

// One query_range page: a stream of [ns, line] values.
function page(values: [string, AuditLine][]): string {
  return JSON.stringify({
    data: {
      result: [{ stream: {}, values: values.map(([ts, line]) => [ts, JSON.stringify(line)]) }],
    },
  });
}

function render(stdin: string): string[] {
  // python3 from PATH, as logs.sh runs it.
  const out = spawnSync('python3', [SCRIPT], { input: stdin, encoding: 'utf8' });
  expect(out.status, out.stderr).toBe(0);
  return out.stdout.trimEnd().split('\n');
}

const DOER_RECORD = 'aaaaaaaa-1111-4000-8000-000000000001';
const REVIEW_RECORD = 'bbbbbbbb-2222-4000-8000-000000000002';

const readyCheck: AuditLine = {
  type: 'ready_check.completed',
  subject: { activityType: 'solution_architect', activityRecordId: DOER_RECORD },
  payload: { asked: 2, mustAsked: 2, confirmed: 2, changed: 0, unanswered: 0, turns: 1 },
};
const refused: AuditLine = {
  type: 'submit.rejected',
  subject: { activityType: 'design_review_l1', activityRecordId: REVIEW_RECORD },
  payload: {
    attempt: 1,
    layer: 'gate',
    kind: 'obligation',
    submitTool: 'submit_design_review',
    codes: ['attestation_confirm_reason_missing'],
    obligationIds: [A, B],
    reason: 'confirms check.e2e-validation#1\nbut gives no reason.',
  },
};
const decided: AuditLine = {
  type: 'review.decided',
  subject: { activityType: 'design_review_l1', activityRecordId: REVIEW_RECORD },
  payload: {
    verdict: 'approved',
    by: 'agent',
    cycle: 1,
    reviewedActivityType: 'solution_architect',
    commentCount: 0,
    evidenceCount: 2,
    attestations: { confirmed: 2, confirmedWithoutReason: 0, disputed: 0 },
  },
};

describe.skipIf(!hasPython3)('scripts/logs-audit-format.py (needs python3 on PATH)', () => {
  it('renders the ready check, the refusal and the attestation, oldest first', () => {
    // Out of order on the page: the renderer sorts by timestamp.
    const lines = render(
      page([
        [at(3), decided],
        [at(1), readyCheck],
        [at(2), refused],
      ]),
    );
    expect(lines).toEqual([
      '10:00:01 ready_check.completed  solution_architect       aaaaaaaa asked=2 must=2 confirmed=2 changed=0 unanswered=0',
      `10:00:02 submit.rejected        design_review_l1         bbbbbbbb #1 gate/obligation submit_design_review codes=attestation_confirm_reason_missing obligations=${A},${B} — confirms check.e2e-validation#1 but gives no reason.`,
      '10:00:03 review.decided         design_review_l1         bbbbbbbb approved by agent cycle=1 of solution_architect comments=0 evidence=2 attest: confirmed=2 (no reason 0) disputed=0',
    ]);
  });

  it('shows a line two pages both carry once, and tags a panel’s records', () => {
    const member: AuditLine = {
      ...readyCheck,
      subject: { ...readyCheck.subject, panel: { role: 'member', key: 'opus' } },
      payload: { ...readyCheck.payload, turns: 2, changed: 1, changedRefs: [A] },
    };
    const consolidator: AuditLine = {
      ...decided,
      subject: { ...decided.subject, panel: { role: 'consolidator' } },
    };
    const lines = render(
      page([
        [at(1), member],
        [at(2), refused],
      ]) +
        '\n' +
        page([
          [at(2), refused],
          [at(3), consolidator],
        ]),
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      `10:00:01 ready_check.completed  solution_architect       aaaaaaaa [opus] asked=2 must=2 confirmed=2 changed=1 unanswered=0 turns=2 changed:${A}`,
    );
    expect(lines[1]).toContain('submit.rejected');
    expect(lines[2]).toContain('bbbbbbbb [consolidate] approved by agent');
  });

  it('counts the ids past the sixth on a refusal’s obligation list', () => {
    const many = Array.from({ length: 8 }, (_, i) => `doc#${String(i + 1)}`);
    const lines = render(
      page([[at(1), { ...refused, payload: { ...refused.payload, obligationIds: many } }]]),
    );
    expect(lines[0]).toContain('obligations=doc#1,doc#2,doc#3,doc#4,doc#5,doc#6(+2)');
  });

  it('says when the pager stopped before the end', () => {
    const lines = render(`${page([[at(1), readyCheck]])}\n{"cut": {"pages": 5}}`);
    expect(lines.at(-1)).toBe(
      '(stopped after 5 pages, 1 lines shown — the NEWEST lines in the window are not; narrow it with --since)',
    );
  });

  it('says so when there is nothing to show', () => {
    expect(render('')).toEqual([
      '(no audit lines for this id in the window — widen with --since=7d)',
    ]);
  });
});
