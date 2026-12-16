// Where Claude Code wrote a session's transcript (_plans/cr-retro/run-analysis-service.md, 2.3):
// `<CLAUDE_CONFIG_DIR>/projects/<slug(cwd)>/<sessionId>.jsonl`, and beside it the session's own
// folder (`<sessionId>/subagents/*.jsonl`, tool results). The layout is the harness's, so it is
// computed here, in its adapter folder, and nowhere else (rule.harness-id-not-branched).
//
// The project folder's name is the SDK's rule (claude-agent-sdk 0.3.281): the cwd resolved and
// realpath'd (NFC-normalised on macOS), every character outside [A-Za-z0-9] replaced by `-`,
// and a name over 200 characters cut to 200 and suffixed with a base-36 hash of the path.

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { getLogger } from '../../../../../logger.js';

import { claudeProjectSlug } from './claude-project-slug.js';

export { claudeProjectSlug } from './claude-project-slug.js';

// The cwd as the SDK keys it: resolved, the real path when it exists.
export function claudeProjectDir(cwd: string): string {
  const resolved = path.resolve(cwd);
  let real = resolved;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the run's own cwd
    real = realpathSync(resolved);
  } catch (error: unknown) {
    // A cwd already removed (a look-only copy) keys by its resolved path.
    getLogger().debug({ err: error, cwd: resolved }, 'claude.project_dir.unresolved');
  }
  return process.platform === 'darwin' ? real.normalize('NFC') : real;
}

// The transcript file and the session folder, absolute. Empty before a
// session exists. Either may be missing on disk: a run that died early wrote
// neither, and a run with no subagent or spilled tool result has no folder.
export function claudeTranscriptFiles(configDir: string, cwd: string, sessionId: string): string[] {
  if (sessionId === '') return [];
  const project = path.join(configDir, 'projects', claudeProjectSlug(claudeProjectDir(cwd)));
  return [path.join(project, `${sessionId}.jsonl`), path.join(project, sessionId)];
}

// The folder Claude Code saves a session's tool results to when one is over its inline cap
// (`<session folder>/tool-results/<id>.txt`; the path it hands the model). Under read confinement
// this one folder is made readable, so the model can page what was saved for it, and nothing else
// of the config or project folder (_plans/cr-assist-tool-limits.md, 1.2). Null before a session
// exists.
export function claudeToolResultsDir(
  configDir: string,
  cwd: string,
  sessionId: string,
): string | null {
  const sessionFolder = claudeTranscriptFiles(configDir, cwd, sessionId)[1];
  return sessionFolder === undefined ? null : path.join(sessionFolder, 'tool-results');
}
