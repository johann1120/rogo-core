// @vitest-environment jsdom
// `<PlanChecklist>` — the progress index, rendered from a real snapshot through
// `derivePlanProgress`. Every phase and every item visible with no click, the
// running phase marked, the glyphs from `PLAN_TICK`. The layouts are one root
// class set apart and nothing else — the same markup in all three.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  changeRequest,
  definition,
  phase,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { CrSnapshot, PhaseRow } from '../../lib/snapshotTypes';
import { PlanChecklist } from './PlanChecklist';

function releasePlannerRecord(phases: unknown[]) {
  return record({
    id: 'release-plan-rec',
    activityType: 'release_planner',
    outputData: {
      shape: 'structured',
      contractId: 'release_plan@1',
      payload: { summary: 'ship it', phases, deviations: [], documentConformance: [] },
      documents: [],
    },
  });
}

// `satisfies` must name at least one requirement (schema `.min(1)`), so each
// planned phase gets one of its own — a requirement row per phase is the
// realistic shape anyway.
function planPhase(id: string, title: string, files: string[], over?: Record<string, unknown>) {
  return {
    id,
    title,
    delivers: [`${title} works`],
    files: files.map((path) => ({ path, status: 'existing' })),
    after: [],
    beyondCode: [],
    satisfies: [`R-${id}`],
    ...over,
  };
}

// A developer's changed files: the payload holds them, a legacy record's top level a copy.
function changed(paths: string[]) {
  return paths.map((filePath) => ({
    filePath,
    operation: 'modify',
    isTest: false,
    summary: ['x'],
  }));
}

// A developer record that touched the given paths — what ticks a file row.
function developerTouched(phaseId: string, paths: string[]) {
  return record({
    id: `dev-${phaseId}`,
    activityType: 'developer',
    phaseId,
    status: 'success',
    outputData: {
      shape: 'structured',
      contractId: 'developer@1',
      payload: { fileChanges: changed(paths) },
      documents: [],
      fileChanges: changed(paths),
    },
  });
}

// Two phases: phase 1 done (both files touched), phase 2 running (one of two
// touched), phase 3 not started. The shape the plan's own mockup draws.
function threePhases(): CrSnapshot {
  return snapshot({
    changeRequest: changeRequest({ status: 'implementation' }),
    workflowDefinition: definition([]),
    phaseWorkflowDefinition: definition([]),
    crActivityRecords: [
      releasePlannerRecord([
        planPhase('P1', 'Invoice model', ['src/invoices/model.ts', 'src/invoices/model.spec.ts']),
        planPhase('P2', 'Payment allocation', [
          'src/payments/allocate.ts',
          'src/payments/allocate.spec.ts',
        ]),
        planPhase('P3', 'Reporting', ['src/reports/aging.ts']),
      ]),
    ],
    // The row's `phaseName` is what the checklist prints (synthesis copies the
    // plan's title onto the row; `derive.ts` reads the row).
    phases: [
      {
        phase: phase({
          id: 'phase-1',
          phaseNumber: 1,
          phaseName: 'Invoice model',
          status: 'completed',
        }),
        activityRecords: [
          developerTouched('phase-1', ['src/invoices/model.ts', 'src/invoices/model.spec.ts']),
        ],
      },
      {
        phase: phase({
          id: 'phase-2',
          phaseNumber: 2,
          phaseName: 'Payment allocation',
          status: 'in_progress',
        }),
        activityRecords: [developerTouched('phase-2', ['src/payments/allocate.ts'])],
      },
      {
        phase: phase({ id: 'phase-3', phaseNumber: 3, phaseName: 'Reporting', status: 'pending' }),
        activityRecords: [],
      },
    ],
  });
}

function onePhase(status: PhaseRow['status']): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([]),
    phaseWorkflowDefinition: definition([]),
    crActivityRecords: [releasePlannerRecord([planPhase('P1', 'Only phase', ['src/a.ts'])])],
    phases: [
      {
        phase: phase({ id: 'phase-1', phaseNumber: 1, phaseName: 'Only phase', status }),
        activityRecords: [],
      },
    ],
  });
}

function phaseRows(): HTMLElement[] {
  return screen.getAllByTestId('plan-checklist-phase');
}

function itemRows(scope: HTMLElement): HTMLElement[] {
  return within(scope).getAllByTestId('plan-checklist-item');
}

function glyphOf(row: HTMLElement): HTMLElement {
  const glyph = row.querySelector('[aria-hidden="true"]');
  if (!(glyph instanceof HTMLElement)) throw new Error('no glyph on row');
  return glyph;
}

// `noUncheckedIndexedAccess` makes `rows[0]` optional; the specs mean "the
// row that must be there", so a missing one is a failure, not a maybe.
function nth<T>(list: readonly T[], index: number): T {
  // eslint-disable-next-line security/detect-object-injection -- numeric index into a local array
  const value = list[index];
  if (value === undefined) throw new Error(`no element at ${String(index)}`);
  return value;
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a match');
  return value;
}

