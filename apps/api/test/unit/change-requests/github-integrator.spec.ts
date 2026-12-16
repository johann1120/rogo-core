import { describe, expect, it } from 'vitest';

import { parseGitHubSlug } from '../../../src/change-requests/core/domain/github-slug.js';
import { isGitHubRepo } from '../../../src/change-requests/infrastructure/git/IntegratorResolver.js';

describe('isGitHubRepo', () => {
  it.each([
    ['https://github.com/acme/widgets', true],
    ['https://github.com/acme/widgets.git', true],
    ['git@github.com:acme/widgets.git', true],
    ['file:///data/rogo/fixtures/sample.git', false],
    ['https://gitlab.com/acme/widgets', false],
    ['/var/repos/local/origin.git', false],
  ])('%s → %s', (url, expected) => {
    expect(isGitHubRepo(url)).toBe(expected);
  });
});

describe('parseGitHubSlug', () => {
  it.each([
    ['https://github.com/acme/widgets', 'acme', 'widgets'],
    ['https://github.com/acme/widgets.git', 'acme', 'widgets'],
    ['https://github.com/acme/widgets/', 'acme', 'widgets'],
    ['git@github.com:acme/widgets.git', 'acme', 'widgets'],
  ])('%s → %s/%s', (url, owner, repo) => {
    expect(parseGitHubSlug(url)).toEqual({ owner, repo });
  });

  it('throws on a non-GitHub URL', () => {
    expect(() => parseGitHubSlug('file:///tmp/x.git')).toThrow();
  });
});
