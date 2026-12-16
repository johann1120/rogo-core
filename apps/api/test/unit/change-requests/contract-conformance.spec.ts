// The shared conformance suite (machinery §6.1): every registered structured
// contract, checked against the promises the mechanism makes on its behalf.
//
// It exists because those promises are easy to break one activity at a time —
// a canned payload drifts from its own gate, a renderer starts writing
// outside its document directory, an allowedTools entry loses its `mcp__`
// prefix and the model silently loses the only tool that matters. None of
// those fail a per-activity test; all of them fail here.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { headings } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RETIRED_SUBMIT_TOOL_WIRE_NAMES,
  SUBMIT_TOOL_WIRE_NAMES,
} from '../../../scripts/cr-timing.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { renderedSectionsOf } from '../../../src/change-requests/core/deliverables/rendered-sections.js';
import { readReviewerVerdict } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { PanelMemberDelivery } from '../../../src/change-requests/core/domain/activity-panel.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { CR_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import {
  getArtifactPersister,
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { ReviewProtocolGateContext } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { builtInTools } from '../../../src/change-requests/core/structured-contract/build-config.js';
import type {
  ContractScenario,
  EngineRunContext,
  GateContextInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  createEngine,
  createFinalizeHost,
  createNullHost,
  evaluateSubmission,
  listStructuredContracts,
  outputSchemaSection,
  resetStructuredContracts,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';
import {
  cannedDisposition,
  consolidationOf,
  dispositionFindings,
  parseDisposition,
} from '../../../src/change-requests/core/structured-contract/panel/disposition.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { SETTINGS } from '../../../src/platform/core/domain/settings/index.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// The hermetic upstream each depth scenario runs behind — the same facts the
// all-Null e2e will hand these activities: an intake that recorded R1/R2 and
// classified no mapped area, and a design that derived D1 and registered
// RISK-1 — a design always runs, at either depth.
//
// The TRIAGE half is not hardcoded: it is produced by running the registered
// design-triage contract's own canned payload through its own `toOutput`.
// That is the point — if the triage's canned verdict and the design's canned
// answer to it ever drift apart, this suite is where it shows, rather than in
// an e2e minutes later.
async function hermetic(scenario: ContractScenario): Promise<GateContextInput> {
  const base: GateContextInput = {
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    changeRequestId: 'cr-1',
    activityRecordId: 'record-1',
    persister: getArtifactPersister(),
    priorOutputs: {
      request_intake: {
        submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }], areas: [] },
      },
    },
    // Told, never sniffed: planning triage refuses to infer this.
    phaseId: null,
    planPhaseId: null,
    stepParameters: { designWasSkipped: false },
  };
  // Built in order, because each upstream feeds the next: the design's gate
  // context is assembled from the triage's output, and the critic's from the
  // design's. Chaining them here is what keeps the canned payloads honest
  // about each other.
  const withTriage = await upstreamFor('design_triage', scenario, base);
  const withDesign = await upstreamFor('solution_architect', scenario, withTriage);
  // The detailed design (mvp-rework 07): built from the high-level design above, as its own
  // reviewers and the planner read it.
  return await upstreamFor('detailed_design', scenario, withDesign);
}

// What the named contract would have persisted at this depth, folded into the
// prior outputs the way the gatherer surfaces it.
async function upstreamFor(
  activityType: string,
  scenario: ContractScenario,
  base: GateContextInput,
): Promise<GateContextInput> {
  const contract = contracts.find((c) => c.activityType === activityType);
  if (contract?.scenarios.includes(scenario) !== true) return base;
  const gateCtx = await contract.buildGateContext(base);
  const output = contract.toOutput(contract.nullPayload(scenario, gateCtx), gateCtx);
  return {
    ...base,
    priorOutputs: { ...base.priorOutputs, [activityType]: unwrapPriorOutput(output) },
  };
}

let contracts: StructuredContract[];

