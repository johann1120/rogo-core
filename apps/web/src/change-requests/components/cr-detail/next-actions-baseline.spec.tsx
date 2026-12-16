// @vitest-environment jsdom
// The next-actions baseline, the web's half (_plans/next-actions.md 1.7): what the CR page's
// control row (`CrControlBar`) and its park banner (`ProblemBanner`) offer for every park the
// workflow makes, as the api baseline names them (`apps/api/test/unit/next-actions/baseline.spec.ts`)
// — since 4.5 the park's own offers (`cr-park-offers.json`), shown in the banner: the buttons in
// order, and the banner's last line. Committed as `__snapshots__/next-actions-baseline.json`; any difference fails the gate. A
// phase that changes an answer on purpose re-records it (`vitest run … -u`), and the change must be
// one of the plan's intended changes.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ActionOffer, CrStatePark } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CrProblem, CrSnapshot } from '../../lib/snapshotTypes';
import { CrControlBar } from './CrControlBar';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

interface Row {
  name: string;
  gate: boolean;
  kind: CrStatePark['kind'];
  cause: CrStatePark['cause'];
  allowed: CrStatePark['allowedInputs'];
  reason: string;
  // `problem.ts`'s answer for the row (cr-parks.json).
  overridable: boolean;
  exhaustedBudget?: 'review' | 'checks';
}

const work = (code: string) => ({ kind: 'work' as const, code });
const ROWS: Row[] = [
  {
    name: 'error · work',
    gate: false,
    kind: 'error',
    cause: work('error'),
    allowed: ['resume', 'redo'],
    reason: 'developer failed: boom',
    overridable: false,
  },
  {
    name: 'error · interrupted',
    gate: false,
    kind: 'error',
    cause: { kind: 'system', code: 'lease_lost' },
    allowed: ['resume', 'redo'],
    reason: 'run interrupted: lease_lost',
    overridable: false,
  },
  {
    name: 'error · ownership stop (redo only)',
    gate: false,
    kind: 'error',
    cause: work('error'),
    allowed: ['redo'],
    reason: 'budget continuation stopped: ownership',
    overridable: false,
  },
  {
    name: 'gate_blocked · work',
    gate: true,
    kind: 'gate_blocked',
    cause: work('gate_blocked'),
    allowed: ['resume', 'override', 'redo'],
    reason: 'design_review_l2 failed: boom',
    overridable: false,
  },
  {
    name: 'gate_blocked · not converging (CR-21)',
    gate: true,
    kind: 'gate_blocked',
    cause: { kind: 'person', code: 'not_converging' },
    allowed: ['resume', 'override', 'redo'],
    reason: 'The review is not converging. Resume to revise again, or override.',
    overridable: false,
  },
  {
    name: 'no_verdict · work',
    gate: true,
    kind: 'no_verdict',
    cause: work('no_verdict'),
    allowed: ['resume', 'override', 'redo'],
    reason: 'design_review_l2 produced no verdict: timeout',
    overridable: false,
  },
  {
    name: 'exhausted · review',
    gate: true,
    kind: 'exhausted',
    cause: work('exhausted'),
    allowed: ['grant_rounds', 'override', 'redo'],
    reason: 'gate cycle: 3 cycles exhausted',
    overridable: true,
    exhaustedBudget: 'review',
  },
  {
    name: 'exhausted · checks',
    gate: true,
    kind: 'exhausted',
    cause: work('exhausted'),
    allowed: ['grant_rounds', 'override', 'redo'],
    reason: 'gate cycle: checks exhausted',
    overridable: true,
    exhaustedBudget: 'checks',
  },
  {
    name: 'session_cap · work',
    gate: false,
    kind: 'session_cap',
    cause: work('session_cap'),
    allowed: ['resume', 'redo'],
    reason: 'session capped (max_turns)',
    overridable: false,
  },
  {
    name: 'session_cap · budget stop (redo only)',
    gate: false,
    kind: 'session_cap',
    cause: work('session_cap'),
    allowed: ['redo'],
    reason: 'session capped (budget)',
    overridable: false,
  },
  {
    name: 'closer · work',
    gate: false,
    kind: 'closer',
    cause: work('closer'),
    allowed: ['resume', 'override', 'redo'],
    reason: 'phase completion found blocked steps',
    overridable: false,
  },
  {
    name: 'environment · work',
    gate: false,
    kind: 'environment',
    cause: work('environment'),
    allowed: ['resume', 'redo'],
    reason: 'the environment failed: docker down',
    overridable: false,
  },
];

