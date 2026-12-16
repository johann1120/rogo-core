// One merge, every path (obligation-list-review-and-scoped-revision 3.2, 3.9): a doer's revise
// envelope is merged onto the gate context's base wherever a submission comes from — the submit
// tool, the Null host, the finalize host, a person's file-mode `result.json` through the
// finalizer — and the whole payload is stored. One spec per path, over the hermetic design gate
// of `_revise-fixture.ts` (the canned full design delivered in cycle 1, its review's failed list
// on the cycle-2 run's record); plus the stale base refused and a whole payload passed through.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerActivityCatalog,
  resetActivityCatalog,
} from '../../../src/change-requests/core/ports/ActivityCatalog.port.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  registerReviewFollowUps,
  resetReviewFollowUps,
} from '../../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import { finalizeContractOutput } from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import {
  createFinalizeHost,
  createNullHost,
  outputSchemaSection,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { CARRIED_ANSWERS_KEY } from '../../../src/change-requests/core/structured-contract/revise-carry.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityCatalog } from '../../../src/shared/core/ports/__fakes__/FakeActivityCatalog.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { FakeReviewFollowUps } from '../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import { TestStepComments } from '../../_helpers/store-records.js';
import {
  BASE,
  baseRef,
  CR,
  FAILED_ID,
  type ReviseWorld,
  RUN,
  RUN_STEP,
  reviseDesignContract,
  reviseEngine,
  reviseWorld,
  runContext,
} from './_revise-fixture.js';

const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    // Nothing here reads the events.
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
};

const GOALS_EDIT = (world: ReviseWorld) => ({
  op: 'replace' as const,
  part: 'goals',
  value: [...(world.base['goals'] as string[]), 'Name the entry point callers use.'],
});

const ROLE = 'designer' as const;

let world: ReviseWorld;

beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
  world = await reviseWorld();
});

afterEach(() => {
  world.cleanup();
  resetDecisionMemory();
  resetCoChangeIndex();
});

const byName = (a: string, b: string): number => a.localeCompare(b);

// The parts two designs differ in.
function changed(a: unknown, b: unknown): string[] {
  return solutionDesignProtocol.whatChanged(a as SubmitDesignInput, b as SubmitDesignInput);
}

// The carry the run's record was stamped with.
function carriedOf(): unknown {
  const output = world.store.activityRecords.get(RUN)?.outputData ?? {};
  return Object.getOwnPropertyDescriptor(output, CARRIED_ANSWERS_KEY)?.value as unknown;
}

// The stored payload of the run's record.
function stored(): Record<string, unknown> {
  const output = world.store.activityRecords.get(RUN)?.outputData ?? {};
  return output['payload'] as Record<string, unknown>;
}

