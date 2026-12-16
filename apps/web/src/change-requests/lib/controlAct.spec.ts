// What `?act=` opens the change request page on (stage 3, 6d; stage 4, 9a): `redo` carries the
// step a Dispatcher's suggestion names, the judgement it came from, or a reworked plan's note —
// as `apps/api/src/dispatch/core/suggestions.ts` builds the link.

import { describe, expect, it } from 'vitest';

import { controlActOf, redoAskOf, redoHrefOf } from './controlAct';

describe('controlActOf', () => {
  it('reads the three actions and nothing else', () => {
    expect(controlActOf('redo')).toBe('redo');
    expect(controlActOf('override')).toBe('override');
    expect(controlActOf('resume')).toBe('resume');
    expect(controlActOf('rework')).toBeNull();
    expect(controlActOf('')).toBeNull();
  });
});

describe('redoAskOf', () => {
  it('reads the step, the judgement and the note', () => {
    const query = new URLSearchParams(
      '?act=redo&step=plan&from=00000000-0000-4000-8000-0000000000f1',
    );
    expect(
      redoAskOf({
        step: query.get('step') ?? undefined,
        from: query.get('from') ?? undefined,
      }),
    ).toEqual({
      step: 'plan',
      activityType: null,
      judgementId: '00000000-0000-4000-8000-0000000000f1',
      note: null,
    });
    expect(redoAskOf({ note: 'Plan v2: minor units.' })).toEqual({
      step: null,
      activityType: null,
      judgementId: null,
      note: 'Plan v2: minor units.',
    });
  });

  // 10, step 2: the design is two steps since 07; a link written before names `design`, the whole
  // design, read as its earliest step.
  it('reads the two design steps, and an old link’s `design` as the high-level design', () => {
    expect(redoAskOf({ step: 'detailed_design' }).step).toBe('detailed_design');
    expect(redoAskOf({ step: 'high_level_design' }).step).toBe('high_level_design');
    expect(redoAskOf({ step: 'design' })).toEqual({
      step: 'high_level_design',
      activityType: null,
      judgementId: null,
      note: null,
    });
  });

  it('any other step is an activity: the Dashboard’s parked gate names its producer', () => {
    expect(redoAskOf({ step: 'solution_architect' })).toEqual({
      step: null,
      activityType: 'solution_architect',
      judgementId: null,
      note: null,
    });
  });

  it('blank values are left out', () => {
    expect(redoAskOf({ step: ' ', from: ' ', note: '' })).toEqual({
      step: null,
      activityType: null,
      judgementId: null,
      note: null,
    });
  });
});

describe('redoHrefOf', () => {
  const CR = '00000000-0000-4000-8000-0000000000c5';
  const JUDGEMENT = '00000000-0000-4000-8000-0000000000f1';

  it('writes the link redoAskOf reads back', () => {
    const href = redoHrefOf(CR, { step: 'plan', judgementId: JUDGEMENT });
    expect(href).toBe(`/change-requests/${CR}?act=redo&step=plan&from=${JUDGEMENT}`);
    const query = new URLSearchParams(href.slice(href.indexOf('?')));
    expect(
      redoAskOf({ step: query.get('step') ?? undefined, from: query.get('from') ?? undefined }),
    ).toEqual({ step: 'plan', activityType: null, judgementId: JUDGEMENT, note: null });
  });

  it('leaves out what it does not have', () => {
    expect(redoHrefOf(CR, { step: null, judgementId: null })).toBe(
      `/change-requests/${CR}?act=redo`,
    );
  });
});
