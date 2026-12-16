// @vitest-environment jsdom
// The redo dialog (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "Screens"): it reads
// what the chosen step's redo replaces, says whether main merges cleanly when the person updates
// from it, and sends the redo with that preview's token, the instructions and the update choice.
// A preview that moved since (`PREVIEW_CHANGED`) is shown again, said, and its token sent next. A
// redo from the first step says it starts over on the latest main and offers no update from main
// (_plans/conversation-windows-and-detail-level.md 6.4).

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { redoPreview } from './__fixtures__/redo';
import { RedoDialog, type RedoDialogFill, type RedoTargetOption } from './RedoDialog';

const api = { apiUrl: 'http://api.test', accessToken: 't' };

const targets: RedoTargetOption[] = [
  {
    key: 'cr:solution_architect',
    activityType: 'solution_architect',
    phaseId: null,
    stepIndex: 2,
    label: 'Solution Architect',
    covers: ['solution_architect'],
  },
  {
    key: 'cr:release_planner',
    activityType: 'release_planner',
    phaseId: null,
    stepIndex: 5,
    label: 'Release Planner',
    covers: ['release_planner'],
  },
  {
    key: 'phase-2:code_review_l2',
    activityType: 'code_review_l2',
    phaseId: 'phase-2',
    stepIndex: 2,
    label: 'Code review, phase 2',
    covers: ['developer', 'code_review_l2'],
  },
];

const fill: RedoDialogFill = {
  targetKey: 'cr:release_planner',
  instructions: '',
  updateBase: false,
  filledFrom: null,
};

type Handler = (url: string, init?: RequestInit) => Response;

