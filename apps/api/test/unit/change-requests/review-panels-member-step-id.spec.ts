import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
// A panel member's step id (_plans/review-panels.md, 3.9; "One identity per member"): each member
// runs under `activityStepId(stepId, type) + memberStepSuffix(key)` — `…--design_review_l2~m1` —
// its own folder and ticket slot, while the consolidator writes the step's normal folder.
//
//   - `parseMemberStepId` reads a member step id back into its parts, and nothing else;
//   - `gatePositionOf` reads a member's step key as the single reviewer's, so a member at cycle 2
//     gets the same gate history text a single reviewer does — earlier rounds, the documents
//     since the delivery, this round's verification and "Now";
//   - the gate trail reads folders by their exact names, so a member's folder of an earlier round
//     is never read as the reviewer's entry: the consolidator's is;
//   - `placeRecord` places a member on the step its panel runs, at CR level and in a phase.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  activityStepId,
  parseMemberStepId,
  parseStepKey,
  phaseStepId,
  stepKey,
} from '../../../src/change-requests/core/deliverables/layout.js';
import {
  memberStepSuffix,
  panelMemberKey,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  buildGateTrail,
  gatePositionOf,
} from '../../../src/change-requests/core/gate-history/index.js';
import {
  crFacts,
  recordFacts,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { placeRecord } from '../../../src/change-requests/core/pipeline/in-flight/current-step.js';
import type {
  CrHistory,
  CrHistoryInput,
} from '../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import { GateHistoryBuilder } from '../../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import {
  type ChangedFile,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import {
  codeReview,
  DESIGN_GATE,
  DESIGN_OPENING,
  DOCS,
  design,
  designReview,
  developer,
  file,
  foldersOf,
  must,
  PHASE_GATE,
  PHASE_OPENING,
  resultJson,
  shaAt,
  stubGit,
  type TrailFile,
  writeTrail,
} from '../../_helpers/gate-trail.js';

// A member's step id of `stepId`, as the executor composes it.
function memberStepId(stepId: string, key: string): string {
  return `${stepId}${memberStepSuffix(key)}`;
}

const DESIGN_REVIEWER = activityStepId(DESIGN_GATE, 'design_review_l2');
const CODE_REVIEWER = activityStepId(PHASE_GATE, 'code_review_l2');

describe('parseMemberStepId', () => {
  it('round-trips every member key, at CR level and in a phase', () => {
    for (const stepId of [
      DESIGN_REVIEWER,
      CODE_REVIEWER,
      activityStepId('default-cr-9', 'cr_reviewer'),
    ]) {
      for (const index of [0, 1, 2, 3]) {
        const key = panelMemberKey(index);
        const member = memberStepId(stepId, key);
        const parsed = parseMemberStepId(member);
        expect(parsed).toEqual({ stepId, key });
        expect(memberStepId(must(parsed).stepId, must(parsed).key)).toBe(member);
      }
    }
  });

  it("is null for a single agent's or a consolidator's step id, and for anything malformed", () => {
    for (const stepId of [
      DESIGN_REVIEWER,
      CODE_REVIEWER,
      PHASE_GATE,
      `${DESIGN_REVIEWER}~`,
      `${DESIGN_REVIEWER}~x1`,
      `${DESIGN_REVIEWER}~m`,
      `${DESIGN_REVIEWER}~m1~m2`,
      `${DESIGN_REVIEWER}~m1/cycle-2`,
      '~m1',
      '',
    ]) {
      expect(parseMemberStepId(stepId), stepId).toBeNull();
    }
  });

  it("is read out of a member's step key, which parseStepKey already accepts", () => {
    const key = must(parseStepKey(stepKey(memberStepId(DESIGN_REVIEWER, 'm2'), 2)));
    expect(key.cycle).toBe(2);
    expect(parseMemberStepId(key.stepId)).toEqual({ stepId: DESIGN_REVIEWER, key: 'm2' });
  });
});

describe('gatePositionOf: a member sits where a single reviewer of its type sits', () => {
  it('at the CR-level design gate and at the phase gate, at cycles 1 and 2', () => {
    for (const [stepId, type] of [
      [DESIGN_REVIEWER, 'design_review_l2'],
      [CODE_REVIEWER, 'code_review_l2'],
    ] as const) {
      for (const cycle of [1, 2]) {
        const single = gatePositionOf(stepKey(stepId, cycle), type);
        expect(single).not.toBeNull();
        expect(gatePositionOf(stepKey(memberStepId(stepId, 'm1'), cycle), type)).toEqual(single);
      }
    }
  });

  it("is null for a member step key read as another type's", () => {
    expect(
      gatePositionOf(stepKey(memberStepId(DESIGN_REVIEWER, 'm1'), 2), 'design_review_l3'),
    ).toBeNull();
  });
});

describe('the gate trail reads folders by their exact names: a member folder is not the reviewer', () => {
  const position = must(gatePositionOf(stepKey(DESIGN_REVIEWER, 2), 'design_review_l2'));
  const opening = file(
    DESIGN_OPENING,
    1,
    'result.json',
    resultJson(design(['Retry with backoff.'], 'Webhook sender')),
    100,
  );
  const memberFolders = [
    file(
      memberStepId(DESIGN_REVIEWER, 'm1'),
      1,
      'result.json',
      resultJson(designReview('approve')),
      105,
    ),
    file(
      memberStepId(DESIGN_REVIEWER, 'm2'),
      1,
      'result.json',
      resultJson(
        designReview('revise', [
          { id: 'm2-c1', sectionId: 'risks', comment: ['A member-only remark.'], kind: 'question' },
        ]),
      ),
      106,
    ),
  ];

  it("round 1's reviewer entry is the consolidator's folder, whatever the members said", () => {
    const consolidated = file(
      DESIGN_REVIEWER,
      1,
      'result.json',
      resultJson(designReview('revise')),
      110,
    );
    const trail = buildGateTrail(position, foldersOf([opening, ...memberFolders, consolidated]));
    const round = must(trail.rounds[0]);
    expect(round.reviewers).toHaveLength(1);
    expect(round.reviewers[0]).toMatchObject({
      activityType: 'design_review_l2',
      deliveredSha: shaAt(110),
      result: { kind: 'json', payload: { verdict: 'revise' } },
    });
  });

  it('with only member folders the round has no reviewer entry', () => {
    const trail = buildGateTrail(position, foldersOf([opening, ...memberFolders]));
    expect(trail.rounds.flatMap((r) => r.reviewers)).toEqual([]);
  });
});

// ── The whole gate history, member vs single reviewer ─────────────────────────────────────────

let worktree: string;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'member-gate-history-'));
});

