// `summarizeToolCall` — pure, no rendering. The inputs are the two shapes the
// api's redaction stores (agent-trace-redaction.ts): metadata-only fields
// (`{ basename, bytes }`, `{ head, bytes }`, `{ bytes }`) and the captured
// input itself.

import { describe, expect, it } from 'vitest';

import { summarizeToolCall } from './toolCallSummary';

describe('summarizeToolCall', () => {
  describe('paths', () => {
    it('prints the basename a metadata-only capture kept', () => {
      expect(
        summarizeToolCall({
          name: 'read',
          input: { file_path: { basename: 'README.md', bytes: 149 } },
          isError: false,
        }),
      ).toEqual({ tool: 'read', target: 'README.md', failed: false });
    });

    it('prints the full path a content capture stored', () => {
      expect(
        summarizeToolCall({ name: 'Read', input: { file_path: 'apps/web/README.md', limit: 40 } }),
      ).toEqual({ tool: 'Read', target: 'apps/web/README.md', failed: false });
    });

    it('matches the path keys case-insensitively, as the redaction does', () => {
      expect(
        summarizeToolCall({ name: 'edit', input: { filePath: { basename: 'a.ts', bytes: 9 } } })
          .target,
      ).toBe('a.ts');
    });
  });

  describe('commands', () => {
    it('prints the head of a metadata-only command, marked as cut when it went on', () => {
      expect(
        summarizeToolCall({
          name: 'bash',
          input: { command: { head: 'pnpm', bytes: 232 }, description: { bytes: 42 } },
        }).target,
      ).toBe('pnpm …');
    });

    it('prints a one-word metadata-only command without the mark', () => {
      expect(
        summarizeToolCall({ name: 'bash', input: { command: { head: 'ls', bytes: 2 } } }).target,
      ).toBe('ls');
    });

    it('prints the full command a content capture stored', () => {
      expect(
        summarizeToolCall({
          name: 'bash',
          input: { command: 'pnpm --filter @rogo/web test', description: 'run the web specs' },
        }).target,
      ).toBe('pnpm --filter @rogo/web test');
    });

    it('prints nothing for a metadata-only command whose head is empty', () => {
      expect(
        summarizeToolCall({ name: 'bash', input: { command: { head: '', bytes: 5 } } }).target,
      ).toBeNull();
    });
  });

  describe('patterns', () => {
    it('prints the pattern and where it searched when both are stored', () => {
      expect(
        summarizeToolCall({ name: 'grep', input: { pattern: 'TODO', path: 'apps/web/src' } })
          .target,
      ).toBe('"TODO" in apps/web/src');
    });

    it('prints the pattern alone when no path was given', () => {
      expect(summarizeToolCall({ name: 'glob', input: { pattern: '**/*.spec.ts' } }).target).toBe(
        '"**/*.spec.ts"',
      );
    });

    it('never prints a pattern metadata-only capture reduced to its size', () => {
      expect(
        summarizeToolCall({
          name: 'grep',
          input: { path: { basename: 'src', bytes: 227 }, pattern: { bytes: 19 } },
        }).target,
      ).toBe('src');
      expect(
        summarizeToolCall({ name: 'glob', input: { pattern: { bytes: 10 } } }).target,
      ).toBeNull();
    });
  });

  describe('other tools', () => {
    it('prints no target for an unknown tool with no known keys', () => {
      expect(
        summarizeToolCall({
          name: 'mcp__rogo_cr_review__run_check',
          input: { check: 'typecheck' },
        }),
      ).toEqual({ tool: 'mcp__rogo_cr_review__run_check', target: null, failed: false });
      expect(summarizeToolCall({ name: 'todo_write', input: {} }).target).toBeNull();
    });

    it('prints a url or query only when it was stored as the string', () => {
      expect(
        summarizeToolCall({ name: 'web_fetch', input: { url: 'https://example.com/a' } }).target,
      ).toBe('https://example.com/a');
      expect(
        summarizeToolCall({ name: 'web_search', input: { query: { bytes: 30 } } }).target,
      ).toBeNull();
    });
  });

  describe('failure', () => {
    it('marks a call the harness reported as an error', () => {
      expect(
        summarizeToolCall({
          name: 'read',
          input: { file_path: { basename: 'missing.md', bytes: 40 } },
          isError: true,
        }),
      ).toEqual({ tool: 'read', target: 'missing.md', failed: true });
    });

    it('does not mark a call with no result recorded', () => {
      expect(summarizeToolCall({ name: 'read', input: {} }).failed).toBe(false);
    });
  });
});
