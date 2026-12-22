// The Dispatcher's one model judgement (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7c, "The impact judgement"; decisions 10 and 11), with Ask's ports faked:
// - `judge`: its prompt carries the landed commits, the brief, its documents and the
//   repository's `_rogo/` instructions for `change_impact` of the functional areas involved; the
//   answer is parsed and clipped; `no_model` and a failure are stored as such; `askId` is the
//   `model_asks` row's;
// - in DispatchService: asked once per change request, basis and landed head; the day's budget
//   (`over_budget`, nothing asked); `failed` retried once after `judgeRetryMs`; `no_model`
//   stored, not counted, and asked again once a model is set; judging holds no lock.

import type { LandedCommit as SchemaLandedCommit } from '@rogo/api-schemas';
import { readRedoTarget } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHANGE_IMPACT_PROMPT_CHARS,
  changeImpactEvidence,
  type JudgeInput,
  judge,
  judgeResult,
  promptOf,
} from '../../../src/dispatch/core/design-currency/judge.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import type { CompletionRequest } from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  crId,
  dcr,
  dispatchRig,
  landedCommit,
  NOW,
  OTHER_CUSTOMER,
  REPO,
  REPO_B,
  type Rig,
  sha,
} from '../../_helpers/dispatch.js';
import { attachImpactWorker, type ImpactWorkerFixture } from '../../_helpers/impact-worker.js';
import { EvidenceModelCompletion } from '../../_helpers/read-ask-evidence.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const routes = new Map([
  ['agent', { billed: false, tools: true, capabilities: { contextWindow: 2_000_000 } }],
]);
let model: EvidenceModelCompletion;
let log: FakeAskLog;

function useModel(on: boolean): void {
  if (on)
    routes.set('agent', { billed: false, tools: true, capabilities: { contextWindow: 2_000_000 } });
  else routes.delete('agent');
  configureAsk({ defaultModel: null, timeoutMs: 2000, captureContent: false });
}

beforeEach(async () => {
  model = new EvidenceModelCompletion(routes);
  log = new FakeAskLog();
  registerModelCompletion(model);
  registerModelUses(new FakeModelUses());
  registerAskLog(log);
  useModel(true);
  registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
});

afterEach(() => {
  resetModelCompletion();
  resetAskLog();
  resetFunctionalAreaStore();
  vi.useRealTimers();
});

const answer = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    verdict: 'affects',
    reason: 'CR-9 moved the refund amount into Ledger, which this design reads.',
    redo: 'detailed_design',
    note: 'Read the amount from Ledger.refundable().',
    ...over,
  });

// A landed commit as the report shows it: the change request it merged, named.
function shown(
  n: number,
  areas: Record<string, number>,
  subject: string,
  changeRequest: { id: string; displayNumber: string } | null = null,
): SchemaLandedCommit {
  const commit = landedCommit(n, areas, { subject });
  return {
    repositoryId: REPO,
    sha: commit.sha,
    at: commit.at,
    subject: commit.subject,
    changeRequest,
    functionalAreas: commit.functionalAreas,
  };
}

function input(over: Partial<JudgeInput> = {}): JudgeInput {
  return {
    customerId: CUSTOMER,
    changeRequest: dcr(1, { started: true, station: 'plan', declared: ['refunds'] }),
    sinceKey: sha(80),
    headSha: sha(2),
    landed: [
      shown(1, { payments: 3 }, 'Merge CR-9', { id: crId(9), displayNumber: 'CR-9' }),
      shown(2, { refunds: 1 }, 'Hotfix the refund rounding'),
    ],
    brief: '# Partial refunds\n\nLet a person refund part of a charge.',
    documents: [{ path: '_rogo/changes/CR-1/design/design.md', content: 'Read the amount.' }],
    merged: new Map([
      [crId(9), { title: 'Move the refund amount', brief: 'Ledger owns the refundable amount.' }],
    ]),
    ...over,
  };
}

// The user message of the n-th request the model was sent.
function promptSent(n = 0): string {
  return model.requests.at(n)?.messages.find((m) => m.role === 'user')?.content ?? '';
}

