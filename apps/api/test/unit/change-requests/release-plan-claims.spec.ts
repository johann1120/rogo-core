/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */
// The release plan adopts claims (verified-review-cycle 11.2): what the repository has today that
// the plan relies on — a script a step runs (`command`), a file or symbol a phase builds on
// (`exists`) — as typed claims, apart from what its phases create. A plan with claims round-trips
// through the schema, normalise, the rendered `planning/current-behaviour.md`, its parts
// (`claim <id>`) and the revise merge; the framework reads them through `claimsOf`, and the generic
// claim rule refuses a refuted `command` claim at the plan's own submit gate.
//
// Then the plan gate under checkpoint progression (Phase 5), through the ONE composition every
// submit goes through (`judgeGate`), with the real `release_plan@1` and `plan_review@1` contracts
// and the protocol's view built from the gate's records (`protocolRunState`): round 2 owes closed
// rows, the reviewer's checkpoint brief names what changed, a finding may target a claim, and the
// plan reviewer is shown the planner's — and the detailed design's — claims with their verdicts.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  Claim,
  ClaimVerdict,
  ReviseEdit,
  SubmitReleasePlanInput,
  UpstreamConformance,
} from '@rogo/api-schemas';
import {
  flatLegacyView,
  reviseReleasePlanSchema,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/contract.js';
import type { PlanReviewGateContext } from '../../../src/change-requests/core/activities/plan-review/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/contract.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import {
  advertisedReleasePlanSchema,
  normaliseReleasePlan,
} from '../../../src/change-requests/core/activities/release-plan/normalise.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import {
  applyPlanEdits,
  planPartsOf,
  planPartValue,
} from '../../../src/change-requests/core/activities/release-plan/parts.js';
import { renderReleasePlanDocs } from '../../../src/change-requests/core/activities/release-plan/renderers.js';
import { releasePlanProtocol } from '../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import { claimsOf } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { concernKey } from '../../../src/change-requests/core/review-protocol/concern-key.js';
import { renderCycleBrief } from '../../../src/change-requests/core/review-protocol/cycle-brief.js';
import type { GateRecord } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import { renderSettledUpstream } from '../../../src/change-requests/core/review-protocol/settled-upstream.js';
import { CLAIM_VERIFIER_CHECK_ID } from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import {
  activityIoCompletionChecks,
  readyForReviewSide,
} from '../../../src/change-requests/core/structured-contract/completion/ready-for-review.js';
import {
  judgedGateContext,
  judgeGate,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { contractReadsUpstreamVerdicts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import {
  attestationContextFor,
  producerLedgersOf,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { CitablePath } from '../../../src/governance/core/obligation-ledger/citable.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import { obligation } from '../../_helpers/review-gate.js';

beforeAll(() => {
  registerActivityContracts();
});

// ── fixtures ────────────────────────────────────────────────────────────────

// A script a step's doneMeans runs, in the root package.json.
const K1: Claim = {
  id: 'k1',
  kind: 'command',
  statement: 'The root package.json runs the unit suite as `test`.',
  subject: { path: 'package.json' },
  locators: ['package.json:3'],
  expected: { script: 'test' },
};

// A symbol phase P1 builds on.
const K2: Claim = {
  id: 'k2',
  kind: 'exists',
  statement: 'src/existing.ts exports `run`.',
  subject: { path: 'src/existing.ts', symbol: 'run' },
  locators: ['src/existing.ts:1'],
  expected: true,
};

const CLAIMS: Claim[] = [K1, K2];

function gateContext(overrides: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  return {
    requirementIds: ['R1'],
    detailedDesignTold: false,
    designFiles: [],
    beyondCodeList: [],
    beyondCodeSource: 'planning_triage',
    riskIds: [],
    planningConditions: [],
    listing: listingOf(['package.json', 'src/existing.ts']),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    crDocsDirRel: '_rogo/change-requests/CR-9-claims',
    ...overrides,
  };
}

// The canned plan with the claims.
function withClaims(claims: Claim[] = CLAIMS): SubmitReleasePlanInput {
  return { ...nullReleasePlanPayload('minimal', gateContext()), claims };
}

function omitting<T extends object>(value: T, key: string): T {
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== key)) as T;
}

function render(payload: SubmitReleasePlanInput) {
  return renderReleasePlanDocs({ crNumber: 9, crSlug: 'claims', crTitle: 'Claims', payload });
}

function applied(payload: SubmitReleasePlanInput, edits: ReviseEdit[]): Record<string, unknown> {
  const result = applyPlanEdits(payload, edits);
  if ('error' in result) throw new Error(result.error);
  return result.payload;
}

function reviseOn(payload: SubmitReleasePlanInput): ReleasePlanGateContext {
  return {
    ...gateContext(),
    revise: {
      baseRecordId: 'record-base',
      baseDigest: payloadDigest(payload),
      basePayload: payload,
      failedList: [],
    },
  };
}

// ── the schema ──────────────────────────────────────────────────────────────

describe('release_plan@1 with claims — the schema', () => {
  it('parses a plan with claims, filling a claim’s locators', () => {
    const parsed = submitReleasePlanSchema.parse({
      ...withClaims(),
      claims: [K1, omitting(K2, 'locators')],
    });
    expect(parsed.claims?.map((claim) => claim.id)).toEqual(['k1', 'k2']);
    expect(parsed.claims?.[1]?.locators).toEqual([]);
  });

  it('parses a plan without claims, as every one stored before them', () => {
    const parsed = submitReleasePlanSchema.parse(omitting(withClaims(), 'claims'));
    expect('claims' in parsed).toBe(false);
  });

  it('refuses a claim id used twice and an `expected` its kind does not take', () => {
    const twice = submitReleasePlanSchema.safeParse(withClaims([K1, { ...K2, id: 'k1' }]));
    expect(twice.error?.issues.map((issue) => issue.message)).toContain(
      'claim id k1 is used twice',
    );
    expect(
      submitReleasePlanSchema.safeParse(withClaims([{ ...K1, expected: 'test' } as never])).success,
    ).toBe(false);
  });

  it('asks for claims in the plan’s own words on the advertised shape; keeps them off the revise envelope', () => {
    expect(releasePlanContract.advertisedSchema).toBe(advertisedReleasePlanSchema);
    const { claims } = advertisedReleasePlanSchema.shape;
    expect(claims.description).toMatch(/What the repository has today that the plan/);
    expect(Object.keys(reviseReleasePlanSchema.shape)).not.toContain('claims');
  });
});

describe('normalise', () => {
  it('repairs a claim’s subject path as the detailed design does, and leaves the rest as sent', () => {
    const ctx = { beyondCodeList: [] };
    expect(
      normaliseReleasePlan(
        { claims: [{ id: 'k1', subject: { path: './package.json/' } }, 'not a claim'] },
        ctx,
      ),
    ).toEqual({ claims: [{ id: 'k1', subject: { path: 'package.json' } }, 'not a claim'] });
    const bare = { summary: ['x'] };
    expect(normaliseReleasePlan(bare, ctx)).toBe(bare);
  });
});

// ── the documents ───────────────────────────────────────────────────────────

describe('planning/current-behaviour.md — Current behaviour', () => {
  it('renders one row per claim beside plan.yaml, which stays exactly as it was', () => {
    const docs = render(withClaims());
    expect(docs.map((doc) => doc.relativePath)).toEqual([
      '_rogo/change-requests/CR-9-claims/plan.yaml',
      '_rogo/change-requests/CR-9-claims/planning/current-behaviour.md',
    ]);
    expect(docs[1]?.content).toBe(
      [
        '# Release plan — current behaviour — CR-9 Claims',
        '',
        '## Current behaviour',
        '',
        '| Claim | Kind | Statement | Subject | Expected | Locators |',
        '| --- | --- | --- | --- | --- | --- |',
        '| k1 | command | The root package.json runs the unit suite as `test`. | `package.json` | `test` | `package.json:3` |',
        '| k2 | exists | src/existing.ts exports `run`. | `src/existing.ts` · `run` | present | `src/existing.ts:1` |',
        '',
      ].join('\n'),
    );
    const without = render(omitting(withClaims(), 'claims'));
    expect(docs[0]?.content).toBe(without[0]?.content);
    expect(parseYaml(docs[0]?.content ?? '')).not.toHaveProperty('claims');
  });

  it('renders no such document for a plan stating none', () => {
    expect(render(withClaims([]))).toHaveLength(1);
    expect(render(omitting(withClaims(), 'claims'))).toHaveLength(1);
  });

  it('makes the document citable with its content, beside the plan file', () => {
    const citable: readonly CitablePath[] | undefined =
      releasePlanContract.answersObligations?.citablePaths?.(withClaims(), gateContext());
    const files = (citable ?? []).flatMap((file) => (typeof file === 'string' ? [] : [file]));
    expect(files.map((file) => file.path)).toEqual([
      '_rogo/change-requests/CR-9-claims/plan.yaml',
      '_rogo/change-requests/CR-9-claims/planning/current-behaviour.md',
    ]);
    expect(files[1]?.content).toContain('## Current behaviour');
  });
});

// ── the parts ───────────────────────────────────────────────────────────────

describe('the claim parts', () => {
  it('lists each claim as a part, and reads its value', () => {
    const payload = withClaims();
    expect(planPartsOf(payload).filter((part) => part.startsWith('claim'))).toEqual([
      'claim k1',
      'claim k2',
    ]);
    expect(planPartValue(payload, 'claim k2')).toEqual(K2);
    expect(planPartValue(payload, 'claims')).toBeUndefined();
  });

  it('names a changed, added and removed claim by part', () => {
    const k3: Claim = { ...K1, id: 'k3', expected: { script: 'lint' } };
    expect(
      releasePlanProtocol.whatChanged(withClaims(), withClaims([{ ...K1, statement: 'x' }, k3])),
    ).toEqual(['claim k1', 'claim k3', 'claim k2']);
  });

  it('adds, replaces, removes and reorders a claim by part, the id filled from the part', () => {
    const k3: Claim = { ...K1, id: 'k3', expected: { script: 'lint' } };
    expect(
      applied(withClaims(), [
        { op: 'insert', part: 'claim k3', value: omitting(k3, 'id'), after: 'claim k1' },
        { op: 'replace', part: 'claim k1', value: { ...K1, statement: 'Reworded.' } },
        { op: 'delete', part: 'claim k2' },
      ])['claims'],
    ).toEqual([{ ...K1, statement: 'Reworded.' }, k3]);
    expect(
      applied(withClaims(), [{ op: 'order', part: 'claims', order: ['claim k2', 'claim k1'] }])[
        'claims'
      ],
    ).toEqual([K2, K1]);
    expect(
      applied(omitting(withClaims(), 'claims'), [{ op: 'insert', part: 'claim k1', value: K1 }])[
        'claims'
      ],
    ).toEqual([K1]);
  });

  it('refuses what a claim part cannot take', () => {
    const refusals = [
      [{ op: 'replace', part: 'claim k9', value: K1 }],
      [{ op: 'insert', part: 'claim k1', value: K1 }],
      [{ op: 'replace', part: 'claim k1', value: { ...K1, id: 'k7' } }],
      [{ op: 'replace', part: 'claims', value: [] }],
      [{ op: 'replace', part: 'claim k1', value: 'not an object' }],
    ] satisfies ReviseEdit[][];
    for (const edits of refusals) {
      expect(applyPlanEdits(withClaims(), edits)).toHaveProperty('error');
    }
  });

  it('maps a claim anchor onto its one part, and the claims’ document onto every claim', () => {
    const plan = withClaims();
    expect(releasePlanProtocol.partsAt?.('claim:k2', plan)).toEqual(['claim k2']);
    expect(releasePlanProtocol.partsAt?.('claim:release_planner/k1', plan)).toEqual(['claim k1']);
    expect(releasePlanProtocol.partsAt?.('claim:detailed_design/k1', plan)).toEqual([]);
    expect(
      releasePlanProtocol.partsAt?.(
        '_rogo/change-requests/CR-9-claims/planning/current-behaviour.md#Current behaviour',
        plan,
      ),
    ).toEqual(['claim *']);
    // The plan's own anchors are as they were.
    expect(releasePlanProtocol.partsAt?.('plan.yaml#P1', plan)).toEqual(['P1', 'P1.*']);
    expect(releasePlanProtocol.partsAt?.('P1.S1', plan)).toEqual(['P1.S1']);
  });
});

describe('the revise merge', () => {
  it('carries every claim the envelope does not name, and edits one it names', () => {
    const base = withClaims();
    const carried = mergeRevise(releasePlanContract, reviseOn(base), {
      base: { recordId: 'record-base', digest: payloadDigest(base) },
      edits: [{ op: 'replace', part: 'summary', value: ['Changed.'] }],
    });
    if (carried.kind !== 'merged') throw new Error(JSON.stringify(carried));
    expect(submitReleasePlanSchema.parse(carried.payload).claims).toEqual(CLAIMS);

    const edited = mergeRevise(releasePlanContract, reviseOn(base), {
      base: { recordId: 'record-base', digest: payloadDigest(base) },
      edits: [{ op: 'replace', part: 'claim k1', value: { ...K1, expected: { script: 'check' } } }],
      fixes: [{ part: 'claim k1', entries: ['f1'], reason: 'The script was misnamed.' }],
    });
    if (edited.kind !== 'merged') throw new Error(JSON.stringify(edited));
    const parsed = submitReleasePlanSchema.parse(edited.payload);
    expect(parsed.claims).toEqual([{ ...K1, expected: { script: 'check' } }, K2]);
    expect(releasePlanProtocol.whatChanged(submitReleasePlanSchema.parse(base), parsed)).toEqual([
      'claim k1',
    ]);
  });
});

describe('claimsOf — the framework reads the plan’s claims', () => {
  it('reads them, and none from a plan stored without them', () => {
    expect(claimsOf(releasePlanProtocol, withClaims())).toEqual(CLAIMS);
    expect(claimsOf(releasePlanProtocol, omitting(withClaims(), 'claims'))).toEqual([]);
  });
});

// ── the generic paths, by adapter ─────────────────────────────────────────

describe('the generic claim paths take the plan by its adapter alone', () => {
  it('the reading verifier runs at its turn end; the obligation judge is retired (11.4)', () => {
    const ids = activityIoCompletionChecks(releasePlanContract as never).map((check) => check.id);
    expect(ids).toContain(CLAIM_VERIFIER_CHECK_ID);
    expect(ids).not.toContain('obligation-judge');
    expect(readyForReviewSide(releasePlanContract as never)).toBe('doer');
  });

  it('its delivery carries a verdict for every claim it states (3.1), none for a plan stating none', () => {
    // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6).
    const output = flatLegacyView(outputOf(releasePlanContract, withClaims(), gateContext()));
    expect((output['claimVerdicts'] as ClaimVerdict[]).map((entry) => entry.claimId)).toEqual([
      'k1',
      'k2',
    ]);
    // No verifier ran here: each is delivered undeterminable, saying so — never left out.
    expect(
      (output['claimVerdicts'] as ClaimVerdict[]).map((entry) => [entry.verdict, entry.reason]),
    ).toEqual([
      ['undeterminable', 'not_verified'],
      ['undeterminable', 'not_verified'],
    ]);
    expect(outputOf(releasePlanContract, withClaims([]), gateContext())).not.toHaveProperty(
      'claimVerdicts',
    );
  });
});

// ── the generic claim rule at the plan's submit gate ───────────────────────

describe('the claim rule at the plan’s submit gate', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'release-plan-claims-'));
    await writeFile(
      path.join(root, 'package.json'),
      `${JSON.stringify({ name: 'x', scripts: { test: 'vitest run', lint: 'biome check', 'harness:smoke': SMOKE_SCRIPT } }, null, 2)}\n`,
    );
    // A workspace package the root's `harness:smoke` hands on to (verified-review-cycle 11.2).
    await mkdir(path.join(root, 'apps/api/scripts'), { recursive: true });
    await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    await writeFile(
      path.join(root, 'apps/api/package.json'),
      JSON.stringify({ name: '@rogo/api' }),
    );
    await writeFile(
      path.join(root, 'apps/api/scripts/harness-smoke.ts'),
      "import { parseArgs } from 'node:util';\nparseArgs({ options: { harness: { type: 'string' }, auth: { type: 'string' } } });\n",
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function codesOf(claims: Claim[]): Promise<{ codes: string[]; reason: string }> {
    const payload = withClaims(claims);
    const ctx = await judgedGateContext(releasePlanContract, payload, gateContext(), root);
    const refusal = judgeGate(releasePlanContract, payload, ctx);
    return { codes: refusal?.codes ?? [], reason: refusal?.reason ?? '' };
  }

  it('passes a command claim the package.json holds', async () => {
    expect((await codesOf([K1])).codes).toEqual([]);
  });

  // The root script hands on to `@rogo/api` (`pnpm --filter … exec tsx …`): the flag is checked in
  // that package's file, read through the claims' budget.
  it('follows a root script into the workspace package it hands on to', async () => {
    expect((await codesOf([smoke('--harness')])).codes).toEqual([]);
    const { codes, reason } = await codesOf([smoke('--made-up')]);
    expect(codes).toEqual(['claim_refuted']);
    expect(reason).toContain('apps/api/scripts/harness-smoke.ts');
    expect(reason).toContain('--made-up is not among the flags it parses');
  });

  it('refuses a refuted command claim with what is there', async () => {
    const { codes, reason } = await codesOf([{ ...K1, expected: { script: 'test:replay' } }]);
    expect(codes).toEqual(['claim_refuted']);
    expect(reason).toContain('k1 (command');
    expect(reason).toContain('no script "test:replay"; it has test, lint and harness:smoke');
  });
});

