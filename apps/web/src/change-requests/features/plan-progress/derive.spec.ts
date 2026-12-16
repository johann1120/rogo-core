// `derivePlanProgress` — the join between the release plan, the live phase
// rows and the records each phase step produced. The rule that matters most
// is "latest record wins" and "never throws": an unreadable payload is a
// value in the model (no plan, no risk line), not a crash.

import { DEVELOPER_DELIVERY, deliveryLayoutOf } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  activityStep,
  changeRequest,
  childStep,
  definition,
  gateStep,
  phase,
  record,
  snapshot,
  ticket,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { WorkflowStepRow } from '../../lib/snapshotTypes';

import { derivePlanProgress } from './derive';

// The real phase workflow (`PHASE_STEPS` in apps/api): plan → build → review
// → CI → commit → close.
const PHASE_STEPS: WorkflowStepRow[] = [
  activityStep({ id: 'p0', stepIndex: 0, activityType: 'phase_planner' }),
  activityStep({ id: 'p1', stepIndex: 1, activityType: 'developer' }),
  gateStep({
    id: 'p2',
    stepIndex: 2,
    config: {
      producerActivityType: 'developer',
      validatorActivityTypes: ['code_review_l1', 'local_verification'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      label: 'Code review',
    },
  }),
  activityStep({ id: 'p3', stepIndex: 3, activityType: 'remote_ci' }),
  activityStep({ id: 'p4', stepIndex: 4, activityType: 'phase_committer' }),
  activityStep({ id: 'p5', stepIndex: 5, activityType: 'phase_closer' }),
];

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

function planPhase(over?: Record<string, unknown>) {
  return {
    id: 'P1',
    title: 'Do the thing',
    delivers: ['the thing works'],
    files: [{ path: 'src/a.ts', status: 'existing' }],
    after: [],
    beyondCode: [],
    satisfies: ['R1'],
    ...over,
  };
}

describe('no plan yet', () => {
  it('reports planWritten: false and no phases', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
    });
    const progress = derivePlanProgress(s);
    expect(progress.planWritten).toBe(false);
    expect(progress.phases).toEqual([]);
    expect(progress.mismatch).toBe(false);
  });

  it('never throws on a malformed release-plan payload', () => {
    const s = snapshot({
      crActivityRecords: [releasePlannerRecord('not an array' as unknown as unknown[])],
    });
    expect(() => derivePlanProgress(s)).not.toThrow();
    expect(derivePlanProgress(s).planWritten).toBe(false);
  });
});

