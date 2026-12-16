// Cutting display prose at a sentence (pipeline-efficiency #1c): the release
// plan's summary in plan.yaml and a step's note. Under the cap nothing
// changes; over it, the text ends at the last sentence or list entry that
// fits, marked, and never exceeds the cap.

import { describe, expect, it } from 'vitest';

import {
  CUT_MARKER,
  cutJoined,
  cutProse,
} from '../../../src/change-requests/core/structured-contract/index.js';

describe('cutProse', () => {
  it('leaves text under the cap untouched', () => {
    expect(cutProse('Short. Fine.', 300)).toBe('Short. Fine.');
  });

  it('leaves text exactly at the cap untouched', () => {
    const text = 'x'.repeat(300);
    expect(cutProse(text, 300)).toBe(text);
  });

  it('cuts at the last sentence that fits and marks the cut', () => {
    const first = `${'a'.repeat(150)}.`;
    const second = `${'b'.repeat(100)}.`;
    const third = `${'c'.repeat(100)}.`;
    const cut = cutProse(`${first} ${second} ${third}`, 300);
    expect(cut).toBe(`${first} ${second}${CUT_MARKER}`);
    expect(cut.length).toBeLessThanOrEqual(300);
  });

  it('treats a closing quote or bracket as part of the sentence end', () => {
    const text = `${'a'.repeat(200)} (it is done.) ${'b'.repeat(200)}`;
    expect(cutProse(text, 300)).toBe(`${'a'.repeat(200)} (it is done.)${CUT_MARKER}`);
  });

  it('cuts at a word when no sentence fits', () => {
    const text = Array.from({ length: 80 }, () => 'word').join(' ');
    const cut = cutProse(text, 100);
    expect(cut.endsWith(`word${CUT_MARKER}`)).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(100);
  });

  it('prefers a word cut to a sentence that would keep less than half the room', () => {
    const text = `Short. ${Array.from({ length: 80 }, () => 'word').join(' ')}`;
    const cut = cutProse(text, 100);
    expect(cut.length).toBeGreaterThan(80);
    expect(cut.endsWith(CUT_MARKER)).toBe(true);
  });

  it('cuts mid-word only when there is no space at all', () => {
    const cut = cutProse('x'.repeat(500), 100);
    expect(cut).toBe(`${'x'.repeat(100 - CUT_MARKER.length)}${CUT_MARKER}`);
  });

  it('never exceeds the cap', () => {
    const text = 'One sentence here. Another one follows! And a third? '.repeat(40);
    for (const max of [10, 50, 99, 300, 500]) {
      expect(cutProse(text, max).length).toBeLessThanOrEqual(max);
    }
  });
});

describe('cutJoined', () => {
  it('joins entries that fit without a marker', () => {
    expect(cutJoined(['One.', 'Two.'], 500)).toBe('One. Two.');
  });

  it('drops whole entries first, even when entries carry no full stop', () => {
    const entries = ['a'.repeat(200), 'b'.repeat(200), 'c'.repeat(200)];
    const cut = cutJoined(entries, 500);
    expect(cut).toBe(`${'a'.repeat(200)} ${'b'.repeat(200)}${CUT_MARKER}`);
    expect(cut.length).toBeLessThanOrEqual(500);
  });

  // CR-2's release summary: 502 characters against 500 cost a full regeneration.
  it('cuts a 2-character overrun at the last entry instead of refusing it', () => {
    const entries = [`${'a'.repeat(300)}.`, `${'b'.repeat(199)}.`];
    expect(entries.join(' ').length).toBe(502);
    expect(cutJoined(entries, 500)).toBe(`${'a'.repeat(300)}.${CUT_MARKER}`);
  });
});
