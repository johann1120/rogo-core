import { describe, expect, it } from 'vitest';

import { composeClonePath, slugify } from './slug.js';

describe('slugify', () => {
  it('lowercases and dashes non-alphanumerics', () => {
    expect(slugify('Test Customer')).toBe('test-customer');
    expect(slugify('Rogo MVP')).toBe('rogo-mvp');
  });

  it('collapses runs and trims edge dashes', () => {
    expect(slugify('  Foo / Bar  ')).toBe('foo-bar');
    expect(slugify('a__b--c')).toBe('a-b-c');
  });

  it('keeps already-clean slugs intact', () => {
    expect(slugify('rogo-mvp-test')).toBe('rogo-mvp-test');
  });

  it('falls back to "unnamed" when nothing survives', () => {
    expect(slugify('!!!')).toBe('unnamed');
  });
});

describe('composeClonePath', () => {
  it('composes <customer>/<product>/_repos/<repo>', () => {
    expect(composeClonePath('shyfox', 'rogo', 'rogo-mvp-test')).toBe(
      'shyfox/rogo/_repos/rogo-mvp-test',
    );
  });

  it('slugs each segment', () => {
    expect(composeClonePath('Test Customer', 'Test Product', 'sample-repo')).toBe(
      'test-customer/test-product/_repos/sample-repo',
    );
  });
});
