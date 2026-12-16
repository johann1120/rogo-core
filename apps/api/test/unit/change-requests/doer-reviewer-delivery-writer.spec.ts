// The one writer of a level record (plan-review-on-the-shared-doer-reviewer-base 2.3, C26):
// `writeDoerDelivery` / `writeReviewerVerdict` assemble a contract's own parts and the framework's
// in the delivery layout and validate the record against the contract's declaration.
//
// - Every level contract's declaration is the one `@rogo/api-schemas` registered, on its side.
// - Every real record (`behaviour-baseline/doer-reviewer/records/`, globbed) written again from
//   its parts through the writer: it parses, the reader reads the same parts back, and its flat
//   view is the legacy record, the record's own (draft) keys aside.
// - The writer refuses a loose key, an undeclared extension part, a part handed by two writers, a
//   base delivered field from the contract, and a value its schema refuses; it stores what it is
//   handed, never the schema's parse.
// - `amendDelivery` adds the framework's later parts (the obligation step's, the engine's, the
//   executor's) to a record the writer assembled, field by field, one writer each (2.6).

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  DELIVERY_EXTENSIONS,
  DELIVERY_RECORD_KEYS,
  DESIGN_REVIEW_VERDICT,
  type DeliveryExtension,
  type DoerDelivery,
  defineDeliveryExtension,
  deliveryExtensionOf,
  flatLegacyView,
  type ReviewerVerdict,
  readDoerDelivery,
  readReviewerVerdict,
  STEP_OUTPUT_DECLARATIONS,
} from '@rogo/api-schemas';
import { jsonEqual } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import {
  type DeliveryContract,
  deliveryContract,
  stepOutputContract,
} from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  amendDelivery,
  DeliveryWriteError,
  readDoerDeliveryOf,
  readReviewerVerdictOf,
  runReferencesAmendment,
  writeDoerDelivery,
  writeReviewerVerdict,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { recordedChecksIn } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { mergeResolutionContract } from '../../../src/change-requests/core/pipeline/base-conflict/contract.js';