// A `harness:smoke` claim stating a flag.
function smoke(flag: string): Claim {
  return { ...K1, kind: 'command', expected: { script: 'harness:smoke', flag } };
}

const SMOKE_SCRIPT =
  'docker compose exec -T -e NODE_OPTIONS= api pnpm --filter @rogo/api exec tsx scripts/harness-smoke.ts';

// ── the plan gate under checkpoint progression ─────────────────────────────

const PLANNER = 'release_planner';
const REVIEWER = 'plan_review_l1';
const CR = 'cr-1';
const PLAN_KEY_1 = 'default-cr-6--release_planner/cycle-1';
const REVIEW_KEY_1 = 'default-cr-7--plan_review_l1/cycle-1';
const PLAN_KEY_2 = 'default-cr-7--release_planner/cycle-2';
const REVIEW_KEY_2 = 'default-cr-7--plan_review_l1/cycle-2';
const PLAN_FILE = '_rogo/change-requests/CR-9-claims/plan.yaml';
const DISPUTED = 'check.release#1';
const OTHER = 'check.release#2';
const TO_HOLD = 'P1.S1 names the spec that proves the printed output.';

const OBLIGATIONS = [
  obligation('check.release', 1, 'must'),
  obligation('check.release', 2, 'must'),
];
const LEDGER = { digest: ledgerDigestOf(OBLIGATIONS), obligations: OBLIGATIONS };
const ANSWERS = [
  {
    documentId: 'check.release',
    status: 'holds',
    locator: `${PLAN_FILE}#P1.S1`,
    items: [
      { n: 1, status: 'holds', locator: `${PLAN_FILE}#P1.S1` },
      { n: 2, status: 'holds', locator: 'claim:k1' },
    ],
  },
];

