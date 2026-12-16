// The analysis kind's seams (_plans/tech-debt-from-retros/top-improvements-tool.md, 2.1–2.3): the
// code a kind reads as a descriptor (Rogo's source alone plans no checkout and is handed
// read-only); context tool sets mounted beside the record tools, listed in `allowedTools` and
// named in the tools line, an unregistered one refused at registration; the kind's own check run
// in the gate and in `check_answer` on the facts its `prepareCheck` read.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  FeatureHeadlessRunInput,
  FeatureHeadlessRuns,
} from '../../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import {
  createNullHost,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { AnalysisContextTools } from '../../../src/run-insights/core/run-analysis/kinds/context-tools.js';
import {
  type AnalysisGateContext,
  analysisContractOf,
  CHECK_ANSWER,
} from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { defaultAnalysisKinds } from '../../../src/run-insights/core/run-analysis/kinds/index.js';
import {
  type AnalysisKind,
  AnalysisKindRegistry,
  citationSchema,
  ROGO_CODE,
  TARGET_CODE,
} from '../../../src/run-insights/core/run-analysis/kinds/kind.js';
import { checkoutPlansOf } from '../../../src/run-insights/core/run-analysis/model/checkout-plans.js';
import {
  ModelAnalyst,
  toolsLine,
} from '../../../src/run-insights/core/run-analysis/model/model-analyst.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { RECORD_TOOLS_SERVER } from '../../../src/run-insights/core/run-analysis/model/record-tools.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import type {
  CheckoutPlan,
  RunCheckouts,
} from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { readOnlyToolContext } from '../../_helpers/session-tool-context.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const logger = pino({ level: 'silent' });
const noop = (): void => {
  // an audit emitter and an event stream nothing here reads
};

const shape = {
  answer: z.string().min(1),
  refs: z.array(z.string()),
  citations: z.array(citationSchema),
};
const schema = z.object(shape).strict();
type Payload = z.infer<typeof schema>;

const payload = (refs: string[]): Payload => ({ answer: 'x', refs, citations: [] });

// A kind of the test's: reads Rogo's source only, mounts the `work` set, and checks each ref it
// names against the refs its `prepareCheck` found open.
function testKind(
  over: Partial<AnalysisKind<Payload, Set<string>>> = {},
  withCheck = true,
): AnalysisKind<Payload, Set<string>> {
  const own: Pick<AnalysisKind<Payload, Set<string>>, 'prepareCheck' | 'check'> = {
    prepareCheck: (answer) =>
      Promise.resolve(new Set(answer.refs.filter((ref) => ref.startsWith('open-')))),
    check: (answer, open) =>
      open === undefined
        ? []
        : answer.refs
            .filter((ref) => !open.has(ref))
            .map((ref) => ({ code: 'ref_not_open', reason: `${ref} is not open` })),
  };
  return {
    id: 'seam_test@1',
    title: 'A seam test',
    instructions: 'Answer.',
    schema,
    shape,
    tools: ['run_overview'],
    code: ROGO_CODE,
    contextTools: ['work'],
    ...(withCheck && own),
    answerOf: (answer) => ({ text: answer.answer, answer: {}, citations: answer.citations }),
    nullPayload: () => ({ answer: 'null', refs: [], citations: [] }),
    ...over,
  };
}

// The test kind with no check of its own and no context tools.
function plainKind(): AnalysisKind<Payload> {
  return testKind({ contextTools: [] }, false);
}

function workSet(): AnalysisContextTools {
  return new AnalysisContextTools().register('work', {
    tools: ['open_work'],
    build: () => [
      {
        name: 'open_work',
        description: 'Open work.',
        inputSchema: {},
        handler: () => Promise.resolve({ items: [] }),
      },
    ],
  });
}

type Contract = ReturnType<typeof analysisContractOf<Payload>>;
type ToolsInput = Parameters<Contract['buildTools']>[0];

// The gate context the submit judges `answer` with: the contract's prepareGate, run.
async function judged(
  contract: Contract,
  answer: Payload,
  base: AnalysisGateContext,
): Promise<AnalysisGateContext> {
  if (contract.prepareGate === undefined) throw new Error('the contract has no prepareGate');
  return contract.prepareGate(answer, base);
}

interface DryRun {
  ok: boolean;
  findings?: unknown[];
  notChecked?: string;
  says: string;
}

