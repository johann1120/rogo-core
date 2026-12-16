// pipeline-efficiency #12 — deliver only the documents that apply.
//
// 12a: an activity's slice of the committed profile is matched against the
//      files its run is at, once they are known (plan.yaml's, or the phase's
//      working tree); before that, the superset.
// 12c: only an activity whose contract files `documentConformance` rows is
//      told it owes them.

import type { CompiledDocument, PlanFile } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  ACTIVITY_TYPES,
  activityTypeDefinition,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  contractAnswersObligations,
  listStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/registry.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  type DocumentProfile,
  profileForActivity,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import {
  planScopedPaths,
  workingTreeScopedPaths,
} from '../../../src/governance/core/document-driven-governance/scope.js';
import {
  type DocumentActivityFacts,
  type DocumentCrFacts,
  hasScope,
} from '../../../src/governance/core/document-driven-governance/select.js';

const CR_DOCS = '_rogo/change-requests/CR-7-payments';

function doc(id: string, overrides: Partial<CompiledDocument> = {}): CompiledDocument {
  return {
    id,
    title: `Document ${id}`,
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: {
      designer: 'Design for it.',
      reviewer: 'Check it.',
      coder: 'Follow it.',
      planner: 'Plan for it.',
    },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nIt holds.\n\n## Why\n\nBecause.',
    bodySections: [
      { heading: 'Statement', content: 'It holds.' },
      { heading: 'Why', content: 'Because.' },
    ],
    statement: 'It holds.',
    digest: documentDigest(id, 'It holds.', 'blocking', 'must'),
    ...overrides,
  };
}

const DOCS = [
  doc('rule.server', { paths: ['server'] }),
  doc('rule.web', { paths: ['src'] }),
  doc('rule.routes-not-tests', { paths: ['server'], excludePaths: ['server/invoices/tests'] }),
  doc('rule.package', { paths: ['package.json'] }),
  doc('rule.everywhere'),
  doc('std.web-advice', { paths: ['src'], severity: 'advisory' }),
];

function facts(type: string): DocumentActivityFacts {
  const def = activityTypeDefinition(type);
  if (def === null) throw new Error(`no definition for ${type}`);
  return def;
}

const SUPERSET_FACTS: DocumentCrFacts = {
  areas: null,
  changedPaths: null,
  requestKind: null,
  rigor: null,
};

// The committed CR-wide profile, resolved once before any file is known.
const COMMITTED: DocumentProfile = buildDocumentProfile(
  { documents: DOCS, warnings: [] },
  ACTIVITY_TYPES.filter((d) => d.live),
  SUPERSET_FACTS,
);

function sliceFor(type: string, changedPaths: string[] | null): string[] {
  return profileForActivity(COMMITTED, facts(type), {
    ...SUPERSET_FACTS,
    changedPaths,
  }).entries.map((entry) => entry.id);
}

function plan(phases: { files: string[]; stepFiles: string[] }[]): PlanFile {
  return {
    version: 1,
    cr: 'CR-7',
    summary: 'Record payments.',
    status: 'planned',
    phases: phases.map((phase, i) => ({
      id: `p${String(i + 1)}`,
      title: `Phase ${String(i + 1)}`,
      status: 'pending',
      satisfies: [],
      files: phase.files,
      beyondCode: [],
      steps: [
        {
          id: `s${String(i + 1)}`,
          title: 'Do it',
          does: ['It.'],
          files: phase.stepFiles,
          doneMeans: ['Done.'],
          after: [],
          status: 'pending',
        },
      ],
    })),
  };
}

const TWO_PHASES = plan([
  { files: ['server/invoices/routes.ts'], stepFiles: ['./server/invoices/invoices.test.ts'] },
  { files: ['src/invoices/InvoicesPage.tsx', 'src/invoices/'], stepFiles: [] },
]);

describe('planScopedPaths (12a)', () => {
  it('a phase step is matched against that phase: its own files and its steps’', () => {
    expect(planScopedPaths(TWO_PHASES, 1)).toEqual({
      paths: ['server/invoices/invoices.test.ts', 'server/invoices/routes.ts'],
    });
    expect(planScopedPaths(TWO_PHASES, 2)).toEqual({
      paths: ['src/invoices', 'src/invoices/InvoicesPage.tsx'],
    });
  });

  it('a CR-level step is matched against every phase', () => {
    expect(planScopedPaths(TWO_PHASES, null)).toEqual({
      paths: [
        'server/invoices/invoices.test.ts',
        'server/invoices/routes.ts',
        'src/invoices',
        'src/invoices/InvoicesPage.tsx',
      ],
    });
  });

  it('a phase with no files is matched against none — not the superset', () => {
    expect(planScopedPaths(plan([{ files: [], stepFiles: [] }]), 1)).toEqual({ paths: [] });
  });

  it('no readable plan (absent or invalid — the store says null) or a phase it lacks: the superset, with the reason', () => {
    expect(planScopedPaths(null, 1)).toEqual({ paths: null, reason: 'no readable plan file' });
    expect(planScopedPaths(null, null)).toEqual({ paths: null, reason: 'no readable plan file' });
    expect(planScopedPaths(TWO_PHASES, 3)).toEqual({
      paths: null,
      reason: 'the plan has no phase 3',
    });
    expect(planScopedPaths(TWO_PHASES, 0)).toEqual({
      paths: null,
      reason: 'the plan has no phase 0',
    });
  });
});

