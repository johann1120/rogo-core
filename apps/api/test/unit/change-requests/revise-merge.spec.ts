// The revise envelope (obligation-list-review-and-scoped-revision 3.2, 3.6, 3.9): the design's
// parts and its narrative's `###` sub-parts, `apply` on each, the one merge (`mergeRevise`), the
// carry of unchanged answers, the revise variant `contractForRun` builds, and the ready turn on a
// revise. The paths a submission takes are revise-paths.spec.ts.

import type { DocumentConformance, ReviseEdit } from '@rogo/api-schemas';
import { readDoerDelivery } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { DETAILED_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/detailed-design/tools.js';
import {
  applyDesignEdits,
  designPartsOf,
  designPartValue,
  NARRATIVE_LEAD,
  narrativeParts,
} from '../../../src/change-requests/core/activities/solution-design/parts.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  partsInBounds,
  renderReviseBrief,
} from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { reviseScopeFindings } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { stepQuestionsOpen } from '../../../src/change-requests/core/structured-contract/completion/ready-for-review.js';
import {
  type CompletionContext,
  contractForRun,
  getStructuredContract,
  outputSchemaSection,
  READY_FOR_REVIEW_CHECK_ID,
  readyForReviewCheckOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { carriedAnswersOf } from '../../../src/change-requests/core/structured-contract/revise-carry.js';
import {
  mergeAnswers,
  mergeRevise,
  REVISE_NOT_APPLIED,
  REVISE_STALE_BASE,
  REVISE_WITHOUT_BASE,
} from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { expectRevision, revisionCase } from './_finding-revisions.js';

import { BASE, FAILED, FAILED_ID, type ReviseWorld, reviseWorld } from './_revise-fixture.js';

const NARRATIVE = [
  'Lead paragraph.',
  '',
  '### Entry point',
  '',
  'The entry point dispatches.',
  '',
  '```md',
  '### not a heading, inside a fence',
  '```',
  '',
  '### Errors',
  '',
  'Errors propagate.',
  '',
  '### Errors',
  '',
  'A second section with the same heading.',
].join('\n');

let world: ReviseWorld;
let base: SubmitDesignInput;

beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
  world = await reviseWorld({ narrative: NARRATIVE });
  base = world.base as unknown as SubmitDesignInput;
});

afterEach(() => {
  world.cleanup();
  resetDecisionMemory();
  resetCoChangeIndex();
});

function applied(edits: ReviseEdit[]): Record<string, unknown> {
  const result = applyDesignEdits(base, edits);
  if ('error' in result) throw new Error(result.error);
  return result.payload;
}

function errorOf(edits: ReviseEdit[]): string {
  const result = applyDesignEdits(base, edits);
  return 'error' in result ? result.error : '';
}

function changed(next: unknown): string[] {
  return solutionDesignProtocol.whatChanged(base, next as SubmitDesignInput);
}

function revise(over: Partial<ReviseBase> = {}): ReviseBase {
  return {
    baseRecordId: BASE,
    baseDigest: world.digest,
    basePayload: world.base,
    failedList: FAILED,
    ...over,
  };
}

describe("the narrative's `###` sub-parts", () => {
  it('cut at each heading outside a fence, the lead first, a repeated heading numbered', () => {
    expect(narrativeParts(NARRATIVE).map((part) => part.id)).toEqual([
      NARRATIVE_LEAD,
      'entry-point',
      'errors',
      'errors-2',
    ]);
    expect(narrativeParts(NARRATIVE)[1]?.text).toContain('### not a heading, inside a fence');
  });

  it('whatChanged names the sub-part an edit changed, never `approach` whole', () => {
    const next = applied([
      { op: 'replace', part: 'narrative errors', value: 'Errors propagate as a typed error.' },
    ]);
    expect(changed(next)).toEqual(['narrative errors']);
    const summary = applied([
      {
        op: 'replace',
        part: 'approach',
        value: { ...(designPartValue(base, 'approach') as object), summary: ['A new summary.'] },
      },
    ]);
    expect(changed(summary)).toEqual(['approach']);
    // The narrative stays as it was when `approach` is replaced without one.
    expect((summary['approach'] as { narrative: string }).narrative).toBe(NARRATIVE);
  });
});

