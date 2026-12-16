// C31 (plan-review-on-the-shared-doer-reviewer-base 2.5): a step's committed `result.json` is the
// BARE SUBMISSION. Every committed-file reader reads a bare payload, and — as a defensive measure
// — a delivery-shaped file (the record: `shape`/`contractId`/`identity`, `forWorkflow`,
// `delivered`, … around a `payload`) as the payload it carries. The writer (`resultFilesFor`)
// writes the stored payload and nothing around it: nothing writes the delivery into git.
//
// The scribe (`deliverHumanVerdict`) and finalize (`finalizeContractOutput`) have their own specs
// beside this one: `deliver-verdict-bare-submission.spec.ts`, `contract-finalize-delivery-shaped.spec.ts`.

/* eslint-disable security/detect-non-literal-fs-filename -- a scratch corpus folder the test made */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DesignInput } from '../../../scripts/review-bench/check.js';
import { crAtDelivery } from '../../../scripts/review-bench/checks/cr-at-delivery.js';
import { type CorpusDesign, readDelivered } from '../../../scripts/review-bench/corpus.js';
import type { RepoHistory } from '../../../scripts/review-bench/worktrees.js';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { nullDesignTriagePayload } from '../../../src/change-requests/core/activities/design-triage/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  bareSubmission,
  evaluateDeliverable,
  getDeliverableSpec,
  isDeliveryShaped,
  RESULT_JSON,
  resultFilesFor,
  type StepFolder,
} from '../../../src/change-requests/core/deliverables/index.js';
import { readSubmissionFile } from '../../../src/change-requests/core/deliverables/submission-file.js';
import {
  buildGateTrail,
  type GatePosition,
  gatePositionOf,
  type StepFolder as TrailStepFolder,
} from '../../../src/change-requests/core/gate-history/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';

// One registry per worker: a file before this one may leave a stand-in contract registered.
beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});

const TRIAGE = nullDesignTriagePayload('minimal') as unknown as Record<string, unknown>;

// The delivery as the level record holds it (2.2's layout), with the legacy envelope beside it:
// what a person might paste from the page, or a tool might write, instead of the submission.
function deliveryOf(payload: Record<string, unknown>, contractId = 'design_triage@1') {
  return {
    shape: 'structured',
    summary: 'design triage delivered',
    contractId,
    identity: { contractId, side: 'doer' },
    payload,
    forWorkflow: { depth: 'minimal', assuranceLevel: 1 },
    delivered: { documents: ['_rogo/change-requests/CR-1-x/design/triage.md'] },
    documents: ['_rogo/change-requests/CR-1-x/design/triage.md'],
    checks: [],
    obligationLedger: { rows: [] },
    decision: 'approved',
  };
}

const asFile = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// A step folder holding only its `result.json`.
const folder = (content: string): StepFolder => ({
  get: (file) => (file === RESULT_JSON ? content : null),
  list: () => [RESULT_JSON],
});

const run = (outputData: Record<string, unknown>): AgentResult => ({
  status: 'success',
  outputData: outputData as AgentResult['outputData'],
  artifacts: [],
});

const byName = (a: string, b: string): number => a.localeCompare(b);

