// The Dispatcher's facts in words: what landed (each Rogo change request once, the rest counted,
// another repository named), each out-of-date case, each judgement ("Affects …", "Not judged: no
// model is set for Ask."), an overlap's why from the touches or, without them, from its strength,
// and why two started ones cannot be ordered; Next's words for each tier and each hold; the log;
// and the day's count. Without lookups the words fall back to ids. A finding's buttons are its
// offers, worded on the api (_plans/next-actions.md 8.1; the next-actions baseline's
// `dispatch.json`).
// Phase 5 (_plans/functional-areas/functional-area-hierarchy.md): a held one's note in each tone,
// an out-of-date draft that starts fresh with its advice optional, the Dispatcher's pauses and
// resumes in its log, and a permission in words.

import type { DispatchPermission, NextItem, OutOfDate, Overlap } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  dispatchReport,
  judgement,
  outOfDateFindings,
  overlapFindings,
  REFS,
} from '@/dispatch/features/in-flight/__fixtures__/dispatchReport';
import {
  CR,
  minutesAgo,
  NOW,
  REPO_ADMIN,
} from '@/dispatch/features/in-flight/__fixtures__/inFlightView';

import {
  actedWords,
  actorWords,
  ageWords,
  BARE_LOOKUPS,
  changeRequestNumberIn,
  type DispatchLookups,
  judgedTodayWords,
  judgementLine,
  landedWords,
  nextWhat,
  nextWhy,
  outOfDateJudgement,
  outOfDateWhy,
  overlapWhere,
  overlapWhy,
  permissionWords,
  waitsForList,
  waitsNoteText,
  waitsNoteWords,
} from './dispatchWords';

const NAMES = new Map<string, string>(
  Object.entries({
    orchestration: 'Orchestration',
    workflow: 'Workflow',
    projections: 'Projections',
    'change-requests': 'Change requests',
  }),
);

const LOOKUPS: DispatchLookups = {
  functionalAreaName: (_repositoryId, id) => NAMES.get(id) ?? id,
  functionalAreaPath: (_repositoryId, id) =>
    id === 'workflow' ? 'Orchestration › Workflow' : (NAMES.get(id) ?? id),
  repositoryName: (id) => (id === REPO_ADMIN ? 'rogo-admin' : 'rogo-mvp'),
  workItemNumber: (id) => (id === REFS[41].workItemId ? 'E-7' : null),
  waitsOn: (id) => (id === CR[42] ? ['CR-41'] : []),
  touchOf: (ref, _repositoryId, areaId) => {
    if (ref.id === CR[41] && areaId === 'workflow') {
      return { how: 'changed', files: 4, undeclared: false };
    }
    if (ref.id === CR[43]) return { how: 'declared' };
    return null;
  },
};

type Landed = Extract<OutOfDate, { kind: 'landed' }>;

function landed41(): Landed {
  const finding = outOfDateFindings()[0];
  if (finding?.kind !== 'landed') throw new Error('fixture');
  return finding;
}

describe('dispatchWords — small words', () => {
  it('ages', () => {
    expect(ageWords(minutesAgo(0), NOW)).toBe('just now');
    expect(ageWords(minutesAgo(14), NOW)).toBe('14 min');
    expect(ageWords(minutesAgo(125), NOW)).toBe('2 h 5 min');
    expect(ageWords(minutesAgo(3 * 24 * 60), NOW)).toBe('3 days');
  });
});

describe('dispatchWords — who', () => {
  it('names the Dispatcher, a system, a person, and a person through a model', () => {
    expect(actorWords('system:dispatcher')).toBe('the Dispatcher');
    expect(actorWords('system:ops-bot')).toBe('a system');
    expect(actorWords('jana@ledgerly')).toBe('jana@ledgerly');
    expect(actorWords('via:00000000-0000-4000-8000-0000000000d1:auth0|jana')).toBe(
      'auth0|jana via chat',
    );
    expect(actorWords('via:editor:claude_code:jana@ledgerly')).toBe(
      'jana@ledgerly via Claude Code',
    );
    expect(actorWords(null)).toBeNull();
  });
});

