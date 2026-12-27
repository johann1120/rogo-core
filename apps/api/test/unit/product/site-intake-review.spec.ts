import { randomUUID } from 'node:crypto';
import { type Proposal, proposalSchema } from '@rogo/api-schemas';
import { type SiteRequestDetail, siteIntakeReviewSchema } from '@rogo/site-api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ServiceIntakeActions } from '../../../src/change-requests/core/cr-intake/intake-actions.js';
import { FakeIntakeStore } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import {
  type NewQuestion,
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import {
  componentKey,
  SiteFunctionalAreas,
  UNNAMED_COMPONENT,
} from '../../../src/product/core/site/site-functional-areas.js';
import { SiteIntakeReview } from '../../../src/product/core/site/site-intake-review.js';
import type { SiteWorkPlace } from '../../../src/product/core/site/site-requests.js';
import { SiteWriteRefused } from '../../../src/product/core/site/site-writes.js';
import { Viewer } from '../../../src/shared/core/domain/access-scope.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeRepositoryFunctionalAreas } from '../../../src/work-tracking/core/ports/__fakes__/FakeRepositoryFunctionalAreas.js';

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const PRODUCT = randomUUID();
const OTHER_PRODUCT = randomUUID();
const PROJECT = randomUUID();
const OTHER_PROJECT = randomUUID();
const REPO = randomUUID();
const OUTSIDE_REPO = randomUUID();
const REQUEST = randomUUID();
const ME = { personId: randomUUID() };
const VIEWER = Viewer.system(null);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PATH = /(?:^|\s)(?:apps|src|packages)\/|\.tsx?\b/;

function changeRequest(
  key: string,
  over: Partial<Proposal['changeRequests'][number]> = {},
): Proposal['changeRequests'][number] {
  return {
    key,
    repositoryId: REPO,
    title: `Export invoices ${key}`,
    covers: ['DW1'],
    after: [],
    requirements: [
      {
        id: 'R1',
        title: 'Export',
        type: 'functional',
        statement: ['The export holds every invoice.'],
        acceptanceCriteria: [
          { id: 'R1-AC1', criterion: 'Every invoice is in the file.', shape: 'example' },
        ],
        derivedFrom: 'DW1',
      },
      {
        id: 'R2',
        title: 'Format',
        type: 'functional',
        statement: ['The file is a PDF.'],
        acceptanceCriteria: [{ id: 'R2-AC1', criterion: 'It opens as a PDF.', shape: 'example' }],
        derivedFrom: 'CR-42/R3',
      },
    ],
    scope: { in: ['The invoice export'], out: ['Credit notes'] },
    areas: [
      { area: 'getting-paid', role: 'primary', reason: 'Invoices live here.' },
      { area: 'unmapped', role: 'touched', reason: 'A helper.' },
    ],
    constraints: [{ constraint: 'Keep the old link working', why: ['Customers bookmarked it.'] }],
    openQuestions: [],
    smells: [],
    ...over,
  };
}

function proposal(over: Partial<Proposal> = {}): Proposal {
  return proposalSchema.parse({
    verdict: { outcome: 'proceed', reason: ['It is one change.'] },
    understood: ['Every invoice can be exported.', 'Only as a PDF.'],
    changeRequests: [changeRequest('C1')],
    decisions: [
      { id: 'D1', decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'owner' },
    ],
    notes: {},
    ...over,
  });
}

function question(id: string, batch: number, over: Partial<NewQuestion> = {}): NewQuestion {
  return {
    id,
    batch,
    question: `${id}?`,
    why: 'It sets the scope.',
    affects: ['C1.scope'],
    location: 'apps/api/src/invoices/export.ts:12',
    options: [
      { id: 'a', label: 'All', detail: 'Every invoice' },
      { id: 'b', label: 'PDF', detail: 'Only PDF' },
    ],
    level: 'product',
    ...over,
  };
}

describe('SiteIntakeReview', () => {
  let store: FakeIntakeStore;
  let areas: FakeRepositoryFunctionalAreas;
  let detail: SiteRequestDetail | null;
  let memberIds: string[];
  let answers: boolean;

  const place = (): SiteWorkPlace => ({
    customerId: CUSTOMER,
    productId: PRODUCT,
    projectIds: null,
    canAnswer: () => Promise.resolve(answers),
  });

  const service = () =>
    new SiteIntakeReview({
      requests: () => ({
        one: () => Promise.resolve(detail),
        memberIds: () => Promise.resolve(memberIds),
      }),
      intake: () => new ServiceIntakeActions(),
      areas: () =>
        new SiteFunctionalAreas({
          org: new FakeOrgDirectory({
            clients: [{ id: CLIENT, name: 'Client' }],
            customers: [{ id: CUSTOMER, clientId: CLIENT, name: 'Customer' }],
            products: [
              {
                id: PRODUCT,
                customerId: CUSTOMER,
                name: 'Billing',
                projects: [{ id: PROJECT, productId: PRODUCT, name: 'Invoicing' }],
              },
              {
                id: OTHER_PRODUCT,
                customerId: CUSTOMER,
                name: 'Other',
                projects: [{ id: OTHER_PROJECT, productId: OTHER_PRODUCT, name: 'Elsewhere' }],
              },
            ],
            repositories: [
              { id: REPO, projectId: PROJECT, name: 'billing-api', defaultBranch: 'main' },
              {
                id: OUTSIDE_REPO,
                projectId: OTHER_PROJECT,
                name: 'other-api',
                defaultBranch: 'main',
              },
            ],
          }),
          areas: () => areas,
        }),
    });

  const request = (over: Partial<SiteRequestDetail> = {}): SiteRequestDetail =>
    ({
      id: REQUEST,
      number: 'RQ-7',
      kind: 'request',
      title: 'Export invoices',
      projectIds: [PROJECT],
      status: {},
      ...over,
    }) as SiteRequestDetail;

  async function intake(workItemId = REQUEST, ref = 'RQ-7') {
    return store.create({
      customerId: CUSTOMER,
      workItemId,
      workItemRef: ref,
      kind: 'request',
      mode: 'headless',
      pinned: { [REPO]: 'a'.repeat(40) },
      doneWhen: [{ id: 'DW1', text: 'The export holds every invoice' }],
      workItemVersion: new Date('2026-12-22T10:00:00.000Z'),
      workItemDigest: 'd'.repeat(64),
      createdBy: 'ops@example.com',
    });
  }

  async function submit(id: string, value: Proposal = proposal(), changed: string[] = []) {
    await store.addProposal(id, {
      proposal: value,
      changed,
      submitted: true,
      verdict: value.verdict.outcome,
    });
  }

  const of = () => service().of(place(), ME, REQUEST, VIEWER);
  const one = async () => {
    const reviews = await of();
    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    if (review === undefined) throw new Error('no review');
    return siteIntakeReviewSchema.parse(review);
  };

  beforeEach(() => {
    store = new FakeIntakeStore();
    registerIntakeStore(store);
    areas = new FakeRepositoryFunctionalAreas().set(REPO, {
      status: 'ok',
      headSha: 'a',
      messages: [],
      areas: [{ id: 'getting-paid', name: 'Getting paid', purpose: 'Invoices.', parent: null }],
    });
    detail = request();
    memberIds = [REQUEST];
    answers = true;
  });

  afterEach(() => {
    resetIntakeStore();
  });

  describe('whose request it is', () => {
    it('refuses a request the person cannot read at this place', async () => {
      detail = null;
      await intake();
      await expect(of()).rejects.toEqual(new SiteWriteRefused('NOT_FOUND'));
    });

    it('gives an idea, and a request with no intake, no review', async () => {
      expect(await of()).toEqual([]);
      detail = request({ kind: 'idea' });
      await intake();
      expect(await of()).toEqual([]);
    });

    it('gives a cancelled intake no review', async () => {
      const { id } = await intake();
      await store.setStatus(id, 'cancelled');
      expect(await of()).toEqual([]);
    });
  });

  describe('the states', () => {
    it('no version yet: the stage only', async () => {
      await intake();
      expect(await one()).toEqual({
        member: { id: REQUEST, title: 'Export invoices', number: 'RQ-7' },
        stage: { steps: ['Reading the code', 'Questions', 'Review', 'Approved'], current: 0 },
        intake: { state: 'reading' },
        version: null,
        verdict: null,
        understood: [],
        changeRequests: [],
        decisions: [],
        changes: {},
      });
    });

    it('draft N: parts may be missing, a change request may hold only its key', async () => {
      const { id } = await intake();
      await store.setStatus(id, 'drafting');
      await store.addProposal(id, { proposal: { understood: ['One fact.'] }, changed: [] });
      await store.addProposal(id, {
        proposal: { understood: ['One fact.'], changeRequests: [{ key: 'C1' }] },
        changed: ['C1'],
      });
      const review = await one();
      expect(review.intake).toEqual({ state: 'drafting' });
      expect(review.version).toEqual({ number: 2, state: 'draft' });
      expect(review.verdict).toBeNull();
      expect(review.understood).toEqual(['One fact.']);
      expect(review.changeRequests).toEqual([
        {
          key: 'C1',
          project: null,
          title: null,
          requirements: [],
          scope: { in: [], out: [] },
          components: [],
          constraints: [],
        },
      ]);
      expect(review.changes).toEqual({ C1: { by: 'analyst' } });
    });

    it('submitted: the whole proposal in product words', async () => {
      const { id } = await intake();
      await submit(id);
      const review = await one();
      expect(review.stage.current).toBe(2);
      expect(review.intake).toEqual({ state: 'submitted' });
      expect(review.version).toEqual({ number: 1, state: 'submitted' });
      expect(review.verdict).toEqual({ outcome: 'proceed', reason: ['It is one change.'] });
      expect(review.understood).toEqual(['Every invoice can be exported.', 'Only as a PDF.']);
      expect(review.changeRequests).toEqual([
        {
          key: 'C1',
          project: 'Invoicing',
          title: 'Export invoices C1',
          requirements: [
            {
              id: 'R1',
              title: 'Export',
              statement: ['The export holds every invoice.'],
              acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'Every invoice is in the file.' }],
              from: 'DW1',
            },
            {
              id: 'R2',
              title: 'Format',
              statement: ['The file is a PDF.'],
              acceptanceCriteria: [{ id: 'R2-AC1', criterion: 'It opens as a PDF.' }],
            },
          ],
          scope: { in: ['The invoice export'], out: ['Credit notes'] },
          components: [
            { key: componentKey(REPO, 'getting-paid'), label: 'Getting paid', primary: true },
          ],
          constraints: [
            { constraint: 'Keep the old link working', why: ['Customers bookmarked it.'] },
          ],
        },
      ]);
      expect(review.decisions).toEqual([
        { decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'you' },
      ]);
    });

    it('revising after a submission is never "submitted", though the newest version is the old submission', async () => {
      const { id } = await intake();
      await submit(id);
      await store.setStatus(id, 'drafting');
      const review = await one();
      expect(review.intake).toEqual({ state: 'revising' });
      expect(review.version).toEqual({ number: 1, state: 'submitted' });
    });

    it.each([
      ['asking', 'questions', 1],
      ['approving', 'approving', 2],
      ['approved', 'approved', 4],
      ['closed', 'closed', 2],
    ] as const)('%s reads as %s', async (status, state, current) => {
      const { id } = await intake();
      await submit(id);
      await store.setStatus(id, status);
      const review = await one();
      expect(review.intake).toEqual({ state });
      expect(review.stage.current).toBe(current);
    });

    it('failed carries no reason', async () => {
      const { id } = await intake();
      await store.setStatus(id, 'failed', { failureReason: 'ZodError at apps/api/src/x.ts' });
      const review = await one();
      expect(review.intake).toEqual({ state: 'failed' });
      expect(JSON.stringify(review)).not.toContain('ZodError');
    });
  });

  describe('the verdict', () => {
    it('a reject verdict with its reasons and no change requests', async () => {
      const { id } = await intake();
      await submit(
        id,
        proposal({
          verdict: { outcome: 'reject', reason: ['It already works that way.'] },
          changeRequests: [],
        }),
      );
      const review = await one();
      expect(review.verdict).toEqual({ outcome: 'reject', reason: ['It already works that way.'] });
      expect(review.changeRequests).toEqual([]);
    });

    it('a duplicate names the request, never a change request by repository', async () => {
      const { id } = await intake();
      await submit(
        id,
        proposal({
          verdict: {
            outcome: 'duplicate_of',
            reason: ['Asked before.'],
            duplicateOf: { workItem: 'RQ-3', changeRequest: { repositoryId: REPO, number: 12 } },
          },
          changeRequests: [],
        }),
      );
      expect((await one()).verdict).toEqual({
        outcome: 'duplicate_of',
        reason: ['Asked before.'],
        duplicateOf: 'RQ-3',
      });
    });
  });

  describe('the badge per part', () => {
    it('changed by the analyst, by a comment, by an answer the site showed', async () => {
      const { id } = await intake();
      await store.upsertQuestions(id, [question('Q1', 1)]);
      await store.answer(id, [{ questionId: 'Q1', answer: { optionId: 'b' } }], 'ada');
      await store.addComment(id, { anchor: 'understood', text: 'Not quite.', by: 'ada' });
      await submit(id, proposal(), ['C1.scope', 'understood', 'decisions', 'C1.areas']);
      expect((await one()).changes).toEqual({
        understood: { by: 'comment' },
        decisions: { by: 'analyst' },
        'C1.scope': { by: 'answer', question: 'Q1' },
        'C1.components': { by: 'analyst' },
      });
    });

    it('an answer to a question the site did not show carries no question', async () => {
      const { id } = await intake();
      await store.upsertQuestions(id, [
        question('Q1', 1),
        question('Q2', 1, { level: 'technical', affects: ['C1.R1'] }),
      ]);
      await store.answer(
        id,
        [
          { questionId: 'Q1', answer: { optionId: 'b' } },
          { questionId: 'Q2', answer: { text: 'Yes' } },
        ],
        'ops',
      );
      await submit(id, proposal(), ['C1.scope', 'C1.R1']);
      expect((await one()).changes).toEqual({
        'C1.scope': { by: 'answer' },
        'C1.requirements': { by: 'answer' },
      });
    });

    it("an edit to what the owner needs marks the requirements; one to intake's own does not", async () => {
      const needs = [
        {
          id: 'R1',
          title: 'Export every invoice',
          type: 'functional' as const,
          statement: ['Every invoice can be exported.'],
          acceptanceCriteria: [
            { id: 'R1-AC1', criterion: 'The file holds each one.', shape: 'example' as const },
          ],
        },
      ];
      const { id } = await intake();
      await submit(id, proposal({ needs }), ['needs']);
      const edited = await one();
      expect(edited.changes).toEqual({ 'C1.requirements': { by: 'analyst' } });
      expect(edited.changeRequests[0]?.requirements.map((r) => r.title)).toEqual([
        'Export every invoice',
      ]);

      await submit(id, proposal({ needs }), ['C1.requirements', 'C1.scope']);
      expect((await one()).changes).toEqual({ 'C1.scope': { by: 'analyst' } });

      await submit(id, proposal(), ['C1.requirements']);
      expect((await one()).changes).toEqual({ 'C1.requirements': { by: 'analyst' } });
    });

    it('an answer shows no question to a person who may not answer', async () => {
      answers = false;
      const { id } = await intake();
      await store.upsertQuestions(id, [question('Q1', 1)]);
      await store.answer(id, [{ questionId: 'Q1', answer: { optionId: 'b' } }], 'ada');
      await submit(id, proposal(), ['C1.scope']);
      expect((await one()).changes).toEqual({ 'C1.scope': { by: 'answer' } });
    });

    it('needs the person only with cr.answer on a product-level batch', async () => {
      const { id } = await intake();
      await store.addProposal(id, { proposal: proposal(), changed: [] });
      await store.upsertQuestions(id, [question('Q1', 1)]);
      await store.setStatus(id, 'asking');
      expect((await one()).changes).toEqual({ 'C1.scope': { by: 'needs' } });
      answers = false;
      expect((await one()).changes).toEqual({ 'C1.scope': { by: 'delivery' } });
    });

    it('a batch with a technical question is with the delivery team', async () => {
      const { id } = await intake();
      await store.addProposal(id, { proposal: proposal(), changed: [] });
      await store.upsertQuestions(id, [
        question('Q1', 1),
        question('Q2', 1, { level: 'technical', affects: ['understood'] }),
      ]);
      await store.setStatus(id, 'asking');
      expect((await one()).changes).toEqual({
        understood: { by: 'delivery' },
        'C1.scope': { by: 'delivery' },
      });
    });
  });

  describe('the decisions', () => {
    it('keeps a stored decision the draft leaves out, each with its source in product words', async () => {
      const { id } = await intake();
      await store.upsertDecisions(id, [
        { id: 'D1', decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'owner' },
        {
          id: 'D2',
          decision: 'Paging',
          chosen: 'None',
          reason: 'The list is short',
          source: 'code',
        },
        {
          id: 'D3',
          decision: 'File name',
          chosen: 'invoices',
          reason: 'Nobody said',
          source: 'default',
        },
        { id: 'D4', decision: 'Locale', chosen: 'en', reason: 'From RQ-3', source: 'carried' },
        {
          id: 'D-shape',
          decision: 'Its shape',
          chosen: 'epic',
          reason: 'You said',
          source: 'owner',
        },
      ]);
      await store.setStatus(id, 'drafting');
      await store.addProposal(id, {
        proposal: {
          decisions: [
            { id: 'D1', decision: 'Which format', chosen: 'CSV', reason: 'Old', source: 'default' },
            {
              id: 'D5',
              decision: 'Sorting',
              chosen: 'By date',
              reason: 'Usual',
              source: 'default',
            },
          ],
        },
        changed: [],
      });
      expect((await one()).decisions).toEqual([
        { decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'you' },
        { decision: 'Paging', chosen: 'None', reason: 'The list is short', source: 'code' },
        { decision: 'File name', chosen: 'invoices', reason: 'Nobody said', source: 'assumed' },
        { decision: 'Locale', chosen: 'en', reason: 'From RQ-3', source: 'carried' },
        {
          decision: 'Its shape',
          chosen: 'It goes on as an Epic',
          reason: 'You said',
          source: 'you',
        },
        { decision: 'Sorting', chosen: 'By date', reason: 'Usual', source: 'assumed' },
      ]);
    });

    it('a requirement derived from a decision says so', async () => {
      const { id } = await intake();
      const cr = changeRequest('C1');
      const [first, ...rest] = cr.requirements;
      if (first === undefined) throw new Error('no requirement');
      await submit(
        id,
        proposal({
          changeRequests: [{ ...cr, requirements: [{ ...first, derivedFrom: 'D1' }, ...rest] }],
        }),
      );
      const [shown] = (await one()).changeRequests;
      expect(shown?.requirements.map((requirement) => requirement.from)).toEqual(['D1', undefined]);
    });
  });

  describe('an Epic', () => {
    it('shows the plan summary: goals, non-goals, risks and the waves as ordered keys', async () => {
      const { id } = await intake();
      await store.setStatus(id, 'drafting');
      await store.addProposal(id, {
        proposal: {
          changeRequests: [{ key: 'C1' }, { key: 'C2' }, { key: 'C3' }],
          epicPlan: {
            goals: ['Export everything.'],
            nonGoals: ['No imports.'],
            risks: [{ risk: 'Large files', mitigation: 'Stream them' }],
            waves: [
              { changeRequests: ['C1', 'C2'], why: 'Independent.' },
              { changeRequests: ['C3'], why: 'Needs both.' },
            ],
            components: [
              {
                key: 'K1',
                name: 'Exporter',
                role: 'Writes files',
                repositoryId: REPO,
                change: 'new',
                implementedBy: ['C1'],
              },
            ],
          },
        },
        changed: ['plan.waves'],
      });
      const review = await one();
      expect(review.plan).toEqual({
        goals: ['Export everything.'],
        nonGoals: ['No imports.'],
        risks: [{ risk: 'Large files', mitigation: 'Stream them' }],
        waves: [['C1', 'C2'], ['C3']],
      });
      expect(review.changes).toEqual({ 'plan.waves': { by: 'analyst' } });
    });
  });

  describe('a grouped request', () => {
    it('gives one review per member with an intake, in member order, each with its own C1', async () => {
      const second = randomUUID();
      const third = randomUUID();
      memberIds = [REQUEST, second, third];
      detail = request({
        status: {
          parts: [
            { id: REQUEST, title: 'The api part' },
            { id: second, title: 'The web part' },
            { id: third, title: 'The docs part' },
          ],
        } as unknown as SiteRequestDetail['status'],
      });
      const first = await intake(REQUEST, 'RQ-7');
      await submit(first.id);
      const other = await intake(second, 'RQ-8');
      await submit(other.id, proposal({ changeRequests: [changeRequest('C1', { title: 'Web' })] }));
      const reviews = await of();
      expect(reviews.map((review) => review.member)).toEqual([
        { id: REQUEST, title: 'The api part', number: 'RQ-7' },
        { id: second, title: 'The web part', number: 'RQ-8' },
      ]);
      expect(
        reviews.map((review) => review.changeRequests.map((cr) => [cr.key, cr.title])),
      ).toEqual([[['C1', 'Export invoices C1']], [['C1', 'Web']]]);
    });
  });

  describe('labels', () => {
    it('the map’s name, a new area’s own name, unmapped left out, otherwise a neutral label and never the id', async () => {
      const { id } = await intake();
      await submit(
        id,
        proposal({
          changeRequests: [
            changeRequest('C1', {
              areas: [
                { area: 'getting-paid', role: 'touched', reason: 'r' },
                {
                  area: 'reminders',
                  role: 'primary',
                  reason: 'r',
                  status: 'new',
                  name: 'Payment reminders',
                  purpose: 'Reminds customers.',
                },
                { area: 'unmapped', role: 'touched', reason: 'r' },
                { area: 'billing', role: 'touched', reason: 'r' },
              ],
            }),
          ],
        }),
      );
      const [cr] = (await one()).changeRequests;
      expect(cr?.components).toEqual([
        { key: componentKey(REPO, 'getting-paid'), label: 'Getting paid', primary: false },
        { key: componentKey(REPO, 'reminders'), label: 'Payment reminders', primary: true },
        { key: componentKey(REPO, 'billing'), label: UNNAMED_COMPONENT, primary: false },
      ]);
    });

    it('a repository outside the place’s product shows no project name and no components', async () => {
      areas.withAreas(OUTSIDE_REPO, ['getting-paid']);
      const { id } = await intake();
      await submit(
        id,
        proposal({ changeRequests: [changeRequest('C1', { repositoryId: OUTSIDE_REPO })] }),
      );
      const [cr] = (await one()).changeRequests;
      expect(cr).toMatchObject({ project: null, components: [] });
    });
  });

  it('nothing internal in the structured fields: no uuid but the member id, no path', async () => {
    const { id } = await intake();
    await store.upsertQuestions(id, [question('Q1', 1)]);
    await store.answer(id, [{ questionId: 'Q1', answer: { optionId: 'b' } }], 'ada');
    await store.upsertDecisions(id, [
      {
        id: 'D1',
        decision: 'Which format',
        chosen: 'PDF',
        reason: 'Asked for',
        source: 'code',
        location: 'apps/api/src/invoices/export.ts:40',
      },
    ]);
    await submit(
      id,
      proposal({
        changeRequests: [
          changeRequest('C1', {
            smells: [
              {
                code: 'vague_term',
                where: 'description',
                excerpt: 'fast',
                suggestedRewrite: 'under a second',
              },
            ],
          }),
        ],
        notes: { internal: 'apps/api/src/invoices' },
      }),
      ['C1.scope'],
    );
    const review = await one();
    const structured: string[] = [];
    const walk = (value: unknown, key: string): void => {
      if (typeof value === 'string') structured.push(`${key}=${value}`);
      else if (Array.isArray(value)) for (const entry of value) walk(entry, key);
      else if (value !== null && typeof value === 'object')
        for (const [name, entry] of Object.entries(value)) {
          structured.push(`key=${name}`);
          walk(entry, name);
        }
    };
    walk({ ...review, member: { ...review.member, id: '' } }, '');
    expect(structured.filter((entry) => UUID.test(entry) || PATH.test(entry))).toEqual([]);
    const text = JSON.stringify(review);
    for (const hidden of [
      REPO,
      'getting-paid',
      '"location"',
      '"smells"',
      '"pinned"',
      '"notes"',
      'export.ts',
    ])
      expect(text).not.toContain(hidden);
    expect(Object.keys(review).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'changeRequests',
      'changes',
      'decisions',
      'intake',
      'member',
      'stage',
      'understood',
      'verdict',
      'version',
    ]);
  });
});