describe('phase status word', () => {
  const basePhaseRow = phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' });

  it('is "building" while the developer step is active', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      phases: [
        {
          phase: basePhaseRow,
          activityRecords: [
            record({ activityType: 'phase_planner', phaseId: 'phase-1', status: 'success' }),
          ],
        },
      ],
    });
    const progress = derivePlanProgress(s);
    expect(progress.phases[0]?.status).toBe('building');
  });

  it('is "in review" while the code-review gate is active', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      phases: [
        {
          phase: basePhaseRow,
          activityRecords: [
            record({ activityType: 'phase_planner', phaseId: 'phase-1', status: 'success' }),
            record({ activityType: 'developer', phaseId: 'phase-1', status: 'success' }),
            record({ activityType: 'code_review_l1', phaseId: 'phase-1', status: 'in_progress' }),
          ],
        },
      ],
    });
    expect(derivePlanProgress(s).phases[0]?.status).toBe('in review');
  });

  it('is "waiting for you" when an open ticket sits on this phase, overriding the word', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      openTickets: [ticket({ phaseId: 'phase-1', activityType: 'code_review_l1' })],
      phases: [
        {
          phase: basePhaseRow,
          activityRecords: [
            record({ activityType: 'phase_planner', phaseId: 'phase-1', status: 'success' }),
            record({ activityType: 'developer', phaseId: 'phase-1', status: 'success' }),
          ],
        },
      ],
    });
    const progress = derivePlanProgress(s);
    expect(progress.phases[0]?.status).toBe('waiting for you');
    expect(progress.phases[0]?.waitingStepTitle).not.toBeNull();
  });

  // Phase 2 — the phase card's action slot (open session / open in VS Code)
  // reads the waiting step's own ticket off the derived model, not the
  // snapshot — this is the join that puts it there.
  it('carries the open ticket on the waiting step, and null on every other step', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      openTickets: [
        ticket({
          id: 'ticket-9',
          phaseId: 'phase-1',
          activityType: 'code_review_l1',
          kind: 'auto_session',
          vscodeDeepLink: 'vscode://remote/x',
        }),
      ],
      phases: [
        {
          phase: basePhaseRow,
          activityRecords: [
            record({ activityType: 'phase_planner', phaseId: 'phase-1', status: 'success' }),
            record({ activityType: 'developer', phaseId: 'phase-1', status: 'success' }),
          ],
        },
      ],
    });
    const steps = derivePlanProgress(s).phases[0]?.steps ?? [];
    const gate = steps.find((step) => step.id === 'p2');
    expect(gate?.openTicket).toEqual({
      id: 'ticket-9',
      kind: 'auto_session',
      vscodeDeepLink: 'vscode://remote/x',
    });
    for (const step of steps) {
      if (step.id !== 'p2') expect(step.openTicket).toBeNull();
    }
  });

  it('finds the ticket on a gate step even when it names the second validator, not the first', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      openTickets: [
        ticket({ id: 'ticket-9', phaseId: 'phase-1', activityType: 'local_verification' }),
      ],
      phases: [
        {
          phase: basePhaseRow,
          activityRecords: [
            record({ activityType: 'phase_planner', phaseId: 'phase-1', status: 'success' }),
            record({ activityType: 'developer', phaseId: 'phase-1', status: 'success' }),
          ],
        },
      ],
    });
    const gate = derivePlanProgress(s).phases[0]?.steps.find((step) => step.id === 'p2');
    expect(gate?.openTicket?.id).toBe('ticket-9');
  });

  it('is "done" with a sha7 receipt from phase_closer, once the row completes', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [
            record({
              activityType: 'phase_closer',
              phaseId: 'phase-1',
              status: 'success',
              outputData: {
                shape: 'system_result',
                summary: 'closed',
                commitSha: 'abc1234567',
                phaseNumber: 1,
              },
            }),
          ],
        },
      ],
    });
    expect(derivePlanProgress(s).phases[0]?.receiptSha7).toBe('abc1234');
  });

  it('falls back to the row commitSha when phase_closer never ran', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      phases: [
        {
          phase: phase({
            id: 'phase-1',
            phaseNumber: 1,
            status: 'completed',
            commitSha: 'deadbeef99',
          }),
          activityRecords: [],
        },
      ],
    });
    expect(derivePlanProgress(s).phases[0]?.receiptSha7).toBe('deadbee');
  });

  it('is "not started" / "blocked" / "failed" / "cancelled" straight off the row', () => {
    for (const [status, expected] of [
      ['pending', 'not started'],
      ['blocked', 'blocked'],
      ['failed', 'failed'],
      ['cancelled', 'cancelled'],
    ] as const) {
      const s = snapshot({
        workflowDefinition: definition([]),
        phaseWorkflowDefinition: definition(PHASE_STEPS),
        crActivityRecords: [releasePlannerRecord([planPhase()])],
        phases: [{ phase: phase({ id: 'phase-1', phaseNumber: 1, status }), activityRecords: [] }],
      });
      expect(derivePlanProgress(s).phases[0]?.status).toBe(expected);
    }
  });
});

const DEVELOPER_FILES = [
  { filePath: 'src/touched.ts', operation: 'modify', isTest: false, summary: ['x'] },
  { filePath: 'src/extra.ts', operation: 'create', isTest: false, summary: ['y'] },
];
const LEGACY_DEVELOPER_OUTPUT = {
  shape: 'structured',
  contractId: 'developer@1',
  payload: { fileChanges: DEVELOPER_FILES },
  documents: [],
  fileChanges: DEVELOPER_FILES,
};
const DEVELOPER_OUTPUTS = new Map<'legacy' | 'delivery', Record<string, unknown>>([
  ['legacy', LEGACY_DEVELOPER_OUTPUT],
  ['delivery', deliveryLayoutOf(LEGACY_DEVELOPER_OUTPUT, { extension: DEVELOPER_DELIVERY }).layout],
]);

