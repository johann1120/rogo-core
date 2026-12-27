// @vitest-environment jsdom
// The intake's footer and the main action the page's header carries
// (IntakePrimary), for every verdict: before submit, proceed with one and
// several change requests and a base that moved, needs_epic (a Request and
// an Epic already), duplicate_of, reject, approving, and approved. The footer
// keeps the words and the alternatives; the header, the one main action.

import type { IntakeDetail, Proposal } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  IntakeFooter,
  type IntakeFooterActions,
  type IntakeFooterProps,
  IntakePrimary,
} from './IntakeFooter';

afterEach(cleanup);

function cr(key: string, after: string[] = []): Proposal['changeRequests'][number] {
  return {
    key,
    repositoryId: `repo-${key}`,
    title: `Title ${key}`,
    covers: ['DW1'],
    after,
    requirements: [
      {
        id: 'R1',
        title: 'It works',
        type: 'functional',
        statement: ['It works.'],
        acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It works.', shape: 'example' }],
        derivedFrom: 'DW1',
      },
    ],
    scope: { in: ['x'], out: [] },
    areas: [{ area: 'unmapped', role: 'primary', reason: 'r' }],
    constraints: [],
    openQuestions: [],
    smells: [],
  };
}

function proposal(
  outcome: Proposal['verdict']['outcome'],
  crs = [cr('C1')],
  over: Partial<Proposal> = {},
): Proposal {
  const [only] = crs;
  return {
    verdict: { outcome, reason: ['r'] },
    understood: ['u'],
    changeRequests: crs,
    decisions: [],
    notes: {},
    ...(crs.length === 1 && only !== undefined && { needs: only.requirements }),
    ...over,
  };
}

function need(id: string): NonNullable<Proposal['needs']>[number] {
  return {
    id,
    title: `Need ${id}`,
    type: 'functional',
    statement: [`Need ${id}.`],
    acceptanceCriteria: [{ id: `${id}-AC1`, criterion: 'It holds.', shape: 'example' }],
  };
}

function withoutNeeds(crs = [cr('C1')]): Proposal {
  return proposal('proceed', crs, { needs: undefined });
}

function detail(
  status: IntakeDetail['intake']['status'],
  over: Partial<IntakeDetail> = {},
): IntakeDetail {
  return {
    intake: {
      id: 'i',
      customerId: 'c',
      workItemId: 'w',
      workItemRef: 'RQ-22',
      kind: 'request',
      purpose: 'shape',
      reason: null,
      failureReason: null,
      number: 1,
      status,
      mode: 'auto_session',
      sessionKey: null,
      pinned: {},
      doneWhen: [],
      workItemVersion: 'x',
      workItemDigest: 'd',
      assignments: null,
      verdict: status === 'submitted' ? 'proceed' : null,
      submittedVersion: status === 'submitted' ? 2 : null,
      createdBy: null,
      approvedBy: null,
      createdAt: '2026-09-28T10:00:00.000Z',
      updatedAt: '2026-09-28T10:00:00.000Z',
      approvedAt: null,
    },
    proposal: null,
    questions: [],
    decisions: [],
    comments: [],
    changeRequests: [],
    ...over,
  };
}

// A change request approving created and did not start.
function notStartedRow(key: string, position: number): IntakeDetail['changeRequests'][number] {
  return {
    intakeId: 'i',
    key,
    position,
    repositoryId: 'r',
    title: 't',
    changeRequestId: `cr-${String(position)}`,
    linked: true,
    startedAt: null,
    createdAt: 'x',
  };
}

function actions(): IntakeFooterActions {
  return {
    approve: vi.fn(() => Promise.resolve()),
    makeEpic: vi.fn(() => Promise.resolve()),
    continueAsEpic: vi.fn(() => Promise.resolve()),
    markDuplicate: vi.fn(() => Promise.resolve()),
    cancelWontDo: vi.fn(() => Promise.resolve()),
    leaveToDo: vi.fn(() => Promise.resolve()),
    closeIntake: vi.fn(() => Promise.resolve()),
    tellAnalyst: vi.fn(() => Promise.resolve()),
    rerun: vi.fn(() => Promise.resolve()),
    keepAsOne: vi.fn(() => Promise.resolve()),
  };
}

