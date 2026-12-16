// The per-run contract (_plans/settings-registry/settings-registry.md 5.1 / 5.2a; design
// `research/5-per-run-contract-design.md` E): a change request whose frozen settings hold a cap
// other than the default submits against that cap — the prompt's schema section, the advertised
// tool, the submit gate and the submit tool's own re-parse — while every reader of stored data
// keeps its fixed ceiling (decision 5). Table-driven over both contracts that take a setting, each
// at a frozen value N different from its default.
//
// What a default run looks like is pinned elsewhere and must not move:
// settings-registry-contract-baseline.spec.ts (its sections and published caps); the default caps'
// submit bounds and the stored readers' ceilings are held here.

/* eslint-disable security/detect-non-literal-fs-filename -- tmp paths built here */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  CR_REVIEW_STORED_CEILING,
  PLAN_STEP_DOES_CEILING,
  planFileSchema,
  planFileStepSchema,
  RELEASE_PLAN_SUBMIT_CAPS,
  resolveTicketBodySchema,
  SPLIT_REASON_KINDS,
  SUBMIT_REVIEW_GATE_CAPS,
  type SubmitRejection,
  storedReleasePlanSchema,
  storedReviewSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { type ZodType, z } from 'zod';
import * as z4mini from 'zod/v4-mini';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { structuredSpec } from '../../../src/change-requests/core/deliverables/index.js';
import { CrStorePlanFileStore } from '../../../src/change-requests/core/deliverables/plan-file-store.js';
import {
  registerActivityCatalog,
  resetActivityCatalog,
} from '../../../src/change-requests/core/ports/ActivityCatalog.port.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerAssurancePinResolver,
  resetAssurancePinResolver,
} from '../../../src/change-requests/core/ports/AssurancePinResolver.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import { finalizeContractOutput } from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import {
  registerCrRunTools,
  resetCrRunTools,
} from '../../../src/change-requests/core/run-tools/registry.js';
import { withRecheckScope } from '../../../src/change-requests/core/structured-contract/for-run.js';
import type {
  ContractToolsInput,
  GateContextInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  contractForRun,
  gateSubmit,
  getStructuredContract,
  outputSchemaSection,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import {
  registerDocumentCatalog,
  resetDocumentCatalog,
} from '../../../src/governance/core/ports/DocumentCatalog.port.js';
import { runToolTable } from '../../../src/infrastructure/run-tools.js';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../src/platform/core/domain/settings/frozen.js';
import { MAX_DOES_ENTRIES } from '../../../src/platform/core/domain/settings/planning.js';
import {
  RECHECK_SCOPE,
  SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
  SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
} from '../../../src/platform/core/domain/settings/review-and-ship.js';
import type { Setting } from '../../../src/platform/core/domain/settings/setting.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityCatalog } from '../../../src/shared/core/ports/__fakes__/FakeActivityCatalog.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAssurancePinResolver } from '../../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentCatalog } from '../../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { FakeProducedDocumentRepository } from '../../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// ── Payloads ─────────────────────────────────────────────────────────────────

function entries(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `Action ${String(i + 1)}.`);
}

// The smallest release plan the submit schema and the gate (with no triage upstream) accept, its
// one step's `does` holding `n` entries.
function releasePlanWith(n: number) {
  return {
    summary: ['Add the operation.'],
    phases: [
      {
        id: 'P1',
        title: 'Add the operation',
        delivers: ['The operation, end to end.'],
        // A phase that names code names its test (06's `phase_without_test`).
        files: [
          { path: 'src/op.ts', status: 'new' as const },
          { path: 'src/op.spec.ts', status: 'new' as const },
        ],
        after: [],
        beyondCode: [],
        satisfies: ['R1'],
        steps: [
          {
            id: 'S1',
            title: 'Add the operation',
            does: entries(n),
            files: ['src/op.ts', 'src/op.spec.ts'],
            doneMeans: ['The operation returns the documented result.'],
            after: [],
          },
        ],
      },
    ],
    documentConformance: [],
  };
}

// An approving final review whose one `comments` entry is `n` characters long.
function reviewWithComments(n: number) {
  return { decision: 'approved', comments: ['x'.repeat(n)], issues: [], upstreamConformance: [] };
}

