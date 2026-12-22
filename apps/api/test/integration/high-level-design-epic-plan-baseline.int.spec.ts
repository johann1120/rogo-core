// The high-level design baseline, an old-shape Epic plan and the "continue as an Epic" message
// (_plans/high-level-design/plan.md, Phase 0, steps 0.3 and 0.4), over HTTP against the fakes —
// no Postgres. Taken before any of the plan's changes. Never edited to pass: a phase that changes
// one of these names its intended diff.
//
//   0.3 — an Epic proposal in today's shape (no `highLevel`; frozen in
//         `test/_helpers/old-shape-epic.ts`, not built by the Null host, which a later phase may
//         change):
//         - approval re-parses the stored proposal (`IntakeService.ts:575`) and accepts it;
//         - the plan is recorded with the created change requests' ids in place of the keys
//           (`planWithIds`, `IntakeService.ts:1037-1050`): exactly the four key lists move,
//           every other field stays as written;
//         - the stored read returns it whole: the store's parse (`storedEpicPlanSchema`, a loose
//           object, `PrismaWorkItemStore.ts:316`) and the work item's change requests route
//           (`GET /api/work-items/:id/change-requests`, `plan.plan`).
//   0.4 — the message a hosted analyst is told when the work item became an Epic
//         (`continueAsEpic`, `IntakeService.ts:884-887`), with a repository newly checked out
//         and with none. Phase 3.3 (intended diff): the message gains the Epic's blocks after
//         today's sentence, read through `IntakePrompts.block` — here the harness fake's
//         placeholder, `<block:high-level-design>`, so grooming the block moves nothing here.

import { type Proposal, proposalSchema, storedEpicPlanSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nullProposal } from '../../src/change-requests/core/cr-intake/null-proposals.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { oldShapeEpicProposal } from '../_helpers/old-shape-epic.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
// The seeded interactive agent: `auto_session` on Claude Code.
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
// A second project and its repository, fixed so nothing in a golden moves between runs.
const OTHER_PROJECT = '00000000-0000-4000-8000-0000000000c1';
const OTHER_REPOSITORY = '00000000-0000-4000-8000-0000000000c2';
const OTHER_PRODUCT = '00000000-0000-4000-8000-0000000000c3';

interface IntakeRow {
  id: string;
  status: string;
  kind: string;
  verdict: string | null;
  submittedVersion: number | null;
}

// The change request ids an approval created, as `<C1>`, `<C2>`: what the golden shows.
const normalised = (value: unknown, idOf: ReadonlyMap<string, string>): unknown =>
  JSON.parse(
    JSON.stringify(value).replaceAll(/"([0-9a-f-]{36})"/g, (match, id: string) =>
      idOf.has(id) ? `"<${idOf.get(id) ?? ''}>"` : match,
    ),
  );

