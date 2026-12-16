// verified-review-cycle 3.3 — a claim kind is verified by reading only if the bench admitted it
// (`claim-reading-admission.ts`, the one list). The verifier check consults the list: a claim left
// for reading of a kind not admitted is not sent, and is recorded `undeterminable`, `not_admitted`.
// The claim catalogue carries what each claim is worth as evidence (`settled` by the deterministic
// checks, `admitted` by its kind) as data, and the conformance rule refuses a `must` resting on a
// claim that is neither — at the submit gate, through the one judgement. A claim the deterministic
// checks settle is citable whatever its kind.
//
// The list itself is the bench's to set; these specs hold the machinery to it with a stand-in
// (`admit.fn`), and one spec reads the real list.

/* eslint-disable security/detect-non-literal-fs-filename -- the temp worktree the spec makes */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Claim, DocumentConformance } from '@rogo/api-schemas';
import { CLAIM_KINDS } from '@rogo/api-schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { ReviewProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { claimCatalogueFor } from '../../../src/change-requests/core/structured-contract/claim-catalogue.js';
import { resolveClaimFacts } from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import * as admission from '../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js';
import { claimVerifierCheckOf } from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import type {
  CompletionContext,
  CompletionWorkspace,
  WorkspaceClaimVerifyRequest,
} from '../../../src/change-requests/core/structured-contract/completion/completion-check.js';
import type { SubmitGateContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  judgedGateContext,
  judgeGate,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { withUpstreamClaims } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { createValidationRecordStore } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { createSubmitReader } from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type { DocumentProfileEntry } from '../../../src/governance/core/document-driven-governance/profile.js';
import { documentConformanceReason } from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import type { LedgerGateFields } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { ledgerContextOf } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { CLAIMS_SECTION } from '../../../src/shared/core/domain/citation/index.js';

// The admission the code under test reads: the real list, unless a spec stands one in.
const admit = vi.hoisted(() => ({ fn: null as ((kind: string) => boolean) | null }));
vi.mock(
  '../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js')
      >();
    return {
      ...actual,
      readingAdmitted: (kind: string) =>
        admit.fn === null ? actual.readingAdmitted(kind) : admit.fn(kind),
    };
  },
);

afterEach(() => {
  admit.fn = null;
});

const SUBJECT = 'src/trace/recordAgentTrace.ts';
const SOURCE =
  'export async function recordAgentTrace(run) {\n  await recordRequests(run);\n  await recordTurns(run);\n}\n';

// Left for reading by the deterministic checks (`needs_reading`).
const ORDER: Claim = {
  id: 'k1',
  kind: 'order',
  statement: '`recordRequests` runs before `recordTurns`.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: ['recordRequests', 'recordTurns'],
};
// Settled by them (`holds`).
const EXISTS: Claim = {
  id: 'k2',
  kind: 'exists',
  statement: '`recordAgentTrace` is declared in the trace module.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: true,
};

describe('the admission list', () => {
  it('names only claim kinds, and the real list is what the verifier check routes by', () => {
    for (const kind of admission.READING_ADMITTED_KINDS) expect(CLAIM_KINDS).toContain(kind);
    for (const kind of CLAIM_KINDS) {
      expect(admission.readingAdmitted(kind)).toBe(admission.READING_ADMITTED_KINDS.has(kind));
    }
  });
});

// ── the verifier check ───────────────────────────────────────────────────────

const CONTRACT = {
  activityType: 'detailed_design',
  reviewProtocol: { side: 'doer', claimsOf: (payload: { claims: Claim[] }) => payload.claims },
} as never;