// `check_answer` called on `answer`.
async function dryRun(contract: Contract, input: ToolsInput, answer: Payload): Promise<DryRun> {
  const { sessionTools } = contract.buildTools(input);
  const check = sessionTools.tools.find((t) => t.name === CHECK_ANSWER);
  if (check === undefined) throw new Error('no check_answer');
  return (await check.handler(answer, readOnlyToolContext())) as DryRun;
}

// A queued analysis of the test kind over one record.
function queued(analyses: InMemoryAnalysisStore, recordId: string) {
  return analyses.create({
    id: crypto.randomUUID(),
    asker: { kind: 'operator', sub: 'op' },
    customerId: CUSTOMER,
    changeRequestId: null,
    conversationId: null,
    scopeRequest: { recordIds: [recordId] },
    recordIds: [recordId],
    analyst: 'model',
    checks: null,
    kind: 'seam_test@1',
    question: 'q',
    state: 'queued',
  });
}

const checkouts = (prepared: CheckoutPlan[][]): RunCheckouts => ({
  prepare: (analysisId, plans) => {
    prepared.push([...plans]);
    return Promise.resolve({ root: `/tmp/run-analysis/${analysisId}`, dirs: [] });
  },
  release: () => Promise.resolve(),
  lookOnlyCopy: () => ({
    open: () => Promise.reject(new Error('no copy here')),
    changes: () => Promise.reject(new Error('no copy here')),
    remove: () => Promise.resolve(),
  }),
  files: () => Promise.resolve(new Set(['src/a.ts'])),
  diff: () => Promise.resolve(''),
  sweep: () => Promise.resolve([]),
});

function nullRuns(opened: FeatureHeadlessRunInput[]): FeatureHeadlessRuns {
  return {
    open: (input) => {
      opened.push(input);
      return Promise.resolve({
        host: createNullHost('minimal'),
        usage: () => null,
        finish: () => Promise.resolve(),
      });
    },
  };
}