describe('item evidence', () => {
  // The developer's record as captured before the delivery layout (its files in the payload, the
  // legacy copy beside it) and as the writer writes it (`deliveryLayoutOf`, the package's own).
  for (const layout of ['legacy', 'delivery'] as const) {
    it(`ticks a file the developer touched, warns on one it never touched once the phase completes (${layout} record)`, () => {
      const planned = planPhase({
        files: [
          { path: 'src/touched.ts', status: 'existing' },
          { path: 'src/missed.ts', status: 'existing' },
        ],
      });
      const s = snapshot({
        workflowDefinition: definition([]),
        phaseWorkflowDefinition: definition(PHASE_STEPS),
        crActivityRecords: [releasePlannerRecord([planned])],
        phases: [
          {
            phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
            activityRecords: [
              record({
                activityType: 'developer',
                phaseId: 'phase-1',
                status: 'success',
                outputData: DEVELOPER_OUTPUTS.get(layout) ?? null,
              }),
            ],
          },
        ],
      });
      const files = derivePlanProgress(s).phases[0]?.itemGroups.find((g) => g.kind === 'files');
      const touched = files?.items.find((i) => i.id === 'src/touched.ts');
      expect(touched?.tick).toBe('done');
      // A file row carries what `FileRow` renders: the path, the op letter.
      expect(touched?.path).toBe('src/touched.ts');
      expect(touched?.op).toBe('modify');
      expect(files?.items.find((i) => i.id === 'src/missed.ts')?.tick).toBe('warning');
      // Touched but never planned: a warning, "not in plan" — evidence the plan
      // missed something, not a quiet muted line.
      const extra = files?.items.find((i) => i.id === 'src/extra.ts');
      expect(extra?.tick).toBe('warning');
      expect(extra?.detail).toBe('not in plan');
      expect(extra?.op).toBe('create');
    });
  }

  it('drops Rogo\'s own bookkeeping paths from "also touched" — every phase commits them, they are not a developer surprise', () => {
    const planned = planPhase({ files: [{ path: 'README.md', status: 'existing' }] });
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planned])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [
            record({
              activityType: 'developer',
              phaseId: 'phase-1',
              status: 'success',
              outputData: {
                shape: 'structured',
                contractId: 'developer@1',
                payload: {
                  fileChanges: [
                    { filePath: 'README.md', operation: 'modify', isTest: false, summary: ['x'] },
                  ],
                },
                documents: [],
                fileChanges: [
                  { filePath: 'README.md', operation: 'modify', isTest: false, summary: ['x'] },
                ],
              },
            }),
            record({
              activityType: 'phase_committer',
              phaseId: 'phase-1',
              status: 'success',
              outputData: {
                shape: 'system_result',
                summary: 'committed',
                committed: true,
                sha: 'abc123',
                branch: 'feature/x',
                coherenceBreaches: [],
                scopeVerdict: {
                  kind: 'checked',
                  expectedAreas: [],
                  inScope: 1,
                  outOfScope: 3,
                  unexpectedAreas: [],
                  files: [
                    { path: 'README.md', status: 'in-scope', area: 'docs' },
                    {
                      path: '_rogo/change-requests/CR-1-x/assessment/areas.md',
                      status: 'out-of-scope',
                      area: 'unclaimed',
                    },
                    {
                      path: '_rogo/decisions/dm-1-x.md',
                      status: 'out-of-scope',
                      area: 'unclaimed',
                    },
                  ],
                },
              },
            }),
          ],
        },
      ],
    });
    const files = derivePlanProgress(s).phases[0]?.itemGroups.find((g) => g.kind === 'files');
    expect(files?.items).toHaveLength(1);
    expect(files?.items[0]?.id).toBe('README.md');
  });

  it('leaves a planned file pending while the phase is still running', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase()])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
          activityRecords: [],
        },
      ],
    });
    const files = derivePlanProgress(s).phases[0]?.itemGroups.find((g) => g.kind === 'files');
    expect(files?.items[0]?.tick).toBe('pending');
  });

  it('ticks requirements and beyond-code items only once the phase completes', () => {
    const planned = planPhase({ satisfies: ['R1', 'R2'], beyondCode: ['run the migration'] });
    const running = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planned])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
          activityRecords: [],
        },
      ],
    });
    const runningProgress = derivePlanProgress(running).phases[0];
    expect(runningProgress?.itemGroups.find((g) => g.kind === 'requirements')?.items[0]?.tick).toBe(
      'pending',
    );
    expect(runningProgress?.itemGroups.find((g) => g.kind === 'beyondCode')?.items[0]?.tick).toBe(
      'pending',
    );

    const done = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planned])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [],
        },
      ],
    });
    const doneProgress = derivePlanProgress(done).phases[0];
    expect(doneProgress?.itemGroups.find((g) => g.kind === 'requirements')?.items[0]?.tick).toBe(
      'done',
    );
    expect(doneProgress?.itemGroups.find((g) => g.kind === 'beyondCode')?.items[0]?.tick).toBe(
      'done',
    );
    // `planPhase()`'s default single file (`src/a.ts`) is also in the count,
    // planned but never touched (no developer record here) — a warning, not
    // a done tick.
    expect(doneProgress?.itemsDone).toBe(3);
    expect(doneProgress?.itemsPlanned).toBe(4);
    expect(doneProgress?.itemsFlagged).toBe(1);
  });

  // The bug the counting model had: an unplanned file is evidence the PLAN
  // missed something, not evidence the phase skipped work. Counting the
  // extras in the denominator made a phase that did exactly what it said
  // read `2 of 4` forever, and lit the warning tone on a clean phase.
  it('counts planned rows only — extras are flagged, never missing work', () => {
    const planned = planPhase({
      files: [
        { path: 'src/a.ts', status: 'existing' },
        { path: 'src/b.ts', status: 'new' },
      ],
      satisfies: ['R1'],
      beyondCode: [],
    });
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planned])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [
            record({
              activityType: 'developer',
              phaseId: 'phase-1',
              status: 'success',
              outputData: {
                shape: 'structured',
                contractId: 'developer@1',
                payload: {
                  fileChanges: [
                    { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['x'] },
                    { filePath: 'src/b.ts', operation: 'create', isTest: false, summary: ['x'] },
                    {
                      filePath: 'src/shared.ts',
                      operation: 'modify',
                      isTest: false,
                      summary: ['x'],
                    },
                    {
                      filePath: 'src/a.spec.ts',
                      operation: 'create',
                      isTest: true,
                      summary: ['x'],
                    },
                  ],
                },
                documents: [],
                fileChanges: [
                  { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['x'] },
                  { filePath: 'src/b.ts', operation: 'create', isTest: false, summary: ['x'] },
                  { filePath: 'src/shared.ts', operation: 'modify', isTest: false, summary: ['x'] },
                  { filePath: 'src/a.spec.ts', operation: 'create', isTest: true, summary: ['x'] },
                ],
              },
            }),
          ],
        },
      ],
    });
    const progress = derivePlanProgress(s);
    const phaseProgress = progress.phases[0];
    // Two planned files, both touched, plus the phase's one requirement
    // (ticked by completion) — three planned rows, three done.
    expect(phaseProgress?.itemsDone).toBe(3);
    expect(phaseProgress?.itemsPlanned).toBe(3);
    expect(phaseProgress?.itemsDone).toBe(phaseProgress?.itemsPlanned);
    expect(phaseProgress?.itemsFlagged).toBe(2);
    // The group heading counts the rows it renders — planned plus unplanned.
    const files = phaseProgress?.itemGroups.find((g) => g.kind === 'files');
    expect(files?.items).toHaveLength(4);
    expect(files?.title).toBe('4 files');
    // The header figure comes from the `files` group alone, summed.
    expect(progress.filesDone).toBe(2);
    expect(progress.filesPlanned).toBe(2);
  });

  // `requirements` and `beyondCode` tick on nothing but `phaseCompleted` and
  // say "assumed" in a detail line the header cannot carry — so the header's
  // figure names files, and only files.
  it('keeps requirement and beyond-code rows out of the header file figure', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [
        releasePlannerRecord([
          planPhase({ satisfies: ['R1', 'R2'], beyondCode: ['run the migration'] }),
        ]),
      ],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'completed' }),
          activityRecords: [],
        },
      ],
    });
    const progress = derivePlanProgress(s);
    expect(progress.itemsPlanned).toBe(4);
    expect(progress.filesPlanned).toBe(1);
    expect(progress.filesDone).toBe(0);
  });

  it('carries the requirement id and its title on a requirement row', () => {
    const intake = record({
      id: 'intake-rec',
      activityType: 'request_intake',
      outputData: {
        payload: {
          request: { restated: ['Do the thing'], kind: 'feature' },
          verdict: { outcome: 'proceed', reason: ['Clear ask'] },
          requirements: [
            {
              id: 'R1',
              title: 'README purpose',
              type: 'functional',
              statement: ['The README states the repository purpose.'],
              acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It says so', shape: 'example' }],
            },
          ],
          smells: [],
          decisions: [],
          scope: { in: ['README'], out: [] },
          areas: [{ area: 'unmapped', role: 'primary', reason: 'no map yet' }],
          constraints: [],
          openQuestions: [],
        },
      },
    });
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [intake, releasePlannerRecord([planPhase({ satisfies: ['R1', 'R9'] })])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
          activityRecords: [],
        },
      ],
    });
    const rows = derivePlanProgress(s).phases[0]?.itemGroups.find((g) => g.kind === 'requirements');
    expect(rows?.items[0]).toMatchObject({ requirementId: 'R1', label: 'README purpose' });
    // An id the intake does not know keeps the id as its label.
    expect(rows?.items[1]).toMatchObject({ requirementId: 'R9', label: 'R9' });
  });
});

