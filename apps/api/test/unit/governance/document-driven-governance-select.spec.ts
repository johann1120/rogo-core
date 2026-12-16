// Document selector + profile: every predicate axis, exclusion wins,
// draft→info, no cap (every document that applies is delivered), deterministic order, stable
// profile render.

import type { CompiledDocument } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  parseDocumentsProfile,
  profileForActivity,
  renderDocumentsProfile,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import {
  type DocumentActivityFacts,
  type DocumentCrFacts,
  documentReaches,
  effectiveSeverity,
  orderDocuments,
  selectForActivity,
} from '../../../src/governance/core/document-driven-governance/select.js';

const CODER: DocumentActivityFacts = {
  type: 'developer',
  role: 'coder',
  concerns: ['style', 'testing'],
};
const DESIGNER: DocumentActivityFacts = {
  type: 'solution_architect',
  role: 'designer',
  concerns: ['architecture'],
};

const OPEN_CR: DocumentCrFacts = {
  areas: null,
  changedPaths: null,
  requestKind: null,
  rigor: null,
};

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  const id = overrides.id ?? 'rule.base';
  return {
    id,
    title: 'A test document',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { coder: 'Follow it.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'advisory',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/${id}.md`,
    body: '## Statement\n\nIt holds.\n\n## Why\n\nBecause.',
    bodySections: [
      { heading: 'Statement', content: 'It holds.' },
      { heading: 'Why', content: 'Because.' },
    ],
    statement: 'It holds.',
    digest: documentDigest(id, 'It holds.', overrides.severity ?? 'advisory', overrides.modality),
    ...overrides,
  };
}

describe('documentReaches', () => {
  it('reaches by exact activity type key', () => {
    expect(documentReaches(doc({ activities: { developer: 'x' } }), CODER, OPEN_CR)).toBe(true);
    expect(documentReaches(doc({ activities: { developer: 'x' } }), DESIGNER, OPEN_CR)).toBe(false);
  });

  it('reaches by role key', () => {
    expect(documentReaches(doc({ activities: { coder: 'x' } }), CODER, OPEN_CR)).toBe(true);
  });

  it('reaches by concern intersection when no key names the activity', () => {
    const d = doc({ activities: { designer: 'x' }, concerns: ['testing'] });
    expect(documentReaches(d, CODER, OPEN_CR)).toBe(true);
    expect(documentReaches(doc({ activities: { designer: 'x' } }), CODER, OPEN_CR)).toBe(false);
  });

  it('exclusion wins over both key and concern matches, by type or role', () => {
    const byType = doc({ activities: { coder: 'x' }, excludeActivities: ['developer'] });
    const byRole = doc({ activities: { developer: 'x' }, excludeActivities: ['coder'] });
    expect(documentReaches(byType, CODER, OPEN_CR)).toBe(false);
    expect(documentReaches(byRole, CODER, OPEN_CR)).toBe(false);
  });

  it('functionalAreas: intersect with ancestor-expanded CR areas; empty admits; unclassified admits', () => {
    const scoped = doc({ functionalAreas: ['invoicing'] });
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, areas: ['invoicing', 'billing'] })).toBe(
      true,
    );
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, areas: ['auth'] })).toBe(false);
    // Unclassified CR = superset semantics.
    expect(documentReaches(scoped, CODER, OPEN_CR)).toBe(true);
    expect(documentReaches(doc({}), CODER, { ...OPEN_CR, areas: ['auth'] })).toBe(true);
  });

  it('paths are literal prefixes; excludePaths always wins; no diff admits', () => {
    const scoped = doc({ paths: ['apps/web'], excludePaths: ['apps/web/generated'] });
    expect(
      documentReaches(scoped, CODER, { ...OPEN_CR, changedPaths: ['apps/web/src/page.tsx'] }),
    ).toBe(true);
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, changedPaths: ['apps/api/x.ts'] })).toBe(
      false,
    );
    // Every matching file excluded → does not apply.
    expect(
      documentReaches(scoped, CODER, { ...OPEN_CR, changedPaths: ['apps/web/generated/a.ts'] }),
    ).toBe(false);
    // A prefix is a directory, not a substring.
    expect(
      documentReaches(scoped, CODER, { ...OPEN_CR, changedPaths: ['apps/webby/src/a.ts'] }),
    ).toBe(false);
    expect(documentReaches(scoped, CODER, OPEN_CR)).toBe(true);
  });

  it('requestKinds: empty admits all; a set list filters; unknown kind admits', () => {
    const scoped = doc({ requestKinds: ['bug'] });
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, requestKind: 'bug' })).toBe(true);
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, requestKind: 'feature' })).toBe(false);
    expect(documentReaches(scoped, CODER, OPEN_CR)).toBe(true);
  });

  it('minRigor binds only where the map declares a floor', () => {
    const scoped = doc({ minRigor: 'full' });
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, rigor: 'full' })).toBe(true);
    expect(documentReaches(scoped, CODER, { ...OPEN_CR, rigor: 'minimal' })).toBe(false);
    // No declared floor anywhere = the document does not bind.
    expect(documentReaches(scoped, CODER, OPEN_CR)).toBe(false);
  });

  it('deprecated and superseded documents never deliver', () => {
    expect(documentReaches(doc({ status: 'deprecated' }), CODER, OPEN_CR)).toBe(false);
    expect(documentReaches(doc({ status: 'superseded' }), CODER, OPEN_CR)).toBe(false);
  });
});

