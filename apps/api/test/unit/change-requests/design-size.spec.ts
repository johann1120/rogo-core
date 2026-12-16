// A design's size in the run record (design-levels-adoption 10.1). The prompts carry a size guide
// — about 2 pages and ~10 claims for the solution design, 3 pages and ~25 claims for the detailed
// design — and it is a guide, never a gate (principle 2): what is kept is the measure.
//
// - a page is 3000 characters of the rendered design markdown, one decimal; claims are the
//   delivery's `claims`; the measure reads back off an output, and nothing for one from before
// - the architect's and the detailed designer's accepted output carries its size, measured off the
//   documents it renders, and nothing refuses a design for being big
// - writer → row: the output, as the activity record the Run Recorder captures (the attempt
//   assembler), sealed into a record and audited under the current set, lands as `delivery` rows
//   in the audit's numbers (`run_insights.numbers`) — pages, characters and claims per delivery,
//   a panel member's draft and a delivery from before left out

import type { Claim, SubmitDetailedDesignInput } from '@rogo/api-schemas';
import { readDoerDelivery } from '@rogo/api-schemas';
import pino from 'pino';
import { beforeAll, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import type { DetailedDesignGateContext } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import {
  CHARACTERS_PER_PAGE,
  DELIVERY_SIZE_KEY,
  deliverySizeIn,
  deliverySizeOf,
} from '../../../src/change-requests/core/domain/delivery-size.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  CURRENT_AUDIT_SET,
  registerAuditChecks,
} from '../../../src/run-insights/core/run-audit/check-sets.js';
import { designsSize } from '../../../src/run-insights/core/run-audit/checks/designs-size.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { attemptAssembler } from '../../../src/run-insights/core/run-record/assemble/attempt.js';
import type { NewPart } from '../../../src/run-insights/core/run-record/domain/part.js';
import type { JsonRow } from '../../../src/run-insights/core/run-record/domain/sources.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { attemptOf, viewOf } from '../../fixtures/run-records/views.js';

beforeAll(() => {
  registerActivityContracts();
});

const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const now = (): Date => new Date('2026-11-07T12:00:00.000Z');
const CR = '00000000-0000-4000-8000-0000000000c1';
const NO_MAP = {
  format: 'none' as const,
  areas: [],
  definitions: [],
  hubs: [],
  warnings: [],
  errors: [],
  hierarchyErrors: [],
};

function claims(n: number): Claim[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `k${String(i + 1)}`,
    kind: 'exists' as const,
    statement: `The entry point exports operation ${String(i + 1)}.`,
    subject: { path: 'README.md' },
    locators: ['README.md:1'],
    expected: true,
  }));
}

// The hermetic context the canned full design passes its gate in (as solution-architect-level).
function architectContext(): DesignGateContext {
  return {
    triage: {
      depth: 'full',
      mustCover: [
        { id: 'C1', point: 'How the new operation is exposed' },
        { id: 'C2', point: 'How results are formatted for printing' },
      ],
      requiredAnalyses: ['failure_modes'],
    },
    requirementIds: ['R1', 'R2'],
    draft: { decisions: () => [], contradictionFlags: () => [] },
    listing: null,
    knownDecisionMemoryIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: NO_MAP,
    presentation: {
      revision: null,
      coChange: { partners: [], commitsScanned: 0 },
      adoptedAssumptions: [],
    },
  };
}

function architectPayload(claimCount: number): SubmitDesignInput {
  return { ...nullDesignPayload('full', ['R1', 'R2']), claims: claims(claimCount) };
}

const EXISTING = new Set(['README.md', 'src/index.js']);

// The canned detail's context (as detailed-design-level).
function detailContext(): DetailedDesignGateContext {
  return {
    triage: { depth: 'full', requiredAnalyses: ['failure_modes'] },
    highLevel: {
      components: [
        {
          key: 'P1',
          name: 'Arithmetic entry point',
          change: 'modified',
          satisfies: ['R1', 'D1'],
          areas: ['unmapped'],
        },
        {
          key: 'P2',
          name: 'Second operation',
          change: 'new',
          satisfies: ['R1'],
          areas: ['unmapped'],
        },
      ],
      proposedAreas: [],
      riskIds: ['RISK-1'],
      derivedIds: ['D1'],
      interfaceIds: ['I1', 'I2'],
    },
    requirementIds: ['R1', 'R2'],
    listing: listingOf(EXISTING),
    fileExists: (relPath) => EXISTING.has(relPath),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: NO_MAP,
  };
}

