// in-session-doer-validation Phase 9 through the gatherer and the real code-review contract: a
// phase's code review is handed the design's and the plan's records beside the developer's
// (9.1), owes of each producer's list only the obligations on documents its own slice — the
// phase's diff — delivers (9.2), and holds the diff to the design's claims: a design `holds` the
// diff breaks is disputed, the verdict must send the phase back, and the gate cycle reads it as a
// rejection. The design's `rule.server#1` and the developer's `rule.server#1` stay two.

import type { CompiledDocument, UpstreamConformance } from '@rogo/api-schemas';
import { flatLegacyView, submitCodeReviewGateSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import {
  activityTypeDefinition,
  liveActivityTypes,
} from '../../src/change-requests/core/activities/activity-types.js';
import { codeReviewContract } from '../../src/change-requests/core/activities/code-review/contract.js';
import { codeReviewProtocol } from '../../src/change-requests/core/activities/code-review/review-protocol.js';
import {
  crDocsDirRel,
  crDocumentsProfileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { attestationKey } from '../../src/change-requests/core/review-protocol/adapter.js';
import { requirementSpecsCheck } from '../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import type { GateContextInput } from '../../src/change-requests/core/structured-contract/index.js';
import { judgeGate, outputOf } from '../../src/change-requests/core/structured-contract/index.js';
import { priorOutputSectionText } from '../../src/change-requests/infrastructure/agents/execution/prior-output-prompt.js';
import { inferVerdict } from '../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  buildDocumentProfile,
  renderDocumentsProfile,
} from '../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../src/governance/core/document-driven-governance/render.js';
import {
  ledgerDigestOf,
  obligationLedgerFor,
} from '../../src/governance/core/obligation-ledger/ledger.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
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

const REVIEWER = 'code_review_l1';

function doc(id: string, paths: string[]): CompiledDocument {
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
    paths,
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
  };
}

// One rule for the server, one for the web side, one everywhere. Phase 1 is server work.
const SERVER = doc('rule.server', ['server']);
const WEB = doc('rule.web', ['src']);
const EVERYWHERE = doc('rule.everywhere', []);
const DOCS = [SERVER, WEB, EVERYWHERE];
// A document the design answers in its own work (Phase 2), on the phase's diff: its design
// reviewers attest it; the phase's code review owes none of it.
const DESIGNED: CompiledDocument = { ...doc('check.designed', ['server']), answeredInWork: true };

// What a doer's record carries once stamped: its list and its answers, `holds` per document.
function doerRecord(
  contractId: string,
  entries: readonly CompiledDocument[],
  locators: Readonly<Record<string, string>>,
): Record<string, unknown> {
  return {
    shape: 'structured',
    contractId,
    summary: contractId,
    payload: {},
    documents: [],
    obligationLedger: obligationLedgerFor(entries),
    documentConformance: entries.map((entry) => ({
      documentId: entry.id,
      status: 'holds',
      locator: locators[entry.id] ?? 'server/invoices/routes.ts',
      severity: 'blocking',
      evidence: 'cite_file',
    })),
  };
}

function worktreePathOf(crId: string): string {
  return `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${crId}`;
}

function gateInput(crId: string, ctx: AgentContext): GateContextInput {
  if (ctx.documents === null) throw new Error('no documents delivered');
  return {
    worktreePath: worktreePathOf(crId),
    crDocsDir: `${worktreePathOf(crId)}/${crDocsDirRel(1, 're-attest')}`,
    activityRecordId: 'record-1',
    changeRequestId: crId,
    phaseId: 'phase-1',
    planPhaseId: 'p1',
    persister: {} as GateContextInput['persister'],
    priorOutputs: ctx.priorOutputs,
    stepParameters: { cycle: 1 },
    documentProfile: ctx.documents,
    submittedBy: 'agent',
  };
}

function attest(
  activityType: string,
  obligationId: string,
  assessment: 'confirmed' | 'disputed' = 'confirmed',
): UpstreamConformance {
  return {
    documentId: obligationId.slice(0, obligationId.indexOf('#')),
    obligationId,
    activityType,
    assessment,
    reason:
      assessment === 'confirmed'
        ? 'server/invoices/routes.ts goes through the rule'
        : 'the design says every route holds the rule; server/invoices/routes.ts does not',
    ...(assessment === 'confirmed' && { locator: 'server/invoices/routes.ts' }),
  };
}

