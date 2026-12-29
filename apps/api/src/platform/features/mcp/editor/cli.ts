// `rogo-mcp` (_plans/mvp-rework/14-skills-for-my-sessions.md, "Client side: `rogo-mcp`"): Rogo's
// tools in a person's own Claude Code or Codex session; an act files an approval request.
//
//   rogo-mcp serve  --env <env> --client claude_code|codex   the stdio MCP server a harness runs
//   rogo-mcp login  --env <env> --client …                   Auth0's device flow, once
//   rogo-mcp logout --env <env> --client …                   forget the sign-in (and revoke it)
//   rogo-mcp tools  --env <env> --client …                   the tools this person is offered
//   rogo-mcp ask <skill> [n] [repository] --env … --client … one answer's block, as the skill's
//                                                            `answer_*` tool renders it (skills:verify)
//
// `--env` is one of `profiles.ts`; `--client` has no default (the api refuses a missing one). Every
// other value comes from the profile. `serve` writes JSON-RPC only to stdout; everything a person
// reads goes to stderr. Run as `pnpm --filter @rogo/api mcp:editor …`, or by the box's
// `~/bin/rogo-mcp`, which execs this file with the edit clone's `tsx` by absolute path (no pnpm
// banner on stdout).

import process from 'node:process';
import { buffer } from 'node:stream/consumers';

// eslint-disable-next-line n/no-missing-import
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { ANSWER_SKILLS } from '../../../../change-requests/core/agent-interface/answers/compose.js';
import { answerTools } from './answers/compose.js';
import { askOf, parseCli, UsageError } from './args.js';
import { type Bridge, BridgeToolError, livezSha, startBridge } from './bridge.js';
import { FileTokenStore } from './file-store.js';
import { fileTools } from './files/file-tools.js';
import { answerFiles, filesOn } from './files/files-elsewhere.js';
import { filesHere } from './files/person-files.js';
import type { EditorProfile } from './profiles.js';
import { AccessTokens, deviceLogin, logout } from './token.js';
import type { TokenStore } from './token-store.js';

function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

function tokensOf(profile: EditorProfile, store: TokenStore): AccessTokens | null {
  return profile.auth.mode === 'device'
    ? new AccessTokens({ auth: profile.auth, key: profile.apiUrl, store })
    : null;
}

function bridgeOf(
  profile: EditorProfile,
  client: Parameters<typeof startBridge>[0]['client'],
  store: TokenStore,
  filesHost?: string,
): Promise<Bridge> {
  return startBridge({
    profile,
    client,
    tokens: tokensOf(profile, store),
    tools: [
      ...answerTools({ profile, apiSha: () => livezSha(profile.apiUrl) }),
      ...fileTools(filesHost === undefined ? filesHere : filesOn(filesHost)),
    ],
    warn: say,
  });
}

// One answer's block on stdout; a refused answer's code and message on stderr, exit 1.
async function ask(
  profile: EditorProfile,
  client: Parameters<typeof startBridge>[0]['client'],
  store: TokenStore,
  rest: readonly string[],
): Promise<number> {
  const { tool, args } = askOf(rest);
  const bridge = await bridgeOf(profile, client, store);
  const answer = bridge.tools.find((t) => t.name === tool);
  try {
    if (answer === undefined) throw new BridgeToolError('NOT_FOUND', `no ${tool}`);
    process.stdout.write(`${await answer.run(args, bridge.upstream)}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof BridgeToolError)) throw error;
    say(`${error.code}: ${error.message}`);
    return 1;
  } finally {
    await bridge.close();
  }
}

// The exit code, or null for `serve`, which keeps running.
async function main(argv: readonly string[]): Promise<number | null> {
  if (argv[0] === 'files') {
    process.stdout.write(await answerFiles(await buffer(process.stdin), filesHere));
    return 0;
  }
  const { command, profile, client, rest, filesHost } = parseCli(argv);
  const store = new FileTokenStore();
  switch (command) {
    case 'login': {
      if (profile.auth.mode !== 'device') {
        say(`${profile.env} needs no sign-in (AUTH_BYPASS).`);
        return 0;
      }
      await deviceLogin({ auth: profile.auth, key: profile.apiUrl, store, tell: say });
      return 0;
    }
    case 'logout': {
      if (profile.auth.mode !== 'device') {
        say(`${profile.env} has no sign-in.`);
        return 0;
      }
      const removed = await logout({ auth: profile.auth, key: profile.apiUrl, store });
      say(removed ? 'Signed out.' : 'Not signed in.');
      return 0;
    }
    case 'tools': {
      const bridge = await bridgeOf(profile, client, store);
      for (const tool of bridge.apiTools) process.stdout.write(`${tool.name}\n`);
      for (const name of [
        ...Object.keys(ANSWER_SKILLS),
        ...fileTools(filesHere).map((tool) => tool.name),
      ])
        process.stdout.write(`${name}\n`);
      await bridge.close();
      return bridge.startError === null ? 0 : 1;
    }
    case 'ask': {
      return ask(profile, client, store, rest);
    }
    case 'serve': {
      const bridge = await bridgeOf(profile, client, store, filesHost);
      await bridge.server.connect(new StdioServerTransport());
      // Runs until the harness closes stdin; the transport then ends the process.
      return null;
    }
  }
}

try {
  const code = await main(process.argv.slice(2));
  if (code !== null) process.exitCode = code;
} catch (error) {
  say(errorMessage(error));
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
