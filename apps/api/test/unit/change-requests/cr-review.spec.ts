// The `cr_review@1` contract — the merge gate (claude-5-prompt-alignment
// Phase 4.2).
//
// What matters here is that the last gate before a merge cannot say two
// things at once. Before this contract the verdict was scraped out of chat
// prose, and when the fenced block was missing the fallback decided the
// merge by testing whether the transcript contained the word "approved"
// without "rejected". The two gate rules below are what replaces that: a
// rejection has to name what to fix, and an approval cannot carry a blocker.

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import type { CrReviewGateContext } from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import {
  crReviewGateReason,
  functionalAreaReasons,
} from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import { renderCrReviewDocs } from '../../../src/change-requests/core/activities/cr-reviewer/renderers.js';
import type { SubmitReviewInput } from '../../../src/change-requests/core/activities/cr-reviewer/schema.js';
import { submitReviewSchema } from '../../../src/change-requests/core/activities/cr-reviewer/schema.js';
import {
  buildCrReviewTools,
  CR_REVIEW_CONTRACT_ID,
  CR_REVIEW_SERVER,
  SUBMIT_REVIEW,
} from '../../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { completionBindingOf } from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { WORK_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  readDoerDelivery,
  readReviewerVerdict,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { scopeCompletion } from '../../../src/change-requests/core/doer-reviewer/scope-completion.js';
import { DELIVERY_TREE_EXCLUSION } from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import type { UpstreamReads } from '../../../src/change-requests/core/domain/prior-output.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  outputOf,
  READ_ONLY_DISALLOWED_TOOLS,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CTX: CrReviewGateContext = {
  attestation: { producers: [], pathExists: null },
  adoptedAssumptions: [],
};

function payload(over: Partial<z.input<typeof submitReviewSchema>> = {}): SubmitReviewInput {
  return submitReviewSchema.parse({
    decision: 'approved',
    comments: ['Every requirement traces to delivered work.'],
    ...over,
  });
}

describe('the schema', () => {
  it('defaults issues to an empty list — an approval owes no findings', () => {
    expect(submitReviewSchema.parse({ decision: 'approved', comments: ['ok'] }).issues).toEqual([]);
  });

  it('refuses an empty comments field — a verdict nobody can read', () => {
    expect(() => submitReviewSchema.parse({ decision: 'approved', comments: [''] })).toThrow();
  });

  it('refuses a severity outside the ladder the prompt teaches', () => {
    expect(() =>
      submitReviewSchema.parse({
        decision: 'rejected',
        comments: ['no'],
        issues: [{ severity: 'critical', description: ['x'] }],
      }),
    ).toThrow();
  });
});

describe('R1 — a rejection names its blockers', () => {
  it('refuses a rejection with an empty issue list', () => {
    const reason = crReviewGateReason(payload({ decision: 'rejected', comments: ['no'] }), CTX);
    expect(reason).toMatch(/at least one entry in 'issues'/);
    expect(reason).toMatch(/nobody can tell what to fix/);
  });

  it('passes a rejection that lists what must change, and the files it is about', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['Phase 2 never landed the migration.'],
      issues: [
        {
          severity: 'blocker',
          description: ['The migration in phase 2 is missing.'],
          files: ['apps/api/prisma/schema.prisma:12'],
        },
      ],
    });
    expect(crReviewGateReason(p, CTX)).toBeNull();
  });

  // final-review-sends-fixes-to-developer 1.1: the developer's fix is bounded by the files.
  it('refuses a rejection whose issues name no file', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['Phase 2 never landed the migration.'],
      issues: [{ severity: 'blocker', description: ['The migration in phase 2 is missing.'] }],
    });
    const reason = crReviewGateReason(p, CTX);
    expect(reason).toMatch(/none of these issues names a file in 'files'/);
  });

  it('a person’s rejection naming no file is not refused', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['revise'],
      issues: [{ severity: 'blocker', description: ['revise'] }],
    });
    expect(crReviewGateReason(p, { ...CTX, submittedBy: 'person' })).toBeNull();
  });

  it('refuses an issue file that is not a repository path', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['No.'],
      issues: [
        { severity: 'blocker', description: ['Broken.'], files: ['/etc/passwd', '../x.ts'] },
      ],
    });
    expect(crReviewGateReason(p, CTX)).toMatch(/not repository paths: \/etc\/passwd, \.\.\/x\.ts/);
  });

  // verified-review-cycle 1.4: `claim:k3` is a claim locator, no repository path — it bounds no
  // fix. (Before claims it read as the path `claim:k3` and passed.)
  it('refuses a claim in an issue file: it names no repository file', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['No.'],
      issues: [
        {
          severity: 'blocker',
          description: ['Broken.'],
          files: ['src/a.ts', 'claim:k3', 'claim:detailed_design/k3'],
        },
      ],
    });
    expect(crReviewGateReason(p, CTX)).toMatch(
      /not repository paths: claim:k3, claim:detailed_design\/k3\./,
    );
  });

  it('a rejection backed by functional area findings needs no file of its own', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['The change reaches into shared.'],
      issues: [{ severity: 'blocker', description: ['Off the list.'] }],
    });
    expect(
      crReviewGateReason(p, {
        ...CTX,
        functionalAreaCheck: {
          phase: [],
          beforePr: [{ rule: 'functional_area_off_list', message: 'm', items: ['a/b.ts → x'] }],
          lintWarnings: [],
        },
      }),
    ).toBeNull();
  });
});