describe('the design parts', () => {
  it('every authored part, in the vocabulary whatChanged reports — no protocol field, no answers', () => {
    const parts = designPartsOf(base);
    expect(parts).toEqual(
      expect.arrayContaining([
        'context',
        'goals',
        'approach',
        'narrative _lead',
        'narrative entry-point',
        'narrative errors',
        'narrative errors-2',
        'component P1',
        'component P2',
      ]),
    );
    for (const notPart of ['documentConformance', 'derivedRequirements', 'components', 'replies']) {
      expect(parts).not.toContain(notPart);
    }
  });

  it('an edit to one part leaves every other authored part unchanged', () => {
    const component = designPartValue(base, 'component P2') as Record<string, unknown>;
    const next = applied([
      {
        op: 'replace',
        part: 'component P2',
        value: { ...component, responsibility: ['Compute the second operation, typed.'] },
      },
    ]) as unknown as SubmitDesignInput;
    for (const part of designPartsOf(base).filter((candidate) => candidate !== 'component P2')) {
      expect(designPartValue(next, part), part).toEqual(designPartValue(base, part));
    }
    expect(changed(next)).toEqual(['component P2']);
  });

  it('insert, delete and order on a keyed list and on the narrative', () => {
    const component = designPartValue(base, 'component P2') as Record<string, unknown>;
    const inserted = applied([
      {
        op: 'insert',
        part: 'component P3',
        value: { ...component, key: 'P3', name: 'Third' },
        after: 'component P1',
      },
    ]);
    expect((inserted['components'] as { key: string }[]).map((c) => c.key)).toEqual([
      'P1',
      'P3',
      'P2',
    ]);
    const ordered = applied([{ op: 'order', part: 'components', order: ['P2', 'component P1'] }]);
    expect((ordered['components'] as { key: string }[]).map((c) => c.key)).toEqual(['P2', 'P1']);
    const narrative = applied([
      { op: 'delete', part: 'narrative errors-2' },
      {
        op: 'insert',
        part: 'narrative rollback',
        value: '### Rollback\n\nRevert the flag.',
        after: 'narrative entry-point',
      },
      { op: 'order', part: 'narrative', order: ['errors', 'rollback', 'entry-point'] },
    ]);
    expect(
      narrativeParts((narrative['approach'] as { narrative: string }).narrative).map((p) => p.id),
    ).toEqual([NARRATIVE_LEAD, 'errors', 'rollback', 'entry-point']);
  });

  it('a replaced sub-part keeps its heading when the text leaves it out', () => {
    const next = applied([
      { op: 'replace', part: 'narrative entry-point', value: 'Dispatches by name.' },
    ]);
    expect(
      String(
        designPartValue(next as unknown as SubmitDesignInput, 'narrative entry-point'),
      ).trimEnd(),
    ).toBe('### Entry point\n\nDispatches by name.');
  });

  it('refuses what cannot apply, naming why', () => {
    expect(errorOf([{ op: 'delete', part: 'component P9' }])).toMatch(/no `component P9`/u);
    expect(errorOf([{ op: 'replace', part: 'documentConformance', value: [] }])).toMatch(
      /envelope's own `documentConformance`/u,
    );
    expect(errorOf([{ op: 'replace', part: 'readyCheck', value: [] }])).toMatch(/not a part/u);
    expect(errorOf([{ op: 'replace', part: 'colour', value: 'red' }])).toMatch(/no part `colour`/u);
    expect(errorOf([{ op: 'order', part: 'components', order: ['P1'] }])).toMatch(/every part/u);
    expect(errorOf([{ op: 'insert', part: 'narrative new', value: 'No heading.' }])).toMatch(
      /starts with its `### ` heading/u,
    );
    expect(errorOf([{ op: 'insert', part: 'context', value: [] }])).toMatch(/already there/u);
  });
});

function renderedOf(output: Record<string, unknown>): Record<string, string> {
  // The designer's rendered sections, under `delivered` since doer-reviewer 2.6.
  return readDoerDelivery(output).delivered['renderedDocuments'] as Record<string, string>;
}

function sections(doc: string | undefined): string[] {
  return (doc ?? '').split('\n## ');
}

const design = () => getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);

