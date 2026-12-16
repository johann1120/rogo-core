// The obligation-ledger probe's cases (design-review-convergence Phase 7, 7.2a) as fixtures:
// what `pnpm obligations:list` printed for rogo-mvp's harness checklist, the rig's bulleted
// checklist, the e2e sample-repo, a doer and its reviewer, a path-scoped document in and out of
// scope, a draft document and an unscoped blocking one. Same chain as the probe and the
// pipeline: compile → buildDocumentProfile over the live activities → profileForActivity with
// the activity's own definition → obligationLedgerFor.

import type { ObligationLedger } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  activityTypeDefinition,
  liveActivityTypes,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { compileDocumentIndexFromFiles } from '../../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  profileForActivity,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type { DocumentCrFacts } from '../../../src/governance/core/document-driven-governance/select.js';
import { numberBulletedItems } from '../../../src/governance/core/obligation-ledger/fix.js';
import {
  obligationLedgerFor,
  sameLedger,
} from '../../../src/governance/core/obligation-ledger/ledger.js';

const NO_FACTS: DocumentCrFacts = {
  areas: null,
  changedPaths: null,
  requestKind: null,
  rigor: null,
};

async function ledgerOf(
  files: Record<string, string>,
  activityType: string,
  changedPaths: string[] | null = null,
): Promise<ObligationLedger> {
  const byPath = new Map(Object.entries(files));
  const index = await compileDocumentIndexFromFiles([...byPath.keys()], (p) =>
    Promise.resolve(byPath.get(p) ?? null),
  );
  expect(index.warnings).toEqual([]);
  const definition = activityTypeDefinition(activityType);
  if (definition === null) throw new Error(`unknown activity ${activityType}`);
  const superset = buildDocumentProfile(index, liveActivityTypes(), NO_FACTS);
  const profile = profileForActivity(superset, definition, { ...NO_FACTS, changedPaths });
  return obligationLedgerFor(profile.entries);
}

const ids = (ledger: ObligationLedger): string[] => ledger.obligations.map((item) => item.id);
const levels = (ledger: ObligationLedger): string[] =>
  ledger.obligations.map((item) => `${item.id} ${item.level}`);

// rogo-mvp's `_rogo/checklists/harness-change.md`, shape kept (numbered, bold labels,
// three-space continuations), text shortened.
const HARNESS_CHANGE = `---
id: check.harness-change
title: Every harness change says what it costs outside itself
description: A design that adds, bumps or re-shapes a harness answers it part by part.
kind: checklist
status: active
concerns: [architecture]
activities:
  designer: Walk every item.
  reviewer: Check every item.
paths:
  - apps/api/src/agent-execution/infrastructure/agents
  - harness-runtimes
severity: blocking
evidence: cite_file
---

## Items

${Array.from(
  { length: 12 },
  (_v, i) =>
    `${String(i + 1)}. **Part ${String(i + 1)}.** What this change does to it,\n   in a sentence.`,
).join('\n')}

## Why

The answers arrived one at a time.
`;

// The rig's `_rogo/checklists/checklist.pr-review.md`: bulleted, advisory, to the final reviewer.
const PR_REVIEW = `---
id: checklist.pr-review
title: Before a change is called done
description: What the final reviewer walks before a change request is approved for merge.
kind: checklist
status: active
concerns: [process, testing, documentation]
activities:
  cr_reviewer: Walk every item and report each as met or not met.
  closer: Confirm the items were reported before closing.
severity: advisory
---

## Items

- Tests: \`npm test\` passes; every server behaviour change has a case naming it
  in the \`*.test.ts\` beside the route (rule.api-change-has-test).
- Types: \`npm run typecheck\` passes.
- Dependencies: \`package.json\` gained nothing (rule.no-new-dependencies).
- Auth: every new \`/api\` route has \`requireAuth\` (rule.auth-on-every-route).
- Map: code landed in the folder of the area the request named.
- Docs: the README's "Known limitations" list is current.
- Data: \`data/db.json\` is not in the diff; fixture rows are fictional.
- Scope: the diff touches only the areas the request named; anything else is
  called out.

## Why

The repo has no CI. This list is the gate.
`;