// A rejecting final review whose one issue's one `description` entry is `n` characters long.
function reviewWithDescription(n: number) {
  return {
    decision: 'rejected',
    comments: ['Merge blocked.'],
    issues: [{ id: 'i1', severity: 'blocker', description: ['x'.repeat(n)], files: ['src/a.ts'] }],
    upstreamConformance: [],
  };
}

// ── The table ────────────────────────────────────────────────────────────────

interface IssueAt {
  code: string;
  path: string;
}

interface CapCase {
  contract: string;
  setting: Setting<'integer'>;
  // The default instance's cap — what the registered contract submits against.
  defaultCap: number;
  // The frozen value under test, inside the setting's bounds and different from its default.
  n: number;
  // Where the cap sits in the JSON schema (the section, both modes, and the published tool).
  pointer: string;
  keyword: 'maxItems' | 'maxLength';
  payloadWith: (n: number) => Record<string, unknown>;
  // What the gate records for `n + 1`, `kind: 'schema'`.
  refused: (n: number) => IssueAt[];
}

const CASES: CapCase[] = [
  {
    contract: 'release_plan@1',
    setting: MAX_DOES_ENTRIES,
    defaultCap: RELEASE_PLAN_SUBMIT_CAPS.maxDoesEntries,
    n: 6,
    pointer: '/properties/phases/items/properties/steps/items/properties/does',
    keyword: 'maxItems',
    payloadWith: releasePlanWith,
    refused: () => [{ code: 'too_big', path: 'phases.0.steps.0.does' }],
  },
  {
    contract: 'cr_review@1',
    setting: SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
    defaultCap: SUBMIT_REVIEW_GATE_CAPS.comments,
    n: 6000,
    pointer: '/properties/comments/items',
    keyword: 'maxLength',
    payloadWith: reviewWithComments,
    // Over at the entry, and at the field's total (the gate's refinement).
    refused: () => [
      { code: 'too_big', path: 'comments.0' },
      { code: 'custom', path: 'comments' },
    ],
  },
  {
    contract: 'cr_review@1',
    setting: SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
    defaultCap: SUBMIT_REVIEW_GATE_CAPS.description,
    n: 3000,
    pointer: '/properties/issues/items/properties/description/items',
    keyword: 'maxLength',
    payloadWith: reviewWithDescription,
    refused: () => [
      { code: 'too_big', path: 'issues.0.description.0' },
      { code: 'custom', path: 'issues.0.description' },
    ],
  },
];

// ── Harness ──────────────────────────────────────────────────────────────────

const CR_ID = 'cr-1';
const RECORD_ID = 'record-1';

let store: InMemoryStore;
let persister: FakeArtifactPersister;

function seedRecord(activityType: string): void {
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType,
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

beforeEach(() => {
  registerCrRunTools(runToolTable());
  resetStructuredContracts();
  registerActivityContracts();
  store = createInMemoryStore();
  seedRecord('conformance');
  persister = new FakeArtifactPersister(store);
  registerArtifactPersister(persister);
  registerDecisionMemory(new FakeDecisionMemory());
  registerDocumentCatalog(new FakeDocumentCatalog());
});

afterEach(() => {
  resetCrRunTools();
  resetArtifactPersister();
  resetDecisionMemory();
  resetDocumentCatalog();
  resetStructuredContracts();
});

const frozenAt = (setting: Setting, value: unknown): FrozenSettings => ({ [setting.key]: value });

function perRun(c: CapCase, value: unknown = c.n): StructuredContract {
  const registered = getStructuredContract(c.contract);
  if (registered.forSettings === undefined) throw new Error(`${c.contract} takes no setting`);
  return registered.forSettings(frozenAt(c.setting, value));
}

function toolsInput(): ContractToolsInput {
  return {
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    activityRecordId: RECORD_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    planPhaseId: null,
    persister,
    priorOutputs: {},
  };
}

function gateInput(): GateContextInput {
  return { ...toolsInput(), stepParameters: {} };
}

function submitToolOf(contract: StructuredContract) {
  const config = contract.buildTools(toolsInput());
  const tool = config.sessionTools.tools.find((t) => t.name === contract.submitTool);
  if (tool === undefined) throw new Error(`${contract.id} builds no ${contract.submitTool}`);
  return { tool, state: config.state };
}

const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    // Nothing here reads the events.
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
};

