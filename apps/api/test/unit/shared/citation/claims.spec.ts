// The `claim:` locator (verified-review-cycle 1.4): what it parses to — this delivery's claim
// (`claim:k3`), an upstream one with its producer (`claim:detailed_design/k3`) — what a lookup
// answers for it over the claim catalogue handed in as data (found, the doer's `no_claim`, or not
// checked without a catalogue), that nothing is read for it, its excerpt, and the catalogue
// builder: own claims keyed bare and by producer, upstream ones by producer alone, the document
// they render in.

import { describe, expect, it } from 'vitest';

import {
  CLAIMS_SECTION,
  type ClaimDelivery,
  claimExcerpt,
  claimKey,
  claimOfProducer,
  excerptOf,
  isClaimLocator,
  lookup,
  parseLocator,
  pathsToRead,
  upstreamClaimCatalogue,
  withOwnClaims,
} from '../../../../src/shared/core/domain/citation/index.js';
import type { ClaimCatalogue, Listing } from '../../../../src/shared/core/domain/citation/types.js';

const DOC = '_rogo/changes/cr-7/design/detailed-design.md';
const DOC_CONTENT = [
  '# CR-7 — detailed design',
  '',
  '## Approach',
  '',
  'Retry stops at claim:k1.',
  '',
  `## ${CLAIMS_SECTION}`,
  '',
  '| id | statement |',
  '|---|---|',
  '| k1 | retry stops after three turns |',
  '',
].join('\n');

const OWN: ClaimDelivery = {
  producer: 'detailed_design',
  claims: [
    {
      id: 'k1',
      kind: 'exists',
      statement: 'retry stops after three turns',
      subject: { path: 'src/retry.ts', symbol: 'retry' },
      locators: ['src/retry.ts:12'],
    },
    { id: 'k2', kind: 'setting', statement: 'the cap is 5', subject: { path: 'src/cap.ts' } },
  ],
  documents: [
    { path: '_rogo/changes/cr-7/design/other.md', content: '## Other\n' },
    { path: DOC, content: DOC_CONTENT },
  ],
};

const UPSTREAM: ClaimDelivery = {
  producer: 'solution_architect',
  claims: [
    { id: 'k1', kind: 'doc_fact', statement: 'the doc says so', subject: { path: 'README.md' } },
  ],
  documents: [{ path: '_rogo/changes/cr-7/design/design.md' }],
};

const NO_LISTING: Listing = { entries: new Map(), unwalked: new Set() };

describe('parseLocator — a claim locator', () => {
  it("this delivery's claim, bare", () => {
    expect(parseLocator('claim:k3')).toEqual({ raw: 'claim:k3', path: null, claim: { id: 'k3' } });
  });

  it("an upstream delivery's claim names its producer", () => {
    expect(parseLocator('claim:detailed_design/k3')).toEqual({
      raw: 'claim:detailed_design/k3',
      path: null,
      claim: { producer: 'detailed_design', id: 'k3' },
    });
  });

  it('is lower-cased, read in backticks, and keeps a dash note as its name', () => {
    expect(parseLocator('Claim:K3')).toMatchObject({ claim: { id: 'k3' } });
    expect(parseLocator('`claim:k3`')).toMatchObject({ path: null, claim: { id: 'k3' } });
    expect(parseLocator('`claim:k3` — the retry stops')).toMatchObject({
      claim: { id: 'k3' },
      name: 'the retry stops',
    });
    expect(parseLocator('claim:k3 — the retry stops')).toMatchObject({
      claim: { id: 'k3' },
      name: 'the retry stops',
    });
    // Words after it with no dash: ignored, as after a line.
    expect(parseLocator('claim:k3 says so')).toEqual({
      raw: 'claim:k3 says so',
      path: null,
      claim: { id: 'k3' },
    });
  });

  it('a token that is not a claim name reads as any other text', () => {
    // A file `claim`, line 12 — as before claims.
    expect(parseLocator('claim:12')).toMatchObject({ path: 'claim', line: 12 });
    expect(isClaimLocator(parseLocator('claim:'))).toBe(false);
    expect(isClaimLocator(parseLocator('claim:a/b/c'))).toBe(false);
    expect(isClaimLocator(parseLocator('src/claim.ts'))).toBe(false);
    expect(isClaimLocator(parseLocator('`claim:k3` retries twice'))).toBe(false);
  });

  it('an unknown id still parses as a claim (the lookup refuses it)', () => {
    expect(parseLocator('claim:c1')).toEqual({ raw: 'claim:c1', path: null, claim: { id: 'c1' } });
  });
});

