// The Dashboard's words: every attention kind says the verb the person owes
// and why (and, stuck, what clears it); every action kind the api sends has
// its button's words; a quiet step gains Logs; a row says where it is and for
// how long in every state; a rail says what a queued row starts after
// ("finishes", never "merges") and what an intake is doing.

import type { Attention } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  CR,
  cr,
  inFlightView,
  intake,
  minutesAgo,
  NOW,
  uid,
  WI,
} from '@/dispatch/features/in-flight/__fixtures__/inFlightView';
import {
  attentionWords,
  formatAge,
  heldDraftWords,
  itemName,
  lateness,
  railNote,
  rowWords,
  type WordsContext,
} from '@/dispatch/lib/inFlightWords';

const CONTEXT: WordsContext = {
  grafanaUrl: 'http://grafana.test/',
  displayNumberOf: (id) => (id === CR[41] ? 'CR-41' : null),
};

const CR_43 = { id: CR[43], number: 43 };
const DEVELOP = { activityType: 'developer', label: 'Develop' };

function withAttention(attention: Attention, over: Parameters<typeof cr>[0] = CR_43) {
  return cr({ ...over, state: 'stuck', attention });
}

type TicketKind =
  | 'ticket_review'
  | 'ticket_task'
  | 'ticket_session'
  | 'ticket_editor'
  | 'ticket_ask';

function ticket(kind: TicketKind, activityType: string, label: string) {
  return cr({
    id: CR[46],
    number: 46,
    state: 'yours',
    step: { activityType, label },
    attention: {
      kind,
      ticketId: uid(9),
      activityType,
      href: '/x',
      editorHref: null,
    },
  });
}

function stuck(attention: Attention, step: { activityType: string; label: string } = DEVELOP) {
  return attentionWords(withAttention(attention, { id: CR[45], number: 45, step }), CONTEXT);
}

describe('formatAge and lateness', () => {
  it('says an age in minutes, hours and days', () => {
    expect(formatAge(30_000)).toBe('just now');
    expect(formatAge(14 * 60_000)).toBe('14 min');
    expect(formatAge(65 * 60_000)).toBe('1 h 5 min');
    expect(formatAge(2 * 3_600_000)).toBe('2 h');
    expect(formatAge(26 * 3_600_000)).toBe('1 day');
    expect(formatAge(4 * 86_400_000)).toBe('4 days');
  });

  it('is late after a day and overdue after three, by the view’s thresholds', () => {
    const { thresholds } = inFlightView();
    expect(lateness(3_600_000, thresholds)).toBe('ok');
    expect(lateness(25 * 3_600_000, thresholds)).toBe('late');
    expect(lateness(73 * 3_600_000, thresholds)).toBe('overdue');
  });
});

