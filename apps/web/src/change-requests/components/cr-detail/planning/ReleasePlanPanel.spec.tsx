// @vitest-environment jsdom
// The release plan has to be READABLE on the card. This step used to be prose
// — the plan was whatever the agent's last message said — so the owner
// approved a wall of text. The payload is the deliverable now, and the panel
// is what makes "yes, build it that way" an informed answer.

import { storedReleasePlanSchema } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { ReleasePlanPanel } from './ReleasePlanPanel';

// A plan as stored: one from before the planner sliced (08) still carries its deviations.
function planPayload(
  over: Record<string, unknown> = {},
): ReturnType<typeof storedReleasePlanSchema.parse> {
  return storedReleasePlanSchema.parse({
    summary: ['Rate limiting behind one middleware.', 'Per-tenant quotas after it.'],
    phases: [
      {
        id: 'P1',
        title: 'Token bucket middleware',
        delivers: ['One middleware in front of the public API.'],
        files: [
          { path: 'src/middleware/rate-limit.ts', status: 'new' },
          { path: 'src/server.ts', status: 'existing' },
        ],
        after: [],
        beyondCode: ['redis config'],
        satisfies: ['R-1'],
      },
      {
        id: 'P2',
        title: 'Per-tenant quotas',
        delivers: ['Quota lookup per tenant, enforced by the middleware.'],
        files: [{ path: 'src/quota.ts', status: 'new' }],
        after: [{ phaseId: 'P1', why: 'needs the middleware' }],
        beyondCode: [],
        satisfies: ['R-2'],
      },
    ],
    deviations: [],
    ...over,
  });
}

function panel(outputData: Record<string, unknown>) {
  return <ReleasePlanPanel record={record({ outputData })} />;
}

afterEach(cleanup);

