// pipeline-efficiency #12 through the shared resolution and the gatherer:
// the committed profile is filtered per activity by the files its run is at
// (plan.yaml's, or the phase's working tree), the gate scores the set the
// prompt showed, and only a row-filing activity is told it owes rows.

/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CompiledDocument, PlanFile } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import {
  activityLeadBlocks,
  activityPromptBlocks,
  liveActivityTypes,
} from '../../src/change-requests/core/activities/activity-types.js';
import {
  crDocsDirRel,
  crDocumentsProfileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { PromptResolver } from '../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import {
  buildDocumentProfile,
  renderDocumentsProfile,
} from '../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../src/governance/core/document-driven-governance/render.js';
import {
  type DocumentRunPosition,
  resolveDocumentsForActivity,
} from '../../src/governance/core/document-driven-governance/resolve.js';
import { documentConformanceFindings } from '../../src/governance/core/obligation-ledger/conformance-rule.js';
import { getDocumentCatalog } from '../../src/governance/core/ports/DocumentCatalog.port.js';
import {
  registerGovernanceLog,
  resetGovernanceLog,
} from '../../src/governance/core/ports/GovernanceLog.port.js';
import type { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import type { FakeWorktree } from '../../src/shared/core/ports/__fakes__/store/git.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

function doc(id: string, overrides: Partial<CompiledDocument> = {}): CompiledDocument {
  return {
    id,
    title: `Document ${id}`,
    description: 'A rule for tests.',
    kind: 'rule',
    status: 'active',
    concerns: ['testing'],
    activities: {
      designer: 'Design for it.',
      planner: 'Plan for it.',
      coder: 'Follow it.',
      reviewer: 'Check it.',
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
    digest: id.length.toString(16).padStart(8, '0'),
    ...overrides,
  };
}

// The CR's committed catalog: one document per side of the repo, one on a
// folder no phase touches, one everywhere.
const COMMITTED_DOCS = [
  doc('rule.server', { paths: ['server'] }),
  doc('rule.web', { paths: ['src'] }),
  doc('rule.docs', { paths: ['docs'] }),
  doc('rule.everywhere'),
];

// Phase 1 is server work, phase 2 web work; nothing touches docs/.
function plan(): PlanFile {
  const phase = (n: number, files: string[], stepFiles: string[]): PlanFile['phases'][number] => ({
    id: `p${String(n)}`,
    title: `Phase ${String(n)}`,
    status: 'pending',
    satisfies: [],
    files,
    beyondCode: [],
    steps: [
      {
        id: `s${String(n)}`,
        title: 'Do it',
        does: ['It.'],
        files: stepFiles,
        doneMeans: ['Done.'],
        after: [],
        status: 'pending',
      },
    ],
  });
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Two phases.',
    status: 'planned',
    phases: [
      phase(1, ['server/invoices/routes.ts'], ['server/invoices/invoices.test.ts']),
      phase(2, ['src/invoices/InvoicesPage.tsx'], []),
    ],
  };
}

function worktreePathOf(crId: string): string {
  return `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${crId}`;
}

async function gather(crId: string, activityType: string, phaseId?: string): Promise<AgentContext> {
  return getContextGatherer().gather({
    correlationId: 'corr-1',
    activityType,
    changeRequestId: crId,
    activityRecordId: 'record-1',
    stepKey: 'step-1/cycle-1',
    agentConfig: STUB_CONFIG,
    ...(phaseId !== undefined && { phaseId }),
  });
}

function ids(ctx: AgentContext): string[] {
  return ctx.documents?.entries.map((entry) => entry.id) ?? [];
}

function ignoreLine(): void {
  /* not asserted */
}

// The named warn lines resolution writes through the governance log port (run-logging 16.2).
function captureWarnings(): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  registerGovernanceLog({
    debug: ignoreLine,
    info: ignoreLine,
    warn: (fields, msg) => lines.push({ msg, ...fields }),
  });
  return lines;
}