describe('derived sections are recomputed from the merged design', () => {
  it("only the edited part's section of the rendered documents moves", async () => {
    const contract = design();
    const ctx = await contract.buildGateContext({
      worktreePath: world.worktree,
      crDocsDir: `${world.worktree}/_rogo/change-requests/CR-1-cr`,
      changeRequestId: 'cr-revise',
      activityRecordId: 'record-design-2',
      persister: new FakeArtifactPersister(world.store),
      priorOutputs: world.priorOutputs,
      phaseId: null,
      planPhaseId: null,
      stepParameters: { cycle: 2 },
    });
    const next = applied([
      { op: 'replace', part: 'goals', value: [...base.goals, 'Name the entry point.'] },
    ]);
    const before = renderedOf(contract.toOutput(base, ctx));
    const after = renderedOf(
      contract.toOutput((contract.storedSchema ?? contract.schema).parse(next), ctx),
    );
    expect(after['design.md']).toContain('Name the entry point.');
    const moved = sections(after['design.md']).filter(
      (section) => !sections(before['design.md']).includes(section),
    );
    expect(moved.map((section) => section.split('\n')[0])).toEqual(['Goals']);
    for (const doc of Object.keys(before).filter((name) => name !== 'design.md')) {
      // eslint-disable-next-line security/detect-object-injection -- a document name of the render
      expect(after[doc], doc).toBe(before[doc]);
    }
  });
});

describe('mergeRevise — the one merge', () => {
  // Stuck-gates B.2: the merge itself carries stale rows and committed deferred specs.
  // Phase 1 cleans the loaded base, rather than silently changing this operation.
  it('baseline: carries unsent document rows and deferred specs unchanged', () => {
    const documentConformance = [
      { documentId: 'rule.no-longer-delivered', status: 'not_applicable', reason: 'Old round.' },
    ];
    const deferredSpecs = ['apps/web/test/e2e/grafana-pricing-states.e2e.spec.ts'];
    const merge = mergeRevise(
      design(),
      { revise: revise({ basePayload: { ...world.base, documentConformance, deferredSpecs } }) },
      { base: { recordId: BASE, digest: world.digest }, edits: [] },
    );
    expect(merge).toMatchObject({
      kind: 'merged',
      payload: { documentConformance, deferredSpecs },
    });
  });

  it('passes a whole payload through unchanged', () => {
    const merge = mergeRevise(design(), { revise: revise() }, world.base);
    expect(merge).toEqual({ kind: 'whole', payload: world.base });
  });

  it("passes a contract's own `edits` field through when it is no doer that applies edits", () => {
    const review = getStructuredContract('design_review@1');
    const raw = { edits: ['a review field'] };
    expect(mergeRevise(review, {}, raw)).toEqual({ kind: 'whole', payload: raw });
  });

  it('refuses an envelope on a run that is no revise', () => {
    const merge = mergeRevise(design(), {}, { base: { recordId: BASE, digest: 'x' }, edits: [] });
    expect(merge).toMatchObject({ kind: 'refused', code: REVISE_WITHOUT_BASE });
  });

  it('refuses a stale base: another record, or the same record with another digest', () => {
    for (const ref of [
      { recordId: 'record-other', digest: world.digest },
      { recordId: BASE, digest: payloadDigest({ ...world.base, goals: ['changed'] }) },
    ]) {
      expect(mergeRevise(design(), { revise: revise() }, { base: ref, edits: [] })).toMatchObject({
        kind: 'refused',
        code: REVISE_STALE_BASE,
      });
    }
  });

  it('refuses an edit that cannot apply, and an envelope that fails its own shape', () => {
    const ref = { recordId: BASE, digest: world.digest };
    expect(
      mergeRevise(
        design(),
        { revise: revise() },
        { base: ref, edits: [{ op: 'delete', part: 'x' }] },
      ),
    ).toMatchObject({ kind: 'refused', code: REVISE_NOT_APPLIED });
    expect(mergeRevise(design(), { revise: revise() }, { edits: [] })).toMatchObject({
      kind: 'invalid',
    });
  });

  it('applies the edits, keeps `fixes`, drops what each delivery says for itself, merges answers', () => {
    const answers: DocumentConformance[] = [
      {
        documentId: 'rule.a',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'README.md' },
          { n: 2, status: 'not_applicable', reason: 'No.' },
        ],
      },
      {
        documentId: 'rule.b',
        status: 'holds',
        items: [{ n: 1, status: 'not_applicable', reason: 'No.' }],
      },
    ];
    const withBase = {
      ...world.base,
      documentConformance: answers,
      readyCheck: [{ ref: 'x', outcome: 'confirmed', proof: 'p' }],
    };
    const merge = mergeRevise(
      design(),
      { revise: revise({ basePayload: withBase }) },
      {
        base: { recordId: BASE, digest: world.digest },
        edits: [{ op: 'replace', part: 'goals', value: ['One goal.'] }],
        fixes: [{ part: 'goals', entries: [FAILED_ID], reason: 'Named.' }],
        documentConformance: [
          {
            documentId: 'rule.a',
            status: 'holds',
            items: [{ n: 2, status: 'holds', locator: 'README.md' }],
          },
        ],
      },
    );
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    expect(merge.payload['goals']).toEqual(['One goal.']);
    expect(merge.payload['fixes']).toEqual([
      { part: 'goals', entries: [FAILED_ID], reason: 'Named.' },
    ]);
    expect(merge.payload['readyCheck']).toBeUndefined();
    expect(merge.payload['documentConformance']).toEqual([
      {
        documentId: 'rule.a',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'README.md' },
          { n: 2, status: 'holds', locator: 'README.md' },
        ],
      },
      answers[1],
    ]);
  });

  it('mergeAnswers appends a new row and a new item', () => {
    expect(
      mergeAnswers(
        [{ documentId: 'a', status: 'holds', items: [{ n: 1 }] }],
        [
          { documentId: 'a', items: [{ n: 2 }] },
          { documentId: 'b', status: 'waived' },
        ],
      ),
    ).toEqual([
      { documentId: 'a', status: 'holds', items: [{ n: 1 }, { n: 2 }] },
      { documentId: 'b', status: 'waived' },
    ]);
  });
});

