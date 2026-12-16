import { describe, it } from 'node:test';
import base from '@rogo/eslint-config/base';
import { RuleTester } from 'eslint';
import rule from './git-through-execution.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
const parser = base.find((entry) => entry.languageOptions?.parser)?.languageOptions?.parser;
const tester = new RuleTester({
  languageOptions: { parser, ecmaVersion: 'latest', sourceType: 'module' },
});
const filename = '/repo/apps/api/src/adapter.ts';
const invalid = (code, messageId = 'factory') => ({ code, filename, errors: [{ messageId }] });
tester.run('git-through-execution', rule, {
  valid: [
    { filename, code: "import type { SimpleGit } from 'simple-git';" },
    { filename, code: "import { type SimpleGit, GitError } from 'simple-git';" },
    {
      filename,
      code: "import { processGitExecution, type GitExecutionClient } from './GitExecution.js'; processGitExecution.client('/repo').raw(['status']);",
    },
    { filename, code: "execFile('node', ['script.js']);" },
    {
      filename: '/repo/apps/api/src/shared/infrastructure/git/GitExecution.ts',
      code: "import { simpleGit } from 'simple-git';",
    },
    {
      filename: '/repo/apps/api/src/shared/infrastructure/git/GitProcess.ts',
      code: "spawn('git', args);",
    },
  ],
  invalid: [
    invalid("import { simpleGit as factory } from 'simple-git';"),
    invalid("import factory from 'simple-git';"),
    invalid("import * as git from 'simple-git';"),
    invalid("const factory = require('simple-git');"),
    invalid("const factory = import('simple-git');"),
    invalid("import { GitExecution as Executor } from './GitExecution.js';"),
    invalid("const module = require('./GitExecution.js');"),
    invalid("const module = import('./GitAdmission.js');"),
    invalid("export * from 'simple-git';"),
    invalid("export { simpleGit as other } from 'simple-git';"),
    invalid("export { GitExecution as Other } from './GitExecution.js';"),
    invalid("import { GitAdmission } from './GitAdmission.js';"),
    invalid("execFile('git', ['status']);", 'launch'),
    invalid("child_process.spawn('/usr/bin/git', ['status']);", 'launch'),
    invalid("execute('git status');", 'launch'),
    invalid("const binary = 'git'; run(binary, []);", 'launch'),
    invalid('verificationProcess(`git`, args);', 'launch'),
  ],
});
