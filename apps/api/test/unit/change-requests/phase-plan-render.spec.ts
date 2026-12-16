// The phase plan, rendered by code (pipeline-efficiency #3). The fixture is
// CR-3's plan.yaml exactly as the release planner rendered it on the rig
// (`rogo-mvp-test`, feature/cr-3-record-payments-against-invoices-…): three
// phases, sc-1..10, wu-1..4, co-1..2. The golden is what the developer, the
// code review and the refutation read as `phase-plan.md` for its phase 1.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { type PlanFile, planFileSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import {
  planPhaseAt,
  renderPhasePlan,
} from '../../../src/change-requests/core/activities/phase-planner/render.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/phase-plan',
);
const PLAN_PATH =
  '_rogo/change-requests/CR-3-record-payments-against-invoices-cr-test-2026-09-25t17-17-26-094/plan.yaml';

function cr3Plan(): PlanFile {
  return planFileSchema.parse(
    parseYaml(readFileSync(path.join(FIXTURES, 'cr-3-plan.yaml'), 'utf8')),
  );
}

// The phase row's description, as the release-plan contract hoists it for the
// synthesizer: CR-3's `delivers` for server-core, joined with "; ".
const SERVER_CORE_DELIVERS = [
  'An optional payments list on the Invoice record, in both type mirrors, plus a single invoiceBalance() helper feeding the detail read, the guard, the flip and the dashboard',
  'POST /api/invoices/:id/payments behind requireAuth: 404, 400 (amount, paidAt, note) and 409-draft validation, an integer-cents guard, the auto-paid flip and a 201 in the full read shape',
  'GET /api/invoices/:id returns payments and balance while the list projection carries no payments',
  'addPayment() as the sole writer of payments, one persist per call, with rollback on a failed persist',
  'Dashboard outstanding summed from balances over the same sent and overdue set',
  "Named Supertest cases beside the route for R4's four scenarios, the 401 and 404 cases and the must-fix and decision cases",
].join('; ');

function render(plan: PlanFile, phaseNumber: number, delivers = ''): string {
  const phase = planPhaseAt(plan, phaseNumber);
  if (phase === null) throw new Error(`no phase ${String(phaseNumber)}`);
  return renderPhasePlan({
    cr: plan.cr,
    phase,
    phaseNumber,
    totalPhases: plan.phases.length,
    delivers,
    planPath: PLAN_PATH,
  });
}

describe('planPhaseAt', () => {
  it('joins a phase row to its plan phase by position', () => {
    const plan = cr3Plan();
    expect(planPhaseAt(plan, 1)?.id).toBe('server-core');
    expect(planPhaseAt(plan, 2)?.id).toBe('web-ui');
    expect(planPhaseAt(plan, 3)?.id).toBe('closeout');
  });

  it('is null for a row the plan has no entry for', () => {
    const plan = cr3Plan();
    expect(planPhaseAt(plan, 4)).toBeNull();
    expect(planPhaseAt(plan, 0)).toBeNull();
    expect(planPhaseAt(plan, 1.5)).toBeNull();
  });
});