// The JSON schema the section prints between its ```json fences.
function sectionSchema(section: string): unknown {
  const match = /```json\n([\s\S]*?)\n```/.exec(section);
  if (match?.[1] === undefined) throw new Error('no json block in the section');
  return JSON.parse(match[1]) as unknown;
}

// RFC 6901 pointer, enough of it for property names without `/` or `~`.
function at(node: unknown, pointer: string): Record<string, unknown> {
  let current: unknown = node;
  for (const part of pointer.split('/').slice(1)) {
    if (current === null || typeof current !== 'object') {
      throw new Error(`${pointer}: nothing at ${part}`);
    }
    current = Reflect.get(current, part) as unknown;
  }
  if (current === null || typeof current !== 'object') throw new Error(`${pointer}: not a node`);
  return current as Record<string, unknown>;
}

function issuesOf(schema: ZodType, value: unknown) {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => ({ code: i.code, path: i.path }));
}

// ── 1–3: the prompt section, the published tool, the gate ───────────────────

for (const c of CASES) {
  describe(`${c.contract} frozen at ${c.setting.key} = ${String(c.n)} (default ${String(c.defaultCap)})`, () => {
    for (const mode of ['tool', 'file'] as const) {
      it(`the output-schema section, ${mode} mode, states ${c.keyword} ${String(c.n)}`, () => {
        const node = at(sectionSchema(outputSchemaSection(perRun(c), mode)), c.pointer);
        expect(node[c.keyword]).toBe(c.n);
      });
    }

    it(`the per-run submit tool publishes ${c.keyword} ${String(c.n)}`, () => {
      const { tool } = submitToolOf(perRun(c));
      const published = z4mini.toJSONSchema(z.object(tool.inputSchema), {
        target: 'draft-7',
        io: 'input',
      });
      expect(at(published, c.pointer)[c.keyword]).toBe(c.n);
    });

    it(`the submit gate accepts ${String(c.n)} and refuses ${String(c.n + 1)} as a schema rejection`, async () => {
      const contract = perRun(c);
      const { tool, state } = submitToolOf(contract);
      const gateCtx = await contract.buildGateContext(gateInput());
      const rejections: SubmitRejection[] = [];
      const gated = gateSubmit(tool, contract, gateCtx, (rejection) => {
        rejections.push(rejection);
        return Promise.resolve();
      });

      await expect(gated.handler(c.payloadWith(c.n + 1), TOOL_CTX)).rejects.toThrow();
      const refused = c.refused(c.n);
      expect(rejections).toEqual([
        { kind: 'schema', issues: refused, codes: [...new Set(refused.map((i) => i.code))] },
      ]);

      await expect(gated.handler(c.payloadWith(c.n), TOOL_CTX)).resolves.toEqual({
        submitted: true,
      });
      expect(rejections).toHaveLength(1);
      expect(state.submitted()).toBeDefined();
    });

    it(`the submit tool's own re-parse accepts ${String(c.n)}; the default tool's would throw`, async () => {
      await expect(
        submitToolOf(perRun(c)).tool.handler(c.payloadWith(c.n), TOOL_CTX),
      ).resolves.toEqual({ submitted: true });
      const registered = getStructuredContract(c.contract);
      await expect(
        submitToolOf(registered).tool.handler(c.payloadWith(c.n), TOOL_CTX),
      ).rejects.toThrow(/input invalid/);
    });
  });
}

// ── 4: an N-entry plan renders and reads back ───────────────────────────────

const RENDER_CTX = {
  crNumber: 1,
  crSlug: 'x',
  crTitle: 'CR',
  degraded: false,
  today: '2026-10-11',
};

const releasePlanCase = CASES[0];
if (releasePlanCase === undefined) throw new Error('the table starts with the release plan');