function impactSummaryReply(request: CompletionRequest): Promise<string> {
  return Promise.resolve(
    request.jsonSchema?.name === 'evidence_summary'
      ? JSON.stringify({
          summary: 'The refund design reads Ledger.refundable(); preserve the dependency.',
          complete: true,
        })
      : answer(),
  );
}

describe('judge', () => {
  it('assesses production-sized evidence on the conservative Ask capacity', async () => {
    routes.set('agent', { billed: false, tools: true, capabilities: { contextWindow: 128_000 } });
    const selected = input({
      documents: Array.from({ length: 14 }, (_, index) => ({
        path: `design-${String(index)}.md`,
        content: 'full selected evidence '.repeat(750),
      })),
    });
    model.reply(...Array.from({ length: 100 }, () => impactSummaryReply));
    expect(await judgeResult(selected)).toMatchObject({
      judgement: { verdict: 'affects', redo: 'detailed_design' },
    });
    expect(model.requests.length).toBeGreaterThan(1);
    expect(model.requests.at(-1)?.jsonSchema?.name).toBe('change_impact');
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(model.requests.length);
    });
    expect(log.rows.every((row) => row.outcome === 'ok')).toBe(true);
  });

  it('serves whole selected evidence through tools on the assigned Ask agent', async () => {
    const selected = input();
    model.reply(answer());
    await judge(selected);
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]).toMatchObject({
      route: 'agent',
      model: 'ask',
      jsonSchema: { name: 'change_impact' },
      maxOutputTokens: 1200,
    });
    const parts = model.evidence[0];
    expect(parts?.get('brief')).toBe(selected.brief);
    expect(JSON.parse(parts?.get('document:0') ?? '{}')).toEqual(selected.documents[0]);
    expect(JSON.parse(parts?.get('landed') ?? '[]')).toEqual(selected.landed);
    expect(parts?.get('merged')).toContain('Ledger owns the refundable amount.');
    expect(parts?.get('repository_instructions')).toContain(
      'A change to refund rules affects every open payments change.',
    );
    expect(parts?.get('repository_instructions')).not.toContain(
      'Ledger postings never affect payments.',
    );
    expect(promptSent()).not.toContain('Read the amount.');
    expect(promptSent()).toContain('evidence_read');
  });

  it('says a draft will read today’s code, and carries an empty instruction selection when none apply', async () => {
    model.reply(answer({ verdict: 'unaffected', redo: null, note: '' }));
    await judge(input({ changeRequest: dcr(2, { declared: ['catalog'] }) }));
    expect(promptSent()).toContain('a draft that has not started');
    expect(model.evidence[0]?.get('repository_instructions')).toBe('[]');
  });

  it('carries the instructions of where its detailed design lands', async () => {
    model.reply(answer({ verdict: 'unaffected', redo: null, note: '' }));
    await judge(
      input({
        changeRequest: dcr(3, { started: true, declared: ['catalog'], designed: ['ledger'] }),
      }),
    );
    expect(model.evidence[0]?.get('repository_instructions')).toContain(
      'Ledger postings never affect payments.',
    );
  });

  it('pages long evidence whole and bounds the initial summary without clipping each text', async () => {
    // The document is optional evidence (model-step-tools 10.4): sized for the optional reads a
    // reader that reads every part makes.
    const selected = input({
      brief: 'brief evidence '.repeat(5000),
      documents: [{ path: 'plan.yaml', content: 'complete document '.repeat(2000) }],
      merged: new Map([
        [crId(9), { title: 'Merged', brief: 'complete merge brief '.repeat(3000) }],
      ]),
    });
    model.reply(answer());
    expect((await judge(selected)).verdict).toBe('affects');
    const parts = model.evidence[0];
    expect(parts?.get('brief')).toBe(selected.brief);
    expect(JSON.parse(parts?.get('document:0') ?? '{}')).toEqual(selected.documents[0]);
    expect(parts?.get('merged')).toContain('complete merge brief '.repeat(3000));
    expect(promptSent().length).toBeLessThan(CHANGE_IMPACT_PROMPT_CHARS);
    expect(promptSent()).not.toContain('complete document');
    expect(await changeImpactEvidence(selected)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'brief', content: selected.brief, required: true }),
        expect.objectContaining({ name: 'document:0', required: false }),
      ]),
    );
    expect(await promptOf(selected)).toContain('Missing or incomplete files are unknown');
    await vi.waitFor(() => {
      expect(log.rows[0]?.partsRead).toContain('document:0');
    });
  });

  it('retains the source fence and classifies unsupported evidence without an unaffected verdict', async () => {
    const result = await judgeResult(input({ sourceVersion: 'source-version' }), {
      asker: (question) =>
        Promise.resolve({
          ok: false,
          reason: 'failed',
          failure: 'evidence_unsupported',
          askId: question.purpose,
        }),
    });
    expect(result).toMatchObject({
      unsupported: true,
      failureClass: 'evidence_unsupported',
      judgement: { sourceVersion: 'source-version', verdict: 'failed', askId: 'change_impact' },
    });
  });

  it('parses the answer into a judgement, keyed by change request, basis and head, with its askId', async () => {
    model.reply(answer());
    const write = await judge(input());
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(1);
    });
    expect(write).toEqual({
      customerId: CUSTOMER,
      changeRequestId: crId(1),
      sinceKey: sha(80),
      headSha: sha(2),
      verdict: 'affects',
      reason: 'CR-9 moved the refund amount into Ledger, which this design reads.',
      redo: 'detailed_design',
      note: 'Read the amount from Ledger.refundable().',
      askId: log.rows[0]?.id,
    });
    expect(log.rows[0]).toMatchObject({
      purpose: 'change_impact',
      customerId: CUSTOMER,
      repositoryId: REPO,
      outcome: 'ok',
    });
  });

  it('keeps a redo only when it affects, and an empty note as none', async () => {
    model.reply(answer({ verdict: 'unaffected', redo: 'high_level_design', note: '' }));
    expect(await judge(input())).toMatchObject({ verdict: 'unaffected', redo: null, note: null });
    model.reply(answer({ verdict: 'unsure', redo: 'plan', note: 'Look at the rounding.' }));
    expect(await judge(input())).toMatchObject({
      verdict: 'unsure',
      redo: null,
      note: 'Look at the rounding.',
    });
  });

  // 10, step 2: the design is two steps since the split (07). The model names one of them; the
  // old whole-design word is no answer any more, and a stored or linked one reads as the earliest.
  it('names the two design steps, and reads an old `design` as the high-level design', async () => {
    model.reply(answer({ redo: 'high_level_design' }));
    expect(await judge(input())).toMatchObject({ verdict: 'affects', redo: 'high_level_design' });
    model.reply(answer({ redo: 'detailed_design' }));
    expect(await judge(input())).toMatchObject({ verdict: 'affects', redo: 'detailed_design' });
    model.reply(answer({ redo: 'design' }), answer({ redo: 'design' }));
    expect(await judge(input())).toMatchObject({ verdict: 'failed', redo: null });
    expect(readRedoTarget('design')).toBe('high_level_design');
    expect(readRedoTarget('detailed_design')).toBe('detailed_design');
    expect(readRedoTarget('architecture')).toBeNull();
    const prompt =
      model.requests
        .at(0)
        ?.messages.map((m) => m.content)
        .join('\n') ?? '';
    expect(prompt).toContain('`high_level_design` when the shape of the design');
    expect(prompt).toContain('`detailed_design` when only the files it changes and how');
  });

  it('refuses an answer over its limits, asks again once, and stores failed', async () => {
    const tooLong = answer({ reason: 'r'.repeat(401) });
    model.reply(tooLong, answer({ note: 'n'.repeat(1001) }));
    const write = await judge(input());
    expect(model.requests).toHaveLength(2);
    expect(write).toMatchObject({
      verdict: 'failed',
      reason: 'The question was invalid.',
      redo: null,
      note: null,
    });
    expect(write.askId).toEqual(expect.any(String));
  });

  it('stores no_model without asking when no model is set', async () => {
    useModel(false);
    const write = await judge(input());
    expect(model.requests).toHaveLength(0);
    expect(write).toMatchObject({ verdict: 'no_model', reason: null, redo: null, note: null });
    await vi.waitFor(() => {
      expect(log.rows).toHaveLength(1);
    });
    expect(write.askId).toBe(log.rows[0]?.id);
    expect(log.rows[0]?.outcome).toBe('no_model');
  });

  it('stores failed when the model fails', async () => {
    model.reply(new Error('the route is down'));
    const write = await judge(input());
    expect(write).toMatchObject({ verdict: 'failed', reason: 'The question was failed.' });
    expect(write.askId).toEqual(expect.any(String));
  });
});

