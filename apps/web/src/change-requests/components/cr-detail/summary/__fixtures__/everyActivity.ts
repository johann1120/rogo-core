// A change request that ran every activity the summary module reads (digest.ts, minimal.tsx),
// each record carrying the output its digest reads, for the summary specs: the design chain on the
// change request, one phase (planner, developer, checks, code review, CI, commit, close), then the
// preview, the integration review, the final review and the closer. Served WITHOUT a run tree (the
// fallback: each step's scope, by activity type) so a spec can read any type as its own step.

import {
  activityStep,
  definition,
  phase,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';

import type {
  ActivityRecordRow,
  CrSnapshot,
  GateCheckpoints,
  SnapshotCheckpointFinding,
  WorkflowStepRow,
} from '../../../../lib/snapshotTypes';
import { type ShownStep, type StepContext, stepViewOf } from '../model';

export const PHASE = 'phase-row-1';

let clock = 0;
// Records start a minute apart, in the order they are made here.
function made(
  id: string,
  activityType: string,
  outputData: Record<string, unknown> | null,
  phaseId: string | null = null,
): ActivityRecordRow {
  clock += 1;
  const at = new Date(Date.UTC(2026, 0, 1, 0, clock)).toISOString();
  return record({ id, activityType, phaseId, outputData, startedAt: at, completedAt: at });
}

export const triage = made('triage', 'design_triage', {
  depth: 'standard',
  payload: {
    request: { restated: 'Add a CSV export. It streams.' },
    verdict: { reason: ['Touches two areas. And more.'] },
    risks: [{ risk: 'Large exports time out. Maybe.' }],
    questions: { forRequester: [{ question: 'CSV or JSON?' }] },
    mustCover: [{ text: 'The encoding. Always UTF-8.' }],
  },
});

export const architect = made('architect', 'solution_architect', {
  contractId: 'solution_design@1',
  payload: {
    components: [
      {
        key: 'P1',
        name: 'Exporter',
        change: 'new',
        responsibility: ['Writes the CSV. Row by row.'],
        areas: ['api'],
      },
      { key: 'P2', name: 'Export button', change: 'modified', areas: ['web'] },
    ],
    approach: {
      summary: ['Stream the rows.'],
      diagrams: [{ title: 'Flow', mermaid: 'graph TD; A-->B' }],
    },
    highLevel: {
      headline: 'People can export their data',
      views: [
        {
          kind: 'flow',
          title: 'Export',
          why: 'The new path.',
          actors: ['P2', 'P1'],
          steps: [{ from: 'P2', to: 'P1', what: 'asks for the file', change: 'new' }],
        },
        {
          kind: 'wireframe',
          title: 'The page',
          why: null,
          before: [{ label: 'Toolbar', items: [{ type: 'button', label: 'Save' }] }],
          after: [
            {
              label: 'Toolbar',
              change: 'modified',
              items: [{ type: 'button', label: 'Export', change: 'new' }],
            },
          ],
        },
        {
          kind: 'before_after',
          title: 'Download',
          elements: [
            { element: 'Menu', change: 'modified', before: 'Save', after: 'Save, Export' },
          ],
        },
      ],
    },
    decisions: [{ title: 'CSV first' }],
    risks: [{ risk: 'Memory on big tables.', severity: 'high' }],
    notAddressed: [{ requirement: 'PDF export' }],
  },
  renderedDocuments: { 'design.md': '# The design\n\nStream the rows.' },
});

export const detailed = made('detailed', 'detailed_design', {
  contractId: 'detailed_design@1',
  payload: {
    summary: 'Two files. Then tests.',
    files: [
      { path: 'api/export.ts', status: 'new', change: ['Adds the exporter.'], areas: ['api'] },
      { path: 'web/button.tsx', status: 'existing', change: ['Adds a button.'], areas: ['web'] },
    ],
  },
  renderedDocuments: { 'detailed-design.md': '# Detailed design' },
});

export const testDecision = made('test-decision', 'test_determination', {
  contractId: 'test_determination@1',
  payload: {
    summary: ['The export test already shows the rows.', 'One test is new.'],
    cases: [
      {
        id: 'T1',
        action: 'add',
        requirementIds: ['R1'],
        expected: 'An empty table exports a header only.',
        spec: 'api/export.spec.ts',
        title: 'exports a header for an empty table',
        failure: 'An empty table would crash.',
      },
      {
        id: 'T2',
        action: 'strengthen',
        requirementIds: ['R2'],
        expected: 'The file is UTF-8.',
        spec: 'api/export.spec.ts',
        title: 'streams the rows',
        assertion: 'Asserts the UTF-8 byte order mark. Always.',
      },
      {
        id: 'T3',
        action: 'reuse',
        requirementIds: ['R3'],
        expected: 'The rows stream.',
        spec: 'api/export.spec.ts',
        title: 'streams the rows',
      },
      {
        id: 'T4',
        action: 'non_test',
        requirementIds: ['R4'],
        expected: 'The button uses the shared control.',
        method: 'inspection',
        how: 'Read the button file. It imports the control.',
        reason: 'A lint rule holds it.',
      },
    ],
  },
});

export const planner = made('planner', 'release_planner', {
  payload: {
    summary: 'Back end first. Then the button.',
    phases: [
      {
        title: 'Back end',
        delivers: 'The export endpoint. Tested.',
        files: [{ path: 'api/export.ts', status: 'new' }],
        steps: [{ title: 'Write the exporter', doneMeans: 'It streams. Fast.' }],
      },
      { title: 'Button', delivers: 'The button.', steps: [] },
    ],
  },
});

export const phasePlanner = made('phase-planner', 'phase_planner', { committed: true }, PHASE);

// The developer's changed files: its payload holds them, a legacy record's top level a copy.
const DEVELOPER_FILES = [
  { filePath: 'api/export.ts', operation: 'add', summary: 'The exporter.' },
  { filePath: 'web/stray.ts', operation: 'modify', summary: 'A stray edit.' },
];

export const developer = made(
  'developer',
  'developer',
  {
    payload: { summary: 'Wrote the exporter. Done.', fileChanges: DEVELOPER_FILES },
    fileChanges: DEVELOPER_FILES,
    // A ledger as the obligation step stamps it: its digest and each obligation in full.
    obligationLedger: {
      digest: '0123456789abcdef',
      obligations: [
        {
          id: 'rule.export#1',
          documentId: 'rule.export',
          n: 1,
          text: 'Streams rows.',
          title: 'Streams rows',
          level: 'must',
          evidence: 'none',
          digest: '01234567',
        },
        {
          id: 'rule.export#2',
          documentId: 'rule.export',
          n: 2,
          text: 'UTF-8 always.',
          title: 'UTF-8 always',
          level: 'must',
          evidence: 'none',
          digest: '01234567',
        },
      ],
    },
  },
  PHASE,
);

export const checks = made(
  'checks',
  'local_verification',
  {
    checks: [
      { name: 'lint', ok: true },
      { name: 'test', ok: false },
    ],
  },
  PHASE,
);

// A code review that sent its phase back: its payload as the code review contract stores it, and
// the asks the api serves for it (`reviewAsks`, the contract's own `codeReviewAsks`).
export const codeReview: ActivityRecordRow = {
  ...made(
    'code-review',
    'code_review_l2',
    {
      decision: 'rejected',
      payload: {
        verdict: 'revise',
        summary: 'Otherwise clean.',
        findings: [
          {
            id: 'F1',
            file: 'src/export.ts',
            line: 12,
            severity: 'blocking',
            category: 'correctness',
            verification: 'static_confirmed',
            finding: 'Handle an empty table. It throws.',
            evidence: '',
            quote: 'rows[0].keys()',
          },
        ],
      },
    },
    PHASE,
  ),
  reviewAsks: [
    {
      at: 'src/export.ts:12',
      anchor: 'src/export.ts',
      file: 'src/export.ts',
      weight: 'blocking',
      id: 'F1',
      rank: 'blocker',
      facts: ['Handle an empty table.', 'It throws.'],
      evidence: ['quoted: rows[0].keys()'],
    },
  ],
};

export const ci = made('ci', 'remote_ci', { decision: 'approved' }, PHASE);
export const committer = made('committer', 'phase_committer', { committed: true }, PHASE);
export const closer = made('phase-closer', 'phase_closer', {}, PHASE);
export const preview = made('preview', 'preview_deploy', { previewUrl: 'https://preview.test/' });
export const integration = made('integration', 'integration_review', {
  outcome: 'approved',
  comments: 'Works on my phone.',
});
export const finalReview = made('final-review', 'cr_reviewer', { decision: 'approved' });
export const crCloser = made('cr-closer', 'cr_closer', {
  prUrl: 'https://github.com/o/r/pull/7',
  merged: true,
});
export const other = made('other', 'something_else', { summary: 'It did a thing. Then more.' });

const PHASE_TYPES = new Set([
  'phase_planner',
  'developer',
  'local_verification',
  'code_review_l2',
  'remote_ci',
  'phase_committer',
  'phase_closer',
]);

export function everyActivity(over?: Partial<CrSnapshot>): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([]),
    phaseWorkflowDefinition: definition([]),
    crActivityRecords: [
      triage,
      architect,
      detailed,
      testDecision,
      planner,
      preview,
      integration,
      finalReview,
      crCloser,
      other,
    ],
    phases: [
      {
        phase: phase({ id: PHASE, phaseNumber: 1 }),
        activityRecords: [phasePlanner, developer, checks, codeReview, ci, committer, closer],
      },
    ],
    ...over,
  });
}