beforeEach(() => {
  resetStructuredContracts();
  registerActivityContracts();
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
  registerCoChangeIndex(new FakeCoChangeIndex());
  // A contract may rehydrate its crash-proof draft while assembling the gate
  // context, so the record it reads has to exist — with no draft on it, which
  // is the honest "nothing has been submitted yet".
  const store = createInMemoryStore();
  store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'conformance',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  // The CR every hermetic gate context names. Nothing pinned on it, so the
  // derived assurance rule decides — which is what the canned payloads assume.
  store.changeRequests.set('cr-1', { id: 'cr-1', title: 'CR' } as never);
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerAssurancePinResolver(new FakeAssurancePinResolver(store));
  contracts = listStructuredContracts();
});

afterEach(() => {
  resetArtifactPersister();
  resetAssurancePinResolver();
  resetCoChangeIndex();
  resetDecisionMemory();
  resetDocumentCatalog();
  resetStructuredContracts();
});

// The prompts the headless agents actually run, bind-mounted into the api
// container at PROMPT_ROOT — the repo copy IS the deployed copy.
const PROMPT_DIR = fileURLToPath(new URL('../../../../../_docs/prompts/', import.meta.url));

it('registers at least one contract, or this suite proves nothing', () => {
  expect(contracts.length).toBeGreaterThan(0);
});