describe('attentionWords — a wait on a person names the verb they owe', () => {
  it.each([
    ['ticket_review', 'design_review_l1', 'Design review', 'Review the design', 'A level 1 review'],
    ['ticket_review', 'plan_review_l2', 'Plan review', 'Review the plan', 'A level 2 review'],
    ['ticket_review', 'code_review_l3', 'Code review', 'Review the code', 'A level 3 review'],
    ['ticket_task', 'manual_check', 'Manual check', 'Finish manual check', 'mark it done'],
    ['ticket_session', 'release_planner', 'Release plan', 'Answer the planner', 'hosted session'],
    ['ticket_session', 'solution_architect', 'Solution design', 'Answer the architect', 'hosted'],
    ['ticket_editor', 'design_review_l3', 'Design review', 'Review the design', '/rogo-verdict'],
    ['ticket_editor', 'solution_architect', 'Solution design', 'Work on solution design', 'editor'],
    // mvp-rework 07 (design split): the detailed design and its review.
    [
      'ticket_review',
      'detailed_design_review_l1',
      'Detailed design review',
      'Review the detailed design',
      'A level 1 review',
    ],
    ['ticket_session', 'detailed_design', 'Detailed design', 'Answer the designer', 'hosted'],
    // mvp-rework 05: a run asked the person.
    [
      'ticket_ask',
      'solution_architect',
      'Solution design',
      "Answer the agent's question",
      'Solution design stopped to ask you',
    ],
  ] as const)('%s on %s: "%s"', (kind, activityType, label, verb, why) => {
    const words = attentionWords(ticket(kind, activityType, label), CONTEXT);
    expect(words?.verb).toBe(verb);
    expect(words?.why).toContain(why);
    expect(words?.clears).toBeNull();
  });

  it('draft_ready: "Start CR-42", after what finished, and Start is a post', () => {
    const words = attentionWords(
      cr({
        id: CR[42],
        number: 42,
        state: 'yours',
        after: [CR[41]],
        attention: {
          kind: 'draft_ready',
        },
      }),
      CONTEXT,
    );
    expect(words?.verb).toBe('Start CR-42');
    expect(words?.why).toBe('CR-41 finished, so it can start.');
    // Its Start is the change request subject's offer (`item.offers`), not a word of the web's.
    expect(words?.actions).toEqual([]);
  });

  it('draft_ready with nothing before it', () => {
    const words = attentionWords(
      cr({
        id: CR[42],
        number: 42,
        state: 'yours',
        attention: { kind: 'draft_ready' },
      }),
      CONTEXT,
    );
    expect(words?.why).toBe('Nothing is ordered before it, so it can start.');
  });

  it('a held draft_ready says it is held, not that it can start', () => {
    const item = cr({
      id: CR[42],
      number: 42,
      state: 'yours',
      attention: { kind: 'draft_ready' },
    });
    const words = attentionWords(item, CONTEXT);
    if (words === null) throw new Error('words');
    const held = heldDraftWords(words, item, 'overlap');
    expect(held.verb).toBe('CR-42 is held');
    expect(held.why).toBe(
      'Its order lets it start, but it overlaps started work, so it waits until that work lands.',
    );
  });

  it('an intake asking: "Answer 3 questions", and Answer goes to it', () => {
    const words = attentionWords(
      intake({
        id: uid(5),
        workItemId: WI.E19,
        status: 'asking',
        state: 'yours',
        questionsWaiting: 3,
        href: '/work-items/E-19/intake/1',
      }),
      CONTEXT,
    );
    expect(words?.verb).toBe('Answer 3 questions');
    expect(words?.actions.map((a) => [a.label, a.href])).toEqual([
      ['Answer', '/work-items/E-19/intake/1'],
    ]);
  });

  it('an intake submitted: "Approve 1 change request"', () => {
    const words = attentionWords(
      intake({ id: uid(5), workItemId: WI.RQ16, status: 'submitted', state: 'yours', proposes: 1 }),
      CONTEXT,
    );
    expect(words?.verb).toBe('Approve 1 change request');
    expect(words?.actions.map((a) => a.label)).toEqual(['Review the proposal']);
  });

  it('an intake still reading waits on nobody', () => {
    expect(attentionWords(intake({ id: uid(5), workItemId: WI.RQ22 }), CONTEXT)).toBeNull();
  });
});

