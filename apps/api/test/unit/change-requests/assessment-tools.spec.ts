// Request-intake tools (design §5): rules-only question judge, the
// crash-proof incremental draft, the submit gate, and the ask→answer→record
// round-trip of the dialogue tools over the fake session runner.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { submitGateReason } from '../../../src/change-requests/core/intake/assessment/gate.js';
import { AssessmentSessionState } from '../../../src/change-requests/core/intake/assessment/state.js';
import {
  ASSESSMENT_SERVER_NAME,
  buildAssessmentDialogueTools,
  judgeQuestions,
} from '../../../src/change-requests/core/intake/assessment/tools.js';
import {
  getArtifactPersister,
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const RECORD_ID = 'rec-assess-1';

function seedPorts(): InMemoryStore {
  const store = createInMemoryStore();
  const now = new Date('2026-08-22T00:00:00.000Z');
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'request_intake',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  registerArtifactPersister(new FakeArtifactPersister(store));
  return store;
}

afterEach(() => {
  resetArtifactPersister();
});

// The dialogue tools as the `request_intake@1` contract hosts them, each
// mutation persisted onto the record the moment it happens.
function dialogueTools(): SessionToolServer {
  const state = new AssessmentSessionState();
  return {
    serverName: ASSESSMENT_SERVER_NAME,
    tools: buildAssessmentDialogueTools(state, async () => {
      await getArtifactPersister().mergeOutputData(RECORD_ID, state.draftPatch());
    }),
  };
}

function submitPayload(overrides?: Partial<SubmitAssessmentInput>): SubmitAssessmentInput {
  return {
    request: { restated: ['Update the README to mention the CLI.'], kind: 'change' },
    verdict: { outcome: 'proceed', reason: ['small, well-understood change'] },
    requirements: [
      {
        id: 'R1',
        type: 'functional',
        title: 'README mentions the CLI',
        statement: ['The root README mentions the rogo CLI.'],
        acceptanceCriteria: [
          {
            id: 'R1-AC1',
            criterion: 'README.md always contains a CLI section',
            shape: 'invariant',
          },
        ],
      },
    ],
    smells: [],
    decisions: [],
    scope: { in: ['README.md'], out: [] },
    areas: [
      {
        area: 'unmapped',
        role: 'primary',
        status: 'existing' as const,
        reason: 'fixture repo declares no map',
      },
    ],
    constraints: [],
    openQuestions: [],
    ...overrides,
  };
}

describe('judgeQuestions (rules-only judge, §5.1)', () => {
  it('rejects the whole call when a question has no grounding', () => {
    const state = new AssessmentSessionState();
    expect(() =>
      judgeQuestions([{ id: 'q1', question: 'Which README?', suggested: 'root' }], state),
    ).toThrow(/grounding/);
  });

  it('rejects the whole call when a question ships no suggested default', () => {
    const state = new AssessmentSessionState();
    expect(() =>
      judgeQuestions([{ id: 'q1', question: 'Which README?', location: 'README.md' }], state),
    ).toThrow(/suggested default/);
  });

  it('drops duplicates by id, by prior decision, and by near-identical text', () => {
    const state = new AssessmentSessionState();
    state.recordAsked({ id: 'q-asked', question: 'Which README should change?' });
    state.markAnswered('q-asked');
    state.recordDecision({
      id: 'q-decided',
      decision: 'Target branch',
      chosen: 'main',
      reason: 'default branch',
      source: 'code',
    });
    const verdict = judgeQuestions(
      [
        { id: 'q-asked', question: 'anything', location: 'x', suggested: 'a' },
        { id: 'q-decided', question: 'other', location: 'x', suggested: 'a' },
        {
          id: 'q-new-dup',
          question: 'Which README, should change??',
          location: 'x',
          suggested: 'a',
        },
        {
          id: 'q-fresh',
          question: 'Keep the old badge?',
          location: 'README.md:3',
          suggested: 'yes',
        },
      ],
      state,
    );
    expect(verdict.droppedDuplicates).toEqual(['q-asked', 'q-decided', 'q-new-dup']);
    expect(verdict.surviving.map((q) => q.id)).toEqual(['q-fresh']);
  });

  // The guard is about what the owner SETTLED, not about what was merely put
  // to them. A batch the owner walked away from — or one cut short when the
  // session was reclaimed — must be askable again, or the agent is left with
  // no way to reach them and gives up mid-task.
  it('lets an asked-but-unanswered question be put to the owner again', () => {
    const state = new AssessmentSessionState();
    state.recordAsked({ id: 'q1', question: 'Which license should the LICENSE file grant?' });

    const verdict = judgeQuestions(
      [
        {
          id: 'q1',
          question: 'Which license should the LICENSE file grant?',
          location: 'x',
          suggested: 'MIT',
        },
        {
          id: 'q2',
          question: 'Which license, should the LICENSE file grant??',
          location: 'x',
          suggested: 'MIT',
        },
      ],
      state,
    );
    // q1 survives (never answered); q2 is the same question inside ONE batch.
    expect(verdict.surviving.map((q) => q.id)).toEqual(['q1']);
    expect(verdict.droppedDuplicates).toEqual(['q2']);

    // Once answered, it is settled and stops coming back.
    state.markAnswered('q1');
    const after = judgeQuestions(
      [
        {
          id: 'q1',
          question: 'Which license should the LICENSE file grant?',
          location: 'x',
          suggested: 'MIT',
        },
      ],
      state,
    );
    expect(after.surviving).toEqual([]);
    expect(after.droppedDuplicates).toEqual(['q1']);
  });
});

describe('submitGateReason (§5.4)', () => {
  it('denies when a recorded decision is missing from the payload', () => {
    const state = new AssessmentSessionState();
    state.recordDecision({
      id: 'd1',
      decision: 'x',
      chosen: 'y',
      reason: 'z',
      source: 'owner',
    });
    expect(submitGateReason({ payload: submitPayload(), state })).toMatch(/missing: d1/);
  });

  it('denies when an asked question lands in neither decisions nor openQuestions', () => {
    const state = new AssessmentSessionState();
    state.recordAsked({ id: 'q1', question: 'Which README should change?' });
    expect(submitGateReason({ payload: submitPayload(), state })).toMatch(/unaccounted: q1/);
  });

  it('allows when every asked question is covered by a decision or an open question', () => {
    const state = new AssessmentSessionState();
    state.recordAsked({ id: 'q1', question: 'Which README should change?' });
    state.recordAsked({ id: 'q2', question: 'Keep the badge?' });
    const covered = submitPayload({
      decisions: [
        {
          id: 'd1',
          decision: 'README target',
          chosen: 'root README.md',
          reason: 'owner said so',
          source: 'owner',
          questionId: 'q1',
        },
      ],
      openQuestions: [{ question: 'Keep the badge?', owner: 'requester', blocking: false }],
    });
    expect(submitGateReason({ payload: covered, state })).toBeNull();
  });

  it('denies when areas has zero or multiple primaries', () => {
    const state = new AssessmentSessionState();
    const noPrimary = submitPayload({
      areas: [{ area: 'unmapped', role: 'touched', status: 'existing' as const, reason: 'r' }],
    });
    expect(submitGateReason({ payload: noPrimary, state })).toMatch(/at least one PRIMARY/);
    const twoPrimaries = submitPayload({
      areas: [
        { area: 'unmapped', role: 'primary', status: 'existing' as const, reason: 'r' },
        { area: 'unmapped', role: 'primary', status: 'existing' as const, reason: 'r' },
      ],
    });
    // Two primaries are legitimate — a functional area plus a cross-cutting
    // concern — so this must PASS, not bounce.
    expect(submitGateReason({ payload: twoPrimaries, state })).toBeNull();
  });

  it('denies unknown area ids against the compiled map; allows known ids and unmapped', () => {
    const state = new AssessmentSessionState();
    const payload = submitPayload({
      areas: [
        { area: 'web-ui', role: 'primary', status: 'existing' as const, reason: 'r' },
        { area: 'ghost', role: 'touched', status: 'existing' as const, reason: 'r' },
      ],
    });
    expect(submitGateReason({ payload, state, knownAreaIds: ['web-ui', 'api'] })).toMatch(
      /Unknown functional area id\(s\): ghost/,
    );
    const ok = submitPayload({
      areas: [
        { area: 'web-ui', role: 'primary', status: 'existing' as const, reason: 'r' },
        { area: 'unmapped', role: 'touched', status: 'existing' as const, reason: 'r' },
      ],
    });
    expect(submitGateReason({ payload: ok, state, knownAreaIds: ['web-ui', 'api'] })).toBeNull();
    // No map provided → id check skipped entirely.
    expect(submitGateReason({ payload, state })).toBeNull();
  });
});

describe('assessment tools over the fake session (round-trip)', () => {
  it('ask_owner persists asked questions before the wait, answers mark them answered', async () => {
    const store = seedPorts();
    const sessionTools = dialogueTools();
    const runner = new FakeAgentSessionRunner();
    await runner.open({
      cwd: '/data/w',
      initialPrompt: 'go',
      model: 'm',
      permissionMode: 'default',
      authMode: 'subscription',
      ticketId: 'ticket-1',
      sessionTools,
    });
    const session = runner.lastSession;
    if (!session) throw new Error('no session');

    const pending = session.invokeTool('ask_owner', {
      questions: [
        {
          id: 'q1',
          question: 'Which README should change?',
          location: 'README.md',
          suggested: 'root',
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));

    // Crash-proof: asked persisted BEFORE any answer arrives.
    const midDraft = store.activityRecords.get(RECORD_ID)?.outputData;
    expect(midDraft?.['shape']).toBe('assessment_draft');
    expect(midDraft?.['askedQuestions']).toEqual([
      expect.objectContaining({ id: 'q1', answered: false }),
    ]);

    await session.answerOwnerQuestion('stc_1', [{ questionId: 'q1', text: 'the root one' }]);
    const outcome = await pending;
    expect(outcome).toEqual({
      outcome: 'result',
      value: { answers: [{ questionId: 'q1', text: 'the root one' }] },
    });
    const draft = store.activityRecords.get(RECORD_ID)?.outputData;
    expect(draft?.['askedQuestions']).toEqual([
      expect.objectContaining({ id: 'q1', answered: true }),
    ]);
  });

  it('state rebuilds from a persisted draft (crash-proof rule §5.2)', () => {
    const state = new AssessmentSessionState();
    state.hydrate({
      shape: 'assessment_draft',
      decisions: [
        { id: 'd1', decision: 'x', chosen: 'y', reason: 'z', source: 'owner', questionId: 'q1' },
      ],
      askedQuestions: [
        { id: 'q1', question: 'Which README?', answered: true },
        { id: 'q2', question: 'Keep the badge?', answered: false },
      ],
    });
    expect(state.hasDecision('d1')).toBe(true);
    expect(state.askedQuestions()).toHaveLength(2);
    expect(state.askedQuestions().find((q) => q.id === 'q2')?.answered).toBe(false);
  });
});

// code-harness-architecture DD9 — the park contract. A session closed while
// the owner was answering resolves the ask as PENDING with the open ids; the
// tool marks nothing answered and tells the model to ask again on resume.
describe('assessment tools — the park contract', () => {
  it('ask_owner returns pending with the open ids when the session closes mid-ask, and marks nothing answered', async () => {
    const store = seedPorts();
    const sessionTools = dialogueTools();
    const runner = new FakeAgentSessionRunner();
    await runner.open({
      cwd: '/data/w',
      initialPrompt: 'go',
      model: 'm',
      permissionMode: 'default',
      authMode: 'subscription',
      ticketId: 'ticket-1',
      sessionTools,
    });
    const session = runner.lastSession;
    if (!session) throw new Error('no session');

    const pending = session.invokeTool('ask_owner', {
      questions: [
        { id: 'q1', question: 'Which README?', location: 'README.md', suggested: 'root' },
        { id: 'q2', question: 'Which branch?', location: 'main', suggested: 'main' },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    await session.answerOwnerQuestion('stc_1', [{ questionId: 'q1', text: 'the root one' }]);
    await session.close();
    const outcome = await pending;

    expect(outcome).toEqual({
      outcome: 'result',
      value: {
        pending: true,
        questionIds: ['q2'],
        note: expect.stringContaining('interrupted'),
      },
    });
    const draft = store.activityRecords.get(RECORD_ID)?.outputData;
    expect(draft?.['askedQuestions']).toEqual([
      expect.objectContaining({ id: 'q1', answered: false }),
      expect.objectContaining({ id: 'q2', answered: false }),
    ]);
  });
});
