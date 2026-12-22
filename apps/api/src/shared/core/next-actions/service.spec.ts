// NextActionsService (_plans/next-actions.md 1.2–1.3): offers for a subject, and an act that reads
// it again, refuses a moved version, an unoffered kind, a System on a person-only kind and input
// that does not parse — each a value with the current offers — sends otherwise, and writes one
// audit line either way.

import { describe, expect, it } from 'vitest';

import { jobFixture } from '../../../../test/port-contracts/next-actions/fake-subject.js';
import { Viewer } from '../domain/access-scope.js';
import type { ActionAudit, NextActionCaller } from './ports.js';
import { defineSubject, NextActionsRegistry } from './registry.js';
import { NextActionsService } from './service.js';

const AS_ANYONE = { viewer: Viewer.system(null) };

const PERSON: NextActionCaller = { kind: 'person', by: 'person-1' };
const SYSTEM: NextActionCaller = { kind: 'system', by: 'system:release' };

function setup(extra: Partial<ReturnType<typeof jobFixture>['registration']> = {}) {
  const fixture = jobFixture();
  const lines: string[] = [];
  const audit: ActionAudit = {
    acted: (e) => lines.push(`acted ${e.kind}`),
    refused: (e) => lines.push(`refused ${e.kind} ${e.code}`),
  };
  const registry = new NextActionsRegistry([defineSubject({ ...fixture.registration, ...extra })]);
  return { fixture, lines, service: new NextActionsService(registry, audit) };
}

describe('NextActionsService.offers', () => {
  it('reads the subject and answers its offers with its version', async () => {
    const { service } = setup();
    const view = await service.offers({ type: 'job', id: 'j-parked' });
    expect(view.subject).toEqual({ type: 'job', id: 'j-parked', version: 'j-parked@1:parked' });
    expect(view.offers.map((o) => o.kind)).toEqual(['resume', 'grant', 'open', 'redo']);
  });

  it('answers none for a subject that waits on nothing, or a type nobody registered', async () => {
    const { service } = setup();
    expect(await service.offers({ type: 'job', id: 'j-idle' })).toEqual({
      subject: null,
      offers: [],
    });
    expect(await service.offers({ type: 'nope', id: 'x' })).toEqual({ subject: null, offers: [] });
  });
});

describe('NextActionsService.act', () => {
  const subject = { type: 'job', id: 'j-parked', version: 'j-parked@1:parked' };

  it('sends an offered kind on its version and writes one acted line', async () => {
    const { service, fixture, lines } = setup();
    const result = await service.act({ subject, kind: 'resume' }, PERSON, AS_ANYONE);
    expect(result).toEqual({ status: 'done', says: 'resume sent.', output: null });
    expect(fixture.effects('j-parked', 'resume')).toBe(1);
    expect(lines).toEqual(['acted resume']);
  });

  it('refuses a stale version with the current offers, sending nothing', async () => {
    const { service, fixture, lines } = setup();
    fixture.advance('j-parked');
    const result = await service.act({ subject, kind: 'resume' }, PERSON, AS_ANYONE);
    expect(result.status === 'refused' && result.code).toBe('stale');
    expect(result.status === 'refused' && result.offers[0]?.subject.version).toBe(
      'j-parked@2:parked',
    );
    expect(fixture.effects('j-parked', 'resume')).toBe(0);
    expect(lines).toEqual(['refused resume stale']);
  });

  it('refuses a kind not offered now, and a subject gone or of no registered type', async () => {
    const { service } = setup();
    const notOffered = await service.act({ subject, kind: 'carry_on' }, PERSON, AS_ANYONE);
    expect(notOffered.status === 'refused' && notOffered.code).toBe('not_offered');
    const gone = await service.act(
      { subject: { ...subject, id: 'j-idle' }, kind: 'resume' },
      PERSON,
      AS_ANYONE,
    );
    expect(gone.status === 'refused' && gone.code).toBe('gone');
    const type = await service.act(
      { subject: { ...subject, type: 'nope' }, kind: 'resume' },
      PERSON,
      AS_ANYONE,
    );
    expect(type.status === 'refused' && type.code).toBe('gone');
  });

  it('refuses a System on a person-only kind, and lets a person through', async () => {
    const { service } = setup();
    const person = { type: 'job', id: 'j-person', version: 'j-person@1:person' };
    const system = await service.act({ subject: person, kind: 'carry_on' }, SYSTEM, AS_ANYONE);
    expect(system.status === 'refused' && system.code).toBe('caller');
    expect(
      (await service.act({ subject: person, kind: 'carry_on' }, PERSON, AS_ANYONE)).status,
    ).toBe('done');
  });

  it('parses the input of a kind that needs some', async () => {
    const { service } = setup();
    const bad = await service.act(
      { subject, kind: 'grant', args: { rounds: 0 } },
      PERSON,
      AS_ANYONE,
    );
    expect(bad.status === 'refused' && bad.code).toBe('invalid_args');
    const good = await service.act(
      { subject, kind: 'grant', args: { rounds: 2 } },
      PERSON,
      AS_ANYONE,
    );
    expect(good.status).toBe('done');
  });

  it("asks the subject's own guards after the core's", async () => {
    const { service } = setup({
      guards: [({ kind }) => (kind === 'redo' ? { code: 'rule', reason: 'Not today.' } : null)],
    });
    const result = await service.act({ subject, kind: 'redo' }, PERSON, AS_ANYONE);
    expect(result).toMatchObject({ status: 'refused', code: 'rule', reason: 'Not today.' });
  });

  it('answers a navigation offer with its link, sending nothing', async () => {
    const { service } = setup();
    const result = await service.act({ subject, kind: 'open' }, PERSON, AS_ANYONE);
    expect(result).toEqual({
      status: 'done',
      says: 'Open it.',
      output: { href: '/jobs/j-parked' },
    });
  });

  it("returns an executor's refusal as a value with the current offers", async () => {
    const { service, fixture } = setup({
      executors: {
        ...jobFixture().registration.executors,
        resume: {
          execute: () =>
            Promise.resolve({
              status: 'refused' as const,
              code: 'refused_by_domain' as const,
              reason: 'No.',
            }),
        },
      },
    });
    const result = await service.act({ subject, kind: 'resume' }, PERSON, AS_ANYONE);
    expect(result).toMatchObject({ status: 'refused', code: 'refused_by_domain', reason: 'No.' });
    expect(result.status === 'refused' && result.offers.length > 0).toBe(true);
    expect(fixture.effects('j-parked', 'resume')).toBe(0);
  });
});