describe('the analysis seams', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let recordId: string;
  let prepared: CheckoutPlan[][];

  beforeEach(async () => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    prepared = [];
    ({ recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: 'repo-1',
      base: 'b0',
      attempts: [{ id: 'a1', activityType: 'developer', headAtStart: 'b0', deliveredSha: 'd1' }],
    }));
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings: analyses,
      analyses,
      checkouts: checkouts([]),
      files: () => Promise.resolve(new Set(['src/a.ts'])),
    });
  });

  afterEach(() => {
    resetRunAnalysisReads();
  });

  const gateInput = (analysisId: string) => ({
    owner: {
      kind: 'feature' as const,
      feature: 'run-analysis',
      id: analysisId,
      customerId: CUSTOMER,
    },
    workspace: { cwd: '/tmp', readOnlyDirs: [] },
    mergeDraft: () => Promise.resolve(),
    readDraft: () => Promise.resolve(null),
    priorOutputs: {},
    stepParameters: {
      analysisId,
      asker: { kind: 'person', sub: 'p', customerId: CUSTOMER },
      recordIds: [recordId],
      question: 'q',
    },
  });

  function analyst(rogoSource: string | null, opened: FeatureHeadlessRunInput[]): ModelAnalyst {
    return new ModelAnalyst({
      analyses,
      findings: analyses,
      reads: {
        reader: records,
        catalog: records,
        findings: analyses,
        analyses,
        checkouts: checkouts(prepared),
        files: () => Promise.resolve(null),
      },
      checkouts: checkouts(prepared),
      kinds: new AnalysisKindRegistry(workSet()).register(testKind()),
      featureRuns: () => nullRuns(opened),
      agentFor: () => Promise.resolve('agent-null'),
      engine: () => ({
        ...specRunTools(),
        persister: {} as never,
        comments: {} as never,
        audit: { emit: noop },
      }),
      rogoSource,
      logger,
    });
  }

  describe('the code descriptor', () => {
    it("plans a target checkout only where the kind reads the target, never Rogo's source", async () => {
      const record = await records.record(recordId);
      if (record === null) throw new Error('fixture record missing');
      expect(await checkoutPlansOf(records, ROGO_CODE, record)).toEqual([]);
      const target = await checkoutPlansOf(records, TARGET_CODE, record);
      expect(target).toHaveLength(1);
      expect(target[0]).toMatchObject({ repositoryId: 'repo-1', name: 'target', head: 'b0' });
    });

    it("hands Rogo's running source read-only and says there is no target checkout", async () => {
      const opened: FeatureHeadlessRunInput[] = [];
      const withSource = await queued(analyses, recordId);
      await analyst('/srv/rogo', opened).run(withSource.id);
      expect(prepared.at(-1)).toEqual([]);
      expect(opened.at(-1)?.workspace.readOnlyDirs).toEqual(['/srv/rogo']);
      expect(opened.at(-1)?.systemPrompt).toContain(
        "the code you read is Rogo's own source, the running build",
      );
      expect(opened.at(-1)?.systemPrompt).toContain('context tools (open_work)');

      const withoutSource = await queued(analyses, recordId);
      await analyst(null, opened).run(withoutSource.id);
      expect(opened.at(-1)?.workspace.readOnlyDirs).toEqual([]);
      expect(opened.at(-1)?.systemPrompt).toContain('there is no code to read');
    });
  });

  describe('context tools', () => {
    it('mounts a set beside the record tools, lists it in allowedTools and names it', () => {
      const contract = analysisContractOf(testKind(), workSet());
      expect(contract.allowedTools).toContain(toolWireName(RECORD_TOOLS_SERVER, 'open_work'));
      expect(contract.allowedTools).toContain('Read');
      const { sessionTools } = contract.buildTools(gateInput('an-1'));
      expect(sessionTools.tools.map((t) => t.name)).toEqual([
        'run_overview',
        'open_work',
        CHECK_ANSWER,
        'submit_analysis',
      ]);
      expect(toolsLine(testKind(), workSet().toolNames(['work']))).toContain(
        'through its context tools (open_work)',
      );
    });

    it('refuses a kind that mounts a set no one registered, at registration', () => {
      expect(() => new AnalysisKindRegistry().register(testKind())).toThrow(
        /context tools that are not registered: work/,
      );
      expect(() => defaultAnalysisKinds().register(plainKind())).not.toThrow();
    });

    it('refuses a set that builds a tool it did not declare', () => {
      const sneaky = new AnalysisContextTools().register('work', {
        tools: ['open_work'],
        build: () => [
          {
            name: 'write_work',
            description: 'x',
            inputSchema: {},
            handler: () => Promise.resolve(null),
          },
        ],
      });
      expect(() =>
        sneaky.build(['work'], {
          analysisId: 'an',
          asker: { kind: 'operator', sub: 'op' },
          recordIds: [],
        }),
      ).toThrow(/does not declare: write_work/);
    });
  });

  describe("the kind's own check", () => {
    it('refuses in the gate on the facts prepareCheck read, and passes what holds', async () => {
      const contract = analysisContractOf(testKind(), workSet());
      const base = await contract.buildGateContext(gateInput('an-2'));
      expect(base).toMatchObject({ analysisId: 'an-2', recordIds: [recordId] });
      const bad = payload(['open-1', 'closed-2']);
      const ctx = await judged(contract, bad, base);
      expect(contract.gate(bad, ctx)).toBe('closed-2 is not open');
      expect(contract.gateFindings?.(bad, ctx)).toEqual([
        { code: 'ref_not_open', reason: 'closed-2 is not open' },
      ]);
      const good = payload(['open-1']);
      expect(contract.gate(good, await judged(contract, good, base))).toBeNull();
    });

    it('refuses in check_answer on the same facts, and says why', async () => {
      const contract = analysisContractOf(testKind(), workSet());
      const refused = await dryRun(contract, gateInput('an-3'), payload(['closed-1']));
      expect(refused.ok).toBe(false);
      expect(refused.findings).toEqual([{ code: 'ref_not_open', reason: 'closed-1 is not open' }]);
      expect(refused.says).toMatch(/1 problem with the answer/);
      expect((await dryRun(contract, gateInput('an-3'), payload(['open-1']))).ok).toBe(true);
    });

    it('a prepareCheck that throws leaves the check "not checked", never a refusal', async () => {
      const kind = testKind({ prepareCheck: () => Promise.reject(new Error('reader down')) });
      const contract = analysisContractOf(kind, workSet());
      const base = await contract.buildGateContext(gateInput('an-4'));
      const bad = payload(['closed-1']);
      // The submit: the engine logs a prepareGate that throws and judges the context unextended.
      await expect(judged(contract, bad, base)).rejects.toThrow('reader down');
      expect(contract.gate(bad, base)).toBeNull();
      // The dry run does the same, and says what it could not read.
      const dry = await dryRun(contract, gateInput('an-4'), bad);
      expect(dry.ok).toBe(true);
      expect(dry.notChecked).toMatch(/could not be read: reader down/);
    });

    it('a kind with no check has no prepareGate and judges citations only', () => {
      expect('prepareGate' in analysisContractOf(plainKind())).toBe(false);
    });
  });
});
