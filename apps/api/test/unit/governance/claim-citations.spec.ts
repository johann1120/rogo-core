// verified-review-cycle 1.4 — an obligation answer may cite a claim (`claim:k1`, or an upstream
// delivery's `claim:<producer>/k1`). The conformance rule resolves it against the claim catalogue
// on the gate context; the work citation takes this delivery's own claim as its work, and an
// upstream one as not; the evidence checks name no line for it; the stamp says `checked`; the
// attestation rule reads a producer's bare claim as that producer's, and a confirm resting on a
// claim rests on the document it renders in.

import type {
  DocumentConformance,
  Obligation,
  ObligationLedger,
  UpstreamConformance,
} from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type {
  AttestationGateContext,
  AttestedProducer,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationFindings,
  confirmCitations,
  stampAttestationVerification,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { DocumentConformanceGateContext } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceFindings,
  documentConformanceReason,
  stampDocumentVerification,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import { checkEvidence } from '../../../src/governance/core/obligation-ledger/evidence-checks.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import {
  CLAIMS_SECTION,
  type ClaimCatalogue,
  type ClaimDelivery,
  upstreamClaimCatalogue,
  withOwnClaims,
} from '../../../src/shared/core/domain/citation/index.js';

const DESIGN = '_rogo/changes/cr-7/design/detailed-design.md';
const DESIGN_CONTENT = `# CR-7\n\n## Approach\n\nText.\n\n## ${CLAIMS_SECTION}\n\n| k1 | retry stops |\n`;
const PLAN = '_rogo/changes/cr-7/plan/plan.md';

const OWN: ClaimDelivery = {
  producer: 'detailed_design',
  claims: [
    { id: 'k1', kind: 'exists', statement: 'retry stops', subject: { path: 'src/retry.ts' } },
  ],
  documents: [{ path: DESIGN, content: DESIGN_CONTENT }],
};

// The detailed design's claims as a downstream doer (the release plan) holds them.
const UPSTREAM: ClaimCatalogue = upstreamClaimCatalogue([OWN]);