function workspace(): { workspace: CompletionWorkspace; asked: WorkspaceClaimVerifyRequest[] } {
  const asked: WorkspaceClaimVerifyRequest[] = [];
  return {
    asked,
    workspace: {
      verification: () => Promise.reject(new Error('not used')),
      readFiles: (paths) =>
        Promise.resolve(
          paths.map((one) =>
            one === SUBJECT
              ? { path: one, content: SOURCE }
              : { path: one, content: null, notChecked: 'absent' as const },
          ),
        ),
      verifyClaims: (request) => {
        asked.push(request);
        return Promise.resolve({
          ok: true,
          verifier: { agent: 'a', model: 'm', promptVersion: 'claim-verifier@1' },
          verifications: request.items.map((item) => ({
            claimId: item.claimId,
            verdict: 'holds' as const,
            answer: 'recordRequests',
            premises: [],
            evidence: [{ path: SUBJECT, line: 2 }],
            filesRead: [SUBJECT],
          })),
        });
      },
    },
  };
}

function completion(claims: Claim[]): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'detailed_design',
    submitTool: 'submit_detailed_design',
    submitted: { claims },
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: '',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    limits: defaultHeadlessRunCaps(),
  };
}

describe('the verifier check consults the list', () => {
  it('a claim left for reading of a kind not admitted is not sent: recorded as an assumption', async () => {
    admit.fn = () => false;
    const store = createValidationRecordStore({ activityRecordId: 'ar-1', state: {} });
    const check = claimVerifierCheckOf(CONTRACT, { validation: store });
    const { workspace: ws, asked } = workspace();
    expect(await check?.check(completion([ORDER, EXISTS]), ws)).toBeNull();
    expect(asked).toEqual([]);
    const verdicts = store.read().claimVerdicts ?? [];
    expect(verdicts.map((v) => [v.claimId, v.method, v.verdict, v.verifier])).toEqual([
      ['k1', 'deterministic', 'undeterminable', null],
      ['k2', 'deterministic', 'holds', null],
    ]);
    expect(verdicts[0]?.reason).toMatch(
      /^not_admitted: `order` claims are not verified by reading/,
    );
    // Unchanged inputs: it stands, and is not recorded again.
    await check?.check(completion([ORDER, EXISTS]), ws);
    expect(store.read().claimVerdicts).toHaveLength(2);
  });

  it('an admitted kind is sent to reading; the settled claim never is', async () => {
    admit.fn = (kind) => kind === 'order';
    const store = createValidationRecordStore({ activityRecordId: 'ar-1', state: {} });
    const check = claimVerifierCheckOf(CONTRACT, { validation: store });
    const { workspace: ws, asked } = workspace();
    await check?.check(completion([ORDER, EXISTS]), ws);
    expect(asked.map((request) => request.items.map((item) => item.claimId))).toEqual([['k1']]);
    expect((store.read().claimVerdicts ?? []).map((v) => [v.claimId, v.method])).toEqual([
      ['k2', 'deterministic'],
      ['k1', 'reading'],
    ]);
  });
});

// ── the catalogue ────────────────────────────────────────────────────────────

