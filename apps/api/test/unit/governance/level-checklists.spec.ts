// The three level checklists of this repo (design-levels-adoption 4.1) and the authoring rule's
// last step (6.2): they compile, their items lint clean, and no item of any document asks for a
// table — the lint refuses one (`item-lint.ts`). Their interpretive items are non-blocking or a
// judgement with a `To hold:`, and side effects' non-blocking item disputed at plan review does not
// send the plan back. Moved here from `table-answers.spec.ts`, retired with the module it tested
// (6.2: no table answers).

/* eslint-disable security/detect-non-literal-fs-filename -- the repo's own _rogo/ documents */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledDocument, UpstreamConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type {
  LedgerCapable,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/index.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/registry.js';
import { compileDocumentIndex } from '../../../src/governance/core/document-driven-governance/compile.js';
import { attestationContextFor } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { obligationsOf } from '../../../src/governance/core/obligation-ledger/extract.js';
import { lintObligationItems } from '../../../src/governance/core/obligation-ledger/item-lint.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';

registerActivityContracts();

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

function levelsOf(document: CompiledDocument): Record<number, string> {
  return Object.fromEntries(
    obligationsOf(document)
      .filter((obligation) => obligation.level !== 'must')
      .map((obligation) => [obligation.n, obligation.level]),
  );
}

describe("this repo's rewritten checklists parse and lint", async () => {
  const index = await compileDocumentIndex(REPO_ROOT);
  const doc = (id: string): CompiledDocument => {
    const found = index.documents.find((one) => one.id === id);
    if (found === undefined) throw new Error(`${id} not compiled`);
    return found;
  };
  const ids = ['check.side-effects', 'check.observability-design', 'check.harness-change'];

  // design-levels-adoption 3.3 warned on their table items; Phase 4.1 rewrote them: one question
  // per design level and every item-by-item check `[code]`, so they lint clean and no item asks
  // for a table (the lists per level: `obligation-stages.spec.ts`).
  it.each(ids)('%s compiles and its items lint clean', (id) => {
    expect(index.warnings.filter((warning) => warning.includes(id))).toEqual([]);
    expect(lintObligationItems(doc(id))).toEqual({ errors: [], warnings: [] });
  });

  it('no item of any document declares a table', () => {
    for (const document of index.documents) {
      for (const obligation of obligationsOf(document)) {
        const lines = obligation.text.split('\n').map((line) => line.trim().replace(/^[-*] /, ''));
        expect(
          lines.filter((line) => line.startsWith('Answer:')),
          obligation.id,
        ).toEqual([]);
      }
    }
  });

  it("side effects' crash points stay item 3, checked against the diff", () => {
    const crash = obligationsOf(doc('check.side-effects')).find((o) => o.n === 3);
    expect(crash?.title).toBe('Every crash point has a recovery');
    expect(crash?.text).not.toContain('Answer:');
  });

  it('interpretive items are non-blocking or a judgement with a To hold, as classified', () => {
    expect(levelsOf(doc('check.side-effects'))).toEqual({ 7: 'non-blocking' });
    expect(levelsOf(doc('check.observability-design'))).toEqual({
      4: 'non-blocking',
      9: 'non-blocking',
      10: 'non-blocking',
      11: 'non-blocking',
    });
    expect(levelsOf(doc('check.harness-change'))).toEqual({ 3: 'judgement' });
  });

  it('the facts 4.1 found false are corrected', () => {
    const harness = (n: number): string =>
      obligationsOf(doc('check.harness-change')).find((o) => o.n === n)?.text ?? '';
    expect(harness(10)).not.toContain('(`{err}` only)');
    expect(harness(10)).toContain('no `reason`');
    expect(harness(10)).toContain('`{err, harness, model, sessionId}`');
    expect(harness(11)).toContain('pnpm harness:smoke -- --harness <id> --model <provider/model>');
    const headless = obligationsOf(doc('arch.code-harness')).find((o) => o.n === 14)?.text ?? '';
    expect(headless).not.toContain('never runs on Claude Code');
    expect(headless).toContain('headless-claude-*');
    // The catalog this item cites does run Claude Code headless.
    const catalog = readFileSync(
      path.join(REPO_ROOT, 'apps/api/src/agent-execution/core/domain/profile-catalog.ts'),
      'utf8',
    );
    expect(catalog).toContain("id: 'headless-claude-sonnet-5-5'");
  });
});

// ── an interpretive item disputed at plan review (4.3 × 4.5) ─────────────────

type AnyContract = StructuredContract & LedgerCapable<unknown, unknown>;

describe("plan review: side effects' non-blocking item disputed does not send the plan back", async () => {
  const index = await compileDocumentIndex(REPO_ROOT);
  const sideEffects = index.documents.find((one) => one.id === 'check.side-effects');
  if (sideEffects === undefined) throw new Error('check.side-effects not compiled');
  const ledger = obligationLedgerFor([sideEffects]);
  const owed = ledger.obligations.filter((obligation) => obligation.level === 'must');
  const producerAnswers = [
    {
      documentId: 'check.side-effects',
      status: 'holds',
      items: ledger.obligations.map((obligation) => ({
        n: obligation.n,
        status: 'not_applicable',
        reason: 'the plan step writes nothing',
      })),
    },
  ];
  const subject = getStructuredContract('plan_review@1') as AnyContract;
  const gateCtx = {
    cycle: 1,
    uncoveredRequirementIds: [],
    requirementIds: [],
    phaseIds: ['P1'],
    documents: { profile: null, pathExists: () => false, acceptedDecisionIds: [] },
    attestation: attestationContextFor(
      { release_planner: { obligationLedger: ledger, documentConformance: producerAnswers } },
      null,
      () => false,
    ),
    submittedBy: 'agent',
    reviewProtocol: {
      submittedBy: 'agent',
      run: { activityType: 'plan_review_l1', memberKey: null },
      round: 1,
    },
    assuranceLevel: 1,
  };
  const rows: UpstreamConformance[] = [
    ...owed.map(
      (obligation): UpstreamConformance => ({
        activityType: 'release_planner',
        documentId: 'check.side-effects',
        obligationId: obligation.id,
        assessment: 'confirmed',
        reason: 'the plan step writes nothing',
      }),
    ),
    {
      activityType: 'release_planner',
      documentId: 'check.side-effects',
      obligationId: 'check.side-effects#7',
      assessment: 'disputed',
      reason: 'the recovery would not leave the work whole',
    },
  ];
  const payload = (verdict: string, comments: { obligationId: string; toHold: string }[]) => {
    const parsed = subject.schema.safeParse({
      verdict,
      acceptedOutOfScope: [],
      documentConformance: [],
      upstreamConformance: rows,
      comments: comments.map((comment, n) => ({
        id: `c${String(n + 1)}`,
        kind: 'must_fix',
        phaseId: 'P1',
        comment: ['It fails.'],
        ...comment,
      })),
    });
    expect(parsed.success).toBe(true);
    return parsed.data;
  };

  it('an approval with it disputed is accepted', () => {
    expect(judgeGate(subject, payload('approve', []), gateCtx)).toBeNull();
  });

  it('a revise on it alone is refused', () => {
    const refusal = judgeGate(
      subject,
      payload('revise', [{ obligationId: 'check.side-effects#7', toHold: 'Make it whole.' }]),
      gateCtx,
    );
    expect(refusal?.codes).toEqual(
      expect.arrayContaining(['verdict_non_blocking_only', 'blocking_finding_on_non_blocking']),
    );
  });
});
