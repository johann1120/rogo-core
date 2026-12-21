import { expect, it } from 'vitest';
import { summaryChange, summaryDetail } from '../../../src/product/core/tickets/summary-rule.js';

it('counts characters and requires a replacement only beyond the limit or for blank names', () => {
  expect(summaryChange('🧩a', undefined, 2)).toBeNull();
  for (const original of ['🧩ab', '  ', '']) {
    expect(summaryChange(original, undefined, 2)).toHaveProperty('refused');
    expect(summaryChange(original, 'abc', 2)).toHaveProperty('refused');
    expect(summaryChange(original, 'ok', 2)).toEqual({ original, name: 'ok' });
  }
});
it('retains the entire original above current Detail', () => {
  expect(summaryDetail(' long ', '')).toBe(' long ');
  expect(summaryDetail(' long ', 'now')).toBe(' long \n\nnow');
  expect(summaryDetail('', 'now')).toBe('now');
});
