// `next_to_run` (_plans/dispatcher-keeps-work-moving.md, Phase 2): every held change request, what
// holds it (2.3), the act that moves it by state (2.2), the redo's authorization by stage (2.5), the
// judge's targets through `currencyOf` (2.4), one code path for read and act and one lock owner
// (2.6), and the history read before every decision (2.7).

import { beforeEach, describe, expect, it } from 'vitest';
import { judgementKeyOf } from '../../../src/dispatch/core/design-currency/landed.js';
import { redoStageOf } from '../../../src/dispatch/core/design-currency/stage.js';
import type {
  DispatchChangeRequest,
  DispatchFacts,
} from '../../../src/dispatch/core/facts/facts.js';
import { basisOf } from '../../../src/dispatch/core/facts/facts.js';
import { NextToRunService } from '../../../src/dispatch/core/NextToRunService.js';
import { nextToRunDecisions, rootOf } from '../../../src/dispatch/core/next-to-run.js';
import { FakeActionHistory } from '../../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import { FakeDispatchStore } from '../../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import type {
  StoredJudgement,
  StoredVerdict,
} from '../../../src/dispatch/core/ports/DispatchStore.port.js';
import type { Held } from '../../../src/dispatch/core/rules/next.js';
import { FakeDispatcherControl } from '../../../src/shared/core/ports/__fakes__/FakeDispatcherControl.js';
import { StartRefusedError } from '../../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import {
  areaTree,
  CUSTOMER,
  crId,
  dcr,
  dispatchFacts,
  landedCommit,
  landedSince,
  NOW,
  REPO,
  sha,
  stored,
} from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const BY = 'system:dispatcher';

// Legacy pauses of released implementation claims, before their first code phase: CR-17 first,
// CR-16 later behind it. They reserve implementation (their release is durable) while their
// station still permits a safe design redo. A design with no release holds nothing now.
function root(spec: Parameters<typeof dcr>[1] = {}): DispatchChangeRequest {
  return dcr(17, {
    started: true,
    station: 'design_review',
    stop: { after: 'detailed_design', stoppedAt: null, releasedAt: '2026-09-29T08:01:00.000Z' },
    declared: ['payments'],
    basis: { baseSha: sha(80), startedAt: '2026-09-29T08:00:00.000Z' },
    ...spec,
  });
}
const follower = dcr(16, {
  started: true,
  station: 'design',
  stop: { after: 'detailed_design', stoppedAt: null, releasedAt: '2026-09-29T09:01:00.000Z' },
  declared: ['refunds'],
  basis: { baseSha: sha(90), startedAt: '2026-09-29T09:00:00.000Z' },
});

function judged(
  cr: DispatchChangeRequest,
  verdict: StoredVerdict,
  over: Partial<StoredJudgement> = {},
) {
  return stored(cr, sha(1), verdict, judgementKeyOf(cr), over);
}

// What landed in payments since the root's base, judged as given (none: not judged yet).
function factsWith(
  rootCr: DispatchChangeRequest,
  judgements: StoredJudgement[] = [],
  over: Partial<DispatchFacts> = {},
): DispatchFacts {
  return dispatchFacts({
    changeRequests: [rootCr, follower],
    names: new Map([[crId(15), 'CR-15']]),
    landed: new Map([
      [
        rootCr.ref.id,
        landedSince(rootCr, [landedCommit(1, { payments: 3 }, { changeRequestId: crId(15) })]),
      ],
    ]),
    judgements: new Map([[rootCr.ref.id, judgements]]),
    ...over,
  });
}

async function pausedBoth(store: FakeDispatchStore): Promise<void> {
  await store.recordDispatcherPause({
    changeRequestId: crId(17),
    customerId: CUSTOMER,
    waitsFor: [],
  });
  await store.recordDispatcherPause({
    changeRequestId: crId(16),
    customerId: CUSTOMER,
    waitsFor: [crId(17)],
  });
}

describe('redoStageOf (2.5)', () => {
  it('is the design stage while nothing is committed and it is before the build', () => {
    expect(redoStageOf(root())).toBe('design');
    expect(redoStageOf(root({ station: 'plan_review' }))).toBe('design');
  });

  it('is committed once code is, or it reached the build — whatever `isImplementing` says', () => {
    expect(redoStageOf(root({ changed: { payments: 2 } }))).toBe('committed');
    expect(redoStageOf(root({ station: 'build' }))).toBe('committed');
  });
});