function checklist(over: Partial<DocumentProfileEntry> = {}): DocumentProfileEntry {
  const id = over.id ?? 'check.side-effects';
  const items = '## Items\n\n1. **Effects.** Every side effect the change has.\n';
  return {
    id,
    title: 'Side effects',
    description: 'A test checklist.',
    kind: 'checklist',
    status: 'active',
    concerns: ['architecture'],
    activities: { designer: 'Answer each item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    answeredInWork: true,
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/checklists/${id}.md`,
    body: items,
    bodySections: [{ heading: 'Items', content: items }],
    statement: items,
    digest: documentDigest(id, items, 'blocking', ''),
    matchedBy: ['detailed_design'],
    ...over,
  };
}

function profile(entries: DocumentProfileEntry[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'abcd1234abcd1234',
    warnings: [],
    entries,
  };
}

// A doer's gate context: its rendered design written, its own claims over the upstream ones.
function doerCtx(
  over: Partial<DocumentConformanceGateContext> = {},
): DocumentConformanceGateContext {
  return {
    profile: profile([checklist()]),
    pathExists: () => false,
    listing: { entries: new Map([['src/retry.ts', 'file']]), unwalked: new Set() },
    written: [{ path: DESIGN, content: DESIGN_CONTENT }],
    claims: withOwnClaims(undefined, OWN),
    acceptedDecisionIds: [],
    ...over,
  };
}

// The context with no claim catalogue handed in.
function withoutClaims<T extends { claims?: ClaimCatalogue }>(ctx: T): T {
  const copy = { ...ctx };
  delete copy.claims;
  return copy;
}

function answer(locator: string, documentId = 'check.side-effects'): DocumentConformance[] {
  return [{ documentId, status: 'holds', items: [{ n: 1, status: 'holds', locator }] }];
}

// A row answering a document whole by `locator`.
function whole(locator: string): DocumentConformance[] {
  return [{ documentId: 'rule.one', status: 'holds', locator }];
}

// A reviewer's confirm of the detailed design's one obligation, citing `locator`.
function confirm(locator: string): UpstreamConformance {
  return {
    activityType: 'detailed_design',
    documentId: 'check.side-effects',
    obligationId: 'check.side-effects#1',
    assessment: 'confirmed',
    reason: 'the claim states the one side effect',
    locator,
  };
}

function rulesOf(rows: UpstreamConformance[], ctx: AttestationGateContext): string[] {
  return attestationFindings(rows, ctx, true).map((finding) => finding.rule);
}

function rules(rows: DocumentConformance[], ctx: DocumentConformanceGateContext): string[] {
  return documentConformanceFindings(rows, ctx).map((finding) => finding.rule);
}

describe('conformance — a cite_file answer citing a claim', () => {
  it("this delivery's claim answers a work-answered obligation", () => {
    expect(rules(answer('claim:k1'), doerCtx())).toEqual([]);
    expect(rules(answer('claim:detailed_design/k1'), doerCtx())).toEqual([]);
    expect(rules(answer('`claim:k1` — the retry stops'), doerCtx())).toEqual([]);
  });

  it('an unknown claim is refused, naming the claims it may cite', () => {
    const findings = documentConformanceFindings(answer('claim:k9'), doerCtx());
    expect(findings.map((finding) => finding.rule)).toEqual([
      'obligation_citation_missing',
      'obligation_not_cited_in_work',
    ]);
    expect(findings[0]).toEqual({
      rule: 'obligation_citation_missing',
      items: [
        { id: 'check.side-effects#1', locator: 'claim:k9', claims: ['detailed_design/k1', 'k1'] },
      ],
      written: [DESIGN],
    });
    const reason = documentConformanceReason(answer('claim:k9'), doerCtx()) ?? '';
    expect(reason).toContain(
      'check.side-effects#1 cites "claim:k9", a claim no delivery states (the claims: claim:detailed_design/k1, claim:k1)',
    );
    expect(reason).not.toContain('which does not exist in the repository');
    expect(reason).toContain('A claim answers here only when this submission states it');
  });

  it('a claim cited where no claim is stated is refused (a non-adopter: an empty catalogue)', () => {
    const reason = documentConformanceReason(answer('claim:c1'), doerCtx({ claims: new Map() }));
    expect(reason).toContain('a claim no delivery states (none is stated)');
  });

  it('a missing path and an unknown claim in one denial: each in its own words', () => {
    const rows: DocumentConformance[] = [
      {
        documentId: 'check.side-effects',
        status: 'holds',
        items: [{ n: 1, status: 'holds', locator: 'src/gone.ts', locators: ['claim:k9'] }],
      },
    ];
    const ctx = doerCtx({ profile: profile([checklist({ answeredInWork: false })]) });
    const reason = documentConformanceReason(rows, ctx) ?? '';
    expect(reason).toContain('check.side-effects#1 cites "src/gone.ts", which does not exist');
    expect(reason).toContain('check.side-effects#1 cites "claim:k9", a claim no delivery states');
  });

  it('an upstream claim resolves with its producer, and is refused cited bare', () => {
    // The release plan: no claims of its own, the detailed design's upstream.
    const plan = doerCtx({
      written: [{ path: PLAN, content: '# Plan\n\n## P1\n' }],
      claims: withOwnClaims(UPSTREAM, null),
      profile: profile([checklist({ answeredInWork: false })]),
    });
    expect(rules(answer('claim:detailed_design/k1'), plan)).toEqual([]);
    expect(rules(answer('claim:k1'), plan)).toEqual(['obligation_citation_missing']);
  });

  it("an upstream claim is not the doer's work: a work-answered obligation is refused", () => {
    const plan = doerCtx({
      written: [{ path: PLAN, content: '# Plan\n\n## P1\n' }],
      claims: withOwnClaims(UPSTREAM, null),
    });
    expect(rules(answer('claim:detailed_design/k1'), plan)).toEqual([
      'obligation_not_cited_in_work',
    ]);
  });

  it('no catalogue handed in: not checked, said out loud, never refused', () => {
    const warn = vi.fn();
    expect(rules(answer('claim:k1'), withoutClaims(doerCtx({ warn })))).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      'documents: citation for check.side-effects#1 (claim:k1) not checked — no_claims',
    );
  });

  it('a row answering its document whole by a claim', () => {
    const ctx = doerCtx({
      profile: profile([
        checklist({
          id: 'rule.one',
          kind: 'rule',
          modality: 'must',
          answeredInWork: false,
          body: '## Statement\n\nRetry stops.',
          bodySections: [],
          statement: '',
        }),
      ]),
    });
    expect(rules(whole('claim:k1'), ctx)).toEqual([]);
    expect(rules(whole('claim:k7'), ctx)).toEqual(['doc_citation_missing']);
    expect(documentConformanceReason(whole('claim:k7'), ctx)).toContain(
      'rule.one cites "claim:k7", a claim no delivery states',
    );
  });

  it('the stamp says checked of a claim the catalogue holds, not of one it does not', () => {
    const [ok] = stampDocumentVerification(answer('claim:k1'), doerCtx());
    expect(ok?.items?.[0]?.verified).toBe('checked');
    const [unknown] = stampDocumentVerification(answer('claim:k9'), doerCtx());
    expect(unknown?.items?.[0]?.verified).toBe('not_checked');
    const [untold] = stampDocumentVerification(answer('claim:k1'), withoutClaims(doerCtx()));
    expect(untold?.items?.[0]?.verified).toBe('not_checked');
  });
});

describe('evidence checks — a claim locator', () => {
  const ctx = doerCtx();

  it('cite_file: a claim names no line', () => {
    expect(checkEvidence('cite_file', 'claim:k1', ctx)).toEqual({
      outcome: 'not_checked',
      reason: 'no_line',
    });
  });

  it('quote_line: a claim is no quote', () => {
    expect(checkEvidence('quote_line', 'claim:k1', ctx)).toEqual({
      outcome: 'failed',
      failure: { kind: 'quote_malformed' },
    });
  });

  it('name_test: the test name it spells, missing where the work exists, as before claims', () => {
    const work = {
      ...ctx,
      codeExists: true,
      workFiles: new Set(['test/a.spec.ts']),
      contents: new Map([['test/a.spec.ts', "it('works', () => {});\n"]]),
      profile: profile([checklist({ paths: ['test/'] })]),
    };
    expect(checkEvidence('name_test', 'claim:k1', work, 'check.side-effects')).toMatchObject({
      outcome: 'failed',
      failure: { kind: 'test_missing', name: 'claim:k1' },
    });
    expect(
      checkEvidence('name_test', 'claim:k1', { ...work, codeExists: false }, 'check.side-effects'),
    ).toEqual({ outcome: 'not_checked', reason: 'test_not_written' });
  });
});

// ── the reviewer's side ──────────────────────────────────────────────────────

describe('attestation — a producer answer or a confirm citing a claim', () => {
  const OBLIGATION: Obligation = {
    id: 'check.side-effects#1',
    documentId: 'check.side-effects',
    n: 1,
    text: 'Every side effect the change has.',
    level: 'must',
    evidence: 'cite_file',
    digest: 'abcd1234',
  };
  const LEDGER: ObligationLedger = {
    digest: ledgerDigestOf([OBLIGATION]),
    obligations: [OBLIGATION],
  };
  const producer = (locator: string): AttestedProducer => ({
    activityType: 'detailed_design',
    rows: [
      {
        documentId: 'check.side-effects',
        status: 'holds',
        items: [{ n: 1, status: 'holds', locator }],
      },
    ],
    ledger: LEDGER,
  });
  function reviewCtx(over: Partial<AttestationGateContext> = {}): AttestationGateContext {
    return {
      producers: [producer('claim:k1')],
      pathExists: () => true,
      claims: UPSTREAM,
      ...over,
    };
  }

  it("a producer's bare claim is its own: confirmed, it resolves", () => {
    expect(rulesOf([confirm('claim:k1')], reviewCtx())).toEqual([]);
    expect(rulesOf([confirm('claim:detailed_design/k1')], reviewCtx())).toEqual([]);
  });

  it("a confirm of a producer's claim the catalogue does not hold is stale", () => {
    const ctx = reviewCtx({ producers: [producer('claim:k9')] });
    expect(rulesOf([confirm('claim:k9')], ctx)).toEqual(['attestation_stale_locator']);
  });

  it("the reviewer's own unknown claim is unresolved, not hidden behind the producer's", () => {
    expect(rulesOf([confirm('claim:k9')], reviewCtx())).toEqual(['attestation_locator_unresolved']);
  });

  it('no catalogue: neither stale nor unresolved (not checked)', () => {
    expect(rulesOf([confirm('claim:k9')], withoutClaims(reviewCtx()))).toEqual([]);
  });

  it("the reviewer's claim locator is stamped checked when it resolves", () => {
    const [row] = stampAttestationVerification([confirm('claim:k1')], reviewCtx());
    expect(row?.verified).toBe('checked');
    const [none] = stampAttestationVerification([confirm('claim:k1')], withoutClaims(reviewCtx()));
    expect(none?.verified).toBe('not_checked');
  });

  it('a confirm citing a claim names the claim, not the document it renders in (the carry, 5.6)', () => {
    const answered = {
      status: 'holds',
      locator: 'claim:k1',
      evidence: 'cite_file',
    } as const;
    const claim = { kind: 'claim', producer: 'detailed_design', claimId: 'k1' };
    // Bare: the row's producer's claim. What it rests on (its part, its verdict's reads) is the
    // re-check's to read (`review-protocol/recheck.ts`).
    expect(confirmCitations(confirm('claim:k1'), answered as never)).toEqual([claim]);
    // A claim and a file: both, the file with the locator it was cited by.
    expect(confirmCitations(confirm('src/retry.ts:3'), answered as never)).toEqual([
      { kind: 'file', locator: 'src/retry.ts:3', path: 'src/retry.ts' },
      claim,
    ]);
    // Another producer's claim, named.
    expect(confirmCitations(confirm('claim:solution_architect/k2'), answered as never)).toEqual([
      { kind: 'claim', producer: 'solution_architect', claimId: 'k2' },
      claim,
    ]);
    // The same claim twice: once.
    expect(confirmCitations(confirm('claim:detailed_design/k1'), answered as never)).toEqual([
      claim,
    ]);
  });
});