describe('normalise — issue files as repo paths', () => {
  it('reads each file through the citation reader, keeping its line', () => {
    const normalised = crReviewContract.normalise?.(
      {
        decision: 'rejected',
        comments: ['no'],
        issues: [
          {
            severity: 'blocker',
            description: ['x'],
            files: ['./src/a.ts:12', String.raw`src\b.ts`, '`src/c.ts`:3-9', '/abs/d.ts'],
          },
        ],
      },
      CTX,
    );
    const issues = (normalised as { issues: { files: string[] }[] }).issues;
    expect(issues[0]?.files).toEqual(['src/a.ts:12', 'src/b.ts', 'src/c.ts:3-9', '/abs/d.ts']);
  });
});

describe('R2 — an approval cannot carry a blocker', () => {
  it('refuses an approval whose own issue list says shipping causes a defect', () => {
    const p = payload({
      issues: [{ severity: 'blocker', description: ['Null deref on the empty path.'] }],
    });
    const reason = crReviewGateReason(p, CTX);
    expect(reason).toMatch(/Null deref on the empty path\./);
    expect(reason).toMatch(/two opposite things/);
  });

  it('lets an approval carry issues below blocker — they ride with the merge', () => {
    const p = payload({
      issues: [
        { severity: 'major', description: ['The retry path has no test.'] },
        { severity: 'note', description: ['Worth folding into the next CR.'] },
      ],
    });
    expect(crReviewGateReason(p, CTX)).toBeNull();
  });
});

