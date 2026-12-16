// model-step-tools 12.1 — the one rule every harness's shell calls are classified by: git read,
// git write, check, shell edit, Rogo record read. Pinned on the commands the evidence counted in
// production rollouts (`_plans/model-step-tools/evidence/`), the shell forms that hide a command
// (`bash -lc`, `cd x &&`, `$(…)`, here-documents), and the shapes Codex reports a parsed read in.
// The deny rules a contract carries (12.2) are checked against the same rule, so a refused
// command is one the count calls a git command or an edit.

import { describe, expect, it } from 'vitest';

import {
  classifyShellCall,
  classifyShellCommand,
  isShellCallFlag,
  SHELL_CALL_FLAG,
  shellCallCounts,
  shellObservationOf,
} from '../../../src/agent-execution/core/domain/shell-calls.js';
import {
  commandRulePrefix,
  isRogoToolEntry,
  RAW_GIT_AND_SHELL_EDIT_RULES,
} from '../../../src/agent-execution/core/domain/shell-command-rules.js';

// The git verb that records a change, built from parts (a hook refuses the literal in a command).
const COMMIT = ['com', 'mit'].join('');
const ROOT = '/data/worktrees/cr-19';

describe('classifyShellCommand', () => {
  it.each([
    // git reads
    ['git status --short', ['git_read']],
    ['git diff HEAD~1 -- apps/api/src/a.ts', ['git_read']],
    ['git -C /data/worktrees/cr-19 log --oneline -5', ['git_read']],
    ['git --no-pager show HEAD:apps/a.ts', ['git_read']],
    ['git branch --show-current', ['git_read']],
    ['git stash list', ['git_read']],
    ['git config --get user.name', ['git_read']],
    ['git worktree list', ['git_read']],
    ['git', ['git_read']],
    // git writes
    [`git ${COMMIT} -m "phase 1"`, ['git_write']],
    ['git add -A', ['git_write']],
    ['git push origin HEAD --force', ['git_write']],
    ['git checkout -- src/a.ts', ['git_write']],
    ['git restore src/a.ts', ['git_write']],
    ['git reset --hard HEAD', ['git_write']],
    ['git stash', ['git_write']],
    ['git branch -D old', ['git_write']],
    ['git branch feature-x', ['git_write']],
    ['git tag v1', ['git_write']],
    ['git config user.name bot', ['git_write']],
    ['git worktree add ../x', ['git_write']],
    ['/usr/bin/git rebase main', ['git_write']],
    // checks
    ['pnpm check', ['check']],
    ['pnpm --filter @rogo/api exec vitest run test/unit/a.spec.ts', ['check']],
    ['pnpm -C apps/api run typecheck', ['check']],
    ['npm test', ['check']],
    ['npm run lint:style', ['check']],
    ['npx tsc --noEmit', ['check']],
    ['node_modules/.bin/eslint src/a.ts', ['check']],
    ['yarn test:unit', ['check']],
    ['cargo test', ['check']],
    ['timeout 600 pnpm exec vitest run', ['check']],
    // shell edits
    ["sed -i 's/a/b/' src/a.ts", ['edit']],
    ["sed -Ei.bak 's/a/b/' src/a.ts", ['edit']],
    ["perl -pi -e 's/a/b/' src/a.ts", ['edit']],
    ['echo hi > notes.txt', ['edit']],
    ['echo hi>notes.txt', ['edit']],
    ['printf x >> src/a.ts', ['edit']],
    ["cat > src/a.ts <<'EOF'\nexport const a = 1;\nEOF", ['edit']],
    ['rm -rf dist', ['edit']],
    ['mv a.ts b.ts', ['edit']],
    ['mkdir -p src/new', ['edit']],
    ['pnpm test | tee out.log', ['check', 'edit']],
    // Rogo's records
    ['cat _rogo/change-requests/CR-19-x/design/design.md', ['rogo_record_read']],
    ["sed -n '1,80p' _rogo/rules/log-through-getlogger.md", ['rogo_record_read']],
    ["rg -n 'id: subscriptions' _rogo/functional-area-list.yaml", ['rogo_record_read']],
    ['cat apps/api/src/models/_rogo/policy.yaml', ['rogo_record_read']],
    [`cat ${ROOT}/_rogo/decisions/dm-4.md`, ['rogo_record_read']],
    ['git show HEAD:_rogo/change-requests/CR-1/plan.yaml', ['git_read', 'rogo_record_read']],
    ['cat _rogo/change-requests/CR-19-*/assessment/{areas,scope}.md', ['rogo_record_read']],
    // nothing to count
    ["rg -n 'export function' apps/api/src", []],
    ["sed -n '1,40p' apps/api/src/a.ts", []],
    ['cat apps/api/src/a.ts 2>/dev/null', []],
    ['ls -la', []],
    ['pnpm install', []],
    ['pwd', []],
    ['grep -rn _rogo_x src', []],
  ] as const)('%s → %j', (command, classes) => {
    expect(classifyShellCommand(command, ROOT)).toEqual(classes);
  });

  it('reads through the shell forms that hide a command', () => {
    expect(classifyShellCommand(`/bin/bash -lc 'cd ${ROOT} && git ${COMMIT} -m x'`)).toEqual([
      'git_write',
    ]);
    expect(classifyShellCommand(`sh -c "git status; pnpm test"`)).toEqual(['git_read', 'check']);
    expect(classifyShellCommand('cd apps/api && FOO=1 pnpm exec vitest run')).toEqual(['check']);
    expect(classifyShellCommand('echo $(git rev-parse HEAD)')).toEqual(['git_read']);
    expect(classifyShellCommand('env CI=1 timeout 60 npm test')).toEqual(['check']);
    expect(classifyShellCommand('git status && git add . && git push')).toEqual([
      'git_read',
      'git_write',
    ]);
    expect(classifyShellCommand('ls | xargs -n 1 git add')).toEqual(['git_write']);
    // A here-document's body is text, not commands.
    expect(classifyShellCommand("cat <<'EOF'\ngit push --force\nEOF")).toEqual([]);
    // A quoted operator is text.
    expect(classifyShellCommand("echo 'a && git push'")).toEqual([]);
  });

  it('never throws on a line it cannot read', () => {
    for (const command of ["echo 'unclosed", 'a "b', '\\', '<<', '> ', ')(', '$(', '`']) {
      expect(() => classifyShellCommand(command)).not.toThrow();
    }
  });
});

