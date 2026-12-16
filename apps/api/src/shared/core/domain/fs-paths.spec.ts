import { describe, expect, it } from 'vitest';

import { isInsideRoot } from './fs-paths.js';

const ROOT = '/a/b';
const below = { rootCounts: false } as const;
const atOrBelow = { rootCounts: true } as const;

describe('isInsideRoot', () => {
  it('reads a child named `..x` as inside — the case `rel.startsWith("..")` gets wrong', () => {
    expect(isInsideRoot(ROOT, '/a/b/..x', below)).toBe(true);
    expect(isInsideRoot(ROOT, '/a/b/..x/y', below)).toBe(true);
    expect(isInsideRoot(ROOT, '/a/b/..', below)).toBe(false);
  });

  it('reads `..` and `../x` as outside', () => {
    // `/a/b/..` is `/a`: relative `..`.
    expect(isInsideRoot(ROOT, '/a/b/..', atOrBelow)).toBe(false);
    expect(isInsideRoot(ROOT, '/a', atOrBelow)).toBe(false);
    // `/a/b/../x` is `/a/x`: relative `../x`.
    expect(isInsideRoot(ROOT, '/a/b/../x', atOrBelow)).toBe(false);
    expect(isInsideRoot(ROOT, '/a/b/c/../../x', atOrBelow)).toBe(false);
  });

  it('counts the root itself only when asked to', () => {
    for (const root of ['/a/b', '/a/b/', '/a/b/.', '/a/b/c/..']) {
      expect(isInsideRoot(ROOT, root, atOrBelow)).toBe(true);
      expect(isInsideRoot(ROOT, root, below)).toBe(false);
    }
  });

  it('reads children at any depth as inside, `..` segments resolved', () => {
    expect(isInsideRoot(ROOT, '/a/b/c', below)).toBe(true);
    expect(isInsideRoot(ROOT, '/a/b/c/d/e.ts', below)).toBe(true);
    expect(isInsideRoot(ROOT, '/a/b/c/../d', below)).toBe(true);
    expect(isInsideRoot('/a/b/', '/a/b/c', below)).toBe(true);
  });

  it('reads an absolute path elsewhere as outside', () => {
    expect(isInsideRoot(ROOT, '/etc/passwd', atOrBelow)).toBe(false);
    expect(isInsideRoot(ROOT, '/', atOrBelow)).toBe(false);
  });

  it('reads a sibling sharing the root as a prefix as outside', () => {
    expect(isInsideRoot(ROOT, '/a/bc', atOrBelow)).toBe(false);
    expect(isInsideRoot(ROOT, '/a/bc/d', atOrBelow)).toBe(false);
    expect(isInsideRoot(ROOT, '/a/b-c', atOrBelow)).toBe(false);
    expect(isInsideRoot(ROOT, '/a/b..', atOrBelow)).toBe(false);
  });
});