/** The step a type ran as, in its scope: a one-activity workflow step of its own. */
export function shownStep(activityType: string): ShownStep {
  const step: WorkflowStepRow = activityStep({ id: `step-${activityType}`, activityType });
  return { step, activityType, phaseId: PHASE_TYPES.has(activityType) ? PHASE : null };
}

/**
 * A step's context as the card reads it: its latest record (`record: 'latest'`), none (before it
 * ran), or a given one.
 */
export function contextOf(
  snap: CrSnapshot,
  activityType: string,
  record: ActivityRecordRow | null | 'latest' = 'latest',
): StepContext {
  const step = stepViewOf(snap, shownStep(activityType));
  return {
    snapshot: snap,
    step,
    record: record === 'latest' ? (step.records.at(-1) ?? null) : record,
  };
}

// ── A gate's checkpoints, as the snapshot serves them (verified-review-cycle 5.9) ─────────────

/** One concern a round raised, keyed as the api keys it (`<producer>:<obligation>@<target>`). */
export function concern(
  obligationId: string,
  target: string,
  over?: Partial<SnapshotCheckpointFinding>,
): SnapshotCheckpointFinding {
  return {
    key: `solution_architect:${encodeURIComponent(obligationId)}@${encodeURIComponent(target)}`,
    producer: 'solution_architect',
    obligationId,
    target,
    reviewers: ['design_review'],
    reviewRecordIds: [],
    findingId: `f-${obligationId}`,
    text: `The ${target} part misses ${obligationId}.`,
    reason: `${obligationId} does not hold`,
    toHold: `Name what makes ${obligationId} hold.`,
    anchor: target,
    isNew: true,
    ...over,
  };
}