describe('DispatchService — judging what landed', () => {
  let rig: Rig;
  let clock: Date;
  let impact: ImpactWorkerFixture;
  const workers: ImpactWorkerFixture[] = [];
  const attach = (options: Parameters<typeof attachImpactWorker>[1] = {}) => {
    impact = attachImpactWorker(rig, options);
    workers.push(impact);
    return impact;
  };
  const evaluate = async () => {
    const requests = model.requests.length;
    await rig.service.evaluate(CUSTOMER);
    expect(model.requests).toHaveLength(requests);
    await impact.run();
  };
  afterEach(async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  });

  // A commit lands on the default branch in a functional area and is fetched.
  const land = async (path: string): Promise<string> => {
    const landed = rig.baseMoves.land(REPO, [path], clock);
    await rig.baseMoves.refresh(REPO);
    return landed;
  };

  const later = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
    vi.setSystemTime(clock);
  };

  const reportNow = async () => {
    rig.service.invalidate(CUSTOMER);
    return rig.service.report(CUSTOMER, EVERYONE);
  };

  const landedStatus = async (changeRequestId: string) => {
    const report = await reportNow();
    const finding = report.outOfDate.find(
      (f) => f.kind === 'landed' && f.changeRequest.id === changeRequestId,
    );
    return finding?.kind === 'landed' ? finding.judgement.status : null;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    clock = NOW;
    vi.setSystemTime(clock);
    rig = await dispatchRig({ now: () => new Date() });
    attach();
  });

  it('asks the decision model the same question in shadow, beside an answered judgement only', async () => {
    const shadow: JudgeInput[] = [];
    rig = await dispatchRig({ now: () => new Date() });
    attach({
      shadow: (i) => {
        shadow.push(i);
      },
    });
    const cr = rig.cr(1, { declared: ['payments'] });
    const head = await land('payments/charge.ts');
    model.reply(answer({ verdict: 'unaffected', redo: null }));
    await evaluate();
    expect(shadow).toMatchObject([
      {
        customerId: CUSTOMER,
        headSha: head,
        changeRequest: { ref: { id: cr.id, repositoryId: REPO } },
      },
    ]);
    expect(shadow[0]?.landed).toHaveLength(1);
    // No model: the judgement is `no_model`, and nothing goes to the shadow either.
    useModel(false);
    const shadowless: JudgeInput[] = [];
    rig = await dispatchRig({ now: () => new Date() });
    attach({
      shadow: (i) => {
        shadowless.push(i);
      },
    });
    rig.cr(1, { declared: ['payments'] });
    await land('payments/charge.ts');
    await evaluate();
    expect(shadowless).toEqual([]);
  });

  it('asks once per change request, basis and landed head, and again when the head moves', async () => {
    const cr = rig.cr(1, { declared: ['payments'] });
    rig.cr(2, { declared: ['ledger'] });
    const first = await land('payments/charge.ts');
    model.reply(answer({ verdict: 'unaffected', redo: null }));
    await evaluate();
    await evaluate();
    // CR-2's functional area saw nothing land: never asked.
    expect(model.requests).toHaveLength(1);
    expect(rig.store.judgements).toMatchObject([
      {
        changeRequestId: cr.id,
        sinceKey: 'at:2026-06-01T00:00:00.000Z',
        headSha: first,
        verdict: 'unaffected',
        attempts: 1,
      },
    ]);
    expect(await landedStatus(cr.id)).toBe('unaffected');
    // A judgement is news: the customer's room is told.
    expect(rig.signal.of('dispatch', CUSTOMER).length).toBeGreaterThan(0);

    const second = await land('payments/refunds/partial.ts');
    model.reply(answer());
    await evaluate();
    expect(model.requests).toHaveLength(2);
    expect(rig.store.judgements.map((j) => [j.headSha, j.verdict])).toEqual([
      [first, 'unaffected'],
      [second, 'affects'],
    ]);
    expect(await landedStatus(cr.id)).toBe('affects');
  });

  it('judges a started change request from its base, and a waiting draft not at all', async () => {
    const started = rig.cr(1, {
      status: 'design',
      readiness: null,
      basis: { baseSha: rig.init, startedAt: '2026-09-01T00:00:00.000Z' },
    });
    const waiting = rig.cr(2, { readiness: { kind: 'waits', on: [] } });
    await land('payments/charge.ts');
    model.reply(answer());
    await evaluate();
    expect(model.requests).toHaveLength(1);
    expect(rig.store.judgements).toMatchObject([
      { changeRequestId: started.id, sinceKey: rig.init },
    ]);
    expect(await landedStatus(waiting.id)).toBe('waits');
  });

  it('asks nothing past the day’s budget, and says so', async () => {
    rig = await dispatchRig({ now: () => new Date(), settings: { judgeMaxPerDay: 1 } });
    attach();
    const a = rig.cr(1, { declared: ['payments'] });
    const b = rig.cr(2, { declared: ['payments'] });
    await land('payments/charge.ts');
    model.reply(answer(), answer());
    await evaluate();
    await evaluate();
    expect(model.requests).toHaveLength(1);
    const report = await reportNow();
    expect(report.judged).toEqual({ today: 1, max: 1 });
    const judgedId = rig.store.judgements[0]?.changeRequestId;
    const waitingId = judgedId === a.id ? b.id : a.id;
    expect(await landedStatus(judgedId ?? '')).toBe('affects');
    expect(await landedStatus(waitingId)).toBe('over_budget');

    // The budget is per day: tomorrow, the other is asked.
    later(24 * 60 * 60 * 1000);
    await evaluate();
    expect(model.requests).toHaveLength(2);
    expect(await landedStatus(waitingId)).toBe('affects');
  });

  it('retries a failed judgement once, after judgeRetryMs, and not again', async () => {
    const cr = rig.cr(1, { declared: ['payments'] });
    await land('payments/charge.ts');
    model.reply(new Error('down'), new Error('still down'), answer());
    await evaluate();
    expect(model.requests).toHaveLength(1);
    expect(await landedStatus(cr.id)).toBe('failed');

    await evaluate();
    expect(model.requests).toHaveLength(1);

    later(15 * 60 * 1000);
    await evaluate();
    expect(model.requests).toHaveLength(2);
    expect(rig.store.judgements).toMatchObject([{ verdict: 'failed', attempts: 2 }]);

    later(60 * 60 * 1000);
    await evaluate();
    expect(model.requests).toHaveLength(2);
    expect(await landedStatus(cr.id)).toBe('failed');
  });

  it('stores no_model, counts it against no budget, and asks again once a model is set', async () => {
    useModel(false);
    rig = await dispatchRig({ now: () => new Date(), settings: { judgeMaxPerDay: 1 } });
    attach();
    const a = rig.cr(1, { declared: ['payments'] });
    const b = rig.cr(2, { declared: ['payments'] });
    await land('payments/charge.ts');
    await evaluate();
    // Both, past a budget of one: no_model costs nothing.
    expect(
      rig.store.judgements
        .map((j) => [j.changeRequestId, j.verdict])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual(
      [
        [a.id, 'no_model'],
        [b.id, 'no_model'],
      ].toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    expect((await reportNow()).judged.today).toBe(0);
    expect(await landedStatus(a.id)).toBe('no_model');

    // Still no model: not asked again.
    await evaluate();
    expect(rig.store.judgements.map((j) => j.attempts)).toEqual([1, 1]);

    useModel(true);
    later(1);
    model.reply(answer({ verdict: 'unsure', redo: null }));
    await evaluate();
    expect(model.requests).toHaveLength(1);
    const answered = rig.store.judgements.find((j) => j.verdict === 'unsure');
    const waitingId = answered?.changeRequestId === a.id ? b.id : a.id;
    expect(await landedStatus(answered?.changeRequestId ?? '')).toBe('unsure');
    expect(await landedStatus(waitingId)).toBe('no_model');
  });

  it('reads only its own repository: a merge in another is not out of date, a capability notwithstanding', async () => {
    rig.capabilities.push({
      id: '00000000-0000-4000-8000-00000000ca01',
      name: 'Money',
      members: [
        { repositoryId: REPO, functionalAreaId: 'payments' },
        { repositoryId: REPO_B, functionalAreaId: 'billing' },
      ],
    });
    const started = rig.cr(1, {
      status: 'design',
      readiness: null,
      basis: { baseSha: rig.init, startedAt: '2026-09-01T00:00:00.000Z' },
    });
    const since = rig.baseMoves.since.bind(rig.baseMoves);
    const asked: string[] = [];
    vi.spyOn(rig.baseMoves, 'since').mockImplementation((repositoryId, basis) => {
      asked.push(repositoryId);
      return since(repositoryId, basis);
    });
    rig.baseMoves.land(REPO_B, ['billing/new.ts'], new Date('2026-09-15T00:00:00.000Z'));
    await rig.baseMoves.refresh(REPO_B);

    const report = await reportNow();
    expect(asked).not.toContain(REPO_B);
    expect(
      report.outOfDate.filter((f) => f.kind === 'landed' && f.changeRequest.id === started.id),
    ).toEqual([]);
  });

  it('asks with the brief, the documents and what each merge was, and holds no lock while it asks', async () => {
    let locked = false;
    rig = await dispatchRig({
      now: () => new Date(),
      withActingLock: async (_customerId, act) => {
        locked = true;
        try {
          return await act();
        } finally {
          locked = false;
        }
      },
    });
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    const cr = rig.cr(1, { declared: ['payments'] });
    rig.gateway.briefTexts.set(cr.id, '# Partial refunds');
    rig.gateway.seed({
      id: crId(9),
      number: 9,
      repositoryId: REPO,
      title: 'Move the amount',
      status: 'completed',
    });
    rig.gateway.briefTexts.set(crId(9), 'Ledger owns the amount.');
    attach();
    impact.setDocuments(cr.id, [
      {
        changeRequestId: cr.id,
        activityRecordId: 'rec-design',
        path: '_rogo/changes/CR-1/design/design.md',
        content: 'The design.',
        createdAt: clock,
      },
    ]);
    rig.baseMoves.merge(REPO, [['payments/charge.ts']], clock, crId(9));
    await rig.baseMoves.refresh(REPO);
    model.reply(() => {
      expect(locked).toBe(false);
      return Promise.resolve(answer({ verdict: 'unaffected', redo: null }));
    });
    await evaluate();
    const parts = model.evidence[0];
    expect(parts?.get('landed')).toContain('payments');
    expect(parts?.get('merged')).toContain('Move the amount');
    expect(parts?.get('merged')).toContain('Ledger owns the amount.');
    expect(parts?.get('brief')).toBe('# Partial refunds');
    expect([...(parts?.values() ?? [])].some((content) => content.includes('The design.'))).toBe(
      true,
    );
    await rig.service.evaluate(CUSTOMER);
    // The fresh draft starts under its normal admission lock; the worker judgement never holds it.
    expect(rig.gateway.started).toEqual([cr.id]);
  });

  it('keeps API evaluations and unrelated admission moving while the impact model is held', async () => {
    const cr = rig.cr(1, {
      status: 'design',
      readiness: null,
      declared: ['payments'],
      basis: { baseSha: rig.init, startedAt: '2026-09-01T00:00:00.000Z' },
    });
    await land('payments/charge.ts');
    let started!: () => void;
    const asking = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: (value: string) => void;
    const held = new Promise<string>((resolve) => {
      release = resolve;
    });
    model.reply(() => {
      started();
      return held;
    });

    await rig.service.evaluate(CUSTOMER);
    expect(model.requests).toHaveLength(0);
    expect(await impact.worker.pass()).toBe(1);
    await asking;
    try {
      const draft = rig.cr(2, { declared: ['ledger'] });
      await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
      await Promise.all([
        rig.service.evaluate(CUSTOMER),
        rig.service.evaluate(OTHER_CUSTOMER),
        rig.service.parallelWorkForDesign(draft.id, EVERYONE),
      ]);
      expect(rig.gateway.started).toEqual([draft.id]);
      expect(model.requests).toHaveLength(1);
      expect(rig.store.judgements).toEqual([]);
    } finally {
      release(answer({ verdict: 'unaffected', redo: null }));
      await impact.run();
    }
    expect(await landedStatus(cr.id)).toBe('unaffected');
  });
});
