import { beforeAll, describe, expect, it } from 'vitest';
import { DEVELOPER_SELF_REVIEW } from '../../../src/change-requests/core/activities/developer/self-review.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { NO_SUBMITS } from '../../../src/change-requests/core/domain/submit-evidence.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import {
  outOfBoundsOf,
  reviseScopeFindings,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  activityCompletionChecks,
  READY_FOR_REVIEW_CHECK_ID,
} from '../../../src/change-requests/core/structured-contract/completion/ready-for-review.js';
import {
  SELF_REVIEW_CHECK_ID,
  withWorkBinding,
} from '../../../src/change-requests/core/structured-contract/completion/self-review.js';
import { contractForRun } from '../../../src/change-requests/core/structured-contract/for-run.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  mergeRevise,
  REVISE_STALE_BASE,
} from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { emptyValidationRecord } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

import {
  burdenOf,
  DEVELOPER_ROUND_1,
  DEVELOPER_ROUND_1_READY,
  DEVELOPER_ROUND_2,
  DEVELOPER_ROUND_2_READY,
  EXCHANGE_BASE_RECORD,
  EXCHANGE_FAILED_LIST,
  EXCHANGE_FILES,
  EXCHANGE_FINDING,
  EXCHANGE_REVIEW_RECORD,
  EXCHANGE_TODAY,
  REVIEWER_ROUND_1,
  REVIEWER_ROUND_2,
} from './_multi-round-exchange.js';

const DEVELOPER = 'developer@1';
const CODE_REVIEW = 'code_review@1';

let whole: StructuredContract;
let revise: StructuredContract;
let review: StructuredContract;

function reviseCtx(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    revise: {
      baseRecordId: EXCHANGE_BASE_RECORD,
      baseDigest: payloadDigest(DEVELOPER_ROUND_1_READY),
      basePayload: DEVELOPER_ROUND_1_READY,
      failedList: EXCHANGE_FAILED_LIST,
      ...(extra['baseTree'] !== undefined && { baseTree: extra['baseTree'] }),
    },
    reviewProtocol: { findingProtocol: 2 },
    pathExists: () => true,
    plannedStepIds: ['S1', 'S2'],
    ...(extra['reviseWork'] !== undefined && { reviseWork: extra['reviseWork'] }),
  };
}

function merged(envelope: unknown, ctx = reviseCtx()): unknown {
  const result = mergeRevise(revise, ctx, envelope);
  if (result.kind !== 'merged') throw new Error(JSON.stringify(result));
  return (revise.storedSchema ?? revise.schema).parse(revise.schema.parse(result.payload));
}

function codesOf(envelope: unknown, ctx = reviseCtx()): string[] {
  return reviseScopeFindings(revise, merged(envelope, ctx), ctx).map((finding) => finding.code);
}

function turnAfterSubmit(contract: StructuredContract, submitted: unknown, gateContext: unknown) {
  const record = withWorkBinding(
    emptyValidationRecord(null),
    { digest: payloadDigest(submitted), tree: 'tree' },
    '2026-12-23T00:00:00.000Z',
  );
  const turns = activityCompletionChecks(contract).filter(
    (check) => check.id === SELF_REVIEW_CHECK_ID || check.id === READY_FOR_REVIEW_CHECK_ID,
  );
  return turns.map((check) =>
    check.check({
      validation: record,
      trigger: 'end_turn',
      limits: { followUpsLeft: 1 } as never,
      activityType: 'developer',
      submitTool: 'submit_file_changes',
      submitted,
      gateContext,
      rejections: [],
      submits: NO_SUBMITS,
      finalText: '',
      followUpsSent: [],
      run: { stepParameters: {}, priorOutputs: {} },
    }),
  );
}

beforeAll(async () => {
  resetStructuredContracts();
  registerActivityContracts();
  whole = await contractForRun(DEVELOPER, 'cr', () => Promise.resolve(null), {
    findingProtocol: 2,
  });
  revise = await contractForRun(DEVELOPER, 'cr', () => Promise.resolve(null), {
    revise: true,
    findingProtocol: 2,
  });
  review = await contractForRun(CODE_REVIEW, 'cr', () => Promise.resolve(null), {
    findingProtocol: 2,
  });
});