describe('the claim catalogue', () => {
  const catalogue = withOwnClaims(upstreamClaimCatalogue([UPSTREAM]), OWN);

  it('keys own claims bare and by producer; upstream ones by producer alone', () => {
    expect([...catalogue.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'detailed_design/k1',
      'detailed_design/k2',
      'k1',
      'k2',
      'solution_architect/k1',
    ]);
    expect(catalogue.get('k1')?.own).toBe(true);
    expect(catalogue.get('solution_architect/k1')?.own).toBe(false);
  });

  it('a claim renders in the document holding the claims section; else the first; else none', () => {
    expect(catalogue.get('k1')?.rendered).toEqual({ path: DOC, section: CLAIMS_SECTION });
    expect(catalogue.get('solution_architect/k1')?.rendered.path).toBe(
      '_rogo/changes/cr-7/design/design.md',
    );
    const none = withOwnClaims(undefined, { ...OWN, documents: [] });
    expect(none.get('k1')?.rendered.path).toBe('');
    const declared = withOwnClaims(undefined, {
      ...OWN,
      documents: [{ path: 'a.md' }, { path: 'b.md', sections: ['current behaviour'] }],
    });
    expect(declared.get('k1')?.rendered.path).toBe('b.md');
  });

  it("drops an earlier delivery of its own producer's claims, and own claims of another delivery", () => {
    const earlier = upstreamClaimCatalogue([
      { ...OWN, claims: [{ id: 'k9', kind: 'exists', statement: 'old', subject: { path: 'x' } }] },
    ]);
    const merged = withOwnClaims(earlier, OWN);
    expect(merged.has('detailed_design/k9')).toBe(false);
    // Re-merging a catalogue that already holds own claims replaces them, never keeps both.
    expect([...withOwnClaims(merged, null).keys()]).toEqual([]);
  });

  it('a producer not known: its claims are cited bare alone', () => {
    expect([...withOwnClaims(undefined, { ...OWN, producer: '' }).keys()]).toEqual(['k1', 'k2']);
  });

  it('an upstream producer listed twice keeps its first delivery', () => {
    const twice = upstreamClaimCatalogue([
      UPSTREAM,
      { ...UPSTREAM, claims: UPSTREAM.claims.map((claim) => ({ ...claim, statement: 'later' })) },
    ]);
    expect(twice.get('solution_architect/k1')?.statement).toBe('the doc says so');
  });

  it('claimKey and claimOfProducer', () => {
    expect(claimKey({ id: 'k3' })).toBe('k3');
    expect(claimKey({ producer: 'detailed_design', id: 'k3' })).toBe('detailed_design/k3');
    expect(claimOfProducer(parseLocator('claim:k3'), 'detailed_design')).toMatchObject({
      claim: { producer: 'detailed_design', id: 'k3' },
    });
    // An upstream one keeps its own producer; a path is left as it is.
    expect(claimOfProducer(parseLocator('claim:release_plan/k3'), 'detailed_design')).toMatchObject(
      {
        claim: { producer: 'release_plan', id: 'k3' },
      },
    );
    expect(claimOfProducer(parseLocator('src/a.ts'), 'detailed_design')).toEqual(
      parseLocator('src/a.ts'),
    );
  });
});

describe('lookup — a claim locator', () => {
  const claims: ClaimCatalogue = withOwnClaims(upstreamClaimCatalogue([UPSTREAM]), OWN);

  it('found in the catalogue: the claim, and the document it renders in', () => {
    const found = lookup(parseLocator('claim:k1'), { claims }, { need: 'excerpt' });
    expect(found).toMatchObject({ found: true, kind: 'claim', path: DOC, via: 'claims' });
    expect(found.found === true && found.claim?.id).toBe('k1');
    expect(
      lookup(parseLocator('claim:solution_architect/k1'), { claims }, { need: 'path' }),
    ).toMatchObject({
      found: true,
      claim: { producer: 'solution_architect', own: false },
    });
  });

  it("an unknown id is the doer's no_claim, with every key it may cite", () => {
    expect(lookup(parseLocator('claim:c1'), { claims }, { need: 'path' })).toEqual({
      found: false,
      why: 'no_claim',
      path: null,
      claim: 'c1',
      known: ['detailed_design/k1', 'detailed_design/k2', 'k1', 'k2', 'solution_architect/k1'],
    });
    // An upstream claim cited bare is not this delivery's.
    expect(
      lookup(
        parseLocator('claim:k1'),
        { claims: upstreamClaimCatalogue([UPSTREAM]) },
        { need: 'path' },
      ),
    ).toMatchObject({
      found: false,
      why: 'no_claim',
    });
  });

  it('never looked for on disk: a listing or a written file of that name does not answer', () => {
    const listing: Listing = { entries: new Map([['claim:k9', 'file']]), unwalked: new Set() };
    expect(
      lookup(
        parseLocator('claim:k9'),
        { claims, listing, written: [{ path: 'claim:k9' }] },
        {
          need: 'path',
        },
      ),
    ).toMatchObject({ found: false, why: 'no_claim' });
  });

  it('no catalogue handed in: not checked', () => {
    expect(lookup(parseLocator('claim:k1'), { listing: NO_LISTING }, { need: 'path' })).toEqual({
      found: null,
      why: 'no_claims',
      path: null,
    });
  });

  it('under name_test it is the test name its text spells, as before claims', () => {
    const missing = lookup(
      parseLocator('claim:k1'),
      {
        claims,
        workFiles: new Set(['test/a.spec.ts']),
        contents: new Map([['test/a.spec.ts', "it('works', () => {});\n"]]),
      },
      { need: 'place', evidenceKind: 'name_test', scope: { paths: ['test/'] }, codeExists: true },
    );
    expect(missing).toMatchObject({ found: false, why: 'name_not_found', name: 'claim:k1' });
  });

  it('nothing is read for it', () => {
    expect(
      pathsToRead(
        [
          { locator: parseLocator('claim:k1'), need: 'excerpt', evidenceKind: 'cite_file' },
          { locator: parseLocator('claim:c9'), need: 'place' },
        ],
        { claims },
        { cap: 5 },
      ),
    ).toEqual([]);
  });

  it('its excerpt is the claim itself', () => {
    const found = lookup(parseLocator('claim:k1'), { claims }, { need: 'excerpt' });
    if (found.found !== true) throw new Error('expected found');
    const excerpt = excerptOf(found, 2000);
    expect(excerpt).toBe(
      [
        `claim k1 (exists), stated by detailed_design — ${DOC}#${CLAIMS_SECTION}`,
        'retry stops after three turns',
        'subject: src/retry.ts (retry)',
        'shown at: src/retry.ts:12',
      ].join('\n'),
    );
    const ref = claims.get('k2');
    if (ref === undefined) throw new Error('expected k2');
    expect(claimExcerpt(ref, 30).length).toBeLessThanOrEqual(30);
  });
});
