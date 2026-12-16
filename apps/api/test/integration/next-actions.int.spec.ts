// Next actions over HTTP (_plans/next-actions.md 2.1): a person reads a subject's offers and acts on
// one; a refusal is a 200 carrying the current offers; a System is refused. On the real Express app
// with the toy subject registered in place of the composition root's.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  defineSubject,
  NextActionsRegistry,
  NextActionsService,
  registerNextActions,
  resetNextActions,
} from '../../src/shared/core/next-actions/index.js';
import { jobFixture } from '../port-contracts/next-actions/fake-subject.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const SYSTEM = { 'x-test-user': 'ops-client@clients' };

describe('/api/next-actions', () => {
  let h: TestHarness;
  let fixture: ReturnType<typeof jobFixture>;
  const acted: string[] = [];

  beforeEach(() => {
    h = buildTestApp();
    fixture = jobFixture();
    acted.length = 0;
    registerNextActions(
      new NextActionsService(new NextActionsRegistry([defineSubject(fixture.registration)]), {
        acted: (e) => acted.push(`acted ${e.kind} by ${e.caller.by}`),
        refused: (e) => acted.push(`refused ${e.kind} ${e.code}`),
      }),
    );
  });
  afterEach(() => {
    resetNextActions();
    resetAllPorts();
  });

  it("reads a subject's offers, keep-first", async () => {
    const res = await request(h.app).get('/api/next-actions?type=job&id=j-parked').set(PERSON);
    expect(res.status).toBe(200);
    expect(res.body.data.subject).toEqual({
      type: 'job',
      id: 'j-parked',
      version: 'j-parked@1:parked',
    });
    expect(res.body.data.offers.map((o: { kind: string }) => o.kind)).toEqual([
      'resume',
      'grant',
      'open',
      'redo',
    ]);
  });

  it('answers none for a subject that waits on nothing', async () => {
    const res = await request(h.app).get('/api/next-actions?type=job&id=j-idle').set(PERSON);
    expect(res.body.data).toEqual({ subject: null, offers: [] });
  });

  it('acts as the person, and answers a stale act with the current offers', async () => {
    const subject = { type: 'job', id: 'j-parked', version: 'j-parked@1:parked' };
    const done = await request(h.app)
      .post('/api/next-actions/act')
      .set(PERSON)
      .send({ subject, kind: 'resume' });
    expect(done.status).toBe(200);
    expect(done.body.data).toEqual({ status: 'done', says: 'resume sent.', output: null });
    expect(fixture.effects('j-parked', 'resume')).toBe(1);
    fixture.advance('j-parked');
    const stale = await request(h.app)
      .post('/api/next-actions/act')
      .set(PERSON)
      .send({ subject, kind: 'resume' });
    expect(stale.status).toBe(200);
    expect(stale.body.data).toMatchObject({ status: 'refused', code: 'stale' });
    expect(stale.body.data.offers[0].subject.version).toBe('j-parked@2:parked');
    expect(acted[0]).toMatch(/^acted resume by /);
    expect(acted[1]).toBe('refused resume stale');
  });

  it('refuses a body that does not read, and a System', async () => {
    const bad = await request(h.app)
      .post('/api/next-actions/act')
      .set(PERSON)
      .send({ subject: { type: 'job', id: 'j-parked' }, kind: 'resume' });
    expect(bad.status).toBe(400);
    const read = await request(h.app).get('/api/next-actions?type=job&id=j-parked').set(SYSTEM);
    expect(read.status).toBe(403);
    const act = await request(h.app)
      .post('/api/next-actions/act')
      .set(SYSTEM)
      .send({ subject: { type: 'job', id: 'j-parked', version: 'v' }, kind: 'resume' });
    expect(act.status).toBe(403);
    expect(fixture.effects('j-parked', 'resume')).toBe(0);
  });
});