describe('nextToRunDecisions — candidates by state (2.2) and blockers (2.3)', () => {
  let store: FakeDispatchStore;
  beforeEach(() => {
    store = new FakeDispatchStore(() => NOW);
  });

  it('follows a paused follower to its paused root, and redoes the root at the design stage', async () => {
    await pausedBoth(store);
    const decisions = nextToRunDecisions(
      factsWith(root(), [judged(root(), 'no_model')]),
      await store.dispatcherPauses(CUSTOMER),
    );
    expect(decisions.map((d) => [d.display, d.state, d.action.kind])).toEqual([
      ['CR-17', 'paused', 'redo'],
      ['CR-16', 'paused', 'follow'],
    ]);
    const [rootDecision, followDecision] = decisions;
    expect(followDecision?.blockers).toEqual([{ kind: 'only_paused', changeRequestId: crId(17) }]);
    expect(rootDecision?.action).toMatchObject({
      kind: 'redo',
      step: 'detailed_design',
      stage: 'design',
      key: `redo:detailed_design:${sha(1)}`,
    });
    expect(rootDecision?.approvalNeeded).toBe(false);
    expect(rootOf(decisions, crId(16))?.changeRequestId).toBe(crId(17));
  });

  it('needs approval for the redo of a root whose code is committed', async () => {
    await pausedBoth(store);
    const committed = root({ station: 'build', changed: { payments: 4 } });
    const [decision] = nextToRunDecisions(
      factsWith(committed, [judged(committed, 'affects')]),
      await store.dispatcherPauses(CUSTOMER),
    );
    expect(decision?.action).toMatchObject({ kind: 'redo', stage: 'committed' });
    expect(decision?.approvalNeeded).toBe(true);
    expect(decision?.why).toContain('a person approves');
  });

  it('resumes a paused one that waits for nothing running and whose design is current', async () => {
    await pausedBoth(store);
    const [decision] = nextToRunDecisions(
      factsWith(root(), [judged(root(), 'unaffected')]),
      await store.dispatcherPauses(CUSTOMER),
    );
    expect(decision?.action).toEqual({ kind: 'resume' });
  });

  it('waits while what it waits for runs', async () => {
    await store.recordDispatcherPause({
      changeRequestId: crId(16),
      customerId: CUSTOMER,
      waitsFor: [crId(17)],
    });
    const running = root();
    const [decision] = nextToRunDecisions(
      factsWith(running, [judged(running, 'unaffected')]),
      await store.dispatcherPauses(CUSTOMER),
    );
    expect(decision?.blockers).toEqual([{ kind: 'running', changeRequestId: crId(17) }]);
    expect(decision?.action.kind).toBe('wait');
  });

  it('clears a wait on work that ended or merged, and resumes', async () => {
    await store.recordDispatcherPause({
      changeRequestId: crId(16),
      customerId: CUSTOMER,
      waitsFor: [crId(15)],
    });
    const decisions = nextToRunDecisions(
      dispatchFacts({ changeRequests: [follower] }),
      await store.dispatcherPauses(CUSTOMER),
    );
    expect(decisions.map((d) => d.action.kind)).toEqual(['resume']);
  });

  it('skips a wait on a person’s pause: it waits for the person, it is not followed', async () => {
    await store.recordDispatcherPause({
      changeRequestId: crId(16),
      customerId: CUSTOMER,
      waitsFor: [crId(17)],
    });
    const byPerson = root();
    const paused = { ...byPerson, ref: { ...byPerson.ref, state: 'paused' as const } };
    const [decision] = nextToRunDecisions(
      factsWith(paused, [judged(paused, 'unaffected')]),
      await store.dispatcherPauses(CUSTOMER),
    );
    expect(decision?.blockers).toEqual([{ kind: 'person_owned', changeRequestId: crId(17) }]);
    expect(decision?.action.kind).toBe('wait');
  });

  it('starts a held draft once nothing holds it, and follows one held by paused work', async () => {
    await store.recordDispatcherPause({
      changeRequestId: crId(17),
      customerId: CUSTOMER,
      waitsFor: [],
    });
    const draft = dcr(20, { declared: ['payments'] });
    const decisions = nextToRunDecisions(
      factsWith(root(), [judged(root(), 'unaffected')], {
        changeRequests: [root(), draft],
      }),
      await store.dispatcherPauses(CUSTOMER),
    );
    const held = decisions.find((d) => d.changeRequestId === crId(20));
    expect(held).toMatchObject({
      state: 'held_draft',
      action: { kind: 'follow', rootId: crId(17) },
    });
    const free = nextToRunDecisions(dispatchFacts({ changeRequests: [draft] }), []);
    expect(free.map((d) => [d.state, d.action.kind])).toEqual([['held_draft', 'start']]);
  });

  it('escalates a held draft whose repository’s code map cannot be trusted', () => {
    const draft = dcr(20, { declared: ['payments'] });
    const facts = dispatchFacts({
      changeRequests: [draft],
      trees: new Map([[REPO, { ...areaTree([{ id: 'payments' }]), invalid: true }]]),
    });
    const decision = nextToRunDecisions(facts, []).find((d) => d.changeRequestId === crId(20));
    expect(decision?.action).toMatchObject({ kind: 'escalate' });
  });
});

