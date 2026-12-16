import { describe, expect, it } from 'vitest';

import { abbreviatedBranch, closeSentence, prNumberOf, prSentence } from './crHeader';

describe('abbreviatedBranch', () => {
  it('keeps the CR identifier and folds the slug', () => {
    expect(abbreviatedBranch('feature/cr-13-refresh-readme-status-stamp')).toBe('feature/cr-13');
  });

  it('folds a legacy uuid branch to its first segment', () => {
    expect(abbreviatedBranch('feature/cr-f6667b8f-38d3-494b-b716-87d86d3970c8')).toBe(
      'feature/cr-f6667b8f',
    );
  });

  it('shows any other shape whole, and names the missing branch', () => {
    expect(abbreviatedBranch('hotfix/login')).toBe('hotfix/login');
    expect(abbreviatedBranch(null)).toBe('(no branch yet)');
  });
});

describe('prNumberOf / prSentence', () => {
  it('reads the number off a GitHub PR url', () => {
    expect(prNumberOf('https://github.com/x/y/pull/12')).toBe(12);
    expect(prNumberOf('https://github.com/x/y/pull/12/files')).toBe(12);
    expect(prNumberOf('https://example.com/nope')).toBeNull();
  });

  it('writes one sentence per merge state', () => {
    expect(prSentence('https://github.com/x/y/pull/12', false, null)).toBe('PR #12 not merged');
    expect(prSentence('https://github.com/x/y/pull/12', true, '0dfa591')).toBe(
      'PR #12 merged 0dfa591',
    );
    expect(prSentence('https://example.com/nope', null, null)).toBe('PR not merged');
  });
});

// preview-deploy plan, Phase 3 — a declined CR never has a prUrl, so
// prSentence can't run for it.
describe('closeSentence', () => {
  it('reads "declined" first, even if a PR link somehow existed', () => {
    expect(
      closeSentence({
        prUrl: 'https://github.com/x/y/pull/12',
        merged: false,
        mergeSha7: null,
        integrated: false,
      }),
    ).toBe('declined');
  });

  it('falls back to the PR sentence when integrated and a PR exists', () => {
    expect(
      closeSentence({
        prUrl: 'https://github.com/x/y/pull/12',
        merged: true,
        mergeSha7: '0dfa591',
        integrated: true,
      }),
    ).toBe('PR #12 merged 0dfa591');
  });

  it('is null before cr_closer has run at all', () => {
    expect(
      closeSentence({ prUrl: null, merged: null, mergeSha7: null, integrated: null }),
    ).toBeNull();
  });
});