afterEach(async () => {
  resetGitService();
  await rm(worktree, { recursive: true, force: true });
});

function build(
  over: Partial<CrHistoryInput> & Pick<CrHistoryInput, 'stepKey'>,
): Promise<CrHistory> {
  return new GateHistoryBuilder(gateDefinitionFixture).build({
    activityType: 'developer',
    activityRole: 'reviewer',
    crDocsDirRel: DOCS,
    phaseId: null,
    repositoryId: 'repo-1',
    changeRequestId: 'cr-7',
    changeRequestBranch: 'feature/cr-7-retry-bound',
    worktreePath: worktree,
    stepParameters: { assuranceLevel: 2 },
    reviewComments: [],
    ...over,
  });
}

// The single reviewer's history and the member's, built over the same worktree.
async function singleAndMember(
  stepId: string,
  activityType: string,
  cycle: number,
  phaseId: string | null,
): Promise<[CrHistory, CrHistory]> {
  const single = await build({ activityType, phaseId, stepKey: stepKey(stepId, cycle) });
  const member = await build({
    activityType,
    phaseId,
    stepKey: stepKey(memberStepId(stepId, 'm1'), cycle),
  });
  return [single, member];
}

describe('a member gets the same gate history a single reviewer does', () => {
  it('the design gate at cycle 2: round 1 in full and the documents since its delivery', async () => {
    const files: TrailFile[] = [
      file(
        DESIGN_OPENING,
        1,
        'result.json',
        resultJson(design(['Retry with backoff.'], 'Webhook sender')),
        100,
      ),
      // The members of round 1, then the consolidator, who wrote the step's folder.
      file(
        memberStepId(DESIGN_REVIEWER, 'm1'),
        1,
        'result.json',
        resultJson(designReview('approve')),
        105,
      ),
      file(
        memberStepId(DESIGN_REVIEWER, 'm2'),
        1,
        'result.json',
        resultJson(
          designReview('revise', [
            {
              id: 'm2-c1',
              sectionId: 'risks',
              comment: ['A member-only remark.'],
              kind: 'question',
            },
          ]),
        ),
        106,
      ),
      file(
        DESIGN_REVIEWER,
        1,
        'result.json',
        resultJson(
          designReview('revise', [
            {
              id: 'c1',
              sectionId: 'approach',
              comment: ['The retry has no bound.'],
              kind: 'must_fix',
            },
          ]),
        ),
        110,
      ),
      file(
        activityStepId(DESIGN_GATE, 'solution_architect'),
        2,
        'result.json',
        resultJson(design(['Retry at most three times.'], 'Webhook sender')),
        120,
      ),
      // Round 2's own briefs: the run in flight, never history.
      file(DESIGN_REVIEWER, 2, 'instructions.md', 'brief', null),
      file(memberStepId(DESIGN_REVIEWER, 'm1'), 2, 'instructions.md', 'brief', null),
    ];
    stubGit({
      worktree,
      commits: await writeTrail(worktree, files),
      committed: new Map([[`${DOCS}/design/`, [`${DOCS}/design/design.md`]]]),
      diffRows: (from) =>
        from === shaAt(100)
          ? [{ path: `${DOCS}/design/design.md`, op: 'M', additions: 4, deletions: 1 }]
          : [],
    });

    const [single, member] = await singleAndMember(DESIGN_REVIEWER, 'design_review_l2', 2, null);
    expect(member).toEqual(single);
    expect(single.reviewCommentsFromCycle).toBe(1);
    expect(single.text).toContain('## Gate history — attempt 2');
    expect(single.text).toContain('design_review_l2: REVISE');
    expect(single.text).toContain('The retry has no bound.');
    expect(single.text).toContain('### Now — the documents since the cycle 1 delivery');
    // The members' folders of round 1 are no reviewer's entry.
    expect(single.text.match(/^design_review_l2: /gm)).toHaveLength(1);
    expect(single.text).not.toContain('A member-only remark.');
  });

  const CODE_FILES: TrailFile[] = [
    file(
      PHASE_OPENING,
      1,
      'result.json',
      resultJson(developer(['Bounded the webhook retry.'], [['src/retry.ts', false]])),
      100,
    ),
    file(
      activityStepId(PHASE_GATE, 'local_verification'),
      1,
      'result.md',
      'RESULT: passed\n\n$ npm run test (exit 0)\n',
      105,
    ),
    file(
      memberStepId(CODE_REVIEWER, 'm1'),
      1,
      'result.json',
      resultJson(
        codeReview('revise', [
          { id: 'm1-f1', file: 'src/retry.ts', line: 2, finding: ['A member-only finding.'] },
        ]),
      ),
      108,
    ),
    file(
      CODE_REVIEWER,
      1,
      'result.json',
      resultJson(
        codeReview('revise', [
          { id: 'f1', file: 'src/retry.ts', line: 14, finding: ['The loop makes four attempts.'] },
        ]),
      ),
      110,
    ),
    file(
      activityStepId(PHASE_GATE, 'developer'),
      2,
      'result.json',
      resultJson(developer(['Stopped at three attempts.'], [['src/retry.ts', false]])),
      120,
    ),
    file(
      activityStepId(PHASE_GATE, 'local_verification'),
      2,
      'result.md',
      'RESULT: passed\n\n$ npm run test (exit 0)\n',
      130,
    ),
  ];
  const WORKTREE_ROWS: ChangedFile[] = [
    { path: 'src/retry.ts', op: 'M', additions: 4, deletions: 2 },
  ];

  it("the phase gate at cycle 2: round 1, this round's verification and Now", async () => {
    stubGit({
      worktree,
      commits: await writeTrail(worktree, CODE_FILES),
      worktreeRows: WORKTREE_ROWS,
    });
    const [single, member] = await singleAndMember(
      CODE_REVIEWER,
      'code_review_l2',
      2,
      'phase-row-1',
    );
    expect(member).toEqual(single);
    expect(single.reviewCommentsFromCycle).toBe(1);
    expect(single.text).toContain('## Gate history — attempt 2');
    expect(single.text).toContain('The loop makes four attempts.');
    expect(single.text).toContain('### Verification — this round (cycle 2)');
    expect(single.text).toContain('### Now — uncommitted in this phase');
    expect(single.text.match(/^code_review_l2: /gm)).toHaveLength(1);
    expect(single.text).not.toContain('A member-only finding.');
  });

  it("the phase gate at cycle 1: this round's verification and Now", async () => {
    stubGit({
      worktree,
      commits: await writeTrail(worktree, CODE_FILES.slice(0, 2)),
      worktreeRows: WORKTREE_ROWS,
    });
    const [single, member] = await singleAndMember(
      CODE_REVIEWER,
      'code_review_l2',
      1,
      'phase-row-1',
    );
    expect(member).toEqual(single);
    expect(single.text).toContain('### Verification — this round (cycle 1)');
    expect(single.text).toContain('### Now — uncommitted in this phase');
  });
});