// Both halves with the same props, as the page renders them: the main action in
// the header, the words and the alternatives in the footer.
const header = () => screen.getByTestId('header-actions');
const footer = () => screen.getByTestId('footer');

function renderFooter(over: Partial<IntakeFooterProps>) {
  const props: IntakeFooterProps = {
    detail: detail('submitted'),
    workItemRef: 'RQ-22',
    workItemKind: 'request',
    proposal: proposal('proceed'),
    moved: [],
    busy: false,
    error: null,
    created: [],
    crLabel: () => 'CR-51',
    repositoryName: (id) => id.replace('repo-', 'repo '),
    duplicateTarget: null,
    actions: actions(),
    ...over,
  };
  render(
    <>
      <div data-testid="header-actions">
        <IntakePrimary {...props} />
      </div>
      <div data-testid="footer">
        <IntakeFooter {...props} />
      </div>
    </>,
  );
  return props;
}

describe('IntakeFooter and IntakePrimary', () => {
  it('before submit: says the analyst is working, and the header offers no approve', () => {
    renderFooter({ detail: detail('drafting'), proposal: null });
    expect(within(footer()).getByText('The analyst is still working.')).toBeTruthy();
    expect(within(footer()).getByText('You can approve once the analyst submits.')).toBeTruthy();
    expect(header().childElementCount).toBe(0);
    expect(screen.queryByRole('button', { name: 'Create change request' })).toBeNull();
  });

  // _plans/intake-reruns-and-ask-about-intake.md 2.3–2.4: "still working" only while a run is
  // live; a drafting intake with nothing running offers "Run the analyst again".
  it('drafting with a live run: still working, nothing to press', () => {
    const drafting = detail('drafting');
    renderFooter({
      detail: {
        ...drafting,
        intake: {
          ...drafting.intake,
          mode: 'headless',
          run: { live: true, state: 'running', lastOutcome: 'submitted', lastFailure: null },
        },
      },
      proposal: null,
    });
    expect(within(footer()).getByText('The analyst is still working.')).toBeTruthy();
    expect(screen.queryByTestId('intake-rerun')).toBeNull();
  });

  it('drafting with nothing running: says so and runs the analyst again', async () => {
    const drafting = detail('drafting');
    const props = renderFooter({
      detail: {
        ...drafting,
        intake: {
          ...drafting.intake,
          mode: 'headless',
          run: { live: false, state: 'closed', lastOutcome: 'submitted', lastFailure: null },
        },
      },
      proposal: null,
    });
    expect(within(footer()).queryByText('The analyst is still working.')).toBeNull();
    expect(within(footer()).getByTestId('intake-run-words').textContent).toContain(
      'Nothing is running',
    );
    await userEvent.click(within(footer()).getByTestId('intake-rerun'));
    expect(props.actions.rerun).toHaveBeenCalledTimes(1);
  });

  it('a run that stopped responding says so and offers the rerun', () => {
    const drafting = detail('reading');
    renderFooter({
      detail: {
        ...drafting,
        intake: {
          ...drafting.intake,
          mode: 'headless',
          run: { live: false, state: 'unresponsive', lastOutcome: 'none', lastFailure: null },
        },
      },
      proposal: null,
    });
    expect(within(footer()).getByTestId('intake-run-words').textContent).toContain(
      'The analyst stopped responding',
    );
    expect(within(footer()).getByTestId('intake-rerun').textContent).toBe('Run the analyst again');
  });

  it('a failed intake with no run offers the rerun', () => {
    const failed = detail('failed');
    renderFooter({
      detail: {
        ...failed,
        intake: {
          ...failed.intake,
          failureReason: 'out of time',
          run: { live: false, state: 'closed', lastOutcome: 'failed', lastFailure: 'out of time' },
        },
      },
      proposal: null,
    });
    expect(within(footer()).getByTestId('intake-rerun')).toBeTruthy();
  });

  // failures-always-visible 2.5 — a failed intake says why, from its record.
  it('a failed intake says why it failed', () => {
    const failed = detail('failed');
    renderFooter({
      detail: { ...failed, intake: { ...failed.intake, failureReason: 'provider unreachable' } },
      proposal: null,
    });
    expect(within(footer()).getByTestId('intake-failed').textContent).toContain(
      'This intake failed: provider unreachable.',
    );
  });

  it('while asking: counts the questions waiting', () => {
    renderFooter({
      detail: detail('asking', {
        questions: [
          {
            intakeId: 'i',
            id: 'Q1',
            batch: 1,
            question: 'q',
            why: 'w',
            affects: [],
            location: null,
            options: [],
            answer: null,
            answeredBy: null,
            answeredAt: null,
            history: [],
            callId: null,
            askedAt: 'x',
          },
        ],
      }),
      proposal: null,
    });
    expect(screen.getByText('1 question waiting for your answers')).toBeTruthy();
  });

  it('proceed, one CR: names it and approves', async () => {
    const props = renderFooter({ moved: ['repo C1 moved 14 commits since 8d3dbc7'] });
    expect(within(footer()).getByText(/Creates 1 change request with 1 requirement/)).toBeTruthy();
    expect(within(footer()).getByText(/moved 14 commits since 8d3dbc7/)).toBeTruthy();
    expect(within(footer()).queryByRole('button')).toBeNull();
    await userEvent.click(
      within(header()).getByRole('button', { name: /Create CR on repo C1 and start design/ }),
    );
    expect(props.actions.approve).toHaveBeenCalledOnce();
  });

  it('counts what the owner approves, not the analyst’s own requirements', () => {
    renderFooter({
      proposal: proposal('proceed', [cr('C1')], { needs: [need('R1'), need('R2'), need('R3')] }),
    });
    expect(within(footer()).getByText(/Creates 1 change request with 3 requirements/)).toBeTruthy();
  });

  it('a version that does not say what the owner needs must be submitted again: no Approve', async () => {
    const props = renderFooter({ proposal: withoutNeeds() });
    expect(within(footer()).getByTestId('intake-submit-again').textContent).toContain(
      'must be submitted again',
    );
    expect(within(header()).queryByRole('button')).toBeNull();
    expect(within(footer()).queryByText(/Creates 1 change request/)).toBeNull();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(props.actions.approve).not.toHaveBeenCalled();
    await userEvent.click(
      within(footer()).getByRole('button', { name: 'Have the analyst submit it again' }),
    );
    expect(props.actions.tellAnalyst).toHaveBeenCalledWith('Submit the proposal again.');
  });

  it('an Epic’s intake and a plan of several are approved without needs, as before', () => {
    const epic = detail('submitted');
    renderFooter({
      detail: { ...epic, intake: { ...epic.intake, kind: 'epic' } },
      workItemKind: 'epic',
      proposal: withoutNeeds(),
    });
    expect(within(header()).getByRole('button', { name: /Create/ })).toBeTruthy();
    expect(within(footer()).queryByTestId('intake-submit-again')).toBeNull();
    cleanup();
    renderFooter({ proposal: withoutNeeds([cr('C1'), cr('C2', ['C1'])]) });
    expect(within(header()).getByRole('button', { name: /Create 2 change requests/ })).toBeTruthy();
    expect(within(footer()).queryByTestId('intake-submit-again')).toBeNull();
  });

  // Plan step 1.8: approving an Epic's plan starts none; the Dispatcher or the person does.
  it('proceed, several: approving starts nothing; who starts them and what waits', () => {
    renderFooter({ proposal: proposal('proceed', [cr('C1'), cr('C2', ['C1'])]) });
    expect(within(header()).getByRole('button', { name: /Create 2 change requests/ })).toBeTruthy();
    expect(
      within(footer()).getByText(
        'Approving starts nothing: the Dispatcher starts C1 when its turn comes, or you do; C2 waits for C1.',
      ),
    ).toBeTruthy();
  });

  // _plans/intake-reruns-and-ask-about-intake.md 3.6: the verdict reads as a suggestion; the shape
  // is the person's — Keep as one change request beside Go on as an Epic.
  it('needs_epic on a Request: the analyst suggests an Epic; go on as one, or keep it as one', async () => {
    const props = renderFooter({ proposal: proposal('needs_epic', [cr('C1'), cr('C2')]) });
    expect(within(footer()).getByTestId('intake-shape-words').textContent).toContain(
      'The analyst suggests an Epic (2 change requests).',
    );
    const goOn = within(header()).getByRole('button', { name: 'Go on as an Epic' });
    expect(goOn.getAttribute('title')).toBe(
      "Makes RQ-22 an Epic, and the intake goes on as the Epic's",
    );
    await userEvent.click(goOn);
    expect(props.actions.makeEpic).toHaveBeenCalledOnce();
    await userEvent.click(
      within(footer()).getByRole('button', { name: 'Keep as one change request' }),
    );
    expect(props.actions.keepAsOne).toHaveBeenCalledOnce();
    expect(props.actions.tellAnalyst).not.toHaveBeenCalled();
  });

  it('a shape the person decided shows as theirs', () => {
    renderFooter({
      detail: detail('submitted', {
        decisions: [
          {
            intakeId: 'i',
            id: 'D-shape',
            decision: 'One change request or an Epic',
            chosen: 'epic',
            reason: 'r',
            source: 'carried',
            questionId: null,
            location: null,
          },
        ],
      }),
      proposal: proposal('needs_epic', [cr('C1'), cr('C2')]),
    });
    expect(within(footer()).getByTestId('intake-shape-words').textContent).toContain(
      'You decided it goes on as an Epic in an earlier intake.',
    );
  });

  it('needs_epic on a work item already an Epic: go on', async () => {
    const props = renderFooter({
      workItemKind: 'epic',
      proposal: proposal('needs_epic', [cr('C1'), cr('C2')]),
    });
    await userEvent.click(within(header()).getByRole('button', { name: 'Go on as an Epic' }));
    expect(props.actions.continueAsEpic).toHaveBeenCalledOnce();
  });

  it('duplicate_of: mark it a duplicate, or say it is not', async () => {
    const props = renderFooter({
      duplicateTarget: 'E-8',
      proposal: proposal('duplicate_of', [], {
        verdict: { outcome: 'duplicate_of', reason: ['r'], duplicateOf: { workItem: 'E-8' } },
      }),
    });
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Mark RQ-22 a duplicate of E-8' }),
    );
    expect(props.actions.markDuplicate).toHaveBeenCalledOnce();
    await userEvent.click(within(footer()).getByRole('button', { name: 'It is not a duplicate' }));
    expect(props.actions.tellAnalyst).toHaveBeenCalledWith('It is not a duplicate of E-8.');
  });

  it('reject: cancel as Won’t do, leave it To Do, or go on anyway', async () => {
    const props = renderFooter({ proposal: proposal('reject', []) });
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Cancel RQ-22 as Won’t do' }),
    );
    expect(props.actions.cancelWontDo).toHaveBeenCalledOnce();
    await userEvent.click(within(footer()).getByRole('button', { name: 'Leave it To Do' }));
    expect(props.actions.leaveToDo).toHaveBeenCalledOnce();
    await userEvent.click(within(footer()).getByRole('button', { name: 'Go on anyway' }));
    expect(props.actions.tellAnalyst).toHaveBeenCalledOnce();
  });

  it('approving: continue creating', async () => {
    const props = renderFooter({ detail: detail('approving'), proposal: null });
    expect(within(footer()).getByText('Creating the change requests…')).toBeTruthy();
    await userEvent.click(within(header()).getByRole('button', { name: 'Continue creating' }));
    expect(props.actions.approve).toHaveBeenCalledOnce();
  });

  it('approved: where the change requests went', () => {
    renderFooter({
      detail: detail('approved', {
        changeRequests: [
          {
            intakeId: 'i',
            key: 'C1',
            position: 1,
            repositoryId: 'r',
            title: 't',
            changeRequestId: 'cr-1',
            linked: true,
            startedAt: 'x',
            createdAt: 'x',
          },
        ],
      }),
      proposal: null,
    });
    expect(within(footer()).getByText(/Created CR-51\. Design has started\./)).toBeTruthy();
    expect(within(header()).getByRole('link', { name: 'Open CR-51' }).getAttribute('href')).toBe(
      '/delivery?cr=cr-1',
    );
    expect(within(footer()).getByRole('link', { name: 'Back to RQ-22' })).toBeTruthy();
  });

  // Start admission refused the start at approval: the single change request waits.
  it('approved, a single change request not started: it waits, and its work item starts it', () => {
    renderFooter({
      detail: detail('approved', { changeRequests: [notStartedRow('C1', 1)] }),
      proposal: null,
    });
    expect(
      within(footer()).getByText(
        'Created CR-51. It has not started: it waits for started work it overlaps, or for what it comes after. Start it from its work item.',
      ),
    ).toBeTruthy();
    expect(within(footer()).queryByText(/Design has started|wait for the ones before/)).toBeNull();
    expect(within(footer()).getByRole('link', { name: 'Back to RQ-22' })).toBeTruthy();
  });

  // Plan step 1.8: approving an Epic's plan starts none of its change requests.
  it('approved, an Epic: ready, and the Dispatcher or the person starts them', () => {
    const approved = detail('approved', {
      changeRequests: [notStartedRow('C1', 1), notStartedRow('C2', 2)],
    });
    renderFooter({
      detail: { ...approved, intake: { ...approved.intake, kind: 'epic' } },
      proposal: null,
    });
    expect(
      within(footer()).getByText(
        'Created CR-51, CR-51. They are ready: the Dispatcher starts each when its turn comes, or you can start one yourself.',
      ),
    ).toBeTruthy();
    expect(within(footer()).queryByText(/Design has started/)).toBeNull();
  });
});