describe('workingTreeScopedPaths (12a)', () => {
  it('is the "Now" rule: authored governance counts while generated CR exports do not', () => {
    const rows = [
      { path: 'src/b.ts', op: 'M' as const, additions: 1, deletions: 0 },
      { path: `${CR_DOCS}/plan.yaml`, op: 'M' as const, additions: 1, deletions: 0 },
      {
        path: `${CR_DOCS}/steps/x/cycle-1/result.json`,
        op: 'A' as const,
        additions: 1,
        deletions: 0,
      },
      { path: 'server/a.ts', op: 'D' as const, additions: 0, deletions: 3 },
      // Authored governance is part of the delivered change and must receive its obligations.
      { path: 'server/_rogo/policy.yaml', op: 'A' as const, additions: 2, deletions: 0 },
    ];
    expect(workingTreeScopedPaths(rows, CR_DOCS)).toEqual([
      'server/_rogo/policy.yaml',
      'server/a.ts',
      'src/b.ts',
    ]);
  });
});

describe('an activity’s slice of the committed profile (12a)', () => {
  it('files not known yet: every path-scoped document is delivered', () => {
    expect(sliceFor('code_review_l1', null)).toEqual(COMMITTED.entries.map((e) => e.id));
  });

  it('files known: a path-scoped document is delivered only when a file is under its paths', () => {
    expect(sliceFor('code_review_l1', ['server/invoices/routes.ts'])).toEqual([
      'rule.routes-not-tests',
      'rule.server',
      'rule.everywhere',
    ]);
    expect(sliceFor('code_review_l1', ['src/invoices/api.ts'])).toEqual([
      'rule.web',
      'rule.everywhere',
      'std.web-advice',
    ]);
  });

  it('an exact file path is a scope too, and excludePaths still wins', () => {
    expect(sliceFor('code_review_l1', ['package.json'])).toEqual([
      'rule.package',
      'rule.everywhere',
    ]);
    expect(sliceFor('code_review_l1', ['server/invoices/tests/a.test.ts'])).toEqual([
      'rule.server',
      'rule.everywhere',
    ]);
  });

  it('no file changed: only the unscoped documents', () => {
    expect(sliceFor('code_review_l1', [])).toEqual(['rule.everywhere']);
  });

  it('the slice keeps the superset’s digest — the gates compare the CR-wide profile', () => {
    const slice = profileForActivity(COMMITTED, facts('code_review_l1'), {
      ...SUPERSET_FACTS,
      changedPaths: ['src/a.ts'],
    });
    expect(slice.profileDigest).toBe(COMMITTED.profileDigest);
  });

  it('reviewers at the same point see the same set as each other', () => {
    const paths = ['server/invoices/routes.ts'];
    const l1 = sliceFor('code_review_l1', paths);
    expect(sliceFor('code_review_l2', paths)).toEqual(l1);
    expect(sliceFor('code_review_l3', paths)).toEqual(l1);
    // The refuter at the code-review gate checks the same diff.
    expect(sliceFor('refutation', paths)).toEqual(l1);
  });

  it('a producer and its reviewer before the files are known see the same set', () => {
    expect(sliceFor('solution_architect', null)).toEqual(sliceFor('design_review_l1', null));
  });

  it('the plan reviewer’s set never holds a document its planner was not shown', () => {
    const planner = new Set(sliceFor('release_planner', null));
    for (const id of sliceFor('plan_review_l1', ['server/invoices/routes.ts'])) {
      expect(planner.has(id)).toBe(true);
    }
  });
});

