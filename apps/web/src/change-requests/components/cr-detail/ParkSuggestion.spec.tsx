// @vitest-environment jsdom
// The suggestion beside a park (_plans/jev/jev-pilots-implementation.md 4.5, 4.7): shown only in
// the high band, as one chip naming the step as the page names it — never in the review or low
// band, on `none` or for `unknown`; under the park's banner and never beside a merge conflict's
// panel; read again when the change request moves (none, then the answer, without a reload), and
// never an older park's answer.

import type { ParkSuggestionOption, ParkSuggestion as Suggestion } from '@rogo/api-schemas';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CrProblem } from '../../lib/snapshotTypes';
import { conflictSummary } from './base-conflict/__fixtures__/conflict';
import { CrControlBar } from './CrControlBar';
import {
  currentParkAt,
  ParkSuggestion,
  suggestionWords,
  useParkSuggestion,
} from './ParkSuggestion';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const NAMES = new Map([
  ['release_planner', 'Release Planner'],
  ['solution_architect', 'Solution Architect'],
]);
const activityName = (type: string): string => NAMES.get(type) ?? type;
const words = (o: Partial<ParkSuggestionOption>) => suggestionWords(option(o), activityName);

function option(over: Partial<ParkSuggestionOption>): ParkSuggestionOption {
  return {
    key: 'resume',
    action: 'resume',
    stepIndex: null,
    phaseId: null,
    step: null,
    probability: 0.86,
    ...over,
  };
}

function ready(
  options: ParkSuggestionOption[],
  band: 'low' | 'review' | 'high' = 'high',
): Suggestion {
  return {
    status: 'ready',
    decisionId: 'd-1',
    parkEventId: 'cr-cr-1:41',
    model: 'typesafe/jev-1.13.0',
    modelVersion: 'jev-1.13.0',
    band,
    options,
  };
}

const REDO_DESIGN = option({
  key: 'redo:3',
  action: 'redo',
  stepIndex: 3,
  step: { kind: 'gate', activityType: 'solution_architect', label: 'Design review' },
  probability: 0.82,
});

function shown(suggestion: Suggestion | null): string | null {
  const { container } = render(
    <ParkSuggestion suggestion={suggestion} activityName={activityName} />,
  );
  const text = container.textContent === '' ? null : container.textContent;
  cleanup();
  return text;
}

describe('ParkSuggestion', () => {
  afterEach(cleanup);

  it('shows the top option in the high band, the step named as the page names it', () => {
    expect(shown(ready([REDO_DESIGN, option({ probability: 0.1 })]))).toBe(
      'Suggested: Redo Design review · 0.82',
    );
    expect(shown(ready([option({})]))).toBe('Suggested: Resume · 0.86');
  });

  it.each([
    ['no suggestion', null],
    ['none', { status: 'none' } satisfies Suggestion],
    ['the review band', ready([option({ probability: 0.6 })], 'review')],
    ['the low band', ready([option({ probability: 0.15 })], 'low')],
    [
      'an unknown top option',
      ready([option({ key: 'unknown', action: 'unknown', probability: 0.9 })]),
    ],
    ['no options', ready([])],
  ])('shows nothing for %s', (_name, suggestion) => {
    expect(shown(suggestion)).toBeNull();
  });

  it('words each action', () => {
    expect(words({ action: 'override' })).toBe('Override review');
    expect(words({ action: 'ask_requester' })).toBe('Ask the requester');
    expect(
      words({
        action: 'redo',
        stepIndex: 5,
        step: { kind: 'activity', activityType: 'release_planner', label: null },
      }),
    ).toBe('Redo Release Planner');
    expect(
      words({
        action: 'redo',
        stepIndex: 7,
        step: { kind: 'phases', activityType: null, label: null },
      }),
    ).toBe('Redo the implementation');
    expect(
      words({
        action: 'redo',
        stepIndex: 3,
        step: { kind: 'gate', activityType: 'solution_architect', label: null },
      }),
    ).toBe('Redo Solution Architect');
    expect(words({ action: 'redo', stepIndex: 4, step: null })).toBe('Redo step 4');
  });

  it('is read for the current park only', () => {
    const problem: CrProblem = {
      kind: 'blocked',
      reason: 'x',
      stepIndex: 5,
      phaseId: null,
      activityType: 'release_planner',
      activityRecordId: null,
      overridable: false,
      at: '2026-10-09T01:00:00Z',
    };
    expect(currentParkAt('blocked', problem)).toBe('2026-10-09T01:00:00Z');
    expect(currentParkAt('planning', problem)).toBeNull();
    expect(currentParkAt('blocked', null)).toBeNull();
    expect(currentParkAt('failed', { ...problem, kind: 'failed' })).toBeNull();
  });
});