describe('document delivery scoped by the files a run is at (pipeline-efficiency #12)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetGovernanceLog();
  });

  interface SeededCr {
    id: string;
    worktreePath: string;
    profileRelPath: string;
    wt: FakeWorktree;
    position: (phaseId: string | null) => DocumentRunPosition;
  }

  // A CR past planning: the committed profile and plan.yaml on its branch,
  // two phase rows, and the catalog on disk CHANGED since the profile was
  // committed — a delivery that re-resolved would show `rule.late`.
  async function seedPlannedCr(options: { withPlan?: boolean } = {}): Promise<SeededCr> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Scoped docs', requirements: 'r' },
      'tester',
    );
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, cr.id));
    if (!wt || cr.featureBranchName === null) throw new Error('worktree missing');
    const docsRel = crDocsDirRel(cr.crNumber, cr.slug);
    const committed = buildDocumentProfile(
      { documents: COMMITTED_DOCS, warnings: [] },
      liveActivityTypes(),
      { areas: null, changedPaths: null, requestKind: null, rigor: null },
    );
    wt.files.set(crDocumentsProfileRel(cr.crNumber, cr.slug), renderDocumentsProfile(committed));
    // Everything so far is committed; what is added below is the phase's
    // working tree.
    for (const rel of wt.files.keys()) wt.committedPaths.add(rel);
    wt.headSha = 'head-1';
    // The plan, where every reader finds it: `IPlanFileStore`.
    if (options.withPlan !== false) {
      await getPlanFileStore().write(
        worktreePathOf(cr.id),
        `${worktreePathOf(cr.id)}/${docsRel}`,
        plan(),
        cr.id,
      );
    }
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePathOf(cr.id), [
      ...COMMITTED_DOCS,
      doc('rule.late'),
    ]);
    for (const n of [1, 2]) {
      harness.store.implementationPhases.set(`phase-${String(n)}`, {
        id: `phase-${String(n)}`,
        changeRequestId: cr.id,
        phaseNumber: n,
        phaseName: `P${String(n)}`,
        status: n === 1 ? 'in_progress' : 'pending',
        description: null,
        commitSha: null,
      });
    }
    const branch = cr.featureBranchName;
    return {
      id: cr.id,
      worktreePath: worktreePathOf(cr.id),
      profileRelPath: crDocumentsProfileRel(cr.crNumber, cr.slug),
      wt,
      position: (phaseId) => ({
        repositoryId: TEST_IDS.repositoryId,
        changeRequestId: cr.id,
        branch,
        crDocsDirRel: docsRel,
        phaseId,
      }),
    };
  }

  // The registry's real contract and a pinned `documents` requirement on the
  // harness row (it seeds neither by default).
  function declare(activityType: string, structuredContract: string): void {
    const row =
      harness.store.activities.get(activityType) ?? harness.store.activities.get('code_review_l1');
    if (!row) throw new Error(`seed missing ${activityType}`);
    harness.store.activities.set(activityType, {
      ...row,
      activityType,
      structuredContract,
      contextRequirements: [{ kind: 'documents', mode: 'pinned' }] as unknown as Record<
        string,
        unknown
      >,
    });
  }

  function direct(
    cr: SeededCr,
    activityType: string,
    phaseId: string | null,
  ): ReturnType<typeof resolveDocumentsForActivity> {
    return resolveDocumentsForActivity({
      source: {
        allPaths: [...cr.wt.files.keys()],
        read: (relPath) => Promise.resolve(cr.wt.files.get(relPath) ?? null),
      },
      worktreePath: cr.worktreePath,
      activityType,
      mode: 'pinned',
      areas: null,
      profileRelPath: cr.profileRelPath,
      position: cr.position(phaseId),
    });
  }

  describe('before the files are known', () => {
    it('the designer and the release planner get the committed superset, plan.yaml or not', async () => {
      const cr = await seedPlannedCr();
      declare('solution_architect', 'solution_design@1');
      declare('release_planner', 'release_plan@1');
      const all = ['rule.docs', 'rule.server', 'rule.web', 'rule.everywhere'];
      expect(ids(await gather(cr.id, 'solution_architect'))).toEqual(all);
      expect(ids(await gather(cr.id, 'release_planner'))).toEqual(all);
    });
  });

  describe("plan.yaml's files, from planning on", () => {
    it('plan review (CR level) is matched against every phase', async () => {
      const cr = await seedPlannedCr();
      declare('plan_review_l2', 'plan_review@1');
      expect(ids(await gather(cr.id, 'plan_review_l2'))).toEqual([
        'rule.server',
        'rule.web',
        'rule.everywhere',
      ]);
    });

    it('the developer is matched against its own phase', async () => {
      const cr = await seedPlannedCr();
      declare('developer', 'developer@1');
      expect(ids(await gather(cr.id, 'developer', 'phase-1'))).toEqual([
        'rule.server',
        'rule.everywhere',
      ]);
      expect(ids(await gather(cr.id, 'developer', 'phase-2'))).toEqual([
        'rule.web',
        'rule.everywhere',
      ]);
    });

    it('the plan reviewer is never shown a document the planner was not', async () => {
      const cr = await seedPlannedCr();
      declare('release_planner', 'release_plan@1');
      declare('plan_review_l1', 'plan_review@1');
      const planner = new Set(ids(await gather(cr.id, 'release_planner')));
      for (const id of ids(await gather(cr.id, 'plan_review_l1')))
        expect(planner.has(id)).toBe(true);
    });

    it('no plan.yaml: the superset, and the warning says why', async () => {
      const cr = await seedPlannedCr({ withPlan: false });
      const warnings = captureWarnings();
      const profile = await direct(cr, 'developer', 'phase-1');
      expect(profile?.entries.map((e) => e.id)).toEqual([
        'rule.docs',
        'rule.server',
        'rule.web',
        'rule.everywhere',
      ]);
      expect(warnings).toEqual([
        {
          msg: 'documents.path_scope.fallback',
          reason: expect.stringContaining('no readable plan file'),
        },
      ]);
    });
  });

  describe("the phase's working tree, at code review", () => {
    it('every code reviewer at the same point is shown the same set — the diff’s', async () => {
      const cr = await seedPlannedCr();
      // The developer strayed into src/ only.
      cr.wt.files.set('src/invoices/InvoicesPage.tsx', 'x');
      for (const level of ['code_review_l1', 'code_review_l2', 'code_review_l3']) {
        declare(level, 'code_review@1');
        expect(ids(await gather(cr.id, level, 'phase-1'))).toEqual(['rule.web', 'rule.everywhere']);
      }
    });

    it('a branch with no head: the superset, and the warning says why', async () => {
      const cr = await seedPlannedCr();
      cr.wt.headSha = null;
      const warnings = captureWarnings();
      const profile = await direct(cr, 'code_review_l1', 'phase-1');
      expect(profile?.entries).toHaveLength(4);
      expect(warnings).toEqual([
        { msg: 'documents.path_scope.fallback', reason: expect.stringContaining('has no head') },
      ]);
    });
  });

  it('parity: the gatherer adds nothing to the shared resolution the session calls', async () => {
    const cr = await seedPlannedCr();
    cr.wt.files.set('server/a.ts', 'x');
    declare('code_review_l2', 'code_review@1');
    const ctx = await gather(cr.id, 'code_review_l2', 'phase-1');
    const shared = await direct(cr, 'code_review_l2', 'phase-1');
    expect(ids(ctx)).toEqual(shared?.entries.map((e) => e.id));
    expect(ctx.documents?.profileDigest).toBe(shared?.profileDigest);
  });

  it('the conformance gate scores the set the prompt showed — no more, no less', async () => {
    const cr = await seedPlannedCr();
    cr.wt.files.set('server/a.ts', 'x');
    declare('code_review_l1', 'code_review@1');
    const ctx = await gather(cr.id, 'code_review_l1', 'phase-1');
    if (ctx.documents === null) throw new Error('no documents delivered');
    const gateCtx = { profile: ctx.documents, pathExists: null, acceptedDecisionIds: [] };

    // The prompt lists exactly the delivered documents…
    const section = renderDocumentsSection(ctx.documents, 'code_review_l1', 'reviewer') ?? '';
    expect(section).toContain('rule.server');
    expect(section).not.toContain('rule.web');

    // …the gate asks a row for each of them and nothing else…
    expect(documentConformanceFindings([], gateCtx)).toEqual([
      {
        rule: 'doc_rows_missing',
        entries: [
          { id: 'rule.server', owed: [{ id: 'rule.server#1', level: 'must', text: 'It holds.' }] },
          {
            id: 'rule.everywhere',
            owed: [{ id: 'rule.everywhere#1', level: 'must', text: 'It holds.' }],
          },
        ],
      },
    ]);
    // …and a row on a document the prompt did not show is one it never asked for.
    expect(
      documentConformanceFindings(
        [{ documentId: 'rule.web', status: 'holds', locator: 'src/a.ts' }],
        gateCtx,
      )[0],
    ).toMatchObject({ rule: 'doc_unknown_id', ids: ['rule.web'] });
  });

  describe('who is told it owes rows (12c)', () => {
    it('rowsOwed follows the contract: the developer answers its list, code review attests', async () => {
      const cr = await seedPlannedCr();
      declare('developer', 'developer@1');
      declare('code_review_l1', 'code_review@1');
      declare('design_triage', 'design_triage@1');
      expect((await gather(cr.id, 'developer', 'phase-1')).documents?.rowsOwed).toBe(true);
      expect((await gather(cr.id, 'code_review_l1', 'phase-1')).documents?.rowsOwed).toBe(false);
      expect((await gather(cr.id, 'design_triage')).documents?.rowsOwed).toBe(false);
    });

    describe('the shared section the prompt resolver appends', () => {
      let promptRoot: string;
      beforeEach(async () => {
        promptRoot = await mkdtemp(path.join(tmpdir(), 'rogo-doc-scope-prompts-'));
        await mkdir(path.join(promptRoot, '_blocks'), { recursive: true });
        const blocks = [...activityLeadBlocks('developer'), ...activityPromptBlocks('developer')];
        await Promise.all([
          ...blocks.map((b) => writeFile(path.join(promptRoot, '_blocks', b), `BLOCK ${b}`)),
          writeFile(path.join(promptRoot, 'developer.md'), 'DEVELOPER TEMPLATE'),
          writeFile(path.join(promptRoot, '_repository-documents.md'), 'SHARED: ROWS OWED'),
          writeFile(path.join(promptRoot, '_repository-documents-no-rows.md'), 'SHARED: NO ROWS'),
        ]);
      });
      afterEach(async () => {
        await rm(promptRoot, { recursive: true, force: true });
      });

      it('is the no-rows variant for an activity whose contract files none', async () => {
        const cr = await seedPlannedCr();
        declare('developer', 'developer@1');
        const ctx = await gather(cr.id, 'developer', 'phase-1');
        const text = await new PromptResolver(promptRoot).resolve('developer', {
          ...ctx,
          documents: ctx.documents === null ? null : { ...ctx.documents, rowsOwed: false },
        });
        expect(text).toContain('SHARED: NO ROWS');
        expect(text).not.toContain('SHARED: ROWS OWED');
      });

      it('is the rows variant when rows are owed, and none at all without documents', async () => {
        const cr = await seedPlannedCr();
        declare('developer', 'developer@1');
        const ctx = await gather(cr.id, 'developer', 'phase-1');
        const resolver = new PromptResolver(promptRoot);
        const owed = await resolver.resolve('developer', {
          ...ctx,
          documents: ctx.documents === null ? null : { ...ctx.documents, rowsOwed: true },
        });
        expect(owed).toContain('SHARED: ROWS OWED');
        expect(owed).not.toContain('SHARED: NO ROWS');
        const none = await resolver.resolve('developer', { ...ctx, documents: null });
        expect(none).not.toContain('SHARED:');
      });
    });
  });
});