describe('dispatchWords — out of date', () => {
  it('says what landed: each change request once, the rest counted, in their functional areas', () => {
    expect(landedWords(landed41(), LOOKUPS)).toBe(
      'CR-40 landed in Orchestration (3 files), and 2 commits outside Rogo in Workflow',
    );
    expect(outOfDateWhy(landed41(), LOOKUPS)).toBe(
      'Since its base: CR-40 landed in Orchestration (3 files), and 2 commits outside Rogo in Workflow.',
    );
  });

  it('names another repository, and a draft is out of date since it was written', () => {
    const finding: Landed = {
      ...landed41(),
      basis: { kind: 'brief', sha: 'a', at: null },
      landed: [
        {
          repositoryId: REPO_ADMIN,
          sha: 'x',
          at: minutesAgo(5),
          subject: 'Merge CR-9',
          changeRequest: { id: CR[44], displayNumber: 'CR-9' },
          functionalAreas: [{ functionalAreaId: 'projections', files: 3 }],
        },
      ],
    };
    expect(outOfDateWhy(finding, LOOKUPS)).toBe(
      'Since it was written: CR-9 landed in Projections (3 files, in rogo-admin).',
    );
  });

  it('falls back to ids without lookups', () => {
    expect(landedWords(landed41(), BARE_LOOKUPS)).toBe(
      'CR-40 landed in orchestration (3 files), and 2 commits outside Rogo in workflow',
    );
  });

  it('says each other case in one line', () => {
    const base = { key: 'k', changeRequest: REFS[41], proposes: null };
    expect(
      outOfDateWhy(
        { ...base, kind: 'plan_moved', version: 2, what: 'Amounts in minor units.' },
        LOOKUPS,
      ),
    ).toBe('E-7’s plan moved to v2, which names CR-41.');
    expect(
      outOfDateWhy(
        { ...base, kind: 'basis_unknown', basis: landed41().basis, why: 'no_such_commit' },
        LOOKUPS,
      ),
    ).toBe('Its base commit is no longer on main, so what landed since cannot be said.');
    expect(
      outOfDateWhy({ ...base, kind: 'functional_area_gone', functionalAreaId: 'ledger' }, LOOKUPS),
    ).toBe('It declared the functional area ledger, which is no longer in the code map.');
  });

  it('says the judgement: a verdict in info, or why there is none', () => {
    const judged = { today: 50, max: 50 };
    expect(judgementLine(judgement(), judged)).toEqual({
      label: 'Affects',
      text: 'CR-40 moved the step boundary CR-41’s plan emits its events at.',
      judged: true,
    });
    expect(judgementLine(judgement({ status: 'no_model' }), judged)).toEqual({
      label: 'Not judged:',
      text: 'no model is set for Ask.',
      judged: false,
    });
    expect(judgementLine(judgement({ status: 'over_budget' }), judged).text).toBe(
      'today’s limit (50 of 50).',
    );
    expect(judgementLine(judgement({ status: 'waits' }), judged, ['CR-41']).text).toBe(
      'it waits on CR-41; it is judged when its turn comes.',
    );
    expect(judgementLine(judgement({ status: 'pending' }), judged).label).toBe('Not judged yet:');
    expect(judgementLine(judgement({ status: 'failed' }), judged).judged).toBe(false);
  });

  it('puts what a reworked plan changes under a plan_moved finding', () => {
    const moved: OutOfDate = {
      kind: 'plan_moved',
      key: 'k',
      changeRequest: REFS[41],
      version: 2,
      what: 'Amounts in minor units.',
      proposes: null,
    };
    expect(outOfDateJudgement(moved, { today: 0, max: 50 }, LOOKUPS)).toEqual({
      label: 'What changes:',
      text: 'Amounts in minor units.',
      judged: true,
    });
    const waits = outOfDateFindings()[1];
    if (waits === undefined) throw new Error('fixture');
    expect(outOfDateJudgement(waits, { today: 0, max: 50 }, LOOKUPS)?.text).toBe(
      'it waits on CR-41; it is judged when its turn comes.',
    );
  });
});