// 15-functional-domain-gates (15.10): the merge gate reads the last phase commit's functional area
// check and refuses an approval while it carries a before-PR finding.
describe('R3 — no approval over functional area findings', () => {
  const findings: CrReviewGateContext = {
    ...CTX,
    functionalAreaCheck: {
      phase: [],
      beforePr: [
        {
          rule: 'functional_area_off_list',
          message: 'docs/guide.md lands in shared, which the list does not name.',
          items: ['docs/guide.md → shared'],
        },
      ],
      lintWarnings: [],
    },
  };

  it('refuses an approval while the last commit recorded a before-PR finding', () => {
    const reason = crReviewGateReason(payload(), findings);
    expect(reason).toContain('functional_area_off_list: docs/guide.md lands in shared');
    expect(reason).toContain("Return 'rejected' — it needs no disputed obligation");
    expect(reason).toContain('functional-area:<rule>');
  });

  it('passes a rejection that names it, a clean approval, and a CR with no check recorded', () => {
    const rejected = payload({
      decision: 'rejected',
      comments: ['The change reaches into shared.'],
      issues: [{ severity: 'blocker', description: ['docs/guide.md is off the list.'] }],
    });
    expect(crReviewGateReason(rejected, findings)).toBeNull();
    expect(
      crReviewGateReason(payload(), {
        ...CTX,
        functionalAreaCheck: { phase: [], beforePr: [], lintWarnings: [] },
      }),
    ).toBeNull();
    expect(crReviewGateReason(payload(), { ...CTX, functionalAreaCheck: null })).toBeNull();
  });

  it('the gate context reads the check off the phase commit’s record', async () => {
    const built = await crReviewContract.buildGateContext({
      worktreePath: '/nonexistent',
      crDocsDir: '/nonexistent/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {
        phase_committer: {
          shape: 'system_result',
          functionalAreaCheck: findings.functionalAreaCheck,
        },
      },
    });
    expect(built.functionalAreaCheck?.beforePr.map((f) => f.rule)).toEqual([
      'functional_area_off_list',
    ]);
    // Its findings are the gate's own send-back reasons (final-review-sends-fixes-to-developer 1.3).
    expect(built.sendBackReasons).toEqual([
      {
        obligationId: 'functional-area:functional_area_off_list',
        producer: 'developer',
        reason:
          'functional_area_off_list: docs/guide.md lands in shared, which the list does not name.',
        files: ['docs/guide.md'],
      },
    ]);
  });

  // 2.4: a final-review fix records a newer check than the last phase commit's.
  it('reads the final-review fix’s check over the phase commit’s', async () => {
    const built = await crReviewContract.buildGateContext({
      worktreePath: '/nonexistent',
      crDocsDir: '/nonexistent/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {
        phase_committer: {
          shape: 'system_result',
          functionalAreaCheck: findings.functionalAreaCheck,
        },
        'developer@cr': {
          functionalAreaCheck: { phase: [], beforePr: [], lintWarnings: [] },
        },
      },
    });
    expect(built.functionalAreaCheck?.beforePr).toEqual([]);
    expect(built.sendBackReasons).toBeUndefined();
  });

  it('a finding about the list itself is anchored to the central list', () => {
    expect(
      functionalAreaReasons({
        beforePr: [
          {
            rule: 'functional_area_listed_unused',
            message: 'billing is unused.',
            items: ['billing'],
          },
        ],
      }),
    ).toEqual([
      expect.objectContaining({
        obligationId: 'functional-area:functional_area_listed_unused',
        files: ['_rogo/functional-area-list.yaml'],
      }),
    ]);
  });

  it('an unused entry names the tool that settles it, and no other finding does', () => {
    const reasons = functionalAreaReasons({
      beforePr: [
        {
          rule: 'functional_area_listed_unused',
          message: 'billing is unused.',
          items: ['billing'],
        },
        { rule: 'new_functional_area_not_created', message: 'x: not defined.', items: ['x'] },
      ],
    });
    expect(reasons[0]?.reason).toMatch(/settle_functional_area/);
    expect(reasons[0]?.reason).toMatch(/_rogo\/functional-area-list\.yaml does not settle it/);
    expect(reasons[1]?.reason).not.toMatch(/settle_functional_area/);
  });
});

