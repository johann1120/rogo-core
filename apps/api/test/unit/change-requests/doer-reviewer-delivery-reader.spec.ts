// The doer/reviewer reader over every real record (plan-review-on-the-shared-doer-reviewer-base
// 2.3, C25): each captured record — every file under `behaviour-baseline/doer-reviewer/records/`
// (globbed, so a later capture is covered as it lands), CR-3's prior outputs and CR-14's detailed
// design as its contract writes it — read through the one reader:
//
// - it parses with its side's schema, its payload with its contract's stored schema, and the
//   reader names no problem;
// - every part the reader gives equals what today's reader of that part returns for it (the api's
//   own functions where one exists, else the key read exactly as the inventory §2–§3 cites it);
// - the record moved into the delivery layout and back (`flatLegacyView`) is the record again, and
//   CR-14's detailed design — what the pinned prompts render — byte for byte.
//
// A non-level record (triage, intake) parses with its step-output declaration instead.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  type DeliveryExtension,
  deliveryExtensionOf,
  deliveryLayoutOf,
  flatLegacyView,
  isDeliveryLayout,
  obligationLedgerSchema,
  parseDoerDelivery,
  parseReviewerVerdict,
  readDelivery,
  readDoerDelivery,
  readReviewerVerdict,
  stepOutputDeclarationOf,
  stepOutputSchema,
} from '@rogo/api-schemas';
import { jsonEqual } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { recordedChecksIn } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { reviewDecisionOf } from '../../../src/change-requests/core/domain/activity-output.js';
import {
  hoistedAssuranceLevel,
  hoistedTouchedAreas,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import { deliverySizeIn } from '../../../src/change-requests/core/domain/delivery-size.js';
import { evidenceCountOf } from '../../../src/change-requests/core/domain/false-success-guard.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import { projectStepOutput } from '../../../src/change-requests/core/domain/step-output-projection.js';
import { mergeResolutionContract } from '../../../src/change-requests/core/pipeline/base-conflict/contract.js';
import { escapedEntriesIn } from '../../../src/change-requests/core/review-protocol/escape-rule.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import { memberPayloadOf } from '../../../src/change-requests/core/structured-contract/panel/member-payload.js';
import {
  designProposedAreas,
  detailedDesignAreas,
  detailedDesignFiles,
  priorPayload,
  reviewConditions,
} from '../../../src/change-requests/core/structured-contract/prior-outputs.js';
import { priorOutputSectionText } from '../../../src/change-requests/infrastructure/agents/execution/prior-output-prompt.js';
import { producersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  answeredLedger,
  recorded as cr14Recorded,
  detailOutput,
  detailPrior,
  storedDetail,
} from '../../fixtures/behaviour-baseline/cr-14.js';
import { FIXTURES_DIR } from '../../fixtures/behaviour-baseline/pinned.js';

type Json = Record<string, unknown>;

interface RealRecord {
  key: string;
  activityType: string;
  output: Json;
}

const CAPTURED_DIR = path.join(FIXTURES_DIR, 'behaviour-baseline', 'doer-reviewer', 'records');
const CR3_DIR = path.join(FIXTURES_DIR, 'prior-outputs', 'cr-3');

function readJson(file: string): Json {
  return JSON.parse(readFileSync(file, 'utf8')) as Json;
}

// Every captured row with an output: `records/cr-<n>/<name>.json`, `cr.json` aside.
function capturedRecords(): RealRecord[] {
  return readdirSync(CAPTURED_DIR)
    .filter((entry) => statSync(path.join(CAPTURED_DIR, entry)).isDirectory())
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((dir) =>
      readdirSync(path.join(CAPTURED_DIR, dir))
        .filter((file) => file.endsWith('.json') && file !== 'cr.json')
        .toSorted((a, b) => a.localeCompare(b))
        .flatMap((file) => {
          const row = readJson(path.join(CAPTURED_DIR, dir, file));
          const output = row['outputData'];
          return output === null || typeof output !== 'object'
            ? []
            : [
                {
                  key: `${dir}/${file.slice(0, -'.json'.length)}`,
                  activityType: String(row['activityType']),
                  output: output as Json,
                },
              ];
        }),
    );
}

// CR-3's records as a later step's prior outputs held them — the envelope `unwrapPriorOutput` drops
// (`shape`, `contractId`, `documents`) put back, so each reads as the record it was.
function cr3Records(): RealRecord[] {
  return readdirSync(CR3_DIR)
    .filter((file) => file.endsWith('.json'))
    .toSorted((a, b) => a.localeCompare(b))
    .map((file) => {
      const activityType = file.slice(0, -'.json'.length);
      const prior = readJson(path.join(CR3_DIR, file));
      const contractId = contracts().get(activityType)?.contractId;
      return {
        key: `cr-3/${activityType}`,
        activityType,
        output: { shape: 'structured', contractId, documents: [], ...prior },
      };
    });
}

interface ContractFacts {
  contractId: string;
  payload: ZodType;
  side: string | undefined;
}

let registered: Map<string, ContractFacts> | null = null;

// The registered contracts by activity type: what `describe.each` needs before any hook runs.
function contracts(): Map<string, ContractFacts> {
  if (registered !== null) return registered;
  registerActivityContracts();
  const facts = (
    contract: { id: string; storedSchema?: ZodType; schema: ZodType },
    side?: string,
  ): ContractFacts => ({
    contractId: contract.id,
    payload: contract.storedSchema ?? contract.schema,
    side,
  });
  registered = new Map([
    ...listStructuredContracts().map(
      (contract) =>
        [contract.activityType, facts(contract, contract.reviewProtocol?.side)] as const,
    ),
    ...[crIntakeContract, mergeResolutionContract].map(
      (contract) => [contract.activityType, facts(contract)] as const,
    ),
  ]);
  return registered;
}

// The contract a record was written by: its own id, else (a prior output, the envelope dropped)
// its activity type's — a review level's activity type names its family's contract.
function contractOf(record: RealRecord) {
  const id = record.output['contractId'];
  const byId = [...contracts().values()].find((contract) => contract.contractId === id);
  return byId ?? contracts().get(record.activityType.replace(/_l[123]$/, '_l1'));
}

function payloadSchemaOfRecord(record: RealRecord): ZodType {
  const found = contractOf(record);
  if (found === undefined) throw new Error(`${record.key}: no contract`);
  return found.payload;
}

function extensionOf(record: RealRecord): DeliveryExtension | undefined {
  return deliveryExtensionOf(contractOf(record)?.contractId);
}

function all(): RealRecord[] {
  return [...capturedRecords(), ...cr3Records()];
}

function levelRecords(): RealRecord[] {
  return all().filter((record) => extensionOf(record) !== undefined);
}

function stepRecords(): RealRecord[] {
  return all().filter(
    (record) =>
      extensionOf(record) === undefined &&
      stepOutputDeclarationOf(record.output['contractId']) !== undefined,
  );
}

function field(output: Json, key: string): unknown {
  return Object.getOwnPropertyDescriptor(output, key)?.value as unknown;
}

// What the recorded checks' old key read (`recordedChecksIn` before it moved onto the reader) kept
// of a stored entry: a record with a string `checkId` and `describe` and list `codes` and `items`.
function keptByTheOldRead(entry: unknown): boolean {
  if (entry === null || typeof entry !== 'object') return false;
  const value = entry as Json;
  return (
    typeof field(value, 'checkId') === 'string' &&
    typeof field(value, 'describe') === 'string' &&
    Array.isArray(field(value, 'codes')) &&
    Array.isArray(field(value, 'items'))
  );
}

function payloadOf(output: Json): Json {
  const payload = field(output, 'payload');
  return typeof payload === 'object' && payload !== null ? (payload as Json) : {};
}

describe('the captured records', () => {
  it('include every level and both sides, and the non-level steps', () => {
    const types = new Set(levelRecords().map((record) => record.activityType));
    for (const type of [
      'solution_architect',
      'detailed_design',
      'release_planner',
      'developer',
      'cr_reviewer',
    ]) {
      expect(types, type).toContain(type);
    }
    expect([...types].some((type) => type.startsWith('design_review_l'))).toBe(true);
    expect([...types].some((type) => type.startsWith('detailed_design_review_l'))).toBe(true);
    expect([...types].some((type) => type.startsWith('plan_review_l'))).toBe(true);
    expect([...types].some((type) => type.startsWith('code_review_l'))).toBe(true);
    expect(stepRecords().length).toBeGreaterThan(0);
  });
});

describe.each(
  levelRecords().map((record) => [record.key, record] as const),
)('%s', (_key, record) => {
  const extension = (): DeliveryExtension => {
    const found = extensionOf(record);
    if (found === undefined) throw new Error(`${record.key}: no extension`);
    return found;
  };
  const side = () => extension().side;

  it('is a legacy record whose side the declaration and the inference agree on', () => {
    expect(isDeliveryLayout(record.output)).toBe(false);
    expect(readDelivery(record.output, { extension: extension() }).side).toBe(side());
    expect(contractOf(record)?.side ?? 'doer').toBe(side());
  });

  it("parses with its side's schema through the reader, and the reader names no problem", () => {
    const options = {
      payload: payloadSchemaOfRecord(record),
      extension: extension(),
    };
    const parsed =
      side() === 'doer'
        ? parseDoerDelivery(record.output, options)
        : parseReviewerVerdict(record.output, options);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    const read =
      side() === 'doer'
        ? readDoerDelivery(record.output, { extension: extension() })
        : readReviewerVerdict(record.output, { extension: extension() });
    expect(read.read.problems).toEqual([]);
    expect(read.read.layout).toBe('legacy');
  });

  it('moves into the delivery layout and back to itself', () => {
    const { layout } = deliveryLayoutOf(record.output, { side: side(), extension: extension() });
    expect(isDeliveryLayout(layout)).toBe(true);
    expect(flatLegacyView(record.output, extension())).toBe(record.output);
    expect(jsonEqual(flatLegacyView(layout, extension()), record.output)).toBe(true);
  });

  it("gives every common part as today's readers read it", () => {
    const { output } = record;
    const read = readDelivery(output, { extension: extension() });
    const payload = payloadOf(output);
    // `priorPayload`: payload ?? submitted ?? {}.
    if (read.side === 'doer') {
      expect(read.payload).toEqual(
        priorPayload({ [record.activityType]: output }, record.activityType),
      );
    }
    expect(read.read.payloads.stored).toEqual(field(output, 'payload') ?? null);
    expect(read.read.payloads.submittedFirst).toEqual(
      field(output, 'payload') ??
        field(output, 'submitted') ??
        field(output, 'structuredVerdict') ??
        null,
    );
    // attestation-rule `producerRowsOf`, the web's `outputField`: stamped ?? the payload's.
    expect(read.documentConformance).toEqual(
      field(output, 'documentConformance') ?? payload['documentConformance'] ?? [],
    );
    expect(read.claims).toEqual(field(output, 'claimVerdicts') ?? []);
    expect(read.delivered.documents).toEqual(field(output, 'documents') ?? []);
    // The workflow's projection and the assurance it hoists (`projectStepOutput`, 2.4).
    const projected = projectStepOutput(output) ?? {};
    for (const [key, value] of Object.entries(projected)) {
      expect(field(read.forWorkflow, key), key).toEqual(value);
    }
    expect(read.forWorkflow.assuranceLevel ?? null).toBe(hoistedAssuranceLevel(output));
    for (const key of ['toldParameters', 'needsDesignChange'] as const) {
      expect(field(read.forWorkflow, key), key).toEqual(field(output, key));
    }
    for (const key of [
      'degraded',
      'panel',
      'validation',
      'validationRecord',
      'budgetContinuation',
    ] as const) {
      expect(field(read.run, key), key).toEqual(field(output, key));
    }
    for (const key of ['submitted', 'toolCalls', 'findings', 'rejections', 'ticketId', 'outcome']) {
      expect(field(read.record, key), key).toEqual(field(output, key));
    }
  });

  it("gives its side's parts as today's readers read them", () => {
    const { output } = record;
    if (side() === 'doer') {
      const read = readDoerDelivery(output, { extension: extension() });
      // The reviewer brief's source (`recordedChecksIn`, now on the reader): the stored entries
      // the old key read kept — every one with a string `checkId` and `describe` and list `codes`
      // and `items` — and no other.
      const stored = field(output, 'checks');
      expect(read.checks).toEqual(
        Array.isArray(stored) ? stored.filter((entry) => keptByTheOldRead(entry)) : [],
      );
      expect(recordedChecksIn(output)).toEqual(read.checks);
      expect(read.obligations.outOfBounds).toEqual(field(output, 'outOfBounds') ?? []);
      expect(read.carriedAnswers).toEqual(field(output, 'carriedAnswers') ?? null);
      expect(read.revise.failedList).toEqual(field(output, 'reviseFailedList') ?? []);
      expect(read.delivered.deliveredTree).toEqual(field(output, 'deliveredTree') ?? null);
      expect(read.upstream).toEqual([]);
      // `producersOf`: the stamped ledger, parsed.
      const producer = producersOf({ [record.activityType]: output })[0];
      // The run audit's lenient read: the ledger as stored.
      expect(read.obligations.storedLedger).toEqual(field(output, 'obligationLedger') ?? null);
      const ledger = read.obligations.ledger;
      expect(ledger === null ? null : obligationLedgerSchema.parse(ledger)).toEqual(
        producer?.ledger ?? null,
      );
      return;
    }
    const read = readReviewerVerdict(output, { extension: extension() });
    // `memberPayloadOf` and `personFailedEntries`: structuredVerdict ?? payload.
    expect(read.read.payloads.verdictFirst).toEqual(memberPayloadOf(output));
    // `reviewConditions`, the design-review route, decision on-approval: structuredVerdict alone.
    expect(read.read.payloads.verdictOnly).toEqual(field(output, 'structuredVerdict') ?? null);
    expect(
      reviewConditions(
        { [record.activityType]: { structuredVerdict: read.read.payloads.verdictOnly } },
        record.activityType,
        'plan',
      ),
    ).toEqual(reviewConditions({ [record.activityType]: output }, record.activityType, 'plan'));
    // The audit chain: payload ?? structuredVerdict ?? submitted.
    expect(read.payload).toEqual(
      field(output, 'payload') ??
        field(output, 'structuredVerdict') ??
        field(output, 'submitted') ??
        {},
    );
    // `reviewDecisionOf`, `inferVerdict`: decision and comments.
    const decided = reviewDecisionOf(output as never);
    expect(read.decision).toBe(decided?.decision ?? null);
    if (decided !== null) expect(read.comments ?? '').toBe(decided.comments);
    // `failedListOfRound`: the stamped list, or none — absent stays null.
    expect(read.failedList).toEqual(field(output, 'failedList') ?? null);
    expect(read.gateFailedList).toEqual(field(output, 'gateFailedList') ?? null);
    expect(read.attestations.upstreamConformance).toEqual(
      field(output, 'upstreamConformance') ?? payloadOf(output)['upstreamConformance'] ?? [],
    );
    expect(read.attestations.attestedLedgers).toEqual(field(output, 'attestedLedgers') ?? {});
    expect(read.attestations.claimsNotDelivered).toEqual(field(output, 'claimsNotDelivered') ?? []);
    expect(read.attestations.carriedConfirms).toEqual(field(output, 'carriedConfirms') ?? []);
  });

  it("gives its pair's extension parts as today's readers read them", () => {
    const { output } = record;
    const read = readDelivery(output, { extension: extension() }) as unknown as Json & {
      delivered: Json;
    };
    const parts = extension().parts;
    if ('proposedAreas' in parts) {
      expect(read['proposedAreas']).toEqual(designProposedAreas({ solution_architect: output }));
      expect(read['unmappedComponents']).toEqual(field(output, 'unmappedComponents') ?? null);
    }
    if ('files' in parts) {
      expect(detailedDesignFiles({ detailed_design: { files: read['files'] } })).toEqual(
        detailedDesignFiles({ detailed_design: output }),
      );
      expect(read['areas']).toEqual(detailedDesignAreas({ detailed_design: output }));
    }
    if ('renderedDocuments' in extension().delivered) {
      expect(read.delivered['renderedDocuments']).toEqual(field(output, 'renderedDocuments'));
      expect(read.delivered['size'] ?? null).toEqual(deliverySizeIn(output));
    }
    if ('phases' in parts) {
      // `PhaseSynthesizer` reads the hoisted specs; absent stays null (one default phase).
      expect(read['phases']).toEqual(field(output, 'phases') ?? null);
      expect(read['uncoveredRequirementIds']).toEqual(
        field(output, 'uncoveredRequirementIds') ?? null,
      );
    }
    if ('touchedAreas' in parts) {
      expect(read['touchedAreas'] ?? []).toEqual(hoistedTouchedAreas(output));
      expect(read['deferredSpecs']).toEqual(field(output, 'deferredSpecs') ?? []);
      for (const key of ['committed', 'sha', 'branch', 'functionalAreaCheck']) {
        expect(field(read, key), key).toEqual(field(output, key) ?? null);
      }
    }
    if ('escapes' in parts) {
      expect(read['escapes']).toEqual(escapedEntriesIn(output));
      expect(read['claimChallenges']).toEqual(field(output, 'claimChallenges') ?? []);
    }
    if ('evidence' in parts) {
      expect((read['evidence'] as unknown[]).length).toBe(evidenceCountOf(output));
      expect(read['droppedFindingCount']).toEqual(field(output, 'droppedFindingCount') ?? null);
    }
  });
});

describe.each(
  stepRecords().map((record) => [record.key, record] as const),
)('%s (a step output)', (_key, record) => {
  it('parses with its step-output declaration', () => {
    const declaration = stepOutputDeclarationOf(record.output['contractId']);
    const contract = contractOf(record);
    if (declaration === undefined || contract === undefined) throw new Error('undeclared');
    const parsed = stepOutputSchema(contract.payload, declaration).safeParse(record.output);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });
});

function detailExtension(): DeliveryExtension {
  const found = deliveryExtensionOf('detailed_design@1');
  if (found === undefined) throw new Error('detailed_design@1 declares no extension');
  return found;
}

function payloadOf14(cycle: 1 | 2) {
  return storedDetail(
    cr14Recorded(cycle === 1 ? 'detailed_design.cycle-1' : 'detailed_design.cycle-2'),
  );
}

function payloadSchemaOf(activityType: string): ZodType {
  const found = contracts().get(activityType);
  if (found === undefined) throw new Error(`${activityType} is not registered`);
  return found.payload;
}

describe("CR-14's detailed-design gate, as its contracts wrote it (the pinned prompts' prior output)", () => {
  const extension = detailExtension;

  it.each([
    1, 2,
  ] as const)('cycle %i, with and without its list, flattens to the legacy layout and moves back byte for byte', async (cycle) => {
    const payload = payloadOf14(cycle);
    for (const output of [
      detailOutput(payload, null),
      detailOutput(payload, await answeredLedger(payload)),
    ]) {
      // As the contract writes it since 2.6: the delivery layout, whole.
      const parsed = parseDoerDelivery(output, {
        payload: payloadSchemaOf('detailed_design'),
      });
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
      expect(readDoerDelivery(output).read.layout).toBe('delivery');
      expect(readDoerDelivery(output).read.problems).toEqual([]);
      // Its flat view is a legacy record that moves into the layout and back byte for byte, and
      // reads to the same parts.
      const flat = flatLegacyView(output);
      expect(readDoerDelivery(flat).read.problems).toEqual([]);
      const { layout } = deliveryLayoutOf(flat, { side: 'doer', extension: extension() });
      expect(JSON.stringify(flatLegacyView(layout))).toBe(JSON.stringify(flat));
      expect(readDoerDelivery(flat).obligations).toEqual(readDoerDelivery(output).obligations);
      expect(readDoerDelivery(flat).forWorkflow).toEqual(readDoerDelivery(output).forWorkflow);
      // The prior output a prompt is rendered from: the same in either layout.
      expect(JSON.stringify(unwrapPriorOutput(output))).toBe(
        JSON.stringify(unwrapPriorOutput(flat)),
      );
      for (const consumer of ['release_planner', 'detailed_design_review_l3', 'code_review_l1']) {
        expect(
          priorOutputSectionText(consumer, { detailed_design: unwrapPriorOutput(output) }),
        ).toBe(priorOutputSectionText(consumer, { detailed_design: unwrapPriorOutput(flat) }));
      }
    }
  });

  it("the pinned prompts' detailed-design prior output is the flat view of its own layout", () => {
    const prior = detailPrior(payloadOf14(1), null);
    const output = detailOutput(payloadOf14(1), null);
    const { layout } = deliveryLayoutOf(output, { side: 'doer', extension: extension() });
    expect(JSON.stringify(unwrapPriorOutput(flatLegacyView(layout)))).toBe(JSON.stringify(prior));
  });

  it("the review's submit and its stamped failed list read as a reviewer's parts", () => {
    const review = cr14Recorded('detailed_design_review_l3.cycle-1');
    const failedList = (
      readJson(path.join(FIXTURES_DIR, 'behaviour-baseline', 'legacy', 'failed-list.json'))[
        'roundOne'
      ] as Json
    )['failedList'] as unknown[];
    expect(failedList.length).toBeGreaterThan(0);
    const output = {
      shape: 'structured',
      summary: 'Detailed design review',
      contractId: 'detailed_design_review@1',
      payload: review,
      documents: [],
      upstreamConformance: review['upstreamConformance'],
      decision: 'rejected',
      comments: 'sent back',
      structuredVerdict: review,
      failedList,
    };
    const parsed = parseReviewerVerdict(output, {
      payload: payloadSchemaOf('detailed_design_review_l1'),
    });
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    const read = readReviewerVerdict(output);
    expect(read.read.problems).toEqual([]);
    expect(read.failedList).toEqual(failedList);
    expect(read.payload).toEqual(review);
    expect(read.attestations.upstreamConformance).toEqual(review['upstreamConformance']);
    expect(read['escapes']).toEqual([]);
  });
});