describe('dispatchWords — overlaps', () => {
  const [started, declared] = overlapFindings() as [Overlap, Overlap];

  it('says where they meet, with the functional area’s path', () => {
    expect(overlapWhere(started, LOOKUPS)).toBe('Orchestration › Workflow in rogo-mvp');
    expect(
      overlapWhere(
        {
          ...declared,
          capability: { id: CR[40], name: 'Payments', otherRepositoryName: 'rogo-admin' },
        },
        LOOKUPS,
      ),
    ).toBe('Payments, across rogo-mvp and rogo-admin');
  });

  it('says how each touches it, and that two started ones cannot be ordered', () => {
    expect(overlapWhy(started, LOOKUPS)).toBe(
      'CR-41 changed Workflow (4 files); CR-43 declared it. Both have started, so neither can be ordered after the other.',
    );
  });

  it('says the strength when the touches are unknown', () => {
    expect(overlapWhy(declared, LOOKUPS)).toBe(
      'Both touch Change requests in rogo-mvp: declared or targeted only.',
    );
  });

  // _plans/dispatcher-keeps-work-moving.md, 6.2: sharing the area and no file holds neither.
  it('says when the two share the area and no file', () => {
    expect(overlapWhy({ ...declared, files: 'none' }, LOOKUPS)).toBe(
      'Both touch Change requests in rogo-mvp: declared or targeted only. They share the area, no file: neither holds the other.',
    );
    expect(overlapWhy({ ...declared, files: 'shared' }, LOOKUPS)).toBe(
      'Both touch Change requests in rogo-mvp: declared or targeted only.',
    );
  });
});

describe('dispatchWords — next', () => {
  const report = dispatchReport();
  const [ready, intake] = report.next as [NextItem, NextItem];

  it('says what to start, and why', () => {
    expect(nextWhat(ready)).toBe('Start CR-52');
    expect(nextWhy(ready, report, LOOKUPS)).toBe(
      'Its turn has come, and nothing landed since its brief.',
    );
    expect(nextWhat(intake)).toBe('Start intake on B-30');
    expect(nextWhy(intake, report, LOOKUPS)).toBe('To Do, with nothing before it and no intake.');
  });

  it('says why the Dispatcher, switched on, holds one', () => {
    expect(
      nextWhy({ ...ready, kind: 'ready', held: 'no_new_work' } as NextItem, report, LOOKUPS),
    ).toMatch(/the system status lets no new work start/);
    expect(
      nextWhy({ ...ready, kind: 'ready', held: 'hourly_cap' } as NextItem, report, LOOKUPS),
    ).toMatch(/most starts for this hour/);
  });

  it('says why one is held whatever the switch: it overlaps started work, or the map is invalid', () => {
    expect(nextWhy({ ...ready, kind: 'ready', held: 'overlap' } as NextItem, report, LOOKUPS)).toBe(
      'Its turn has come. It overlaps started work, so it waits until that work lands.',
    );
    expect(
      nextWhy({ ...ready, kind: 'ready', held: 'code_map_invalid' } as NextItem, report, LOOKUPS),
    ).toBe('Its turn has come. The Dispatcher does not start it: the code map is invalid.');
  });

  it('says what landed under a ready one judged unaffected', () => {
    const unaffected = outOfDateFindings()[2];
    if (unaffected?.kind !== 'landed') throw new Error('fixture');
    const item: NextItem = {
      kind: 'ready',
      changeRequest: REFS[44],
      since: minutesAgo(5),
      held: null,
      waitsFor: [],
      proposes: null,
    };
    expect(nextWhy(item, report, LOOKUPS)).toBe(
      'Out of date, judged unaffected: 1 commit outside Rogo in Projections.',
    );
  });

  it('says a ready one overlaps running work, and an out-of-date one starts fresh', () => {
    const overlapping: NextItem = {
      kind: 'ready_overlaps',
      changeRequest: REFS[52],
      since: minutesAgo(5),
      with: REFS[48],
      functionalAreas: ['change-requests'],
      proposes: null,
    };
    expect(nextWhy(overlapping, report, LOOKUPS)).toBe(
      'CR-52 is ready; CR-48, running, also changes Change requests.',
    );
    // 5.5 changed this: it no longer waits for a person ("… a person decides"). A draft starts
    // fresh on the new code (1.7), so it carries Start; the advice beside it is optional.
    const stale: NextItem = {
      kind: 'ready_out_of_date',
      changeRequest: REFS[52],
      since: minutesAgo(5),
      held: null,
      judgement: judgement({ status: 'no_model' }),
      proposes: null,
      advice: null,
    };
    expect(nextWhy(stale, report, LOOKUPS)).toBe(
      'Out of date and not judged. It starts fresh on the new code.',
    );
    const affected: NextItem = {
      ...stale,
      judgement: judgement(),
      advice: { kind: 'edit_brief', changeRequestId: CR[41] },
    };
    expect(nextWhy(affected, report, LOOKUPS)).toBe(
      'Out of date, and judged affected. It starts fresh on the new code. Editing its brief first is optional.',
    );
    const unsure: NextItem = {
      ...stale,
      judgement: judgement({ status: 'unsure' }),
      advice: { kind: 'rework_plan', epicDisplay: 'E-7', judgementId: null },
    };
    expect(nextWhy(unsure, report, LOOKUPS)).toBe(
      'Out of date, and the judgement is unsure. It starts fresh on the new code. Reworking its Epic’s plan first is optional.',
    );
    expect(nextWhy({ ...stale, held: 'hourly_cap' }, report, LOOKUPS)).toMatch(
      /most starts for this hour/,
    );
  });
});

