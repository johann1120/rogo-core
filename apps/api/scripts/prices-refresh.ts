// `pnpm prices:refresh` (CR-14): rewrites `src/models/infrastructure/providers/rates-snapshot.json`
// from LiteLLM's price list and OpenRouter's model list, all or nothing, and prints what moved.
// Run by hand only — no gate, entrypoint or release step calls it — and its diff is reviewed like
// any other change. Exits 1, writing nothing, when either list fails or a needed model is priced
// by neither (each one named). The rules are `refreshRatesSnapshot`; this file wires node's
// fetch, files and clock into it.
//
//   pnpm prices:refresh

import { randomBytes } from 'node:crypto';
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { harnessCapabilities } from '../src/agent-execution/core/domain/execution-profile.js';
import { allExecutionProfiles } from '../src/agent-execution/core/domain/profile-catalog.js';
import { neededRateModels } from '../src/models/core/domain/model-rates.js';
import {
  type RefreshFiles,
  refreshRatesSnapshot,
} from '../src/models/core/domain/rates-refresh.js';

const TARGET = fileURLToPath(
  new URL('../src/models/infrastructure/providers/rates-snapshot.json', import.meta.url),
);

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

// Every path is the snapshot, its staging file or their directory — never input.
/* eslint-disable security/detect-non-literal-fs-filename -- the target and its staging files only. */
const files: RefreshFiles = {
  readText: async (file) => {
    try {
      return await readFile(file, 'utf8');
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  },
  writeText: (file, text) => writeFile(file, text, { encoding: 'utf8', flag: 'wx' }),
  rename: (from, to) => rename(from, to),
  remove: (file) => rm(file, { force: true }),
  list: async (dir) => {
    const names = await readdir(dir);
    return await Promise.all(
      names.map(async (name) => {
        const info = await stat(path.join(dir, name));
        return { name, mtimeMs: info.mtimeMs };
      }),
    );
  },
};
/* eslint-enable security/detect-non-literal-fs-filename */

const result = await refreshRatesSnapshot({
  target: TARGET,
  neededModels: neededRateModels(
    allExecutionProfiles(),
    (profile) => harnessCapabilities(profile.harness).usdMetered,
  ),
  fetch: globalThis.fetch,
  files,
  now: Date.now,
  out: (line) => {
    console.log(line);
  },
  pid: process.pid,
  random: () => randomBytes(6).toString('hex'),
});

if (result.ok) {
  console.log(
    result.changed
      ? `rates-snapshot.json rewritten: ${String(result.document.rows.length)} models. Review the diff.`
      : `rates-snapshot.json unchanged: ${String(result.document.rows.length)} models.`,
  );
} else {
  for (const problem of result.problems) console.error(`prices:refresh: ${problem}`);
  console.error('prices:refresh: nothing was written.');
  process.exitCode = 1;
}
