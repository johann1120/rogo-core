import { describe, expect, it } from 'vitest';

import { bashPatternDecision } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';

const allowed = ['Read', 'Bash(git log:*)', 'Bash(git show:*)'];
const bash = (command: string) => bashPatternDecision('Bash', { command }, allowed);

describe('bashPatternDecision', () => {
  it('allows a listed read-only git command', () => {
    expect(bash('git log --since=4.days --all --format=%an')).toBe(true);
    expect(bash('git show 61fe3bd')).toBe(true);
  });

  it('refuses any other command', () => {
    expect(bash('git push origin main')).toBe(false);
    expect(bash('rm -rf .')).toBe(false);
    expect(bash('git logx')).toBe(false);
  });

  it('refuses chaining, substitution, redirection and --output', () => {
    expect(bash('git log; rm -rf .')).toBe(false);
    expect(bash('git log && git push')).toBe(false);
    expect(bash('git log | sh')).toBe(false);
    expect(bash('git log $(rm x)')).toBe(false);
    expect(bash('git log > out')).toBe(false);
    expect(bash('git show HEAD --output=/tmp/x')).toBe(false);
  });

  it('leaves other tools and sessions without Bash patterns alone', () => {
    expect(bashPatternDecision('Read', { file_path: 'a' }, allowed)).toBeNull();
    expect(bashPatternDecision('Bash', { command: 'git log' }, ['Read'])).toBeNull();
  });
});