function detailPayload(claimCount: number): SubmitDetailedDesignInput {
  return { ...nullDetailedDesignPayload('full', detailContext()), claims: claims(claimCount) };
}

function renderedOf(output: Record<string, unknown>): Record<string, string> {
  return readDoerDelivery(output).delivered['renderedDocuments'] as Record<string, string>;
}

// An accepted attempt of `activityType` whose `activity_records.output_data` is `output`.
async function capturedPart(
  id: string,
  activityType: string,
  output: Record<string, unknown>,
  panel?: JsonRow,
): Promise<{ role: string; part: NewPart }> {
  const inputData: JsonRow = {
    stepKey: `design--${activityType}/cycle-1`,
    ...(panel !== undefined && { panel }),
  };
  const { parts } = await attemptAssembler().assemble({
    key: `${id}#1`,
    rows: {
      activityRecordId: id,
      attemptNumber: 1,
      changeRequestId: CR,
      activityType,
      status: 'success',
      mode: 'headless',
      captureReadyAt: new Date('2026-11-07T01:00:00.000Z'),
      headAtStart: null,
      deliveredSha: null,
      deploySha: null,
      correlationId: null,
      startedAt: new Date('2026-11-07T00:30:00.000Z'),
      repositoryId: '00000000-0000-4000-8000-0000000000e1',
      crNumber: 21,
      crStartedAt: new Date('2026-11-07T00:00:00.000Z'),
      targetBranch: 'main',
      // A copy of the row, as Prisma reads it.
      record: structuredClone({
        id,
        activityType,
        status: 'success',
        startedAt: '2026-11-07T00:30:00.000Z',
        completedAt: '2026-11-07T00:50:00.000Z',
        inputData,
        outputData: output,
      }),
      sessions: [],
      modelRequests: [],
      turns: [],
      comments: [],
      tickets: [],
    },
  });
  const [captured] = parts;
  if (captured === undefined) throw new Error('the attempt assembler wrote no part');
  return captured;
}

describe("a design's size", () => {
  it('is pages of 3000 characters of the rendered markdown, one decimal, and its claims', () => {
    expect(CHARACTERS_PER_PAGE).toBe(3000);
    expect(
      deliverySizeOf({
        renderedDocuments: { 'design.md': 'x'.repeat(4000), 'risks.md': 'y'.repeat(2000) },
        claims: claims(3),
      }),
    ).toEqual({ pages: 2, characters: 6000, claims: 3 });
    expect(
      deliverySizeOf({ renderedDocuments: { 'design.md': 'x'.repeat(4400) }, claims: undefined }),
    ).toEqual({ pages: 1.5, characters: 4400, claims: 0 });
    expect(deliverySizeOf({ renderedDocuments: {}, claims: [] })).toEqual({
      pages: 0,
      characters: 0,
      claims: 0,
    });
  });

  it('reads back off an output, and is nothing on one from before or one malformed', () => {
    const size = { pages: 1.2, characters: 3600, claims: 4 };
    expect(deliverySizeIn({ [DELIVERY_SIZE_KEY]: size })).toEqual(size);
    expect(deliverySizeIn({ shape: 'structured' })).toBeNull();
    expect(deliverySizeIn({ [DELIVERY_SIZE_KEY]: { pages: '1', characters: 3, claims: 0 } })).toBe(
      null,
    );
    expect(deliverySizeIn(null)).toBeNull();
  });

  it("is measured on the architect's output off the documents it renders, never a gate", () => {
    const payload = architectPayload(12);
    // Over the ~10-claim guide: the gate still accepts it.
    expect(solutionDesignContract.gate(payload, architectContext())).toBeNull();
    const output = solutionDesignContract.toOutput(payload, architectContext());
    const rendered = renderedOf(output);
    expect(Object.keys(rendered)).toContain('design.md');
    expect(deliverySizeIn(output)).toEqual(
      deliverySizeOf({ renderedDocuments: rendered, claims: payload.claims }),
    );
    expect(deliverySizeIn(output)?.claims).toBe(12);
    expect(deliverySizeIn(output)?.characters).toBeGreaterThan(0);
  });

  it("is measured on the detailed designer's output off the documents it renders", () => {
    const payload = detailPayload(26);
    const output = detailedDesignContract.toOutput(payload, detailContext());
    const rendered = renderedOf(output);
    expect(Object.keys(rendered)).toContain('detailed-design.md');
    expect(deliverySizeIn(output)).toEqual(
      deliverySizeOf({ renderedDocuments: rendered, claims: payload.claims }),
    );
    expect(deliverySizeIn(output)?.claims).toBe(26);
  });
});