// The planner's claims, each with the verdict its delivery carries (3.1).
function verdictOf(claimId: string): ClaimVerdict {
  return {
    claimId,
    verdict: 'holds',
    evidence: [{ path: 'package.json', line: 3, found: 'the script is there' }],
    method: 'deterministic',
    verifier: null,
    inputsDigest: `inputs-${claimId}`,
    claimDigest: `claim-${claimId}`,
    reads: [{ path: 'package.json', digest: 'pkg' }],
  };
}

function planOutput(plan: SubmitReleasePlanInput): Record<string, unknown> {
  return {
    contractId: 'release_plan@1',
    payload: plan,
    obligationLedger: LEDGER,
    documentConformance: ANSWERS,
    documents: [PLAN_FILE],
    claimVerdicts: (plan.claims ?? []).map((claim) => verdictOf(claim.id)),
  };
}

// A detailed design upstream with one claim — what the plan reviewer is shown beside the plan's.
function detailOutput(): Record<string, unknown> {
  return {
    contractId: 'detailed_design@1',
    payload: {
      claims: [
        {
          id: 'k1',
          kind: 'exists',
          statement: 'The entry point exports `main`.',
          subject: { path: 'src/index.js', symbol: 'main' },
          locators: [],
          expected: true,
        },
      ],
    },
    obligationLedger: {
      digest: ledgerDigestOf([obligation('arch.layering', 1, 'must')]),
      obligations: [obligation('arch.layering', 1, 'must')],
    },
    documentConformance: [
      {
        documentId: 'arch.layering',
        status: 'holds',
        locator: 'claim:k1',
        items: [{ n: 1, status: 'holds', locator: 'claim:k1' }],
      },
    ],
    claimVerdicts: [{ ...verdictOf('k1'), evidence: [{ path: 'src/index.js', line: 1 }] }],
  };
}