describe('attentionWords — stuck says why, and what clears it', () => {
  it('gate_parked: the gate did not pass, out of its cycles; an override or a redo clears it', () => {
    const words = attentionWords(
      withAttention(
        {
          kind: 'gate_parked',
          reason: 'one must-fix still open',
          gateLabel: 'Design review',
          producer: 'solution_architect',
        },
        {
          id: CR[43],
          number: 43,
          station: 'design_review',
          step: {
            activityType: 'design_review_l3',
            label: 'Design review',
            cycle: { number: 3, of: 3 },
          },
        },
      ),
      CONTEXT,
    );
    expect(words?.verb).toBe('Design review did not pass');
    expect(words?.why).toBe('It ran out of its 3 review cycles: one must-fix still open');
    expect(words?.clears).toContain('Overriding the review');
  });

  it('gate_parked on a person’s call (CR-21): not converging; revising again clears it too', () => {
    const words = attentionWords(
      withAttention(
        {
          kind: 'gate_parked',
          reason: 'the same must-fix three rounds running',
          gateLabel: 'Final review',
          producer: 'solution_architect',
          parkedBecause: 'person',
        },
        {
          id: CR[43],
          number: 43,
          station: 'final_review',
          step: { activityType: 'cr_reviewer', label: 'Final review', cycle: { number: 3, of: 5 } },
        },
      ),
      CONTEXT,
    );
    expect(words?.verb).toBe('Final review is not converging');
    expect(words?.why).toBe(
      'Its reviews keep sending the same work back: the same must-fix three rounds running',
    );
    expect(words?.clears).toContain('Revising again');
  });

  it('step_failed: the step failed, with its reason; Resume clears it', () => {
    const words = stuck({ kind: 'step_failed', reason: 'exit 1' });
    expect(words?.verb).toBe('Develop failed');
    expect(words?.why).toBe('exit 1');
    expect(words?.clears).toContain('Resume');
  });

  it('step_failed with no reason says so', () => {
    expect(stuck({ kind: 'step_failed', reason: null })?.why).toBe(
      'It stopped without a reason recorded.',
    );
  });

  it('session_capped', () => {
    const words = stuck({
      kind: 'session_capped',
      reason: 'session capped (40 turns)',
    });
    expect(words?.verb).toBe('Develop hit its session cap');
    expect(words?.why).toBe('session capped (40 turns)');
  });

  // _plans/merge-conflict-with-main.md 3.4.
  it('base_conflict: a merge conflict, its reason and what clears it', () => {
    const words = stuck({
      kind: 'base_conflict',
      reason: 'Merge conflict with develop in src/picker.ts',
    });
    expect(words?.verb).toBe('Merge conflict');
    expect(words?.why).toBe('Merge conflict with develop in src/picker.ts');
    expect(words?.clears).toBe(
      'Deciding every conflict and merging clears it — or Redo, or Cancel.',
    );
    // The merge conflict tool is the change request subject's offer, not a link of the web's.
    expect(words?.actions).toEqual([]);
  });

  it('quiet: gone quiet for how long, and Logs added for its correlation id', () => {
    const words = attentionWords(
      withAttention(
        {
          kind: 'quiet',
          quietForMs: 22 * 60_000,
          correlationId: 'corr-45',
        },
        {
          id: CR[45],
          number: 45,
          step: { activityType: 'developer', label: 'Develop', phase: { number: 2, of: 2 } },
        },
      ),
      CONTEXT,
    );
    expect(words?.verb).toBe('Develop has gone quiet');
    expect(words?.why).toContain('Phase 2 of 2 is still running');
    expect(words?.why).toContain('22 min');
    const logs = words?.actions.at(-1);
    expect(logs?.label).toBe('Logs');
    expect(logs?.external).toBe(true);
    expect(logs?.href.startsWith('http://grafana.test/explore?')).toBe(true);
    // The Loki query sits JSON-encoded in Explore's panes.
    expect(decodeURIComponent(logs?.href ?? '')).toContain(String.raw`correlationId=\"corr-45\"`);
  });

  it('quiet with no correlation id has no Logs', () => {
    const words = stuck({ kind: 'quiet', quietForMs: 600_000, correlationId: null });
    expect(words?.actions).toEqual([]);
  });

  it('not_picked_up', () => {
    const words = stuck({ kind: 'not_picked_up', waitingForMs: 3 * 60_000 });
    expect(words?.verb).toBe('Nothing picks up develop');
    expect(words?.why).toBe('It was scheduled 3 min ago and no worker has started it.');
  });

  it('cannot_replay', () => {
    const words = stuck({ kind: 'cannot_replay', reason: null });
    expect(words?.verb).toBe('The workflow cannot go on');
    expect(words?.why).toBe('Its workflow task keeps failing.');
    expect(words?.clears).toContain('Redo from this step');
  });

  it('after_ended: what it came after that ended', () => {
    const words = attentionWords(
      withAttention(
        {
          kind: 'after_ended',
          ended: [
            {
              kind: 'change_request',
              id: CR[41],
              displayNumber: 'CR-41',
              status: 'failed',
              endedAt: minutesAgo(10),
            },
            {
              kind: 'change_request',
              id: CR[44],
              displayNumber: 'CR-44',
              status: 'cancelled',
              endedAt: minutesAgo(10),
            },
          ],
        },
        { id: CR[42], number: 42 },
      ),
      CONTEXT,
    );
    expect(words?.verb).toBe('CR-42 waits on work that ended');
    expect(words?.why).toBe('CR-41 failed and CR-44 was cancelled.');
  });

  it('paused_long: "Paused for 4 days"', () => {
    const words = stuck({ kind: 'paused_long', pausedForMs: 4 * 86_400_000 });
    expect(words?.verb).toBe('Paused for 4 days');
    expect(words?.clears).toBe('Resume clears it.');
  });

  // 04-join-any-session: the in-flight row of a step-in says who stepped in, on what, and since.
  it('stepped_in: who stepped in on which step; Carry on clears it', () => {
    const words = stuck({
      kind: 'stepped_in',
      stepInId: 'si-1',
      by: 'ann',
      since: minutesAgo(3),
      conversationId: 'conv-1',
    });
    expect(words?.verb).toBe('ann stepped in');
    expect(words?.why).toBe('ann stopped develop to talk with it.');
    expect(words?.clears).toBe('Carry on clears it.');
  });

  it('stepped_in_long: "Stepped in for 2 h", Carry on, Redo or Cancel clears it', () => {
    const words = stuck({
      kind: 'stepped_in_long',
      stepInId: 'si-1',
      by: 'ann',
      steppedInForMs: 2 * 3_600_000,
      conversationId: null,
    });
    expect(words?.verb).toBe('Stepped in for 2 h');
    expect(words?.why).toBe('ann stepped into develop and has not carried on.');
    expect(words?.clears).toBe('Carry on, Redo or Cancel clears it.');
  });
});