describe('the catalogue carries each claim’s worth as evidence', () => {
  it('own claims: settled on the submit’s facts, admitted by kind; not known without facts', async () => {
    admit.fn = (kind) => kind === 'exists';
    const dir = await worktree();
    try {
      const facts = await resolveClaimFacts([ORDER, EXISTS], {
        reader: createSubmitReader(dir),
        areaIndex: () => Promise.resolve(null),
      });
      const written = [{ path: DESIGN, content: DESIGN_CONTENT }];
      const contract = { activityType: 'detailed_design', reviewProtocol: ADAPTER };
      const payload = { rows: [], claims: [ORDER, EXISTS] };
      const catalogue = claimCatalogueFor(contract, payload, written, undefined, facts);
      expect([catalogue.get('k1'), catalogue.get('k2')]).toMatchObject([
        { settled: false, admitted: false },
        { settled: true, admitted: true },
      ]);
      const unknown = claimCatalogueFor(contract, payload, written, new Map()).get('k1');
      expect(unknown?.admitted).toBe(false);
      expect(unknown).not.toHaveProperty('settled');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('upstream claims: settled on the verdict record their delivery carries', () => {
    admit.fn = () => false;
    const prior = priorOutputs([
      { claimId: 'k1', method: 'reading', verdict: 'holds' },
      { claimId: 'k2', method: 'deterministic', verdict: 'holds' },
    ]);
    const ctx = withUpstreamClaims(PLANNER, built(), prior, lookup);
    const claims = ctx.documents?.claims;
    expect(claims?.get('detailed_design/k1')).toMatchObject({ settled: false, admitted: false });
    expect(claims?.get('detailed_design/k2')).toMatchObject({ settled: true, admitted: false });
    // A delivery stored before the record: not known.
    const old = withUpstreamClaims(PLANNER, built(), priorOutputs(), lookup);
    expect(old.documents?.claims?.get('detailed_design/k1')).not.toHaveProperty('settled');
  });
});

// ── the conformance rule, at the submit gate ─────────────────────────────────

const DESIGN = '_rogo/changes/cr-7/design/detailed-design.md';
const DESIGN_CONTENT = `# CR-7\n\n## Approach\n\nText.\n\n## ${CLAIMS_SECTION}\n\n| k1 | order |\n| k2 | exists |\n`;
const PLAN = '_rogo/changes/cr-7/plan/plan.md';
const CHECKLIST = 'check.side-effects';

const schema = z.object({ rows: z.array(z.unknown()), claims: z.array(z.unknown()).optional() });
type Payload = z.infer<typeof schema>;

const ADAPTER = {
  side: 'doer',
  anchorKinds: [],
  claimsOf: (payload: Payload) => (payload.claims ?? []) as never[],
} as unknown as ReviewProtocolAdapter<Payload, LedgerGateFields>;

function doer(
  activityType: string,
  written: { path: string; content: string },
): SubmitGateContract<Payload, LedgerGateFields> & { activityType: string } {
  return {
    id: `${activityType}@1`,
    activityType,
    submitTool: `submit_${activityType}`,
    schema,
    gate: () => null,
    answersObligations: {
      answersOf: (payload) => payload.rows as DocumentConformance[],
      citablePaths: () => [written],
      contextOf: ledgerContextOf,
    },
    reviewProtocol: ADAPTER,
  };
}

const DESIGNER = doer('detailed_design', { path: DESIGN, content: DESIGN_CONTENT });
const PLANNER = doer('release_plan', { path: PLAN, content: '# Plan\n\n## P1\n\nStep.\n' });

const lookup = (contractId: string) =>
  contractId === 'detailed_design@1'
    ? { readPayload: (payload: unknown) => payload, reviewProtocol: ADAPTER as never }
    : null;

function priorOutputs(verdicts?: unknown[]) {
  return {
    detailed_design: {
      contractId: 'detailed_design@1',
      payload: { rows: [], claims: [ORDER, EXISTS] },
      documents: [DESIGN],
      renderedDocuments: {
        'detailed-design.md': DESIGN_CONTENT.slice(DESIGN_CONTENT.indexOf('## ')),
      },
      ...(verdicts !== undefined && { claimVerdicts: verdicts }),
    },
  };
}

// The checklist: one `must` (blocking), or an `explain` (advisory), answered by a citation.
function checklist(severity: DocumentProfileEntry['severity']): DocumentProfileEntry {
  const items = '## Items\n\n1. **Effects.** Every side effect the change has.\n';
  return {
    id: CHECKLIST,
    title: 'Side effects',
    description: 'A test checklist.',
    kind: 'checklist',
    status: 'active',
    concerns: ['architecture'],
    activities: { designer: 'Answer each item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity,
    evidence: 'cite_file',
    answeredInWork: false,
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/checklists/${CHECKLIST}.md`,
    body: items,
    bodySections: [{ heading: 'Items', content: items }],
    statement: items,
    digest: documentDigest(CHECKLIST, items, severity, ''),
    matchedBy: ['detailed_design', 'release_plan'],
  };
}

function built(severity: DocumentProfileEntry['severity'] = 'blocking'): LedgerGateFields {
  return {
    documents: {
      profile: {
        schemaVersion: 1,
        profileDigest: 'abcd1234abcd1234',
        warnings: [],
        entries: [checklist(severity)],
      },
      pathExists: () => false,
      acceptedDecisionIds: [],
    },
  };
}

function payload(locator: string): Payload {
  return {
    rows: [{ documentId: CHECKLIST, status: 'holds', items: [{ n: 1, status: 'holds', locator }] }],
    claims: [ORDER, EXISTS],
  };
}

// The planner's answer: the checklist held, citing `locator`; it states no claims of its own.
function plan(locator: string): Payload {
  return {
    rows: [{ documentId: CHECKLIST, status: 'holds', items: [{ n: 1, status: 'holds', locator }] }],
  };
}

async function worktree(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rogo-admission-'));
  await mkdir(path.join(dir, 'src/trace'), { recursive: true });
  await writeFile(path.join(dir, SUBJECT), SOURCE);
  return dir;
}

// The submit gate's judgement on a worktree, as the engine makes it: the context built with the
// upstream claims, the submission's evidence and claim facts read off the worktree, one judgement.
async function judged(
  submitted: Payload,
  ctx: LedgerGateFields = built(),
  contract = DESIGNER,
): Promise<{ codes: string[]; reason: string }> {
  const dir = await worktree();
  try {
    const prepared = withUpstreamClaims(contract, ctx, {}, lookup);
    const gateCtx = await judgedGateContext(contract, submitted, prepared, dir);
    const verdict = judgeGate(contract, submitted, gateCtx);
    return { codes: verdict?.codes ?? [], reason: verdict?.reason ?? '' };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('a must rests on truth claims only', () => {
  it('a must answer citing a claim neither settled nor admitted is refused, saying why', async () => {
    admit.fn = () => false;
    const refused = await judged(payload('claim:k1'));
    expect(refused.codes).toEqual(['obligation_claim_assumed']);
    expect(refused.reason).toContain('claim:k1');
    expect(refused.reason).toContain('only your assumption');
    expect(refused.reason).toContain('cite the code that shows it');
  });

  it('the same claim is citable once its kind is admitted', async () => {
    admit.fn = (kind) => kind === 'order';
    expect((await judged(payload('claim:k1'))).codes).toEqual([]);
  });

  it('a claim the deterministic checks settled is citable, whatever its kind', async () => {
    admit.fn = () => false;
    expect((await judged(payload('claim:k2'))).codes).toEqual([]);
  });

  it('only a must: an explain answered by an assumption is not refused for it', async () => {
    admit.fn = () => false;
    expect((await judged(payload('claim:k1'), built('advisory'))).codes).not.toContain(
      'obligation_claim_assumed',
    );
  });

  it('an upstream claim settled by reading but of a kind not admitted is refused; a settled one is not', async () => {
    admit.fn = () => false;
    const prior = priorOutputs([
      { claimId: 'k1', method: 'reading', verdict: 'holds' },
      { claimId: 'k2', method: 'deterministic', verdict: 'holds' },
    ]);
    const prepared = withUpstreamClaims(PLANNER, built(), prior, lookup);
    const codes = async (locator: string) => {
      const gateCtx = await judgedGateContext(PLANNER, plan(locator), prepared);
      return judgeGate(PLANNER, plan(locator), gateCtx)?.codes ?? [];
    };
    expect(await codes('claim:detailed_design/k1')).toEqual(['obligation_claim_assumed']);
    expect(await codes('claim:detailed_design/k2')).toEqual([]);
  });

  it('flags not known — a catalogue built without them — are not checked', () => {
    const ctx = built().documents;
    if (ctx === undefined) throw new Error('no documents context');
    const catalogue = new Map([
      [
        'k1',
        {
          id: 'k1',
          producer: 'detailed_design',
          own: true,
          kind: 'order',
          statement: 's',
          subject: { path: SUBJECT },
          locators: [],
          rendered: { path: DESIGN, section: CLAIMS_SECTION },
        },
      ],
    ]);
    const rows = payload('claim:k1').rows as DocumentConformance[];
    expect(documentConformanceReason(rows, { ...ctx, claims: catalogue })).toBeNull();
  });
});
