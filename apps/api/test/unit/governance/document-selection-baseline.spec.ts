// What a step receives for a given functional area
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 0, step 0.4),
// as Phase 2 (2.2, 2.4) changed it: every reader on the hierarchy.
//
// Control documents go through the real shared resolution (`resolve.ts`):
// the CR's areas are compiled against the real code map and expanded to
// every functional area that MEETS one — ancestors and descendants, with
// former ids (`meetingIds`) — then matched by `select.ts`. Decision
// precedent goes through the gatherers' query (`decisionQueryAreas`, the same
// expansion) and `relevance.ts`, which matches the expanded ids exactly. The
// documents are served by the fake catalog; everything else is the
// production code.

import type { CompiledDocument, DecisionRecord } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CrAreas } from '../../../src/change-requests/core/domain/cr-areas.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import type { RepoSource } from '../../../src/governance/core/code-map-driven-governance/cr-read-scope.js';
import {
  decisionQueryAreas,
  selectRelevant,
} from '../../../src/governance/core/design-decision-driven-governance/relevance.js';
import {
  resolveCrDocumentProfile,
  resolveDocumentsForActivity,
} from '../../../src/governance/core/document-driven-governance/resolve.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';

const WORKTREE = '/fake/worktree';

function policy(area: string, parent?: string, extra = ''): string {
  const parentLine = parent === undefined ? '' : `parent: ${parent}\n`;
  return `functionalArea: ${area}\nname: ${area}\npurpose: The ${area} area.\n${parentLine}${extra}`;
}

// api › api-persistence › api-migrations; web; reports, whose folder is under
// apps/web but whose declared parent is api; a cross-cutting area.
const CODE_MAP: Record<string, string> = {
  '_rogo/policy.yaml': 'crossCutting: false\n',
  'apps/api/_rogo/policy.yaml': policy('api'),
  'apps/api/src/persistence/_rogo/policy.yaml': policy('api-persistence', 'api'),
  'apps/api/src/persistence/migrations/_rogo/policy.yaml': policy(
    'api-migrations',
    'api-persistence',
  ),
  'apps/web/_rogo/policy.yaml': policy('web'),
  'apps/web/src/reports/_rogo/policy.yaml': policy('reports', 'api'),
  'ops/_rogo/policy.yaml': policy('observability', undefined, 'crossCutting: true\n'),
};

function sourceOf(files: Record<string, string>): RepoSource {
  const byPath = new Map(Object.entries(files));
  return {
    allPaths: [...byPath.keys()],
    read: (relPath) => Promise.resolve(byPath.get(relPath) ?? null),
  };
}

function doc(id: string, functionalAreas: string[], over: Partial<CompiledDocument> = {}) {
  const statement = `${id} holds.`;
  const compiled: CompiledDocument = {
    id,
    title: `Document ${id}`,
    description: 'A rule for tests.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: { coder: 'Follow it.', designer: 'Design for it.' },
    excludeActivities: [],
    functionalAreas,
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'advisory',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: `## Statement\n\n${statement}\n\n## Why\n\nBecause.`,
    bodySections: [
      { heading: 'Statement', content: statement },
      { heading: 'Why', content: 'Because.' },
    ],
    statement,
    digest: `digest-${id}`,
    ...over,
  };
  return compiled;
}

const DOCUMENTS = [
  doc('rule.api', ['api']),
  doc('rule.persistence', ['api-persistence']),
  doc('rule.migrations', ['api-migrations']),
  doc('rule.web', ['web']),
  doc('rule.reports', ['reports']),
  doc('rule.observability', ['observability']),
  doc('rule.everywhere', []),
];

let catalog: FakeDocumentCatalog;

beforeEach(() => {
  catalog = new FakeDocumentCatalog();
  catalog.set(WORKTREE, DOCUMENTS);
  registerDocumentCatalog(catalog);
});

afterEach(() => {
  resetDocumentCatalog();
});

const cr = (primary: string, ...touched: string[]): CrAreas => ({ primary, touched });

// The CR-wide superset `design_triage` commits, for these areas.
async function delivered(
  areas: CrAreas | null,
  files: Record<string, string> = CODE_MAP,
): Promise<string[]> {
  const profile = await resolveCrDocumentProfile({
    source: sourceOf(files),
    worktreePath: WORKTREE,
    mode: 'resolve',
    areas,
  });
  return profile.entries.map((entry) => entry.id).toSorted((a, b) => a.localeCompare(b));
}