describe('the high-level design baseline: an old-shape Epic plan, continue as an Epic', () => {
  let h: TestHarness;

  const createWorkItem = async (body: Record<string, unknown> = {}) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: "Every invoice shows the customer's VAT number.",
        acceptanceCriteria: 'The invoice shows the VAT number\nNo VAT number, none shown',
        projectIds: [projectId],
        ...body,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string; updatedAt: string };
  };

  const createEpic = async () =>
    await createWorkItem({
      kind: 'epic',
      title: 'Refunds',
      description: 'A customer can be refunded.',
      acceptanceCriteria:
        'An invoice can be refunded\nThe admin lists every refund\nNo refund twice',
      projectIds: [projectId, OTHER_PROJECT],
    });

  const detail = async (id: string) => {
    const res = await request(h.app).get(`/api/cr-intake/intakes/${id}?customerId=${customerId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      intake: IntakeRow;
      proposal: { version: number; submitted: boolean; proposal: Proposal } | null;
    };
  };

  const post = (id: string, action: string, body: Record<string, unknown> = {}) =>
    request(h.app)
      .post(`/api/cr-intake/intakes/${id}/${action}`)
      .send({ customerId, ...body });

  const otherProduct = (): string => {
    const now = new Date();
    h.store.products.set(OTHER_PRODUCT, {
      id: OTHER_PRODUCT,
      customerId,
      name: 'Back office',
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    return OTHER_PRODUCT;
  };

  const secondRepository = (productId: string = TEST_IDS.productId): void => {
    const now = new Date();
    h.store.projects.set(OTHER_PROJECT, {
      id: OTHER_PROJECT,
      productId,
      name: 'Admin',
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    h.store.repositories.set(OTHER_REPOSITORY, {
      id: OTHER_REPOSITORY,
      projectId: OTHER_PROJECT,
      name: 'admin',
      description: null,
      repoUrl: 'https://example.com/admin.git',
      defaultBranch: 'main',
      clonePath: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    h.intake.checkouts.addRepository(OTHER_REPOSITORY, 'admin');
  };

  // An Epic intake run headless to `submitted`, then the frozen old-shape proposal submitted as
  // its next version, the way a proposal stored before the plan sits in the store.
  const submittedOld = async () => {
    secondRepository();
    const epic = await createEpic();
    const started = await request(h.app)
      .post('/api/cr-intake/intakes')
      .send({ customerId, workItemId: epic.id });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    await h.intake.launcher.settled();
    const id = (started.body.data as IntakeRow).id;
    expect((await detail(id)).intake).toMatchObject({ kind: 'epic', status: 'submitted' });
    const old = oldShapeEpicProposal({ first: repositoryId, second: OTHER_REPOSITORY });
    const added = await h.intake.store.addProposal(id, {
      proposal: old,
      changed: [],
      submitted: true,
      verdict: 'proceed',
    });
    return { epic, id, old, version: added.version };
  };

  // A hosted intake on a Request that submits needs_epic, then the work item made an Epic with
  // the projects given, and the intake continued.
  const continued = async (projectIds: string[]) => {
    secondRepository(otherProduct());
    const item = await createWorkItem();
    const started = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .send({
        customerId,
        workItemId: item.id,
        assignments: [{ activityType: 'cr_intake', agentId: HOSTED_AGENT }],
      });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = (started.body.data as IntakeRow).id;
    const key = `cr-intake:${id}`;
    const workItem = await getWorkItemReader().get(customerId, item.id, EVERYONE);
    if (workItem === null) throw new Error('no work item');
    await h.intake.sessions.call(key, 'submit_proposal', nullProposal('needs_epic', workItem));
    expect((await detail(id)).intake).toMatchObject({
      status: 'submitted',
      verdict: 'needs_epic',
    });

    const current = await request(h.app).get(`/api/work-items/${item.id}?customerId=${customerId}`);
    const converted = await request(h.app)
      .post(`/api/work-items/${item.id}/convert-to-epic`)
      .send({ customerId, projectIds, updatedAt: current.body.data.updatedAt });
    expect(converted.status, JSON.stringify(converted.body)).toBe(200);

    const before = h.intake.sessions.sent.length;
    const res = await post(id, 'continue-as-epic');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const told = h.intake.sessions.sent.slice(before).filter((s) => s.key === key);
    expect(told).toHaveLength(1);
    return told[0]?.text ?? '';
  };

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
    vi.restoreAllMocks();
  });

  describe('0.3 — an old-shape Epic plan', () => {
    it('is the old shape, and the proposal schema reads it without dropping a field', () => {
      const old = oldShapeEpicProposal({ first: repositoryId, second: OTHER_REPOSITORY });
      const plan = old['epicPlan'] as Record<string, unknown>;
      expect(plan).not.toHaveProperty('highLevel');
      expect(Object.keys(plan)).toMatchInlineSnapshot(`
        [
          "goals",
          "nonGoals",
          "entities",
          "contracts",
          "designDecisions",
          "quality",
          "risks",
          "rollout",
          "components",
          "relations",
          "waves",
        ]
      `);
      expect(proposalSchema.parse(old)).toEqual(old);
    });

    it('approval re-parses it, creates both change requests and records the plan with their ids', async () => {
      const { epic, id, old, version } = await submittedOld();
      expect((await detail(id)).proposal).toMatchObject({ version, submitted: true });

      const res = await post(id, 'approve', { version });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const made = res.body.data as { key: string; changeRequestId: string; started: boolean }[];
      expect(made.map((c) => [c.key, c.started])).toEqual([
        ['C1', false],
        ['C2', false],
      ]);
      const keyOf = new Map(made.map((c) => [c.changeRequestId, c.key]));

      const stored = await getWorkItemChangeRequests().planOf(epic.id);
      if (stored === null) throw new Error('no plan recorded');
      expect(stored.version).toBe(1);
      // Only the keys move to ids — the four key lists — and nothing else is touched.
      const expected = JSON.parse(
        JSON.stringify(old['epicPlan']).replaceAll(/"(C\d+)"/g, '"<$1>"'),
      ) as unknown;
      expect(normalised(stored.plan, keyOf)).toEqual(expected);
      expect(normalised(stored.plan, keyOf)).toMatchSnapshot();
    });

    it('the stored read returns it whole: the store parse and the change requests route', async () => {
      const { epic, id, version } = await submittedOld();
      expect((await post(id, 'approve', { version })).status).toBe(200);
      const stored = await getWorkItemChangeRequests().planOf(epic.id);
      if (stored === null) throw new Error('no plan recorded');
      const asJson = structuredClone(stored.plan) as unknown;

      // As `PrismaWorkItemStore` reads the row: a loose object that keeps every field.
      expect(storedEpicPlanSchema.parse(asJson)).toEqual(asJson);

      const res = await request(h.app).get(
        `/api/work-items/${epic.id}/change-requests?customerId=${customerId}`,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.plan).toMatchObject({ version: 1 });
      expect(res.body.data.plan.plan).toEqual(asJson);
    });
  });

  describe('0.4 — the message when the work item became an Epic', () => {
    it('with a repository newly checked out', async () => {
      expect(await continued([OTHER_PROJECT])).toMatchInlineSnapshot(
        `
          "The work item is now E-1, an Epic, and admin is checked out beside the others. Shape its plan — goals, components, how they relate, contracts, decisions, quality, risks, rollout, waves — and the change requests that implement it; then submit.

          <block:high-level-design>"
        `,
      );
    });

    it('with none', async () => {
      expect(await continued([])).toMatchInlineSnapshot(
        `
          "The work item is now E-1, an Epic. Shape its plan — goals, components, how they relate, contracts, decisions, quality, risks, rollout, waves — and the change requests that implement it; then submit.

          <block:high-level-design>"
        `,
      );
    });
  });
});
