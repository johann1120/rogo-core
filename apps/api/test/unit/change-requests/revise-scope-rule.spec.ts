// The revise scope rule (obligation-list-review-and-scoped-revision 3.4, 3.5, decision 2): a revise
// changes only what its failed list bounds; a part outside needs a `fixes` row with a reason, and
// is then delivered as `outOfBounds` — shown to the reviewer, re-owing the obligations citing it —
// never refused. Refused when such a part has no row or no reason. Each edit names the findings it
// fixes (verified-review-cycle 5.4): a changed part inside the bound — or any, when nothing bounds
// the round — with no `fixes` row naming a failed entry is refused `revise_edit_without_fixes`.
// Keyed on the doer adapter, through `judgeGate`; the code's changes are read from the work tree
// against the base's delivered tree (real git), not from self-reported `fileChanges`.
// Its real-process cases are `revise-scope-rule.process.spec.ts`, in the `real` project (_plans/fake-only-build-gate.md).

import type { DocumentConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import { releasePlanProtocol } from '../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { reviseOf } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import type { ReviseScopeContract } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  outOfBoundsOf,
  PERSON_REASON,
  REVISE_EDIT_WITHOUT_FIXES,
  REVISE_OUT_OF_BOUNDS,
  reviseScopeFindings,
  reviseScopeOf,
  TREE_REASON,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import type { StructuredOutput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  judgeGate,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import {
  producerLedgersOf,
  producersOf,
  reowedObligationIds,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { ObligationGateContext } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import type { IGitService } from '../../../src/shared/core/ports/GitService.port.js';

// ── fixtures ─────────────────────────────────────────────────────────────────

type Payload = Record<string, unknown>;

interface Ctx {
  revise?: ReviseBase;
  reviseWork?: unknown;
  documents?: unknown;
  submittedBy?: 'agent' | 'person';
}

const LEDGER = {
  digest: '0123456789abcdef',
  obligations: [1, 2, 3].map((n) => ({
    id: `doc-x#${String(n)}`,
    documentId: 'doc-x',
    n,
    level: 'must',
    text: `obligation ${String(n)}`,
    evidence: 'quote_line',
    digest: `0000000${String(n)}`,
  })),
};

// A doer contract over plain payloads: the real adapter, answers read from `documentConformance`.
type TestContract = ReviseScopeContract<Payload, Ctx> & {
  gate(payload: Payload, ctx: Ctx): string | null;
  toOutput(payload: Payload, ctx: Ctx): StructuredOutput;
};

function contractOf(adapter: unknown, writesWorktree = false): TestContract {
  return {
    reviewProtocol: adapter as DoerProtocolAdapter<Payload, Ctx>,
    answersObligations: {
      answersOf: (payload) => (payload['documentConformance'] ?? []) as DocumentConformance[],
      contextOf: (ctx) =>
        ({
          submittedBy: ctx.submittedBy ?? 'agent',
          answers: ctx.documents,
          attestation: { producers: [], pathExists: null },
        }) as unknown as ObligationGateContext,
    },
    ...(writesWorktree && { writesWorktree: true }),
    gate: () => null,
    toOutput: (payload) => ({
      shape: 'structured',
      contractId: 'x@1',
      payload,
      documents: [],
      summary: '',
    }),
  };
}

function reviewerEntry(obligationId: string, anchor: string | null): FailedEntry {
  return {
    source: 'reviewer',
    reviewer: 'code_review_l1',
    producer: 'developer',
    obligationId,
    ledgerDigest: 'd1',
    deliveryRecordId: 'rec-base',
    reason: 'does not hold',
    toHold: 'make it hold',
    anchor,
    findingId: 'f1',
  };
}

function ctxOf(
  basePayload: Payload,
  failedList: FailedEntry[],
  extra: Partial<ReviseBase> = {},
): Ctx {
  return {
    revise: {
      baseRecordId: 'rec-base',
      baseDigest: 'digest-base',
      basePayload,
      failedList,
      ...extra,
    },
    documents: { profile: null, ledger: LEDGER, pathExists: null, acceptedDecisionIds: [] },
  };
}

function change(filePath: string, reason = 'why'): Payload {
  return { filePath, operation: 'modify', reason };
}

function answers(...items: { n: number; locator: string; judgeReply?: string }[]): Payload[] {
  return [
    {
      documentId: 'doc-x',
      status: 'holds',
      items: items.map((item) => ({ status: 'holds', ...item })),
    },
  ];
}

const BASE_ANSWERS = answers(
  { n: 1, locator: 'src/a.ts:3 — const a' },
  { n: 2, locator: 'src/b.ts:3 — const b' },
  { n: 3, locator: 'src/c.ts:1 — const c' },
);

const devBase: Payload = {
  fileChanges: [change('src/a.ts'), change('src/b.ts')],
  documentConformance: BASE_ANSWERS,
};

const editingDoer = { ...developerProtocol, workFromTree: false };
const developer = contractOf(editingDoer);
const disputeA = reviewerEntry('doc-x#1', 'src/a.ts:14');
const disputeAId = failedEntryId(disputeA, 0);

describe('authored governance in the delivered revise tree', () => {
  it.each([
    '_rogo/architecture/run.md',
    'apps/api/_rogo/policy.yaml',
    '_rogo/decisions/authored.md',
  ])('counts an unreported edit to %s against the failed bounds', (file) => {
    const context = {
      ...ctxOf(devBase, [disputeA], { baseTree: 'tree-base' }),
      reviseWork: { treeChanges: [{ path: file, op: 'M' }] },
    };
    const findings = reviseScopeFindings(contractOf(editingDoer, true), devBase, context);
    expect(
      findings.some(
        (finding) => finding.code === REVISE_OUT_OF_BOUNDS && finding.reason.includes(file),
      ),
    ).toBe(true);
  });

  it.each([
    '_rogo/architecture/run.md',
    'apps/api/_rogo/policy.yaml',
    '_rogo/decisions/authored.md',
  ])('a doer read from the tree: an edit to %s is shown to the reviewer, never refused', (file) => {
    const context = {
      ...ctxOf(devBase, [disputeA], { baseTree: 'tree-base' }),
      reviseWork: { treeChanges: [{ path: file, op: 'M' }] },
    };
    const contract = contractOf(developerProtocol, true);
    expect(reviseScopeFindings(contract, devBase, context)).toEqual([]);
    expect(outOfBoundsOf(contract, devBase, context)).toEqual([
      { part: file, entries: [], reason: TREE_REASON, reowes: [] },
    ]);
  });

  it('a doer read from the tree: a changed file nobody mentioned re-owes the obligations citing it', () => {
    const context = {
      ...ctxOf(devBase, [disputeA], { baseTree: 'tree-base' }),
      reviseWork: { treeChanges: [{ path: 'src/b.ts', status: 'modified' }] },
    };
    expect(outOfBoundsOf(contractOf(developerProtocol, true), devBase, context)).toEqual([
      { part: 'src/b.ts', entries: [], reason: TREE_REASON, reowes: ['doc-x#2'] },
    ]);
  });

  it('continues to omit generated CR exports from the same tree bounds', () => {
    const context = {
      ...ctxOf(devBase, [disputeA], { baseTree: 'tree-base' }),
      reviseWork: {
        treeChanges: [
          { path: '_rogo/change-requests/CR-23-readme/steps/review/cycle-1/output.md', op: 'A' },
        ],
      },
    };
    expect(reviseScopeFindings(contractOf(developerProtocol, true), devBase, context)).toEqual([]);
  });
});
// The `fixes` row an edit of a part names its entries in (5.4).
function fixed(part: string, entries: string[] = [disputeAId], reason = 'fixes it'): Payload {
  return { part, entries, reason };
}
const fixA = fixed('src/a.ts');

// ── the rule ─────────────────────────────────────────────────────────────────

describe('revise scope rule', () => {
  it('keeps both files in scope for one origin and rejects forged or duplicated fixes', () => {
    if (disputeA.source !== 'reviewer') throw new Error('missing dispute');
    const origin = findingOrigin('review-1', 'f1');
    const entry = { ...disputeA, origin, files: ['src/a.ts', 'src/b.ts:4'] };
    const ctx = ctxOf(devBase, [entry]);
    const edit = {
      ...devBase,
      fileChanges: [change('src/a.ts'), change('src/b.ts', 'fixed')],
      fixes: [fixed('src/b.ts', [origin.id])],
    };
    expect(reviseScopeFindings(developer, edit, ctx)).toEqual([]);
    expect(reviseScopeOf(developer, edit, ctx)?.outside).toEqual([]);
    for (const invalid of [
      [origin.id, origin.id],
      [origin.id, 'foreign'],
    ]) {
      const next = { ...edit, fixes: [...edit.fixes, fixed('src/a.ts', invalid)] };
      expect(reviseScopeFindings(developer, next, ctx)).toContainEqual(
        expect.objectContaining({ code: 'invalid_finding_reference' }),
      );
    }
    const mixed = ctxOf(devBase, [{ ...entry, origin: { ...origin, recordId: 'another' } }]);
    expect(reviseScopeFindings(developer, edit, mixed)).toContainEqual(
      expect.objectContaining({ code: 'invalid_finding_reference' }),
    );
  });
  it('passes an edit inside the failed entry’s bound, and stamps an empty outOfBounds', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    const next = {
      ...devBase,
      fileChanges: [change('src/a.ts', 'fixed'), change('src/b.ts')],
      fixes: [fixA],
    };
    expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
    expect(judgeGate(developer, next, ctx)).toBeNull();
    expect(outputOf(developer, next, ctx)['outOfBounds']).toEqual([]);
  });

  it('refuses an edit inside the bound with no fixes row naming the entries it fixes (5.4)', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    const edit = { ...devBase, fileChanges: [change('src/a.ts', 'fixed'), change('src/b.ts')] };
    for (const fixes of [[], [fixed('src/a.ts', [])], [fixed('src/a.ts', ['reviewer:x:y'])]]) {
      const next = { ...edit, fixes };
      const findings = reviseScopeFindings(developer, next, ctx);
      expect(findings.map((finding) => finding.code)).toEqual([REVISE_EDIT_WITHOUT_FIXES]);
      expect(findings[0]?.reason).toContain('`src/a.ts`');
      expect(findings[0]?.reason).toContain(disputeAId);
      expect(judgeGate(developer, next, ctx)?.codes).toContain(REVISE_EDIT_WITHOUT_FIXES);
    }
    // A row naming no entry of this list is named as not counting.
    const [finding] = reviseScopeFindings(
      developer,
      { ...edit, fixes: [fixed('src/a.ts', [])] },
      ctx,
    );
    expect(finding?.reason).toContain('do not count');
    // A person is never refused for it.
    expect(reviseScopeFindings(developer, edit, { ...ctx, submittedBy: 'person' })).toEqual([]);
  });

  it('an edit outside every target with a reason passes, stamped changed for the reviewer (5.4)', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    const next = {
      ...devBase,
      fileChanges: [change('src/a.ts', 'fixed'), change('src/b.ts', 'its type moved')],
      fixes: [fixA, fixed('src/b.ts', [disputeAId], 'a.ts calls b.ts')],
    };
    expect(judgeGate(developer, next, ctx)).toBeNull();
    // Only the part outside is stamped: the reviewer reviews it as changed.
    expect(outputOf(developer, next, ctx)['outOfBounds']).toEqual([
      { part: 'src/b.ts', entries: [disputeAId], reason: 'a.ts calls b.ts', reowes: ['doc-x#2'] },
    ]);
  });

  it('a finding’s target part is in bounds, beside its anchor (5.2, 5.4)', () => {
    const targeted: FailedEntry = {
      ...(disputeA as Extract<FailedEntry, { source: 'reviewer' }>),
      anchor: null,
      target: 'src/b.ts',
    };
    const ctx = ctxOf(devBase, [targeted]);
    const id = failedEntryId(targeted, 0);
    const next = {
      ...devBase,
      fileChanges: [change('src/a.ts'), change('src/b.ts', 'fixed')],
      fixes: [fixed('src/b.ts', [id])],
    };
    expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
    expect(outOfBoundsOf(developer, next, ctx)).toEqual([]);
  });

  it('refuses an out-of-bounds edit with no fixes row, naming the part and what is permitted', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    const next = { ...devBase, fileChanges: [change('src/a.ts'), change('src/b.ts', 'rewritten')] };
    const findings = reviseScopeFindings(developer, next, ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.code).toBe(REVISE_OUT_OF_BOUNDS);
    expect(findings[0]?.reason).toContain('`src/b.ts`');
    expect(findings[0]?.reason).toContain('`src/a.ts`');
    expect(findings[0]?.reason).toContain(disputeAId);
    expect(judgeGate(developer, next, ctx)?.codes).toContain(REVISE_OUT_OF_BOUNDS);
  });

  it('passes it with a fixes row and a reason: recorded as outOfBounds, re-owing what cites it', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    const next = {
      ...devBase,
      fileChanges: [change('src/a.ts'), change('src/b.ts', 'rewritten')],
      fixes: [
        { part: 'src/b.ts', entries: [disputeAId], reason: 'a.ts calls b.ts; its type moved' },
      ],
    };
    expect(judgeGate(developer, next, ctx)).toBeNull();
    const output = outputOf(developer, next, ctx);
    expect(output['outOfBounds']).toEqual([
      {
        part: 'src/b.ts',
        entries: [disputeAId],
        reason: 'a.ts calls b.ts; its type moved',
        reowes: ['doc-x#2'],
      },
    ]);

    // The reviewer reads it off the producer's output, owes the citing obligation again and is
    // shown the part, its reason and what to re-check.
    const priorOutputs = { developer: { ...output, obligationLedger: LEDGER } };
    const [producer] = producersOf(priorOutputs);
    expect(producer === undefined ? [] : reowedObligationIds(producer)).toEqual(['doc-x#2']);
    const profile = {
      entries: [],
      truncated: [],
      rowsOwed: false,
      ledgersOwed: producerLedgersOf(priorOutputs),
    } as unknown as DocumentProfile;
    const shown = renderDocumentsSection(profile, 'code_review_l1', 'reviewer') ?? '';
    expect(shown).toContain('changed these outside what its failed list named');
    expect(shown).toContain(
      `- \`src/b.ts\` — for \`${disputeAId}\`: "a.ts calls b.ts; its type moved"; re-check \`doc-x#2\``,
    );
  });

  it('refuses a fixes row with no reason, or naming no failed entry of this list', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    for (const row of [
      { part: 'src/b.ts', entries: [disputeAId], reason: '  ' },
      { part: 'src/b.ts', entries: ['reviewer:developer:doc-x#9'], reason: 'needed' },
      { part: 'src/b.ts', entries: [], reason: 'needed' },
    ]) {
      const next = {
        ...devBase,
        fileChanges: [change('src/a.ts'), change('src/b.ts', 'rewritten')],
        fixes: [row],
      };
      const [finding] = reviseScopeFindings(developer, next, ctx);
      expect(finding?.code).toBe(REVISE_OUT_OF_BOUNDS);
      expect(finding?.reason).toContain('do not count');
    }
  });

  it('never refuses a person: the part outside is recorded with no reason of its own', () => {
    const base = ctxOf(devBase, [disputeA]);
    const ctx: Ctx = {
      ...base,
      documents: { ...(base.documents as object) },
      submittedBy: 'person',
    };
    const next = { ...devBase, fileChanges: [change('src/a.ts'), change('src/b.ts', 'by hand')] };
    expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
    expect(outOfBoundsOf(developer, next, ctx)).toEqual([
      { part: 'src/b.ts', entries: [], reason: PERSON_REASON, reowes: ['doc-x#2'] },
    ]);
  });

  it('only failed answers may change: another changed answer is out of bounds, by obligation', () => {
    const ctx = ctxOf(devBase, [disputeA]);
    const failedAnswer = {
      ...devBase,
      documentConformance: answers(
        { n: 1, locator: 'src/a.ts:9 — const a' },
        { n: 2, locator: 'src/b.ts:3 — const b' },
        { n: 3, locator: 'src/c.ts:1 — const c' },
      ),
    };
    expect(reviseScopeFindings(developer, failedAnswer, ctx)).toEqual([]);
    const otherAnswer = {
      ...devBase,
      documentConformance: answers(
        { n: 1, locator: 'src/a.ts:3 — const a' },
        { n: 2, locator: 'src/b.ts:3 — const b' },
        { n: 3, locator: 'src/c.ts:7 — const c' },
      ),
    };
    const [finding] = reviseScopeFindings(developer, otherAnswer, ctx);
    expect(finding?.reason).toContain('`answer doc-x#3`');
    expect(finding?.obligationIds).toEqual(['doc-x#3']);
  });

  it('lets an answer whose cited file changed in bounds move its locator with it', () => {
    const ctx = ctxOf(
      {
        ...devBase,
        documentConformance: answers(
          { n: 1, locator: 'src/a.ts:3 — const a' },
          { n: 2, locator: 'src/a.ts:20 — export' },
        ),
      },
      [disputeA],
    );
    const next = {
      fileChanges: [change('src/a.ts', 'fixed'), change('src/b.ts')],
      documentConformance: answers(
        { n: 1, locator: 'src/a.ts:3 — const a' },
        { n: 2, locator: 'src/a.ts:24 — export' },
      ),
      fixes: [fixA],
    };
    expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
  });

  describe('exemptions', () => {
    it('protocol and server-filled fields and the developer’s steps are never parts', () => {
      const design = contractOf(solutionDesignProtocol);
      const base = designPayload();
      const ctx = ctxOf(base, [reviewerEntry('doc-x#1', 'design#approach')]);
      const next = {
        ...base,
        replies: [{ threadId: 't1', reply: 'done' }],
        weakestPoints: ['w'],
        readyCheck: [{ id: 'q', outcome: 'confirmed', proof: 'p' }],
        derivedRequirements: [{ id: 'D1' }],
        mustCoverEcho: [{ item: 'x', where: 'y' }],
      };
      expect(reviseScopeFindings(design, next, ctx)).toEqual([]);
      const devNext = { ...devBase, steps: [{ id: 'S1', status: 'done' }] };
      expect(reviseScopeFindings(developer, devNext, ctxOf(devBase, [disputeA]))).toEqual([]);
    });

    it('a judgeReply alone is not a change of the answer', () => {
      const ctx = ctxOf(devBase, [disputeA]);
      const next = {
        ...devBase,
        documentConformance: answers(
          { n: 1, locator: 'src/a.ts:3 — const a' },
          { n: 2, locator: 'src/b.ts:3 — const b', judgeReply: 'the cited line is the guard' },
          { n: 3, locator: 'src/c.ts:1 — const c' },
        ),
      };
      expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
    });

    it('a fix the judge drove — its called answer and the work that answer cites — is exempt', () => {
      const ctx: Ctx = {
        ...ctxOf(devBase, [disputeA]),
        reviseWork: { judgeCalled: ['doc-x#2'] },
      };
      const next = {
        fileChanges: [change('src/a.ts'), change('src/b.ts', 'fixed for the judge')],
        documentConformance: answers(
          { n: 1, locator: 'src/a.ts:3 — const a' },
          { n: 2, locator: 'src/b.ts:5 — const b' },
          { n: 3, locator: 'src/c.ts:1 — const c' },
        ),
      };
      expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
      // Without the judge's call, the same revision is out of bounds.
      expect(reviseScopeFindings(developer, next, ctxOf(devBase, [disputeA]))).toHaveLength(1);
    });
  });

  describe('off', () => {
    it('when no failed entry carries a bound — nothing is outside; each edit still names its entries', () => {
      const unanchored = reviewerEntry('doc-x#9', null);
      const ctx = ctxOf(devBase, [unanchored]);
      const id = failedEntryId(unanchored, 0);
      const next = {
        ...devBase,
        fileChanges: [...(devBase['fileChanges'] as Payload[]), change('src/z.ts')],
        fixes: [fixed('src/z.ts', [id])],
      };
      expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
      expect(outOfBoundsOf(developer, next, ctx)).toBeNull();
      expect(outputOf(developer, next, ctx)).not.toHaveProperty('outOfBounds');
      const unnamed = {
        ...devBase,
        fileChanges: [...(devBase['fileChanges'] as Payload[]), change('src/z.ts')],
      };
      expect(reviseScopeFindings(developer, unnamed, ctx).map((finding) => finding.code)).toEqual([
        REVISE_EDIT_WITHOUT_FIXES,
      ]);
    });

    it('when the run is not a revise, and for a reviewer adapter', () => {
      const next = { ...devBase, fileChanges: [change('src/z.ts')] };
      const notRevise: Ctx = { documents: ctxOf(devBase, []).documents };
      expect(reviseScopeFindings(developer, next, notRevise)).toEqual([]);
      expect(reviseOf(notRevise)).toBeUndefined();
      const reviewer = contractOf({ ...editingDoer, side: 'reviewer' });
      expect(reviseScopeFindings(reviewer, next, ctxOf(devBase, [disputeA]))).toEqual([]);
    });
  });

  it('a verifier entry permits the files its failing output names', () => {
    const verifier: FailedEntry = {
      source: 'verifier',
      reviewer: 'local_verification',
      recordId: 'v1',
      output: 'src/b.ts(3,1): error TS2322',
      files: ['src/b.ts'],
    };
    const ctx = ctxOf(devBase, [verifier]);
    const inBounds = {
      ...devBase,
      fileChanges: [change('src/a.ts'), change('src/b.ts', 'typed')],
      fixes: [fixed('src/b.ts', [failedEntryId(verifier, 0)])],
    };
    expect(reviseScopeFindings(developer, inBounds, ctx)).toEqual([]);
    const outside = { ...devBase, fileChanges: [change('src/a.ts', 'also'), change('src/b.ts')] };
    expect(reviseScopeFindings(developer, outside, ctx)[0]?.reason).toContain('`src/a.ts`');
  });

  it('a person’s anchor bounds as a reviewer’s does', () => {
    const person: FailedEntry = {
      source: 'person',
      reviewer: 'code_review_l1',
      recordId: 'p1',
      comment: 'b is wrong',
      anchor: 'src/b.ts:3',
      toHold: null,
    };
    const ctx = ctxOf(devBase, [person]);
    const next = {
      ...devBase,
      fileChanges: [change('src/a.ts'), change('src/b.ts', 'right')],
      fixes: [fixed('src/b.ts', [failedEntryId(person, 0)])],
    };
    expect(reviseScopeFindings(developer, next, ctx)).toEqual([]);
  });

  it('design: a section anchor permits the parts it renders, nothing else', () => {
    const design = contractOf(solutionDesignProtocol);
    const base = designPayload();
    const ctx = ctxOf(base, [reviewerEntry('doc-x#1', 'design.md#Approach')]);
    const approach = {
      ...base,
      approach: { summary: ['new'], narrative: 'n2', diagrams: [] },
      // The summary and the narrative's lead are two parts: an edit, and a row, each.
      fixes: ['approach', 'narrative _lead'].map((part) =>
        fixed(part, ['reviewer:developer:doc-x#1']),
      ),
    };
    expect(reviseScopeFindings(design, approach, ctx)).toEqual([]);
    const component = {
      ...base,
      components: [{ key: 'api', name: 'API', change: 'modified', satisfies: [], citations: [] }],
    };
    const [finding] = reviseScopeFindings(design, component, ctx);
    expect(finding?.reason).toContain('`component api`');
    expect(finding?.reason).toContain('`approach`');
  });

  it('plan: a phase anchor permits the phase and its steps; another phase is outside', () => {
    const plan = contractOf(releasePlanProtocol);
    const base = {
      phases: [
        { id: 'P1', title: 'one', steps: [{ id: 'S1', title: 'a' }] },
        { id: 'P2', title: 'two', steps: [{ id: 'S1', title: 'b' }] },
      ],
    };
    const ctx = ctxOf(base, [reviewerEntry('doc-x#1', 'P2')]);
    const inP2 = {
      phases: [base.phases[0], { id: 'P2', title: 'two', steps: [{ id: 'S1', title: 'b2' }] }],
      fixes: [fixed('P2.S1', ['reviewer:developer:doc-x#1'])],
    };
    expect(reviseScopeFindings(plan, inP2, ctx)).toEqual([]);
    const inP1 = {
      phases: [{ id: 'P1', title: 'one', steps: [{ id: 'S1', title: 'a2' }] }, base.phases[1]],
    };
    expect(reviseScopeFindings(plan, inP1, ctx)[0]?.reason).toContain('`P1.S1`');
  });
});