const STEP_KEY = 'default-cr-3--design_review_l2/cycle-3';

// Each park's offers as the api's half recorded them (the park subject's, keep-first): the page
// shows what the api offers, so the two halves are checked against one answer.
const RECORDED_OFFERS = JSON.parse(
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  readFileSync(
    path.resolve(
      import.meta.dirname,
      '../../../../../api/test/fixtures/next-actions-baseline/cr-park-offers.json',
    ),
    'utf8',
  ),
) as Record<string, ActionOffer[]>;

function offering(offers: readonly ActionOffer[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        Response.json({
          data: url.includes('/api/next-actions')
            ? { subject: offers[0]?.subject ?? null, offers }
            : null,
        }),
      ),
    ),
  );
}

function projectionOf(row: Row): CrSnapshot['projection'] {
  const park: CrStatePark = {
    id: 'park-1',
    kind: row.kind,
    cause: row.cause,
    reasonRef: null,
    stepKey: STEP_KEY,
    cycle: 3,
    recordIds: [],
    since: '2026-11-10T09:00:00.000Z',
    allowedInputs: [...row.allowed],
    sourceRef: null,
    ...(row.exhaustedBudget === undefined ? {} : { exhaustedBudget: row.exhaustedBudget }),
  };
  return {
    generation: 1,
    seq: 2,
    state: {
      generation: 1,
      park,
      gates: { [STEP_KEY]: { roundAllowance: 3, checkAllowance: 3 } },
    },
  } as unknown as CrSnapshot['projection'];
}

function problemOf(row: Row): CrProblem {
  return {
    kind: 'blocked',
    reason: row.reason,
    stepIndex: 3,
    phaseId: null,
    activityType: null,
    activityRecordId: null,
    overridable: row.overridable,
    at: '2026-11-10T09:00:00.000Z',
  };
}

async function answers(row: Row) {
  offering(RECORDED_OFFERS[row.name] ?? []);
  const projection = projectionOf(row);
  render(
    <CrControlBar
      status="blocked"
      projection={projection}
      crId="cr-1"
      crNumber={21}
      apiUrl="https://api"
      accessToken="t"
      health={null}
      problem={problemOf(row)}
      problemStepLabel={row.gate ? 'Design review' : 'Solution architect'}
      awaitingHuman={false}
      ticketOpen={false}
      redoLabel="Redo from Solution architect…"
      onRedo={vi.fn()}
      parkedGateLabel={row.gate ? 'Design review' : null}
      onRedone={vi.fn()}
      onDeleted={vi.fn()}
    />,
  );
  if ((RECORDED_OFFERS[row.name] ?? []).length > 0) await screen.findByTestId('offered-actions');
  const buttons = screen
    .getAllByRole('button')
    .map((b) => b.textContent.trim())
    .filter((label) => label !== '');
  const banner = screen.queryByTestId('cr-problem');
  const advice = [...(banner?.querySelectorAll('p') ?? [])];
  const result = { buttons, advice: advice.at(-1)?.textContent ?? null };
  cleanup();
  return result;
}

describe('next-actions baseline — the CR page', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers as recorded on every park', async () => {
    const recorded: Record<string, unknown> = {};
    for (const row of ROWS) recorded[row.name] = await answers(row);
    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot(
      './__snapshots__/next-actions-baseline.json',
    );
  });
});