// Every owed obligation of the three producers confirmed — the delivered two documents each.
function attestOwed(
  disputed: readonly { activityType: string; obligationId: string }[] = [],
): UpstreamConformance[] {
  return ['solution_architect', 'release_planner', 'developer'].flatMap((activityType) =>
    ['rule.server#1', 'rule.everywhere#1'].map((obligationId) =>
      attest(
        activityType,
        obligationId,
        disputed.some((d) => d.activityType === activityType && d.obligationId === obligationId)
          ? 'disputed'
          : 'confirmed',
      ),
    ),
  );
}

function review(
  verdict: 'approve' | 'revise',
  upstreamConformance: UpstreamConformance[],
  // The obligation a blocking finding fails, and its producer: `rule.server#1` is on the design's,
  // the plan's and the developer's lists, so the finding names whose (obligation-list-review 1.2).
  blockingOn?: { obligationId: string; activityType: string },
) {
  return submitCodeReviewGateSchema.parse({
    verdict,
    findings:
      blockingOn === undefined
        ? []
        : [
            {
              id: 'f1',
              severity: 'blocking',
              file: 'server/invoices/routes.ts',
              line: 1,
              quote: 'export const routes = [];',
              category: 'design_fit',
              finding: ['The route skips the rule the design said every route holds.'],
              verification: 'static_confirmed',
              ...blockingOn,
              toHold: 'The route holds the rule the design names.',
            },
          ],
    suppressedNitCount: 0,
    summary: ['Phase 1 reviewed against the design, the plan and the developer.'],
    documentConformance: [],
    upstreamConformance,
  });
}