describe('effectiveSeverity', () => {
  it('draft is forced to info whatever the authored severity', () => {
    expect(effectiveSeverity(doc({ status: 'draft', severity: 'blocking' }))).toBe('info');
    expect(effectiveSeverity(doc({ severity: 'blocking' }))).toBe('blocking');
  });
});

describe('orderDocuments', () => {
  it('severity desc, then narrowest scope, then id — deterministic', () => {
    const wide = doc({ id: 'rule.wide', severity: 'blocking' });
    const narrow = doc({ id: 'rule.narrow', severity: 'blocking', paths: ['apps/web'] });
    const advisory = doc({ id: 'rule.advisory', severity: 'advisory' });
    const info = doc({ id: 'rule.info', severity: 'info' });
    const draftBlocking = doc({ id: 'rule.draft', severity: 'blocking', status: 'draft' });

    const ordered = orderDocuments([info, wide, draftBlocking, advisory, narrow]);
    expect(ordered.map((d) => d.id)).toEqual([
      'rule.narrow',
      'rule.wide',
      'rule.advisory',
      'rule.draft', // draft → info tier
      'rule.info',
    ]);
    // Same input in another order gives the same answer.
    expect(orderDocuments([narrow, advisory, info, draftBlocking, wide])).toEqual(ordered);
  });
});

describe('selectForActivity', () => {
  // architecture-base-documents 1.5: no cap — every document that applies reaches the agent.
  it('delivers every blocking document that applies, however many', () => {
    const docs = Array.from({ length: 15 }, (_, i) =>
      doc({ id: `rule.b${String(i).padStart(2, '0')}`, severity: 'blocking' }),
    );
    const selection = selectForActivity(docs, CODER, OPEN_CR);
    expect(selection.delivered).toHaveLength(15);
    expect(Object.keys(selection)).toEqual(['delivered']);
  });

  it('delivers every advisory document too, blocking ones first', () => {
    const blocking = doc({ id: 'rule.a-blocking', severity: 'blocking' });
    const advisories = Array.from({ length: 45 }, (_, i) =>
      doc({ id: `std.a${String(i).padStart(2, '0')}`, severity: 'advisory' }),
    );
    const { delivered } = selectForActivity([...advisories, blocking], CODER, OPEN_CR);
    expect(delivered).toHaveLength(46);
    expect(delivered[0]?.id).toBe('rule.a-blocking');
  });
});