describe('rowWords — where it is, and for how long', () => {
  const view = inFlightView();
  const byId = (id: string) => {
    const item = view.items.find((i) => i.id === id);
    if (item === undefined) throw new Error(id);
    return item;
  };

  it('moving: the step and its phase, the age, the cycle past the first, and slow', () => {
    expect(rowWords(byId(CR[41]), NOW, null)).toEqual({
      l1: 'Code review, phase 2 of 3',
      l2: '14 min',
      slow: null,
    });
    expect(rowWords(byId(CR[44]), NOW, null)).toEqual({
      l1: 'Plan review',
      l2: '38 min, cycle 2 of 3',
      slow: 'usually 20 min',
    });
  });

  it('yours, stuck and queued', () => {
    expect(rowWords(byId(CR[46]), NOW, null)).toEqual({
      l1: 'Waiting for you',
      l2: 'Design review, 12 min',
      slow: null,
    });
    expect(rowWords(byId(CR[45]), NOW, null).l1).toBe('Stuck: develop');
    expect(rowWords(byId(CR[45]), NOW, null).l2).toBe('Phase 2 of 2, for 22 min');
    expect(rowWords(byId(CR[42]), NOW, null)).toEqual({
      l1: 'Queued',
      l2: 'after CR-41',
      slow: null,
    });
  });

  it('held says what holds it, in the outage’s own words; paused says for how long', () => {
    const held = cr({ id: uid(7), number: 7, state: 'held', since: minutesAgo(4) });
    const outage = {
      checkId: 'probe.temporal',
      title: 'Temporal cannot be reached',
      detail: null,
      fix: null,
      since: minutesAgo(4),
      holding: true,
      label: 'Temporal unreachable',
    };
    expect(rowWords(held, NOW, outage).l1).toBe('Held: Temporal unreachable');
    expect(rowWords(held, NOW, { ...outage, label: 'no worker' }).l1).toBe('Held: no worker');
    const paused = cr({ id: uid(8), number: 8, state: 'paused', since: minutesAgo(90) });
    expect(rowWords(paused, NOW, null)).toEqual({
      l1: 'Paused',
      l2: 'Solution design, for 1 h 30 min',
      slow: null,
    });
  });

  it('done: Merged, or Done with its PR open, and when', () => {
    const merged = cr({
      id: uid(9),
      number: 9,
      state: 'done',
      done: { merged: true, prUrl: null, mergeSha: 'a'.repeat(40), at: minutesAgo(128) },
    });
    expect(rowWords(merged, NOW, null)).toEqual({ l1: 'Merged', l2: '2 h 8 min ago', slow: null });
    const open = cr({
      id: uid(9),
      number: 9,
      state: 'done',
      done: { merged: false, prUrl: 'https://pr', mergeSha: null, at: minutesAgo(5) },
    });
    expect(rowWords(open, NOW, null).l1).toBe('Done, PR open');
  });

  it('an intake: waiting for you on its questions, or reading the code', () => {
    expect(rowWords(byId(uid(319)), NOW, null)).toEqual({
      l1: 'Waiting for you',
      l2: 'Questions, 4 min',
      slow: null,
    });
    expect(rowWords(byId(uid(322)), NOW, null).l1).toBe('Reading the code');
  });
});

describe('railNote', () => {
  it('a queued row starts when what it waits on finishes', () => {
    expect(
      railNote(
        cr({
          id: uid(3),
          number: 3,
          state: 'queued',
          waitsOn: [
            { kind: 'change_request', id: CR[41], displayNumber: 'CR-41', status: 'design' },
          ],
        }),
      ),
    ).toBe('starts when CR-41 finishes');
    expect(
      railNote(
        cr({
          id: uid(3),
          number: 3,
          state: 'queued',
          waitsOn: [
            { kind: 'change_request', id: CR[41], displayNumber: 'CR-41', status: 'design' },
            { kind: 'change_request', id: CR[44], displayNumber: 'CR-44', status: 'design' },
          ],
        }),
      ),
    ).toBe('starts when CR-41 and CR-44 finish');
  });

  it('an intake says what it is doing', () => {
    expect(
      railNote(intake({ id: uid(4), workItemId: WI.E19, status: 'asking', questionsWaiting: 3 })),
    ).toBe('3 questions before it can propose');
    expect(
      railNote(intake({ id: uid(4), workItemId: WI.RQ16, status: 'submitted', proposes: 2 })),
    ).toBe('proposes 2 change requests, nothing created yet');
  });

  it('a moving change request has none', () => {
    expect(railNote(cr({ id: uid(3), number: 3 }))).toBeNull();
  });
});

describe('itemName', () => {
  it('names a CR by its number and title, an intake by its work item and Intake N', () => {
    expect(
      itemName({ type: 'change_request', displayNumber: 'CR-4', title: 'Fix it' }, null),
    ).toEqual({ number: 'CR-4', title: 'Fix it' });
    expect(itemName({ type: 'intake', number: 2 }, { displayNumber: 'RQ-9' })).toEqual({
      number: 'RQ-9',
      title: 'Intake 2',
    });
    expect(itemName({ type: 'intake', number: 2 }, null)).toEqual({
      number: 'Intake 2',
      title: 'Intake 2',
    });
  });
});
