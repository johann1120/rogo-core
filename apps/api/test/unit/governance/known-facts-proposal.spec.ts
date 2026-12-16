// A refuted claim with a document as its evidence becomes a proposed fact (verified-review-cycle
// 10.1): its source (the document, the line, the words the refutation read there), its functional
// area (the code map's for the claim's subject) and one identity for the same words however many
// claims they refute. Also the facts' document (`_rogo/facts/<area>.md`) round trip, and a fact's
// standing on its own source (10.3).

import { describe, expect, it } from 'vitest';
import {
  parseFactDocument,
  renderFactDocument,
} from '../../../src/governance/core/known-facts/document.js';
import {
  factDocumentId,
  factDocumentPath,
  factKeyOf,
  isDocumentPath,
  quoteOfEvidence,
} from '../../../src/governance/core/known-facts/fact.js';
import {
  isDocumentEvidenced,
  proposalsFromRefutations,
  type Refutation,
} from '../../../src/governance/core/known-facts/proposal.js';
import { standingOf } from '../../../src/governance/core/known-facts/standing.js';
import { checkClaim } from '../../../src/shared/core/domain/citation/index.js';

const DEPLOY = `# Deploy

### A failed migration

A migration that fails is recorded as failed in \`_prisma_migrations\`, and from then on every
\`prisma migrate deploy\` refuses with **P3009** — so every api start fails the same way, and
restarting the container does not recover it.

### Something else

Text.
`;

function docFactClaim(id: string, expected: string) {
  return {
    id,
    kind: 'doc_fact',
    statement: `${id}: a failed migration re-applies on restart`,
    subject: { path: '_docs/deploy.md', symbol: 'A failed migration' },
    locators: [],
    expected,
  };
}

// The claim refuted by the deterministic check, as the gate refutes it.
function refutationOf(claim: ReturnType<typeof docFactClaim>): Refutation {
  const check = checkClaim(claim, {
    files: new Map([['_docs/deploy.md', { read: 'ok', content: DEPLOY }]]),
  });
  if (check.outcome !== 'refuted') throw new Error(`expected a refutation, got ${check.outcome}`);
  return { claim, evidence: check.evidence };
}

function AREAS(path: string): readonly string[] | null {
  if (path.startsWith('_docs/')) return ['project-docs'];
  return path.startsWith('apps/') ? ['api'] : [];
}

describe('a refuted doc-evidenced claim becomes a proposed fact', () => {
  it('carries the source — document, line, the words read — and the subject’s area', () => {
    const [proposal] = proposalsFromRefutations(
      [refutationOf(docFactClaim('k01', 'the next container start runs it again'))],
      { areasOf: AREAS },
    );
    expect(proposal).toMatchObject({
      functionalArea: 'project-docs',
      source: { path: '_docs/deploy.md', line: 3, section: 'A failed migration' },
      origin: {
        claimId: 'k01',
        claimStatement: 'k01: a failed migration re-applies on restart',
        claimExpected: 'the next container start runs it again',
      },
    });
    expect(proposal?.source.quote).toContain('refuses with **P3009**');
    expect(proposal?.source.quote).toContain('restarting the container does not recover it.');
    expect(proposal?.statement).toBe(
      'A migration that fails is recorded as failed in `_prisma_migrations`, and from then on every `prisma migrate deploy` refuses with **P3009** — so every api start fails the same way, and restarting the container does not recover it.',
    );
    expect(proposal?.factKey).toMatch(/^deploy-md-[0-9a-f]{8}$/u);
  });

  it('two claims refuted on the same words propose one fact, the first its origin', () => {
    const proposals = proposalsFromRefutations(
      [
        refutationOf(docFactClaim('k01', 'the next container start runs it again')),
        refutationOf(docFactClaim('k02', 'a failed transactional DDL leaves nothing')),
      ],
      { areasOf: AREAS },
    );
    expect(proposals).toHaveLength(1);
    expect(proposals[0]?.origin.claimId).toBe('k01');
  });

  it('any refutation whose evidence is in a document counts; one in code does not', () => {
    const inDoc: Refutation = {
      claim: {
        id: 'k03',
        kind: 'order',
        subject: { path: 'apps/api/src/a.ts' },
        expected: ['a', 'b'],
      },
      evidence: { path: 'README.md', line: 4, read: 'Run b before a.' },
    };
    const inCode: Refutation = {
      claim: { id: 'k04', kind: 'fields', subject: { path: 'apps/api/src/a.ts' }, expected: [] },
      evidence: { path: 'apps/api/src/a.ts', line: 2, read: 'logger.info({ a }, "x")' },
    };
    expect(isDocumentEvidenced(inDoc)).toBe(true);
    expect(isDocumentEvidenced(inCode)).toBe(false);
    const proposals = proposalsFromRefutations([inDoc, inCode], { areasOf: AREAS });
    expect(proposals.map((p) => [p.functionalArea, p.source.path, p.statement])).toEqual([
      ['api', 'README.md', 'Run b before a.'],
    ]);
  });

  it('nothing to state is no fact: a refutation that read no words, or found the file absent', () => {
    const absent = checkClaim(docFactClaim('k05', 'x'), {
      files: new Map([['_docs/deploy.md', { read: 'absent' }]]),
    });
    expect(absent.outcome).toBe('refuted');
    const proposals = proposalsFromRefutations(
      [
        {
          claim: docFactClaim('k05', 'x'),
          evidence: absent.outcome === 'refuted' ? absent.evidence : { path: '_docs/deploy.md' },
        },
      ],
      { areasOf: AREAS },
    );
    expect(proposals).toEqual([]);
  });

  it('the subject no area claims falls back to the change request’s primary area', () => {
    const refutation = refutationOf(docFactClaim('k06', 'nope'));
    const proposals = proposalsFromRefutations([refutation], {
      areasOf: () => [],
      fallbackArea: 'migrations',
    });
    expect(proposals[0]?.functionalArea).toBe('migrations');
    expect(proposalsFromRefutations([refutation], { areasOf: () => null })).toEqual([]);
  });

  it('a bounded read is cut back to its last whole sentence', () => {
    expect(quoteOfEvidence('One. Two three…')).toBe('One.');
    expect(quoteOfEvidence('No sentence end at al…')).toBeNull();
    expect(quoteOfEvidence('Whole.')).toBe('Whole.');
  });

  it('the key is the document and its normalised words, whatever the wrapping and emphasis', () => {
    expect(factKeyOf({ path: '_docs/deploy.md', quote: 'refuses with **P3009**' })).toBe(
      factKeyOf({ path: './_docs/deploy.md', quote: 'refuses   with\nP3009' }),
    );
    expect(factKeyOf({ path: '_docs/deploy.md', quote: 'a' })).not.toBe(
      factKeyOf({ path: '_docs/other.md', quote: 'a' }),
    );
    expect(isDocumentPath('_docs/deploy.md')).toBe(true);
    expect(isDocumentPath('apps/api/src/a.ts')).toBe(false);
  });
});