describe('carry: the answers a revise delivered as its base gave them', () => {
  it('names each unchanged answer and the base it came from; none without a revise', () => {
    const answering = {
      answersOf: (payload: { documentConformance: DocumentConformance[] }) =>
        payload.documentConformance,
    };
    const baseAnswers: DocumentConformance[] = [
      {
        documentId: 'rule.a',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'README.md' },
          { n: 2, status: 'not_applicable', reason: 'No.' },
        ],
      },
    ];
    const next: DocumentConformance[] = [
      {
        documentId: 'rule.a',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'README.md' },
          { n: 2, status: 'holds', locator: 'README.md' },
        ],
      },
    ];
    const ctx = { revise: revise({ basePayload: { documentConformance: baseAnswers } }) };
    expect(carriedAnswersOf(answering, { documentConformance: next }, ctx)).toEqual({
      from: BASE,
      obligations: ['rule.a#1'],
    });
    expect(carriedAnswersOf(answering, { documentConformance: next }, {})).toBeNull();
  });
});

describe('the revise variant (`contractForRun` with the run facts)', () => {
  it('a revise takes the envelope as its advertised and file schema; the whole design is still judged', async () => {
    const whole = await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, 'cr', () =>
      Promise.resolve(null),
    );
    const variant = await contractForRun(
      SOLUTION_DESIGN_CONTRACT_ID,
      'cr',
      () => Promise.resolve(null),
      {
        revise: true,
      },
    );
    expect(whole.revise).toBeUndefined();
    expect(variant.revise).toBeDefined();
    expect(variant.schema).toBe(whole.schema);
    expect(variant.storedSchema).toBe(whole.storedSchema);
    expect(variant.advertisedSchema).not.toBe(whole.advertisedSchema);
    // Built once.
    expect(
      await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, 'cr', () => Promise.resolve(null), {
        revise: true,
      }),
    ).toBe(variant);
    const section = outputSchemaSection(variant);
    expect(section).toContain('"edits"');
    expect(section).toContain('The whole payload — the shape of each part');
  });

  it('a whole payload never advertises `fixes`', async () => {
    const whole = await contractForRun(SOLUTION_DESIGN_CONTRACT_ID, 'cr', () =>
      Promise.resolve(null),
    );
    expect(outputSchemaSection(whole)).not.toContain('"fixes"');
    expect(outputSchemaSection(whole, 'file')).not.toContain('"fixes"');
  });
});

describe('the revise prompt section (3.1)', () => {
  it('names the base, the failed entry ids, the parts in bounds and their current values', () => {
    const text = renderReviseBrief({
      revise: revise(),
      adapter: solutionDesignProtocol,
      submitTool: 'submit_design',
      documents: ['_rogo/change-requests/CR-1-cr/design/design.md'],
    });
    expect(text).toContain(`\`${BASE}\``);
    expect(text).toContain(world.digest);
    expect(text).toContain(`\`${FAILED_ID}\``);
    expect(text).toContain('Do not redesign');
    expect(text).toContain('Parts the failed entries name (in bounds): `goals`');
    expect(text).toContain('`_rogo/change-requests/CR-1-cr/design/design.md`');
    expect(text).toContain('### The parts in bounds, as they are now');
    expect(partsInBounds(solutionDesignProtocol as never, revise())).toEqual(['goals']);
  });
});