describe('an N-entry plan (does = 6) renders and reads back through the store PlanFileStore', () => {
  it('renders plan.yaml with 6 entries, which planFileSchema and the store read back', async () => {
    const contract = perRun(releasePlanCase);
    const payload = contract.schema.parse(releasePlanWith(6));
    const gateCtx = await contract.buildGateContext(gateInput());
    const [planYaml] = contract.render(payload, RENDER_CTX, gateCtx);
    if (planYaml === undefined) throw new Error('no plan.yaml rendered');
    const plan = planFileSchema.parse(parseYaml(planYaml.content));
    expect(plan.phases[0]?.steps[0]?.does).toHaveLength(6);

    // The plan through the CR store (one-cr-store 9.2): written there first, read back from it.
    const documents = new FakeProducedDocumentRepository(createInMemoryStore());
    const planStore = new CrStorePlanFileStore(
      () => documents,
      () => ({
        write: async (input) => {
          await documents.save(input.changeRequestId, null, input.path, input.content, 'caps');
        },
      }),
    );
    const crDocsDir = '/worktree/_rogo/change-requests/CR-1-x';
    await planStore.write('/worktree', crDocsDir, plan, 'cr-caps');
    const back = await planStore.read('/worktree', crDocsDir, 'cr-caps');
    expect(back?.phases[0]?.steps[0]?.does).toEqual(entries(6));
  });
});

// ── 5: the prompt states the cap per 1.4b ───────────────────────────────────

describe('the release planner prompt states the cap through the schema (1.4b)', () => {
  const prompt = fileURLToPath(
    new URL('../../../../../_docs/prompts/release_planner.md', import.meta.url),
  );

  it('names no number on the `does` line and points at `maxItems`', async () => {
    const text = await readFile(prompt, 'utf8');
    const doesLine = text.split('\n').find((line) => line.includes('(`does`)'));
    expect(doesLine).toBeDefined();
    expect(doesLine).not.toMatch(/1-3 sentences/);
    expect(doesLine).not.toMatch(/\d/);
    expect(doesLine).toContain('maxItems');
  });
});

// 06 (built in 08's sub-step 5): the planner prompt's "Phases" section names every reason a plan
// may split for — the schema's closed list — and leaves the small-phase count to the gate's
// refusal, which names it.
describe('the planner prompt states the phase rules (06)', () => {
  const prompt = fileURLToPath(
    new URL('../../../../../_docs/prompts/release_planner.md', import.meta.url),
  );

  it('names every splitReason kind the schema allows', async () => {
    const text = await readFile(prompt, 'utf8');
    expect(text).toContain('## Phases');
    for (const kind of SPLIT_REASON_KINDS) expect(text).toContain(`\`${kind}\``);
  });

  it('writes no file count on the "Small phases" line', async () => {
    const text = await readFile(prompt, 'utf8');
    const small = text.split('\n').find((line) => line.includes('**Small phases.**'));
    expect(small).toBeDefined();
    expect(small).not.toMatch(/\d/);
  });
});

// ── 6: lowering the cap after a plan exists ─────────────────────────────────

describe('lowering the cap after a plan exists (does: 6 stored, frozen 3)', () => {
  it('every stored reader still reads the 6-entry plan, and it re-renders', async () => {
    const lowered = perRun(releasePlanCase, 3);
    const stored = storedReleasePlanSchema.parse(releasePlanWith(6));
    // The lowered run submits against 3…
    expect(lowered.schema.safeParse(releasePlanWith(4)).success).toBe(false);
    // …and still reads what was stored at 6.
    expect(lowered.storedSchema?.safeParse(releasePlanWith(6)).success).toBe(true);
    expect(
      getStructuredContract('release_plan@1').storedSchema?.safeParse(releasePlanWith(6)).success,
    ).toBe(true);

    const gateCtx = await lowered.buildGateContext(gateInput());
    const [planYaml] = lowered.render(stored, RENDER_CTX, gateCtx);
    if (planYaml === undefined) throw new Error('no plan.yaml rendered');
    const plan = planFileSchema.parse(parseYaml(planYaml.content));
    expect(plan.phases[0]?.steps[0]?.does).toHaveLength(6);

    // The committed result.json of a person's step.
    const verdict = structuredSpec('release_plan@1').validate(JSON.stringify(releasePlanWith(6)));
    expect(verdict.ok).toBe(true);
  });
});