describe('dispatchWords — held', () => {
  const waits = [
    { changeRequestId: CR[41], displayNumber: 'CR-41', functionalAreas: ['Workflow'] },
    { changeRequestId: CR[43], displayNumber: 'CR-43', functionalAreas: [] },
  ];

  it('lists what it waits for, each with where they meet', () => {
    expect(waitsForList(waits)).toBe('CR-41 (Workflow) and CR-43');
  });

  it('says it in each tone: held by the report, refused at Start, or warned', () => {
    expect(waitsNoteText(waitsNoteWords('held', 'overlap', 2), waits)).toBe(
      'Held: waits for CR-41 (Workflow) and CR-43, started work it overlaps.',
    );
    expect(waitsNoteText(waitsNoteWords('held', 'overlap', 2), waits, { lead: false })).toBe(
      'waits for CR-41 (Workflow) and CR-43, started work it overlaps.',
    );
    expect(waitsNoteText(waitsNoteWords('refused', 'overlap', 2), waits)).toBe(
      'Not started: it waits for CR-41 (Workflow) and CR-43, started work it overlaps. The Dispatcher starts it once that work lands, or allow them to run together.',
    );
    expect(waitsNoteText(waitsNoteWords('warned', 'overlap', 2), waits)).toBe(
      'Overlaps started work: CR-41 (Workflow) and CR-43. Start it anyway, or let it wait until that work lands.',
    );
  });

  it('says an invalid code map, and what it meets besides', () => {
    expect(waitsNoteText(waitsNoteWords('warned', 'code_map_invalid', 0), [])).toBe(
      'The code map is invalid: whether it overlaps started work cannot be told. Start it anyway, or fix the code map first.',
    );
    expect(waitsNoteText(waitsNoteWords('held', 'code_map_invalid', 1), waits.slice(0, 1))).toBe(
      'Held: its repository’s code map is invalid, so whether it overlaps started work cannot be told. It also meets CR-41 (Workflow).',
    );
  });
});