class PlanGate {
  readonly records: GateRecord[] = [];
  private at = Date.parse('2026-11-04T10:00:00.000Z');

  add(id: string, activityType: string, stepKey: string, outputData: Record<string, unknown>) {
    this.at += 60_000;
    this.records.push({
      id,
      changeRequestId: CR,
      phaseId: null,
      activityType,
      agentId: 'agent-1',
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { stepKey },
      outputData,
      errorMessage: null,
      correlationId: null,
      startedAt: new Date(this.at),
      completedAt: new Date(this.at),
      createdAt: new Date(this.at),
      updatedAt: new Date(this.at),
    } as GateRecord);
    return this;
  }
}

function reviewContext(gate: PlanGate, stepKey: string, plan: SubmitReleasePlanInput) {
  const state = protocolRunState({
    changeRequestId: CR,
    stepKey,
    activityType: REVIEWER,
    activityRecordId: 'record-run',
    side: 'reviewer',
    submittedBy: 'agent',
    records: gate.records,
    lookup: protocolContractLookup,
  });
  const ctx: PlanReviewGateContext = {
    uncoveredRequirementIds: [],
    requirementIds: ['R1'],
    phaseIds: plan.phases.map((phase) => phase.id),
    stepIds: plan.phases.flatMap((phase) => phase.steps.map((step) => `${phase.id}.${step.id}`)),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: attestationContextFor({ [PLANNER]: planOutput(plan) }, null, null),
    submittedBy: 'agent',
    reviewProtocol: state.gate,
    assuranceLevel: 1,
  };
  return { ctx, state };
}