// The judge's targets go through `currencyOf` (2.4): never straight to the redo.
describe('nextToRunDecisions — the judge’s targets, an unknown basis, a removed area, a pre-split definition', () => {
  let store: FakeDispatchStore;
  beforeEach(async () => {
    store = new FakeDispatchStore(() => NOW);
    await store.recordDispatcherPause({
      changeRequestId: crId(17),
      customerId: CUSTOMER,
      waitsFor: [],
    });
  });

  async function first(facts: DispatchFacts) {
    return nextToRunDecisions(facts, await store.dispatcherPauses(CUSTOMER))[0];
  }

  it.each([
    ['high_level_design', 'high_level_design'],
    ['detailed_design', 'detailed_design'],
    ['plan', 'detailed_design'],
    ['implementation', 'detailed_design'],
  ] as const)('affects naming %s redoes its %s', async (target, step) => {
    const decision = await first(factsWith(root(), [judged(root(), 'affects', { redo: target })]));
    expect(decision?.action).toMatchObject({ kind: 'redo', step });
  });

  it.each([
    'unsure',
    'no_model',
  ] as const)('%s takes main in: its detailed design', async (verdict) => {
    const decision = await first(factsWith(root(), [judged(root(), verdict)]));
    expect(decision?.action).toMatchObject({ kind: 'redo', step: 'detailed_design' });
  });

  it('a brief that is out of date is a person’s', async () => {
    const decision = await first(factsWith(root(), [judged(root(), 'affects', { redo: 'brief' })]));
    expect(decision?.action).toMatchObject({ kind: 'escalate', why: 'its brief is out of date' });
  });

  it('not judged yet waits for the next pass', async () => {
    expect((await first(factsWith(root())))?.action.kind).toBe('wait');
  });

  it('a basis that cannot be read is a person’s', async () => {
    const cr = root();
    const decision = await first(
      factsWith(cr, [], {
        landed: new Map([
          [cr.ref.id, { basis: basisOf(cr), result: { unknown: 'no_such_commit' as const } }],
        ]),
      }),
    );
    expect(decision?.action).toMatchObject({ kind: 'escalate' });
    expect(decision?.why).toContain('its basis cannot be read');
  });

  it('a removed functional area redoes its high-level design', async () => {
    const cr = root({ declared: ['gone-area'] });
    const decision = await first(factsWith(cr, [judged(cr, 'unaffected')]));
    expect(decision?.action).toMatchObject({ kind: 'redo', step: 'high_level_design' });
  });

  it('a definition frozen before the design split redoes its one design step', async () => {
    const cr = root({ preDesignSplit: true });
    const decision = await first(factsWith(cr, [judged(cr, 'affects')]));
    expect(decision?.action).toMatchObject({ kind: 'redo', step: 'high_level_design' });
  });
});