function stubFetch(handler: Handler) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => Promise.resolve(handler(url, init)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// The preview as `GET …/redo/preview` answers it: with the run a redo would replace, which the
// redo sends back as `expectedRunId` (_plans/one-redo-always-available.md 3.2).
const RUN_ID = 'run-7';
const shown = () => ({ ...redoPreview(), runId: RUN_ID });

const previewOk: Handler = (url) =>
  url.includes('/redo/preview')
    ? Response.json({ data: shown() })
    : Response.json({ data: { requestNumber: 3 } }, { status: 202 });

function dialog(over: Partial<Parameters<typeof RedoDialog>[0]> = {}) {
  return (
    <RedoDialog
      api={api}
      changeRequest={{ id: 'cr-1', crNumber: 5, title: 'Partial refunds', targetBranch: 'main' }}
      targets={targets}
      fill={fill}
      nextRequestNumber={2}
      onClose={vi.fn()}
      onRedone={vi.fn()}
      {...over}
    />
  );
}

function sentBody(fetchMock: ReturnType<typeof stubFetch>, index = 0): unknown {
  const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  const body = posts.at(index)?.[1]?.body;
  if (typeof body !== 'string') throw new Error(`no POST ${String(index)}`);
  return JSON.parse(body);
}

// A restart's preview: the branch starts over on main's head.
function startOver() {
  return {
    ...redoPreview({
      target: { scope: 'cr', stepIndex: 1, phaseId: null, label: 'Design Triage' },
      branch: { ...redoPreview().branch, startsOver: true, resetTo: 'e2f81c4aa' },
    }),
    runId: RUN_ID,
  };
}

const startOverOk: Handler = (url) =>
  url.includes('/redo/preview')
    ? Response.json({ data: startOver() })
    : Response.json({ data: { requestNumber: 3 } }, { status: 202 });

describe('RedoDialog', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('reads what the step’s redo replaces, then again when another step is chosen', async () => {
    const fetchMock = stubFetch(previewOk);
    render(dialog());
    expect(screen.getByRole('status').textContent).toContain('Reading what this redo replaces');
    expect(await screen.findByTestId('redo-preview')).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/change-requests/cr-1/redo/preview?activityType=release_planner',
    );
    expect(screen.getByText(/on the branch as it was before Release Planner started/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Step'), {
      target: { value: 'phase-2:code_review_l2' },
    });
    await waitFor(() => {
      expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
        'http://api.test/api/change-requests/cr-1/redo/preview?activityType=code_review_l2&phaseId=phase-2',
      );
    });
  });

  it('says under the title where it was filled in from', () => {
    stubFetch(previewOk);
    render(
      dialog({
        fill: { ...fill, filledFrom: 'the Dispatcher’s judgement of 10:31', updateBase: true },
      }),
    );
    expect(
      screen.getByText('Partial refunds, filled in from the Dispatcher’s judgement of 10:31'),
    ).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      true,
    );
  });

  it('answers whether main merges cleanly, or names the files it conflicts in', async () => {
    const conflicted = redoPreview({
      branch: {
        ...redoPreview().branch,
        base: { branch: 'main', sha: 'e2', ahead: 4, clean: false, conflicts: ['src/money.ts'] },
      },
    });
    stubFetch((url) =>
      url.includes('solution_architect')
        ? Response.json({ data: conflicted })
        : Response.json({ data: redoPreview() }),
    );
    render(dialog());
    const answer = screen.getByTestId('redo-update-answer');
    await waitFor(() => {
      expect(answer.textContent).toBe('The branch stays on its base, 4 commits behind main.');
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Update from main first' }));
    expect(answer.textContent).toBe('main is 4 commits ahead: they merge cleanly.');

    fireEvent.change(screen.getByLabelText('Step'), {
      target: { value: 'cr:solution_architect' },
    });
    await waitFor(() => {
      expect(answer.textContent).toContain(
        'main is 4 commits ahead: they conflict in src/money.ts',
      );
    });
    expect(answer.textContent).toContain('The redo still runs; the next step fails');
  });

  it('sends the redo with the preview’s token, the instructions and the update choice', async () => {
    const fetchMock = stubFetch(previewOk);
    const onRedone = vi.fn();
    render(dialog({ onRedone }));
    await screen.findByTestId('redo-preview');

    fireEvent.change(screen.getByLabelText('Instructions'), {
      target: { value: '  Take refund amounts in minor units.  ' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Update from main first' }));
    fireEvent.click(screen.getByTestId('redo-submit'));

    await waitFor(() => {
      expect(onRedone).toHaveBeenCalledWith({ requestNumber: 3, label: 'Release Planner' });
    });
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('http://api.test/api/change-requests/cr-1/redo');
    expect(sentBody(fetchMock)).toEqual({
      activityType: 'release_planner',
      instructions: 'Take refund amounts in minor units.',
      updateBase: true,
      previewToken: 'token-1',
      expectedRunId: RUN_ID,
    });
  });

  it('a phase’s own step is sent with its phase', async () => {
    const fetchMock = stubFetch(previewOk);
    render(dialog({ fill: { ...fill, targetKey: 'phase-2:code_review_l2' } }));
    await screen.findByTestId('redo-preview');
    fireEvent.click(screen.getByTestId('redo-submit'));
    await waitFor(() => {
      expect(sentBody(fetchMock)).toEqual({
        activityType: 'code_review_l2',
        phaseId: 'phase-2',
        updateBase: false,
        previewToken: 'token-1',
        expectedRunId: RUN_ID,
      });
    });
  });

  it('shows the new preview when the old one changed, says so, and sends its token next', async () => {
    const moved = redoPreview({
      previewToken: 'token-2',
      branch: { ...redoPreview().branch, dropped: { count: 3, commits: [] } },
    });
    let posts = 0;
    const onRedone = vi.fn();
    const fetchMock = stubFetch((_url, init) => {
      if (init?.method !== 'POST') return Response.json({ data: shown() });
      posts += 1;
      return posts === 1
        ? Response.json(
            {
              error: {
                code: 'PREVIEW_CHANGED',
                message: 'what this redo replaces changed',
                details: { preview: moved },
              },
            },
            { status: 409 },
          )
        : Response.json({ data: { requestNumber: 2 } }, { status: 202 });
    });
    render(dialog({ onRedone }));
    await screen.findByTestId('redo-preview');

    fireEvent.click(screen.getByTestId('redo-submit'));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('What this replaces changed after you looked'),
    );
    expect(screen.getByText('returns to 4b2d8e1, drops 3 commits')).toBeTruthy();
    expect(onRedone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('redo-submit'));
    await waitFor(() => {
      expect(onRedone).toHaveBeenCalled();
    });
    // Refused before the run was touched: the same run is sent again with the new token.
    expect(sentBody(fetchMock, 1)).toMatchObject({
      previewToken: 'token-2',
      expectedRunId: RUN_ID,
    });
  });

  it('says what went wrong when the redo is refused, and keeps the dialog open', async () => {
    stubFetch((_url, init) =>
      init?.method === 'POST'
        ? Response.json(
            {
              error: {
                code: 'CR_NOT_CONTROLLABLE',
                message: 'the workflow cannot replay its own history',
              },
            },
            { status: 409 },
          )
        : Response.json({ data: redoPreview() }),
    );
    const onRedone = vi.fn();
    render(dialog({ onRedone }));
    await screen.findByTestId('redo-preview');
    fireEvent.click(screen.getByTestId('redo-submit'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'the workflow cannot replay its own history',
    );
    expect(onRedone).not.toHaveBeenCalled();
    expect(screen.getByTestId('redo-submit')).toHaveProperty('disabled', false);
  });

  it('a preview that cannot be read says so and can be read again; Redo waits for it', async () => {
    let reads = 0;
    stubFetch(() => {
      reads += 1;
      return reads === 1
        ? Response.json({ error: { code: 'X', message: 'git is busy' } }, { status: 500 })
        : Response.json({ data: redoPreview() });
    });
    render(dialog());
    expect((await screen.findByRole('alert')).textContent).toBe(
      'What this redo replaces could not be read: git is busy',
    );
    expect(screen.getByTestId('redo-submit')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Read it again' }));
    expect(await screen.findByTestId('redo-preview')).toBeTruthy();
    expect(screen.getByTestId('redo-submit')).toHaveProperty('disabled', false);
  });

  it('keeps the old head under the next request’s ref', async () => {
    stubFetch(previewOk);
    render(dialog());
    await screen.findByTestId('redo-preview');
    expect(
      screen.getByText(
        'The old head is kept as refs/rogo/redo/cr-5/2; nothing runs on top of what it replaces.',
      ),
    ).toBeTruthy();
  });

  describe('from the first step', () => {
    const first: RedoTargetOption = {
      key: 'cr:design_triage',
      activityType: 'design_triage',
      phaseId: null,
      stepIndex: 1,
      label: 'Design Triage',
      covers: ['design_triage'],
      startsOver: true,
    };

    it('says it starts over on the latest main, offers no update from main, and sends none', async () => {
      const fetchMock = stubFetch(startOverOk);
      const onRedone = vi.fn();
      // Filled in asking for the update (a suggestion's): a start over has nothing to merge.
      render(
        dialog({
          targets: [first, ...targets],
          fill: { ...fill, targetKey: first.key, updateBase: true },
          onRedone,
        }),
      );
      // Not offered while the preview is read either.
      expect(screen.queryByRole('checkbox', { name: 'Update from main first' })).toBeNull();
      await screen.findByTestId('redo-preview');
      expect(screen.queryByRole('checkbox', { name: 'Update from main first' })).toBeNull();
      expect(screen.queryByTestId('redo-update-answer')).toBeNull();
      expect(
        screen.getByText(
          'It and every step after it run again, on the latest main: the branch starts over at its head, its intake kept.',
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(
          'The old head is kept as refs/rogo/redo/cr-5/2; the branch starts over on main’s head.',
        ),
      ).toBeTruthy();

      fireEvent.click(screen.getByTestId('redo-submit'));
      await waitFor(() => {
        expect(onRedone).toHaveBeenCalledWith({ requestNumber: 3, label: 'Design Triage' });
      });
      expect(sentBody(fetchMock)).toEqual({
        activityType: 'design_triage',
        updateBase: false,
        previewToken: 'token-1',
        expectedRunId: RUN_ID,
      });
    });

    it('another step chosen offers the update from main again', async () => {
      stubFetch((url) =>
        url.includes('activityType=design_triage')
          ? Response.json({ data: startOver() })
          : Response.json({ data: shown() }),
      );
      render(dialog({ targets: [first, ...targets], fill: { ...fill, targetKey: first.key } }));
      await screen.findByTestId('redo-preview');
      fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'cr:release_planner' } });
      expect(await screen.findByRole('checkbox', { name: 'Update from main first' })).toBeTruthy();
      expect(
        screen.getByText(
          'It and every step after it run again, on the branch as it was before Release Planner started.',
        ),
      ).toBeTruthy();
    });
  });
});
