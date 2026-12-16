// What each harness declares about resuming and forking (_plans/mvp-rework/01-session-resume.md,
// Decision 6, from the step 2 spike), and the boot check that holds an ACP harness's declaration
// to its launch profile:
//
//   - claude_code resumes and forks; dsh and codex resume, no fork; grok does neither (the spike
//     could not verify a resume's usage, so the conservative answer); none does neither
//   - the boot check passes every real ACP launch profile against its harness's declaration
//   - a declaration that disagrees with its profile, either way, stops the boot naming both

import { harnessIdSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { harnessCapabilities } from '../../../src/agent-execution/core/domain/execution-profile.js';
import { assertResumeDeclared } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/resume-declared.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { createGrokLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';

describe('HarnessCapabilities — resumes and forks', () => {
  it.each([
    ['claude_code', true, true],
    ['dsh', true, false],
    ['codex', true, false],
    ['grok', false, false],
    ['none', false, false],
  ] as const)('%s: resumes %s, forks %s', (id, resumes, forks) => {
    expect(harnessCapabilities(id)).toMatchObject({ resumes, forks });
  });

  it('every harness in the id set declares both', () => {
    for (const id of harnessIdSchema.options) {
      const caps = harnessCapabilities(id);
      expect(typeof caps.resumes, id).toBe('boolean');
      expect(typeof caps.forks, id).toBe('boolean');
      // A harness that cannot resume cannot fork a resumed session either.
      if (caps.forks) expect(caps.resumes, id).toBe(true);
    }
  });
});

describe('the boot check: an ACP harness’s declaration agrees with its launch profile', () => {
  const dataDir = '/data';

  it.each([
    ['dsh', createDshLaunchProfile({ dataDir }), 'resume'],
    ['codex', createCodexLaunchProfile({ dataDir }), 'resume'],
    ['grok', createGrokLaunchProfile({ dataDir }), 'none'],
  ] as const)('%s passes, its profile resuming by %s', (id, profile, resume) => {
    expect(profile.resume).toBe(resume);
    expect(() => {
      assertResumeDeclared(harnessCapabilities(id), profile);
    }).not.toThrow();
  });

  it('throws when the harness declares resumes and its profile has no way to', () => {
    expect(() => {
      assertResumeDeclared({ id: 'dsh', resumes: true }, { id: 'dsh', resume: 'none' });
    }).toThrow(
      "harness 'dsh' declares resumes: true in execution-profile.ts, but its launch profile 'dsh' has resume: 'none'",
    );
  });

  it('throws when the profile resumes and the harness declares it does not', () => {
    expect(() => {
      assertResumeDeclared({ id: 'grok', resumes: false }, { id: 'grok', resume: 'load' });
    }).toThrow(/declares resumes: false .* resume: 'load'/u);
  });
});