describe('dispatchWords — running together', () => {
  const permission: DispatchPermission = {
    id: '00000000-0000-4000-8000-00000000e001',
    customerId: '00000000-0000-4000-8000-00000000e002',
    repositoryId: '00000000-0000-4000-8000-00000000e003',
    earlierChangeRequestId: CR[48],
    laterChangeRequestId: REFS[52].id,
    declaredAtGrant: ['change-requests'],
    grantedBy: 'jana@ledgerly',
    grantedAt: minutesAgo(125),
  };

  it('says which runs beside which, who allowed it and when', () => {
    const report = dispatchReport();
    const numberOf = (id: string) => changeRequestNumberIn(report, BARE_LOOKUPS, id);
    expect(permissionWords(permission, numberOf, NOW)).toEqual({
      what: 'CR-52 runs beside CR-48',
      by: 'Allowed by jana@ledgerly 2 h 5 min ago',
    });
    expect(
      permissionWords({ ...permission, grantedAt: new Date(NOW).toISOString() }, numberOf, NOW).by,
    ).toBe('Allowed by jana@ledgerly just now');
  });

  it('finds a number in the report, then in the lookups, else says a change request', () => {
    const report = dispatchReport();
    expect(changeRequestNumberIn(report, BARE_LOOKUPS, CR[41])).toBe('CR-41');
    expect(
      changeRequestNumberIn(
        report,
        { ...BARE_LOOKUPS, changeRequestNumber: () => 'CR-77' },
        CR[40],
      ),
    ).toBe('CR-77');
    expect(changeRequestNumberIn(null, BARE_LOOKUPS, CR[40])).toBe('a change request');
  });
});

describe('dispatchWords — the log and the day', () => {
  it('says what it did, and who switched it', () => {
    const [off, started, refused] = dispatchReport().acted;
    if (off === undefined || started === undefined || refused === undefined)
      throw new Error('fixture');
    expect(actedWords(off)).toEqual({
      what: 'Switched off',
      by: 'by jana@ledgerly',
      outcome: null,
      why: null,
    });
    expect(actedWords(started).what).toBe('Started CR-48');
    expect(actedWords(refused)).toEqual({
      what: 'Start of CR-46 refused',
      by: null,
      outcome: 'refused',
      why: 'CR-46 was started by someone else first.',
    });
  });

  it('says what it paused and resumed, and a pause it could not make', () => {
    const at = minutesAgo(5);
    const cr = { id: CR[43], displayNumber: 'CR-43' };
    const base = { id: CR[50], changeRequest: cr, by: 'system:dispatcher', at };
    expect(actedWords({ ...base, kind: 'pause', outcome: 'done', reason: null })).toEqual({
      what: 'Paused CR-43',
      by: null,
      outcome: null,
      why: 'It came to overlap earlier work; it resumes once that work lands.',
    });
    expect(actedWords({ ...base, kind: 'resume', outcome: 'done', reason: null }).what).toBe(
      'Resumed CR-43',
    );
    expect(
      actedWords({ ...base, kind: 'pause', outcome: 'refused', reason: 'It is parked.' }),
    ).toEqual({
      what: 'Pause of CR-43 refused',
      by: null,
      outcome: 'refused',
      why: 'It is parked.',
    });
  });

  it('counts the day’s judgements, or says no model is set', () => {
    expect(judgedTodayWords(dispatchReport())).toBe('2 of 50 judged today');
    const [first] = outOfDateFindings();
    if (first?.kind !== 'landed') throw new Error('fixture');
    const noModel = { ...first, judgement: judgement({ status: 'no_model' }) };
    expect(judgedTodayWords(dispatchReport({ outOfDate: [noModel] }))).toBe(
      'No model is set for Ask: nothing is judged',
    );
  });
});

describe('shadow action words', () => {
  it('does not label a hypothetical release as a switch change', () => {
    const action = {
      id: 'shadow',
      kind: 'shadow_release' as const,
      changeRequest: { id: 'cr21', displayNumber: 'CR-21' },
      outcome: 'done' as const,
      reason: '{}',
      by: 'system:dispatcher',
      at: '2026-11-10T12:00:00.000Z',
    };
    expect(actedWords(action)).toMatchObject({ what: 'Would release CR-21' });
    expect(actedWords(action).why).toContain('no release was sent');
    expect(actedWords({ ...action, kind: 'shadow_comparison' })).toMatchObject({
      what: 'Compared release policies',
    });
  });
});
