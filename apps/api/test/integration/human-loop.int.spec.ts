// Phase 9b — the human-loop agent is NOTIFY-ONLY: it ensures an inbox ticket
// exists, fires the notification + cr.human.requested event, and returns
// success fast. It no longer blocks or carries the verdict — the workflow
// awaits the verdict signal (tested at the workflow/e2e level).

// Widen the typed ActivityOutput union to a Record for key-level asserts.
const rec = (o: unknown): Record<string, unknown> => (o ?? {}) as Record<string, unknown>;

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import type {
  InteractiveTicketRow,
  TicketKind,
} from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../src/change-requests/core/activities/solution-design/tools.js';
import {
  getDeliverableSpec,
  INSTRUCTIONS_MD,
  RESULT_JSON,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { getStructuredContract } from '../../src/change-requests/core/structured-contract/index.js';
import { runHumanLoop } from '../../src/change-requests/infrastructure/agents/execution/human-loop.js';
import { getNotificationService } from '../../src/platform/core/ports/NotificationService.port.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const config: AgentConfig = {
  id: '00000000-0000-4000-8000-000000000031',
  name: 'human',
  type: 'human',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

function context(activityType: string, outputShape: string): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 'demo',
    changeRequestSlug: 'demo',
    changeRequestBranch: 'feature/cr-7-demo',
    repositoryId: 'repo-1',
    repositoryName: 'r',
    worktreePath: '/data/rogo/repos/repo-1/worktrees/cr-cr-1',
    crDocsDir: '/data/rogo/repos/repo-1/worktrees/cr-cr-1/_docs',
    activityRole: outputShape === 'review_decision' ? 'reviewer' : 'designer',
    activityOutputShape: outputShape,
    structuredContract: null,
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
  };
}

function notify(activityType: string, outputShape: string, kind: TicketKind) {
  return runHumanLoop(context(activityType, outputShape), kind);
}

function firstTicket(harness: TestHarness): InteractiveTicketRow {
  const t = [...harness.store.interactiveTickets.values()][0];
  if (!t) throw new Error('expected at least one ticket');
  return t;
}

describe('runHumanLoop — notify-only (Phase 9b)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('opens a pending ticket + notification + cr.human.requested and returns waiting fast', async () => {
    const result = await notify('cr_reviewer', 'review_decision', 'human');

    expect(result.status).toBe('waiting');
    expect(rec(result.outputData)['shape']).toBe('human_task');
    expect(rec(result.outputData)['waitingFor']).toBe('cr_reviewer');
    expect(harness.store.interactiveTickets.size).toBe(1);
    expect(firstTicket(harness).status).toBe('pending');
    expect(harness.store.notifications.size).toBe(1);
    expect(harness.store.publishedEvents.some((e) => e.type === 'cr.human.requested')).toBe(true);
  });

  it('is idempotent — a live ticket for the slot is not duplicated on re-run/replay', async () => {
    await notify('cr_reviewer', 'review_decision', 'human');
    const second = await notify('cr_reviewer', 'review_decision', 'human');
    expect(second.status).toBe('waiting');
    expect(harness.store.interactiveTickets.size).toBe(1);
    expect(harness.store.notifications.size).toBe(1);
  });

  // A phase-level human review (code_review_l1 on a person; formerly phase-human-review.e2e): the
  // ticket, the slot the workflow waits on and the cr.human.requested event all carry the phase,
  // and a CR-level wait for the same type and step is another slot.
  it('a step inside a phase opens a phase-scoped ticket, slot and event', async () => {
    const phase = {
      phaseId: 'phase-1',
      phaseNumber: 1,
      totalPhases: 1,
      description: 'd',
      files: [],
      steps: [],
    };
    const result = await runHumanLoop(
      { ...context('code_review_l1', 'review_decision'), phase },
      'human',
    );

    expect(result.status).toBe('waiting');
    const ticket = firstTicket(harness);
    expect(ticket).toMatchObject({
      phaseId: 'phase-1',
      activityType: 'code_review_l1',
      changeRequestId: 'cr-1',
      status: 'pending',
    });
    expect(result.waiting).toEqual({
      ticketId: ticket.id,
      slot: {
        changeRequestId: 'cr-1',
        phaseId: 'phase-1',
        activityType: 'code_review_l1',
        stepKey: 'step-1/cycle-1',
      },
    });
    const requested = harness.store.publishedEvents.find((e) => e.type === 'cr.human.requested');
    expect(requested?.phaseId).toBe('phase-1');
    expect(requested?.data['phaseId']).toBe('phase-1');

    // The CR-level slot of the same type and step is not the phase's: a ticket of its own.
    await notify('code_review_l1', 'review_decision', 'human');
    expect(harness.store.interactiveTickets.size).toBe(2);
    expect([...harness.store.interactiveTickets.values()].map((t) => t.phaseId)).toEqual([
      'phase-1',
      null,
    ]);
  });

  it('interactive ticket precomputes a promptSeed; human ticket does not', async () => {
    await notify('solution_architect', 'document', 'auto_session');
    expect(firstTicket(harness).promptSeed).not.toBeNull();

    await runHumanLoop({ ...context('release_planner', 'plan'), changeRequestId: 'cr-2' }, 'human');
    const human = [...harness.store.interactiveTickets.values()].find(
      (t) => t.changeRequestId === 'cr-2',
    );
    expect(human?.promptSeed).toBeNull();
  });

  it('notifications are addressed to the dev-bypass recipient', async () => {
    await notify('cr_reviewer', 'review_decision', 'human');
    const inbox = await getNotificationService().listForUser('dev-bypass-user');
    expect(inbox.length).toBe(1);
    expect(inbox[0]?.type).toBe('human_input_needed');
  });
});

