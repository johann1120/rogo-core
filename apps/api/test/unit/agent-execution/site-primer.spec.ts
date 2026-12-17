import type { SiteConversationEvent } from '@rogo/site-api';
import { describe, expect, it } from 'vitest';
import {
  openCardsOf,
  PRIMER_MESSAGES,
  primerOf,
} from '../../../src/agent-execution/core/assist/site-primer.js';

const at = '2026-12-17T10:00:00.000Z';
const message = (seq: number, text: string): SiteConversationEvent => ({
  type: 'message',
  seq,
  at,
  id: `m${String(seq)}`,
  text,
});
const answer = (seq: number, text: string): SiteConversationEvent => ({
  type: 'answer',
  seq,
  at,
  id: `a${String(seq)}`,
  text,
});

describe('primerOf', () => {
  it('names the earlier messages, oldest first, without the message that re-opened it', () => {
    const primer = primerOf(
      [message(1, 'Where is the export?'), answer(2, 'On Orders.'), message(3, 'And the CSV?')],
      [],
      [],
    );
    expect(primer?.upToSeq).toBe(2);
    expect(primer?.text).toContain('The person (2026-12-17T10:00:00.000Z): Where is the export?');
    expect(primer?.text).toContain('You (2026-12-17T10:00:00.000Z): On Orders.');
    expect(primer?.text).not.toContain('And the CSV?');
  });

  it('keeps the last messages only', () => {
    const events = Array.from({ length: PRIMER_MESSAGES + 5 }, (_, index) =>
      message(index + 1, `said ${String(index + 1)}`),
    );
    const text = primerOf(events, [], [])?.text ?? '';
    expect(text).not.toContain('said 4\n');
    expect(text).toContain('said 5');
    expect(text).toContain(`said ${String(PRIMER_MESSAGES + 4)}`);
    expect(text).not.toContain(`said ${String(PRIMER_MESSAGES + 5)}`);
  });

  it('lists the files and the cards still open', () => {
    const text =
      primerOf(
        [message(1, 'Export it')],
        [{ name: 'orders.csv', format: 'csv', version: 2 }],
        ['Create the request “Export”'],
      )?.text ?? '';
    expect(text).toContain('- orders.csv (csv, version 2)');
    expect(text).toContain('- Create the request “Export”');
  });

  it('is nothing when there is nothing before the message', () => {
    expect(primerOf([message(1, 'Hello')], [], [])).toBeNull();
  });
});

describe('openCardsOf', () => {
  it('keeps proposals no decision closed', () => {
    const events: SiteConversationEvent[] = [
      { type: 'proposal', seq: 1, at, id: 'p1', summary: 'Add a note', reason: 'r' },
      { type: 'proposal', seq: 2, at, id: 'p2', summary: 'Rename an area', reason: 'r' },
      { type: 'proposal.decided', seq: 3, at, id: 'p1', outcome: 'accepted' },
    ];
    expect(openCardsOf(events)).toEqual(['Rename an area']);
  });
});