// A part's value as the api serves it, its digest made up from its length.
function state(text: string) {
  return { digest: `d-${String(text.length)}`, text, truncated: false };
}

/**
 * A design gate of two checkpoints: `doers[0]` judged by `reviews[0]`, which raised two concerns;
 * `doers[1]` — the risks rewritten, a rollout part added, the old notes dropped — judged by
 * `reviews[1]`, whose own row closed one, while the other was derived not closed (raised again)
 * and one concern is new. `reviews[1]` empty: the second round is not reviewed yet.
 */
export function designCheckpoints(
  doers: readonly [string, string],
  reviews: readonly [readonly string[], readonly string[]],
): GateCheckpoints {
  const risk = concern('risk#1', 'risks', { reviewRecordIds: [...reviews[0]] });
  const scope = concern('scope#2', 'summary', { reviewRecordIds: [...reviews[0]] });
  const reviewed = reviews[1].length > 0;
  return {
    runId: 'run-1',
    gateStepId: 's1',
    phaseId: null,
    producer: 'solution_architect',
    checkpoints: [
      {
        round: 1,
        recordId: doers[0],
        producer: 'solution_architect',
        payloadDigest: 'p1',
        wholePayload: false,
        parts: [
          { part: 'summary', digest: 's' },
          { part: 'risks', digest: 'r1' },
          { part: 'notes', digest: 'n' },
        ],
        changedClaims: [],
        reviewRecordIds: [...reviews[0]],
        ledger: [],
        diff: null,
        findingsRead: true,
        raised: [risk, scope],
        previous: [],
      },
      {
        round: 2,
        recordId: doers[1],
        producer: 'solution_architect',
        payloadDigest: 'p2',
        wholePayload: false,
        parts: [
          { part: 'summary', digest: 's' },
          { part: 'risks', digest: 'r2' },
          { part: 'rollout', digest: 'o' },
        ],
        changedClaims: [],
        reviewRecordIds: [...reviews[1]],
        ledger: [],
        diff: {
          fromRecordId: doers[0],
          fromRound: 1,
          changed: [
            {
              part: 'risks',
              before: state('The retry may write twice.'),
              after: state('The retry writes once, under the request id.'),
            },
          ],
          added: [{ part: 'rollout', before: null, after: state('Behind a flag first.') }],
          removed: [{ part: 'notes', before: state('Old notes.'), after: null }],
          unchanged: ['summary'],
          claims: { added: [], changed: [], removed: [] },
        },
        findingsRead: true,
        raised: reviewed
          ? [
              { ...scope, reviewRecordIds: [...reviews[1]], isNew: false },
              concern('flag#3', 'rollout', { reviewRecordIds: [...reviews[1]] }),
            ]
          : [],
        previous: reviewed
          ? [
              {
                finding: risk,
                status: 'closed',
                source: 'reviewer',
                evidence: ['design#risks'],
                note: 'The request id is the key.',
                answeredBy: 'design_review',
              },
              {
                finding: scope,
                status: 'not_closed',
                source: 'derived',
                evidence: [],
                note: null,
                answeredBy: null,
              },
            ]
          : [risk, scope].map((finding) => ({
              finding,
              status: 'pending' as const,
              source: null,
              evidence: [],
              note: null,
              answeredBy: null,
            })),
      },
    ],
  };
}
