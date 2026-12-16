import { workItemKindSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { SITE_KIND_OF, SITE_WORK_KINDS, siteKindOf } from './site-kinds.js';

describe('the site kind of a work item kind', () => {
  it('has a row for every kind Core knows', () => {
    expect(Object.keys(SITE_KIND_OF).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...workItemKindSchema.options].toSorted((a, b) => a.localeCompare(b)),
    );
    for (const kind of workItemKindSchema.options)
      expect(['request', 'bug', null]).toContain(siteKindOf(kind));
  });

  it('shows an Epic and tech debt as a request, and no Initiative', () => {
    expect(siteKindOf('epic')).toBe('request');
    expect(siteKindOf('tech_debt')).toBe('request');
    expect(siteKindOf('bug')).toBe('bug');
    expect(siteKindOf('initiative')).toBeNull();
    expect(SITE_WORK_KINDS).not.toContain('initiative');
    expect(SITE_WORK_KINDS).toHaveLength(workItemKindSchema.options.length - 1);
  });

  it('refuses a kind without a row', () => {
    expect(() => siteKindOf('story' as never)).toThrow('No site kind');
  });
});