function designPayload(): Payload {
  return {
    depth: 'minimal',
    context: ['c'],
    goals: ['g'],
    nonGoals: [],
    approach: { summary: ['s'], narrative: 'n', diagrams: [] },
    components: [{ key: 'api', name: 'API', change: 'new', satisfies: [], citations: [] }],
    decisions: [],
    alternatives: [],
    derivedRequirements: [],
    mustCoverEcho: [],
    documentConformance: [],
  };
}

// ── the code: the work tree against the delivered tree ──────────────────────

describe('the fake git service’s delivered trees', () => {
  it('reports modified, added and deleted paths between two snapshots', async () => {
    const git: IGitService = new FakeGitService(createInMemoryStore());
    const wt = '/fake/adhoc/worktree';
    await git.writeFile(wt, 'a.ts', 'a');
    await git.writeFile(wt, 'b.ts', 'b');
    await git.writeFile(wt, 'c.ts', 'c');
    const before = await git.snapshotWorkingTree(wt);
    await git.writeFile(wt, 'a.ts', 'a2');
    await git.writeFile(wt, 'n.ts', 'n');
    await git.writeFile(wt, 'd.ts', 'b');
    const after = await git.snapshotWorkingTree(wt);
    expect(await git.diffTrees(wt, before, after)).toEqual([
      { path: 'a.ts', status: 'modified' },
      { path: 'd.ts', status: 'added' },
      { path: 'n.ts', status: 'added' },
    ]);
    // Backwards, what was added is deleted.
    expect(await git.diffTrees(wt, after, before)).toEqual([
      { path: 'a.ts', status: 'modified' },
      { path: 'd.ts', status: 'deleted' },
      { path: 'n.ts', status: 'deleted' },
    ]);
  });

  it('pins a delivered tree by its record and drops the pins with the CR’s worktree', async () => {
    const fake = new FakeGitService(createInMemoryStore());
    const wt = '/fake/repos/repo-1/worktrees/cr-cr-1';
    await fake.writeFile(wt, 'a.ts', 'a');
    const tree = await fake.snapshotDeliveredTree(wt, 'cr-1', 'rec-1');
    expect(fake.deliveredTreeRefs.get('refs/rogo/delivered/cr-1/rec-1')).toBe(tree);
    await fake.removeWorktree('repo-1', 'cr-1', null);
    expect(fake.deliveredTreeRefs.size).toBe(0);
  });
});