describe('a rejection after a redo reaches the developer', () => {
  const TREE = 'tree-the-receipt-names';
  const FILE = 'src/Kiosk.tsx';
  const OBLIGATION = 'arch.structure#1';
  const developerDelivery = deliveryContract({
    contractId: 'developer@1',
    side: 'doer',
    payloadSchema: z.unknown(),
  });
  const delivered = { deliveredTree: TREE, treeExclusion: DELIVERY_TREE_EXCLUSION };
  const work = {
    summary: 'Kiosk screen',
    payload: {
      summary: ['Kiosk screen'],
      fileChanges: [],
      steps: [{ step: 'S1', status: 'done' }],
    },
  };
  const identity = { recordId: 'dev-1', levelId: 'developer', phaseId: 'phase-1' };

  function deliveryWithScopeReceipt(generation: number): Record<string, unknown> {
    const digest = readDoerDelivery(
      writeDoerDelivery(developerDelivery, work, { identity, delivered }),
    ).delivered.payloadDigest;
    const receipt = scopeCompletion({
      transition: 'finish_attempt',
      targetAttempt: 'dev-1',
      binding: completionBindingOf({
        generation,
        conditionSetRevision: WORK_COMPLETION.revision,
        deliveries: [{ level: 'developer', recordId: 'dev-1' }],
        deliveryDigests: [{ recordId: 'dev-1', digest: digest ?? 'unreadable' }],
        planRevision: 'plan-1',
        tree: TREE,
        treeExclusion: DELIVERY_TREE_EXCLUSION,
      }),
      level: 'developer',
      recordId: 'dev-1',
      planRevision: 'plan-1',
      plannedPaths: [FILE],
      phasePaths: [FILE],
      functionalAreas: { kind: 'checked', check: { phase: [], beforePr: [], lintWarnings: [] } },
      areaRevision: 'area-list-1',
      areaEntries: [],
      aggregate: false,
      completesChange: false,
    });
    return writeDoerDelivery(developerDelivery, work, {
      identity,
      delivered,
      completion: {
        assessments: [receipt],
        current: receipt.inputDigest,
        sourceAssessments: [{ source: 'scope', inputDigest: receipt.inputDigest }],
      },
    });
  }

  function finalReviewOf(run: { generation: number; receipt: number }): GateContextInput {
    const delivery = { recordId: 'dev-1', output: deliveryWithScopeReceipt(run.receipt) };
    const upstream: UpstreamReads = {
      levelDoers: new Set(['developer']),
      deliveries: new Map(),
      deliveriesById: new Map([[delivery.recordId, delivery]]),
      aggregate: {
        level: 'developer',
        producer: 'developer',
        phases: [{ ...delivery, phaseId: 'phase-1' }],
        fix: null,
      },
    };
    return {
      worktreePath: '/nonexistent',
      crDocsDir: '/nonexistent/_rogo/change-requests/CR-3-x',
      changeRequestId: 'cr-3',
      activityRecordId: 'review-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      phaseId: null,
      planPhaseId: null,
      stepParameters: {},
      priorOutputs: {},
      generation: run.generation,
      completionPolicy: { revision: WORK_COMPLETION.revision, sources: ['scope'] },
      completionInput: { level: 'developer', aggregate: true },
      upstream,
      treeUnderReview: { tree: TREE, exclusion: DELIVERY_TREE_EXCLUSION },
    };
  }

  const rejection = payload({
    decision: 'rejected',
    comments: ['The kiosk screen never clears its timer.'],
    issues: [
      {
        severity: 'blocker',
        description: ['The idle timer is never cleared on unmount.'],
        files: [`${FILE}:42`],
        obligationId: OBLIGATION,
        activityType: 'solution_architect',
        toHold: 'The effect returns a cleanup that clears the timer.',
      },
    ],
    upstreamConformance: [
      {
        documentId: 'arch.structure',
        obligationId: OBLIGATION,
        activityType: 'solution_architect',
        assessment: 'disputed',
        reason: 'The timer outlives the screen.',
      },
    ],
  });

  afterEach(() => {
    resetPhaseService();
  });

  it('a receipt of generation 1 under a run of generation 2 leaves the failed list the reviewer’s issue alone', async () => {
    registerPhaseService({
      findByCrId: () => Promise.resolve([{ id: 'phase-1', phaseNumber: 1 }]),
    } as never);
    const gate = await crReviewContract.buildGateContext(
      finalReviewOf({ generation: 2, receipt: 1 }),
    );
    expect(crReviewContract.gate(rejection, gate)).toBeNull();
    const saved = outputOf(crReviewContract, rejection, gate);
    expect(readReviewerVerdict(saved).failedList).toEqual([
      {
        source: 'reviewer',
        reviewer: 'cr_reviewer',
        producer: 'solution_architect',
        obligationId: OBLIGATION,
        ledgerDigest: null,
        deliveryRecordId: null,
        reason: 'The timer outlives the screen.',
        toHold: 'The effect returns a cleanup that clears the timer.',
        anchor: `${FILE}:42`,
        findingId: 'i1',
        file: `${FILE}:42`,
      },
    ]);
    expect(readDelivery(saved).completion).toBeUndefined();
    expect(crReviewContract.gate(payload(), gate)).toBeNull();
  });
});

describe('toOutput — what the gate interpreter reads', () => {
  it('hoists decision and comments, and keeps the verdict as its payload, no copy beside it', () => {
    const p = payload({
      decision: 'rejected',
      comments: ['The API contract changed without a migration.'],
      issues: [{ severity: 'blocker', description: ['No migration for the renamed column.'] }],
    });
    const out = crReviewContract.toOutput(p, CTX);

    expect(out.shape).toBe('structured');
    expect(out.contractId).toBe(CR_REVIEW_CONTRACT_ID);
    // `inferVerdict` reads exactly this key, past the Temporal payload
    // boundary, and nothing else decides whether the change request merges.
    expect(out.decision).toBe('rejected');
    // The issues travel WITH the verdict through the one string channel the
    // gate, the event log and the review card all read.
    expect(out.comments).toContain('The API contract changed without a migration.');
    expect(out.comments).toContain('[blocker] No migration for the renamed column.');
    expect(out.payload).toEqual(p);
    expect(out).not.toHaveProperty('structuredVerdict');
    expect(out.summary).toBe('Merge blocked — 1 issue(s).');
  });

  it('an approval reads as approved with a headline of its own', () => {
    const out = crReviewContract.toOutput(payload(), CTX);
    expect(out.decision).toBe('approved');
    expect(out.summary).toMatch(/^Approved for merge/);
  });
});