describe('every registered contract', () => {
  it('names its submit tool in allowedTools, by wire name', () => {
    for (const contract of contracts) {
      const wire = toolWireName(contract.serverName, contract.submitTool);
      expect(contract.allowedTools, contract.id).toContain(wire);
    }
  });

  it('builds a tool server that actually offers the submit tool', () => {
    for (const contract of contracts) {
      const config = contract.buildTools({
        worktreePath: '/nonexistent/worktree',
        crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
        activityRecordId: 'record-1',
        changeRequestId: 'cr-1',
        phaseId: null,
        planPhaseId: null,
        persister: getArtifactPersister(),
        priorOutputs: {},
      });
      expect(config.sessionTools.serverName, contract.id).toBe(contract.serverName);
      expect(
        config.sessionTools.tools.map((tool) => tool.name),
        contract.id,
      ).toContain(contract.submitTool);
    }
  });

  // `cr:timing` counts a rejected submission by matching the wire name in
  // `agent_turns.tool_calls`, and it cannot import the roster (that boots env
  // validation, which a standalone script does not do). So it carries a
  // literal list, and this is what keeps it equal to the registry: a new
  // contract whose submit tool is missing here reads as zero retries, which is
  // the healthy value — the failure would look like good news.
  // The retired contracts' tools ride along, so a past CR's runs of them still count.
  it('is counted by cr:timing — its submit wire name is in SUBMIT_TOOL_WIRE_NAMES', () => {
    const registered = contracts
      .map((c) => toolWireName(c.serverName, c.submitTool))
      .toSorted((a, b) => a.localeCompare(b));
    expect(
      SUBMIT_TOOL_WIRE_NAMES.filter(
        (name) => !RETIRED_SUBMIT_TOOL_WIRE_NAMES.includes(name),
      ).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(registered);
    for (const retired of RETIRED_SUBMIT_TOOL_WIRE_NAMES) expect(registered).not.toContain(retired);
  });

  it('declares at least one depth scenario', () => {
    for (const contract of contracts) {
      expect(contract.scenarios.length, contract.id).toBeGreaterThan(0);
    }
  });

  // Read-only is the default and it is DECLARED, not sniffed: a contract that
  // writes says `writesWorktree: true`, and gets checked for the opposite
  // property rather than skipped. Removing the declaration from a writing
  // contract fails here; adding it to an analysis one fails here too, because
  // an analysis has no write tools to find.
  it('writes files only where the contract says it does', () => {
    for (const contract of contracts) {
      const surface = builtInTools(contract.allowedTools);
      if (contract.writesWorktree === true) {
        expect(surface, contract.id).toContain('Write');
        expect(surface, contract.id).toContain('Edit');
        continue;
      }
      expect(contract.disallowedTools, contract.id).toContain('Write');
      expect(contract.disallowedTools, contract.id).toContain('Edit');
      expect(surface, contract.id).not.toContain('Write');
      expect(surface, contract.id).not.toContain('Edit');
    }
  });

  it('has at least one contract of each posture, or the branch above proves nothing', () => {
    expect(contracts.some((c) => c.writesWorktree === true)).toBe(true);
    expect(contracts.some((c) => c.writesWorktree !== true)).toBe(true);
  });

  // The failure this catches happened: `design_review_l1` shipped with a
  // prompt that still asked for a fenced json block, so the model wrote prose,
  // never called the submit tool, and every run of the step failed with
  // "finished without calling submit_design_review". The tool surface was
  // perfect; the instructions were from the previous contract. A prompt is
  // part of the contract, and this is where that is enforced.
  it('has a prompt that asks for its submit tool, not a fenced json block', () => {
    // Every activity type the contract backs, not just the first: a review
    // level is its own prompt against the SAME contract, and a stub prompt
    // left behind on one of them is exactly the failure this catches.
    for (const contract of contracts) {
      for (const activityType of [contract.activityType, ...(contract.alsoServes ?? [])]) {
        assertPromptFor(contract, activityType);
      }
    }
  });
});

function assertPromptFor(
  contract: Pick<StructuredContract, 'id' | 'submitTool'>,
  activityType: string,
): void {
  const file = path.join(PROMPT_DIR, `${activityType}.md`);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant prompt path
  expect(existsSync(file), `${activityType}: no prompt at ${file}`).toBe(true);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant prompt path
  const prompt = readFileSync(file, 'utf8');
  expect(prompt, `${activityType}: prompt never names ${contract.submitTool}`).toContain(
    contract.submitTool,
  );
  expect(
    /final message must end with a single fenced/i.test(prompt),
    `${activityType}: prompt still demands a fenced json block — prose is discarded`,
  ).toBe(false);
  expect(
    /^Stub prompt/im.test(prompt),
    `${activityType}: still the stub prompt — a live activity with a placeholder prompt runs and delivers nothing`,
  ).toBe(false);
  // A contract with a NON-terminal tool has to teach it too: the submit tool
  // is discoverable from the schema, but a tool the model is meant to call
  // WHILE working is only ever used if the prompt says to
  // (`plan-phases-and-steps.md` Phase 3). The developer's `report_step` is
  // the case this exists for — the submit gate refuses without it.
  for (const tool of NON_TERMINAL_TOOLS[contract.id] ?? []) {
    expect(prompt, `${activityType}: prompt never names ${tool}`).toContain(tool);
  }
}

// Contract id → the non-submit tools its prompt must name.
const NON_TERMINAL_TOOLS: Record<string, string[]> = {
  'developer@1': ['report_step'],
  'solution_design@1': ['record_design_decision'],
};

describe('canned payloads (conventions L)', () => {
  it('parse their own schema, pass their own gate, and render inside the CR', async () => {
    for (const contract of contracts) {
      for (const scenario of contract.scenarios) {
        const label = `${contract.id}/${scenario}`;
        const gateCtx = await contract.buildGateContext(await hermetic(scenario));
        const canned = contract.nullPayload(scenario, gateCtx);

        const parsed = contract.schema.safeParse(canned);
        expect(parsed.success, `${label} schema`).toBe(true);
        if (!parsed.success) continue;

        // A fake that skips the gate is the defect this line exists to catch.
        expect(contract.gate(parsed.data, gateCtx), `${label} gate`).toBeNull();

        const artifacts = contract.render(
          parsed.data,
          { crNumber: 1, crSlug: 'cr', crTitle: 'CR', degraded: false, today: '2026-08-24' },
          gateCtx,
        );
        expect(artifacts.length, `${label} artifacts`).toBeGreaterThan(0);
        for (const artifact of artifacts) {
          // Two legitimate homes: this CR's own document set, and the shared
          // cross-CR decision store. Anything else is a renderer writing
          // outside the tree it owns.
          expect(artifact.relativePath, label).toMatch(
            /^(_rogo\/change-requests\/CR-1-cr\/|_rogo\/decisions\/)/,
          );
          expect(artifact.content.length, label).toBeGreaterThan(0);
          expectSectionsListed(label, artifact);
        }

        const output = contract.toOutput(parsed.data, gateCtx);
        expect(output.shape, label).toBe('structured');
        expect(output.contractId, label).toBe(contract.id);
        expect(output.summary.length, label).toBeGreaterThan(0);
      }
    }
  });
});

// The review protocol in a second round (design-review-convergence 8.3): a canned doer and a canned
// reviewer pass their own gate there — the whole judgement (`judgeGate`: the contract's gate, the
// ledger, the protocol rule), as the engine runs it — carrying no thread reply or close: nothing
// owes one since the review threads went (obligation-list-review-and-scoped-revision 5.4).
describe('canned payloads in round 2 of a cycling gate (design-review-convergence 8.3)', () => {
  it('has a doer and a reviewer with the protocol, or this suite proves nothing', () => {
    expect(protocolContracts().some((c) => c.reviewProtocol?.side === 'doer')).toBe(true);
    expect(protocolContracts().some((c) => c.reviewProtocol?.side === 'reviewer')).toBe(true);
  });

  it('a canned doer and reviewer pass the gate in round 2 with no replies and no closes', async () => {
    for (const contract of protocolContracts()) {
      for (const scenario of contract.scenarios) {
        const label = `${contract.id}/${scenario}`;
        const { canned, gateCtx } = await cannedInRound(contract, scenario, {
          submittedBy: 'agent',
          run: { activityType: contract.activityType, memberKey: null },
          round: 2,
        });
        expect(canned, label).not.toHaveProperty('replies');
        expect(canned, label).not.toHaveProperty('closes');
        expect(judgeGate(contract, canned, gateCtx), `${label} gate`).toBeNull();
      }
    }
  });
});

function protocolContracts(): StructuredContract[] {
  return contracts.filter((c) => c.reviewProtocol !== undefined);
}

async function cannedInRound(
  contract: StructuredContract,
  scenario: ContractScenario,
  reviewProtocol: ReviewProtocolGateContext,
): Promise<{ canned: unknown; gateCtx: unknown }> {
  const built = await contract.buildGateContext({
    ...(await hermetic(scenario)),
    reviewProtocol,
  });
  const canned = contract.nullPayload(scenario, built);
  const gateCtx = (await contract.prepareGate?.(canned, built)) ?? built;
  return { canned, gateCtx };
}

// A contract that takes a change request's frozen settings (`forSettings`, settings-registry
// 5.1 / 5.2a) is held to the same promises at every value a setting allows: at each change-request
// setting's min and max, the canned payloads pass the per-run schema and gate, and the output
// section the prompt carries renders in both modes. A setting the contract does not read leaves it
// as registered, which these assertions hold too.
describe('canned payloads at every frozen setting bound (settings-registry 5.1 / 5.2a)', () => {
  const bounds = SETTINGS.filter((s) => s.effect === 'change_request').flatMap((s) =>
    [s.min, s.max].flatMap((value) => (value === undefined ? [] : [{ key: s.key, value }])),
  );

  it('has a contract that takes settings and a bound to try, or this suite proves nothing', () => {
    expect(contracts.some((c) => c.forSettings !== undefined)).toBe(true);
    expect(bounds.length).toBeGreaterThan(0);
  });

  // Heavy by design: every contract that takes settings × every bound × every scenario, each
  // through its gate context. Under coverage instrumentation on a loaded box it outran the 20 s
  // default, so it carries its own timeout.
  it('pass the per-run schema and gate, and the per-run output section renders', async () => {
    for (const registered of contracts) {
      if (registered.forSettings === undefined) continue;
      for (const { key, value } of bounds) {
        const contract = registered.forSettings({ [key]: value });
        for (const scenario of contract.scenarios) {
          const label = `${contract.id}/${scenario} at ${key} = ${String(value)}`;
          const gateCtx = await contract.buildGateContext(await hermetic(scenario));
          const parsed = contract.schema.safeParse(contract.nullPayload(scenario, gateCtx));
          expect(parsed.success, `${label} schema`).toBe(true);
          if (!parsed.success) continue;
          expect(contract.gate(parsed.data, gateCtx), `${label} gate`).toBeNull();
        }
        for (const mode of ['tool', 'file'] as const) {
          const section = outputSchemaSection(contract, mode);
          const json = /```json\n([\s\S]*?)\n```/.exec(section)?.[1];
          expect(json, `${contract.id} ${mode} at ${key} = ${String(value)}`).toBeDefined();
          expect(() => JSON.parse(json ?? '') as unknown).not.toThrow();
        }
      }
    }
  }, 120_000);
});

// ── Golden payloads: realistic model-length prose ──────────────────────────
//
// The suite above walks every contract's canned payload through its own gate
// and never once caught an over-tight length cap — because canned payloads are
// TOY-LENGTH by construction ('real work needed', 'ship it'). That is the
// blind spot (contract-submit-retry-loops Phase 2): a cap the models overran
// in essentially every observed run sailed through here, and the only place it
// showed up was as a rejected submission and another model round-trip on the
// rig, invisible in the verdict.
//
// So: take each canned payload and rewrite every PROSE field at the length a
// model actually writes. If the schema then refuses it, the cap is too tight
// for a real answer, and the failure names the field and its cap.
//
// Prose is identified by FIELD NAME, not by cap size. A `maxLength` threshold
// would sweep in ids, file paths and labels — which are legitimately short —
// and the resulting failures would be noise. These are the names the model
// fills with sentences.
const PROSE_FIELDS = new Set([
  'answer',
  'comment',
  'condition',
  'description',
  'detail',
  'finding',
  'goal',
  'impact',
  'note',
  'problem',
  'rationale',
  'reason',
  'restated',
  'summary',
  'why',
]);

// What a model actually writes into a field asking for "one or two sentences".
// Not a worst case — a TYPICAL one. The evidence behind this plan is a run
// where 200- and 300-character caps were overrun repeatedly, so a cap that
// cannot hold this is a cap the pipeline will pay round-trips for.
const REALISTIC_PROSE_LENGTH = 400;

function realisticProse(): string {
  const sentence =
    'The stored shape changes here, so old rows and the readers that predate the ' +
    'field both still exist and both have to keep working. ';
  return sentence
    .repeat(Math.ceil(REALISTIC_PROSE_LENGTH / sentence.length))
    .slice(0, REALISTIC_PROSE_LENGTH)
    .trim();
}

// Not prose, though its fields share the names: the high-level design
// (_plans/high-level-design/plan.md) is one page of one-line text by design —
// a view's `why` is the single line under its title, capped at 120 on purpose.
// A sentence-length answer there is what the cap exists to refuse, not a cap
// too tight for a real answer. Left exactly as canned.
const ONE_LINE_SUBTREES = new Set(['highLevel']);

// Rewrite every prose field in place, at any depth. Non-prose fields are left
// exactly as the contract canned them, so ids the gate cross-checks still
// match and the payload stays coherent — only its LENGTHS change.
function withRealisticProse(value: unknown, keyIsProse = false): unknown {
  if (typeof value === 'string') return keyIsProse ? realisticProse() : value;
  if (Array.isArray(value)) return value.map((item) => withRealisticProse(item, keyIsProse));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        ONE_LINE_SUBTREES.has(key) ? item : withRealisticProse(item, PROSE_FIELDS.has(key)),
      ]),
    );
  }
  return value;
}