describe('buildDocumentProfile / render / parse', () => {
  it('is the CR-wide superset: union on who, matchedBy names the activities', () => {
    const forCoder = doc({ id: 'rule.coder', activities: { coder: 'x' } });
    const forDesigner = doc({ id: 'arch.designer', activities: { designer: 'x' } });
    const forNobody = doc({
      id: 'rule.nobody',
      activities: { closer: 'x' },
      concerns: ['process'],
    });
    const areaMiss = doc({ id: 'rule.other-area', functionalAreas: ['auth'] });

    const profile = buildDocumentProfile(
      { documents: [forCoder, forDesigner, forNobody, areaMiss], warnings: ['w1'] },
      [CODER, DESIGNER],
      { ...OPEN_CR, areas: ['invoicing'] },
    );
    expect(profile.entries.map((e) => [e.id, e.matchedBy])).toEqual([
      ['arch.designer', ['solution_architect']],
      ['rule.coder', ['developer']],
    ]);
    expect(profile.warnings).toEqual(['w1']);
  });

  it('digest moves with the delivered set, not with prose; render round-trips byte-stable', () => {
    const a = doc({ id: 'rule.a' });
    const index = { documents: [a], warnings: [] };
    const p1 = buildDocumentProfile(index, [CODER], OPEN_CR);
    const p2 = buildDocumentProfile(
      { documents: [{ ...a, body: `${a.body}\nMore prose.` }], warnings: [] },
      [CODER],
      OPEN_CR,
    );
    const p3 = buildDocumentProfile(
      { documents: [a, doc({ id: 'rule.b' })], warnings: [] },
      [CODER],
      OPEN_CR,
    );
    expect(p2.profileDigest).toBe(p1.profileDigest);
    expect(p3.profileDigest).not.toBe(p1.profileDigest);

    const rendered = renderDocumentsProfile(p1);
    expect(renderDocumentsProfile(parseDocumentsProfile(rendered))).toBe(rendered);
  });
});

// review-gate-robustness 4a — prod CR-1's plan reviewer reached 20 blocking documents and, under
// the cap that existed then, kept 12 by scope breadth and id alone. With no cap every one is
// delivered; the tiers still decide what the prompt reads first.
describe('tiers within a severity', () => {
  // Twelve blocking documents that reach the coder by concern only.
  const rest = Array.from({ length: 12 }, (_, i) =>
    doc({
      id: `rule.a${String(i).padStart(2, '0')}`,
      severity: 'blocking',
      concerns: ['style'],
      activities: {},
    }),
  );
  const claimed = doc({
    id: 'rule.zz-claimed',
    severity: 'blocking',
    concerns: ['style'],
    activities: {},
  });
  const addressed = doc({
    id: 'rule.zz-addressed',
    severity: 'blocking',
    concerns: [],
    activities: { developer: 'Hold to it.' },
  });
  const docs = [...rest, claimed, addressed];

  it('orders a document addressed to the activity, then a claimed one, ahead of the rest', () => {
    const { delivered } = selectForActivity(docs, CODER, OPEN_CR, new Set(['rule.zz-claimed']));
    expect(delivered.slice(0, 2).map((d) => d.id)).toEqual([
      'rule.zz-addressed',
      'rule.zz-claimed',
    ]);
    expect(delivered).toHaveLength(14);
  });

  it('without a claim the claimed document is just one of the rest', () => {
    const { delivered } = selectForActivity(docs, CODER, OPEN_CR);
    expect(delivered[0]?.id).toBe('rule.zz-addressed');
    expect(delivered.at(-1)?.id).toBe('rule.zz-claimed');
  });

  it('never ranks an addressed advisory document above an unaddressed blocking one', () => {
    const advisory = doc({
      id: 'rule.advice',
      severity: 'advisory',
      activities: { developer: 'x' },
    });
    const { delivered } = selectForActivity([advisory, ...rest], CODER, OPEN_CR);
    expect(delivered.at(-1)?.id).toBe('rule.advice');
  });

  it("names only the producers' claims on a document this activity is not delivered", () => {
    const superset = buildDocumentProfile({ documents: docs, warnings: [] }, [CODER], OPEN_CR);
    const claims = [
      { activityType: 'release_planner', documentId: 'rule.zz-claimed' },
      { activityType: 'release_planner', documentId: 'rule.a11' },
      { activityType: 'release_planner', documentId: 'rule.not-in-catalog' },
    ];
    const slice = profileForActivity(superset, CODER, OPEN_CR, claims);
    expect(slice.entries).toHaveLength(14);
    expect(slice.claimsNotDelivered).toEqual([
      { activityType: 'release_planner', documentId: 'rule.not-in-catalog' },
    ]);
    expect(profileForActivity(superset, CODER, OPEN_CR).claimsNotDelivered).toBeUndefined();
  });

  it('names the claims owed only for an activity that attests them', () => {
    const superset = buildDocumentProfile({ documents: docs, warnings: [] }, [CODER], OPEN_CR);
    const claims = [
      { activityType: 'release_planner', documentId: 'rule.zz-claimed' },
      { activityType: 'release_planner', documentId: 'rule.not-in-catalog' },
    ];
    expect(profileForActivity(superset, CODER, OPEN_CR, claims, true).claimsOwed).toEqual([
      { activityType: 'release_planner', documentId: 'rule.zz-claimed' },
    ]);
    expect(profileForActivity(superset, CODER, OPEN_CR, [], true).claimsOwed).toEqual([]);
    expect(profileForActivity(superset, CODER, OPEN_CR, claims).claimsOwed).toBeUndefined();
  });
});