describe('control documents per functional area — baseline', () => {
  it('a CR on a leaf receives the documents bound to it and to every ancestor', async () => {
    expect(await delivered(cr('api-migrations'))).toEqual([
      'rule.api',
      'rule.everywhere',
      'rule.migrations',
      'rule.persistence',
    ]);
  });

  it('a CR on a middle level receives its ancestors’ and its children’s', async () => {
    // Changed in Phase 2 (2.2): a parent covers its descendants, so documents meet both ways.
    expect(await delivered(cr('api-persistence'))).toEqual([
      'rule.api',
      'rule.everywhere',
      'rule.migrations',
      'rule.persistence',
    ]);
  });

  it('a CR on a parent receives the documents bound to every descendant', async () => {
    // Changed in Phase 2 (2.2): a parent covers its descendants — `reports` by declared parent.
    expect(await delivered(cr('api'))).toEqual([
      'rule.api',
      'rule.everywhere',
      'rule.migrations',
      'rule.persistence',
      'rule.reports',
    ]);
  });

  it('touched areas expand up and down their chains exactly as the primary does', async () => {
    // Changed in Phase 2 (2.2): `api-persistence` now also reaches its child's document.
    expect(await delivered(cr('web', 'api-persistence', 'observability'))).toEqual([
      'rule.api',
      'rule.everywhere',
      'rule.migrations',
      'rule.observability',
      'rule.persistence',
      'rule.web',
    ]);
  });

  it('siblings do not meet: a CR on `web` receives nothing bound to `api`’s branch', async () => {
    expect(await delivered(cr('web'))).toEqual(['rule.everywhere', 'rule.web']);
  });

  it('the chain is the declared parent, not the folder: reports under apps/web reaches api, not web', async () => {
    expect(await delivered(cr('reports'))).toEqual(['rule.api', 'rule.everywhere', 'rule.reports']);
  });

  it('an unclassified CR receives every area-bound document (the superset)', async () => {
    expect(await delivered(null)).toEqual(
      DOCUMENTS.map((d) => d.id).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it('an id the map does not declare reaches only its own documents and the unscoped ones', async () => {
    expect(await delivered(cr('retired'))).toEqual(['rule.everywhere']);
  });

  it('the parent walk reaches every ancestor, however deep', async () => {
    // c0 › c1 › … › c21, one folder each; documents on c0, c1, c2 and c21.
    const chain: Record<string, string> = { '_rogo/policy.yaml': 'crossCutting: false\n' };
    for (let n = 0; n <= 21; n += 1) {
      chain[`c${String(n)}/_rogo/policy.yaml`] = policy(
        `c${String(n)}`,
        n === 0 ? undefined : `c${String(n - 1)}`,
      );
    }
    catalog.set(WORKTREE, [
      doc('rule.c0', ['c0']),
      doc('rule.c1', ['c1']),
      doc('rule.c2', ['c2']),
      doc('rule.c21', ['c21']),
    ]);
    // Changed in Phase 2 (2.2): one shared, validated traversal replaced the 20-hop walk.
    expect(await delivered(cr('c21'), chain)).toEqual([
      'rule.c0',
      'rule.c1',
      'rule.c2',
      'rule.c21',
    ]);
  });

  it('a step’s own slice applies the same expanded areas: the developer on a leaf', async () => {
    catalog.set(WORKTREE, [
      ...DOCUMENTS,
      // Addressed to the designer only: the developer's slice leaves it out.
      doc('rule.api-design', ['api'], { activities: { designer: 'Design for it.' }, concerns: [] }),
    ]);
    const profile = await resolveDocumentsForActivity({
      source: sourceOf(CODE_MAP),
      worktreePath: WORKTREE,
      activityType: 'developer',
      mode: 'resolve',
      areas: cr('api-migrations'),
    });
    expect(
      profile?.entries.map((entry) => entry.id).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['rule.api', 'rule.everywhere', 'rule.migrations', 'rule.persistence']);
  });
});

// Phase 2 (2.4): a renamed or split id keeps resolving. `payments` was `money`; `ledger` was
// `books`, and `books` also became `reports-ledger` (a split).
describe('control documents and former ids', () => {
  const CENTRAL: Record<string, string> = {
    '_rogo/functional-area-list.yaml': `functionalAreas:
  - id: shared
    name: Shared
    purpose: Every functional area leans on it.
    crossCutting: true
  - id: payments
    name: Payments
    purpose: Taking payment.
    formerly: [money]
  - id: refunds
    name: Refunds
    purpose: Giving money back.
    parent: payments
  - id: ledger
    name: Ledger
    purpose: The books.
    formerly: [books]
  - id: reports-ledger
    name: Ledger reports
    purpose: The books, read.
    formerly: [books]
`,
    '_rogo/policy.yaml': 'functionalArea: shared\n',
    'server/payments/_rogo/policy.yaml': 'functionalArea: payments\n',
    'server/refunds/_rogo/policy.yaml': 'functionalArea: refunds\n',
    'server/ledger/_rogo/policy.yaml': 'functionalArea: ledger\n',
    'server/reports/_rogo/policy.yaml': 'functionalArea: reports-ledger\n',
  };

  beforeEach(() => {
    catalog.set(WORKTREE, [
      doc('rule.money', ['money']),
      doc('rule.books', ['books']),
      doc('rule.ledger', ['ledger']),
      doc('rule.everywhere', []),
    ]);
  });

  it('a document still bound to a former id reaches a CR on what it became, and on its child', async () => {
    expect(await delivered(cr('payments'), CENTRAL)).toEqual(['rule.everywhere', 'rule.money']);
    expect(await delivered(cr('refunds'), CENTRAL)).toEqual(['rule.everywhere', 'rule.money']);
  });

  it('a split id reaches a CR on either part; a CR naming a former id resolves it first', async () => {
    expect(await delivered(cr('reports-ledger'), CENTRAL)).toEqual([
      'rule.books',
      'rule.everywhere',
    ]);
    expect(await delivered(cr('books'), CENTRAL)).toEqual([
      'rule.books',
      'rule.everywhere',
      'rule.ledger',
    ]);
  });
});

function decision(id: string, areas: string[], crNumber = 1): DecisionRecord {
  return {
    id,
    crNumber,
    title: 'Unrelated title',
    status: 'accepted',
    reversibility: 'two_way',
    supersedes: [],
    supersededBy: null,
    areas,
    tags: [],
    date: '2026-09-01',
    context: 'ctx',
    decision: 'Nothing notable.',
    consequences: 'none',
    sourceFile: `_rogo/decisions/${id}.md`,
  };
}

describe('decision precedent per functional area — baseline', () => {
  const DECISIONS = [
    decision('dm-1-on-api', ['api']),
    decision('dm-1-on-persistence', ['api-persistence']),
    decision('dm-1-on-migrations', ['api-migrations']),
  ];

  // The query both gatherers build (`retrieveDecisions`): the primary and the touched areas,
  // widened to every functional area that meets one (`decisionQueryAreas`).
  const relevantTo = async (areas: string[], files: Record<string, string> = CODE_MAP) => {
    const source = sourceOf(files);
    const index = await compileAreaIndexFromFiles(source.allPaths, source.read);
    return selectRelevant(DECISIONS, {
      areas: decisionQueryAreas(index, areas),
      keywords: [],
    }).map((record) => record.id);
  };

  it('a parent’s decision and a child’s both reach a CR; ties newest-first, then by id', async () => {
    // Changed in Phase 2 (2.2): the caller expands the CR's ids with meet (exact match before).
    const all = ['dm-1-on-api', 'dm-1-on-migrations', 'dm-1-on-persistence'];
    expect(await relevantTo(['api-persistence'])).toEqual(all);
    expect(await relevantTo(['api'])).toEqual(all);
    expect(await relevantTo(['api-migrations'])).toEqual(all);
  });

  it('an area with no decision of its own gets its parent’s', async () => {
    // Changed in Phase 2 (2.2): `reports` meets its declared parent `api` (none before).
    expect(await relevantTo(['reports'])).toEqual(['dm-1-on-api']);
  });

  it('siblings do not meet: `web` gets nothing from the `api` branch', async () => {
    expect(await relevantTo(['web'])).toEqual([]);
  });

  it('a decision whose `areas:` name a former id is precedent for what it became (2.4)', async () => {
    const files: Record<string, string> = {
      '_rogo/functional-area-list.yaml': `functionalAreas:
  - id: api
    name: Api
    purpose: The api.
    formerly: [server]
  - id: api-persistence
    name: Persistence
    purpose: Storing.
    parent: api
`,
      'apps/api/_rogo/policy.yaml': 'functionalArea: api\n',
      'apps/api/db/_rogo/policy.yaml': 'functionalArea: api-persistence\n',
    };
    const source = sourceOf(files);
    const index = await compileAreaIndexFromFiles(source.allPaths, source.read);
    const query = decisionQueryAreas(index, ['api-persistence']);
    expect(query).toContain('server');
    expect(
      selectRelevant([decision('dm-2-on-server', ['server'])], { areas: query, keywords: [] }).map(
        (record) => record.id,
      ),
    ).toEqual(['dm-2-on-server']);
  });
});