describe('ParkSuggestion in the control bar', () => {
  afterEach(cleanup);

  function bar(problem: CrProblem) {
    return render(
      <CrControlBar
        status="blocked"
        crId="cr-1"
        crNumber={1}
        apiUrl="https://api"
        accessToken="t"
        health={null}
        problem={problem}
        problemStepLabel="Release Planner"
        awaitingHuman={false}
        ticketOpen={false}
        parkedGateLabel={null}
        parkSuggestion={
          <ParkSuggestion suggestion={ready([REDO_DESIGN])} activityName={activityName} />
        }
        onDeleted={vi.fn()}
        onRedone={vi.fn()}
      />,
    );
  }

  const PARK: CrProblem = {
    kind: 'blocked',
    reason: 'release_planner hit maxTurns before calling submit_release_plan',
    stepIndex: 5,
    phaseId: null,
    activityType: 'release_planner',
    activityRecordId: null,
    overridable: false,
    reviews: [],
    conflict: null,
    at: '2026-10-09T01:00:00Z',
  };

  it('sits under the park’s banner, and adds no button', () => {
    bar(PARK);
    const banner = screen.getByTestId('cr-problem');
    const chip = screen.getByTestId('park-suggestion');
    expect(chip.textContent).toBe('Suggested: Redo Design review · 0.82');
    expect(banner.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The park's Resume is its offer in the banner, not the row's (_plans/next-actions.md 4.5).
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual(['Cancel', 'More ▾']);
  });

  it('is not shown while a merge conflict’s panel takes the banner’s place', () => {
    bar({ ...PARK, conflict: conflictSummary({ proposalState: 'proposed', proposed: 3 }) });
    expect(screen.queryByTestId('park-suggestion')).toBeNull();
  });
});

describe('useParkSuggestion', () => {
  const answers: Suggestion[] = [];
  const urls: string[] = [];

  beforeEach(() => {
    answers.length = 0;
    urls.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        urls.push(url);
        const next = answers.length > 1 ? answers.shift() : answers[0];
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: next }),
        } as Response);
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  const API = { apiUrl: 'https://api', accessToken: 't' };

  it('reads none, then the answer once the change request moves', async () => {
    answers.push({ status: 'none' }, ready([REDO_DESIGN]));
    const { result, rerender } = renderHook(
      ({ moved }: { moved: string }) => useParkSuggestion(API, 'cr-1', 'park-1', moved),
      { initialProps: { moved: '4' } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toEqual({ status: 'none' });
    rerender({ moved: '5' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toEqual(ready([REDO_DESIGN]));
    expect(urls).toEqual([
      'https://api/api/change-requests/cr-1/park-suggestion',
      'https://api/api/change-requests/cr-1/park-suggestion',
    ]);
  });

  it('reads nothing while there is no park, and never returns an older park’s answer', async () => {
    answers.push(ready([REDO_DESIGN]));
    const { result, rerender } = renderHook(
      ({ parkAt }: { parkAt: string | null }) => useParkSuggestion(API, 'cr-1', parkAt, '4'),
      { initialProps: { parkAt: null as string | null } },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(urls).toEqual([]);
    expect(result.current).toBeNull();
    rerender({ parkAt: 'park-1' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toEqual(ready([REDO_DESIGN]));
    // A new park: the answer read for the last one is not shown while the new one is read.
    answers.length = 0;
    answers.push({ status: 'none' });
    rerender({ parkAt: 'park-2' });
    expect(result.current).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toEqual({ status: 'none' });
  });
});
