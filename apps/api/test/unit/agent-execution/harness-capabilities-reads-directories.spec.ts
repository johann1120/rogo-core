// What each harness declares about reading folders (_plans/chats-read-code.md, 1.7): whether a
// hosted session on it reads exactly its `cwd` plus the session's extra directories, so a
// conversation can be handed a checkout to read from.
//
//   - claude_code reads them: it forwards `additionalDirectories` to the SDK, and `confineReads`
//     fences Read/Grep/Glob to them
//   - dsh, codex and grok do not: a hosted chat on an ACP harness goes through `AcpSession`, which
//     never carries `additionalDirectories`, and Codex cannot read at all in a read-only chat
//   - none runs no model
//   - every harness in the id set declares it, and the helper answers from the declaration

import { harnessIdSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import {
  harnessCapabilities,
  readsDirectories,
} from '../../../src/agent-execution/core/domain/execution-profile.js';

describe('HarnessCapabilities — reads directories', () => {
  it.each([
    ['claude_code', true],
    ['dsh', false],
    ['codex', false],
    ['grok', false],
    ['none', false],
  ] as const)('%s: readsDirectories %s', (id, reads) => {
    expect(harnessCapabilities(id).readsDirectories).toBe(reads);
    expect(readsDirectories(id)).toBe(reads);
  });

  it('every harness in the id set declares it', () => {
    for (const id of harnessIdSchema.options) {
      const caps = harnessCapabilities(id);
      expect(typeof caps.readsDirectories, id).toBe('boolean');
      expect(readsDirectories(id), id).toBe(caps.readsDirectories);
    }
  });
});