describe('PlanChecklist', () => {
  afterEach(cleanup);

  it('renders every phase and every item with no click, in both layouts', () => {
    for (const layout of ['top', 'page'] as const) {
      cleanup();
      render(<PlanChecklist snapshot={threePhases()} layout={layout} />);
      const rows = phaseRows();
      expect(rows).toHaveLength(3);
      expect(rows[0]?.textContent).toContain('Phase 1: Invoice model');
      expect(rows[0]?.textContent).toContain('done');
      expect(rows[1]?.textContent).toContain('Phase 2: Payment allocation');
      expect(rows[1]?.textContent).toContain('building');
      expect(rows[2]?.textContent).toContain('Phase 3: Reporting');
      expect(rows[2]?.textContent).toContain('not started');
      // Items under every phase, the not-started one included — files plus
      // the one requirement each phase satisfies. No disclosure, nothing
      // collapsed, no group headings between kinds.
      expect(itemRows(nth(rows, 0))).toHaveLength(3);
      expect(itemRows(nth(rows, 1))).toHaveLength(3);
      expect(itemRows(nth(rows, 2))).toHaveLength(2);
      expect(screen.queryByText(/requirements?$/)).toBeNull();
      expect(document.querySelector('details')).toBeNull();
      expect(document.querySelector('button')).toBeNull();
    }
  });

  it('ticks the items the developer touched and leaves the rest pending', () => {
    render(<PlanChecklist snapshot={threePhases()} layout="page" />);
    const rows = phaseRows();
    // Files first, then the requirement. The requirement ticks on phase
    // completion alone — done under phase 1, pending under the other two.
    expect(itemRows(nth(rows, 0)).map((r) => r.dataset['tick'])).toEqual(['done', 'done', 'done']);
    expect(itemRows(nth(rows, 1)).map((r) => r.dataset['tick'])).toEqual([
      'done',
      'pending',
      'pending',
    ]);
    expect(itemRows(nth(rows, 2)).map((r) => r.dataset['tick'])).toEqual(['pending', 'pending']);
    // Glyphs: done rows ☑ in success, pending rows ☐ in muted.
    const done = nth(itemRows(nth(rows, 0)), 0);
    expect(glyphOf(done).textContent).toBe('☑');
    expect(glyphOf(done).className).toContain('text-success');
    const pending = nth(itemRows(nth(rows, 2)), 0);
    expect(glyphOf(pending).textContent).toBe('☐');
    expect(glyphOf(pending).className).toContain('text-muted-foreground');
  });

  it('marks the running phase ◐ in accent, title too — and only that phase', () => {
    render(<PlanChecklist snapshot={threePhases()} layout="page" />);
    const rows = phaseRows();
    expect(rows[1]?.dataset['now']).toBe('true');
    expect(rows[0]?.dataset['now']).toBeUndefined();
    expect(rows[2]?.dataset['now']).toBeUndefined();
    const running = nth(rows, 1);
    expect(glyphOf(running).textContent).toBe('◐');
    expect(glyphOf(running).className).toContain('text-accent');
    expect(within(running).getByText('Phase 2: Payment allocation').className).toContain(
      'text-accent',
    );
    expect(within(nth(rows, 0)).getByText('Phase 1: Invoice model').className).not.toContain(
      'text-accent',
    );
  });

  it('phase glyphs: done ☑ success, not started ☐ muted, blocked ⚠ warning, failed ⚠ destructive', () => {
    for (const [status, glyph, tone] of [
      ['completed', '☑', 'text-success'],
      ['pending', '☐', 'text-muted-foreground'],
      ['cancelled', '☐', 'text-muted-foreground'],
      ['blocked', '⚠', 'text-warning'],
      ['failed', '⚠', 'text-destructive'],
    ] as const) {
      cleanup();
      render(<PlanChecklist snapshot={onePhase(status)} layout="page" />);
      const row = nth(phaseRows(), 0);
      expect(glyphOf(row).textContent).toBe(glyph);
      expect(glyphOf(row).className).toContain(tone);
      expect(row.dataset['now']).toBeUndefined();
    }
  });

  it('flags a planned file the phase completed without touching — ⚠ in warning, with its detail', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        releasePlannerRecord([planPhase('P1', 'Done phase', ['src/a.ts', 'src/b.ts'])]),
      ],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [developerTouched('phase-1', ['src/a.ts', 'src/extra.ts'])],
        },
      ],
    });
    render(<PlanChecklist snapshot={s} layout="page" />);
    const items = itemRows(nth(phaseRows(), 0));
    const untouched = items.find((r) => r.textContent.includes('src/b.ts'));
    expect(untouched?.dataset['tick']).toBe('warning');
    expect(glyphOf(must(untouched)).textContent).toBe('⚠');
    expect(glyphOf(must(untouched)).className).toContain('text-warning');
    const extra = items.find((r) => r.textContent.includes('src/extra.ts'));
    expect(extra?.dataset['tick']).toBe('warning');
    expect(extra?.textContent).toContain('not in plan');
  });

  it('renders the detail line beside a tick that only phase completion earned', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        releasePlannerRecord([
          planPhase('P1', 'Done phase', ['src/a.ts'], {
            satisfies: ['R1'],
            beyondCode: ['run the migration'],
          }),
        ]),
      ],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [developerTouched('phase-1', ['src/a.ts'])],
        },
      ],
    });
    render(<PlanChecklist snapshot={s} layout="page" />);
    const items = itemRows(nth(phaseRows(), 0));
    expect(items.map((r) => r.dataset['tick'])).toEqual(['done', 'done', 'done']);
    expect(items.some((r) => r.textContent.includes('by phase completion'))).toBe(true);
    expect(items.some((r) => r.textContent.includes('assumed by completion'))).toBe(true);
    // A file row has no detail, so the status word is there for a screen
    // reader as an sr-only sibling instead.
    const file = must(items.find((r) => r.textContent.includes('src/a.ts')));
    expect(file.querySelector('.sr-only')?.textContent).toBe('done');
  });

  it('shows one muted notice when the plan and the live rows disagree on the phase count', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        releasePlannerRecord([
          planPhase('P1', 'One', ['src/a.ts']),
          planPhase('P2', 'Two', ['src/b.ts']),
          planPhase('P3', 'Three', ['src/c.ts']),
        ]),
      ],
      phases: [
        { phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'pending' }), activityRecords: [] },
        { phase: phase({ id: 'phase-2', phaseNumber: 2, status: 'pending' }), activityRecords: [] },
      ],
    });
    render(<PlanChecklist snapshot={s} layout="page" />);
    expect(screen.getByTestId('plan-checklist-mismatch').className).toContain(
      'text-muted-foreground',
    );
    expect(phaseRows()).toHaveLength(2);
    render(<PlanChecklist snapshot={threePhases()} layout="page" />);
    expect(screen.queryAllByTestId('plan-checklist-mismatch')).toHaveLength(1);
  });

  it('keeps both empty states', () => {
    render(
      <PlanChecklist
        snapshot={snapshot({
          workflowDefinition: definition([]),
          phaseWorkflowDefinition: definition([]),
        })}
        layout="top"
      />,
    );
    expect(screen.getByTestId('plan-checklist').textContent).toBe('Plan not written yet.');
    cleanup();
    render(
      <PlanChecklist
        snapshot={snapshot({
          workflowDefinition: definition([]),
          phaseWorkflowDefinition: definition([]),
          crActivityRecords: [releasePlannerRecord([planPhase('P1', 'One', ['src/a.ts'])])],
          phases: [],
        })}
        layout="top"
      />,
    );
    expect(screen.getByTestId('plan-checklist').textContent).toBe(
      'Plan written — phases not synthesized yet.',
    );
  });

  it('layouts differ on the root class only', () => {
    const html = new Map<string, string>();
    const root = new Map<string, string>();
    for (const layout of ['top', 'page'] as const) {
      cleanup();
      render(<PlanChecklist snapshot={threePhases()} layout={layout} />);
      const el = screen.getByTestId('plan-checklist');
      root.set(layout, el.className);
      html.set(layout, el.innerHTML);
    }
    expect(root.get('top')).toBe('text-xs');
    expect(root.get('page')).toBe('text-sm');
    // `top` never brings its own scroll cap — its host pane owns that.
    expect(root.get('top')).not.toContain('max-h');
    expect(root.get('top')).not.toContain('overflow');
    expect(html.get('top')).toBe(html.get('page'));
  });

  // A beyond-code row's label is a paragraph (a rollback note), and the list
  // has to stay scannable however tall the pane is.
  it('clamps a paragraph-length row', () => {
    render(<PlanChecklist snapshot={threePhases()} layout="top" />);
    const rows = screen.getAllByTestId('plan-checklist-item');
    expect(rows.every((li) => li.querySelector('.line-clamp-3') !== null)).toBe(true);
  });

  // The phase header never orphans its glyph: a title longer than the pane
  // wraps as text beside a pinned tick, not onto a line of its own.
  it('pins the phase tick beside a wrapping title', () => {
    render(<PlanChecklist snapshot={threePhases()} layout="top" />);
    const header = phaseRows()[0]?.querySelector('div');
    expect(header?.className).not.toContain('flex-wrap');
    expect(header?.firstElementChild?.className).toContain('shrink-0');
  });
});
