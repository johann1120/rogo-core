// Schema issues as text (_plans/one-citation-reader-and-shared-helpers.md, 6.4): one reader of a
// path, every caller's separator, cap, root label, prefix and tail its own.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  SCHEMA_ISSUE_ROOT,
  schemaIssueLines,
  schemaIssueList,
  schemaIssuePath,
  schemaIssuesOf,
} from './schema-issues.js';

const ISSUES = [
  { path: [], message: 'Expected an object' },
  { path: ['title'], message: 'Too small' },
  { path: ['items', 0, 'id'], message: 'Invalid input' },
];

describe('schemaIssuePath', () => {
  it('joins the keys with dots, numbers as written', () => {
    expect(schemaIssuePath({ path: ['items', 0, 'id'] })).toBe('items.0.id');
  });

  it('labels a path that reads as nothing (the root, a single empty key) `(root)`, or the caller’s label', () => {
    expect(schemaIssuePath({ path: [] })).toBe(SCHEMA_ISSUE_ROOT);
    expect(schemaIssuePath({ path: [''] })).toBe('(root)');
    expect(schemaIssuePath({ path: [] }, { root: '' })).toBe('');
    expect(schemaIssuePath({ path: [] }, { root: '$' })).toBe('$');
  });

  it('reads the path under a key: the root is the key itself', () => {
    expect(schemaIssuePath({ path: ['title'] }, { under: 'notes' })).toBe('notes.title');
    expect(schemaIssuePath({ path: [] }, { under: 'notes', root: 'ignored' })).toBe('notes');
  });

  it('writes a symbol key rather than throwing', () => {
    expect(schemaIssuePath({ path: ['a', Symbol('b')] })).toBe('a.Symbol(b)');
  });
});

describe('schemaIssueList', () => {
  it('is each issue’s path and message, in order, from a ZodError or its issues', () => {
    const parsed = z.object({ title: z.string() }).safeParse({ title: 1 });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(schemaIssueList(parsed.error, { root: '' })).toEqual([
      { path: 'title', message: parsed.error.issues[0]?.message },
    ]);
    expect(schemaIssueList(ISSUES, { root: '' }).map((issue) => issue.path)).toEqual([
      '',
      'title',
      'items.0.id',
    ]);
  });
});

describe('schemaIssueLines', () => {
  it('writes `<prefix><path>: <message>`, every issue unless capped', () => {
    expect(schemaIssueLines(ISSUES, { prefix: '- ', root: '(the value)' })).toEqual([
      '- (the value): Expected an object',
      '- title: Too small',
      '- items.0.id: Invalid input',
    ]);
    expect(schemaIssueLines(ISSUES, { cap: 1 })).toEqual(['(root): Expected an object']);
    expect(schemaIssueLines(ISSUES, { cap: 0 })).toEqual([]);
  });
});

const more = (unnamed: number): string => `\n… ${String(unnamed)} more`;

describe('schemaIssuesOf', () => {
  it('joins with the caller’s separator and caps where it says', () => {
    expect(schemaIssuesOf(ISSUES, { separator: '; ', root: '' })).toBe(
      ': Expected an object; title: Too small; items.0.id: Invalid input',
    );
    expect(schemaIssuesOf(ISSUES, { separator: '\n', cap: 2 })).toBe(
      '(root): Expected an object\ntitle: Too small',
    );
  });

  it('writes the caller’s tail only when the cap left issues out', () => {
    expect(schemaIssuesOf(ISSUES, { separator: '\n', cap: 1, more })).toBe(
      '(root): Expected an object\n… 2 more',
    );
    expect(schemaIssuesOf(ISSUES, { separator: '\n', cap: 3, more })).toBe(
      '(root): Expected an object\ntitle: Too small\nitems.0.id: Invalid input',
    );
  });

  it('is the empty text for no issues', () => {
    expect(schemaIssuesOf(new z.ZodError([]), { separator: '\n', cap: 8 })).toBe('');
  });
});