describe('renderPhasePlan', () => {
  it('renders CR-3 phase 1 to the golden', async () => {
    await expect(render(cr3Plan(), 1, SERVER_CORE_DELIVERS)).toMatchFileSnapshot(
      '../../fixtures/phase-plan/cr-3-phase-1.phase-plan.md',
    );
  });

  it('carries every step of the phase, by id, in plan order, with all it declares', () => {
    const plan = cr3Plan();
    const doc = render(plan, 1);
    const phase = plan.phases[0];
    if (!phase) throw new Error('fixture has no phase 1');

    const headings = [...doc.matchAll(/^### (\S+) — /gm)].map((m) => m[1]);
    expect(headings).toEqual(phase.steps.map((s) => s.id));
    expect(headings).toEqual([
      'sc-1',
      'sc-2',
      'sc-3',
      'sc-4',
      'sc-5',
      'sc-6',
      'sc-7',
      'sc-8',
      'sc-9',
      'sc-10',
    ]);
    for (const step of phase.steps) {
      expect(doc).toContain(`### ${step.id} — ${step.title}`);
      for (const line of [...step.does, ...step.doneMeans]) {
        expect(doc).toContain(`- ${line.replaceAll('\n', ' ')}`);
      }
      for (const file of step.files) expect(doc).toContain(`\`${file}\``);
    }
    for (const item of phase.beyondCode) expect(doc).toContain(`- ${item}`);
    expect(doc).toContain(`## Satisfies\n\n${phase.satisfies.join(', ')}`);
  });

  it('states the order report_step holds the developer to', () => {
    const doc = render(cr3Plan(), 1);
    expect(doc).toMatch(/### sc-1 — [^\n]+\n\n- Comes after: nothing — it opens the phase/);
    // Declared `after`, verbatim.
    expect(doc).toMatch(/### sc-5 — [^\n]+\n\n- Comes after: sc-1, sc-2, sc-3\n/);
    // An empty `after` on a later step: the step before it.
    expect(doc).toMatch(/### sc-3 — [^\n]+\n\n- Comes after: sc-2 \(the step before it\)\n/);
  });

  it('names plan.yaml as its source', () => {
    const doc = render(cr3Plan(), 2);
    expect(doc).toContain(`Rendered by Rogo from \`${PLAN_PATH}\``);
    expect(doc.startsWith('# Phase 2 of 3 — Read and record payments on the detail page\n')).toBe(
      true,
    );
    expect(doc).toContain('CR-3, plan phase `web-ui`.');
  });

  it('says so when a phase or a step plans no file, and drops empty sections', () => {
    const doc = render(cr3Plan(), 3);
    expect(doc).toContain('## Files in scope\n\nNone — no file is planned for this phase.');
    expect(doc).toContain('- Files: none — this step changes no file');
    // No delivers handed in → no Delivers section.
    expect(doc).not.toContain('## Delivers');
  });

  it('splits the row description back into the delivers list', () => {
    const doc = render(cr3Plan(), 1, SERVER_CORE_DELIVERS);
    const section = doc.split('## Delivers\n\n')[1]?.split('\n\n')[0] ?? '';
    expect(section.split('\n')).toHaveLength(6);
    expect(section).toContain(
      '- Dashboard outstanding summed from balances over the same sent and overdue set',
    );
  });

  // The same plan in, the same document out: what the developer has reported
  // since (plan.yaml's run state) is not part of the plan.
  it('ignores run state — a phase mid-flight renders the document it started with', () => {
    const fresh = cr3Plan();
    const started = cr3Plan();
    const [first] = started.phases;
    if (!first) throw new Error('fixture has no phase 1');
    started.status = 'in_progress';
    first.status = 'in_progress';
    first.steps = first.steps.map((step, i) =>
      i < 3
        ? {
            ...step,
            status: 'done',
            note: 'created and type-checked',
            startedAt: '2026-09-25T18:35:29.582Z',
            doneAt: '2026-09-25T18:35:35.901Z',
          }
        : step,
    );
    expect(render(started, 1, SERVER_CORE_DELIVERS)).toBe(render(fresh, 1, SERVER_CORE_DELIVERS));
  });

  it('keeps each entry on one line, so a wrapped string never ends its bullet', () => {
    const plan = cr3Plan();
    const [first] = plan.phases;
    const [step] = first?.steps ?? [];
    if (!first || !step) throw new Error('fixture has no step');
    first.steps[0] = { ...step, does: ['Create the helper\n   and export it.'] };
    expect(render(plan, 1)).toContain('- Create the helper and export it.\n');
  });

  // agent-cr-wait-note-and-step-handoff 3.3: a step the phase no longer owes is marked where it
  // stands, with its reason and who; no skip, the document as before (every case above).
  it('marks a skipped step with its reason and who, and leaves the rest as they were', () => {
    const plan = cr3Plan();
    const phase = planPhaseAt(plan, 1);
    const [first] = phase?.steps ?? [];
    if (phase === null || first === undefined) throw new Error('fixture has no step');
    const skipped = renderPhasePlan({
      cr: plan.cr,
      phase,
      phaseNumber: 1,
      totalPhases: plan.phases.length,
      delivers: '',
      planPath: PLAN_PATH,
      skipped: [
        { stepId: first.id, reason: 'Covered by another step.', by: 'system:ops', byName: 'Ops' },
      ],
    });
    expect(skipped).toContain(
      `### ${first.id} — ${first.title}\n\n**Skipped: Covered by another step. — Ops.**`,
    );
    expect(skipped.replace(/\n\n\*\*Skipped:[^\n]*/, '')).toBe(render(plan, 1));
  });
});
