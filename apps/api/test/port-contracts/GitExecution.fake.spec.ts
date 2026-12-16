import { PassThrough } from 'node:stream';
import type { SimpleGit, SimpleGitOptions } from 'simple-git';
import { GitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';
import { GitCommandError } from '../../src/shared/infrastructure/git/GitProcess.js';
import {
  GIT_CONTRACT_BYTES,
  GIT_CONTRACT_VALUE,
  gitExecutionContract,
} from './GitExecution.contract.js';

function answer(
  args: readonly string[],
  options: Partial<SimpleGitOptions>,
  env?: NodeJS.ProcessEnv,
): Buffer {
  if (args[0] === 'cat-file') return Buffer.from(GIT_CONTRACT_BYTES);
  if (args[0] === 'var') {
    if (env?.['GIT_AUTHOR_NAME'] !== 'Contract Person')
      throw new Error('Missing captured environment');
    return Buffer.from('Contract Person <contract@example.test> 946684800 +0000\n');
  }
  if (args.includes('missing-contract-ref'))
    throw new GitCommandError(
      128,
      null,
      { stdout: Buffer.alloc(0), stderr: Buffer.from('fatal: Needed a single revision\n') },
      args,
    );
  if (args[0] === 'rev-parse') return Buffer.from('true\n');
  const override = options.config?.find((entry) => entry.startsWith('contract.value='));
  return Buffer.from(`${override?.slice('contract.value='.length) ?? GIT_CONTRACT_VALUE}\n`);
}

gitExecutionContract('fake transport', () => {
  const execution = new GitExecution(
    {},
    {
      repositoryOf: (cwd) => Promise.resolve(cwd),
      processRunner: (request, signal, observed) => {
        signal.throwIfAborted();
        observed.spawned(0);
        return Promise.resolve({
          stdout: answer(request.args, {}, request.env),
          stderr: Buffer.alloc(0),
        });
      },
      clientFactory: (_directory, options) => {
        let environment: NodeJS.ProcessEnv | undefined;
        let output: Parameters<SimpleGit['outputHandler']>[0] | undefined;
        const client = {
          env: (env: NodeJS.ProcessEnv) => {
            environment = env;
            return client;
          },
          outputHandler: (handler: Parameters<SimpleGit['outputHandler']>[0]) => {
            output = handler;
            return client;
          },
          raw: (args: string[]) => {
            output?.('git', new PassThrough(), new PassThrough(), args);
            const text = answer(args, options, environment).toString('utf8');
            return Promise.resolve(options.trimmed === true ? text.trim() : text);
          },
        };
        return client as unknown as SimpleGit;
      },
    },
  );
  return Promise.resolve({
    execution,
    directory: '/contract/repository',
    binaryObject: 'binary',
    close: () => Promise.resolve(),
  });
});