// ── 7: declared maximum ≤ every stored ceiling ──────────────────────────────

interface StoredReader {
  reader: string;
  setting: Setting<'integer'>;
  schema: () => ZodType | undefined;
  valueWith: (n: number) => unknown;
}

function planFileStepWith(n: number) {
  return {
    id: 'S1',
    title: 'Add the operation',
    does: entries(n),
    files: ['src/op.ts'],
    doneMeans: ['The operation returns the documented result.'],
    after: [],
    status: 'pending',
  };
}

function planFileWith(n: number) {
  return {
    version: 1,
    cr: 'CR-1',
    summary: 'Add the operation.',
    status: 'planned',
    phases: [
      {
        id: 'P1',
        title: 'Add the operation',
        status: 'pending',
        satisfies: ['R1'],
        files: ['src/op.ts'],
        beyondCode: [],
        steps: [planFileStepWith(n)],
      },
    ],
  };
}

const STORED_READERS: StoredReader[] = [
  {
    reader: 'planFileStepSchema',
    setting: MAX_DOES_ENTRIES,
    schema: () => planFileStepSchema,
    valueWith: planFileStepWith,
  },
  {
    reader: 'planFileSchema',
    setting: MAX_DOES_ENTRIES,
    schema: () => planFileSchema,
    valueWith: planFileWith,
  },
  {
    reader: 'storedReleasePlanSchema',
    setting: MAX_DOES_ENTRIES,
    schema: () => storedReleasePlanSchema,
    valueWith: releasePlanWith,
  },
  {
    reader: 'release_plan@1.storedSchema',
    setting: MAX_DOES_ENTRIES,
    schema: () => getStructuredContract('release_plan@1').storedSchema,
    valueWith: releasePlanWith,
  },
  {
    reader: 'storedReviewSchema, comments',
    setting: SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
    schema: () => storedReviewSchema,
    valueWith: reviewWithComments,
  },
  {
    reader: 'storedReviewSchema, issue description',
    setting: SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
    schema: () => storedReviewSchema,
    valueWith: reviewWithDescription,
  },
  {
    reader: 'cr_review@1.storedSchema, comments',
    setting: SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
    schema: () => getStructuredContract('cr_review@1').storedSchema,
    valueWith: reviewWithComments,
  },
  {
    reader: 'cr_review@1.storedSchema, issue description',
    setting: SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
    schema: () => getStructuredContract('cr_review@1').storedSchema,
    valueWith: reviewWithDescription,
  },
];

describe("a setting's declared maximum is no higher than any stored ceiling (decision 5)", () => {
  it('the ceilings are the package constants', () => {
    expect(MAX_DOES_ENTRIES.storedCeiling).toBe(PLAN_STEP_DOES_CEILING);
    expect(SUBMIT_REVIEW_GATE_CAPS_COMMENTS.storedCeiling).toBe(CR_REVIEW_STORED_CEILING);
    expect(SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION.storedCeiling).toBe(CR_REVIEW_STORED_CEILING);
  });

  for (const r of STORED_READERS) {
    it(`${r.reader}: accepts ${r.setting.key}'s max and its stored ceiling, refuses one above`, () => {
      const { max, storedCeiling } = r.setting;
      if (max === undefined || storedCeiling === undefined) {
        throw new Error(`${r.setting.key} declares no max or no stored ceiling`);
      }
      const schema = r.schema();
      if (schema === undefined) throw new Error(`${r.reader} is not there`);
      expect(max).toBeLessThanOrEqual(storedCeiling);
      expect(issuesOf(schema, r.valueWith(max))).toEqual([]);
      expect(issuesOf(schema, r.valueWith(storedCeiling))).toEqual([]);
      expect(issuesOf(schema, r.valueWith(storedCeiling + 1))).not.toEqual([]);
    });
  }

  for (const c of CASES) {
    it(`${c.setting.key}'s default is the cap the registered ${c.contract} submits against`, () => {
      const registered = getStructuredContract(c.contract);
      expect(c.setting.default).toBe(c.defaultCap);
      expect(issuesOf(registered.schema, c.payloadWith(c.defaultCap))).toEqual([]);
      expect(issuesOf(registered.schema, c.payloadWith(c.defaultCap + 1))).not.toEqual([]);
    });
  }
});

