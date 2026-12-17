import { randomUUID } from 'node:crypto';
import { siteComponentsReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { componentKey } from '../../src/product/core/site/site-functional-areas.js';
import { siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const { productId, projectId, repositoryId } = TEST_IDS;
const base = (product: string = productId) => `/site/v1/products/${product}`;

const area = (id: string, name: string) => ({ id, name, purpose: `${name}.`, parent: null });

describe('GET /site/v1/products/{id}/components', () => {
  it('lists each project of the place with its functional areas, keyed per repository', async () => {
    const f = await siteFixture();
    const template = f.h.store.repositories.get(repositoryId);
    if (!template) throw new Error('missing repository');
    const second = randomUUID();
    f.h.store.repositories.set(second, { ...template, id: second, name: 'Second' });
    const unmapped = randomUUID();
    f.h.store.repositories.set(unmapped, {
      ...template,
      id: unmapped,
      projectId: f.siblingProjectId,
      name: 'Unmapped',
    });
    f.h.product.mapOverrides.set(repositoryId, {
      status: 'ok',
      headSha: 'a',
      messages: [],
      areas: [area('api', 'API'), area('billing', 'Billing')],
    });
    f.h.product.mapOverrides.set(second, {
      status: 'ok',
      headSha: 'b',
      messages: [],
      areas: [area('api', 'Public API')],
    });
    f.h.product.mapOverrides.set(unmapped, {
      status: 'none',
      headSha: null,
      messages: [],
      areas: [],
    });
    const ada = await f.person('ada@example.com', 'viewer');
    const reply = await request(f.app).get(`${base()}/components`).set(ada.headers).expect(200);
    const { data } = siteComponentsReplySchema.parse(reply.body);
    const byProject = new Map(data.projects.map((project) => [project.projectId, project]));
    expect(byProject.get(projectId)?.components).toEqual([
      { key: componentKey(repositoryId, 'api'), label: 'API' },
      { key: componentKey(repositoryId, 'billing'), label: 'Billing' },
      { key: componentKey(second, 'api'), label: 'Public API' },
    ]);
    expect(byProject.get(f.siblingProjectId)).toEqual({
      projectId: f.siblingProjectId,
      name: 'Sibling',
      components: [],
    });
    expect(byProject.has(f.other.projectId)).toBe(false);
    expect(JSON.stringify(reply.body)).not.toContain(repositoryId);
  });

  it('answers 404 to a person with no role at the place', async () => {
    const f = await siteFixture();
    const nobody = await f.person('nobody@example.com');
    await request(f.app).get(`${base()}/components`).set(nobody.headers).expect(404);
  });
});