describe('the submission-file detector', () => {
  it('reads a bare submission as itself', () => {
    expect(isDeliveryShaped(TRIAGE)).toBe(false);
    expect(bareSubmission(TRIAGE)).toBe(TRIAGE);
  });

  it('unwraps a delivery-shaped value to its payload', () => {
    expect(isDeliveryShaped(deliveryOf(TRIAGE))).toBe(true);
    expect(bareSubmission(deliveryOf(TRIAGE))).toEqual(TRIAGE);
  });

  it('knows a delivery by any one envelope key beside an object payload', () => {
    expect(isDeliveryShaped({ shape: 'structured', payload: {} })).toBe(true);
    expect(isDeliveryShaped({ contractId: 'design_triage@1', payload: {} })).toBe(true);
    expect(isDeliveryShaped({ identity: { contractId: 'x' }, payload: {} })).toBe(true);
  });

  it('leaves alone what is no delivery', () => {
    // A `payload` key with no envelope beside it, an envelope with no object payload, non-objects.
    for (const value of [
      { payload: { a: 1 } },
      { shape: 'structured', payload: 'text' },
      { shape: 'structured', payload: [1] },
      { contractId: 'x', payload: null },
      { shape: 1, payload: {} },
      [deliveryOf(TRIAGE)],
      'text',
      null,
    ]) {
      expect(isDeliveryShaped(value)).toBe(false);
      expect(bareSubmission(value)).toBe(value);
    }
  });

  it('unwraps one level only', () => {
    const nested = deliveryOf(deliveryOf(TRIAGE));
    expect(bareSubmission(nested)).toEqual(deliveryOf(TRIAGE));
  });

  it('readSubmissionFile: a bare file, a delivery-shaped one, and what is no submission', () => {
    expect(readSubmissionFile(asFile(TRIAGE))).toEqual(TRIAGE);
    expect(readSubmissionFile(asFile(deliveryOf(TRIAGE)))).toEqual(TRIAGE);
    expect(readSubmissionFile('{ not json')).toBeNull();
    expect(readSubmissionFile('[1, 2]')).toBeNull();
    expect(readSubmissionFile('"text"')).toBeNull();
  });
});

describe('the deliverable spec (the reconciler, the gate ledger, the scribe’s own check)', () => {
  const spec = getDeliverableSpec('design_triage');

  it('accepts a bare result.json', () => {
    const evaluation = evaluateDeliverable(spec, folder(asFile(TRIAGE)));
    expect(evaluation.state).toBe('valid');
    if (evaluation.state !== 'valid') return;
    expect(evaluation.result.payload).toMatchObject({ verdict: { depth: 'minimal' } });
  });

  it('accepts a delivery-shaped result.json as the payload it carries — the same result', () => {
    const bare = evaluateDeliverable(spec, folder(asFile(TRIAGE)));
    const wrapped = evaluateDeliverable(spec, folder(asFile(deliveryOf(TRIAGE))));
    expect(wrapped.state).toBe('valid');
    if (wrapped.state !== 'valid' || bare.state !== 'valid') return;
    expect(wrapped.result).toEqual(bare.result);
    // Nothing of the record around it reaches the payload.
    expect(wrapped.result.payload).not.toHaveProperty('payload');
    expect(wrapped.result.payload).not.toHaveProperty('forWorkflow');
  });

  it('still refuses a delivery whose payload fails the schema', () => {
    const evaluation = evaluateDeliverable(
      spec,
      folder(asFile(deliveryOf({ verdict: { depth: 'not-a-depth' } }))),
    );
    expect(evaluation.state).toBe('invalid');
  });
});

describe('the gate trail (gate history, gate ledger, digests)', () => {
  const PHASE_GATE = 'phase-1--default-phase-2';
  const OPENING_DEV = 'phase-1--default-phase-1--developer';
  const DEV = {
    summary: ['Opened.'],
    fileChanges: [{ filePath: 'README.md', operation: 'modify', isTest: false, summary: ['x'] }],
  };

  function position(): GatePosition {
    const p = gatePositionOf(`${PHASE_GATE}--developer/cycle-2`, 'developer');
    if (p === null) throw new Error('no gate position');
    return p;
  }

  const producerPayload = (content: string): unknown => {
    const folders: TrailStepFolder[] = [
      { stepId: OPENING_DEV, cycle: 1, files: [{ name: RESULT_JSON, content, committedAt: 100 }] },
    ];
    const result = buildGateTrail(position(), folders).rounds[0]?.producer?.result;
    return result?.kind === 'json' ? result.payload : undefined;
  };

  it('reads a bare result.json', () => {
    expect(producerPayload(asFile(DEV))).toEqual(DEV);
  });

  it('reads a delivery-shaped result.json as the payload it carries', () => {
    expect(producerPayload(asFile(deliveryOf(DEV, 'developer@1')))).toEqual(DEV);
  });
});

