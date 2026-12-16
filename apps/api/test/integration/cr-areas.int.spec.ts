// `PATCH /api/change-requests/:id/areas` — the operator's correction to the
// code-map classification.
//
// The assertion that matters is the write-through: the areas must land on the
// intake activity's `outputData`, because that is where read scope, document
// selection, the design-triage rigor floor and the commit scope verdict read
// a CR's areas from. A test that only checked `metadata` would pass on an
// implementation that lied to every agent.

import type { CompiledDocument } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { areasFromPriorOutputs } from '../../src/change-requests/core/domain/cr-areas.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { resolveCrDocumentProfile } from '../../src/governance/core/document-driven-governance/resolve.js';
import { getDocumentCatalog } from '../../src/governance/core/ports/DocumentCatalog.port.js';
import type { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

// A two-area code map on the repo's default branch — the same index the
// picker offers, so the operator can only pick what this then accepts.
const POLICY_INVOICING =
  'functionalArea: invoicing\nname: Invoices\npurpose: Billing the customer\n';
const POLICY_DASHBOARD = 'functionalArea: dashboard\nname: Dashboard\npurpose: What you are owed\n';

function seedCodeMap(harness: TestHarness): void {
  harness.store.branchFiles.set(
    `${TEST_IDS.repositoryId}:develop`,
    new Map([
      ['server/invoices/_rogo/policy.yaml', POLICY_INVOICING],
      ['server/dashboard/_rogo/policy.yaml', POLICY_DASHBOARD],
    ]),
  );
}

async function crWithIntake(
  harness: TestHarness,
  outputData: Record<string, unknown>,
): Promise<string> {
  // A draft with no intake record of its own: this spec writes the one it
  // needs. Made through the service, as the create route is gone (chunk 4f).
  const draft = await getChangeRequestService().create(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Record payments',
      requirements: 'Let someone record a payment against an invoice.',
    },
    'tester',
  );
  const crId = draft.id;
  const now = new Date();
  harness.store.activityRecords.set('rec-intake', {
    id: 'rec-intake',
    changeRequestId: crId,
    phaseId: null,
    activityType: 'request_intake',
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return crId;
}

const CORRECTION = [
  { area: 'invoicing', role: 'primary', reason: 'this is where invoices live' },
  { area: 'dashboard', role: 'touched', reason: 'the outstanding total moves' },
];

describe('PATCH /api/change-requests/:id/areas', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seedCodeMap(harness);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('writes through to the intake activity output, not just the CR row', async () => {
    const analyst = [{ area: 'dashboard', role: 'primary', reason: 'the analyst guessed' }];
    const crId = await crWithIntake(harness, {
      shape: 'assessment',
      submitted: { areas: analyst },
    });
    // Intake's persist stage writes the classification to BOTH the activity
    // output and the CR row, so a realistic fixture carries both.
    const seeded = harness.store.changeRequests.get(crId);
    if (seeded !== undefined) seeded.metadata = { areas: analyst };

    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: CORRECTION });

    expect(res.status).toBe(200);
    // What the agents read.
    const record = harness.store.activityRecords.get('rec-intake');
    expect((record?.outputData?.['submitted'] as { areas: unknown }).areas).toEqual(CORRECTION);
    // What the surfaces read.
    expect(res.body.data.metadata.areas).toEqual(CORRECTION);
    expect(res.body.data.metadata.areasEditedBy).toBeTruthy();
    expect(res.body.data.metadata.areasFromAnalyst).toEqual(analyst);
  });

  it('patches the contract shape too — both are live', async () => {
    const crId = await crWithIntake(harness, {
      shape: 'structured',
      payload: { areas: [], verdict: { outcome: 'ready' } },
      areas: [],
    });

    await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: CORRECTION })
      .expect(200);

    const record = harness.store.activityRecords.get('rec-intake');
    expect((record?.outputData?.['payload'] as { areas: unknown }).areas).toEqual(CORRECTION);
    expect(record?.outputData?.['areas']).toEqual(CORRECTION);
  });

  it('refuses a classification with no primary area', async () => {
    const crId = await crWithIntake(harness, { submitted: { areas: [] } });
    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: [{ area: 'invoicing', role: 'touched', reason: 'only touched' }] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('AREAS_NO_PRIMARY');
  });

  it("refuses an area the repository's code map does not declare", async () => {
    const crId = await crWithIntake(harness, { submitted: { areas: [] } });
    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: [{ area: 'made-up', role: 'primary', reason: 'invented' }] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('AREAS_UNKNOWN');
  });

  it("accepts 'unmapped' — the escape hatch the intake gate allows", async () => {
    const unmapped = [{ area: 'unmapped', role: 'primary', reason: 'no area covers this' }];
    const crId = await crWithIntake(harness, { submitted: { areas: [] } });
    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: unmapped });

    expect(res.status).toBe(200);
    expect(res.body.data.metadata.areas).toEqual(unmapped);
  });

  it('refuses a CR that never ran intake — there is nothing to correct', async () => {
    const draft = await getChangeRequestService().create(
      { repositoryId: TEST_IDS.repositoryId, title: 'Never started', requirements: 'Nothing yet.' },
      'tester',
    );
    const patch = await request(harness.app)
      .patch(`/api/change-requests/${draft.id}/areas`)
      .set(auth)
      .send({ areas: CORRECTION });

    expect(patch.status).toBe(409);
    expect(patch.body.error.code).toBe('CR_NOT_CLASSIFIED');
  });
});

