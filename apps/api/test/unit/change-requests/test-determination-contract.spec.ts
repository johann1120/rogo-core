/* eslint-disable security/detect-non-literal-fs-filename -- paths are under this spec's temp dir */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SubmitTestDeterminationInput } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { testDeterminationContract } from '../../../src/change-requests/core/activities/test-determination/contract.js';
import type { TestDeterminationGateContext } from '../../../src/change-requests/core/activities/test-determination/gate.js';
import { getPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { collectPriorOutputForRun } from '../../../src/change-requests/core/review-protocol/engine-ports.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/contract.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import type { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const EXISTING = 'src/invoices.spec.ts';
const TITLE = 'records a payment against an invoice';

const DESIGN = {
  shape: 'structured',
  contractId: 'solution_design@1',
  payload: {
    components: [
      { key: 'invoices', satisfies: ['R1', 'D1'] },
      { key: 'ledger', satisfies: ['R2'] },
    ],
    derivedRequirements: [{ id: 'D1' }],
  },
};
const DETAIL = { shape: 'structured', contractId: 'detailed_design@1', payload: { files: [] } };
const INTAKE = {
  shape: 'structured',
  contractId: 'request_intake@1',
  payload: { requirements: [{ id: 'R1' }, { id: 'R2' }, { id: 'R3' }] },
};

let root: string;

function input(priorOutputs: GateContextInput['priorOutputs']): GateContextInput {
  return {
    worktreePath: root,
    crDocsDir: path.join(root, '_rogo/change-requests/CR-1-cr'),
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs,
    stepParameters: {},
  };
}

async function prepared(
  payload: SubmitTestDeterminationInput,
  priorOutputs: GateContextInput['priorOutputs'],
): Promise<TestDeterminationGateContext> {
  const ctx = await testDeterminationContract.buildGateContext(input(priorOutputs));
  return (await testDeterminationContract.prepareGate?.(payload, ctx)) ?? ctx;
}

const UPSTREAM = { request_intake: INTAKE, solution_architect: DESIGN, detailed_design: DETAIL };

function reuse(title: string): SubmitTestDeterminationInput {
  return {
    summary: ['The existing invoice test shows every required result.'],
    cases: [
      {
        id: 'T1',
        requirementIds: ['R1', 'R2', 'D1'],
        action: 'reuse',
        spec: EXISTING,
        title,
        expected: 'The payment is recorded and the ledger balances.',
      },
    ],
  };
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'test-determination-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(
    path.join(root, EXISTING),
    `import { it } from 'vitest';\n\nit('${TITLE}', () => {});\n`,
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('test_determination@1', () => {
  it('requires the ids the accepted design’s components satisfy, and knows intake’s and the design’s own', async () => {
    const ctx = await testDeterminationContract.buildGateContext(input(UPSTREAM));
    expect(ctx.requirementIds).toEqual(['R1', 'D1', 'R2']);
    expect(ctx.knownRequirementIds).toEqual(['R1', 'R2', 'R3', 'D1']);
    expect(ctx.previous).toBeNull();
  });

  it('refuses to decide when an accepted design is missing', async () => {
    const ctx = await prepared(reuse(TITLE), {
      request_intake: INTAKE,
      solution_architect: DESIGN,
    });
    expect(ctx.requirementIds).toBeNull();
    expect(testDeterminationContract.gate(reuse(TITLE), ctx)).toMatch(/could not be read/);
  });

  it('accepts a decision with no new test when the test it reuses is in the repository under that title', async () => {
    const payload = reuse(TITLE);
    expect(testDeterminationContract.gate(payload, await prepared(payload, UPSTREAM))).toBeNull();
  });

  it('refuses a reused test the repository does not hold under that title', async () => {
    const payload = reuse('records a refund');
    const reason = testDeterminationContract.gate(payload, await prepared(payload, UPSTREAM));
    expect(reason).toContain('records a refund');
    expect(reason).toContain(EXISTING);
  });

  it('hands the previous accepted decision to the next one', async () => {
    const previous = reuse(TITLE);
    const ctx = await testDeterminationContract.buildGateContext(
      input({
        ...UPSTREAM,
        test_determination: {
          shape: 'structured',
          contractId: 'test_determination@1',
          payload: previous,
        },
      }),
    );
    expect(ctx.previous).toEqual(previous);
  });

  it('delivers the decision whole, with the spec files it adds or strengthens beside it', async () => {
    const payload: SubmitTestDeterminationInput = {
      summary: ['One new test, one strengthened.'],
      cases: [
        {
          id: 'T1',
          requirementIds: ['R1', 'D1'],
          action: 'strengthen',
          spec: EXISTING,
          title: TITLE,
          expected: 'The payment is recorded.',
          assertion: 'The invoice shows the remaining balance.',
        },
        {
          id: 'T2',
          requirementIds: ['R2'],
          action: 'add',
          spec: 'src/ledger.spec.ts',
          title: 'balances the ledger after a payment',
          expected: 'Debits equal credits.',
          failure: 'A payment that posts one side only would pass.',
        },
      ],
    };
    const ctx = await prepared(payload, UPSTREAM);
    expect(testDeterminationContract.gate(payload, ctx)).toBeNull();
    const output = testDeterminationContract.toOutput(payload, ctx);
    expect(output).toMatchObject({
      shape: 'structured',
      contractId: 'test_determination@1',
      summary: 'Test decision: 1 new test(s), 1 strengthened, 0 already shown',
    });
    expect(JSON.stringify(output)).toContain('"path":"src/ledger.spec.ts","status":"new"');
    expect(JSON.stringify(output)).toContain(`"path":"${EXISTING}","status":"existing"`);
  });

  it('is read-only: its run may submit, read and search, never write or run', () => {
    expect(testDeterminationContract.allowedTools).toEqual([
      'mcp__rogo_test_determination__submit_test_determination',
      'Read',
      'Grep',
      'Glob',
    ]);
    for (const tool of ['Bash', 'Write', 'Edit']) {
      expect(testDeterminationContract.disallowedTools).toContain(tool);
    }
  });
});

describe('a decision made again starts from the previous accepted one', () => {
  const CR = 'cr-previous-decision';
  const own = (activityTypeDefinition('test_determination')?.contextRequirements ?? []).find(
    (requirement) =>
      requirement.kind === 'prior_output' && requirement.activity_type === 'test_determination',
  );

  beforeEach(() => {
    buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function collected(): Promise<Record<string, Record<string, unknown>>> {
    if (own?.kind !== 'prior_output') throw new Error('the activity reads no decision of its own');
    const into: Record<string, Record<string, unknown>> = {};
    await collectPriorOutputForRun(
      into,
      { activity_type: 'test_determination', required: own.required === true },
      'test_determination',
      CR,
    );
    return into;
  }

  it('the first decision is shown none, and is not refused for it', async () => {
    expect(own).toMatchObject({ required: false });
    expect(await collected()).toEqual({});
  });

  it('a later one is shown the accepted decision, which its gate context holds as `previous`', async () => {
    const accepted = {
      shape: 'structured',
      contractId: 'test_determination@1',
      payload: reuse(TITLE),
    };
    (getPriorOutputReader() as FakePriorOutputReader).set(CR, 'test_determination', accepted);
    const priorOutputs = await collected();
    expect(priorOutputs).toMatchObject({ test_determination: { payload: reuse(TITLE) } });
    const ctx = await testDeterminationContract.buildGateContext(
      input({ ...UPSTREAM, ...priorOutputs }),
    );
    expect(ctx.previous).toEqual(reuse(TITLE));
  });
});