function readyCtx(submitted: unknown): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'solution_architect',
    submitTool: 'mcp__rogo_solution_design__submit_design',
    submitted,
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted.',
    gateContext: { revise: revise() },
    followUpsSent: [],
    run: { stepParameters: { assuranceLevel: 2 }, priorOutputs: {} },
  };
}
describe('the ready turn on a revise (3.6)', () => {
  it('asks only about the failed obligations and the edited parts, and asks for the edits back', async () => {
    const variant = await contractForRun(
      SOLUTION_DESIGN_CONTRACT_ID,
      'cr',
      () => Promise.resolve(null),
      {
        revise: true,
      },
    );
    const check = readyForReviewCheckOf(variant);
    const next = {
      ...applied([{ op: 'replace', part: 'goals', value: ['Name the entry point.'] }]),
      documentConformance: [
        {
          documentId: 'rule.entry-point-named',
          status: 'holds',
          items: [{ n: 1, status: 'holds', locator: 'README.md' }],
        },
        {
          documentId: 'rule.other',
          status: 'holds',
          items: [{ n: 1, status: 'holds', locator: 'README.md' }],
        },
      ],
    };
    const finding = check?.check(readyCtx(next));
    expect(finding?.checkId).toBe(READY_FOR_REVIEW_CHECK_ID);
    expect(finding?.issued?.map((question) => question.ref)).toEqual([
      'rule.entry-point-named#1',
      'goals',
    ]);
    expect(finding?.message).toContain('This revise goes back to review next');
    // An edited part is asked which failed entry the edit fixes — never whether the rest of the
    // part still stands, which is the reviewer's to judge (verified-review-cycle 4.4).
    expect(finding?.message).toContain(
      '- `goals`: you edited this part. Which failed entry does the edit fix',
    );
    expect(finding?.message).not.toContain('still stand');
    expect(finding?.message).toContain('EVERY edit again');
    expect(finding?.message).toContain('not the whole payload');
    expect(finding?.message).not.toContain('rule.other');
  });

  it('asks about the risks and guesses the revise added or changed, and to try each fix', async () => {
    const { contract, ctx } = await revisionCase(
      SOLUTION_DESIGN_CONTRACT_ID,
      world.base,
      FAILED.at(0),
      1,
    );
    const risk = base.risks[0];
    if (risk === undefined) throw new Error('the base design has no risk');
    const next = {
      ...world.base,
      risks: [...base.risks, { ...risk, id: 'RISK-9', risk: 'The new fix drops the last row.' }],
    };
    const turn = (submitted: unknown) =>
      readyForReviewCheckOf(contract)?.check({ ...readyCtx(submitted), gateContext: ctx });
    const finding = turn(next);
    const refs = finding?.issued?.map((question) => question.ref) ?? [];
    expect(refs[0]).toBe('risk:RISK-9');
    expect(refs.filter((ref) => ref.startsWith('risk:') || ref.startsWith('guess:'))).toEqual([
      'risk:RISK-9',
    ]);
    expect(refs).toContain('response-1');
    expect(finding?.message).toContain('Do these first');
    expect(finding?.message).toContain('try the change now');
    const issuedBy = (submitted: unknown) => [
      { issuedAt: '2026-01-01T00:00:00.000Z', questions: [...(turn(submitted)?.issued ?? [])] },
    ];
    expect(stepQuestionsOpen(contract, next, issuedBy(next))).toBe(true);
    expect(stepQuestionsOpen(contract, world.base, issuedBy(world.base))).toBe(true);
    expect(stepQuestionsOpen(contract, { ...next, readyCheck: [] }, issuedBy(next))).toBe(false);
  });

  it('is not asked when nothing failed on an obligation and nothing was edited', async () => {
    const variant = await contractForRun(
      SOLUTION_DESIGN_CONTRACT_ID,
      'cr',
      () => Promise.resolve(null),
      {
        revise: true,
      },
    );
    expect(readyForReviewCheckOf(variant)?.check(readyCtx(world.base))).toBeNull();
  });
});

