import { describe, expect, it } from 'vitest';

import { hasSentenceLabel, plainObligationText, splitObligation } from './obligation-title.js';

describe('splitObligation', () => {
  it('a sentence label is the title; the rest is the body, first letter upper-cased', () => {
    expect(
      splitObligation("**The order's one table.** what a change request comes after is stored."),
    ).toEqual({
      title: "The order's one table",
      body: 'What a change request comes after is stored.',
    });
  });

  it('keeps a label ending in ? or ! whole', () => {
    expect(splitObligation('**Does it retry?** Only once.').title).toBe('Does it retry?');
  });

  it('a mid-sentence label is the title; the body is the whole text, label included', () => {
    const text = '**Out of date** means: something landed on the default branch.';
    expect(splitObligation(text)).toEqual({ title: 'Out of date', body: text });
    expect(splitObligation('**Readiness is decided once**, in `readiness.ts`.').title).toBe(
      'Readiness is decided once',
    );
    expect(splitObligation('**What a start carries** is written into it.')).toEqual({
      title: 'What a start carries',
      body: '**What a start carries** is written into it.',
    });
  });

  it('a label with code loses its backticks', () => {
    const text = '**Every start goes through `startLinked`**: the pane and the Dashboard.';
    expect(splitObligation(text)).toEqual({
      title: 'Every start goes through startLinked',
      body: text,
    });
  });

  it('with no label, the title is the first sentence and the body the whole text', () => {
    const text = 'Every route checks auth. A public route says so.';
    expect(splitObligation(text)).toEqual({ title: 'Every route checks auth', body: text });
  });

  it('never ends a sentence at a dot inside a code span', () => {
    expect(splitObligation('Read `readiness.ts` once. Then decide.').title).toBe(
      'Read readiness.ts once',
    );
  });

  it('never cuts a long first sentence', () => {
    const sentence = 'word '.repeat(30).trim();
    expect(splitObligation(`${sentence}. Then more.`).title).toBe(sentence);
  });

  it('ends the title at a folded sub-bullet', () => {
    const text = 'Names are stable\n  - ids never change\n  - slugs neither';
    expect(splitObligation(text)).toEqual({ title: 'Names are stable', body: text });
  });

  it('keeps sub-bullets in the body of a labelled item', () => {
    expect(splitObligation('**Two lists.** Both kept.\n  - one\n  - two').body).toBe(
      'Both kept.\n  - one\n  - two',
    );
  });
});

describe('plainObligationText', () => {
  it('reduces code, bold, emphasis and links to their words', () => {
    expect(
      plainObligationText('Use `a.b`, **bold**, *em*, _em_ and [the doc](x.md) in snake_case_name'),
    ).toBe('Use a.b, bold, em, em and the doc in snake_case_name');
  });

  it('keeps a bracket that is not a link, and the link after it', () => {
    expect(plainObligationText('[must] see [the doc](x.md) and ![img](y.png)')).toBe(
      '[must] see the doc and img',
    );
  });
});

describe('hasSentenceLabel', () => {
  it('is true for a leading bold span ending in . ! or ?', () => {
    expect(hasSentenceLabel('**A start is claimed once.** The pane and the Dashboard.')).toBe(true);
    expect(hasSentenceLabel('**Does it retry?** Only once.')).toBe(true);
    expect(hasSentenceLabel('**Never twice!**')).toBe(true);
    expect(hasSentenceLabel('  **Names are stable.**\n  - ids never change')).toBe(true);
  });

  it('is false for a mid-sentence label, a label with a colon, or no label', () => {
    expect(hasSentenceLabel('**Out of date** means: something landed.')).toBe(false);
    expect(hasSentenceLabel('**Readiness is decided once**, in `readiness.ts`.')).toBe(false);
    expect(hasSentenceLabel('**Label**: text.')).toBe(false);
    expect(hasSentenceLabel('**Label:** text.')).toBe(false);
    expect(hasSentenceLabel('Every route checks auth.')).toBe(false);
    expect(hasSentenceLabel('Text with **a bold claim.** later.')).toBe(false);
  });

  it('agrees with splitObligation: a sentence label is exactly what it cuts off as the title', () => {
    for (const text of ['**Two lists.** Both kept.', '**Out of date** means: x.', 'No label.']) {
      expect(hasSentenceLabel(text)).toBe(splitObligation(text).body !== text.trim());
    }
  });
});