// The e2e sample-repo's documents, as `apps/api/scripts/make-fixture-repo.sh` writes them.
const SAMPLE_REPO: Record<string, string> = {
  '_rogo/rules/rule.logger-only.md': `---
id: rule.logger-only
title: Runtime output goes through the logger
description: All runtime output uses the project logger so it can be captured and filtered.
kind: rule
status: active
concerns: [logging, conventions]
activities:
  coder: Route every new runtime message through the logger. Never call console.log directly.
  reviewer: Reject the change if any added line writes to the console directly; cite the file.
severity: blocking
modality: must
evidence: cite_file
remedy: Replace the console call with the logger from src/index.ts.
---

## Statement

All runtime output goes through the project logger, never the console.

## Why

Console writes bypass capture and filtering, so they are invisible in
production and noisy in tests.
`,
  '_rogo/standards/std.naming.md': `---
id: std.naming
title: Naming conventions
description: How functions, files and exports are named in this repository.
kind: standard
status: active
concerns: [naming, style]
activities:
  coder: Follow these conventions for every new name you introduce.
severity: advisory
---

## Summary

Names describe behaviour, not implementation. Files are kebab-case, exported
functions are verbs.

## Conventions

- Files: kebab-case, one module per concept.
- Functions: verb-first camelCase (\`addNumbers\`, not \`numberAdder\`).
- No abbreviations except well-known ones (\`id\`, \`url\`).
`,
  '_rogo/docs/ref.fixture-notes.md': `---
id: ref.fixture-notes
title: About this fixture repository
description: Background on the sample repository used by automated tests.
kind: reference
status: active
concerns: [documentation]
activities:
  coder: Background only.
severity: info
delivery: summary
---

This repository exists only as a clone source for automated tests.
`,
};

// rogo-mvp's `_rogo/checklists/observability-design.md`: blocking and unscoped.
const OBSERVABILITY = `---
id: check.observability-design
title: Every design says how its change will be seen and proven
description: Logs, events, spans, metrics, audit facts and alerts, answered per design.
kind: checklist
status: active
concerns: [observability]
activities:
  designer: Answer every item.
  coder: Land what the design answered.
  reviewer: Check every item is answered.
severity: blocking
---

## Items

1. **Log lines.** Which lines the change adds.
2. **Spans.** Whether the work needs its own span.
3. **Cost.** No new high-cardinality Loki label.
`;

const DRAFT = `---
id: check.validation
title: Validation changes say what they refuse
description: A change under src/validation names every input it now refuses.
kind: checklist
status: draft
concerns: [testing]
activities:
  coder: Walk every item.
paths: [src/validation]
severity: blocking
---

## Items

1. [must] **Refusals.** Every input the change refuses is named.
2. **Tests.** Each refusal has a test case.
`;

