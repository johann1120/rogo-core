// The `rogo-mcp` command line (`cli.ts`), checked: a command, a known `--env`, a known `--client`
// (no default for either). Apart from `cli.ts` so a spec reads it without running the program.

import { parseArgs } from 'node:util';

import { type EditorClient, editorClientSchema } from '@rogo/api-schemas';

import { ANSWER_SKILLS } from '../../../../change-requests/core/agent-interface/answers/compose.js';

import {
  EDITOR_ENVS,
  type EditorConfigSource,
  type EditorProfile,
  editorProfile,
  isEditorEnv,
} from './profiles.js';

export const COMMANDS = ['serve', 'login', 'logout', 'tools', 'ask'] as const;
export type Command = (typeof COMMANDS)[number];

const USAGE = `usage: rogo-mcp <${COMMANDS.join('|')}> --env <${EDITOR_ENVS.join('|')}> --client <${editorClientSchema.options.join('|')}>`;

export interface CliArgs {
  readonly command: Command;
  readonly profile: EditorProfile;
  readonly client: EditorClient;
  readonly rest: readonly string[];
  readonly filesHost?: string;
}

export class UsageError extends Error {}

export function parseCli(argv: readonly string[], config?: EditorConfigSource): CliArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      env: { type: 'string' },
      client: { type: 'string' },
      'files-host': { type: 'string' },
    },
  });
  const [command, ...rest] = positionals;
  if (command === undefined || !(COMMANDS as readonly string[]).includes(command)) {
    throw new UsageError(USAGE);
  }
  const env = values.env;
  if (env === undefined || !isEditorEnv(env)) {
    throw new UsageError(`--env is required: one of ${EDITOR_ENVS.join(', ')}.\n${USAGE}`);
  }
  const client = editorClientSchema.safeParse(values.client);
  if (!client.success) {
    throw new UsageError(
      `--client is required: one of ${editorClientSchema.options.join(', ')}.\n${USAGE}`,
    );
  }
  const filesHost = values['files-host'];
  if (filesHost !== undefined && !/^[a-z0-9][a-z0-9.-]*$/i.test(filesHost)) {
    throw new UsageError(`--files-host is the name of a computer.\n${USAGE}`);
  }
  return {
    command: command as Command,
    profile: editorProfile(env, config),
    client: client.data,
    rest,
    ...(filesHost !== undefined && { filesHost }),
  };
}

// `ask <skill> [n] [repository]`: the skill's answer tool and its arguments.
export function askOf(rest: readonly string[]): { tool: string; args: Record<string, unknown> } {
  const [skill, number, repository] = rest;
  const entry = Object.entries(ANSWER_SKILLS).find(([, name]) => name === skill);
  if (entry === undefined) {
    throw new UsageError(`ask takes one of: ${Object.values(ANSWER_SKILLS).join(', ')}`);
  }
  const [tool] = entry;
  if (!tool.startsWith('answer_cr_')) return { tool, args: {} };
  if (number === undefined)
    throw new UsageError(`ask ${String(skill)} takes a change request number`);
  return {
    tool,
    args: { number: Number(number), ...(repository !== undefined && { repository }) },
  };
}