function rows(disputed: readonly string[]): UpstreamConformance[] {
  return [DISPUTED, OTHER].map((obligationId) => ({
    activityType: PLANNER,
    documentId: 'check.release',
    obligationId,
    ...(disputed.includes(obligationId)
      ? { assessment: 'disputed' as const, reason: 'The step names no spec.' }
      : {
          assessment: 'confirmed' as const,
          reason: `checked ${obligationId}`,
          locator: obligationId === DISPUTED ? `${PLAN_FILE}#P1.S1` : 'package.json',
        }),
  }));
}

function mustFix(
  id: string,
  obligationId: string,
  at: { phaseId?: string; stepId?: string; target?: string },
) {
  return {
    id,
    ...(at.phaseId !== undefined && { phaseId: at.phaseId }),
    ...(at.stepId !== undefined && { phaseId: 'P1', stepId: at.stepId }),
    comment: ['The step names no spec.'],
    kind: 'must_fix',
    obligationId,
    toHold: TO_HOLD,
    ...(at.target !== undefined && { target: at.target }),
  };
}

function verdict(fields: Record<string, unknown>): unknown {
  const parsed = planReviewContract.schema.safeParse({
    verdict: 'revise',
    comments: [],
    ...fields,
  });
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

function codesOf(payload: unknown, ctx: PlanReviewGateContext): string[] {
  return judgeGate(planReviewContract, payload as never, ctx)?.codes ?? [];
}

const PLAN_1 = withClaims();
// The revision: P1.S1 names its spec; nothing else changed.
const PLAN_2: SubmitReleasePlanInput = {
  ...PLAN_1,
  phases: PLAN_1.phases.map((phase) => ({
    ...phase,
    steps: phase.steps.map((step) => ({
      ...step,
      doneMeans: [...step.doneMeans, 'src/print.spec.ts shows the printed output.'],
    })),
  })),
};

function roundOne(): PlanGate {
  return new PlanGate().add('r1', PLANNER, PLAN_KEY_1, planOutput(PLAN_1));
}

function roundTwo(): PlanGate {
  const gate = roundOne();
  const { ctx } = reviewContext(gate, REVIEW_KEY_1, PLAN_1);
  const sentBack = verdict({
    comments: [mustFix('c1', DISPUTED, { stepId: 'S1' })],
    upstreamConformance: rows([DISPUTED]),
  });
  const output = outputOf(planReviewContract, sentBack as never, ctx, undefined, {
    activityType: REVIEWER,
  });
  gate.add('r2', REVIEWER, REVIEW_KEY_1, { ...output });
  gate.add('r3', PLANNER, PLAN_KEY_2, planOutput(PLAN_2));
  const revision = gate.records.at(-1);
  if (revision === undefined) throw new Error('no revision');
  revision.inputData = { ...revision.inputData, failedList: output.failedList };
  return gate;
}

const OWED = concernKey({ producer: PLANNER, obligationId: DISPUTED }, 'P1.S1');

describe('the plan review, round 1: a blocking finding targets one part of the plan', () => {
  it('reviews the planner’s delivery read through its own adapter, claims among its parts', () => {
    const { ctx } = reviewContext(roundOne(), REVIEW_KEY_1, PLAN_1);
    expect(ctx.reviewProtocol?.round).toBe(1);
    expect(ctx.reviewProtocol?.reviewed?.recordId).toBe('r1');
  });

  it('a finding on the plan as a whole needs a target; a phase, a step or a claim is one part', () => {
    const { ctx } = reviewContext(roundOne(), REVIEW_KEY_1, PLAN_1);
    expect(
      codesOf(
        verdict({ comments: [mustFix('c1', DISPUTED, {})], upstreamConformance: rows([DISPUTED]) }),
        ctx,
      ),
    ).toContain('blocking_finding_without_target');
    expect(
      codesOf(
        verdict({
          comments: [mustFix('c1', DISPUTED, { phaseId: 'P1', target: 'claim k9' })],
          upstreamConformance: rows([DISPUTED]),
        }),
        ctx,
      ),
    ).toEqual(['blocking_finding_target_unknown']);
    const onPhase = verdict({
      comments: [mustFix('c1', DISPUTED, { phaseId: 'P1' })],
      upstreamConformance: rows([DISPUTED]),
    });
    expect(judgeGate(planReviewContract, onPhase as never, ctx)).toBeNull();
    const onStep = verdict({
      comments: [mustFix('c1', DISPUTED, { stepId: 'S1' })],
      upstreamConformance: rows([DISPUTED]),
    });
    expect(judgeGate(planReviewContract, onStep as never, ctx)).toBeNull();
    const onClaim = verdict({
      // A plan comment still names the phase it is about; its target is the claim.
      comments: [mustFix('c1', OTHER, { phaseId: 'P1', target: 'claim k1' })],
      upstreamConformance: rows([OTHER]),
    });
    expect(judgeGate(planReviewContract, onClaim as never, ctx)).toBeNull();
    const failed = outputOf(planReviewContract, onClaim as never, ctx, undefined, {
      activityType: REVIEWER,
    }).failedList as FailedEntry[];
    expect(failed).toEqual([
      expect.objectContaining({ obligationId: OTHER, target: 'claim k1', toHold: TO_HOLD }),
    ]);
  });
});

describe('the plan review, round 2: checkpoint progression at the plan gate', () => {
  it('owes one closed row per finding of its last verdict that reached the planner', () => {
    const { ctx } = reviewContext(roundTwo(), REVIEW_KEY_2, PLAN_2);
    expect(ctx.reviewProtocol?.round).toBe(2);
    expect(ctx.reviewProtocol?.reviewed?.recordId).toBe('r3');
    expect(ctx.reviewProtocol?.owedRows?.map((row) => row.id)).toEqual([OWED]);
  });

  it('an approval without the row is refused; with it, the gate passes', () => {
    const { ctx } = reviewContext(roundTwo(), REVIEW_KEY_2, PLAN_2);
    expect(codesOf(verdict({ verdict: 'approve', upstreamConformance: rows([]) }), ctx)).toEqual([
      'closed_row_missing',
    ]);
    const closed = verdict({
      verdict: 'approve',
      upstreamConformance: rows([]),
      closedRows: [{ id: OWED, status: 'closed', evidence: [`${PLAN_FILE}#P1.S1`] }],
    });
    expect(judgeGate(planReviewContract, closed as never, ctx)).toBeNull();
  });

  it('the reviewer’s checkpoint brief names the changed step, the owed row and the unchanged claims', () => {
    const { state } = reviewContext(roundTwo(), REVIEW_KEY_2, PLAN_2);
    const brief = renderCycleBrief({
      side: 'reviewer',
      run: state.gate.run,
      round: state.gate.round,
      deliveries: state.deliveries,
    });
    const checkpoint = brief?.checkpointBrief?.text ?? '';
    expect(checkpoint).toContain('P1.S1');
    expect(checkpoint).toContain(OWED);
    expect(checkpoint).not.toContain('`claim k1`');
  });

  it('nothing escapes at the plan gate: a new finding on an unchanged part keeps its blocking force', () => {
    const { ctx } = reviewContext(roundTwo(), REVIEW_KEY_2, PLAN_2);
    // `claim k2` did not change since round 1, and no verdict read moved: at a design gate this
    // would be an escape. The plan review records none (its schema takes no `escaped`, and no
    // correction would take one), so the finding stands as an ordinary blocking finding.
    expect(ctx.reviewProtocol?.escapeBasis?.unchanged).toContain('claim k2');
    const fresh = verdict({
      comments: [mustFix('c1', OTHER, { phaseId: 'P1', target: 'claim k2' })],
      upstreamConformance: rows([OTHER]),
      closedRows: [{ id: OWED, status: 'closed', evidence: [`${PLAN_FILE}#P1.S1`] }],
    });
    expect(codesOf(fresh, ctx)).toEqual([]);
    const output = outputOf(planReviewContract, fresh as never, ctx, undefined, {
      activityType: REVIEWER,
    });
    expect(output).not.toHaveProperty('escapedFindings');
    expect(output.failedList).toEqual([
      expect.objectContaining({ obligationId: OTHER, target: 'claim k2' }),
    ]);
  });
});

// ── the plan reviewer's brief: the claims and their verdicts ───────────────

describe('the plan reviewer is shown the planner’s and the detailed design’s claims with their verdicts', () => {
  it('under each producer’s list in "Obligations you attest"', () => {
    const prior = { detailed_design: detailOutput(), [PLANNER]: planOutput(PLAN_1) };
    const profile: DocumentProfile = {
      schemaVersion: 1,
      profileDigest: 'abcd1234abcd1234',
      warnings: [],
      entries: [],
      ledgersOwed: producerLedgersOf(prior),
      rowsOwed: false,
    };
    const text = renderDocumentsSection(profile, REVIEWER, 'reviewer') ?? '';
    expect(text).toContain("release_planner's claims about the existing code");
    expect(text).toContain(
      '- `claim:k1` (command) "The root package.json runs the unit suite as `test`." on `package.json` — **holds** (checked); rests on `package.json:3` ("the script is there")',
    );
    expect(text).toMatch(/- `claim:k2` \(exists\) .* — \*\*holds\*\* \(checked\)/u);
    expect(text).toContain("detailed_design's claims about the existing code");
    expect(text).toContain('- `claim:k1` (exists) "The entry point exports `main`."');
  });
});

// ── the upstream verdict record (verified-review-cycle 7.1) at the plan gate ─

describe('the plan review reads what the detailed-design gate settled (7.1), beside the plan’s claims', () => {
  const SETTLED = {
    producer: 'detailed_design',
    obligationId: 'arch.layering#1',
    gateStepId: 'default-cr-5',
    round: 1,
    fromRecordId: 'dd-review-1',
  };

  function settledContext() {
    const { ctx } = reviewContext(roundOne(), REVIEW_KEY_1, PLAN_1);
    const prior = { detailed_design: detailOutput(), [PLANNER]: planOutput(PLAN_1) };
    return {
      ...ctx,
      attestation: attestationContextFor(prior, null, null),
      ...(ctx.reviewProtocol !== undefined && {
        reviewProtocol: { ...ctx.reviewProtocol, settledUpstream: [SETTLED] },
      }),
    };
  }

  it('is on for the plan review: the registry says so, and the prompt section names the item', () => {
    expect(contractReadsUpstreamVerdicts(planReviewContract.id)).toBe(true);
    expect(renderSettledUpstream([SETTLED])).toContain(
      '`arch.layering#1` (detailed_design) — settled at',
    );
  });

  it('refuses a dispute of a settled item through the plan review’s own gate', () => {
    const ctx = settledContext();
    const disputing = verdict({
      comments: [mustFix('c1', DISPUTED, { stepId: 'S1' })],
      upstreamConformance: [
        ...rows([DISPUTED]),
        {
          activityType: 'detailed_design',
          documentId: 'arch.layering',
          obligationId: 'arch.layering#1',
          assessment: 'disputed',
          reason: 'The entry point is not exported.',
        },
      ],
    });
    expect(codesOf(disputing, ctx)).toContain('attestation_settled_upstream_dispute');
  });
});