function withPhaseRecords(status: 'in_progress' | 'completed', done: string[]) {
  return snapshot({
    workflowDefinition: definition([]),
    phaseWorkflowDefinition: definition(PHASE_STEPS),
    crActivityRecords: [releasePlannerRecord([planPhase()])],
    phases: [
      {
        phase: phase({ id: 'phase-1', phaseNumber: 1, status }),
        activityRecords: done.map((activityType, i) =>
          record({
            id: `rec-${String(i)}`,
            activityType,
            phaseId: 'phase-1',
            status: 'success',
            outputData: {},
          }),
        ),
      },
    ],
  });
}

describe('steps and the header sentence', () => {
  it('counts the steps that reached success, per phase and across the plan', () => {
    const s = withPhaseRecords('in_progress', ['phase_planner', 'developer']);
    const progress = derivePlanProgress(s);
    const first = progress.phases[0];
    expect(first?.stepsTotal).toBe(PHASE_STEPS.length);
    expect(first?.stepsDone).toBeGreaterThanOrEqual(2);
    expect(progress.stepsTotal).toBe(first?.stepsTotal);
    expect(progress.stepsDone).toBe(first?.stepsDone);
  });

  it('names the first phase not yet done, or the last once every phase is', () => {
    expect(derivePlanProgress(withPhaseRecords('in_progress', [])).currentPhaseIndex).toBe(0);
    expect(derivePlanProgress(withPhaseRecords('completed', [])).currentPhaseIndex).toBe(0);
    expect(derivePlanProgress(snapshot()).currentPhaseIndex).toBeNull();
  });
});