describe("a design's size in the run record", () => {
  it('lands per delivery in the audit numbers, from the captured activity record', async () => {
    const architect = solutionDesignContract.toOutput(architectPayload(9), architectContext());
    const detail = detailedDesignContract.toOutput(detailPayload(21), detailContext());
    const memberDraft = solutionDesignContract.toOutput(architectPayload(30), architectContext());
    // A design delivered before 10.1: no size on its output.
    const delivered = architect.delivered as Record<string, unknown>;
    const before = {
      ...architect,
      delivered: Object.fromEntries(
        Object.entries(delivered).filter(([key]) => key !== DELIVERY_SIZE_KEY),
      ),
    };

    const records = new InMemoryRunRecordStore();
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      parts: [
        await capturedPart('sa-1', 'solution_architect', architect),
        await capturedPart('dd-1', 'detailed_design', detail),
        await capturedPart('sa-m1', 'solution_architect', memberDraft, {
          role: 'member',
          memberKey: 'm1',
        }),
        await capturedPart('sa-old', 'solution_architect', before),
      ],
    });

    const analyses = new InMemoryAnalysisStore();
    const logger = pino({ level: 'silent' });
    const audit = await new RunAuditService({
      checks: new RunAnalysisService({
        reader: records,
        catalog: records,
        snapshots: { snapshot: () => Promise.resolve(null) },
        analyses,
        findings: analyses,
        checks: registerAuditChecks(new CheckRegistry()),
        logger,
      }),
      store: new InMemoryRunAuditStore({ now }),
      logger,
      now,
    }).auditRecord(recordId);

    expect(audit?.checkSet).toBe(CURRENT_AUDIT_SET);
    expect(audit?.checks.find((c) => c.checkId === 'designs.size@1')).toMatchObject({
      status: 'pass',
      severity: 'advisory',
    });
    const architectSize = deliverySizeIn(architect);
    const detailSize = deliverySizeIn(detail);
    expect(architectSize?.claims).toBe(9);
    expect(detailSize?.claims).toBe(21);
    const delivery = (audit?.numbers ?? []).filter((n) => n.scope === 'delivery');
    expect(delivery).toEqual(
      expect.arrayContaining([
        {
          scope: 'delivery',
          key: 'solution_architect@sa-1',
          metric: 'pages',
          value: architectSize?.pages,
        },
        {
          scope: 'delivery',
          key: 'solution_architect@sa-1',
          metric: 'characters',
          value: architectSize?.characters,
        },
        { scope: 'delivery', key: 'solution_architect@sa-1', metric: 'claims', value: 9 },
        {
          scope: 'delivery',
          key: 'detailed_design@dd-1',
          metric: 'pages',
          value: detailSize?.pages,
        },
        {
          scope: 'delivery',
          key: 'detailed_design@dd-1',
          metric: 'characters',
          value: detailSize?.characters,
        },
        { scope: 'delivery', key: 'detailed_design@dd-1', metric: 'claims', value: 21 },
      ]),
    );
    // The panel member's draft and the delivery from before are not measured.
    expect(delivery).toHaveLength(6);
  });

  it('is not applicable on a run with no measured design, and never fails', () => {
    const result = designsSize.run(
      viewOf({
        attempts: [
          attemptOf({ activityType: 'developer', outputData: { shape: 'code_change' } }),
          attemptOf({
            activityType: 'solution_architect',
            status: 'failed',
            outputData: { size: { pages: 9, characters: 27_000, claims: 40 } },
          }),
        ],
      }),
    );
    expect(result).toMatchObject({ status: 'not_applicable', findings: [], rows: [] });
  });
});