import {
  listStructuredContracts,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { FIXTURES_DIR } from '../../fixtures/behaviour-baseline/pinned.js';

type Json = Record<string, unknown>;

// Whether a record holds a key of its own.
function holds(record: object, key: string): boolean {
  return Object.getOwnPropertyDescriptor(record, key) !== undefined;
}

function fieldOf(record: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value as unknown;
}

let registered = false;

function structuredContracts(): StructuredContract[] {
  if (!registered) {
    registerActivityContracts();
    registered = true;
  }
  return listStructuredContracts();
}

function declarationOf(contractId: string): DeliveryContract<unknown> {
  const contract = structuredContracts().find((candidate) => candidate.id === contractId);
  if (contract === undefined) throw new Error(`${contractId} is not registered`);
  return deliveryContract({
    contractId,
    side: contract.reviewProtocol?.side ?? 'doer',
    payloadSchema: contract.storedSchema ?? contract.schema,
  });
}

const CAPTURED_DIR = path.join(FIXTURES_DIR, 'behaviour-baseline', 'doer-reviewer', 'records');

// Every captured level record a delivery closed (`structured`, with its summary), globbed.
function deliveredLevelRecords(): [string, Json][] {
  return readdirSync(CAPTURED_DIR)
    .filter((entry) => statSync(path.join(CAPTURED_DIR, entry)).isDirectory())
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((dir) =>
      readdirSync(path.join(CAPTURED_DIR, dir))
        .filter((file) => file.endsWith('.json') && file !== 'cr.json')
        .toSorted((a, b) => a.localeCompare(b))
        .flatMap((file): [string, Json][] => {
          const row = JSON.parse(readFileSync(path.join(CAPTURED_DIR, dir, file), 'utf8')) as Json;
          const output = row['outputData'] as Json | null;
          if (output?.['shape'] !== 'structured' || typeof output['summary'] !== 'string')
            return [];
          if (deliveryExtensionOf(output['contractId']) === undefined) return [];
          return [[`${dir}/${file.slice(0, -'.json'.length)}`, output]];
        }),
    );
}

function nonEmpty<T extends object>(value: T): T | undefined {
  return Object.keys(value).length === 0 ? undefined : value;
}

// The extension parts a read holds, the ones the record had.
function extensionsOf(read: Json, extension: DeliveryExtension, legacy: Json): Json {
  return Object.fromEntries(
    Object.entries(extension.parts)
      .filter(([name, part]) => holds(legacy, part.legacyKey ?? name))
      .map(([name]) => [name, fieldOf(read, name)]),
  );
}

function deliveredExtensionOf(read: { delivered: Json }, extension: DeliveryExtension): Json {
  return Object.fromEntries(
    Object.keys(extension.delivered)
      .filter((name) => fieldOf(read.delivered, name) !== undefined)
      .map((name) => [name, fieldOf(read.delivered, name)]),
  );
}

// A legacy record's delivery keys: everything but the record's own.
function deliveryKeysOf(legacy: Json): Json {
  const own = new Set<string>(DELIVERY_RECORD_KEYS);
  return Object.fromEntries(Object.entries(legacy).filter(([key]) => !own.has(key)));
}

function rewriteDoer(contract: DeliveryContract<unknown>, legacy: Json) {
  const read = readDoerDelivery(legacy, { extension: contract.extension });
  const doer = contract as DeliveryContract<unknown, 'doer'>;
  return {
    read,
    record: writeDoerDelivery(
      doer,
      {
        summary: read.summary ?? '',
        payload: read.payload,
        ...(nonEmpty(read.forWorkflow) !== undefined && { forWorkflow: read.forWorkflow }),
        delivered: deliveredExtensionOf(read as unknown as { delivered: Json }, contract.extension),
        extensions: extensionsOf(read as unknown as Json, contract.extension, legacy),
      },
      {
        identity: { activityType: 'any' },
        ...(read.obligations.ledger !== null || holds(legacy, 'outOfBounds')
          ? {
              obligations: {
                ...(read.obligations.ledger !== null && { ledger: read.obligations.ledger }),
                ...(holds(legacy, 'outOfBounds') && {
                  outOfBounds: read.obligations.outOfBounds,
                }),
              },
            }
          : {}),
        ...(read.read.documentConformanceSource === 'stamped' && {
          documentConformance: read.documentConformance,
        }),
        ...(read.carriedAnswers !== null && { carriedAnswers: read.carriedAnswers }),
        ...(holds(legacy, 'claimVerdicts') && { claims: read.claims }),
        ...(holds(legacy, 'checks') && { checks: read.checks as never }),
        delivered: {
          documents: read.delivered.documents,
          ...(read.delivered.deliveredTree !== null && {
            deliveredTree: read.delivered.deliveredTree,
          }),
        },
        ...(nonEmpty(read.run) !== undefined && { run: read.run }),
        ...(holds(legacy, 'reviseFailedList') && { revise: read.revise }),
      },
    ),
  };
}

function rewriteReviewer(contract: DeliveryContract<unknown>, legacy: Json) {
  const read = readReviewerVerdict(legacy, { extension: contract.extension });
  const reviewer = contract as DeliveryContract<unknown, 'reviewer'>;
  const attestations = Object.fromEntries(
    (['upstreamConformance', 'attestedLedgers', 'claimsNotDelivered', 'carriedConfirms'] as const)
      .filter((key) => holds(legacy, key))
      .map((key) => [key, fieldOf(read.attestations, key)]),
  );
  return {
    read,
    record: writeReviewerVerdict(
      reviewer,
      {
        summary: read.summary ?? '',
        payload: read.payload,
        decision: read.decision ?? 'approved',
        comments: read.comments ?? '',
        ...(nonEmpty(read.forWorkflow) !== undefined && { forWorkflow: read.forWorkflow }),
        extensions: extensionsOf(read as unknown as Json, contract.extension, legacy),
      },
      {
        identity: { activityType: 'any' },
        ...(read.read.documentConformanceSource === 'stamped' && {
          documentConformance: read.documentConformance,
        }),
        ...(holds(legacy, 'claimVerdicts') && { claims: read.claims }),
        ...(nonEmpty(attestations) !== undefined && { attestations }),
        ...(read.failedList !== null && { failedList: read.failedList }),
        ...(read.gateFailedList !== null && { gateFailedList: read.gateFailedList }),
        delivered: { documents: read.delivered.documents },
        ...(nonEmpty(read.run) !== undefined && { run: read.run }),
      },
    ),
  };
}

// What a read says of a delivery, the reader's own bookkeeping and the record's keys aside.
function partsOf(read: DoerDelivery | ReviewerVerdict): Json {
  const aside = new Set(['read', 'record', 'identity', 'person']);
  return Object.fromEntries(Object.entries(read).filter(([key]) => !aside.has(key)));
}

// The parts with the delivered payload fingerprint read as a legacy record reads it: none.
function withoutFingerprint(parts: Json): Json {
  const delivered = parts['delivered'] as Json | undefined;
  return delivered === undefined
    ? parts
    : { ...parts, delivered: { ...delivered, payloadDigest: null } };
}

describe('the declarations', () => {
  it('every level contract has the extension its contract id registered, on its side', () => {
    const levelTypes = new Set([
      ...LEVELS.flatMap((level) => [level.doer, ...reviewersOf(level)]),
      'cr_reviewer',
    ]);
    const levelContracts = structuredContracts().filter((contract) =>
      levelTypes.has(contract.activityType),
    );
    expect(levelContracts.length).toBeGreaterThan(0);
    for (const contract of levelContracts) {
      const extension = deliveryExtensionOf(contract.id);
      expect(extension, contract.id).toBeDefined();
      expect(extension?.side, contract.id).toBe(contract.reviewProtocol?.side ?? 'doer');
      expect(declarationOf(contract.id).extension).toBe(extension);
    }
    // And nothing is registered for a contract that does not exist.
    const ids = new Set(structuredContracts().map((contract) => contract.id));
    for (const extension of DELIVERY_EXTENSIONS) {
      for (const id of extension.contractIds) expect(ids, id).toContain(id);
    }
  });

  it('every non-level contract has a step-output declaration, and no review protocol', () => {
    const all = [...structuredContracts(), crIntakeContract, mergeResolutionContract];
    for (const declaration of STEP_OUTPUT_DECLARATIONS) {
      const contract = all.find((candidate) => candidate.id === declaration.contractId);
      expect(contract, declaration.contractId).toBeDefined();
      expect(
        contract !== undefined && 'reviewProtocol' in contract
          ? contract.reviewProtocol
          : undefined,
        declaration.contractId,
      ).toBeUndefined();
      expect(deliveryExtensionOf(declaration.contractId)).toBeUndefined();
      const stepContract = stepOutputContract({
        contractId: declaration.contractId,
        payloadSchema: z.record(z.string(), z.unknown()),
      });
      expect(stepContract.declaration).toBe(declaration);
    }
    expect(() =>
      stepOutputContract({ contractId: 'developer@1', payloadSchema: z.object({}) }),
    ).toThrow(/no step-output declaration/);
  });

  it('a declaration takes the registered extension only, on its own side', () => {
    const other = defineDeliveryExtension({ contractIds: ['developer@1'], side: 'doer' });
    expect(() =>
      deliveryContract({
        contractId: 'developer@1',
        side: 'doer',
        payloadSchema: z.object({}),
        extension: other,
      }),
    ).toThrow(/declared once/);
    expect(() =>
      deliveryContract({
        contractId: 'unregistered@1',
        side: 'doer',
        payloadSchema: z.object({}),
        extension: DESIGN_REVIEW_VERDICT,
      }),
    ).toThrow(/a reviewer extension on a doer/);
  });
});

describe.each(deliveredLevelRecords())('%s, written again through the writer', (_key, legacy) => {
  const contract = () => declarationOf(String(legacy['contractId']));

  it('is a delivery-layout record the reader reads to the same parts', () => {
    const { read, record } =
      contract().side === 'doer'
        ? rewriteDoer(contract(), legacy)
        : rewriteReviewer(contract(), legacy);
    const again =
      contract().side === 'doer'
        ? readDoerDelivery(record, { extension: contract().extension })
        : readReviewerVerdict(record, { extension: contract().extension });
    expect(again.read.layout).toBe('delivery');
    expect(again.read.problems).toEqual([]);
    // The one part a legacy record has none of: the writer's payload fingerprint (3.3), the
    // digest of the payload as its stored schema reads it — what a reader of it computes.
    if (contract().side === 'doer') {
      const parsed = contract().payloadSchema.parse(read.payload);
      expect((again as DoerDelivery).delivered.payloadDigest).toBe(payloadDigest(parsed));
      expect((read as DoerDelivery).delivered.payloadDigest).toBeNull();
    }
    expect(withoutFingerprint(partsOf(again))).toEqual(partsOf(read));
    expect(again.identity.side).toBe(contract().side);
    expect(again.identity.activityType).toBe('any');
  });

  it('flattens back to the legacy record, its own keys aside', () => {
    const { record } =
      contract().side === 'doer'
        ? rewriteDoer(contract(), legacy)
        : rewriteReviewer(contract(), legacy);
    expect(jsonEqual(flatLegacyView(record), deliveryKeysOf(legacy))).toBe(true);
  });
});

function refused(call: () => unknown): void {
  expect(call).toThrow(DeliveryWriteError);
}

// A contract of the test's own: a loose payload schema, one extension part of each kind.
const testExtension = defineDeliveryExtension({
  contractIds: ['test_doer@1'],
  side: 'doer',
  parts: { proposedAreas: { schema: z.array(z.string()), empty: [] } },
  delivered: { renderedDocuments: z.record(z.string(), z.string()) },
});
const testDoer = deliveryContract({
  contractId: 'test_doer@1',
  side: 'doer',
  payloadSchema: z.object({ title: z.string() }),
  extension: testExtension,
});
const testReviewer = deliveryContract({
  contractId: 'design_review@1',
  side: 'reviewer',
  payloadSchema: z.object({ verdict: z.string() }),
});

describe('writeDoerDelivery', () => {
  const own = { summary: 'A design', payload: { title: 'x', extra: 'kept' } };
  const framework = { identity: { recordId: 'r1', levelId: 'architect', cycle: 1 } };

  it('assembles the record in the delivery layout, the parts in their order', () => {
    const record = writeDoerDelivery(
      testDoer,
      {
        ...own,
        forWorkflow: { depth: 'full', oneWayDoor: false },
        delivered: { renderedDocuments: { 'design.md': '# x' } },
        extensions: { proposedAreas: ['pane'] },
      },
      {
        ...framework,
        upstream: [{ level: 'architect', recordId: 'r0' }],
        documentConformance: [{ documentId: 'rule.a', status: 'holds' }],
        checks: [
          {
            checkId: 'design.trace',
            describe: 'traces',
            mode: 'advisory',
            codes: ['c'],
            items: [{ kind: 'part', id: 'p', outcome: 'flagged', codes: ['c'] }],
            findings: [{ rule: 'c' }],
          },
        ],
        delivered: { documents: ['design.md'], deliveredTree: 'abc' },
        run: { degraded: false },
      },
    );
    expect(Object.keys(record)).toEqual([
      'shape',
      'summary',
      'contractId',
      'identity',
      'upstream',
      'payload',
      'documentConformance',
      'checks',
      'delivered',
      'forWorkflow',
      'run',
      'proposedAreas',
    ]);
    expect(record.identity).toEqual({
      side: 'doer',
      recordId: 'r1',
      levelId: 'architect',
      cycle: 1,
    });
    // The payload's fingerprint over the payload as its schema parsed it: the extra key dropped.
    expect(record.delivered).toEqual({
      documents: ['design.md'],
      renderedDocuments: { 'design.md': '# x' },
      deliveredTree: 'abc',
      payloadDigest: payloadDigest({ title: 'x' }),
    });
    // Stored as handed: the payload's own object, its extra key kept.
    expect(record.payload).toBe(own.payload);
    const read = readDoerDelivery(record, { extension: testExtension });
    expect(read.read.problems).toEqual([]);
    expect(read.upstream).toEqual([{ level: 'architect', recordId: 'r0' }]);
    expect(read.proposedAreas).toEqual(['pane']);
    expect(read.checks).toEqual(recordedChecksIn(record));
    // The flat view: the parts spread back to their legacy keys.
    expect(flatLegacyView(record, testExtension)).toEqual({
      shape: 'structured',
      summary: 'A design',
      contractId: 'test_doer@1',
      payload: own.payload,
      documents: ['design.md'],
      documentConformance: [{ documentId: 'rule.a', status: 'holds' }],
      depth: 'full',
      oneWayDoor: false,
      proposedAreas: ['pane'],
      renderedDocuments: { 'design.md': '# x' },
      checks: record.checks,
      degraded: false,
      deliveredTree: 'abc',
    });
  });

  it('writes the minimal record: the envelope, identity, payload and what was delivered', () => {
    expect(writeDoerDelivery(testDoer, own, framework)).toEqual({
      shape: 'structured',
      summary: 'A design',
      contractId: 'test_doer@1',
      identity: { side: 'doer', recordId: 'r1', levelId: 'architect', cycle: 1 },
      payload: own.payload,
      delivered: { documents: [], payloadDigest: payloadDigest({ title: 'x' }) },
    });
  });

  it('refuses a loose key from either writer', () => {
    expect(() =>
      writeDoerDelivery(testDoer, { ...own, oneWayDoor: true } as never, framework),
    ).toThrow(/the contract hands no part 'oneWayDoor'/);
    expect(() =>
      writeDoerDelivery(testDoer, own, { ...framework, structuredVerdict: {} } as never),
    ).toThrow(/the framework hands no part 'structuredVerdict'/);
  });

  it('refuses an extension part its contract did not declare', () => {
    expect(() =>
      writeDoerDelivery(
        testDoer,
        { ...own, extensions: { touchedAreas: ['a'] } as never },
        framework,
      ),
    ).toThrow(/no extension part 'touchedAreas' is declared/);
  });

  it('refuses a part handed by two writers, and a base delivered field from the contract', () => {
    expect(() =>
      writeDoerDelivery(
        testDoer,
        { ...own, extensions: { proposedAreas: ['a'] } },
        { ...framework, extensions: { proposedAreas: ['b'] } },
      ),
    ).toThrow(/'proposedAreas' is handed by two writers/);
    expect(() =>
      writeDoerDelivery(testDoer, { ...own, delivered: { documents: ['x'] } as never }, framework),
    ).toThrow(/'documents' is the framework's to deliver/);
  });

  it('refuses a value its schema refuses: the payload, a part, an extension part', () => {
    refused(() =>
      writeDoerDelivery(testDoer, { ...own, payload: { title: 1 } as never }, framework),
    );
    refused(() =>
      writeDoerDelivery(
        testDoer,
        { ...own, forWorkflow: { assuranceLevel: 4 as never } },
        framework,
      ),
    );
    refused(() =>
      writeDoerDelivery(testDoer, { ...own, extensions: { proposedAreas: 'pane' } }, framework),
    );
    refused(() =>
      writeDoerDelivery(testDoer, own, { ...framework, upstream: [{ level: '', recordId: 'r' }] }),
    );
  });

  it('reads back typed through the declaration, or null when the payload does not parse', () => {
    const record = writeDoerDelivery(testDoer, own, framework);
    expect(readDoerDeliveryOf(testDoer, record)?.payload).toEqual({ title: 'x' });
    expect(readDoerDeliveryOf(testDoer, { ...record, payload: { title: 2 } })).toBeNull();
    expect(readDoerDeliveryOf(testDoer, record, { stepKey: 's1' })?.identity.stepKey).toBe('s1');
  });
});

describe('writeReviewerVerdict', () => {
  const own = {
    summary: 'Approved',
    payload: { verdict: 'approved' },
    decision: 'approved' as const,
    comments: 'fine',
  };
  const framework = { identity: { recordId: 'v1' } };

  it('writes the verdict and keeps a stamped empty failed list apart from none', () => {
    const stamped = writeReviewerVerdict(testReviewer, own, { ...framework, failedList: [] });
    expect(readReviewerVerdict(stamped).failedList).toEqual([]);
    const unstamped = writeReviewerVerdict(testReviewer, own, framework);
    expect(holds(unstamped, 'failedList')).toBe(false);
    expect(readReviewerVerdict(unstamped).failedList).toBeNull();
    // The flat view restores the verdict copy the legacy readers read.
    expect(flatLegacyView(unstamped)['structuredVerdict']).toBe(own.payload);
  });

  it('writes an extension part under its own name; the flat view spells it as before', () => {
    const escaped = {
      source: 'reviewer',
      reviewer: 'design_review_l2',
      producer: 'solution_architect',
      obligationId: 'rule.a#1',
      ledgerDigest: null,
      deliveryRecordId: null,
      reason: 'r',
      toHold: null,
      anchor: null,
      findingId: null,
    } as const;
    const record = writeReviewerVerdict(testReviewer, own, {
      ...framework,
      extensions: { escapes: [escaped] },
    });
    expect(record['escapes']).toEqual([escaped]);
    expect(readReviewerVerdict(record)['escapes']).toEqual([escaped]);
    expect(flatLegacyView(record)['escapedFindings']).toEqual([escaped]);
    expect(holds(flatLegacyView(record), 'escapes')).toBe(false);
    expect(readReviewerVerdictOf(testReviewer, record)?.payload).toEqual({ verdict: 'approved' });
  });

  it('refuses a verdict that is none, and a doer part', () => {
    expect(() =>
      writeReviewerVerdict(testReviewer, { ...own, decision: 'maybe' as never }, framework),
    ).toThrow(DeliveryWriteError);
    expect(() =>
      writeReviewerVerdict(testReviewer, own, { ...framework, checks: [] } as never),
    ).toThrow(/the framework hands no part 'checks'/);
  });
});

// A doer's and a reviewer's record as their contracts' writer leaves them, for `amendDelivery`.
const recordedCheck = {
  checkId: 'design.trace',
  describe: 'traces',
  mode: 'advisory' as const,
  codes: [],
  items: [],
  findings: [],
};

function writtenDoer() {
  return writeDoerDelivery(
    testDoer,
    { summary: 'A design', payload: { title: 'x' }, forWorkflow: {} },
    { identity: {}, checks: [recordedCheck] },
  );
}

function writtenReviewer() {
  return writeReviewerVerdict(
    testReviewer,
    { summary: 'Approved', payload: { verdict: 'approve' }, decision: 'approved', comments: '' },
    { identity: {}, attestations: { upstreamConformance: [] } },
  );
}

describe('amendDelivery', () => {
  const check = recordedCheck;
  const doer = writtenDoer;
  const reviewer = writtenReviewer;

  it('keeps the recorded checks the writer was handed under `checks`, and none when handed none', () => {
    expect(recordedChecksIn(doer())).toEqual([check]);
    const none = writeDoerDelivery(
      testDoer,
      { summary: 'A design', payload: { title: 'x' } },
      { identity: {} },
    );
    expect(Object.keys(none)).not.toContain('checks');
  });

  it("adds the framework's later parts, field by field, the empty documents stamped", () => {
    const record = amendDelivery(
      doer(),
      {
        identity: { recordId: 'r1', activityType: 'solution_architect', cycle: 2 },
        upstream: [],
        delivered: { documents: ['design.md'] },
        run: { degraded: false },
        extensions: { proposedAreas: ['pane'] },
      },
      { contract: testDoer },
    );
    expect(record.identity).toEqual({
      side: 'doer',
      recordId: 'r1',
      activityType: 'solution_architect',
      cycle: 2,
    });
    expect(record.delivered).toEqual({
      documents: ['design.md'],
      payloadDigest: payloadDigest({ title: 'x' }),
    });
    const again = amendDelivery(
      record,
      { delivered: { deliveredTree: 'abc' }, run: { validationRecord: {} } },
      { contract: testDoer },
    );
    expect(again.delivered).toEqual({
      documents: ['design.md'],
      payloadDigest: payloadDigest({ title: 'x' }),
      deliveredTree: 'abc',
    });
    expect(again.run).toEqual({ degraded: false, validationRecord: {} });
    const read = readDoerDelivery(again, { extension: testExtension });
    expect(read.read.problems).toEqual([]);
    expect(read.proposedAreas).toEqual(['pane']);
    expect(read.identity.recordId).toBe('r1');
  });

  it('refuses a part, or a field, already written — one writer each — unless it replaces it', () => {
    const record = amendDelivery(
      doer(),
      { delivered: { documents: ['a.md'] } },
      { contract: testDoer },
    );
    refused(() => amendDelivery(record, { delivered: { documents: ['b.md'] } }));
    refused(() => amendDelivery(record, { checks: [check] }));
    // The `checks` part takes one writer per check: the obligation step adds the engine's after the
    // gate's own (plan-review-on-the-shared-doer-reviewer-base 4.1).
    const engine = { ...check, checkId: 'obligation-ledger', mode: 'blocking' as const };
    const withEngine = amendDelivery(record, { checks: [engine] });
    expect(recordedChecksIn(withEngine).map((entry) => entry.checkId)).toEqual([
      'design.trace',
      'obligation-ledger',
    ]);
    refused(() => amendDelivery(withEngine, { checks: [engine] }));
    const verdict = amendDelivery(reviewer(), {
      attestations: { attestedLedgers: { solution_architect: 'd1' } },
    });
    refused(() => amendDelivery(verdict, { attestations: { attestedLedgers: { x: 'd2' } } }));
    refused(() => amendDelivery(verdict, { attestations: { upstreamConformance: [] } }));
    const stamped = amendDelivery(
      verdict,
      { attestations: { upstreamConformance: [] } },
      { replace: ['attestations.upstreamConformance'] },
    );
    expect(stamped.attestations).toEqual({
      upstreamConformance: [],
      attestedLedgers: { solution_architect: 'd1' },
    });
  });

  it("refuses the other side's part, an undeclared extension part, a refused value and a flat record", () => {
    refused(() => amendDelivery(doer(), { failedList: [] }));
    refused(() => amendDelivery(reviewer(), { upstream: [] }));
    refused(() => amendDelivery(doer(), { extensions: { unmappedComponents: 1 } }));
    refused(() => amendDelivery(doer(), { run: { degraded: 'yes' as unknown as boolean } }));
    refused(() =>
      amendDelivery({ shape: 'structured', payload: {} }, { run: { degraded: false } }),
    );
  });
});

// The references a run's record is built on (plan-review-on-the-shared-doer-reviewer-base 3.2,
// 4.3), as the engine stamps them when it closes the record: written by the framework once, and
// never by a key read of the record.
describe('runReferencesAmendment', () => {
  const upstream = [{ level: 'architect', recordId: 'rec-a' }];
  const reviewed = { recordId: 'rec-d', delivered: 'tree-1', upstream };

  it('gives a doer the upstream it was told, or none, and a reviewer what it judged, or nulls', () => {
    expect(runReferencesAmendment(writtenDoer(), { upstream })).toEqual({ upstream });
    expect(runReferencesAmendment(writtenDoer(), {})).toEqual({ upstream: [] });
    expect(runReferencesAmendment(writtenReviewer(), { upstream, reviewed })).toEqual({
      reviewed,
    });
    expect(runReferencesAmendment(writtenReviewer(), { upstream })).toEqual({
      reviewed: { recordId: null, delivered: null, upstream },
    });
  });

  it('leaves a reference the record already holds to its one writer', () => {
    const doer = amendDelivery(writtenDoer(), { upstream });
    expect(runReferencesAmendment(doer, { upstream: [] })).toEqual({});
    const reviewer = amendDelivery(writtenReviewer(), { reviewed });
    expect(runReferencesAmendment(reviewer, {})).toEqual({});
  });

  it('is an amendment the writer takes as it is', () => {
    const doer = amendDelivery(writtenDoer(), runReferencesAmendment(writtenDoer(), { upstream }));
    expect(readDoerDeliveryOf(testDoer, doer)?.upstream).toEqual(upstream);
    const reviewer = amendDelivery(
      writtenReviewer(),
      runReferencesAmendment(writtenReviewer(), { reviewed }),
    );
    expect(readReviewerVerdictOf(testReviewer, reviewer)?.reviewed).toEqual(reviewed);
  });
});