describe('the risk line', () => {
  it('joins the planning-triage riskiestPart by the shared triage phase id', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [
        releasePlannerRecord([planPhase({ id: 'P1' })]),
        record({
          activityType: 'planning_triage',
          outputData: {
            shape: 'structured',
            contractId: 'planning_triage@1',
            payload: {
              request: { restated: ['x'] },
              designWasSkipped: false,
              phases: [
                { id: 'P1', goal: 'g', satisfies: ['R1'], riskiestPart: 'the migration script' },
              ],
              thinnestSlice: { phaseId: 'P1', why: ['because'] },
            },
            documents: [],
          },
        }),
      ],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
          activityRecords: [],
        },
      ],
    });
    expect(derivePlanProgress(s).phases[0]?.riskiestPart).toBe('the migration script');
  });
});

describe("the planner's own risk line (08)", () => {
  it("prefers the planner's riskiestPart over the triage's", () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [
        releasePlannerRecord([planPhase({ id: 'P1', riskiestPart: 'the parser' })]),
        record({
          activityType: 'planning_triage',
          outputData: {
            shape: 'structured',
            contractId: 'planning_triage@1',
            payload: {
              request: { restated: ['x'] },
              designWasSkipped: false,
              phases: [
                { id: 'P1', goal: 'g', satisfies: ['R1'], riskiestPart: 'the migration script' },
              ],
              thinnestSlice: { phaseId: 'P1', why: ['because'] },
            },
            documents: [],
          },
        }),
      ],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
          activityRecords: [],
        },
      ],
    });
    expect(derivePlanProgress(s).phases[0]?.riskiestPart).toBe('the parser');
  });
});