// The revise run's gated submit tool and its draft, as the engine prepares them.
async function submitTool() {
  const contract = await reviseDesignContract();
  const prepared = await reviseEngine(world).prepare(
    { contract, activityRole: ROLE },
    createNullHost('full'),
    runContext(world),
  );
  const tool = prepared.session.sessionTools.tools.find(
    (candidate) => candidate.name === contract.submitTool,
  );
  if (tool === undefined) throw new Error('no submit tool');
  return { tool, state: prepared.session.state };
}
describe('the submit tool', () => {
  it('merges the envelope before the parse: the draft holds the whole design, one part changed', async () => {
    const { tool, state } = await submitTool();
    await tool.handler(
      {
        base: baseRef(world),
        edits: [GOALS_EDIT(world)],
        fixes: [{ part: 'goals', entries: [FAILED_ID], reason: 'The goals name the entry point.' }],
      },
      TOOL_CTX,
    );
    const submitted = state.submitted();
    expect(changed(world.base, submitted).toSorted(byName)).toEqual(['fixes', 'goals']);
    expect((submitted as Record<string, unknown>)['goals']).toContain(
      'Name the entry point callers use.',
    );
  });

  it('a repeat submit merges onto the same base, never onto the draft', async () => {
    const { tool, state } = await submitTool();
    await tool.handler(
      {
        base: baseRef(world),
        edits: [GOALS_EDIT(world)],
        fixes: [{ part: 'goals', entries: [FAILED_ID], reason: 'The goals name the entry point.' }],
      },
      TOOL_CTX,
    );
    const nonGoals = [...(world.base['nonGoals'] as string[]), 'No new operation.'];
    await tool.handler(
      {
        base: baseRef(world),
        edits: [{ op: 'replace', part: 'nonGoals', value: nonGoals }],
        fixes: [{ part: 'nonGoals', entries: [FAILED_ID], reason: 'Scoped out explicitly.' }],
      },
      TOOL_CTX,
    );
    // The first submit's goals edit is gone: the second was merged onto the base.
    expect(changed(world.base, state.submitted()).toSorted(byName)).toEqual(['fixes', 'nonGoals']);
  });

  it('refuses a stale base, naming the base to send', async () => {
    const { tool, state } = await submitTool();
    await expect(
      tool.handler(
        { base: { recordId: BASE, digest: 'not-the-digest' }, edits: [GOALS_EDIT(world)] },
        TOOL_CTX,
      ),
    ).rejects.toThrow(/stale/u);
    expect(state.submitted()).toBeUndefined();
    expect(state.rejections().at(-1)?.codes).toEqual(['revise_stale_base']);
  });

  it('refuses an edit that names no part', async () => {
    const { tool } = await submitTool();
    await expect(
      tool.handler(
        { base: baseRef(world), edits: [{ op: 'delete', part: 'component P9' }] },
        TOOL_CTX,
      ),
    ).rejects.toThrow(/no `component P9`/u);
  });

  it('passes a whole payload through unchanged', async () => {
    const { tool, state } = await submitTool();
    await tool.handler(world.base, TOOL_CTX);
    expect(changed(world.base, state.submitted())).toEqual([]);
  });
});

describe('the Null host', () => {
  it('edits only the part the failed list names, and stores the whole design', async () => {
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: ROLE },
      createNullHost('dispute'),
      runContext(world),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    expect(changed(world.base, stored()).toSorted(byName)).toEqual(['fixes', 'goals']);
    // The answers carried from the base, and the base they came from.
    expect(carriedOf()).toMatchObject({
      from: BASE,
    });
  });

  it('is not a revise without a failed list on the run: the canned design whole', async () => {
    world.cleanup();
    world = await reviseWorld({ failedList: [] });
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: ROLE },
      createNullHost('dispute'),
      runContext(world),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    expect(changed(world.base, stored())).toEqual([]);
    expect(carriedOf()).toBeUndefined();
  });
});

describe('the finalize host', () => {
  it("merges a committed envelope onto the base: a narrative sub-part edited, the rest the base's", async () => {
    world.cleanup();
    world = await reviseWorld({
      narrative:
        'Lead paragraph.\n\n### Entry point\n\nThe entry point dispatches.\n\n### Errors\n\nErrors propagate.',
    });
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: ROLE },
      createFinalizeHost({
        base: baseRef(world),
        edits: [
          {
            op: 'replace',
            part: 'narrative errors',
            value: 'Errors propagate to the caller as a typed error.',
          },
        ],
        fixes: [
          {
            part: 'narrative errors',
            entries: [FAILED_ID],
            reason: 'The error path names its caller.',
          },
        ],
      }),
      runContext(world),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    const payload = stored();
    expect(changed(world.base, payload).toSorted(byName)).toEqual(['fixes', 'narrative errors']);
    expect((payload['approach'] as { narrative: string }).narrative).toBe(
      'Lead paragraph.\n\n### Entry point\n\nThe entry point dispatches.\n\n### Errors\n\nErrors propagate to the caller as a typed error.',
    );
  });

  it('refuses a committed envelope on a stale base', async () => {
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: ROLE },
      createFinalizeHost({ base: { recordId: 'record-other', digest: world.digest }, edits: [] }),
      runContext(world),
    );
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.message).toMatch(/stale/u);
  });

  it('passes a committed whole design through unchanged', async () => {
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: ROLE },
      createFinalizeHost(world.base),
      runContext(world),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    expect(changed(world.base, stored())).toEqual([]);
  });
});

