// What a Claude Code session had spent before a drive resumed it (_plans/mvp-rework/01-session-resume.md,
// Decision 4, spike 2026-10-18): the transcript keeps a `cost-state` line per query
// (`{"type":"cost-state","totalCostUSD":…,"modelUsage":{…}}`), and a resumed query's
// `total_cost_usd` carries on from the LAST one written. That last total is the drive's
// baseline: the drive's own cost is the result's total less it. A drive that died hard wrote no
// line, so the next drive's baseline is the last line there is; no line (or no file) is zero.
// A transcript that is there but cannot be read is NOT zero (run-logging 3.5): a zero baseline
// would file the whole session's cost again as this drive's. It is unknown — null — and said.

import { access, readFile } from 'node:fs/promises';

import { getLogger } from '../../../../../logger.js';
import { isAbsence } from '../../../../../shared/core/domain/absent-on.js';

import { claudeConfigDir } from './sdk.js';
import { claudeTranscriptFiles } from './transcript-files.js';

export async function claudeTranscriptSaved(cwd: string, sessionId: string): Promise<boolean> {
  const [file] = claudeTranscriptFiles(claudeConfigDir(), cwd, sessionId);
  if (file === undefined) return false;
  try {
    await access(file);
    return true;
  } catch (error: unknown) {
    if (isAbsence(error)) return false;
    throw error;
  }
}

// The saved total in a transcript's text, or null when it holds none.
export function savedCostOf(transcript: string): number | null {
  let saved: number | null = null;
  for (const line of transcript.split('\n')) {
    if (!line.includes('"cost-state"')) continue;
    try {
      const parsed = JSON.parse(line) as { type?: unknown; totalCostUSD?: unknown };
      if (parsed.type === 'cost-state' && typeof parsed.totalCostUSD === 'number') {
        saved = parsed.totalCostUSD;
      }
    } catch (error: unknown) {
      // A torn last line (a hard death mid-write) is no total.
      getLogger().debug({ err: error, bytes: line.length }, 'claude.cost_state.line_unparsable');
    }
  }
  return saved;
}

// The session's saved total before this drive, in USD: 0 when the transcript holds none or is not
// there; null — unknown — when it is there and cannot be read (logged at warn).
export async function claudeSavedCost(
  cwd: string,
  sessionId: string,
  configDir: string = claudeConfigDir(),
): Promise<number | null> {
  const [file] = claudeTranscriptFiles(configDir, cwd, sessionId);
  if (file === undefined) return 0;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the harness's own transcript path.
    return savedCostOf(await readFile(file, 'utf8')) ?? 0;
  } catch (error: unknown) {
    if (isAbsence(error)) return 0;
    getLogger().warn({ err: error, sessionId, path: file }, 'claude.saved_cost_unreadable');
    return null;
  }
}