describe('mismatch', () => {
  it('flags a plan/rows disagreement and still renders the live rows', () => {
    const s = snapshot({
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition(PHASE_STEPS),
      crActivityRecords: [releasePlannerRecord([planPhase({ id: 'P1' }), planPhase({ id: 'P2' })])],
      phases: [
        {
          phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
          activityRecords: [],
        },
      ],
    });
    const progress = derivePlanProgress(s);
    expect(progress.mismatch).toBe(true);
    expect(progress.phases).toHaveLength(1);
  });
});

describe('close', () => {
  it('reads the PR link and merge state from cr_closer', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'completed' }),
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        record({
          activityType: 'cr_closer',
          status: 'success',
          outputData: {
            shape: 'system_result',
            summary: 'merged',
            merged: true,
            prUrl: 'https://github.com/x/y/pull/1',
            mergeSha: 'feedfacecafe',
          },
        }),
      ],
    });
    expect(derivePlanProgress(s).close).toEqual({
      prUrl: 'https://github.com/x/y/pull/1',
      merged: true,
      mergeSha7: 'feedfac',
      integrated: true,
    });
  });

  it('has no PR yet before cr_closer runs', () => {
    const s = snapshot();
    expect(derivePlanProgress(s).close).toEqual({
      prUrl: null,
      merged: null,
      mergeSha7: null,
      integrated: null,
    });
  });

  // preview-deploy plan, Phase 3 — the decline path.
  it('reads a declined integration_review as integrated:false, no PR', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'completed' }),
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        record({
          activityType: 'cr_closer',
          status: 'success',
          outputData: {
            shape: 'system_result',
            summary: 'integration declined',
            merged: false,
            integrated: false,
            prUrl: null,
            mergeSha: null,
            note: 'the preview crashes on load',
          },
        }),
      ],
    });
    expect(derivePlanProgress(s).close).toEqual({
      prUrl: null,
      merged: false,
      mergeSha7: null,
      integrated: false,
    });
  });

  // A record from before this shipped never carries `integrated` at all —
  // it always took today's path.
  it('reads a pre-existing merged record (no integrated key) as integrated:true', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'completed' }),
      workflowDefinition: definition([]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        record({
          activityType: 'cr_closer',
          status: 'success',
          outputData: {
            shape: 'system_result',
            summary: 'merged',
            merged: true,
            prUrl: 'https://github.com/x/y/pull/1',
            mergeSha: 'feedfacecafe',
          },
        }),
      ],
    });
    expect(derivePlanProgress(s).close.integrated).toBe(true);
  });
});

