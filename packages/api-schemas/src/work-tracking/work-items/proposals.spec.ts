// A review follow-up's description folds at its first marker line (CR-12, D1): the summary above
// it, and below it the reviewer's finding exactly as stored — line endings, markers inside it and
// all. The draft schema is unchanged; it only trims the whole description's ends.

import { describe, expect, it } from 'vitest';

import {
  ORIGINAL_FINDING_MARKER,
  splitOriginalFinding,
  workItemProposalDraftSchema,
} from './proposals.js';

const M = ORIGINAL_FINDING_MARKER;

describe('splitOriginalFinding', () => {
  it('splits at the marker line, the summary trimmed and the finding as written (LF)', () => {
    expect(
      splitOriginalFinding(
        `A summary.\n\nRaised in review step s (c1).\n\n${M}\nThe finding.\n  Indented.`,
      ),
    ).toEqual({
      summary: 'A summary.\n\nRaised in review step s (c1).',
      original: 'The finding.\n  Indented.',
    });
  });

  it('keeps CRLF line endings in the finding, and takes a marker line ending in CRLF', () => {
    const split = splitOriginalFinding(`Summary.\r\n\r\n${M}\r\nOne.\r\nTwo.\r\n`);
    expect(split).toEqual({ summary: 'Summary.', original: 'One.\r\nTwo.\r\n' });
  });

  it('ignores trailing whitespace after the marker', () => {
    expect(splitOriginalFinding(`Summary.\n${M}  \t\nThe finding.`)).toEqual({
      summary: 'Summary.',
      original: 'The finding.',
    });
  });

  it('splits at the first marker line; a later one stays in the finding', () => {
    const finding = `It quotes the marker:\n${M}\nand goes on.`;
    expect(splitOriginalFinding(`Summary.\n\n${M}\n${finding}`)).toEqual({
      summary: 'Summary.',
      original: finding,
    });
  });

  it('gives an empty finding for a marker on the last line', () => {
    expect(splitOriginalFinding(`Summary.\n\n${M}`)).toEqual({ summary: 'Summary.', original: '' });
    expect(splitOriginalFinding(`Summary.\n\n${M}\n`)).toEqual({
      summary: 'Summary.',
      original: '',
    });
  });

  it('is null with no marker line: absent, indented, or inside a line', () => {
    expect(splitOriginalFinding('Just a description.')).toBeNull();
    expect(splitOriginalFinding(`Summary.\n  ${M}\nThe finding.`)).toBeNull();
    expect(splitOriginalFinding(`Summary. ${M} The finding.`)).toBeNull();
    expect(splitOriginalFinding(`${M} and more\nThe finding.`)).toBeNull();
  });

  it('splits a description that opens with the marker, with an empty summary', () => {
    expect(splitOriginalFinding(`${M}\nThe finding.`)).toEqual({
      summary: '',
      original: 'The finding.',
    });
  });
});

describe('the draft schema round trip', () => {
  it('keeps every character of the finding but the trailing whitespace the schema trims', () => {
    const finding = `${'x'.repeat(880)}\r\n${M}\r\n  quoted\ttext <b>as is</b>  \n\n`;
    const description = `Summary one. Summary two.\n\nRaised in review step s (c1).\n\n${M}\n${finding}`;
    const draft = workItemProposalDraftSchema.parse({ title: 'A title', description });
    expect(splitOriginalFinding(draft.description)?.original).toBe(finding.trimEnd());
  });
});