describe('obligations:list cases', () => {
  it("rogo-mvp's harness checklist: check.harness-change#1..12, each a must", async () => {
    const ledger = await ledgerOf(
      { '_rogo/checklists/harness-change.md': HARNESS_CHANGE },
      'solution_architect',
      ['apps/api/src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.ts'],
    );
    expect(ids(ledger)).toEqual(
      Array.from({ length: 12 }, (_v, i) => `check.harness-change#${String(i + 1)}`),
    );
    expect(new Set(ledger.obligations.map((item) => item.level))).toEqual(new Set(['must']));
    expect(ledger.obligations[0]?.text).toBe(
      '**Part 1.** What this change does to it, in a sentence.',
    );
  });

  it("the rig's bulleted checklist: positional ids, stable across compiles and through --fix", async () => {
    const files = { '_rogo/checklists/checklist.pr-review.md': PR_REVIEW };
    const first = await ledgerOf(files, 'cr_reviewer');
    const second = await ledgerOf(files, 'cr_reviewer');
    expect(ids(first)).toEqual(
      Array.from({ length: 8 }, (_v, i) => `checklist.pr-review#${String(i + 1)}`),
    );
    expect(first.obligations.every((item) => item.level === 'explain')).toBe(true);
    expect(sameLedger(first, second)).toBe(true);

    const fixed = numberBulletedItems(PR_REVIEW, 'checklist');
    expect(fixed).not.toBeNull();
    const after = await ledgerOf(
      { '_rogo/checklists/checklist.pr-review.md': fixed ?? '' },
      'cr_reviewer',
    );
    expect(after).toEqual(first);
  });

  it('the e2e sample-repo: the logger rule a must, the naming conventions explain, the reference nothing', async () => {
    const developer = await ledgerOf(SAMPLE_REPO, 'developer');
    expect(levels(developer)).toEqual([
      'rule.logger-only#1 must',
      'std.naming#1 explain',
      'std.naming#2 explain',
      'std.naming#3 explain',
    ]);
    // The code reviewer is delivered the same obligations (not the same documents: the
    // reference reaches the coder alone) — the ledger digest is over obligations only.
    const reviewer = await ledgerOf(SAMPLE_REPO, 'code_review_l1');
    expect(sameLedger(developer, reviewer)).toBe(true);
  });

  it("a doer and its reviewer: a reviewer's own selection can differ, so it is handed the doer's", async () => {
    // A document addressed to the designer only, on a concern the design reviewer does not
    // read: the doer owes it; the reviewer's own profile never sees it. 7.2's fix is that the
    // reviewer attests `obligationLedgerFor(doer's delivered entries)`, never its own.
    const designerOnly = `---
id: check.design-only
title: Designer only
description: A checklist addressed to the designer alone.
kind: checklist
status: active
concerns: [deployment]
activities:
  designer: Answer it.
severity: blocking
paths: [src]
---

## Items

1. One.
`;
    const files = { ...SAMPLE_REPO, '_rogo/checklists/design-only.md': designerOnly };
    const doer = await ledgerOf(files, 'solution_architect');
    const reviewerOwn = await ledgerOf(files, 'design_review_l1');
    expect(ids(doer)).toContain('check.design-only#1');
    expect(ids(reviewerOwn)).not.toContain('check.design-only#1');
    expect(sameLedger(doer, reviewerOwn)).toBe(false);
  });

  it('a path-scoped document: owed with a file in scope, absent with every file outside', async () => {
    const files = { '_rogo/checklists/harness-change.md': HARNESS_CHANGE };
    const inScope = await ledgerOf(files, 'code_review_l1', ['harness-runtimes/dsh/package.json']);
    const outOfScope = await ledgerOf(files, 'code_review_l1', ['apps/web/app/page.tsx']);
    expect(inScope.obligations).toHaveLength(12);
    expect(outOfScope.obligations).toEqual([]);
  });

  it('a draft document: delivered, every item a guideline whatever its tag', async () => {
    const files = { ...SAMPLE_REPO, '_rogo/checklists/check.validation.md': DRAFT };
    const ledger = await ledgerOf(files, 'developer', ['src/validation/check-number.ts']);
    expect(levels(ledger).filter((line) => line.startsWith('check.validation'))).toEqual([
      'check.validation#1 guideline',
      'check.validation#2 guideline',
    ]);
    const outside = await ledgerOf(files, 'developer', ['src/add.ts']);
    expect(ids(outside).some((id) => id.startsWith('check.validation'))).toBe(false);
  });

  it('the unscoped blocking check.observability-design: owed wherever the files are', async () => {
    const files = { '_rogo/checklists/observability-design.md': OBSERVABILITY };
    for (const paths of [null, ['apps/web/app/page.tsx'], ['harness-runtimes/x']]) {
      const ledger = await ledgerOf(files, 'developer', paths);
      expect(levels(ledger)).toEqual([
        'check.observability-design#1 must',
        'check.observability-design#2 must',
        'check.observability-design#3 must',
      ]);
    }
  });
});