// Minute `m` of the run, as an ISO stamp.
function at(m: number): string {
  return `2026-01-01T10:${String(m).padStart(2, '0')}:00Z`;
}

describe('CR-level stages', () => {
  it('derives one stage per renderable CR step and finds the active one', () => {
    const s = snapshot({
      workflowDefinition: definition([
        activityStep({ id: 'a', stepIndex: 0, activityType: 'request_intake' }),
        activityStep({ id: 'b', stepIndex: 1, activityType: 'solution_architect' }),
      ]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        record({ activityType: 'request_intake', status: 'success' }),
        record({ activityType: 'solution_architect', status: 'in_progress' }),
      ],
    });
    const progress = derivePlanProgress(s);
    expect(progress.stages).toHaveLength(2);
    expect(progress.currentStage).toEqual({ id: 'b', state: 'active', why: 'running' });
    expect(progress.stages[1]?.state).toBe('active');
  });

  it('reads a running intake child as active, the same as the step rail', () => {
    // The intake is a child workflow with no phase rows: the plain child
    // derivation says pending while the rail (aggregate of the intake's own
    // stages) says active. The strip must agree with the rail.
    const s = snapshot({
      workflowDefinition: definition([childStep({ config: { workflowKind: 'request_intake' } })]),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [record({ activityType: 'request_intake', status: 'in_progress' })],
    });
    const progress = derivePlanProgress(s);
    expect(progress.stages[0]?.state).toBe('active');
    expect(progress.currentStage).toEqual({ id: 'step-child', state: 'active', why: 'running' });
  });

  // cr-focus-view-declutter 4.2 — the current stage is the live step's, not
  // the first stage that reads active.
  const DESIGNED: WorkflowStepRow[] = [
    activityStep({ id: 'a', stepIndex: 0, activityType: 'solution_architect' }),
    gateStep({
      id: 'g',
      stepIndex: 1,
      config: {
        producerActivityType: 'solution_architect',
        validatorActivityTypes: ['design_review'],
        maxCycles: 1,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    }),
    childStep({ id: 'ph', stepIndex: 2 }),
  ];

  it('a design review that passed on exhaustion does not hold it while a phase runs', () => {
    const s = snapshot({
      workflowDefinition: definition(DESIGNED),
      phaseWorkflowDefinition: { ...definition(PHASE_STEPS), kind: 'phase' },
      crActivityRecords: [
        record({
          id: 'r1',
          activityType: 'solution_architect',
          startedAt: at(1),
          completedAt: at(2),
        }),
        record({
          id: 'r2',
          activityType: 'design_review',
          startedAt: at(3),
          completedAt: at(4),
          outputData: { decision: 'rejected' },
        }),
      ],
      phases: [
        {
          phase: phase({ id: 'p', status: 'in_progress' }),
          activityRecords: [
            record({
              id: 'r3',
              phaseId: 'p',
              activityType: 'developer',
              status: 'in_progress',
              startedAt: at(5),
              completedAt: null,
            }),
          ],
        },
      ],
    });
    const progress = derivePlanProgress(s);
    expect(progress.stages[1]?.state).toBe('active');
    expect(progress.currentStage).toEqual({ id: 'ph', state: 'active', why: 'running' });
  });

  it('a step the run stopped on gives its stage a failed chip', () => {
    const s = snapshot({
      workflowDefinition: definition(DESIGNED),
      phaseWorkflowDefinition: definition([]),
      crActivityRecords: [
        record({
          id: 'r1',
          activityType: 'solution_architect',
          status: 'blocked',
          startedAt: at(1),
          completedAt: at(2),
        }),
      ],
    });
    expect(derivePlanProgress(s).currentStage).toEqual({
      id: 'a',
      state: 'failed',
      why: 'stopped',
    });
  });

  it('nothing live: no current stage', () => {
    const s = snapshot({
      workflowDefinition: definition(DESIGNED),
      phaseWorkflowDefinition: definition([]),
    });
    expect(derivePlanProgress(s).currentStage).toBeNull();
  });
});