// vscode-producer-steps Phase 1 — every repo gets the brief, GitHub or not.
// Provisioning used to bail out entirely unless the repo lived on
// github.com, so the local `file://` rig — the target of every automated
// test — got no `instructions.md` at all and the whole flow was untestable.
// It is never a commit or a push now (_plans/cr-lands-as-one-commit.md 1.1):
// the brief is in Rogo's store and the worktree's step folder.
describe('provisioning the brief (vscode-producer-steps Phase 1)', () => {
  let harness: TestHarness;
  const worktreePath = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-cr-1`;

  function briefed(activityType: string, contract: string | null): AgentContext {
    return {
      ...context(activityType, 'document'),
      repositoryId: TEST_IDS.repositoryId,
      worktreePath,
      structuredContract: contract,
    };
  }

  // The brief as Rogo's store holds it; the worktree carries the same bytes, and nothing of it is
  // committed.
  async function writtenInstructions(): Promise<string | null> {
    const rel = stepFileRel(7, 'demo', 'step-1/cycle-1', INSTRUCTIONS_MD);
    const stored = await getProducedDocumentRepository().latest('cr-1', rel);
    const git = getGitService() as FakeGitService;
    expect(git.worktreeFile(worktreePath, rel)).toBe(stored?.content ?? null);
    expect(await git.readCommittedFile(worktreePath, rel)).toBeNull();
    return stored?.content ?? null;
  }

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('writes instructions.md on a non-GitHub repo, and does not push', async () => {
    await runHumanLoop(briefed('solution_architect', null), 'auto_session');

    expect(await writtenInstructions()).toContain('# Rogo activity: solution_architect');
    expect([...harness.store.pushedBranches]).toEqual([]);
  });

  // A claude.ai session used to clone the brief from GitHub, so a GitHub repo got the CR branch
  // pushed. The brief is never on the branch now: nothing is pushed for it, GitHub or not.
  it('writes the same brief on a GitHub repo, and pushes nothing for it either', async () => {
    const repo = harness.store.repositories.get(TEST_IDS.repositoryId);
    if (!repo) throw new Error('seeded repository missing');
    repo.repoUrl = 'https://github.com/acme/widgets.git';

    await runHumanLoop(briefed('solution_architect', null), 'auto_session');

    expect(await writtenInstructions()).toContain('# Rogo activity: solution_architect');
    expect([...harness.store.pushedBranches]).toEqual([]);
  });

  // The structured brief IS the delivery contract: the exact path, the fact
  // that the file is the submit payload, and the schema the reconciler will
  // hold it to. A human producer in VS Code has nothing else to go on.
  it('renders the structured brief for solution_design@1 — path, payload, schema', async () => {
    await runHumanLoop(briefed('solution_architect', SOLUTION_DESIGN_CONTRACT_ID), 'auto_session');

    const text = await writtenInstructions();
    expect(text).not.toBeNull();
    const resultPath = stepFileRel(7, 'demo', 'step-1/cycle-1', RESULT_JSON);
    expect(text).toContain(resultPath);
    expect(text).toContain(getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID).submitTool);
    expect(text).toContain('## Output schema');
    expect(text).toContain('"$schema"');
    // The delivery steps: written in place, in two moves so half a file is never read
    // (_plans/cr-lands-as-one-commit.md D6) — no stage, no commit, no push.
    expect(text).toContain(`mv ${resultPath}.tmp ${resultPath}`);
    expect(text).not.toContain(`git add ${resultPath}`);
    expect(text).not.toContain('git push');
    // …and never `result.md`, which is a prose step's deliverable.
    expect(text).not.toContain(`/${RESULT_MD}`);
    // Phase 2 — the schema block is in FILE mode here. "Exactly one tool
    // call" contradicts the line above it, and the reader has no tool.
    expect(text).not.toContain('tool call');
  });

  // An interactive step is worked WITH a person, and the delivered file is the
  // done-event — there is no undo. So the brief has to gate the delivery on
  // the operator saying go, or a harness that runs out of things to do hands
  // it over and the step is over before they saw it.
  it('gates the delivery on the operator, above and at the hand-over block', async () => {
    await runHumanLoop(briefed('solution_architect', null), 'user_session');

    const text = await writtenInstructions();
    expect(text).toContain('Never conclude this activity on your own');
    expect(text).toContain('ask them outright whether to deliver it');
    // The gate is restated over the commands themselves, not only at the top.
    const deliver = (text ?? '').slice((text ?? '').indexOf('## Last step only'));
    expect(deliver).toContain('only once the operator has said to deliver');
    expect(deliver.indexOf('mv ')).toBeGreaterThan(-1);
    expect(deliver.indexOf('until the operator has answered yes')).toBeLessThan(
      deliver.indexOf('mv '),
    );
  });

  // The notification is how a person learns the step is theirs, and it names
  // exactly one place to pick it up — the kind decides which. `rogo-launch` is
  // the old CLI route and names a command nobody has.
  it('sends a user-session developer to their editor and the brief', async () => {
    await runHumanLoop(briefed('solution_architect', SOLUTION_DESIGN_CONTRACT_ID), 'user_session');

    const inbox = await getNotificationService().listForUser('dev-bypass-user');
    expect(inbox.length).toBe(1);
    const message = inbox[0]?.message ?? '';
    expect(message).not.toContain('rogo-launch');
    expect(message).toContain('own editor');
    expect(message).toContain(INSTRUCTIONS_MD);
    expect(message).toContain('/rogo-verdict');
  });

  it('sends an auto-session owner to the session Rogo already started', async () => {
    await runHumanLoop(briefed('solution_architect', SOLUTION_DESIGN_CONTRACT_ID), 'auto_session');

    const inbox = await getNotificationService().listForUser('dev-bypass-user');
    const message = inbox[0]?.message ?? '';
    expect(message).toContain('in Rogo');
    expect(message).not.toContain('VS Code');
  });
});

// review-gate-robustness Phase 1 — a person's step can run again at the same
// step key (Resume after a gate parked on an abandoned review). The folder
// still holds the earlier ticket's answer: left there, the person would take it
// for this ticket's. It moves to `superseded/<n>/` in Rogo's store and the
// worktree — never a commit (_plans/cr-lands-as-one-commit.md 1.1); its old
// path keeps an empty revision, a removal.
function stepFile(file: string): string {
  return stepFileRel(7, 'demo', 'step-1/cycle-1', file);
}

// What Rogo's store holds now at a path of the step folder.
async function stored(file: string): Promise<string | null> {
  return (await getProducedDocumentRepository().latest('cr-1', stepFile(file)))?.content ?? null;
}

describe('a fresh ticket supersedes the answer an earlier one left', () => {
  const worktreePath = `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-cr-1`;
  const { resultFile } = getDeliverableSpec('cr_reviewer');

  function reviewer(): AgentContext {
    return {
      ...context('cr_reviewer', 'review_decision'),
      repositoryId: TEST_IDS.repositoryId,
      worktreePath,
    };
  }

  // An earlier ticket's delivery: its attempt's revision in the store and its worktree copy.
  async function deliverInStep(file: string, content: string): Promise<void> {
    await getCrDocumentRetention().write({
      changeRequestId: 'cr-1',
      activityRecordId: 'record-0',
      worktreePath,
      path: stepFile(file),
      content,
    });
  }
  const nothingCommitted = (): void => {
    expect([...harness.store.worktrees.values()].flatMap((worktree) => worktree.commits)).toEqual(
      [],
    );
  };

  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('moves an earlier end marker to superseded/1/, committing nothing', async () => {
    await deliverInStep('abandoned.md', 'STATUS: abandoned\n');

    await runHumanLoop(reviewer(), 'human');

    // Its old path is removed (an empty revision), its copy kept under superseded/1/.
    expect(await stored('abandoned.md')).toBe('');
    expect(await stored('superseded/1/abandoned.md')).toContain('abandoned');
    const git = getGitService() as FakeGitService;
    expect(git.worktreeFile(worktreePath, stepFile('superseded/1/abandoned.md'))).toContain(
      'abandoned',
    );
    // And it leaves the worktree: the person never sees it as this ticket's answer.
    expect(git.worktreeFile(worktreePath, stepFile('abandoned.md'))).toBeNull();
    nothingCommitted();
  });

  it('numbers each supersede, and moves a result as well as a marker', async () => {
    await deliverInStep('abandoned.md', 'STATUS: abandoned\n');
    await runHumanLoop(reviewer(), 'human');
    // The first ticket was answered; the workflow asks again.
    for (const t of harness.store.interactiveTickets.values()) {
      harness.store.interactiveTickets.set(t.id, { ...t, status: 'resolved' });
    }
    await deliverInStep(resultFile, '{"decision":"rejected"}\n');

    await runHumanLoop(reviewer(), 'human');

    expect(await stored(resultFile)).toBe('');
    expect(await stored('superseded/1/abandoned.md')).toContain('abandoned');
    expect(await stored(`superseded/2/${resultFile}`)).toContain('rejected');
    nothingCommitted();
  });

  it('leaves a folder with no answer alone', async () => {
    await deliverInStep('notes.md', 'working notes\n');

    await runHumanLoop(reviewer(), 'human');

    const held = await getProducedDocumentRepository().underPath('cr-1', stepFile(''));
    expect(held.some((document) => document.path.includes('superseded'))).toBe(false);
    expect(await stored('notes.md')).toBe('working notes\n');
    nothingCommitted();
  });
});