describe('NextToRunService — read and act on one path, the history, the lock', () => {
  let store: FakeDispatchStore;
  let history: FakeActionHistory;
  let control: FakeDispatcherControl;
  let facts: DispatchFacts;
  let held: Held | null;
  let lockFree: boolean;
  let starts: string[];
  let refuseStart: boolean;

  function service(): NextToRunService {
    return new NextToRunService({
      facts: () => Promise.resolve({ facts, held }),
      store,
      history,
      control,
      starter: {
        startLinked: (id) => {
          if (refuseStart)
            return Promise.reject(new StartRefusedError('NOT_READY', 'held by admission'));
          starts.push(id);
          return Promise.resolve({} as never);
        },
      },
      withActingLock: (_customerId, act) => (lockFree ? act() : Promise.resolve(null)),
      customerOf: () => Promise.resolve(CUSTOMER),
      maxRedos: 2,
      now: () => NOW,
    });
  }

  beforeEach(async () => {
    store = new FakeDispatchStore(() => NOW);
    history = new FakeActionHistory(() => NOW);
    control = new FakeDispatcherControl();
    held = null;
    lockFree = true;
    starts = [];
    refuseStart = false;
    await pausedBoth(store);
    facts = factsWith(root(), [judged(root(), 'no_model')]);
  });

  it('read and act name the same action; the act sends it once, claimed and settled', async () => {
    const read = await service().run(CUSTOMER, { mode: 'read', by: BY }, EVERYONE);
    expect(read.chosen).toBe(crId(17));
    expect(control.redos).toEqual([]);
    const act = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(act.chosen).toBe(read.chosen);
    expect(act.candidates.find((c) => c.changeRequestId === crId(17))?.action).toEqual(
      read.candidates.find((c) => c.changeRequestId === crId(17))?.action,
    );
    expect(act.acted).toMatchObject({ changeRequestId: crId(17), action: 'redo', outcome: 'done' });
    expect(control.redos).toEqual([
      { changeRequestId: crId(17), step: 'detailed_design', by: BY, note: null },
    ]);
    const entries = await history.of(crId(17));
    expect(entries.find((e) => e.claimKey !== null)).toMatchObject({
      service: 'next_to_run',
      mode: 'act',
      action: 'redo',
      outcome: 'done',
      claimKey: `next_to_run:redo:${crId(17)}:redo:detailed_design:${sha(1)}`,
    });
    // The Dispatcher's own act row, which `maxRedosPerChangeRequest` counts.
    expect(
      (await store.actionsSince(CUSTOMER, new Date(0))).map((a) => [a.kind, a.outcome]),
    ).toEqual([['redo', 'done']]);
  });

  it('never redoes the same landed head twice: the second pass escalates', async () => {
    await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    const again = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(control.redos).toHaveLength(1);
    expect(again.acted).toBeNull();
    expect(again.candidates.find((c) => c.changeRequestId === crId(17))?.action.kind).toBe(
      'escalate',
    );
  });

  it('does not repeat an act that did not move it: the same hold came back', async () => {
    facts = dispatchFacts({ changeRequests: [dcr(20, { declared: ['payments'] })] });
    store = new FakeDispatchStore(() => NOW);
    const first = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(first.acted).toMatchObject({ action: 'start', outcome: 'done' });
    // The facts did not move: the draft is still held, with the same hold.
    const second = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(starts).toEqual([crId(20)]);
    expect((await history.of(crId(20))).find((e) => e.claimKey !== null)?.next).toBe('same');
    expect(second.candidates[0]?.action).toMatchObject({ kind: 'escalate' });
  });

  it('notes an act whose change request is no longer held as moved', async () => {
    await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    facts = dispatchFacts({ changeRequests: [] });
    await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect((await history.of(crId(17))).find((e) => e.claimKey !== null)?.next).toBe('moved');
  });

  it('asks a refused act again on the next pass, never waiting out an hour', async () => {
    facts = dispatchFacts({ changeRequests: [dcr(20, { declared: ['payments'] })] });
    store = new FakeDispatchStore(() => NOW);
    refuseStart = true;
    expect((await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE)).acted).toMatchObject({
      outcome: 'refused',
    });
    refuseStart = false;
    const again = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(again.acted).toMatchObject({ action: 'start', outcome: 'done' });
  });

  it('sends nothing while the switch is off or another evaluation holds the lock', async () => {
    held = 'switched_off';
    expect((await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE)).heldBy).toBe(
      'switched_off',
    );
    held = null;
    lockFree = false;
    const busy = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(busy.heldBy).toBe('lock_busy');
    expect(busy.chosen).toBe(crId(17));
    expect(control.redos).toEqual([]);
  });

  it('acts through its already-locked entry point under a pass’s lock', async () => {
    lockFree = false;
    const svc = service();
    const result = await svc.runLocked(CUSTOMER, { mode: 'act', by: BY }, EVERYONE, {
      facts,
      held: null,
    });
    expect(result.acted).toMatchObject({ action: 'redo', outcome: 'done' });
  });

  it('suggests, never sends, the redo of a root whose code is committed', async () => {
    const committed = root({ station: 'build', changed: { payments: 4 } });
    facts = factsWith(committed, [judged(committed, 'affects')]);
    const result = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(result.acted).toBeNull();
    expect(control.redos).toEqual([]);
    expect(result.summary).toContain('a person approves');
    expect((await history.of(crId(17)))[0]).toMatchObject({ outcome: 'suggested', mode: 'act' });
  });

  it('sends a committed root’s redo only with a person’s approval (2.5)', async () => {
    const committed = root({ station: 'build', changed: { payments: 4 } });
    facts = factsWith(committed, [judged(committed, 'affects')]);
    const read = await service().run(CUSTOMER, { mode: 'read', by: BY }, EVERYONE);
    expect(read.chosen).toBeNull();
    expect(read.awaitingApproval).toBe(crId(17));
    const approved = await service().run(
      CUSTOMER,
      {
        mode: 'act',
        by: 'auth0|ada',
        approvedBy: 'auth0|ada',
      },
      EVERYONE,
    );
    expect(approved.acted).toMatchObject({ action: 'redo', outcome: 'done' });
    expect(control.redos).toEqual([
      { changeRequestId: crId(17), step: 'detailed_design', by: 'auth0|ada', note: null },
    ]);
    expect((await history.of(crId(17))).find((e) => e.claimKey !== null)?.reason).toContain(
      'approved by auth0|ada',
    );
  });

  it('stops redoing at `maxRedosPerChangeRequest`', async () => {
    for (const n of [1, 2]) {
      await store.recordAction({
        customerId: CUSTOMER,
        kind: 'redo',
        changeRequestId: crId(17),
        workItemId: null,
        outcome: 'done',
        reason: `redo:detailed_design:${sha(100 + n)}`,
        by: BY,
      });
    }
    const result = await service().run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    expect(result.acted).toBeNull();
    expect(result.candidates[0]?.why).toContain('maxRedosPerChangeRequest');
  });

  it('two callers at once send one act: the history claim decides', async () => {
    const [a, b] = await Promise.all([
      service().runLocked(CUSTOMER, { mode: 'act', by: BY }, EVERYONE),
      service().runLocked(CUSTOMER, { mode: 'act', by: 'auth0|ada' }, EVERYONE),
    ]);
    expect(control.redos).toHaveLength(1);
    expect([a.acted, b.acted].filter((x) => x !== null)).toHaveLength(1);
  });

  it('logs what it did not do for a held change request once per change of reason (6.4)', async () => {
    const lines: [string, Record<string, unknown>][] = [];
    const log = {
      info: (m: string, f: Record<string, unknown>) => {
        lines.push([m, f]);
      },
      error: () => {
        lines.push(['error', {}]);
      },
    };
    const committed = root({ station: 'build', changed: { payments: 4 } });
    facts = factsWith(committed, [judged(committed, 'affects')]);
    const svc = new NextToRunService({
      facts: () => Promise.resolve({ facts, held }),
      store,
      history,
      control,
      starter: { startLinked: () => Promise.resolve({} as never) },
      withActingLock: (_c, act) => act(),
      customerOf: () => Promise.resolve(CUSTOMER),
      maxRedos: 2,
      now: () => NOW,
      log,
    });
    await svc.run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    await svc.run(CUSTOMER, { mode: 'act', by: BY }, EVERYONE);
    const notActed = lines.filter(([m]) => m === 'dispatch.not_acted');
    // CR-17 (approval needed) and CR-16 (follows it): each once, not again on the second pass.
    expect(notActed).toHaveLength(2);
    expect(notActed[0]?.[1]).toMatchObject({ action: 'redo', approvalNeeded: true });
  });
});