describe("file mode: a person's result.json", () => {
  it('the brief shows the envelope, and the whole design as the shape of each part', async () => {
    const section = outputSchemaSection(await reviseDesignContract(), 'file');
    expect(section).toContain('"edits"');
    expect(section).toContain('"base"');
    expect(section).toContain('The whole payload — the shape of each part');
    expect(section).toContain('"highLevel"');
  });

  it("a person's envelope is merged like an agent's", async () => {
    const contract = await reviseDesignContract();
    const outcome = await reviseEngine(world).runActivity(
      { contract, activityRole: ROLE },
      createFinalizeHost({ base: baseRef(world), edits: [GOALS_EDIT(world)] }),
      runContext(world, { submittedBy: 'person', agentId: null }),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    expect(changed(world.base, stored())).toEqual(['goals']);
  });
});

// The resolved ticket of the cycle-2 run, a person's own session.
function ticket(): InteractiveTicketRow {
  return {
    id: 'ticket-1',
    changeRequestId: CR,
    phaseId: null,
    activityType: 'solution_architect',
    activityRecordId: RUN,
    kind: 'user_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'cr',
    repositoryId: 'repo-1',
    worktreePath: world.worktree,
    branch: 'feature/cr-1-cr',
    promptSeed: null,
    priorComments: [],
    stepKey: RUN_STEP,
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}
describe('result.json through the finalizer (`finalizeContractOutput`)', () => {
  beforeEach(async () => {
    const persister = new FakeArtifactPersister(world.store);
    registerArtifactPersister(persister);
    registerStepCommentService(new TestStepComments(world.store));
    registerAuditEmitter(new FakeAuditEmitter());
    registerActivityCatalog(new FakeActivityCatalog(world.store));
    const changeRequests = new FakeChangeRequestService(world.store);
    registerChangeRequestService(changeRequests);
    const recorded = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
    await changeRequests.recordDefinition(CR, { ...recorded, hash: hashDefinitions(recorded) });
    registerActivityRecordRepository(new FakeActivityRecordRepository(world.store));
    registerReviewFollowUps(new FakeReviewFollowUps());
    const reader = new FakePriorOutputReader();
    for (const [type, output] of Object.entries(world.priorOutputs)) reader.set(CR, type, output);
    registerPriorOutputReader(reader);
    const definition = activityTypeDefinition('solution_architect');
    world.store.activities.set('solution_architect', {
      activityType: 'solution_architect',
      displayName: 'Solution Architect',
      description: null,
      mode: 'interactive',
      role: 'designer',
      outputShape: 'structured',
      contextRequirements: (definition?.contextRequirements ?? []) as unknown as Record<
        string,
        unknown
      >,
      structuredContract: 'solution_design@1',
      promptTemplatePath: null,
      sortOrder: 1,
      isActive: true,
      createdAt: new Date(),
    });
    world.store.changeRequests.set(CR, { id: CR, title: 'CR' } as never);
  });

  afterEach(() => {
    resetArtifactPersister();
    resetStepCommentService();
    resetAuditEmitter();
    resetActivityCatalog();
    resetChangeRequestService();
    resetActivityRecordRepository();
    resetReviewFollowUps();
    resetPriorOutputReader();
  });

  it("merges a committed envelope onto the run's base and stores the whole design", async () => {
    const output = await finalizeContractOutput(ticket(), {
      base: baseRef(world),
      edits: [GOALS_EDIT(world)],
    });
    expect(output?.contractId).toBe('solution_design@1');
    expect(changed(world.base, output?.payload).toSorted(byName)).toEqual(['goals']);
  });
});