describe('the review bench’s readers of a committed result.json', () => {
  const CR_DIR = '_rogo/change-requests/CR-9-x';
  const INTAKE = { requirements: [{ id: 'R1', text: ['Do it.'] }], areas: [] };

  function inputReading(file: string): DesignInput {
    const history: RepoHistory = {
      readAt: (_sha, relPath) =>
        Promise.resolve(relPath.endsWith('request-intake/cycle-1/result.json') ? file : null),
      lastTouching: (_sha, spec) =>
        Promise.resolve(spec.includes('request-intake') ? { sha: 's1', subject: 'intake' } : null),
      commitsBetween: () => Promise.resolve([]),
      changedFiles: (_sha, spec) =>
        Promise.resolve(
          spec.includes('request-intake')
            ? [`${CR_DIR}/steps/request-intake/cycle-1/result.json`]
            : [],
        ),
    };
    return {
      design: { commit: 'abcdef1' } as CorpusDesign,
      worktree: '/scratch',
      designMarkdown: '',
      result: {},
      claims: [],
      claimSource: null,
      readEvery: false,
      readAtCommit: () => Promise.resolve(null),
      history,
    };
  }

  it('crAtDelivery: the intake before the delivery, bare or delivery-shaped', async () => {
    const bare = await crAtDelivery(inputReading(asFile(INTAKE)), CR_DIR, null);
    expect(bare.priorOutputs['request_intake']).toEqual({ payload: INTAKE });
    const wrapped = await crAtDelivery(
      inputReading(asFile(deliveryOf(INTAKE, 'request_intake@1'))),
      CR_DIR,
      null,
    );
    expect(wrapped.priorOutputs['request_intake']).toEqual({ payload: INTAKE });
  });

  let dir: string | null = null;
  afterEach(async () => {
    if (dir !== null) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it('readDelivered: a corpus result.json, bare or delivery-shaped', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'c31-corpus-'));
    const design = {
      files: { design: 'detailed-design.md', result: 'result.json' },
    } as CorpusDesign;
    await writeFile(path.join(dir, 'detailed-design.md'), '# Design\n');

    await writeFile(path.join(dir, 'result.json'), asFile(TRIAGE));
    expect((await readDelivered(dir, design)).result).toEqual(TRIAGE);

    await writeFile(path.join(dir, 'result.json'), asFile(deliveryOf(TRIAGE)));
    expect((await readDelivered(dir, design)).result).toEqual(TRIAGE);
  });
});

describe('the writer: resultFilesFor writes the bare stored payload, nothing around it', () => {
  const spec = getDeliverableSpec('design_triage');
  const NOW = new Date('2026-11-08T10:00:00.000Z');

  it('a whole level record in, the stored payload out — byte for byte', () => {
    const files = resultFilesFor(spec, run(deliveryOf(TRIAGE)), NOW);
    expect(files).toEqual([{ file: RESULT_JSON, content: asFile(TRIAGE) }]);
    const written = JSON.parse(files?.[0]?.content ?? '') as Record<string, unknown>;
    expect(Object.keys(written).toSorted(byName)).toEqual(Object.keys(TRIAGE).toSorted(byName));
    for (const key of ['shape', 'contractId', 'identity', 'payload', 'forWorkflow', 'delivered']) {
      expect(written).not.toHaveProperty(key);
    }
  });

  it('a stored payload that is itself delivery-shaped is written as the payload inside it', () => {
    const files = resultFilesFor(spec, run(deliveryOf(deliveryOf(TRIAGE))), NOW);
    expect(files?.[0]?.content).toBe(asFile(TRIAGE));
  });

  it('what it writes reads back through the spec as the same payload', () => {
    const content = resultFilesFor(spec, run(deliveryOf(TRIAGE)), NOW)?.[0]?.content ?? '';
    const evaluation = evaluateDeliverable(spec, folder(content));
    expect(evaluation.state).toBe('valid');
  });
});