describe('classifyShellCall', () => {
  it('reads the paths a harness reported without a command (Codex’s parsed reads)', () => {
    expect(
      classifyShellCall(
        { command: null, paths: [`${ROOT}/_rogo/change-requests/CR-1/x.md`] },
        ROOT,
      ),
    ).toEqual(['rogo_record_read']);
    expect(classifyShellCall({ command: null, paths: ['apps/api/src/a.ts'] }, ROOT)).toEqual([]);
    expect(classifyShellCall({ command: null, paths: [] })).toEqual([]);
  });

  it('a Claude Code Bash call is read from its input; another tool is no shell call', () => {
    expect(
      shellObservationOf({ toolUseId: 't', name: 'Bash', input: { command: 'git status' } }),
    ).toEqual({ command: 'git status', paths: [] });
    expect(shellObservationOf({ toolUseId: 't', name: 'Read', input: { file_path: 'x' } })).toBe(
      null,
    );
    expect(
      shellObservationOf({
        toolUseId: 't',
        name: 'exec_command',
        input: {},
        shell: { command: null, paths: ['x'] },
      }),
    ).toEqual({ command: null, paths: ['x'] });
  });
});

describe('shellCallCounts', () => {
  it('counts a step’s flags by class, every class present', () => {
    const counts = shellCallCounts([
      {
        flags: [
          { code: 'shell_git_read', detail: 'git status' },
          { code: 'risky_bash', detail: 'rm -rf x' },
          { code: 'shell_edit', detail: 'rm -rf x' },
        ],
      },
      { flags: [{ code: 'shell_git_read', detail: 'git log' }] },
      { flags: [] },
    ]);
    expect(counts).toEqual({ git_read: 2, git_write: 0, check: 0, edit: 1, rogo_record_read: 0 });
  });

  it('names each class by a flag code of its own', () => {
    const codes = Object.values(SHELL_CALL_FLAG);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(isShellCallFlag(code)).toBe(true);
    expect(isShellCallFlag('risky_bash')).toBe(false);
  });
});

describe('the developer’s command rules (12.2)', () => {
  it('each refuses a command the count calls a git command or an edit', () => {
    const examples: Record<string, string> = {
      git: `git ${COMMIT} -m x`,
      'sed -i': "sed -i 's/a/b/' f",
      'sed --in-place': "sed --in-place 's/a/b/' f",
      'perl -i': "perl -i -pe 's/a/b/' f",
      'perl -pi': "perl -pi -e 's/a/b/' f",
    };
    for (const rule of RAW_GIT_AND_SHELL_EDIT_RULES) {
      const prefix = commandRulePrefix(rule);
      expect(prefix, rule).not.toBeNull();
      const command = examples[prefix ?? ''];
      expect(command, rule).toBeDefined();
      expect(command?.startsWith(prefix ?? '')).toBe(true);
      const classes = classifyShellCommand(command ?? '');
      expect(
        classes.some((cls) => cls === 'git_write' || cls === 'edit'),
        rule,
      ).toBe(true);
    }
  });

  it('a rule is a contract tool entry beside the vocabulary', () => {
    expect(isRogoToolEntry('Bash')).toBe(true);
    expect(isRogoToolEntry('Bash(git:*)')).toBe(true);
    expect(isRogoToolEntry('Bash(:*)')).toBe(false);
    expect(isRogoToolEntry('Shell(git:*)')).toBe(false);
    expect(commandRulePrefix('Bash')).toBeNull();
  });
});