describe('ReleasePlanPanel', () => {
  // 15-functional-domain-gates (15.7): what a phase creates in the code map.
  it('names the functional areas a phase creates, and nothing for a phase that creates none', () => {
    const payload = planPayload();
    const [first, second] = payload.phases;
    if (first === undefined || second === undefined) throw new Error('two phases');
    render(
      panel({
        shape: 'structured',
        payload: {
          ...payload,
          phases: [{ ...first, createsFunctionalAreas: ['rate-limits'] }, second],
        },
      }),
    );
    const creates = screen.getAllByTestId('phase-creates-functional-areas');
    expect(creates).toHaveLength(1);
    expect(creates[0]?.textContent).toContain('rate-limits');
  });

  // developer-loop-speed-and-judge-convergence 5.3: the specs only verification runs, by step.
  it("lists a step's verifiedBy specs under its phase, and nothing for a phase whose steps name none", () => {
    const payload = planPayload({
      phases: [
        {
          id: 'P1',
          title: 'Token bucket middleware',
          delivers: ['One middleware in front of the public API.'],
          files: [{ path: 'src/middleware/rate-limit.ts', status: 'new' }],
          after: [],
          beyondCode: [],
          satisfies: ['R-1'],
          steps: [
            {
              id: 'S1',
              title: 'Write the middleware and its e2e spec',
              does: ['Write the middleware.'],
              files: ['src/middleware/rate-limit.ts'],
              doneMeans: ['The middleware typechecks and its unit tests pass.'],
              verifiedBy: { specs: ['test/e2e/rate-limit.e2e.spec.ts'] },
            },
          ],
        },
        {
          id: 'P2',
          title: 'Per-tenant quotas',
          delivers: ['Quota lookup per tenant.'],
          files: [{ path: 'src/quota.ts', status: 'new' }],
          after: [],
          beyondCode: [],
          satisfies: ['R-2'],
          steps: [
            {
              id: 'S1',
              title: 'Write the lookup',
              does: ['Write the lookup.'],
              files: ['src/quota.ts'],
              doneMeans: ['Its unit tests pass.'],
            },
          ],
        },
      ],
    });
    render(panel({ shape: 'structured', payload }));
    const verified = screen.getAllByTestId('phase-verified-by');
    expect(verified).toHaveLength(1);
    expect(verified[0]?.textContent).toContain('S1');
    expect(verified[0]?.textContent).toContain('test/e2e/rate-limit.e2e.spec.ts');
  });

  it('says the step produced nothing when there is no payload', () => {
    render(<ReleasePlanPanel record={record({ outputData: null })} />);
    expect(screen.getByText(/hasn't produced one/i)).toBeTruthy();
  });

  it('renders every phase with its files and ordering', () => {
    render(panel({ shape: 'structured', payload: planPayload() }));
    expect(screen.getByText('P1 — Token bucket middleware')).toBeTruthy();
    expect(screen.getByText('P2 — Per-tenant quotas')).toBeTruthy();
    expect(screen.getByText('src/middleware/rate-limit.ts')).toBeTruthy();
    // Two files across the two phases are declared `new` (the middleware, the
    // quota lookup); the third — `src/server.ts` — is `existing`.
    expect(screen.getAllByText('new')).toHaveLength(2);
    expect(screen.getByText('existing')).toBeTruthy();
    expect(screen.getByText(/P1 \(needs the middleware\)/)).toBeTruthy();
    expect(screen.getByText('2 phases')).toBeTruthy();
  });

  // 08: the planner slices — a plan with no deviations has no triage to follow, and says nothing
  // about one.
  it('shows no triage chip for a plan that declared no deviation', () => {
    render(panel({ shape: 'structured', payload: planPayload() }));
    expect(screen.queryByText('follows the triage')).toBeNull();
    expect(screen.queryByText(/deviation/)).toBeNull();
  });

  // 06/08: `plan.yaml` carries no slicing reasons, so the CR page is where they show — each
  // phase's splitReason and noTestReason, its risks and conditions, a file off the design's list.
  it("shows each phase's split reason, no-test reason, risks, conditions and off-list files", () => {
    const payload = planPayload({
      phases: [
        {
          id: 'P1',
          title: 'Prove the bucket',
          delivers: ['The token bucket.'],
          files: [
            { path: 'src/bucket.ts', status: 'new' },
            {
              path: 'src/bucket-config.ts',
              status: 'new',
              notInDesignReason: 'The design named no config module.',
            },
          ],
          splitReason: {
            kind: 'risk_first',
            why: 'The bucket is proven before quotas build on it.',
          },
          riskiestPart: 'Refill under concurrent requests.',
          revisitsRisks: ['RISK-2'],
          addressesConditions: ['design_review_l1:cond-1'],
          satisfies: ['R-1'],
        },
        {
          id: 'P2',
          title: 'Rename the quota flag',
          delivers: ['The flag under its new name.'],
          files: [{ path: 'config/flags.ts', status: 'existing' }],
          splitReason: { kind: 'risk_first', why: 'Builds on the proven bucket.' },
          noTestReason: 'A pure rename the existing flag tests cover by name.',
          after: [{ phaseId: 'P1', why: 'Reads the bucket.' }],
          satisfies: ['R-2'],
        },
      ],
    });
    render(panel({ shape: 'structured', payload }));
    const reasons = screen.getAllByTestId('phase-split-reason').map((el) => el.textContent);
    expect(reasons).toEqual([
      'splitrisk_first The bucket is proven before quotas build on it.',
      'splitrisk_first Builds on the proven bucket.',
    ]);
    expect(screen.getByTestId('phase-no-test-reason').textContent).toBe(
      'no testA pure rename the existing flag tests cover by name.',
    );
    expect(screen.getByText('Refill under concurrent requests.')).toBeTruthy();
    expect(screen.getByText('RISK-2')).toBeTruthy();
    expect(screen.getByText('design_review_l1:cond-1')).toBeTruthy();
    expect(
      screen.getByText('not in the detailed design: The design named no config module.'),
    ).toBeTruthy();
  });

  // The one thing a reviewer must weigh: the phases below no longer match the
  // slicing they already approved, and this is the explanation.
  it('surfaces a departure from the triage above the phases', () => {
    render(
      panel({
        shape: 'structured',
        payload: planPayload({
          deviations: [
            { fromTriage: ['P2'], to: [], why: 'Quotas were descoped by the requester.' },
          ],
        }),
      }),
    );
    expect(screen.getByText('⚠ 1 deviation')).toBeTruthy();
    expect(screen.getByText('P2 → dropped')).toBeTruthy();
    expect(screen.getByText('Quotas were descoped by the requester.')).toBeTruthy();
  });

  it('renders deviations before phases, in document order', () => {
    render(
      panel({
        shape: 'structured',
        payload: planPayload({
          deviations: [{ fromTriage: ['P2'], to: [], why: 'Descoped.' }],
        }),
      }),
    );
    const body = document.body.textContent;
    const deviationsAt = body.indexOf('Deviations from the planning triage');
    const phasesAt = body.indexOf('Phases (2)');
    expect(deviationsAt).toBeGreaterThan(-1);
    expect(phasesAt).toBeGreaterThan(-1);
    expect(deviationsAt).toBeLessThan(phasesAt);
  });

  it('totals files and beyond-code items across every phase in the highlights', () => {
    render(panel({ shape: 'structured', payload: planPayload() }));
    // 2 files in P1 + 1 in P2; 1 beyond-code item in P1, none in P2.
    expect(screen.getByText('3 files')).toBeTruthy();
    expect(screen.getByText('1 beyond-code item')).toBeTruthy();
  });

  it('renders no file/beyond-code chip when no phase declares either', () => {
    render(
      panel({
        shape: 'structured',
        payload: planPayload({
          phases: [
            {
              id: 'P1',
              title: 'Docs-only rollout',
              delivers: ['Publishes the runbook — no code changes.'],
              files: [],
              after: [],
              beyondCode: [],
              satisfies: ['R-1'],
            },
          ],
        }),
      }),
    );
    expect(screen.queryByText(/^\d+ files?$/)).toBeNull();
    expect(screen.queryByText(/beyond-code item/)).toBeNull();
  });

  // Five phases must stay five lines, not five screens — a phase is a
  // `RowDetails` row (a native, closed `<details>`), not an always-open `<dl>`.
  it('keeps every phase collapsed by default', () => {
    const { container } = render(panel({ shape: 'structured', payload: planPayload() }));
    const rows = container.querySelectorAll('details');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.open).toBe(false);
    }
  });

  // A plan stored before the obligation ledger carries no list: the ledger shows its
  // per-document rows, folded while nothing is disputed (design-review-convergence 7.8).
  it("shows a pre-ledger plan's document rows in the folded obligation ledger", () => {
    render(
      panel({
        shape: 'structured',
        payload: planPayload({
          documentConformance: [
            { documentId: 'plan.yaml', status: 'holds', locator: 'apps/api/src/plan.ts:12' },
            { documentId: 'runbook.md', status: 'waived', decisionId: 'DEC-1' },
          ],
        }),
      }),
    );
    const ledger = screen.getByTestId('obligation-ledger');
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe('2 documents');
    expect(ledger.textContent).toContain('plan.yaml');
    expect(ledger.textContent).toContain('holds');
    expect(ledger.textContent).toContain('waived');
    expect(ledger.textContent).toContain('decision DEC-1');
    expect(ledger.hasAttribute('open')).toBe(false);
  });

  it('renders no obligation ledger when there are no rows', () => {
    render(panel({ shape: 'structured', payload: planPayload() }));
    expect(screen.queryByTestId('obligation-ledger')).toBeNull();
  });

  it('points at the plan-progress strip instead of duplicating it', () => {
    render(panel({ shape: 'structured', payload: planPayload() }));
    expect(screen.getByText(/tracked in the strip above/i)).toBeTruthy();
  });

  // `submitted` without `payload` is a step that submitted but never
  // finalized — plan.yaml was not rendered, so downstream reads an empty file.
  it('warns when the plan was accepted but never finalized', () => {
    render(panel({ shape: 'structured', submitted: planPayload() }));
    expect(screen.getByText(/never rendered/i)).toBeTruthy();
  });
});

