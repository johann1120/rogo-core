// An Ask's start and ref on the web (_plans/intake-reruns-and-ask-about-intake.md, 4.7, 4.8): the
// opener's address and the window's name per start, the title off the ref, the kind's title before
// it is known, and a CR assistant's ref from before the Ask framework read as a `cr` start.

import { describe, expect, it } from 'vitest';
import { askBody } from './askClient';
import { askOpenerPath, askRefOf, askStartName, askTitle } from './askRef';

const CR = '00000000-0000-4000-8000-0000000000c1';

describe('askRef', () => {
  it('names the opener and the window by the start', () => {
    expect(askOpenerPath({ kind: 'cr', subjectId: CR })).toBe(`/conversations/assist/cr/${CR}`);
    expect(askOpenerPath({ kind: 'ask' })).toBe('/conversations/assist/ask');
    expect(askStartName({ kind: 'intake', subjectId: 'i-1' })).toBe('rogo-assist-intake-i-1');
    expect(askOpenerPath({ kind: 'work_item', subjectId: 'w-1' })).toBe(
      '/conversations/assist/work_item/w-1',
    );
    expect(askStartName({ kind: 'ask' })).toBe('rogo-assist-ask');
    // Plain Ask is one per customer: the picked one is in its address and its name.
    expect(askOpenerPath({ kind: 'ask', customerId: 'c-1' })).toBe(
      '/conversations/assist/ask?customerId=c-1',
    );
    expect(askStartName({ kind: 'ask', customerId: 'c-1' })).toBe('rogo-assist-ask-c-1');
  });

  it('titles a window by its ref, else by its kind', () => {
    expect(askTitle(askRefOf({ kind: 'cr', subjectId: CR, title: 'Ask about CR-7' }))).toBe(
      'Ask about CR-7',
    );
    expect(askTitle(askRefOf({ kind: 'intake', subjectId: 'i-1' }))).toBe('Ask about this intake');
    expect(askTitle(askRefOf({ kind: 'work_item', subjectId: 'w-1' }))).toBe(
      'Ask about this work item',
    );
    expect(askTitle(askRefOf({ kind: 'ask' }))).toBe('Ask');
    expect(askTitle(null)).toBe('Ask');
  });

  it('reads a CR assistant’s ref from before as a cr start', () => {
    expect(askRefOf({ changeRequestId: CR, changeRequestNumber: 7 })).toEqual({
      kind: 'cr',
      subjectId: CR,
      title: 'Ask about CR-7',
    });
    expect(askRefOf({ changeRequestId: CR })).toEqual({ kind: 'cr', subjectId: CR, title: null });
    expect(askRefOf({ other: 1 })).toBeNull();
  });

  it('posts only the fields a start has', () => {
    expect(askBody({ kind: 'ask' })).toBe('{"kind":"ask"}');
    expect(askBody({ kind: 'ask', customerId: 'c-1', firstAsk: 'Hi' })).toBe(
      '{"kind":"ask","customerId":"c-1","firstAsk":"Hi"}',
    );
  });
});