describe('placeRecord: the in-flight board places a member on the step its panel runs', () => {
  it('a CR-level member', () => {
    const single = recordFacts('design_review_l2', stepKey(DESIGN_REVIEWER, 2));
    const member = recordFacts('design_review_l2', stepKey(memberStepId(DESIGN_REVIEWER, 'm2'), 2));
    const cr = crFacts({ records: [single, member] });
    const placed = must(placeRecord(cr, member));
    const reference = must(placeRecord(cr, single));
    expect(placed).toEqual({ ...reference, record: member });
    expect(placed).toMatchObject({
      stepId: DESIGN_GATE,
      phaseNumber: null,
      station: 'design_review',
    });
    expect(placed.definitionStep?.id).toBe(DESIGN_GATE);
  });

  it('a phase member', () => {
    const phaseGate = phaseStepId(2, 'default-phase-2');
    const reviewer = activityStepId(phaseGate, 'code_review_l2');
    const single = recordFacts('code_review_l2', stepKey(reviewer, 1), { phaseId: 'p2' });
    const member = recordFacts('code_review_l2', stepKey(memberStepId(reviewer, 'm1'), 1), {
      phaseId: 'p2',
    });
    const cr = crFacts({ status: 'implementation', records: [single, member] });
    const placed = must(placeRecord(cr, member));
    expect(placed).toEqual({ ...must(placeRecord(cr, single)), record: member });
    expect(placed).toMatchObject({ stepId: phaseGate, phaseNumber: 2, station: 'build' });
    expect(placed.definitionStep?.id).toBe('default-phase-2');
  });
});
