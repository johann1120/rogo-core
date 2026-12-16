// The model's aids in the work item form
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b), over the
// fakes: the prompt each aid asks (candidates, code map lines, a repository's
// own instructions), what it keeps of the answer, and a request cancelled by
// the next.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

const INSTRUCTIONS = `---
id: work-items.similar-auth
title: Similar auth work
description: How to tell two auth work items apart.
kind: reference
status: active
concerns: [correctness]
activities:
  similar_work: A login bug and an SSO bug are never the same work item.
  suggest_functional_areas: Anything about tokens is auth.
functionalAreas: [auth]
---
Body.
`;

describe('/api/work-items/aids', () => {
  let h: TestHarness;
  let customerId: string;
  let clientId: string;
  let projectId: string;
  let repositoryId: string;

  const create = (body: Record<string, unknown>) =>
    request(h.app)
      .post('/api/work-items')
      .send({ clientId, customerId, description: 'Something', projectIds: [projectId], ...body });

  const draft = (body: Record<string, unknown> = {}) => ({
    clientId,
    customerId,
    kind: 'bug',
    title: 'Login loops after SSO',
    description: 'The browser bounces between two pages.',
    projectIds: [projectId],
    ...body,
  });

  beforeEach(() => {
    h = buildTestApp();
    const customer = first(h.store.customers.values());
    customerId = customer.id;
    clientId = customer.clientId;
    projectId = first(h.store.projects.keys());
    repositoryId = first(h.store.repositories.keys());
    h.store.branchFiles.set(
      `${repositoryId}:develop`,
      new Map([
        ['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Everything.\n'],
        [
          'auth/_rogo/policy.yaml',
          'functionalArea: auth\nname: Auth\npurpose: Login.\nparent: app\n',
        ],
        [
          'auth/sso/_rogo/policy.yaml',
          'functionalArea: sso\nname: Single sign-on\npurpose: SAML.\nparent: auth\n',
        ],
        ['billing/_rogo/policy.yaml', 'functionalArea: billing\nname: Billing\npurpose: Money.\n'],
        ['_rogo/similar-auth.md', INSTRUCTIONS],
      ]),
    );
  });

  afterEach(() => {
    resetAllPorts();
  });

  describe('similar work', () => {
    it("asks over the open work in the draft's areas, above and under them, with the repo's instructions", async () => {
      const sso = await create({
        kind: 'bug',
        title: 'SSO redirect fails',
        expected: 'It logs in',
        functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
      });
      const app = await create({
        kind: 'request',
        title: 'App-wide dark mode',
        functionalAreas: [{ repositoryId, functionalAreaId: 'app' }],
      });
      await create({
        kind: 'request',
        title: 'Invoices as PDF',
        functionalAreas: [{ repositoryId, functionalAreaId: 'billing' }],
      });
      await create({
        kind: 'bug',
        title: 'Done already',
        expected: 'x',
        status: 'done',
        functionalAreas: [{ repositoryId, functionalAreaId: 'auth' }],
      });
      h.model.reply(
        JSON.stringify({
          items: [
            { workItem: sso.body.data.displayNumber, reason: 'The same SSO loop.' },
            { workItem: 'B-99', reason: 'Not a candidate.' },
          ],
        }),
      );

      const res = await request(h.app)
        .post('/api/work-items/aids/similar-work')
        .send(draft({ functionalAreas: [{ repositoryId, functionalAreaId: 'auth' }] }));
      expect(res.status).toBe(200);
      expect(res.body.data.suggestions).toEqual([
        {
          workItem: {
            id: sso.body.data.id,
            kind: 'bug',
            displayNumber: sso.body.data.displayNumber,
            title: 'SSO redirect fails',
            status: 'todo',
          },
          reason: 'The same SSO loop.',
        },
      ]);

      const prompt = h.model.requests[0]?.messages[1]?.content ?? '';
      // `auth`'s child (sso) and parent (app) are candidates; billing and
      // done work are not.
      expect(prompt).toContain('SSO redirect fails');
      expect(prompt).toContain(
        `${String(app.body.data.displayNumber)} (Request): App-wide dark mode`,
      );
      expect(prompt).not.toContain('Invoices as PDF');
      expect(prompt).not.toContain('Done already');
      expect(prompt).toContain('Title: Login loops after SSO');
      expect(prompt).toContain('A login bug and an SSO bug are never the same work item.');
      expect(h.model.requests[0]?.jsonSchema?.name).toBe('similar_work');
    });

    it('leaves the work item out of its own suggestions, and asks nothing with no candidates', async () => {
      const own = await create({ kind: 'bug', title: 'Login loops', expected: 'x' });
      const res = await request(h.app)
        .post('/api/work-items/aids/similar-work')
        .send(draft({ id: own.body.data.id }));
      expect(res.body.data.suggestions).toEqual([]);
      expect(h.model.requests).toHaveLength(0);
    });

    it('answers an empty list when the model fails', async () => {
      await create({ kind: 'bug', title: 'Other', expected: 'x' });
      h.model.reply(new Error('route down'));
      const res = await request(h.app).post('/api/work-items/aids/similar-work').send(draft());
      expect(res.status).toBe(200);
      expect(res.body.data.suggestions).toEqual([]);
    });
  });

  describe('suggested functional areas', () => {
    it("asks over the code map lines of the projects' repositories, dropping taken and unknown areas", async () => {
      h.model.reply(
        JSON.stringify({
          areas: [
            { repository: 'R1', functionalArea: 'sso', reason: 'It is about SSO.' },
            { repository: 'R1', functionalArea: 'auth', reason: 'Already taken.' },
            { repository: 'R2', functionalArea: 'nope', reason: 'No such repository or area.' },
          ],
        }),
      );
      const res = await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(draft({ functionalAreas: [{ repositoryId, functionalAreaId: 'auth' }] }));
      expect(res.status).toBe(200);
      expect(res.body.data.suggestions).toEqual([
        { repositoryId, functionalAreaId: 'sso', reason: 'It is about SSO.' },
      ]);
      const prompt = h.model.requests[0]?.messages[1]?.content ?? '';
      // The hierarchy, indented (functional-area-hierarchy 4.4): `sso` sits two levels down
      // (app › auth › sso), so it is listed by id and name only.
      expect(prompt).toContain(
        '- `app` — App (the repository root): Everything.\n  - `auth` — Auth (auth/): Login.\n    - `sso` — Single sign-on\n- `billing` — Billing (billing/): Money.',
      );
      expect(prompt).toContain('Anything about tokens is auth.');
    });

    it('the code map settles a named path alone: no model is asked (13.2)', async () => {
      const res = await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(draft({ description: 'The redirect in `auth/sso/saml.ts` loops.' }));
      expect(res.status).toBe(200);
      expect(res.body.data.suggestions).toEqual([
        {
          repositoryId,
          functionalAreaId: 'sso',
          reason: 'The code map puts `auth/sso/saml.ts`, which the draft names, in sso.',
        },
      ]);
      expect(h.model.requests).toHaveLength(0);
    });

    it('named paths in two areas, or one already taken, go to the model as before', async () => {
      h.model.reply(JSON.stringify({ areas: [] }));
      await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(draft({ description: 'Touches auth/sso/saml.ts and billing/invoice.ts.' }));
      expect(h.model.requests).toHaveLength(1);
      h.model.reply(JSON.stringify({ areas: [] }));
      await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(
          draft({
            description: 'In auth/sso/saml.ts.',
            functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
          }),
        );
      expect(h.model.requests).toHaveLength(2);
    });

    it("the projects' map with one area left to suggest settles it alone", async () => {
      const res = await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(
          draft({
            functionalAreas: ['app', 'auth', 'billing'].map((functionalAreaId) => ({
              repositoryId,
              functionalAreaId,
            })),
          }),
        );
      expect(res.body.data.suggestions).toEqual([
        expect.objectContaining({ repositoryId, functionalAreaId: 'sso' }),
      ]);
      expect(h.model.requests).toHaveLength(0);
    });

    it('asks nothing without a title or a project', async () => {
      const noTitle = await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(draft({ title: '' }));
      const noProject = await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(draft({ projectIds: [] }));
      expect(noTitle.body.data.suggestions).toEqual([]);
      expect(noProject.body.data.suggestions).toEqual([]);
      expect(h.model.requests).toHaveLength(0);
    });
  });

  // Step 2.4 (_plans/functional-areas/functional-area-hierarchy.md): `sso` is renamed
  // `single-sign-on` in a central list, with a folderless grouping node above it. Work items keep
  // the old id; both aids resolve it.
  describe('on a central list with a renamed area', () => {
    beforeEach(async () => {
      h.store.branchFiles.set(
        `${repositoryId}:develop`,
        new Map([
          [
            '_rogo/functional-area-list.yaml',
            [
              'functionalAreas:',
              '  - { id: app, name: App, purpose: Everything. }',
              '  - { id: access, name: Access, purpose: Who gets in., parent: app }',
              '  - { id: auth, name: Auth, purpose: Login., parent: access }',
              '  - { id: single-sign-on, name: SSO, purpose: SAML., parent: auth, formerly: [sso] }',
              '',
            ].join('\n'),
          ],
          ['_rogo/policy.yaml', 'functionalAreas: [app]\n'],
          ['auth/_rogo/policy.yaml', 'functionalAreas: [auth]\n'],
          ['auth/sso/_rogo/policy.yaml', 'functionalAreas: [single-sign-on]\n'],
        ]),
      );
      await getFunctionalAreaStore().refresh(repositoryId);
    });

    it('similar work: open work still naming the old id is a candidate, and a draft naming it finds work', async () => {
      await create({
        kind: 'bug',
        title: 'SSO redirect fails',
        expected: 'It logs in',
        functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
      });
      await create({
        kind: 'request',
        title: 'Token refresh',
        functionalAreas: [{ repositoryId, functionalAreaId: 'auth' }],
      });
      h.model.reply(JSON.stringify({ items: [] }));
      h.model.reply(JSON.stringify({ items: [] }));

      await request(h.app)
        .post('/api/work-items/aids/similar-work')
        .send(draft({ functionalAreas: [{ repositoryId, functionalAreaId: 'access' }] }));
      const fromParent = h.model.requests[0]?.messages[1]?.content ?? '';
      expect(fromParent).toContain('SSO redirect fails');
      expect(fromParent).toContain('Token refresh');

      await request(h.app)
        .post('/api/work-items/aids/similar-work')
        .send(draft({ functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }] }));
      const fromOld = h.model.requests[1]?.messages[1]?.content ?? '';
      expect(fromOld).toContain('SSO redirect fails');
      expect(fromOld).toContain('Token refresh');
    });

    it('suggested areas: every definition is a candidate, and an old id the draft has is taken', async () => {
      h.model.reply(
        JSON.stringify({
          areas: [
            { repository: 'R1', functionalArea: 'single-sign-on', reason: 'Taken as sso.' },
            { repository: 'R1', functionalArea: 'access', reason: 'Who gets in.' },
          ],
        }),
      );
      const res = await request(h.app)
        .post('/api/work-items/aids/suggest-functional-areas')
        .send(draft({ functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }] }));
      expect(res.body.data.suggestions).toEqual([
        { repositoryId, functionalAreaId: 'access', reason: 'Who gets in.' },
      ]);
      const prompt = h.model.requests[0]?.messages[1]?.content ?? '';
      // The folderless grouping node is listed beside the ones with folders.
      expect(prompt).toContain('- `access` — Access');
      expect(prompt).toContain('- `single-sign-on` — SSO');
    });
  });

  it('aborts the question when the client goes away', async () => {
    await create({ kind: 'bug', title: 'Other', expected: 'x' });
    let aborted = false;
    h.model.reply(
      (req) =>
        new Promise((_resolve, reject) => {
          req.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    const pending = request(h.app)
      .post('/api/work-items/aids/similar-work')
      .send(draft())
      .timeout(150);
    await expect(pending).rejects.toThrow();
    await expect.poll(() => aborted).toBe(true);
  });

  it('refuses a draft with no scope', async () => {
    const res = await request(h.app)
      .post('/api/work-items/aids/similar-work')
      .send({ kind: 'bug' });
    expect(res.status).toBe(400);
  });
});