// ── 8: contractForRun / forSettings ─────────────────────────────────────────

describe('contractForRun and forSettings', () => {
  for (const c of CASES) {
    describe(`${c.contract} (${c.setting.key})`, () => {
      it('a change request with no frozen values, or the defaults, runs the registered object', async () => {
        const registered = getStructuredContract(c.contract);
        // A reviewer re-checks `failed` by default (verified-review-cycle 5.6): the registered
        // object marked for it, built once — any other contract, the registered object itself.
        const atDefaults = withRecheckScope(registered, null);
        expect(await contractForRun(c.contract, CR_ID, () => Promise.resolve(null))).toBe(
          atDefaults,
        );
        expect(
          await contractForRun(c.contract, CR_ID, () =>
            Promise.resolve(frozenAt(c.setting, c.defaultCap)),
          ),
        ).toBe(atDefaults);
      });

      it('another value builds a new object, once, and leaves the registry alone', async () => {
        const registered = getStructuredContract(c.contract);
        const registeredSchema = registered.schema;
        const read = vi.fn((_id: string) => Promise.resolve(frozenAt(c.setting, c.n)));
        const built = await contractForRun(c.contract, CR_ID, read);
        expect(read).toHaveBeenCalledWith(CR_ID);
        expect(built).not.toBe(registered);
        expect(built.id).toBe(registered.id);
        // What reads stored data, renders or judges comes through as registered.
        for (const key of ['storedSchema', 'render', 'gate', 'toOutput', 'nullPayload'] as const) {
          expect(Reflect.get(built, key), key).toBe(Reflect.get(registered, key));
        }
        // Memoised: the same value is the same object.
        expect(await contractForRun(c.contract, CR_ID, read)).toBe(built);
        // The registered contract is untouched.
        expect(getStructuredContract(c.contract)).toBe(registered);
        expect(registered.schema).toBe(registeredSchema);
        expect(registered.schema.safeParse(c.payloadWith(c.n)).success).toBe(false);
        expect(built.schema.safeParse(c.payloadWith(c.n)).success).toBe(true);
      });

      it('a stored value the declaration refuses reads the default — out of bounds, wrong type', () => {
        const registered = getStructuredContract(c.contract);
        const { max } = c.setting;
        if (max === undefined) throw new Error('no max');
        expect(perRun(c, max + 1)).toBe(registered);
        expect(perRun(c, String(c.n))).toBe(registered);
        expect(registered.forSettings?.({ 'some.other.key': c.n })).toBe(registered);
      });
    });
  }

  it('a value stored under a former key resolves per frozenValue (1.9)', () => {
    const renamed = { ...MAX_DOES_ENTRIES, formerly: ['planning.step.oldDoes'] };
    expect(frozenValue({ 'planning.step.oldDoes': 6 }, renamed)).toBe(6);
    // The current key wins over a former one.
    expect(frozenValue({ [MAX_DOES_ENTRIES.key]: 5, 'planning.step.oldDoes': 6 }, renamed)).toBe(5);
  });

  // A reviewer (`attestsObligations`) takes `review-and-ship.recheckScope` since
  // obligation-list-review-and-scoped-revision 4.3, so a contract that takes no setting is one with
  // neither `forSettings` nor that capability.
  it('a contract without forSettings never calls the reader', async () => {
    const read = vi.fn(() => Promise.reject(new Error('the port is not wired')));
    const contract = await contractForRun('design_triage@1', CR_ID, read);
    expect(contract).toBe(getStructuredContract('design_triage@1'));
    expect(read).not.toHaveBeenCalled();
  });

  it('a reviewer reads the frozen settings for its re-check scope, the registered one at all', async () => {
    const read = vi.fn(() => Promise.resolve({ [RECHECK_SCOPE.key]: 'all' }));
    const contract = await contractForRun('design_review@1', CR_ID, read);
    expect(contract).toBe(getStructuredContract('design_review@1'));
    expect(read).toHaveBeenCalledOnce();
    // Nothing frozen: the default, `failed` (verified-review-cycle 5.6).
    const unfrozen = await contractForRun('design_review@1', CR_ID, () => Promise.resolve(null));
    expect(unfrozen.recheckScope).toBe('failed');
  });
});