describe('code review re-attests the design and the plan against the diff (9.1, 9.2)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // A CR in phase 1: the committed profile, the design and the plan delivered every document, the
  // phase-1 developer the two its plan's files reach; the developer changed `server/` only.
  async function seedPhaseOne(
    designOnly: readonly CompiledDocument[] = [],
  ): Promise<{ crId: string; ctx: AgentContext }> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Re-attest', requirements: 'r' },
      'tester',
    );
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, cr.id));
    if (!wt) throw new Error('worktree missing');
    const committed = buildDocumentProfile(
      { documents: [...DOCS, ...designOnly], warnings: [] },
      liveActivityTypes(),
      {
        areas: null,
        changedPaths: null,
        requestKind: null,
        rigor: null,
      },
    );
    wt.files.set(crDocumentsProfileRel(cr.crNumber, cr.slug), renderDocumentsProfile(committed));
    for (const rel of wt.files.keys()) wt.committedPaths.add(rel);
    wt.headSha = 'head-1';
    // The phase's working tree: the developer's change.
    wt.files.set('server/invoices/routes.ts', 'export const routes = [];\n');
    harness.store.implementationPhases.set('phase-1', {
      id: 'phase-1',
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'P1',
      status: 'in_progress',
      description: null,
      commitSha: null,
    });
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(
      cr.id,
      'solution_architect',
      doerRecord('solution_design@1', [...DOCS, ...designOnly], {
        'rule.web': 'src/invoices/InvoicesPage.tsx',
      }),
    );
    reader.set(
      cr.id,
      'release_planner',
      doerRecord('release_plan@1', DOCS, { 'rule.web': 'src/invoices/InvoicesPage.tsx' }),
    );
    // The developer's record keeps its gate's `code.requirement-specs` result, as every delivery
    // does since plan-review-on-the-shared-doer-reviewer-base 4.1 — here an earlier phase's, with
    // nothing to look at: code review reads it, and never runs the check.
    reader.set(cr.id, 'developer', {
      ...doerRecord('developer@1', [SERVER, EVERYWHERE], {}),
      checks: [
        {
          checkId: requirementSpecsCheck.id,
          describe: requirementSpecsCheck.describe,
          mode: requirementSpecsCheck.mode,
          codes: [],
          items: [],
          findings: [],
        },
      ],
    });
    // The registry's real contract and context requirements on the harness row.
    const row = harness.store.activities.get(REVIEWER);
    if (!row) throw new Error(`seed missing ${REVIEWER}`);
    harness.store.activities.set(REVIEWER, {
      ...row,
      structuredContract: 'code_review@1',
      contextRequirements: (activityTypeDefinition(REVIEWER)?.contextRequirements ??
        []) as unknown as Record<string, unknown>,
    });
    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: REVIEWER,
      changeRequestId: cr.id,
      activityRecordId: 'record-1',
      stepKey: 'phase-1--default-phase-2/cycle-1',
      agentConfig: STUB_CONFIG,
      phaseId: 'phase-1',
    });
    return { crId: cr.id, ctx };
  }

  it("is handed the design's and the plan's records, shown in its prompt as their answers only", async () => {
    const { ctx } = await seedPhaseOne();
    expect(Object.keys(ctx.priorOutputs).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'developer',
      'release_planner',
      'solution_architect',
    ]);
    // The record whole — its stamped list included — for the gate…
    expect(ctx.priorOutputs['solution_architect']?.['obligationLedger']).toEqual(
      obligationLedgerFor(DOCS),
    );
    // …and in the prompt only the stamped rows.
    const section = priorOutputSectionText(REVIEWER, ctx.priorOutputs) ?? '';
    const design = section.split('### solution_architect (the fields this step works from)')[1];
    expect(design).toBeDefined();
    const shown = JSON.parse(design?.split('```json\n')[1]?.split('\n```')[0] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(Object.keys(shown)).toEqual(['documentConformance']);
  });

  it("owes of the design's list only the documents the phase's diff reaches, and renders that", async () => {
    const { ctx } = await seedPhaseOne();
    const documents = ctx.documents;
    if (documents === null) throw new Error('no documents delivered');
    expect(documents.entries.map((entry) => entry.id)).toEqual(['rule.server', 'rule.everywhere']);
    const design = documents.ledgersOwed?.find(
      (owed) => owed.activityType === 'solution_architect',
    );
    expect(design?.ledger.obligations.map((o) => o.id)).toEqual([
      'rule.server#1',
      'rule.everywhere#1',
    ]);
    expect(design?.ledger.digest).toBe(ledgerDigestOf(design?.ledger.obligations ?? []));
    expect(design?.notDelivered).toEqual(['rule.web']);
    // The developer's list was delivered whole: as stamped, nothing withheld.
    const developer = documents.ledgersOwed?.find((owed) => owed.activityType === 'developer');
    expect(developer?.ledger).toEqual(obligationLedgerFor([SERVER, EVERYWHERE]));
    expect(developer?.notDelivered).toBeUndefined();

    const prompt = renderDocumentsSection(documents, REVIEWER, 'reviewer') ?? '';
    const designList = prompt.split('#### solution_architect')[1]?.split('####')[0] ?? '';
    expect(designList).toContain('`rule.server#1`');
    expect(designList).not.toContain('`rule.web#1`');
    expect(designList).toContain('on documents not delivered to you');
  });

  it('every delivered obligation confirmed and an approval passes; the design’s rule.web#1 is not owed', async () => {
    const { crId, ctx } = await seedPhaseOne();
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    expect(judgeGate(codeReviewContract, review('approve', attestOwed()), gateCtx)).toBeNull();
  });

  it("a delivered design must left out is refused, naming the design's obligation", async () => {
    const { crId, ctx } = await seedPhaseOne();
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    const rows = attestOwed().filter(
      (row) => !(row.activityType === 'solution_architect' && row.obligationId === 'rule.server#1'),
    );
    const refused = judgeGate(codeReviewContract, review('approve', rows), gateCtx);
    expect(refused?.codes).toEqual(['attestation_missing']);
    expect(refused?.reason).toContain('solution_architect:rule.server#1');
    expect(refused?.reason).not.toContain('rule.web');
  });

  it('a design holds the diff breaks: disputed, the phase goes back', async () => {
    const { crId, ctx } = await seedPhaseOne();
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    const disputed = attestOwed([
      { activityType: 'solution_architect', obligationId: 'rule.server#1' },
    ]);

    // An approval over the dispute says two things at once.
    expect(judgeGate(codeReviewContract, review('approve', disputed), gateCtx)?.codes).toEqual([
      'verdict_must_send_back',
    ]);

    // Sent back, the blocking finding naming the obligation: accepted, and the gate cycle reads a
    // rejection — the phase goes back to its developer.
    const sendBack = review('revise', disputed, {
      obligationId: 'rule.server#1',
      activityType: 'solution_architect',
    });
    expect(judgeGate(codeReviewContract, sendBack, gateCtx)).toBeNull();
    const output = outputOf(codeReviewContract, sendBack, gateCtx);
    expect(output.decision).toBe('rejected');
    expect(inferVerdict({ status: 'success', outputData: output })).toBe('rejected');
    // It attested the design's and the plan's lists under the digests they stamped.
    expect(flatLegacyView(output)['attestedLedgers']).toEqual({
      solution_architect: obligationLedgerFor(DOCS).digest,
      release_planner: obligationLedgerFor(DOCS).digest,
      developer: obligationLedgerFor([SERVER, EVERYWHERE]).digest,
    });
  });

  it('a blocking finding that names no producer joins no dispute: rule.server#1 is on three lists', async () => {
    const { crId, ctx } = await seedPhaseOne();
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    const disputed = attestOwed([
      { activityType: 'solution_architect', obligationId: 'rule.server#1' },
    ]);
    const bare = review('revise', disputed, {
      obligationId: 'rule.server#1',
      activityType: 'solution_architect',
    });
    const unnamed = {
      ...bare,
      findings: bare.findings.map(({ activityType: _producer, ...finding }) => finding),
    };
    const refused = judgeGate(codeReviewContract, unnamed, gateCtx);
    expect(refused?.codes).toEqual(['dispute_without_blocking_finding']);
    expect(refused?.reason).toContain('names activityType `solution_architect`');
    // Naming the developer's list instead names an obligation that reviewer did not dispute.
    const wrongList = {
      ...bare,
      findings: bare.findings.map((finding) => ({ ...finding, activityType: 'developer' })),
    };
    expect(judgeGate(codeReviewContract, wrongList, gateCtx)?.codes).toEqual([
      'blocking_finding_not_disputed',
      'dispute_without_blocking_finding',
    ]);
  });

  it("the design's rule.server#1 and the developer's stay two in the protocol's attestation rows", async () => {
    const { crId, ctx } = await seedPhaseOne();
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    // L1 disputes the design's #1 and confirms the developer's.
    const l1 = review(
      'revise',
      attestOwed([{ activityType: 'solution_architect', obligationId: 'rule.server#1' }]),
      { obligationId: 'rule.server#1', activityType: 'solution_architect' },
    );
    expect(judgeGate(codeReviewContract, l1, gateCtx)).toBeNull();
    // Keyed by producer and obligation (`attestationKey`, what the cycle brief counts under): the
    // design's dispute is never read as the developer's confirm.
    const rows = codeReviewProtocol
      .attestationsOf(l1)
      .filter((row) => row.obligationId === 'rule.server#1');
    const byKey = new Map(rows.map((row) => [attestationKey(row), row.assessment]));
    expect(
      byKey.get(
        attestationKey({ activityType: 'solution_architect', obligationId: 'rule.server#1' }),
      ),
    ).toBe('disputed');
    expect(
      byKey.get(attestationKey({ activityType: 'developer', obligationId: 'rule.server#1' })),
    ).toBe('confirmed');
  });
  it("owes none of the design's work-answered obligations: not shown, named, and an approval without them passes", async () => {
    const { crId, ctx } = await seedPhaseOne([DESIGNED]);
    const documents = ctx.documents;
    if (documents === null) throw new Error('no documents delivered');
    // Delivered to the code review — the phase's diff reaches it…
    expect(documents.entries.map((entry) => entry.id)).toContain('check.designed');
    // …yet the design's list it owes leaves the work-answered obligation out, and names it.
    const design = documents.ledgersOwed?.find(
      (owed) => owed.activityType === 'solution_architect',
    );
    expect(design?.ledger.obligations.map((o) => o.id)).toEqual([
      'rule.server#1',
      'rule.everywhere#1',
    ]);
    expect(design?.ledger.digest).toBe(ledgerDigestOf(design?.ledger.obligations ?? []));
    expect(design?.answeredInWork).toEqual(['check.designed#1']);
    const prompt = renderDocumentsSection(documents, REVIEWER, 'reviewer') ?? '';
    const designList = prompt.split('#### solution_architect')[1]?.split('####')[0] ?? '';
    expect(designList).not.toContain('- `check.designed#1`');
    expect(designList).toContain(
      "answered in solution_architect's own work, not in the code under review — you owe no `upstreamConformance` row for them: `check.designed#1`.",
    );
    // The gate owes what the prompt showed: the digest compared is the narrowed one.
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    expect(judgeGate(codeReviewContract, review('approve', attestOwed()), gateCtx)).toBeNull();
  });

  it('the canned code review attests the narrowed lists and passes its gate', async () => {
    const { crId, ctx } = await seedPhaseOne([DESIGNED]);
    const gateCtx = await codeReviewContract.buildGateContext(gateInput(crId, ctx));
    const canned = codeReviewContract.nullPayload('full', gateCtx);
    expect(canned.upstreamConformance.map((row) => row.obligationId)).not.toContain(
      'check.designed#1',
    );
    expect(judgeGate(codeReviewContract, canned, gateCtx)).toBeNull();
  });
});
