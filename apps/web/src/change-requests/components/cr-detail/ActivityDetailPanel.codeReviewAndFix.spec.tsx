// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import {
  refusal,
  STUB_API_URL,
  STUB_TOKEN,
  type StubApi,
  stubApi,
} from '../../../../test/test-kit/stub-api';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import {
  CODE_AGENTS,
  CODE_REVIEW,
  codeFixSnapshot,
  DEVELOPER,
  DEVELOPER_NODE,
  fixingReview,
  GATE_NODE,
  handoffSnapshot,
  independentApproval,
  PHASE_ID,
  phaseSnapshot,
  publishedFix,
  unreviewedSnapshot,
  VERIFICATION,
  verified,
} from './review/__fixtures__/developerReviewAndFix';

const CHANGES = 'GET /api/change-requests/:id/changes';
const DIFF = 'GET /api/change-requests/:id/changes/file';
const EVIDENCE = 'GET /api/change-requests/:id/attempts/:recordId/review-evidence';

let api: StubApi;

beforeEach(() => {
  api = stubApi().install();
  api.on('GET /api/change-requests/:id/deliverables', { dir: 'x', files: [] });
  api.on('GET /api/change-requests/:id/asks', []);
  api.on(CHANGES, {
    from: 'tree-1',
    to: 'tree-2',
    files: [
      { path: 'src/retry.ts', op: 'M', additions: 6, deletions: 2, pipeline: false },
      { path: 'src/retry.spec.ts', op: 'M', additions: 9, deletions: 0, pipeline: false },
    ],
  });
  api.on(DIFF, { diff: '@@ -1 +1 @@\n-once\n+three times', truncated: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function card(
  snap: CrSnapshot,
  activityType: string,
  nodeId: string,
  onSelect?: (nodeId: string, activityType: string) => void,
) {
  return (
    <CrProvider crId="cr-1" apiUrl={STUB_API_URL} accessToken={STUB_TOKEN}>
      <ActivityDetailPanel
        snapshot={snap}
        activityType={activityType}
        phaseId={PHASE_ID}
        nodeId={nodeId}
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
        agents={CODE_AGENTS}
        onSelect={onSelect}
      />
    </CrProvider>
  );
}

function fixReads(): URLSearchParams[] {
  return api
    .callsTo(CHANGES)
    .map((call) => call.query)
    .filter((query) => query.has('reviewRecordId'));
}

function open(tab: string): void {
  fireEvent.click(screen.getByTestId(`step-tab-${tab}`));
}

describe('the code review card of a review that fixed the code', () => {
  it('says what it fixed, that it approved nothing, and shows the files of its fix', async () => {
    const onSelect = vi.fn();
    render(card(codeFixSnapshot({ second: null }), CODE_REVIEW, GATE_NODE, onSelect));
    open('detail');
    const panel = screen.getByTestId('code-review-panel');
    expect(within(panel).getByTestId('verdict').textContent).toBe(
      'Corrected the code: this review approved nothing. A different reviewer checks its revision next.',
    );
    expect(panel.textContent).toContain('The retry gave up after one failure.');
    const block = within(panel).getByTestId('review-and-fix');
    expect(within(block).getByTestId('turn-outcome').textContent).toBe('corrected it');
    expect(block.textContent).toContain('Code reviewed');
    expect(block.textContent).toContain("the developer's draft");
    expect(block.textContent).not.toMatch(/design/i);
    expect(screen.queryByTestId('independent-check')).toBeNull();
    expect(screen.queryByTestId('design-changes')).toBeNull();

    const files = await within(block).findByTestId('fix-files-list');
    await waitFor(() => {
      expect(files.textContent).toContain('retry.spec.ts');
    });
    expect(fixReads().map((q) => [q.get('phaseId'), q.get('reviewRecordId')])).toEqual([
      [PHASE_ID, 'code-review-1'],
    ]);

    fireEvent.click(within(block).getByRole('button', { name: 'Open the reviewer revision' }));
    expect(onSelect).toHaveBeenCalledWith(GATE_NODE, DEVELOPER);
  });

  it('opens one file’s diff of the fix', async () => {
    render(card(codeFixSnapshot({ second: null }), CODE_REVIEW, GATE_NODE));
    open('detail');
    const files = await screen.findByTestId('fix-files-list');
    const row = await within(files).findByRole('button', { name: /retry\.ts/ });
    fireEvent.click(row);
    await waitFor(() => {
      expect(api.callsTo(DIFF)).toHaveLength(1);
    });
    const query = api.callsTo(DIFF).at(0)?.query;
    expect(query?.get('path')).toBe('src/retry.ts');
    expect(query?.get('reviewRecordId')).toBe('code-review-1');
  });

  it('says so while the fix is not published, and when its files were not stored', async () => {
    const { unmount } = render(card(codeFixSnapshot({ published: false }), CODE_REVIEW, GATE_NODE));
    open('detail');
    expect(screen.getByTestId('fix-files-unpublished')).toBeTruthy();
    expect(fixReads()).toHaveLength(0);
    unmount();
    api.on(CHANGES, refusal(404, 'NOT_FOUND'));
    render(card(codeFixSnapshot({ second: null }), CODE_REVIEW, GATE_NODE));
    open('detail');
    expect(await screen.findByTestId('fix-files-not-stored')).toBeTruthy();
  });

  it('its notes speak of the code and name no independent check', () => {
    render(card(codeFixSnapshot({ second: null }), CODE_REVIEW, GATE_NODE));
    open('detail');
    const notes = screen.getByTestId('review-turn-notes');
    expect(within(notes).getByTestId('notes-verdict').textContent).toBe('corrected it');
    expect(within(notes).getByTestId('notes-changed').textContent).toBe(
      'It corrected the code. The files are below.',
    );
    expect(within(notes).queryByTestId('notes-check')).toBeNull();
    expect(notes.textContent).not.toMatch(/design/i);
  });
});

describe('the independent approval of a code fix', () => {
  it('says who approved, that another agent fixed it, and what the fix changed', async () => {
    render(card(codeFixSnapshot(), CODE_REVIEW, GATE_NODE));
    open('detail');
    const panel = screen.getByTestId('code-review-panel');
    expect(within(panel).getByTestId('verdict').textContent).toContain('Approved');
    const block = within(panel).getByTestId('review-and-fix');
    expect(within(block).getByTestId('approved-by').textContent).toBe('Developer');
    expect(block.textContent).toContain('after Code reviewer revised it');
    expect(block.textContent).toContain('published with no separate developer session');
    expect(within(block).getByTestId('flow-verdict').textContent).toBe('Approved by the reviewer');
    expect(await within(block).findByTestId('fix-files-list')).toBeTruthy();
    expect(api.callsTo(EVIDENCE)).toHaveLength(0);
  });

  it('says nothing against the agent that fixed the code approving it', () => {
    const second = independentApproval({ agentId: 'agent-reviewer' });
    render(card(codeFixSnapshot({ second }), CODE_REVIEW, GATE_NODE));
    open('detail');
    expect(screen.getByTestId('approved-by')).toBeTruthy();
    expect(screen.queryByTestId('not-independent')).toBeNull();
  });

  it('shows the path on the summary and the round tabs', () => {
    render(card(codeFixSnapshot(), CODE_REVIEW, GATE_NODE));
    const flow = within(screen.getByTestId('step-summary')).getByTestId('review-flow');
    expect(flow.textContent).toContain('Developer send-backs');
    expect(
      within(flow)
        .getAllByTestId('review-flow-turn')
        .map((t) => t.textContent),
    ).toEqual([
      'Turn 1: Code reviewer reviewed the draft and corrected it. Published as a reviewer revision, with no separate developer session.',
      'Turn 2: Developer reviewed the reviewer revision and approved it unchanged.',
    ]);
    open('round-1');
    expect(screen.getByTestId('summary-outcome').textContent).toContain(
      'Round 1 of 2: Corrected by the reviewer',
    );
  });
});

const running = () =>
  independentApproval({
    status: 'in_progress',
    outputData: null,
    completedAt: null,
    reviewTurn: {
      flow: 'doer-review-and-do',
      turn: 2,
      role: 'review',
      producer: DEVELOPER,
      reviewer: CODE_REVIEW,
      outcome: null,
      revisionOf: null,
      evidence: null,
    },
  });

describe('the issues on a round tab of a review and fix', () => {
  it('shows what the review found and fixed first, and folds how the review went', () => {
    render(card(codeFixSnapshot(), CODE_REVIEW, GATE_NODE));
    open('round-1');
    const tab = screen.getByTestId('round-tab');
    const fixed = within(tab).getByTestId('issues-fixed');
    expect(fixed.textContent).toContain('Found and fixed · 2');
    expect(fixed.textContent).toContain('The retry gave up after one failure.');
    expect(fixed.textContent).toContain('It now tries three times.');
    expect(within(tab).getByTestId('issues-open').textContent).toBe(
      'Still open · 0Nothing left open.',
    );
    expect(tab.textContent).not.toContain('Revised for independent review');
    const flow = within(tab).getByTestId('review-flow');
    expect(flow.hasAttribute('open')).toBe(false);
    expect(fixed.compareDocumentPosition(flow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('an approval needed no fix, and the published fix is not told again', () => {
    render(card(codeFixSnapshot(), CODE_REVIEW, GATE_NODE));
    open('round-2');
    expect(screen.getByTestId('issues-fixed').textContent).toBe(
      'Found and fixed · 0Nothing needed fixing.',
    );
    expect(screen.queryByTestId('since-round')).toBeNull();
  });

  it('a running review says it is not reviewed yet', () => {
    render(card(codeFixSnapshot({ second: running() }), CODE_REVIEW, GATE_NODE));
    open('round-2');
    expect(screen.getByTestId('summary-outcome').textContent).toContain('Round 2 of 2: In review');
    expect(screen.getByTestId('issues-fixed').textContent).toContain('Not reviewed yet.');
  });

  it('a review that never finished shows the checks that failed in its round', () => {
    const snap = phaseSnapshot([
      [verified(1), fixingReview()],
      [publishedFix(), running(), verified(2, false)],
      [verified(3), independentApproval({ id: 'code-review-3' })],
    ]);
    render(card(snap, CODE_REVIEW, GATE_NODE));
    open('round-2');
    expect(screen.getByTestId('summary-outcome').textContent).toContain(
      'Round 2 of 3: The review did not finish',
    );
    expect(screen.getByTestId('issues-open').textContent).toContain('check:quick failed');
    open('round-3');
    expect(screen.getByTestId('since-round').textContent).toContain('Checks failed');
  });
});

describe('the developer card of a published fix', () => {
  it('says who fixed it, that no developer session ran, and each check’s recorded result', () => {
    const onSelect = vi.fn();
    render(card(codeFixSnapshot(), DEVELOPER, GATE_NODE, onSelect));
    open('detail');
    const note = screen.getByTestId('reviewer-revision-note');
    expect(note.textContent).toContain(
      'Code reviewer corrected the code while reviewing it in turn 1, and this is that corrected code.',
    );
    expect(note.textContent).toContain('No separate developer session ran for it');
    expect(note.textContent).toContain("The checks ran in the reviewer's session.");
    expect(screen.getByTestId('revision-checks-session').textContent).toContain('failedpassed');
    const published = screen.getByTestId('revision-checks-published');
    expect(published.textContent).toContain('could not run');
    expect(published.textContent).toContain('the sandbox did not start');
    fireEvent.click(within(note).getByRole('button', { name: 'Open the review it comes from' }));
    expect(onSelect).toHaveBeenCalledWith(GATE_NODE, CODE_REVIEW);
  });

  it('shows the verification of the published tree beside it', () => {
    render(card(codeFixSnapshot(), DEVELOPER, GATE_NODE));
    open('detail');
    const gate = screen.getByTestId('gate-summary');
    expect(gate.textContent).toMatch(/Local verification\s*approved/i);
  });

  it('the developer’s own step shows the path of its phase', () => {
    render(card(codeFixSnapshot(), DEVELOPER, DEVELOPER_NODE));
    const flow = screen.getByTestId('review-flow');
    expect(within(flow).getByTestId('review-flow-revisions').textContent).toBe('1');
    expect(within(flow).getByTestId('review-flow-send-backs').textContent).toBe('0');
    open('detail');
    expect(screen.queryByTestId('reviewer-revision-note')).toBeNull();
    expect(screen.queryByTestId('revision-checks')).toBeNull();
  });
});

describe('a code review that has not started', () => {
  it.each([
    'in_progress',
    'success',
  ] as const)('names the flow on the developer (%s) and on the gate', (status) => {
    const snap = unreviewedSnapshot(status);
    const { unmount } = render(card(snap, DEVELOPER, DEVELOPER_NODE));
    const planned = screen.getByTestId('review-flow-planned');
    expect(planned.textContent).toContain('Review and fix');
    expect(planned.textContent).toContain('with no separate developer session');
    expect(screen.queryByTestId('review-flow')).toBeNull();
    unmount();
    render(card(snap, CODE_REVIEW, GATE_NODE));
    expect(screen.getByTestId('review-flow-planned')).toBeTruthy();
  });

  it('says nothing on the local checks, nor where the gate hands the review back', () => {
    const { unmount } = render(card(unreviewedSnapshot('in_progress'), VERIFICATION, GATE_NODE));
    expect(screen.queryByTestId('review-flow-planned')).toBeNull();
    unmount();
    render(card(unreviewedSnapshot('in_progress', null), DEVELOPER, DEVELOPER_NODE));
    expect(screen.queryByTestId('review-flow-planned')).toBeNull();
  });

  it('gives way to the path once a review has run', () => {
    const { phaseWorkflowDefinition } = unreviewedSnapshot('success');
    render(card({ ...codeFixSnapshot(), phaseWorkflowDefinition }, DEVELOPER, DEVELOPER_NODE));
    expect(screen.getByTestId('review-flow')).toBeTruthy();
    expect(screen.queryByTestId('review-flow-planned')).toBeNull();
  });
});

describe('a developer handed the review back', () => {
  it('shows the handoff as before on both cards', () => {
    const { unmount } = render(card(handoffSnapshot(), CODE_REVIEW, GATE_NODE));
    expect(screen.queryByTestId('review-flow')).toBeNull();
    open('round-1');
    expect(screen.getByTestId('summary-outcome').textContent).toContain('Round 1 of 2: Sent back');
    open('detail');
    expect(screen.queryByTestId('review-and-fix')).toBeNull();
    expect(screen.queryByTestId('review-turn-notes')).toBeNull();
    expect(screen.queryByTestId('fix-files')).toBeNull();
    unmount();
    render(card(handoffSnapshot(), DEVELOPER, GATE_NODE));
    expect(screen.queryByTestId('review-flow')).toBeNull();
    open('detail');
    expect(screen.queryByTestId('reviewer-revision-note')).toBeNull();
    expect(screen.queryByTestId('revision-checks')).toBeNull();
    expect(fixReads()).toHaveLength(0);
  });
});