describe('the rendered document', () => {
  it('writes final-review.md at the CR docs root with every issue', () => {
    const artifacts = renderCrReviewDocs({
      crNumber: 7,
      crSlug: 'demo',
      crTitle: 'Add the endpoint',
      payload: payload({
        decision: 'rejected',
        comments: ['Not yet.'],
        issues: [{ severity: 'major', description: ['The retry path has no test.'] }],
      }),
    });
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.relativePath).toBe('_rogo/change-requests/CR-7-demo/final-review.md');
    expect(artifacts[0]?.content).toContain('**Merge blocked**');
    expect(artifacts[0]?.content).toContain('- **major** — The retry path has no test.');
  });

  it('says outright that an approval found nothing, rather than leaving a blank', () => {
    const artifacts = renderCrReviewDocs({
      crNumber: 7,
      crSlug: 'demo',
      crTitle: 'Add the endpoint',
      payload: payload(),
    });
    expect(artifacts[0]?.content).toContain('None — nothing the change request must change');
  });
});

describe('humanPayload — one click, the same record', () => {
  it('turns an approve with no comment into a payload that passes the gate', () => {
    const built = crReviewContract.humanPayload?.({ outcome: 'approved', comments: null });
    const parsed = submitReviewSchema.parse(built);
    expect(parsed.decision).toBe('approved');
    expect(parsed.issues).toEqual([]);
    expect(crReviewGateReason(parsed, CTX)).toBeNull();
  });

  it('carries a rejection’s comment as an issue, its files those the text names', () => {
    const built = crReviewContract.humanPayload?.({
      outcome: 'rejected',
      comments: '  src/api/user.ts:14 drops the error — revise  ',
    });
    const parsed = submitReviewSchema.parse(built);
    expect(parsed.decision).toBe('rejected');
    expect(parsed.comments).toEqual(['src/api/user.ts:14 drops the error — revise']);
    expect(parsed.issues).toEqual([
      {
        id: 'i1',
        severity: 'blocker',
        description: ['src/api/user.ts:14 drops the error — revise'],
        files: ['src/api/user.ts'],
      },
    ]);
    expect(crReviewGateReason(parsed, CTX)).toBeNull();
  });

  it('a rejection naming no file carries an issue with none', () => {
    const built = crReviewContract.humanPayload?.({ outcome: 'rejected', comments: 'revise' });
    expect(submitReviewSchema.parse(built).issues[0]?.files).toEqual([]);
  });
});

describe('the tool surface', () => {
  // `run_check` is a run tool (model-step-tools 1.1): named in `stepTools`, bound by the engine.
  it('offers the submit tool and names the hosted run_check as its run tool, and nothing else', () => {
    const store = createInMemoryStore();
    const config = buildCrReviewTools({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(store),
      priorOutputs: {},
    });
    expect(config.sessionTools.serverName).toBe(CR_REVIEW_SERVER);
    expect(config.sessionTools.tools.map((tool) => tool.name)).toEqual([SUBMIT_REVIEW]);
    expect(crReviewContract.stepTools).toEqual([
      'run_check',
      'check_status',
      'check_results',
      'check_environment',
      'base_checks',
      'check_submission',
      'answer_ready_check',
      'changes',
      'diff',
      'file_at',
      'history',
      'read_file',
      'cr_record',
      'document',
      'obligations',
      'code_map',
      'check_citation',
      'quote_at',
      'locate_symbol',
      'references',
      'spec_files',
      'verification_facts',
      'phase_changes',
      'seams',
      'requirement_trace',
    ]);
  });

  it('reads the whole change and runs the allowlisted checks, but writes nothing', () => {
    expect(crReviewContract.allowedTools).toEqual([
      `mcp__${CR_REVIEW_SERVER}__${SUBMIT_REVIEW}`,
      'Read',
      'Grep',
      'Glob',
    ]);
    expect(crReviewContract.disallowedTools).toEqual(READ_ONLY_DISALLOWED_TOOLS);
    expect(crReviewContract.writesWorktree).toBeUndefined();
  });
});
