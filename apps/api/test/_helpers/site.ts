import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Router } from 'express';
import request from 'supertest';
import type { FakeAccessClaims } from '../../src/organization/core/ports/__fakes__/FakeAccessTokens.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import type { Site } from '../../src/organization/core/ports/SiteStore.port.js';
import { buildSiteApp } from '../../src/server.js';
import type { GrantPlace, Role } from '../../src/shared/core/domain/permission.js';
import { buildTestApp, TEST_IDS, type TestHarness } from '../integration/_setup.js';
import { onLoopback } from './loopback.js';

export const fingerprint = () => (randomUUID() + randomUUID()).replaceAll('-', '');
export const TEST_CERTIFICATE = 'x-test-certificate';
export const ACCESS_HEADER = 'cf-access-jwt-assertion';

export function accessToken(headers: Record<string, string>): string {
  return new Map(Object.entries(headers)).get(ACCESS_HEADER) ?? '';
}

export interface OtherCustomer {
  customerId: string;
  productId: string;
  projectId: string;
  site: Site;
}

export interface SiteFixture {
  h: TestHarness;
  people: FakePeopleStore;
  site: Site;
  app: Server;
  other: OtherCustomer;
  siblingProjectId: string;
  otherProductId: string;
  person(
    email: string,
    role?: Role,
    place?: GrantPlace,
  ): Promise<{ id: string; headers: Record<string, string> }>;
  as(email: string, claims?: Partial<FakeAccessClaims>, site?: Site): Record<string, string>;
  repository(projectId: string, productId?: string): Promise<string>;
  area(title: string, at?: SeedAreaAt): Promise<{ id: string; version: number }>;
}

export interface SeedAreaAt {
  productId?: string;
  parentId?: string;
  repositoryId?: string;
}

export const byText = (a: string, b: string) => a.localeCompare(b);

export const OPERATOR = { 'x-test-user': 'auth0|operator' };

export async function siteFixture(options: { router?: Router } = {}): Promise<SiteFixture> {
  const people = new FakePeopleStore();
  await people.bootstrap(['auth0|operator']);
  const h = buildTestApp(people);
  const { customerId, productId, projectId } = TEST_IDS;
  const customer = h.store.customers.get(customerId);
  const product = h.store.products.get(productId);
  const project = h.store.projects.get(projectId);
  if (!customer || !product || !project) throw new Error('missing fixture');
  const otherIds = { customerId: randomUUID(), productId: randomUUID(), projectId: randomUUID() };
  h.store.customers.set(otherIds.customerId, {
    ...customer,
    id: otherIds.customerId,
    name: 'Other customer',
  });
  h.store.products.set(otherIds.productId, {
    ...product,
    id: otherIds.productId,
    customerId: otherIds.customerId,
    name: 'Other product',
  });
  h.store.projects.set(otherIds.projectId, {
    ...project,
    id: otherIds.projectId,
    productId: otherIds.productId,
    name: 'Other project',
  });
  const siblingProjectId = randomUUID();
  h.store.projects.set(siblingProjectId, { ...project, id: siblingProjectId, name: 'Sibling' });
  const otherProductId = randomUUID();
  h.store.products.set(otherProductId, { ...product, id: otherProductId, name: 'Second product' });
  const site = await h.sites.add({
    customerId,
    name: 'Acme',
    link: 'https://acme.example.com',
    accessTeam: 'acme',
    accessAudience: 'aud-acme',
    certificate: fingerprint(),
  });
  const otherSite = await h.sites.add({
    customerId: otherIds.customerId,
    name: 'Other',
    link: 'https://other.example.com',
    accessTeam: 'other',
    accessAudience: 'aud-other',
    certificate: fingerprint(),
  });
  const app = onLoopback(
    buildSiteApp({
      certificateOf: (req) => req.header(TEST_CERTIFICATE) ?? null,
      ...(options.router && { router: options.router }),
    }),
  );
  const as: SiteFixture['as'] = (email, claims = {}, at = site) => ({
    [TEST_CERTIFICATE]: at.certificate,
    [ACCESS_HEADER]: h.siteTokens.sign({
      team: at.accessTeam,
      audience: at.accessAudience,
      email,
      ...claims,
    }),
  });
  const selected = new Map<string, string[]>();
  const repository: SiteFixture['repository'] = async (project, product = productId) => {
    const template = h.store.repositories.get(TEST_IDS.repositoryId);
    if (!template) throw new Error('missing repository fixture');
    const id = project === projectId && product === productId ? template.id : randomUUID();
    if (id !== template.id)
      h.store.repositories.set(id, { ...template, id, projectId: project, name: `Repo ${id}` });
    h.product.mapOverrides.set(id, { status: 'ok', headSha: 'before', messages: [], areas: [] });
    const repositoryIds = [...(selected.get(product) ?? []), id];
    selected.set(product, repositoryIds);
    const reply = await request(h.app)
      .put(`/api/product/products/${product}/area-repositories`)
      .set(OPERATOR)
      .send({ customerId, opId: randomUUID(), repositoryIds });
    if (reply.status !== 200) throw new Error(`repositories: ${JSON.stringify(reply.body)}`);
    return id;
  };
  const area: SiteFixture['area'] = async (title, at = {}) => {
    const reply = await request(h.app)
      .post(`/api/product/products/${at.productId ?? productId}/areas`)
      .set(OPERATOR)
      .send({
        customerId,
        opId: randomUUID(),
        title,
        ...(at.parentId && { parentId: at.parentId }),
        ...(at.repositoryId && {
          newFunctionalArea: { repositoryId: at.repositoryId, purpose: `${title}.` },
        }),
      });
    if (reply.status !== 201) throw new Error(`area ${title}: ${JSON.stringify(reply.body)}`);
    return (reply.body as { data: { id: string; version: number } }).data;
  };
  return {
    h,
    people,
    site,
    app,
    repository,
    area,
    other: { ...otherIds, site: otherSite },
    siblingProjectId,
    otherProductId,
    as,
    person: async (email, role, place) => {
      const person = await people.create({
        name: email.split('@')[0] ?? email,
        identities: [{ provider: 'cloudflare', subject: email }],
      });
      if (role) await people.give(person.id, role, place ?? { kind: 'customer', id: customerId });
      return { id: person.id, headers: as(email) };
    },
  };
}