// ── 9: cr_review, the person's path ─────────────────────────────────────────

// A person's rejection of the merge, `n` characters long, as the contract turns it into a payload.
function rejection(n: number) {
  return getStructuredContract('cr_review@1').humanPayload?.({
    outcome: 'rejected',
    comments: 'x'.repeat(n),
  });
}

// The merge-gate ticket a person resolved.
function ticket(): InteractiveTicketRow {
  return {
    id: 'ticket-1',
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'cr_reviewer',
    activityRecordId: RECORD_ID,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'x',
    repositoryId: 'repo-1',
    worktreePath: '/nonexistent/worktree',
    branch: 'feature/cr-1-x',
    promptSeed: null,
    priorComments: [],
    stepKey: 'final-review/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}

describe("cr_review@1, a person's verdict (5.2a)", () => {
  // The merge-gate ticket's resolve route takes a verdict text up to 20_000 characters
  // (`interactive-ticket.ts`), the same as the stored review's ceiling, so a rejection the route
  // takes always reads back.
  it('the resolve route takes a verdict text of 20_000 characters', () => {
    expect(
      resolveTicketBodySchema.safeParse({ outcome: 'rejected', comments: 'x'.repeat(20_000) })
        .success,
    ).toBe(true);
  });

  it('rejections of 2001 and 20 000 characters pass storedReviewSchema; 20 001 is refused', () => {
    expect(issuesOf(storedReviewSchema, rejection(2001))).toEqual([]);
    expect(issuesOf(storedReviewSchema, rejection(20_000))).toEqual([]);
    // Over at both fields the text lands in: each entry, then each total (the gate's refinement).
    expect(issuesOf(storedReviewSchema, rejection(20_001))).toEqual([
      { code: 'too_big', path: ['comments', 0] },
      { code: 'too_big', path: ['issues', 0, 'description', 0] },
      { code: 'custom', path: ['comments'] },
      { code: 'custom', path: ['issues', 0, 'description'] },
    ]);
  });

  describe('finalized through the engine with the finalize host', () => {
    beforeEach(() => {
      seedRecord('cr_reviewer');
      registerActivityRecordRepository(new FakeActivityRecordRepository(store));
      registerStepCommentService(new TestStepComments(store));
      registerAuditEmitter(new FakeAuditEmitter());
      registerActivityCatalog(new FakeActivityCatalog(store));
      registerChangeRequestService(new FakeChangeRequestService(store));
      registerPriorOutputReader(new FakePriorOutputReader());
      registerAssurancePinResolver(new FakeAssurancePinResolver(store));
      store.activities.set('cr_reviewer', {
        activityType: 'cr_reviewer',
        displayName: 'Final review',
        description: null,
        mode: 'interactive',
        role: 'reviewer',
        outputShape: 'structured',
        contextRequirements: [] as unknown as Record<string, unknown>,
        structuredContract: 'cr_review@1',
        promptTemplatePath: null,
        sortOrder: 1,
        isActive: true,
        createdAt: new Date(),
      });
      store.changeRequests.set(CR_ID, { id: CR_ID, title: 'CR' } as never);
    });

    afterEach(() => {
      resetActivityRecordRepository();
      resetStepCommentService();
      resetAuditEmitter();
      resetActivityCatalog();
      resetChangeRequestService();
      resetPriorOutputReader();
      resetAssurancePinResolver();
    });

    it('delivers a 2001-character rejection', async () => {
      const output = await finalizeContractOutput(ticket(), rejection(2001));
      expect(output?.contractId).toBe('cr_review@1');
      const payload = output?.payload as { decision: string; comments: string[] };
      expect(payload.decision).toBe('rejected');
      expect(payload.comments[0]).toHaveLength(2001);
    });
  });
});
