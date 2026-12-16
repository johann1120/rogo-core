// The person decides the shape; the analyst only suggests it
// (_plans/intake-reruns-and-ask-about-intake.md, Phase 3):
//
//   3.1 `D-shape` is read from the decisions (owner or carried); `record_decision` refuses it
//   3.2 the gate holds the verdict to it: owner `one` refuses needs_epic and takes one proceed;
//       owner `epic` the reverse; no owner shape, nothing changes; a stale analyst record refused
//   3.3 the prompt says it is binding — only when there is one
//   3.5 `record_owner_shape` takes the owner's words, word for word, and keeps the revision

import type { SessionEventBody } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { gateFor } from '../../../src/change-requests/core/cr-intake/gate/index.js';
import { intakeKind } from '../../../src/change-requests/core/cr-intake/kinds/registry.js';
import { nullProposal } from '../../../src/change-requests/core/cr-intake/null-proposals.js';
import { FakeIntakeStore } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import {
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { buildIntakePrompt } from '../../../src/change-requests/core/cr-intake/prompt.js';
import {
  ownerShapeOf,
  SHAPE_DECISION_ID,
  shapeIsStale,
} from '../../../src/change-requests/core/cr-intake/shape.js';
import {
  buildIntakeTools,
  CONSUMED_REVISION_PARAMETER,
  RECORD_DECISION,
  RECORD_OWNER_SHAPE,
} from '../../../src/change-requests/core/cr-intake/tools.js';
import type { Intake } from '../../../src/change-requests/core/cr-intake/types.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { gateContext, LEDGERLY, workItemOf } from '../../_helpers/cr-intake.js';

const request = workItemOf('request');
const proceedOne = nullProposal('one_cr', request);
const needsEpicTwo = nullProposal('needs_epic', request);

const rulesOf = (proposal: typeof proceedOne, over: Parameters<typeof gateContext>[1] = {}) =>
  gateFor('request')(proposal, gateContext(request, over)).map((f) => f.rule);

function row(id: string, chosen: string, source: 'owner' | 'carried' | 'default') {
  return { id, chosen, source };
}

function promptWith(ownerShape?: 'one' | 'epic') {
  const workItem = workItemOf('request', {
    otherRepositories: [{ id: 'r-other', name: 'ledgerly-admin', projectId: 'p-1' }],
  });
  return buildIntakePrompt({
    base: 'BASE',
    kindSection: intakeKind('request').promptSection(workItem, ownerShape),
    workItem,
    doneWhen: workItem.doneWhen,
    checkouts: [],
    carried: [],
    existing: [],
    similarWorkItems: [],
    similarChangeRequests: [],
    epicPlan: null,
    ...(ownerShape !== undefined && { ownerShape: { shape: ownerShape, source: 'owner' } }),
  });
}

describe('3.1 the shape decision', () => {
  it('is D-shape, owner or carried, one or epic', () => {
    expect(ownerShapeOf([row('D1', 'one', 'owner')])).toBeUndefined();
    expect(ownerShapeOf([row(SHAPE_DECISION_ID, 'one', 'owner')])).toBe('one');
    expect(ownerShapeOf([row(SHAPE_DECISION_ID, 'epic', 'carried')])).toBe('epic');
    expect(ownerShapeOf([row(SHAPE_DECISION_ID, 'one', 'default')])).toBeUndefined();
    expect(ownerShapeOf([row(SHAPE_DECISION_ID, 'two', 'owner')])).toBeUndefined();
  });

  it('is stale only when the analyst recorded it and the owner wrote again', () => {
    expect(shapeIsStale({ source: 'owner', basedOnRevision: 2 }, 2)).toBe(false);
    expect(shapeIsStale({ source: 'owner', basedOnRevision: 2 }, 3)).toBe(true);
    // The person's own act, and a carried one, never go stale.
    expect(shapeIsStale({ source: 'owner', basedOnRevision: null }, 9)).toBe(false);
    expect(shapeIsStale({ source: 'carried', basedOnRevision: 1 }, 9)).toBe(false);
  });
});

describe('3.2 the gate holds the analyst to the owner’s shape', () => {
  it('owner one: a needs_epic verdict is refused, naming the repositories; one proceed passes', () => {
    const findings = gateFor('request')(needsEpicTwo, gateContext(request, { ownerShape: 'one' }));
    const refused = findings.find((f) => f.rule === 'owner_shape_one');
    expect(refused?.message).toContain('The owner decided one change request (D-shape)');
    expect(refused?.message).toContain(LEDGERLY);
    expect(rulesOf(proceedOne, { ownerShape: 'one' })).toEqual([]);
  });

  it('owner epic: a proceed verdict is refused; needs_epic passes', () => {
    expect(rulesOf(proceedOne, { ownerShape: 'epic' })).toEqual(['owner_shape_epic']);
    expect(rulesOf(needsEpicTwo, { ownerShape: 'epic' })).not.toContain('owner_shape_epic');
  });

  it('no owner shape: the findings are as before', () => {
    expect(rulesOf(proceedOne)).toEqual([]);
    expect(rulesOf(needsEpicTwo)).not.toContain('owner_shape_one');
  });

  it("an analyst's record the owner wrote after is refused until recorded again", () => {
    expect(rulesOf(proceedOne, { ownerShape: 'one', ownerShapeStale: true })).toEqual([
      'owner_shape_stale',
    ]);
  });

  it("an Epic's intake takes as many as its plan needs: the shape adds nothing", () => {
    const epic = workItemOf('epic');
    const plan = nullProposal('epic_two_crs', epic);
    const rules = gateFor('epic')(plan, gateContext(epic, { ownerShape: 'one' })).map(
      (f) => f.rule,
    );
    expect(rules).not.toContain('owner_shape_one');
  });
});

describe('3.3 the prompt', () => {
  it('with no owner shape, no section, one change request and never needs_epic', () => {
    const { system, first } = promptWith();
    expect(first).not.toContain('The shape is the owner’s');
    expect(system).toContain('It is always one change request: answer proceed, never needs_epic');
    expect(first).toContain("The change request goes in one of the work item's own repositories");
  });

  it('owner one: binding, the verdict a suggestion, the other repositories not for it', () => {
    const { system, first } = promptWith('one');
    expect(first).toContain('## The shape is the owner’s');
    expect(first).toContain('The owner decided one change request (`D-shape`)');
    expect(first).toContain('Your verdict on the shape is a suggestion');
    expect(first).toContain('A needs_epic verdict is refused.');
    expect(first).not.toContain('needs to become an Epic (`needs_epic`)');
    expect(system).toContain('A needs_epic verdict is only a suggestion and they overruled it');
  });

  it('owner epic: needs_epic is the answer', () => {
    const { first } = promptWith('epic');
    expect(first).toContain('The owner decided an Epic');
    expect(first).toContain('A proceed verdict is refused.');
  });
});

describe('3.5 the analyst records the owner’s shape from their words', () => {
  let store: FakeIntakeStore;
  let intake: Intake;

  beforeEach(async () => {
    store = new FakeIntakeStore();
    registerIntakeStore(store);
    intake = await store.create({
      customerId: 'c-1',
      workItemId: 'w-1',
      workItemRef: 'RQ-1',
      kind: 'request',
      doneWhen: [],
      workItemVersion: new Date(),
      workItemDigest: 'd',
      pinned: {},
      mode: 'headless',
      createdBy: 'ada',
    });
  });

  afterEach(() => {
    resetIntakeStore();
  });

  const tools = (stepParameters: Record<string, unknown> = {}) => {
    const built = buildIntakeTools({
      owner: featureOwner('cr-intake', intake.id, intake.customerId),
      workspace: { cwd: '/tmp', readOnlyDirs: [] },
      mergeDraft: () => Promise.resolve(),
      priorOutputs: {},
      stepParameters,
    });
    const byName = (name: string): SessionToolDefinition => {
      const tool = built.sessionTools.tools.find((t) => t.name === name);
      if (tool === undefined) throw new Error(`${name} missing`);
      return tool;
    };
    const emitted: SessionEventBody[] = [];
    const ctx = {
      callId: 'call-1',
      emitEvent: (event: SessionEventBody) => {
        emitted.push(event);
      },
    } as unknown as SessionToolContext;
    return { byName, ctx, emitted };
  };

  it('quoted word for word from a message: D-shape as the owner’s, with the revision read', async () => {
    await store.addComment(intake.id, {
      anchor: 'message',
      text: 'Please keep it as one   change request, it is small.',
      by: 'ada',
    });
    const { byName, ctx, emitted } = tools({ [CONSUMED_REVISION_PARAMETER]: 1 });
    const result = await byName(RECORD_OWNER_SHAPE).handler(
      { shape: 'one', quote: 'keep it as one change request' },
      ctx,
    );
    expect(result).toMatchObject({ recorded: SHAPE_DECISION_ID, shape: 'one' });
    const [decision] = await store.decisions(intake.id);
    expect(decision).toMatchObject({
      id: SHAPE_DECISION_ID,
      chosen: 'one',
      source: 'owner',
      basedOnRevision: 1,
    });
    expect(emitted.map((e) => e.kind)).toEqual(['decision.recorded']);
  });

  it('words the owner never wrote are refused, and nothing is recorded', async () => {
    await store.addComment(intake.id, { anchor: 'message', text: 'Looks fine.', by: 'ada' });
    const { byName, ctx } = tools();
    await expect(
      byName(RECORD_OWNER_SHAPE).handler({ shape: 'one', quote: 'keep it as one' }, ctx),
    ).rejects.toThrow(/is not in anything the owner wrote/);
    expect(await store.decisions(intake.id)).toEqual([]);
  });

  it('record_decision never writes D-shape', async () => {
    const { byName, ctx } = tools();
    await expect(
      byName(RECORD_DECISION).handler(
        {
          decisions: [
            {
              id: SHAPE_DECISION_ID,
              decision: 'Shape',
              chosen: 'one',
              reason: 'the owner said so',
              source: 'owner',
            },
          ],
        },
        ctx,
      ),
    ).rejects.toThrow(/record_owner_shape/);
    expect(await store.decisions(intake.id)).toEqual([]);
  });

  it('an answer in the owner’s own words counts as their write', async () => {
    await store.upsertQuestions(intake.id, [
      {
        id: 'Q1',
        batch: 1,
        question: 'One or several?',
        why: 'the shape',
        affects: ['understood'],
        options: [{ id: 'a', label: 'One', detail: 'one CR' }],
      },
    ]);
    await store.answer(
      intake.id,
      [{ questionId: 'Q1', answer: { text: 'Make it an Epic.' } }],
      'ada',
    );
    const { byName, ctx } = tools();
    await byName(RECORD_OWNER_SHAPE).handler({ shape: 'epic', quote: 'Make it an Epic' }, ctx);
    expect(ownerShapeOf(await store.decisions(intake.id))).toBe('epic');
  });
});
