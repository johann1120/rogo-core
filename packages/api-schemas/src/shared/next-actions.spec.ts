// The next-actions wire (_docs/features/next-actions.md): strict shapes, a command or a navigation
// offer, and a refusal that is a value carrying the current offers.

import { describe, expect, it } from 'vitest';

import {
  actionOfferSchema,
  actRequestSchema,
  actResultSchema,
  nextActionsViewSchema,
} from './next-actions.js';

const subject = { type: 'park', id: 'cr-21', version: 'v1' };
const resume = {
  subject,
  kind: 'resume',
  mode: 'command',
  label: 'Revise again',
  meaning: 'Runs another revise on the same branch.',
  consequence: { keeps: 'Keeps the branch.', drops: null },
  primary: true,
} as const;

describe('actionOfferSchema', () => {
  it('reads a command offer, with its args form and confirm', () => {
    const offer = { ...resume, args: { form: 'override_reason', initial: {} }, confirm: 'Sure?' };
    expect(actionOfferSchema.parse(offer)).toEqual(offer);
  });

  it('reads a navigation offer, an external editor link included', () => {
    const offer = {
      ...resume,
      kind: 'open_editor',
      mode: 'navigate',
      href: 'vscode://x',
      external: true,
    };
    expect(actionOfferSchema.parse(offer)).toEqual(offer);
  });

  it('refuses a key it does not know, a navigation offer without its link, and a bad kind', () => {
    expect(actionOfferSchema.safeParse({ ...resume, extra: 1 }).success).toBe(false);
    expect(actionOfferSchema.safeParse({ ...resume, mode: 'navigate' }).success).toBe(false);
    expect(actionOfferSchema.safeParse({ ...resume, kind: 'Resume now' }).success).toBe(false);
  });

  it('carries what an offer drops, with its preview', () => {
    const redo = {
      ...resume,
      kind: 'redo',
      primary: false,
      consequence: {
        keeps: 'Keeps the design.',
        drops: 'Drops 45 commits.',
        preview: { href: '/change-requests/cr-21?act=redo', label: 'preview' },
      },
    };
    expect(actionOfferSchema.parse(redo).consequence.drops).toBe('Drops 45 commits.');
  });
});

describe('actResultSchema', () => {
  it('reads done and a refusal with the current offers', () => {
    expect(actResultSchema.parse({ status: 'done', says: 'Resumed.', output: null }).status).toBe(
      'done',
    );
    const refused = actResultSchema.parse({
      status: 'refused',
      code: 'stale',
      reason: 'It moved.',
      offers: [resume],
    });
    expect(refused.status === 'refused' && refused.offers).toHaveLength(1);
  });

  it('refuses an unknown refusal code', () => {
    const bad = { status: 'refused', code: 'nope', reason: 'x', offers: [] };
    expect(actResultSchema.safeParse(bad).success).toBe(false);
  });
});

describe('actRequestSchema and nextActionsViewSchema', () => {
  it('reads an act on an offered version, and a view of a subject that waits on nothing', () => {
    expect(actRequestSchema.parse({ subject, kind: 'resume' }).kind).toBe('resume');
    expect(
      actRequestSchema.safeParse({ subject: { type: 'park', id: 'x' }, kind: 'resume' }).success,
    ).toBe(false);
    expect(nextActionsViewSchema.parse({ subject: null, offers: [] }).offers).toEqual([]);
  });
});