describe('golden payloads (realistic model-length prose)', () => {
  it('every prose field holds a real answer, not a toy one', async () => {
    for (const contract of contracts) {
      for (const scenario of contract.scenarios) {
        const label = `${contract.id}/${scenario}`;
        const gateCtx = await contract.buildGateContext(await hermetic(scenario));
        const golden = withRealisticProse(contract.nullPayload(scenario, gateCtx));

        const parsed = contract.schema.safeParse(golden);
        const tooTight = parsed.success
          ? []
          : parsed.error.issues
              .filter((issue) => issue.code === 'too_big' || issue.code === 'custom')
              .map((issue) => `${issue.path.join('.')} — ${issue.message}`);
        expect(
          tooTight,
          `${label}: a ${String(REALISTIC_PROSE_LENGTH)}-character answer does not fit. ` +
            `Raise the cap, or the model pays a round-trip every time it writes one.`,
        ).toEqual([]);
      }
    }
  });
});

// The structured steps the CR pipeline runs, in order: the intake child
// first, then every activity row and every gate's producer + validators.
function pipelineActivityTypes(): string[] {
  const types: string[] = ['request_intake'];
  for (const row of CR_STEPS) {
    if (row.kind === 'activity') types.push(row.activityType);
    if (row.kind === 'gate_cycle') {
      // Every validator the gate can reach at any level — the declared list,
      // or the union across levels when the gate selects by one.
      const byLevel = row.config.validators_by_level;
      types.push(
        row.config.producer_activity_type,
        ...(row.config.validator_activity_types ?? []),
        ...(byLevel === undefined ? [] : [...byLevel['1'], ...byLevel['2'], ...byLevel['3']]),
      );
    }
  }
  return types.filter((type) => contracts.some((c) => c.activityType === type));
}