// A change request with a functional area list (15-functional-domain-gates, 15.4): the edit is the
// list's next revision, a person's; it accepts a new functional area, refuses one that collides
// with the map, and keeps what the list says of an id the body sends without a status.
describe('PATCH /api/change-requests/:id/areas on a change request with a functional area list', () => {
  let harness: TestHarness;
  let crId: string;
  beforeEach(async () => {
    harness = buildTestApp();
    seedCodeMap(harness);
    crId = await crWithIntake(harness, { shape: 'structured', payload: { areas: [] } });
    await harness.functionalAreaLists.revise({
      changeRequestId: crId,
      revisedBy: 'cr_intake',
      entries: [
        { status: 'existing', functionalAreaId: 'invoicing', role: 'primary', reason: 'invoices' },
        {
          status: 'new',
          functionalAreaId: 'payments',
          role: 'touched',
          reason: 'recording a payment is its own capability',
          name: 'Payments',
          purpose: 'Records payments against invoices.',
          parent: 'invoicing',
          crossCutting: false,
          proposed: true,
        },
      ],
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('accepts a new functional area and writes a person’s revision, not the intake record', async () => {
    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({
        areas: [
          { area: 'invoicing', role: 'primary', reason: 'invoices' },
          { area: 'payments', role: 'touched', reason: 'payments, as the design will place them' },
          {
            area: 'refunds',
            role: 'touched',
            status: 'new',
            name: 'Refunds',
            purpose: 'Gives money back.',
            parent: 'payments',
            reason: 'a refund follows a payment',
          },
          { area: 'dashboard', role: 'touched', status: 'existing', reason: 'the total moves' },
        ],
      });

    expect(res.status).toBe(200);
    const history = await harness.functionalAreaLists.history(crId);
    expect(history.map((r) => [r.revision, r.revisedBy, r.actor])).toEqual([
      [1, 'cr_intake', null],
      [2, 'person', 'tester'],
    ]);
    expect(history[1]?.changes).toEqual({
      added: ['refunds', 'dashboard'],
      dropped: [],
      changed: ['payments'],
    });
    // The listed new entry kept its definition; only the reason moved.
    expect(history[1]?.entries[1]).toMatchObject({
      status: 'new',
      functionalAreaId: 'payments',
      name: 'Payments',
      parent: 'invoicing',
      reason: 'payments, as the design will place them',
    });
    // What the surfaces read: the projection, with the status and a new one's parent.
    expect(res.body.data.metadata.areas).toEqual([
      { area: 'invoicing', role: 'primary', reason: 'invoices', status: 'existing' },
      {
        area: 'payments',
        role: 'touched',
        reason: 'payments, as the design will place them',
        status: 'new',
        parent: 'invoicing',
      },
      {
        area: 'refunds',
        role: 'touched',
        reason: 'a refund follows a payment',
        status: 'new',
        parent: 'payments',
      },
      { area: 'dashboard', role: 'touched', reason: 'the total moves', status: 'existing' },
    ]);
    expect(res.body.data.metadata.areasEditedBy).toBe('tester');
    // The intake record is not the list's: untouched.
    const record = harness.store.activityRecords.get('rec-intake');
    expect((record?.outputData?.['payload'] as { areas: unknown }).areas).toEqual([]);
  });

  it('refuses a new functional area the map already declares, and an undefined one', async () => {
    const collides = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({
        areas: [
          { area: 'invoicing', role: 'primary', reason: 'invoices' },
          {
            area: 'dashboard',
            role: 'touched',
            status: 'new',
            name: 'Dashboard',
            purpose: 'Again.',
            reason: 'r',
          },
        ],
      });
    expect(collides.status).toBe(400);
    expect(collides.body.error.code).toBe('AREAS_NEW_COLLIDES');

    const undefinedNew = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({
        areas: [
          { area: 'invoicing', role: 'primary', reason: 'invoices' },
          { area: 'credit-notes', role: 'touched', status: 'new', reason: 'r' },
        ],
      });
    expect(undefinedNew.status).toBe(400);
    expect(undefinedNew.body.error.code).toBe('AREAS_NEW_UNDEFINED');
    expect(await harness.functionalAreaLists.history(crId)).toHaveLength(1);
  });

  it('still refuses an existing id the map does not declare', async () => {
    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas: [{ area: 'ghost', role: 'primary', reason: 'r' }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('AREAS_UNKNOWN');
  });
});

// A draft with no intake record, for the read-back cases below to give one or two of their own.
async function newDraft(): Promise<string> {
  const cr = await getChangeRequestService().create(
    { repositoryId: TEST_IDS.repositoryId, title: 'Record payments', requirements: 'Pay.' },
    'tester',
  );
  return cr.id;
}

// A control document bound to these areas, for the coder.
function ruleFor(id: string, functionalAreas: string[]): CompiledDocument {
  return {
    id,
    title: `Document ${id}`,
    description: 'A rule for tests.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: { coder: 'Follow it.' },
    excludeActivities: [],
    functionalAreas,
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'advisory',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nIt holds.\n\n## Why\n\nBecause.',
    bodySections: [
      { heading: 'Statement', content: 'It holds.' },
      { heading: 'Why', content: 'Because.' },
    ],
    statement: 'It holds.',
    digest: `digest-${id}`,
  };
}

// The correction, read back (functional-area-hierarchy 0.4): the record the route leaves behind,
// read through `areasFromPriorOutputs` — the one reader read scope, document selection, the rigor
// floor and the scope verdict all go through — and on into a step's documents.
describe('PATCH /api/change-requests/:id/areas, read back by later steps', () => {
  // api › api-persistence, and web: a hierarchy, so a parent and its child can both be named.
  const HIERARCHY: Record<string, string> = {
    'apps/api/_rogo/policy.yaml': 'functionalArea: api\nname: API\npurpose: The server.\n',
    'apps/api/src/persistence/_rogo/policy.yaml':
      'functionalArea: api-persistence\nname: Persistence\npurpose: Storage.\nparent: api\n',
    'apps/web/_rogo/policy.yaml': 'functionalArea: web\nname: Web\npurpose: The web app.\n',
  };
  const ANALYST = [{ area: 'web', role: 'primary', reason: 'the analyst guessed' }];

  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    harness.store.branchFiles.set(
      `${TEST_IDS.repositoryId}:develop`,
      new Map(Object.entries(HIERARCHY)),
    );
  });
  afterEach(() => {
    resetAllPorts();
  });

  function intakeRecord(
    crId: string,
    id: string,
    createdAt: Date,
    outputData: Record<string, unknown>,
  ): ActivityRecordRow {
    return {
      id,
      changeRequestId: crId,
      phaseId: null,
      activityType: 'request_intake',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData,
      errorMessage: null,
      correlationId: null,
      startedAt: createdAt,
      completedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    };
  }

  async function correct(crId: string, areas: unknown[]): Promise<number> {
    const res = await request(harness.app)
      .patch(`/api/change-requests/${crId}/areas`)
      .set(auth)
      .send({ areas });
    return res.status;
  }

  // What every later step reads: the intake record's output, as its prior output.
  function readBack(recordId: string) {
    const output = harness.store.activityRecords.get(recordId)?.outputData ?? {};
    return areasFromPriorOutputs({ request_intake: output });
  }

  it('a redone intake: the newest record carries the correction, the older keeps the analyst’s', async () => {
    const crId = await newDraft();
    const shape = { shape: 'assessment', submitted: { areas: ANALYST } };
    harness.store.activityRecords.set(
      'rec-old',
      intakeRecord(crId, 'rec-old', new Date('2026-10-01'), shape),
    );
    harness.store.activityRecords.set(
      'rec-new',
      intakeRecord(crId, 'rec-new', new Date('2026-10-02'), shape),
    );

    expect(
      await correct(crId, [
        { area: 'api-persistence', role: 'primary', reason: 'the rows are stored here' },
        { area: 'web', role: 'touched', reason: 'the form posts it' },
      ]),
    ).toBe(200);
    expect(readBack('rec-new')).toEqual({ primary: 'api-persistence', touched: ['web'] });
    expect(readBack('rec-old')).toEqual({ primary: 'web', touched: [] });
  });

  // Decision 1.3 kept this shape: a CR's scope is one or more primary plus any touched, each at
  // any depth, so a parent and its child may both be named.
  it('a parent and its child may both be named, and a second primary is read as touched', async () => {
    const crId = await newDraft();
    harness.store.activityRecords.set(
      'rec-intake',
      intakeRecord(crId, 'rec-intake', new Date(), { submitted: { areas: ANALYST } }),
    );

    expect(
      await correct(crId, [
        { area: 'api-persistence', role: 'primary', reason: 'the rows' },
        { area: 'api', role: 'primary', reason: 'the routes' },
        { area: 'web', role: 'touched', reason: 'the form' },
      ]),
    ).toBe(200);
    expect(readBack('rec-intake')).toEqual({
      primary: 'api-persistence',
      touched: ['api', 'web'],
    });
  });

  it('a step resolved after the correction is delivered the documents of the corrected areas', async () => {
    const crId = await newDraft();
    harness.store.activityRecords.set(
      'rec-intake',
      intakeRecord(crId, 'rec-intake', new Date(), { submitted: { areas: ANALYST } }),
    );
    const worktreePath = '/fake/worktree';
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [
      ruleFor('rule.api', ['api']),
      ruleFor('rule.persistence', ['api-persistence']),
      ruleFor('rule.web', ['web']),
    ]);
    const files = new Map(Object.entries(HIERARCHY));
    const documentsFor = async () => {
      const profile = await resolveCrDocumentProfile({
        source: {
          allPaths: [...files.keys()],
          read: (relPath) => Promise.resolve(files.get(relPath) ?? null),
        },
        worktreePath,
        mode: 'resolve',
        areas: readBack('rec-intake'),
      });
      return profile.entries.map((entry) => entry.id).toSorted((a, b) => a.localeCompare(b));
    };

    expect(await documentsFor()).toEqual(['rule.web']);
    expect(
      await correct(crId, [{ area: 'api-persistence', role: 'primary', reason: 'the rows' }]),
    ).toBe(200);
    expect(await documentsFor()).toEqual(['rule.api', 'rule.persistence']);
  });
});