it.each([20, 21, 100])('both design levels answer %i findings with one edit', async (count) => {
  await expectRevision(SOLUTION_DESIGN_CONTRACT_ID, world.base, FAILED.at(0), count);
  const detail = nullDetailedDesignPayload('full', {
    highLevel: null,
    triage: { depth: 'full', requiredAnalyses: [] },
  });
  await expectRevision(DETAILED_DESIGN_CONTRACT_ID, detail, FAILED.at(0), count);
});

it('refuses the 101st finding instead of truncating its answers', async () => {
  const { contract, ctx } = await revisionCase(
    SOLUTION_DESIGN_CONTRACT_ID,
    world.base,
    FAILED.at(0),
    101,
  );
  expect(() => contract.nullRevise?.('full', ctx)).toThrow();
  const responses = ctx.revise.failedList.map((entry) => ({
    id: entry.origin.id,
    status: 'blocked',
    proof: 'Need access.',
  }));
  const raw = { base: { recordId: BASE, digest: world.digest }, edits: [], responses };
  expect(contract.advertisedSchema?.safeParse(raw).success).toBe(false);
  expect(mergeRevise(contract, ctx, raw).kind).toBe('invalid');
});

it('preserves disputes and blockers without edits, rechecks the binding and asks for the proof again', async () => {
  const { contract, ctx } = await revisionCase(
    SOLUTION_DESIGN_CONTRACT_ID,
    world.base,
    FAILED.at(0),
    2,
  );
  const responses = ctx.revise.failedList.map((entry, i) => ({
    id: entry.origin.id,
    status: i === 0 ? 'blocked' : 'disputed',
    proof: i === 0 ? 'Missing permission to read logs.' : 'The entry point is in goals, line 1.',
  }));
  const raw = { base: { recordId: BASE, digest: world.digest }, edits: [], responses };
  const result = mergeRevise(contract, ctx, raw);
  if (result.kind !== 'merged') throw new Error(JSON.stringify(result));
  const next = contract.schema.parse(result.payload);
  expect(reviseScopeFindings(contract, next, ctx)).toEqual([]);
  const finding = readyForReviewCheckOf(contract)?.check({ ...readyCtx(next), gateContext: ctx });
  expect(finding?.message).toContain('Include all `responses` again');
  for (const row of responses) expect(finding?.message).toContain(row.id);
  for (const bad of [
    responses.slice(1),
    [...responses, ...responses],
    [...responses, { ...responses.at(0), id: 'foreign' }],
    responses.map((row) => ({ ...row, status: 'fixed', parts: ['goals'] })),
  ]) {
    expect(reviseScopeFindings(contract, { ...result.payload, responses: bad }, ctx)).not.toEqual(
      [],
    );
  }
  expect(
    reviseScopeFindings(
      contract,
      { ...result.payload, responseBase: { ...raw.base, digest: 'stale' } },
      ctx,
    ),
  ).not.toEqual([]);
  expect(
    mergeRevise(contract, ctx, {
      ...raw,
      responses: responses.map((row) => ({ ...row, proof: ' ' })),
    }).kind,
  ).toBe('invalid');
});

it('binds one fixed finding to every changed part, never an unchanged or unlinked one', async () => {
  const { contract, ctx } = await revisionCase(
    SOLUTION_DESIGN_CONTRACT_ID,
    world.base,
    FAILED.at(0),
    1,
  );
  const id = ctx.revise.failedList.at(0)?.origin.id;
  const parts = ['goals', 'context'];
  const response = {
    id,
    status: 'fixed',
    parts,
    proof: 'Goals name the entry point and context identifies the caller.',
  };
  const raw = {
    base: { recordId: BASE, digest: world.digest },
    edits: parts.map((part) => ({ part, op: 'replace', value: ['The entry point is main().'] })),
    fixes: parts.map((part) => ({
      part,
      entries: [id],
      reason: 'Name the entry point for the caller.',
    })),
    responses: [response],
  };
  const result = mergeRevise(contract, ctx, raw);
  if (result.kind !== 'merged') throw new Error(JSON.stringify(result));
  const next = contract.schema.parse(result.payload);
  expect(reviseScopeFindings(contract, next, ctx)).toEqual([]);
  for (const bad of [['goals'], [...parts, 'risks'], [...parts, 'context']]) {
    expect(
      reviseScopeFindings(
        contract,
        { ...result.payload, responses: [{ ...response, parts: bad }] },
        ctx,
      ),
    ).toContainEqual(expect.objectContaining({ code: 'invalid_finding_response' }));
  }
});