function seedRecord(store: ReturnType<typeof createInMemoryStore>, id: string): void {
  store.activityRecords.set(id, {
    id,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'conformance',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

// ── One engine, every host (architecture-review Phase 12) ───────────────────
//
// The property: for every structured step of the CR pipeline, in pipeline
// order, `runActivity(spec, null host)` and `runActivity(spec, finalize host)`
// leave the SAME persisted record and write the SAME documents. Each step's
// canned output feeds the next, so the chain is the hermetic all-Null pipeline
// the e2e runs — asserted here on the record, in a real (empty) worktree,
// without a database.
describe('one engine, every host', () => {
  let worktree: string;
  beforeEach(() => {
    worktree = mkdtempSync(`${tmpdir()}/rogo-conformance-`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir this test created
    writeFileSync(`${worktree}/README.md`, '# fixture\n');
    registerPriorOutputReader(new FakePriorOutputReader());
  });
  afterEach(() => {
    resetPriorOutputReader();
    rmSync(worktree, { recursive: true, force: true });
  });

  it('is exercised by at least three pipeline steps', () => {
    expect(pipelineActivityTypes().length).toBeGreaterThanOrEqual(3);
  });

  for (const scenario of ['minimal', 'full'] as const) {
    it(`null host ≡ finalize host for every step of the CR pipeline (${scenario})`, async () => {
      const priorOutputs: Record<string, Record<string, unknown>> = {};
      for (const activityType of pipelineActivityTypes()) {
        const contract = contracts.find((c) => c.activityType === activityType);
        if (contract?.scenarios.includes(scenario) !== true) continue;
        const role = activityTypeDefinition(activityType)?.role;
        if (role === undefined) throw new Error(`${activityType}: no activity definition`);
        const spec = { contract, activityRole: role };
        const label = `${contract.id}/${scenario}`;

        const context = (recordId: string): EngineRunContext => ({
          activityRecordId: recordId,
          changeRequestId: 'cr-1',
          phaseId: null,
          planPhaseId: null,
          activityType,
          crNumber: 1,
          crSlug: 'cr',
          crTitle: 'CR',
          worktreePath: worktree,
          crDocsDir: `${worktree}/_rogo/change-requests/CR-1-cr`,
          stepKey: 'step/cycle-1',
          priorOutputs: { ...priorOutputs },
          stepParameters: { designWasSkipped: false, cycle: 1 },
          documents: null,
          today: '2026-09-02',
          agentId: 'agent-null',
        });

        // Run 1 — the null host, on its own store.
        const storeA = createInMemoryStore();
        seedRecord(storeA, 'rec-a');
        const persisterA = new FakeArtifactPersister(storeA);
        const engineA = createEngine({
          ...specRunTools(),
          persister: persisterA,
          comments: new TestStepComments(storeA),
          audit: new FakeAuditEmitter(),
        });
        const viaNull = await engineA.runActivity(spec, createNullHost(scenario), context('rec-a'));
        expect(viaNull.delivered ? 'ok' : viaNull.message, `${label} null host`).toBe('ok');
        if (!viaNull.delivered) return;

        // Run 2 — the finalize host handed the very payload the null host
        // produced, on a fresh store.
        const storeB = createInMemoryStore();
        seedRecord(storeB, 'rec-b');
        const persisterB = new FakeArtifactPersister(storeB);
        const engineB = createEngine({
          ...specRunTools(),
          persister: persisterB,
          comments: new TestStepComments(storeB),
          audit: new FakeAuditEmitter(),
        });
        const viaFinalize = await engineB.runActivity(
          spec,
          createFinalizeHost(viaNull.output.payload),
          context('rec-b'),
        );
        expect(viaFinalize.delivered ? 'ok' : viaFinalize.message, `${label} finalize host`).toBe(
          'ok',
        );

        // The same record, but for the id of the record each run wrote — the one part that names
        // it (a level record's `identity.recordId`, doer-reviewer 2.6).
        const outputB = storeB.activityRecords.get('rec-b')?.outputData ?? {};
        const outputA = storeA.activityRecords.get('rec-a')?.outputData ?? {};
        expect(recordIdOf(outputB), label).toBe(recordIdOf(outputA) === null ? null : 'rec-b');
        if (viaFinalize.delivered)
          expect(recordIdOf(viaFinalize.output), label).toBe(recordIdOf(outputB));
        expect(sansRecordId(viaFinalize), label).toEqual(sansRecordId(viaNull));
        expect(sansRecordId(outputB), label).toEqual(sansRecordId(outputA));
        expect(
          persisterB.writtenArtifacts.map((w) => w.artifact),
          label,
        ).toEqual(persisterA.writtenArtifacts.map((w) => w.artifact));

        // Feed the next step exactly as the gatherer would.
        Object.assign(priorOutputs, { [activityType]: unwrapPriorOutput(viaNull.output) });
      }
    });
  }
});

// The record id a level record's identity names; null for a record that names none (a step output).
function recordIdOf(output: unknown): string | null {
  const identity = (output as { identity?: { recordId?: unknown } } | null)?.identity;
  return typeof identity?.recordId === 'string' ? identity.recordId : null;
}

// A run's outcome, or a record, with the record id its identity names left out: what two runs of
// the same payload on two records share.
function sansRecordId<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, item: unknown) =>
      key === 'identity' && typeof item === 'object' && item !== null
        ? { ...item, recordId: undefined }
        : item,
    ),
  ) as T;
}