// `summary` became a list on 2026-09-24. A plan stored before that holds one
// string, and its card must still render — not read as "no plan yet".
describe('ReleasePlanPanel — a plan stored before the summary was a list', () => {
  it('renders the old string summary as the note', () => {
    const stored = { ...planPayload(), summary: 'One middleware, then per-tenant quotas.' };
    render(panel({ shape: 'structured', payload: stored }));
    expect(screen.getByText('One middleware, then per-tenant quotas.')).toBeTruthy();
    expect(screen.queryByText(/hasn't produced one/i)).toBeNull();
  });

  it('draws a list summary as its summary line, the rest folded', () => {
    render(panel({ shape: 'structured', payload: planPayload() }));
    const summary = expectFolded('Rate limiting behind one middleware.', [
      'Per-tenant quotas after it.',
    ]);
    expect(summary.parentElement?.closest('details')).toBeNull();
  });

  it("draws a two-fact phase `delivers` as its summary inside the phase's row, the rest folded", () => {
    const plan = planPayload();
    const [first, ...others] = plan.phases;
    const stored = {
      ...plan,
      phases: [
        { ...first, delivers: ['One middleware in front of the API.', 'A 429 past the limit.'] },
        ...others,
      ],
    };
    render(panel({ shape: 'structured', payload: stored }));
    const delivers = expectFolded('One middleware in front of the API.', ['A 429 past the limit.']);
    expect(
      delivers.parentElement?.closest('details')?.querySelector('summary')?.textContent,
    ).toContain('P1 — Token bucket middleware');
  });
});
