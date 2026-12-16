// Slugs in the web, byte for byte as each copy makes them today (Phase 0, step 0.1 of
// _plans/one-citation-reader-and-shared-helpers.md; how a row works and how it changes later:
// ./baseline.ts). Phase 6.6 moved `DispositionBar.tsx:slug` onto `@rogo/api-schemas/primitives`
// `slug(text, { fallback: 'section' })` (through `DispositionBar.tsx:idSlug`): its row and
// `SectionCard.tsx:anchorId`'s were rewritten then, as an intended change — the old copy kept case
// and edge dashes and could give `''`. Its output names DOM ids only (a design review's section
// anchors, the note's `id`/`htmlFor` and test ids), nothing stored.
//
// The texts: a section id as the review has them (`doc#heading`), non-ASCII (`Риски — ü 日本`),
// empty and blank, leading and trailing punctuation, `..x`, a trailing `/`, `\`, CRLF, mixed case
// and underscores, one already a slug, and a long one.
//
// Not a row: `MermaidView.tsx`'s `useId()` clean-up, inline in a component render.

import { slug } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { settingFieldId } from '../../../app/(authed)/(admin)/(platform)/settings/settingsModel';
import { baseline, type Cases, cut, site } from './baseline';

const TEXTS: Cases<string> = {
  sectionId: 'design.md#Goals',
  sectionIdWithSpaces: 'design.md#Data model and storage',
  nonAscii: 'design.md#Риски — ü 日本',
  onlyNonAscii: 'Риски',
  empty: '',
  blank: '   ',
  edgePunctuation: '--Goals!!',
  dotDotX: '..x',
  trailingSlash: 'docs/arch/',
  backslash: String.raw`docs\arch.md#Install`,
  crlf: 'line one\r\nline two',
  mixedCase: 'A_b-C d',
  alreadySlug: 'design-md-goals',
  long: `design.md#${'Section '.repeat(20)}`,
};

const SRC = 'apps/web/src/change-requests/components/design-review';
const DISPOSITION = `${SRC}/DispositionBar.tsx:slug`;
const ANCHOR = `${SRC}/SectionCard.tsx:anchorId`;

const idSlug = (sectionId: string): string => slug(sectionId, { fallback: 'section' });
// `anchorId` reaches `idSlug` through its import from `./DispositionBar`.
const anchorId = cut<(sectionId: string) => string>(ANCHOR, { idSlug });

const table = baseline('slug', [
  // `primitives`' `slug`: lowercased, every run of non-`[a-z0-9]` one `-`, edge dashes dropped,
  // `section` when nothing is left.
  site(DISPOSITION, TEXTS, (text) => idSlug(text)),
  // `design-section-<slug>`, the progress rail's scroll target.
  site(ANCHOR, TEXTS, (text) => anchorId(text)),
  // A setting's element id: every character outside `[A-Za-z0-9_-]` becomes `-`, one for one.
  site(
    'apps/web/app/(authed)/(admin)/(platform)/settings/settingsModel.ts:settingFieldId',
    TEXTS,
    (text) => ({
      global: settingFieldId(text, { level: 'global', id: null }),
      customer: settingFieldId(text, {
        level: 'customer',
        id: '00000000-0000-4000-8000-000000000001',
      }),
    }),
  ),
]);

describe('slug: every copy as it answers today', () => {
  it('stores exactly the sites of the table, each once', () => {
    expect(table.storedIds()).toEqual(table.ids());
  });

  for (const row of table.sites) {
    it(row.id, async () => {
      const { now, stored } = await table.outputs(row);
      expect(now).toEqual(stored);
    });
  }
});