// ── Baseline: accepted by today's submission diagnostic (model-step-tools 0.1) ──────────────
//
// The dry run `cr_try_submit` and, from model-step-tools 3.1, `check_submission` call is
// `evaluateSubmission` in `dry_run` mode, plus the consolidator's disposition rule. Pinned here
// before that extraction: every contract's canned payload, each doer's canned revise envelope and
// each consolidator's canned disposition are accepted by it. An expectation changes only in the
// step of model-step-tools.md that says it changes it.
describe('baseline: accepted by the submission diagnostic (model-step-tools 0.1)', () => {
  it('every canned payload is accepted by evaluateSubmission in dry_run mode', async () => {
    let judged = 0;
    for (const contract of contracts) {
      for (const scenario of contract.scenarios) {
        const label = `${contract.id}/${scenario}`;
        const gateCtx = await contract.buildGateContext(await hermetic(scenario));
        const verdict = await evaluateSubmission(
          contract,
          gateCtx,
          contract.nullPayload(scenario, gateCtx),
          { mode: 'dry_run' },
        );
        expect(verdict.kind === 'gate' ? verdict.refusal.reason : verdict.kind, label).toBe(
          'accepted',
        );
        judged += 1;
      }
    }
    expect(judged).toBeGreaterThanOrEqual(contracts.length);
  });

  it("every doer's canned revise envelope is accepted against its base", async () => {
    let judged = 0;
    for (const registered of contracts) {
      if (registered.forSettings === undefined) continue;
      const contract = registered.forSettings(null, { revise: true });
      if (contract.revise === undefined || contract.nullRevise === undefined) continue;
      for (const scenario of contract.scenarios) {
        const label = `${contract.id}/${scenario} revise`;
        const input = await hermetic(scenario);
        const whole = await registered.buildGateContext(input);
        const canned = registered.nullPayload(scenario, whole);
        const basePayload = (registered.storedSchema ?? registered.schema).parse(canned);
        const gateCtx = await contract.buildGateContext({
          ...input,
          revise: {
            baseRecordId: 'record-base',
            baseDigest: payloadDigest(basePayload),
            basePayload,
            failedList: [
              {
                source: 'reviewer',
                reviewer: 'reviewer',
                producer: contract.activityType,
                obligationId: 'rule.baseline#1',
                ledgerDigest: null,
                deliveryRecordId: 'record-base',
                reason: 'The baseline review disputed one obligation.',
                toHold: 'Hold the obligation.',
                anchor: null,
                findingId: 'c1',
              } as never,
            ],
          },
        });
        const envelope = contract.nullRevise(scenario, gateCtx) ?? canned;
        const verdict = await evaluateSubmission(contract, gateCtx, envelope, { mode: 'dry_run' });
        expect(verdict.kind === 'gate' ? verdict.refusal.reason : verdict.kind, label).toBe(
          'accepted',
        );
        judged += 1;
      }
    }
    expect(judged, 'no doer has a revise variant, or this proves nothing').toBeGreaterThan(0);
  });

  it("every consolidator's canned disposition accounts for two canned members", async () => {
    let judged = 0;
    for (const contract of contracts) {
      if (contract.consolidate === undefined) continue;
      for (const scenario of contract.scenarios) {
        const label = `${contract.id}/${scenario} consolidator`;
        const gateCtx = await contract.buildGateContext(await hermetic(scenario));
        const canned = contract.nullPayload(scenario, gateCtx);
        const output = contract.toOutput(canned, gateCtx) as unknown as Record<string, unknown>;
        const consolidation = consolidationOf(contract, {
          role: 'consolidator',
          members: [cannedMember('a', output), cannedMember('b', output)],
        });
        if (consolidation === undefined) throw new Error(`${label}: no consolidation`);
        const verdict = await evaluateSubmission(contract, gateCtx, canned, { mode: 'dry_run' });
        if (verdict.kind !== 'accepted') throw new Error(`${label}: canned payload refused`);
        const rejected =
          readReviewerVerdictOrNull(contract.toOutput(verdict.payload, verdict.context)) ===
          'rejected';
        const disposition = parseDisposition(cannedDisposition(consolidation, rejected));
        expect(disposition.success, label).toBe(true);
        if (!disposition.success) continue;
        expect(
          dispositionFindings(
            consolidation,
            { payload: verdict.payload, rejected },
            disposition.data,
          ),
          label,
        ).toEqual([]);
        judged += 1;
      }
    }
    expect(judged, 'no contract consolidates, or this proves nothing').toBeGreaterThan(0);
  });
});

// model-step-tools 2.4: the documents lint's list of a design document's sections holds every
// section its renderer writes.
function expectSectionsListed(
  label: string,
  artifact: { relativePath: string; content: string },
): void {
  const listed = renderedSectionsOf(
    artifact.relativePath.replace(/^_rogo\/change-requests\/CR-1-cr\//u, ''),
  );
  if (listed === null) return;
  for (const heading of headings(artifact.content, { levels: [2] }))
    expect(listed, `${label} ${artifact.relativePath}`).toContain(heading.text);
}

// A panel member that delivered `outputData`.
function cannedMember(key: string, outputData: Record<string, unknown>): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: key,
    family: key,
    ranOnFamily: key,
    recordId: `record-${key}`,
    stepKey: `step-${key}`,
    outputData,
  };
}

// A reviewer's decision as its stored output says it; null for a doer's output.
function readReviewerVerdictOrNull(output: unknown): string | null {
  try {
    return readReviewerVerdict(output as never).decision;
  } catch {
    return null;
  }
}