describe('the facts document: `_rogo/facts/<area>.md`', () => {
  const entries = [
    {
      key: 'deploy-md-1a2b3c4d',
      statement: 'A failed migration MUST be resolved by hand.',
      source: {
        path: '_docs/deploy.md',
        line: 448,
        section: 'A failed migration',
        quote: '### A failed migration\n\nrefuses with **P3009**',
      },
      acceptedOn: 'CR-14',
    },
  ];

  it('renders a reference document bound to the area, and parses back what it rendered', () => {
    const text = renderFactDocument('migrations', entries);
    expect(text).toContain(`id: ${factDocumentId('migrations')}`);
    expect(text).toContain('kind: reference');
    expect(text).toContain('functionalAreas: [migrations]');
    expect(text).toContain(
      'Source: `_docs/deploy.md:448` (A failed migration) · accepted on CR-14',
    );
    // A reference document carries no all-caps RFC 2119 keyword.
    expect(text).not.toMatch(/\bMUST\b/u);
    expect(parseFactDocument(text)).toEqual([
      { ...entries[0], statement: 'A failed migration must be resolved by hand.' },
    ]);
    expect(factDocumentPath('migrations')).toBe('_rogo/facts/migrations.md');
  });

  it('is byte-identical when rendered twice from the same facts, in any order', () => {
    const other = { ...entries[0], key: 'a-first' } as (typeof entries)[number];
    expect(renderFactDocument('migrations', [entries[0] as never, other])).toBe(
      renderFactDocument('migrations', [other, entries[0] as never]),
    );
  });
});

describe('a fact’s standing on its own source (10.3)', () => {
  const fact = {
    source: {
      path: '_docs/deploy.md',
      section: 'A failed migration',
      quote: 'refuses with **P3009** — so every api start fails the same way',
    },
  };

  it('holds while its source says it, wherever in the section it moved', () => {
    expect(standingOf(fact, { read: 'ok', content: DEPLOY })).toEqual({ standing: 'holds' });
    expect(standingOf(fact, { read: 'ok', content: `Intro.\n\n${DEPLOY}` })).toEqual({
      standing: 'holds',
    });
  });

  it('is contradicted once its source no longer says it, with what the source says now', () => {
    const changed = DEPLOY.replace('refuses with **P3009**', 'retries on the next start');
    const standing = standingOf(fact, { read: 'ok', content: changed });
    expect(standing).toMatchObject({
      standing: 'contradicted',
      evidence: { path: '_docs/deploy.md', found: 'the quote is not in "A failed migration"' },
    });
    expect(standingOf(fact, { read: 'absent' })).toMatchObject({ standing: 'contradicted' });
  });

  it('settles nothing when its source was not read', () => {
    expect(standingOf(fact)).toMatchObject({ standing: 'unknown' });
    expect(standingOf(fact, { read: 'unreadable' })).toMatchObject({ standing: 'unknown' });
  });
});

describe('a doc_fact claim on the landed facts file, read as a file', () => {
  it('checks a quote across the source’s lines as it does on the source', () => {
    const quote =
      'A migration that fails is recorded as failed in `_prisma_migrations`, and from then on every\n`prisma migrate deploy` refuses with **P3009**';
    const text = renderFactDocument('migrations', [
      {
        key: 'deploy-md-1a2b3c4d',
        statement: 'A failed migration is never re-applied.',
        source: { path: '_docs/deploy.md', line: 448, quote },
      },
    ]);
    const files = new Map([
      [factDocumentPath('migrations'), { read: 'ok' as const, content: text }],
    ]);
    const claim = (expected: string) => ({
      kind: 'doc_fact',
      subject: { path: factDocumentPath('migrations'), symbol: 'deploy-md-1a2b3c4d' },
      expected,
    });
    expect(
      checkClaim(claim('from then on every `prisma migrate deploy` refuses'), { files }),
    ).toMatchObject({ outcome: 'holds' });
    expect(checkClaim(claim('the next start re-applies it'), { files })).toMatchObject({
      outcome: 'refuted',
    });
    expect(parseFactDocument(text)[0]?.source.quote).toBe(quote);
  });
});