// design-levels-adoption 3.4 follow-up: a level reads first the documents that carry items of its
// own stage. A checklist listing a `[code]` item ranks first for a coder at stage `code`, ahead
// of documents addressed to it by role; one whose items are all another stage's is still delivered.
// A blocking checklist reaching the coder by concern alone, its `## Items` as given.
function checklist(id: string, items: string): CompiledDocument {
  return doc({
    id,
    kind: 'checklist',
    severity: 'blocking',
    concerns: ['style'],
    activities: {},
    body: `## Items\n\n${items}\n`,
  });
}

describe('the step stage in the order', () => {
  const STAGED_CODER: DocumentActivityFacts = { ...CODER, obligationStage: 'code' };
  const addressed = Array.from({ length: 12 }, (_, i) =>
    doc({
      id: `rule.a${String(i).padStart(2, '0')}`,
      severity: 'blocking',
      activities: { coder: 'Hold to it.' },
    }),
  );
  const ownStage = checklist(
    'check.zz-code',
    '1. [code] **The call has a timeout.** Judged on the diff.\n2. [design] **It is retried.** Designed.',
  );
  const otherStages = checklist(
    'check.zz-design',
    '1. [design] **It is retried.** Designed.\n2. [architect] **It names the part.** Chosen.',
  );

  it('ranks a document carrying an item of the step’s stage ahead of the addressed ones', () => {
    const { delivered } = selectForActivity([...addressed, ownStage], STAGED_CODER, OPEN_CR);
    expect(delivered[0]?.id).toBe('check.zz-code');
    expect(delivered).toHaveLength(13);
  });

  it('without a stage the same document is just one of the rest', () => {
    const { delivered } = selectForActivity([...addressed, ownStage], CODER, OPEN_CR);
    expect(delivered.at(-1)?.id).toBe('check.zz-code');
  });

  it('delivers a document owing the step nothing as well', () => {
    const { delivered } = selectForActivity([...addressed, otherStages], STAGED_CODER, OPEN_CR);
    expect(delivered.map((d) => d.id)).toContain('check.zz-design');
    expect(delivered).toHaveLength(13);
  });
});