describe('who declares documentPaths (12a)', () => {
  const declared = Object.fromEntries(
    ACTIVITY_TYPES.filter((d) => d.documentPaths !== undefined).map((d) => [
      d.type,
      d.documentPaths,
    ]),
  );

  it('the steps after planning, and only they', () => {
    expect(declared).toEqual({
      plan_review_l1: 'plan',
      plan_review_l2: 'plan',
      plan_review_l3: 'plan',
      developer: 'plan',
      code_review_l1: 'working_tree',
      code_review_l2: 'working_tree',
      code_review_l3: 'working_tree',
      cr_reviewer: 'plan',
    });
  });

  it('every declaring activity is delivered documents at all', () => {
    for (const type of Object.keys(declared)) {
      const def = activityTypeDefinition(type);
      expect(def?.contextRequirements.some((req) => req.kind === 'documents')).toBe(true);
    }
  });

  it('none of the steps that run before plan.yaml is written declares one', () => {
    for (const type of [
      'request_intake',
      'design_triage',
      'solution_architect',
      'design_review_l1',
      'planning_triage',
      'release_planner',
    ]) {
      expect(activityTypeDefinition(type)?.documentPaths).toBeUndefined();
    }
  });
});

describe('answersObligations (12c; design-review-convergence 7.3)', () => {
  registerActivityContracts();

  it('is set only on contracts whose schema accepts documentConformance', () => {
    const contracts = listStructuredContracts();
    expect(contracts.length).toBeGreaterThan(0);
    for (const contract of contracts) {
      if (contract.answersObligations === undefined) continue;
      expect(schemaKeys(contract.schema) ?? [], contract.id).toContain('documentConformance');
    }
  });

  it('the doers answer — design, plan, developer; the triages and the reviewers do not', () => {
    expect(contractAnswersObligations('design_triage@1')).toBe(false);
    expect(contractAnswersObligations('planning_triage@1')).toBe(false);
    expect(contractAnswersObligations(null)).toBe(false);
    expect(contractAnswersObligations('nope@1')).toBe(false);
    expect(contractAnswersObligations('solution_design@1')).toBe(true);
    expect(contractAnswersObligations('release_plan@1')).toBe(true);
    expect(contractAnswersObligations('developer@1')).toBe(true);
    expect(contractAnswersObligations('code_review@1')).toBe(false);
    expect(contractAnswersObligations('design_review@1')).toBe(false);
  });
});

// The developer's slice for a server change, with `rowsOwed` as given.
function developerProfile(rowsOwed: boolean | undefined): DocumentProfile {
  return {
    ...profileForActivity(COMMITTED, facts('developer'), {
      ...SUPERSET_FACTS,
      changedPaths: ['server/a.ts'],
    }),
    ...(rowsOwed !== undefined && { rowsOwed }),
  };
}

describe('the rendered section asks for rows only where they are owed (12c)', () => {
  it('rows owed (or unsaid): the conformance note and the not_applicable scope lines', () => {
    for (const owed of [true, undefined]) {
      const text = renderDocumentsSection(developerProfile(owed), 'developer', 'coder') ?? '';
      expect(text).toContain('Your submission answers each of these, obligation by obligation');
      expect(text).toContain('### Obligations you answer');
      expect(text).toContain('`not_applicable` only when this change is outside that scope');
      expect(text).toContain('so `not_applicable` is refused');
    }
  });

  it('no rows owed: told the documents bind the work, never asked for a row', () => {
    const text = renderDocumentsSection(developerProfile(false), 'developer', 'coder') ?? '';
    expect(text).toContain('You file no conformance rows for them');
    expect(text).not.toContain('Obligations you answer');
    expect(text).not.toContain('not_applicable');
    expect(text).toContain('Scope: paths `server`.');
    expect(text).toContain('Scope: none — it applies wherever it is delivered.');
  });
});

describe('hasScope', () => {
  it('paths, functional areas or request kinds — not excludePaths, not minRigor', () => {
    expect(hasScope(doc('a'))).toBe(false);
    expect(hasScope(doc('a', { paths: ['src'] }))).toBe(true);
    expect(hasScope(doc('a', { functionalAreas: ['billing'] }))).toBe(true);
    expect(hasScope(doc('a', { requestKinds: ['bug'] }))).toBe(true);
    expect(hasScope(doc('a', { excludePaths: ['src'], minRigor: 'full' }))).toBe(false);
  });
});

// The keys a schema accepts, when it is (or wraps) an object — the same walk
// `contract-advertised-shape.spec.ts` pins `attestsObligations` with.
function schemaKeys(schema: unknown): string[] | undefined {
  const s = schema as {
    shape?: Record<string, unknown>;
    options?: unknown[];
    def?: { innerType?: unknown };
    _def?: { innerType?: unknown; schema?: unknown };
  };
  if (s.shape !== undefined) return Object.keys(s.shape);
  if (Array.isArray(s.options)) {
    const keys = new Set<string>();
    for (const option of s.options) {
      for (const key of schemaKeys(option) ?? []) keys.add(key);
    }
    return keys.size > 0 ? [...keys] : undefined;
  }
  const inner = s.def?.innerType ?? s._def?.innerType ?? s._def?.schema;
  return inner === undefined ? undefined : schemaKeys(inner);
}