describe('the Clear and scrolling exchange', () => {
  it('is written in the shapes each role submits', () => {
    expect(whole.schema.safeParse(DEVELOPER_ROUND_1).success).toBe(true);
    expect(whole.schema.safeParse(DEVELOPER_ROUND_1_READY).success).toBe(true);
    expect(revise.advertisedSchema?.safeParse(DEVELOPER_ROUND_2).success).toBe(true);
    expect(revise.advertisedSchema?.safeParse(DEVELOPER_ROUND_2_READY).success).toBe(true);
    expect(review.schema.safeParse(REVIEWER_ROUND_1).success).toBe(true);
    expect(review.schema.safeParse(REVIEWER_ROUND_2).success).toBe(true);
  });

  it('accepts the shared fix with every changed part named', () => {
    expect(codesOf(DEVELOPER_ROUND_2)).toEqual([]);
    expect(codesOf(DEVELOPER_ROUND_2_READY)).toEqual([]);
  });

  it('shows the reviewer the parts changed outside the cited file', () => {
    const ctx = reviseCtx();
    const parts = outOfBoundsOf(revise, merged(DEVELOPER_ROUND_2, ctx), ctx) ?? [];
    expect(parts.map((part) => part.part)).toEqual([EXCHANGE_FILES.scroll, EXCHANGE_FILES.change]);
  });
});

describe('safety outcomes', () => {
  it('refuses a stale base', () => {
    const result = mergeRevise(revise, reviseCtx(), {
      ...DEVELOPER_ROUND_2,
      base: { recordId: EXCHANGE_BASE_RECORD, digest: 'stale' },
    });
    expect(result).toMatchObject({ kind: 'refused', code: REVISE_STALE_BASE });
  });

  it('refuses a revision that leaves a finding unanswered', () => {
    expect(codesOf({ ...DEVELOPER_ROUND_2, responses: [] })).toContain('invalid_finding_response');
  });

  it('shows the reviewer an edit to a tree file the report leaves out', () => {
    const ctx = reviseCtx({
      baseTree: 'tree-1',
      reviseWork: { treeChanges: [{ path: EXCHANGE_FILES.unrelated, status: 'modified' }] },
    });
    expect(codesOf(DEVELOPER_ROUND_2, ctx)).toEqual([]);
    const parts = outOfBoundsOf(revise, merged(DEVELOPER_ROUND_2, ctx), ctx) ?? [];
    expect(parts.map((part) => part.part)).toContain(EXCHANGE_FILES.unrelated);
  });

  it('keeps an unrelated change visible to the reviewer', () => {
    const ctx = reviseCtx({
      baseTree: 'tree-1',
      reviseWork: { treeChanges: [{ path: EXCHANGE_FILES.unrelated, status: 'modified' }] },
    });
    const envelope = {
      ...DEVELOPER_ROUND_2,
      fixes: [
        ...DEVELOPER_ROUND_2.fixes,
        {
          part: EXCHANGE_FILES.unrelated,
          entries: [EXCHANGE_FINDING.id],
          reason: 'The theme reads the scroll helper.',
        },
      ],
      responses: [
        {
          ...DEVELOPER_ROUND_2.responses[0],
          parts: [...(DEVELOPER_ROUND_2.responses[0]?.parts ?? []), EXCHANGE_FILES.unrelated],
        },
      ],
    };
    const parts = outOfBoundsOf(revise, merged(envelope, ctx), ctx) ?? [];
    expect(parts.map((part) => part.part)).toContain(EXCHANGE_FILES.unrelated);
  });

  it('accepts a dispute that edits nothing', () => {
    const envelope = {
      base: DEVELOPER_ROUND_2.base,
      edits: [],
      fixes: [],
      steps: DEVELOPER_ROUND_2.steps,
      responses: [
        {
          id: EXCHANGE_FINDING.id,
          status: 'disputed',
          proof: 'The request covers Clear only.',
          parts: [],
        },
      ],
    };
    expect(codesOf(envelope)).toEqual([]);
  });

  it('refuses an approval that carries a blocking finding', () => {
    expect(review.schema.safeParse({ ...REVIEWER_ROUND_1, verdict: 'approve' }).success).toBe(
      false,
    );
  });
});