// A rework of an Epic's plan (stage 4, 9b).
describe('IntakeFooter and IntakePrimary — a rework', () => {
  const REWORK = {
    label: 'Approve plan v2',
    accepts: 'Approving records plan v2. Nothing starts but what is ready.',
    outcome: 'Plan v2 recorded.',
    current: 'plan v1',
  };

  it('before submit: no approve under the plan’s name, not even an off one', () => {
    renderFooter({ detail: detail('drafting'), proposal: null, rework: REWORK });
    expect(within(footer()).getByText('You can approve once the analyst submits.')).toBeTruthy();
    expect(header().childElementCount).toBe(0);
    expect(screen.queryByRole('button', { name: 'Approve plan v2' })).toBeNull();
  });

  it('proposing no new plan: keep the plan and close, or ask for the rework anyway', async () => {
    const props = renderFooter({ proposal: proposal('reject', []), rework: REWORK });
    expect(
      within(footer()).getByText('The analyst proposes keeping plan v1 of RQ-22 as it is.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Won’t do/ })).toBeNull();
    await userEvent.click(
      within(header()).getByRole('button', { name: 'Keep plan v1 and close the intake' }),
    );
    expect(props.actions.closeIntake).toHaveBeenCalledOnce();
    await userEvent.click(within(footer()).getByRole('button', { name: 'Rework anyway' }));
    expect(props.actions.tellAnalyst).toHaveBeenCalledWith(
      'Rework the plan anyway: propose its next version.',
    );
  });

  it('approves with ⌘↵ as a shaping intake does', async () => {
    const props = renderFooter({ rework: REWORK });
    expect(within(footer()).getByText(REWORK.accepts)).toBeTruthy();
    expect(within(header()).getByRole('button', { name: 'Approve plan v2' })).toBeTruthy();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(props.actions.approve).toHaveBeenCalledOnce();
  });
});