describe("today's reporting burden", () => {
  it('takes a changed part with no fixes row', () => {
    const fixes = DEVELOPER_ROUND_2.fixes.filter((row) => row.part !== EXCHANGE_FILES.clear);
    expect(codesOf({ ...DEVELOPER_ROUND_2, fixes })).toEqual([]);
    expect(codesOf({ ...DEVELOPER_ROUND_2, fixes: [] })).toEqual([]);
  });

  it('takes one fix as the answer to a finding with no file list and no edits', () => {
    const envelope = {
      base: DEVELOPER_ROUND_2.base,
      steps: DEVELOPER_ROUND_2.steps,
      responses: [
        { id: EXCHANGE_FINDING.id, status: 'fixed', proof: 'Both paths share one helper.' },
      ],
    };
    const ctx = reviseCtx({
      baseTree: 'tree-1',
      reviseWork: { treeChanges: [{ path: EXCHANGE_FILES.scroll, status: 'modified' }] },
    });
    expect(codesOf(envelope, ctx)).toEqual([]);
  });

  it('takes one shared fix, outside every cited file, as the answer to two findings', () => {
    const [first] = EXCHANGE_FAILED_LIST;
    if (first === undefined) throw new Error('fixture has no finding');
    const second = findingOrigin(EXCHANGE_REVIEW_RECORD, 'f2');
    const ctx = reviseCtx({
      baseTree: 'tree-1',
      reviseWork: { treeChanges: [{ path: EXCHANGE_FILES.scroll, status: 'added' }] },
    });
    Object.assign(ctx['revise'] as object, {
      failedList: [
        first,
        { ...first, findingId: 'f2', origin: second, anchor: `${EXCHANGE_FILES.change}:9` },
      ],
    });
    const envelope = {
      base: DEVELOPER_ROUND_2.base,
      responses: [
        { id: EXCHANGE_FINDING.id, status: 'fixed', proof: 'Clear calls the shared helper.' },
        { id: second.id, status: 'fixed', proof: 'A question change calls the same helper.' },
      ],
    };
    expect(codesOf(envelope, ctx)).toEqual([]);
    const payload = merged(envelope, ctx) as { fixes?: unknown[]; steps?: unknown[] };
    expect(payload.fixes ?? []).toEqual([]);
    expect(outOfBoundsOf(revise, payload, ctx)?.map((part) => part.part)).toEqual([
      EXCHANGE_FILES.scroll,
    ]);
    expect(codesOf({ ...envelope, responses: envelope.responses.slice(0, 1) }, ctx)).toContain(
      'invalid_finding_response',
    );
  });

  it('takes a broader dependency reported as blocked, with no change', () => {
    const envelope = {
      base: DEVELOPER_ROUND_2.base,
      responses: [
        {
          id: EXCHANGE_FINDING.id,
          status: 'blocked',
          proof: 'Resetting on every change needs the list component to expose its scroll owner.',
        },
      ],
    };
    const ctx = reviseCtx({ baseTree: 'tree-1', reviseWork: { treeChanges: [] } });
    expect(codesOf(envelope, ctx)).toEqual([]);
  });

  it('refuses a finding called fixed when the tree did not change', () => {
    const envelope = {
      base: DEVELOPER_ROUND_2.base,
      steps: DEVELOPER_ROUND_2.steps,
      responses: [{ id: EXCHANGE_FINDING.id, status: 'fixed', proof: 'It is fixed.' }],
    };
    const ctx = reviseCtx({ baseTree: 'tree-1', reviseWork: { treeChanges: [] } });
    expect(codesOf(envelope, ctx)).toContain('invalid_finding_response');
  });

  it('asks the developer one self-review after an accepted submit, and no ready turn', () => {
    const first = turnAfterSubmit(whole, DEVELOPER_ROUND_1, { plannedStepIds: [] });
    expect(first.map((finding) => finding?.checkId)).toStrictEqual([SELF_REVIEW_CHECK_ID]);
    expect(first[0]?.message).toContain(DEVELOPER_SELF_REVIEW.ask);
    expect(first[0]?.issued).toBeUndefined();
    const ctx = reviseCtx();
    const second = turnAfterSubmit(revise, merged(DEVELOPER_ROUND_2, ctx), ctx);
    expect(second.map((finding) => finding?.checkId)).toStrictEqual([SELF_REVIEW_CHECK_ID]);
  });

  it('counts what each role writes', () => {
    expect({
      developer: burdenOf(EXCHANGE_TODAY, 'developer'),
      reviewer: burdenOf(EXCHANGE_TODAY, 'reviewer'),
    }).toMatchInlineSnapshot(`
      {
        "developer": {
          "fields": 154,
          "handoffs": 4,
          "repeated": 73,
        },
        "reviewer": {
          "fields": 38,
          "handoffs": 2,
          "repeated": 3,
        },
      }
    `);
  });
});
